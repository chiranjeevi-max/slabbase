//! The one path every row mutation takes.
//!
//! [`Workspace::write_rows`] opens a `BEGIN IMMEDIATE` transaction, loads the
//! schema under that lock, and hands the caller a [`RowWrite`]. Each change
//! made through it writes the row, its FTS entry, its rollup deltas, and its
//! audit entry in that transaction. The changes become undo entries only after
//! `COMMIT`, and a failed change poisons the transaction so it cannot commit.

use std::collections::{BTreeSet, VecDeque};

use rusqlite::{Transaction, TransactionBehavior};
use slab_core::{Command, Hlc, PolicyHook, Record, RecordRef, RowData, RowId, Schema, Table};
use slab_formula::FormulaDag;

use crate::error::StorageError;
use crate::read::{check_table_policy, redact_record};
use crate::rollup;

use super::audit::append_audit;
use super::records::{
    capture_cascades, delete_fts, delete_row_tx, index_fts, insert_record_tx, prepare_row,
    read_computed_record, read_stored_record, refresh_fts, update_record_tx,
};
use super::{UNDO_LIMIT, Workspace, load_schema};

/// Row changes inside one write transaction.
///
/// Import code receives one from [`Workspace::import_rows`] and adds rows
/// through [`RowWrite::insert_rows`]; the workspace owns the transaction.
/// The other changes stay crate-private: each has a `Workspace` method that
/// also returns the stored record and publishes undo.
pub struct RowWrite<'tx> {
    tx: &'tx Transaction<'tx>,
    schema: &'tx Schema,
    policy: &'tx dyn PolicyHook,
    actor: &'tx str,
    hlc: Hlc,
    dag: FormulaDag,
    /// The newest applied commands, at most the undo stack holds; a bulk
    /// import keeps only the tail that undo could ever reach.
    applied: VecDeque<Command>,
    /// Rows from [`RowWrite::insert_rows`] whose formulas are checked just
    /// before commit, once every row of the write is in place.
    unchecked: Vec<(&'tx Table, RowId)>,
    failed: bool,
}

impl<'tx> RowWrite<'tx> {
    /// Inserts rows into `table` and returns their ids.
    ///
    /// Every row gets its own audit entry and undo command, as a single
    /// insert would. Formulas are checked before commit rather than per row,
    /// so a parent may arrive before the children its formulas count. Any
    /// error, even one the caller handles, leaves the whole transaction unable
    /// to commit, including rows from earlier calls.
    pub fn insert_rows(
        &mut self,
        table: &str,
        rows: &[RowData],
    ) -> Result<Vec<RowId>, StorageError> {
        self.guard(|write| {
            // Policy first: a denied table must not reveal whether it exists.
            check_table_policy(write.policy, table)?;
            let definition = write.table(table)?;
            let has_computed = definition
                .columns
                .iter()
                .any(|column| column.ty.is_computed());
            let mut ids = Vec::with_capacity(rows.len());
            for values in rows {
                let id = write.insert_new(table, values)?;
                if has_computed {
                    write.unchecked.push((definition, id));
                }
                ids.push(id);
            }
            Ok(ids)
        })
    }

    /// Inserts a new row and returns its id.
    pub(super) fn insert(&mut self, table: &str, values: &RowData) -> Result<RowId, StorageError> {
        self.guard(|write| {
            check_table_policy(write.policy, table)?;
            write.insert_new(table, values)
        })
    }

    /// Merges a partial column map into the row as it is under the lock.
    pub(super) fn update(
        &mut self,
        table: &str,
        id: RowId,
        changes: &RowData,
    ) -> Result<(), StorageError> {
        self.guard(|write| {
            check_table_policy(write.policy, table)?;
            let before = write.current(table, id)?;
            let values = prepare_row(write.table(table)?, changes, Some(&before.values), false)?;
            let applied = write.update_record(table, before, Record { id, values })?;
            write.audit_edit(applied)
        })
    }

    /// Deletes a row and captures its cascade for undo.
    pub(super) fn delete(&mut self, table: &str, id: RowId) -> Result<(), StorageError> {
        self.guard(|write| {
            check_table_policy(write.policy, table)?;
            let applied = write.delete_record(table, id)?;
            write.audit_edit(applied)
        })
    }

    /// Writes a stored revision back: an update when the row still exists,
    /// otherwise an insert under its original id.
    pub(super) fn restore(
        &mut self,
        table: &str,
        id: RowId,
        values: &RowData,
        summary: &str,
    ) -> Result<(), StorageError> {
        self.guard(|write| {
            check_table_policy(write.policy, table)?;
            let definition = write.table(table)?;
            let applied = match read_stored_record(write.tx, definition, id)? {
                Some(before) => {
                    let values = prepare_row(definition, values, Some(&before.values), false)?;
                    write.update_record(table, before, Record { id, values })?
                }
                None => {
                    let values = prepare_row(definition, values, None, true)?;
                    Command::InsertRow {
                        table: table.to_owned(),
                        row: write.insert_record(table, Record { id, values }, &[])?,
                        children: Vec::new(),
                    }
                }
            };
            write.audit(applied, "restore", summary)
        })
    }

    /// Replays a recorded row command for undo or redo and returns the
    /// command as applied.
    ///
    /// An update starts from the row as it is under the lock, not from the
    /// `before` it recorded: another process may have changed the row since,
    /// and rollup deltas must subtract what is actually stored.
    pub(super) fn replay(
        &mut self,
        command: &Command,
        operation: &str,
        summary: &str,
    ) -> Result<Command, StorageError> {
        self.guard(|write| {
            let applied = match command {
                Command::InsertRow {
                    table,
                    row,
                    children,
                } => {
                    check_table_policy(write.policy, table)?;
                    for child in children {
                        check_table_policy(write.policy, &child.table)?;
                    }
                    Command::InsertRow {
                        table: table.clone(),
                        row: write.insert_record(table, row.clone(), children)?,
                        children: children.clone(),
                    }
                }
                Command::UpdateRow { table, after, .. } => {
                    check_table_policy(write.policy, table)?;
                    let before = write.current(table, after.id)?;
                    write.update_record(table, before, after.clone())?
                }
                Command::DeleteRow { table, row, .. } => {
                    check_table_policy(write.policy, table)?;
                    write.delete_record(table, row.id)?
                }
                _ => {
                    return Err(StorageError::Internal(
                        "a row write received a schema command".into(),
                    ));
                }
            };
            write.audit(applied.clone(), operation, summary)?;
            Ok(applied)
        })
    }

    /// Reads a row with its formulas and lookups from this transaction, as
    /// the read policy lets the caller see it.
    pub(super) fn read_back(&mut self, table: &str, id: RowId) -> Result<Record, StorageError> {
        self.guard(|write| {
            let definition = write.table(table)?;
            let mut record =
                read_computed_record(write.tx, write.schema, &write.dag, definition, id)?;
            redact_record(write.policy, definition, &mut record);
            Ok(record)
        })
    }

    /// Evaluates the formulas of every row [`RowWrite::insert_rows`] added,
    /// so no row commits in a state its formulas cannot be read.
    fn check_formulas(&mut self) -> Result<(), StorageError> {
        self.guard(|write| {
            for (definition, id) in std::mem::take(&mut write.unchecked) {
                read_computed_record(write.tx, write.schema, &write.dag, definition, id)?;
            }
            Ok(())
        })
    }

    fn table(&self, name: &str) -> Result<&'tx Table, StorageError> {
        self.schema
            .table(name)
            .ok_or_else(|| StorageError::NotFound(name.to_owned()))
    }

    /// Runs one change, refusing it once any earlier change has failed.
    fn guard<T>(
        &mut self,
        change: impl FnOnce(&mut Self) -> Result<T, StorageError>,
    ) -> Result<T, StorageError> {
        if self.failed {
            return Err(StorageError::Command(
                "an earlier change in this transaction failed; it will roll back".into(),
            ));
        }
        let outcome = change(self);
        self.failed = outcome.is_err();
        outcome
    }

    fn insert_new(&mut self, table: &str, values: &RowData) -> Result<RowId, StorageError> {
        let values = prepare_row(self.table(table)?, values, None, true)?;
        let row = self.insert_record(table, Record { id: 0, values }, &[])?;
        let id = row.id;
        self.audit_edit(Command::InsertRow {
            table: table.to_owned(),
            row,
            children: Vec::new(),
        })?;
        Ok(id)
    }

    fn current(&self, table: &str, id: RowId) -> Result<Record, StorageError> {
        read_stored_record(self.tx, self.table(table)?, id)?
            .ok_or_else(|| StorageError::NotFound(format!("{table} #{id}")))
    }

    /// Inserts a row, keeping its id when it has one, and any cascade
    /// children an undone delete captured. Returns the row as stored.
    fn insert_record(
        &mut self,
        table: &str,
        row: Record,
        children: &[RecordRef],
    ) -> Result<Record, StorageError> {
        if !children.is_empty() {
            // A captured descendant can reference another row later in the
            // cascade. Validate all references at commit.
            self.tx.pragma_update(None, "defer_foreign_keys", true)?;
        }
        let definition = self.table(table)?;
        let id = insert_record_tx(self.tx, definition, &row, row.id > 0)?;
        let row = Record { id, ..row };
        index_fts(self.tx, definition, id, &row.values)?;
        rollup::maintain_insert(self.tx, self.schema, table, &row)?;
        for child in children {
            let child_table = self.table(&child.table)?;
            insert_record_tx(self.tx, child_table, &child.row, true)?;
            index_fts(self.tx, child_table, child.row.id, &child.row.values)?;
            rollup::maintain_insert(self.tx, self.schema, &child.table, &child.row)?;
        }
        Ok(row)
    }

    fn update_record(
        &mut self,
        table: &str,
        before: Record,
        after: Record,
    ) -> Result<Command, StorageError> {
        let definition = self.table(table)?;
        update_record_tx(self.tx, definition, &after)?;
        refresh_fts(self.tx, definition, after.id, &after.values)?;
        rollup::maintain_update(self.tx, self.schema, table, &before, &after)?;
        Ok(Command::UpdateRow {
            table: table.to_owned(),
            before,
            after,
        })
    }

    fn delete_record(&mut self, table: &str, id: RowId) -> Result<Command, StorageError> {
        let row = self.current(table, id)?;
        let mut children = Vec::new();
        let mut seen = BTreeSet::from([(table.to_owned(), id)]);
        capture_cascades(
            self.tx,
            self.schema,
            self.policy,
            table,
            id,
            &mut seen,
            &mut children,
        )?;
        delete_row_tx(self.tx, table, id)?;
        delete_fts(self.tx, table, id)?;
        // Remove every contribution before forgetting any parent state. A
        // grandchild processed after its parent was forgotten would otherwise
        // recreate a cache row for a parent that no longer exists.
        rollup::maintain_delete(self.tx, self.schema, table, &row)?;
        for child in &children {
            delete_fts(self.tx, &child.table, child.row.id)?;
            rollup::maintain_delete(self.tx, self.schema, &child.table, &child.row)?;
        }
        rollup::forget_parent(self.tx, table, id)?;
        for child in &children {
            rollup::forget_parent(self.tx, &child.table, child.row.id)?;
        }
        Ok(Command::DeleteRow {
            table: table.to_owned(),
            row,
            children,
        })
    }

    /// Audits a direct edit under its own operation name and label.
    fn audit_edit(&mut self, applied: Command) -> Result<(), StorageError> {
        let operation = applied.operation();
        let summary = applied.label();
        self.audit(applied, operation, &summary)
    }

    fn audit(
        &mut self,
        applied: Command,
        operation: &str,
        summary: &str,
    ) -> Result<(), StorageError> {
        append_audit(self.tx, &applied, &self.hlc, self.actor, operation, summary)?;
        if self.applied.len() == UNDO_LIMIT {
            self.applied.pop_front();
        }
        self.applied.push_back(applied);
        Ok(())
    }
}

impl Workspace {
    /// Runs `work` inside one write transaction and returns its result with
    /// the row commands it applied, in order.
    ///
    /// Nothing commits if `work` fails or any change inside it failed.
    pub(super) fn write_rows<T, E>(
        &mut self,
        work: impl FnOnce(&mut RowWrite<'_>) -> Result<T, E>,
    ) -> Result<(T, Vec<Command>), E>
    where
        E: From<StorageError>,
    {
        let hlc = self.clock.now();
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(StorageError::from)?;
        // Another writer can commit while this connection waits for the lock,
        // so the schema is read only once the lock is held.
        let schema = load_schema(&tx)?;
        let dag = FormulaDag::build(&schema).map_err(StorageError::from)?;
        let mut write = RowWrite {
            tx: &tx,
            schema: &schema,
            policy: self.policy.as_ref(),
            actor: &self.actor,
            hlc,
            dag,
            applied: VecDeque::new(),
            unchecked: Vec::new(),
            failed: false,
        };
        let value = work(&mut write)?;
        // Refused if any change failed, even one `work` caught and ignored.
        write.check_formulas()?;
        let applied = Vec::from(std::mem::take(&mut write.applied));
        tx.commit().map_err(StorageError::from)?;
        Ok((value, applied))
    }

    /// Imports rows in one all-or-nothing transaction.
    ///
    /// `work` adds rows through [`RowWrite::insert_rows`], usually in bounded
    /// batches. Nothing is visible to other connections, and no undo entry is
    /// published, until every batch succeeds and the transaction commits. An
    /// error from `work`, or from any batch even if `work` carries on, rolls
    /// back every row.
    pub fn import_rows<T, E>(
        &mut self,
        work: impl FnOnce(&mut RowWrite<'_>) -> Result<T, E>,
    ) -> Result<T, E>
    where
        E: From<StorageError>,
    {
        let (value, applied) = self.write_rows(work)?;
        self.publish_undo(applied);
        Ok(value)
    }
}
