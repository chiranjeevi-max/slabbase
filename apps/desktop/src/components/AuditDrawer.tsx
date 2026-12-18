import { useRef } from "react";
import { useFocusTrap } from "../focus";
import { usePresence } from "../presence";
import { useStore, useUndoState } from "../store";
import { formatTimestamp } from "../types";
import { Icon } from "./Icons";

export function AuditDrawer() {
  const open = useStore((state) => state.auditOpen);
  const audit = useStore((state) => state.audit);
  const hasMore = useStore((state) => state.auditHasMore);
  const loadOlder = useStore((state) => state.loadOlderAudit);
  const undoState = useUndoState();
  const close = useStore((state) => state.closeAudit);
  const drawerRef = useRef<HTMLElement>(null);
  const presence = usePresence(open, drawerRef);
  useFocusTrap(open, drawerRef, presence.mounted);

  if (!presence.mounted) return null;

  return (
    <div
      className={`drawer-backdrop ${presence.className}`}
      inert={presence.closing}
      onMouseDown={close}
    >
      <aside
        ref={drawerRef}
        className={`drawer audit-drawer ${presence.className}`}
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Audit log"
        data-testid="audit-drawer"
        tabIndex={-1}
      >
        <header className="drawer-header">
          <div>
            <span className="eyebrow">Local history</span>
            <h2>Audit log</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Close audit log"
            onClick={close}
          >
            <Icon name="x" size={15} />
          </button>
        </header>
        <div className="audit-actions">
          <button
            type="button"
            className="button ghost"
            disabled={!undoState.can_undo}
            onClick={() => void useStore.getState().undo()}
          >
            <Icon name="undo" size={14} />
            <span title={undoState.undo_label ?? undefined}>Undo {undoState.undo_label}</span>
          </button>
          <button
            type="button"
            className="button ghost"
            disabled={!undoState.can_redo}
            onClick={() => void useStore.getState().redo()}
          >
            <Icon name="redo" size={14} />
            <span title={undoState.redo_label ?? undefined}>Redo {undoState.redo_label}</span>
          </button>
          <span className="muted">{undoState.depth} undoable</span>
        </div>
        <div className="audit-list">
          {audit.length === 0 && <p className="muted pad">No audit entries yet.</p>}
          {audit.map((entry) => (
            <div className="audit-entry" key={entry.id}>
              <div className="audit-top">
                <span
                  className={`badge ${entry.schema_change ? "info" : "neutral"}`}
                  title={entry.operation}
                >
                  {operationLabel(entry.operation)}
                </span>
                <span className="audit-time">{formatTimestamp(entry.timestamp_ms)}</span>
              </div>
              <p>{entry.summary}</p>
              <div className="audit-meta">
                {entry.table && <span>{entry.table}</span>}
                {entry.row_id !== null && <span>#{entry.row_id}</span>}
                <span title={entry.hlc}>{entry.actor}</span>
              </div>
            </div>
          ))}
          {hasMore && (
            <div className="audit-more">
              <button type="button" className="button compact" onClick={() => void loadOlder()}>
                Show Older Entries
              </button>
            </div>
          )}
        </div>
        <footer className="drawer-footer">
          <span>Every change is recorded here.</span>
        </footer>
      </aside>
    </div>
  );
}

function operationLabel(operation: string): string {
  const labels: Record<string, string> = {
    create_table: "Created table",
    rename_table: "Renamed table",
    drop_table: "Deleted table",
    add_column: "Added column",
    rename_column: "Renamed column",
    drop_column: "Deleted column",
    create_relation: "Created relation",
    drop_relation: "Deleted relation",
    insert_row: "Added record",
    update_row: "Updated record",
    delete_row: "Deleted record",
    restore: "Restored revision",
    import: "Imported records",
  };
  return labels[operation] ?? operation.replaceAll("_", " ");
}
