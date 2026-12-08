use rusqlite::{TransactionBehavior, params};
use slab_core::{Command, DeleteAction, Record, Relation, RowData, RowId};

use crate::ddl::{create_table_sql, unique_index_sql};
use crate::error::StorageError;
use crate::rollup;
use crate::sql::{encode_value, quote_ident};

use super::audit::append_audit;
use super::records::{index_fts, insert_record_tx, rebuild_fts_for_table};
use super::schema::{
    column_definition_alter, create_index_sql, ensure_relation_values_valid, insert_column_meta,
    insert_layout_meta, insert_relation_meta, insert_table_meta, rebuild_table,
    rename_column_in_schema,
};
use super::{UNDO_LIMIT, Workspace, now_ms};

impl Workspace {
    /// Inserts a row and returns the stored record.
    pub fn insert_row(&mut self, table: &str, values: &RowData) -> Result<Record, StorageError> {
        let (record, applied) = self.write_rows(|rows| {
            let id = rows.insert(table, values)?;
            rows.read_back(table, id)
        })?;
        self.publish_undo(applied);
        Ok(record)
    }

    /// Inserts several rows in one transaction. Every row still receives its
    /// own audit entry and undo command, so undo semantics match single inserts.
    pub fn insert_rows(
        &mut self,
        table: &str,
        values: &[RowData],
    ) -> Result<Vec<Record>, StorageError> {
        let (records, applied) = self.write_rows(|rows| {
            rows.insert_rows(table, values)?
                .into_iter()
                .map(|id| rows.read_back(table, id))
                .collect::<Result<Vec<_>, StorageError>>()
        })?;
        self.publish_undo(applied);
        Ok(records)
    }

    /// Updates a row from a partial column map and returns the stored record.
    pub fn update_row(
        &mut self,
        table: &str,
        id: RowId,
        changes: &RowData,
    ) -> Result<Record, StorageError> {
        let (record, applied) = self.write_rows(|rows| {
            rows.update(table, id, changes)?;
            rows.read_back(table, id)
        })?;
        self.publish_undo(applied);
        Ok(record)
    }

    /// Deletes a row and captures cascade-deleted children for undo.
    pub fn delete_row(&mut self, table: &str, id: RowId) -> Result<(), StorageError> {
        let ((), applied) = self.write_rows(|rows| rows.delete(table, id))?;
        self.publish_undo(applied);
        Ok(())
    }

    /// Records new edits for undo. A new edit invalidates the redo stack; a
    /// write that changed nothing leaves both stacks alone.
    pub(super) fn publish_undo(&mut self, commands: Vec<Command>) {
        if commands.is_empty() {
            return;
        }
        self.undo.extend(commands);
        let overflow = self.undo.len().saturating_sub(UNDO_LIMIT);
        self.undo.drain(..overflow);
        self.redo.clear();
    }

    pub(super) fn next_id(&mut self, prefix: &str) -> String {
        self.id_seed = self.id_seed.wrapping_add(1);
        format!("{prefix}_{:x}_{:x}", now_ms(), self.id_seed)
    }

    pub(super) fn apply_command(&mut self, command: &Command) -> Result<Command, StorageError> {
        let applied =
            self.apply_command_with_audit(command, command.operation(), &command.label())?;
        self.publish_undo(vec![applied.clone()]);
        Ok(applied)
    }

    /// Checks the table a replayed schema command acts on. Row commands are
    /// checked inside their write transaction, against the live cascade.
    pub(super) fn check_command_policy(&self, command: &Command) -> Result<(), StorageError> {
        match command.table_name() {
            Some(table) if command.is_schema_change() => self.check_policy(table),
            _ => Ok(()),
        }
    }

    pub(super) fn apply_command_with_audit(
        &mut self,
        command: &Command,
        operation: &str,
        summary: &str,
    ) -> Result<Command, StorageError> {
        // Row commands replay through the same path as new edits, which
        // checks table policy and reads the live row under the write lock.
        if !command.is_schema_change() {
            let (applied, _) = self.write_rows(|rows| rows.replay(command, operation, summary))?;
            return Ok(applied);
        }
        match command {
            // These commands rebuild a table with the drop-and-rename dance.
            // With foreign keys enabled, `DROP TABLE` performs an implicit
            // delete and fires ON DELETE CASCADE against every child row. The
            // final `pragma_foreign_key_check` inside `rebuild_table` validates
            // the result, so enforcement is suspended only for the rebuild.
            Command::CreateRelation { .. }
            | Command::DropRelation { .. }
            | Command::DropColumn { .. }
            | Command::RestoreColumn { .. } => self.with_foreign_keys_off(|workspace| {
                workspace.apply_schema_command(command, operation, summary)
            }),
            _ => self.apply_schema_command(command, operation, summary),
        }
    }

    fn with_foreign_keys_off<T>(
        &mut self,
        work: impl FnOnce(&mut Self) -> Result<T, StorageError>,
    ) -> Result<T, StorageError> {
        self.conn.execute_batch("PRAGMA foreign_keys = OFF;")?;
        let outcome = work(self);
        let reenabled = self.conn.execute_batch("PRAGMA foreign_keys = ON;");
        match (outcome, reenabled) {
            (Ok(value), Ok(())) => Ok(value),
            (Err(error), _) => Err(error),
            (Ok(_), Err(error)) => Err(error.into()),
        }
    }

    fn apply_schema_command(
        &mut self,
        command: &Command,
        operation: &str,
        summary: &str,
    ) -> Result<Command, StorageError> {
        let schema = self.schema()?;
        let hlc = self.clock.now();
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let applied = match command {
            Command::InsertRow { .. } | Command::UpdateRow { .. } | Command::DeleteRow { .. } => {
                return Err(StorageError::Internal(
                    "a schema write received a row command".into(),
                ));
            }
            Command::CreateTable { table } => {
                let sql = create_table_sql(table, &table.name, &[])?;
                tx.execute_batch(&sql)?;
                insert_table_meta(&tx, table)?;
                command.clone()
            }
            Command::DropTable { table, .. } => {
                tx.execute_batch(&format!("DROP TABLE {}", quote_ident(&table.name)))?;
                tx.execute(
                    "DELETE FROM _slab_tables WHERE name = ?1",
                    params![table.name],
                )?;
                tx.execute(
                    "DELETE FROM _slab_fts WHERE table_name = ?1",
                    params![table.name],
                )?;
                command.clone()
            }
            Command::RestoreTable {
                table,
                rows,
                layouts,
                indexes,
            } => {
                let sql = create_table_sql(table, &table.name, &[])?;
                tx.execute_batch(&sql)?;
                insert_table_meta(&tx, table)?;
                for layout in layouts {
                    insert_layout_meta(&tx, layout)?;
                }
                for row in rows {
                    insert_record_tx(&tx, table, row, true)?;
                    index_fts(&tx, table, row.id, &row.values)?;
                }
                for index in indexes {
                    tx.execute_batch(&create_index_sql(index))?;
                }
                command.clone()
            }
            Command::RenameTable { old_name, new_name } => {
                tx.execute_batch("PRAGMA defer_foreign_keys = ON;")?;
                tx.execute_batch(&format!(
                    "ALTER TABLE {} RENAME TO {}",
                    quote_ident(old_name),
                    quote_ident(new_name)
                ))?;
                tx.execute(
                    "UPDATE _slab_tables SET name = ?1 WHERE name = ?2",
                    params![new_name, old_name],
                )?;
                tx.execute(
                    "UPDATE _slab_columns SET table_name = ?1 WHERE table_name = ?2",
                    params![new_name, old_name],
                )?;
                tx.execute(
                    "UPDATE _slab_relations SET parent_table = ?1 WHERE parent_table = ?2",
                    params![new_name, old_name],
                )?;
                tx.execute(
                    "UPDATE _slab_relations SET child_table = ?1 WHERE child_table = ?2",
                    params![new_name, old_name],
                )?;
                for layout in &schema.layouts {
                    if layout.table == *old_name {
                        let mut updated = layout.clone();
                        updated.table = new_name.clone();
                        // A rename changes identity, not form content, so the
                        // original timestamp survives undo/redo exactly.
                        tx.execute(
                            "UPDATE _slab_layouts SET table_name = ?1, spec_json = ?2
                                WHERE id = ?3",
                            params![new_name, serde_json::to_string(&updated)?, updated.id],
                        )?;
                    }
                }
                tx.execute(
                    "UPDATE _slab_fts SET table_name = ?1 WHERE table_name = ?2",
                    params![new_name, old_name],
                )?;
                let violations: i64 =
                    tx.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                        row.get(0)
                    })?;
                if violations > 0 {
                    return Err(StorageError::ForeignKey(format!(
                        "{violations} rows violate foreign keys after renaming {old_name}"
                    )));
                }
                command.clone()
            }
            Command::RenameColumn {
                table,
                old_name,
                new_name,
            } => {
                let candidate = rename_column_in_schema(&schema, table, old_name, new_name)?;
                let definition = schema
                    .table(table)
                    .ok_or_else(|| StorageError::NotFound(table.clone()))?;
                if definition
                    .column(old_name)
                    .is_some_and(|column| column.ty.is_stored())
                {
                    tx.execute_batch(&format!(
                        "ALTER TABLE {} RENAME COLUMN {} TO {}",
                        quote_ident(table),
                        quote_ident(old_name),
                        quote_ident(new_name)
                    ))?;
                }
                for definition in &candidate.tables {
                    for column in &definition.columns {
                        tx.execute(
                            "UPDATE _slab_columns SET name = ?1, type_json = ?2 WHERE id = ?3",
                            params![column.name, serde_json::to_string(&column.ty)?, column.id],
                        )?;
                    }
                }
                for relation in &candidate.relations {
                    tx.execute(
                        "UPDATE _slab_relations SET parent_table = ?1, child_table = ?2,
                            child_column = ?3, on_delete = ?4 WHERE id = ?5",
                        params![
                            relation.parent_table,
                            relation.child_table,
                            relation.child_column,
                            match relation.on_delete {
                                DeleteAction::Cascade => "cascade",
                                DeleteAction::SetNull => "setNull",
                                DeleteAction::Restrict => "restrict",
                            },
                            relation.id,
                        ],
                    )?;
                }
                for layout in &candidate.layouts {
                    tx.execute(
                        "UPDATE _slab_layouts SET name = ?1, table_name = ?2, spec_json = ?3,
                            updated_at = ?4 WHERE id = ?5",
                        params![
                            layout.name,
                            layout.table,
                            serde_json::to_string(layout)?,
                            layout.updated_at,
                            layout.id
                        ],
                    )?;
                }
                command.clone()
            }
            Command::AddColumn { table, column } => {
                let definition = schema
                    .table(table)
                    .ok_or_else(|| StorageError::NotFound(table.clone()))?;
                if column.ty.is_stored() {
                    let exists: i64 = tx.query_row(
                        &format!("SELECT COUNT(*) FROM {}", quote_ident(table)),
                        [],
                        |row| row.get(0),
                    )?;
                    if column.required && column.default.is_none() && exists > 0 {
                        return Err(StorageError::Command(format!(
                            "{table}.{} cannot be required without a default on a non-empty table",
                            column.name
                        )));
                    }
                    let ddl = column_definition_alter(column)?;
                    tx.execute_batch(&format!(
                        "ALTER TABLE {} ADD COLUMN {ddl}",
                        quote_ident(table)
                    ))?;
                    if column.unique {
                        tx.execute_batch(&unique_index_sql(table, &column.name))?;
                    }
                    let mut updated = definition.clone();
                    updated.columns.push(column.clone());
                    rebuild_fts_for_table(&tx, &updated)?;
                }
                insert_column_meta(&tx, column)?;
                command.clone()
            }
            Command::DropColumn {
                table,
                column,
                values: _,
            } => {
                let definition = schema
                    .table(table)
                    .ok_or_else(|| StorageError::NotFound(table.clone()))?;
                if schema.relations.iter().any(|relation| {
                    relation.child_table == *table && relation.child_column == column.name
                }) {
                    return Err(StorageError::Command(format!(
                        "column {table}.{} is used by a relation",
                        column.name
                    )));
                }
                let relations = schema.relations.clone();
                let mut reduced = definition.clone();
                reduced
                    .columns
                    .retain(|existing| existing.name != column.name);
                rebuild_table(&tx, &reduced, &relations)?;
                tx.execute(
                    "DELETE FROM _slab_columns WHERE table_name = ?1 AND name = ?2",
                    params![table, column.name],
                )?;
                rebuild_fts_for_table(&tx, &reduced)?;
                command.clone()
            }
            Command::RestoreColumn {
                table,
                column,
                values,
            } => {
                let definition = schema
                    .table(table)
                    .ok_or_else(|| StorageError::NotFound(table.clone()))?;
                let mut expanded = definition.clone();
                expanded.columns.push(column.clone());
                expanded.columns.sort_by_key(|candidate| candidate.position);
                let mut staged = expanded.clone();
                if let Some(staged_column) = staged.column_mut(&column.name) {
                    staged_column.required = false;
                }
                rebuild_table(&tx, &staged, &schema.relations)?;
                insert_column_meta(&tx, column)?;
                for row_value in values {
                    tx.execute(
                        &format!(
                            "UPDATE {} SET {} = ?1 WHERE {} = ?2",
                            quote_ident(table),
                            quote_ident(&column.name),
                            quote_ident("id")
                        ),
                        params![
                            encode_value(&row_value.value, &column.ty)?,
                            row_value.row_id
                        ],
                    )?;
                }
                if column.required && column.ty.is_stored() {
                    rebuild_table(&tx, &expanded, &schema.relations)?;
                }
                rebuild_fts_for_table(&tx, &expanded)?;
                command.clone()
            }
            Command::CreateIndex { index } => {
                tx.execute_batch(&create_index_sql(index))?;
                command.clone()
            }
            Command::DropIndex { index } => {
                tx.execute_batch(&format!("DROP INDEX {}", quote_ident(&index.name)))?;
                command.clone()
            }
            Command::CreateRelation { relation } => {
                let child = schema
                    .table(&relation.child_table)
                    .ok_or_else(|| StorageError::NotFound(relation.child_table.clone()))?;
                let mut relations = schema.relations.clone();
                relations.push(relation.clone());
                ensure_relation_values_valid(
                    &tx,
                    &relation.child_table,
                    &relation.child_column,
                    &relation.parent_table,
                )?;
                rebuild_table(&tx, child, &relations)?;
                insert_relation_meta(&tx, relation)?;
                command.clone()
            }
            Command::DropRelation { relation } => {
                let child = schema
                    .table(&relation.child_table)
                    .ok_or_else(|| StorageError::NotFound(relation.child_table.clone()))?;
                tx.execute(
                    "DELETE FROM _slab_relations WHERE id = ?1",
                    params![relation.id],
                )?;
                let relations: Vec<Relation> = schema
                    .relations
                    .iter()
                    .filter(|existing| existing.id != relation.id)
                    .cloned()
                    .collect();
                rebuild_table(&tx, child, &relations)?;
                command.clone()
            }
            Command::SaveLayout { before, after } => {
                let before = before.clone();
                tx.execute(
                    "INSERT INTO _slab_layouts (id, name, table_name, spec_json, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(id) DO UPDATE SET
                        name = excluded.name,
                        table_name = excluded.table_name,
                        spec_json = excluded.spec_json,
                        updated_at = excluded.updated_at",
                    params![
                        after.id,
                        after.name,
                        after.table,
                        serde_json::to_string(after)?,
                        after.updated_at
                    ],
                )?;
                Command::SaveLayout {
                    before,
                    after: after.clone(),
                }
            }
            Command::DeleteLayout { layout } => {
                tx.execute(
                    "DELETE FROM _slab_layouts WHERE id = ?1",
                    params![layout.id],
                )?;
                command.clone()
            }
        };
        append_audit(&tx, &applied, &hlc, &self.actor, operation, summary)?;
        rollup::clear(&tx)?;
        tx.commit()?;
        self.refresh_readers();
        Ok(applied)
    }
}
