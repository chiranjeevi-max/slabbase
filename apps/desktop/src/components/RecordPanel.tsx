import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { Column, LayoutItem, Table, Value } from "../bindings";
import { useStore } from "../store";
import {
  isComputedColumn,
  isLongField,
  isMultilineField,
  recordTitle,
  valueText,
} from "../types";
import { useFocusTrap } from "../focus";
import { confirmDestructive } from "../native";
import { FieldInput } from "./FieldInput";
import { PortalGrid } from "./PortalGrid";
import { DraftField, DraftFieldLabel, fallbackValue } from "./DraftFields";
import { Icon } from "./Icons";

export function RecordPanel({
  panel,
  width,
  closing = false,
  compact = false,
}: {
  panel: React.RefObject<HTMLElement | null>;
  width: number;
  closing?: boolean;
  compact?: boolean;
}) {
  const schema = useStore((state) => state.schema);
  const activeTable = useStore((state) => state.activeTable);
  const selectedId = useStore((state) => state.selectedId);
  const bundle = useStore((state) => state.bundle);
  const bundleTable = useStore((state) => state.bundleTable);
  const creating = useStore((state) => state.creating);
  const activeLayoutId = useStore((state) => state.activeLayoutId);
  const historyOpen = useStore((state) => state.historyOpen);
  const recordHistory = useStore((state) => state.recordHistory);
  const historyLoading = useStore((state) => state.historyLoading);
  const openHistory = useStore((state) => state.openHistory);
  const closeHistory = useStore((state) => state.closeHistory);
  const restoreRevision = useStore((state) => state.restoreRevision);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  // Unsaved values by column, so one field's success never hides another's
  // failure; the latest attempt per column, so a late result from an older
  // commit cannot overwrite the newer one's state; and the columns whose
  // latest attempt is still in flight. Attempt numbers outlive a selection
  // change, so a save from before it can never match one started after.
  const failedEdits = useRef(new Map<string, Value>());
  const latestCommit = useRef(new Map<string, number>());
  const pendingCommits = useRef(new Set<string>());
  const editing = useRef(new Set<string>());
  const panelStyle = { "--inspector-w": `${width}px` } as CSSProperties;

  const table = schema?.tables.find((candidate) => candidate.name === activeTable);

  useEffect(() => {
    // A save state belongs to one record. Selecting another record starts a
    // fresh state; a successful save stays visible until the next edit.
    setSaveStatus("idle");
    failedEdits.current.clear();
    pendingCommits.current.clear();
    editing.current.clear();
  }, [selectedId, table?.name]);

  if (!table) {
    return (
      <aside ref={panel} inert={closing} className={`record-panel ${closing ? "is-closing" : ""}`} data-testid="inspector" style={panelStyle}>
        <InspectorHeader eyebrow="Inspector" title="No table" />
        <p className="inspector-hint">Select a table to inspect its records.</p>
      </aside>
    );
  }

  if (creating) {
    return <DraftRecord panel={panel} key={table.id} compact={compact} table={table} width={width} closing={closing} />;
  }

  if (
    !bundle ||
    selectedId === null ||
    bundleTable !== table.name ||
    bundle.record.id !== selectedId
  ) {
    return (
      <aside ref={panel} inert={closing} className={`record-panel ${closing ? "is-closing" : ""}`} data-testid="inspector" style={panelStyle}>
        <InspectorHeader eyebrow={table.name} title={selectedId === null ? "Inspector" : "#" + selectedId} />
        <p className="inspector-hint" role="status" aria-busy={selectedId !== null}>
          {selectedId === null ? "Select a record to inspect its fields and portals." : "Loading record…"}
        </p>
      </aside>
    );
  }

  const layout =
    schema?.layouts.find(
      (candidate) => candidate.id === activeLayoutId && candidate.table === table.name,
    ) ??
    schema?.layouts.find((candidate) => candidate.table === table.name) ??
    null;
  const items = layout ? orderedItems(layout.items) : defaultItems(table);
  const inspector = inspectorLayout(items, table);
  const narrow = width < 340;

  const commit = async (column: string, value: Value): Promise<boolean> => {
    // The row id must come from the selection, not from a bundle that may have
    // arrived for another table after the user moved on.
    if (
      selectedId === null ||
      bundleTable !== table.name ||
      bundle.record.id !== selectedId
    ) {
      return false;
    }
    editing.current.delete(column);
    setSaveStatus("saving");
    const attempt = (latestCommit.current.get(column) ?? 0) + 1;
    latestCommit.current.set(column, attempt);
    // This value supersedes the column's earlier failure; Retry must never
    // replay the older value over it.
    failedEdits.current.delete(column);
    pendingCommits.current.add(column);
    const ok = await useStore
      .getState()
      .updateCell(table.name, selectedId, column, value);
    const current = useStore.getState();
    if (current.selectedId !== selectedId || current.activeTable !== table.name) {
      return false;
    }
    if (latestCommit.current.get(column) !== attempt) return ok;
    pendingCommits.current.delete(column);
    if (!ok) failedEdits.current.set(column, value);
    setSaveStatus(
      failedEdits.current.size > 0
        ? "error"
        : pendingCommits.current.size > 0
          ? "saving"
          : editing.current.size ? "idle" : "saved",
    );
    return ok;
  };

  return (
    <aside ref={panel} inert={closing} className={`record-panel ${closing ? "is-closing" : ""}`} data-testid="inspector" style={panelStyle} aria-label="Record inspector">
      <header className="record-header">
        <div className="record-heading">
          <span className="eyebrow">
            {table.name}
            <span className="record-id">#{bundle.record.id}</span>
          </span>
          <h2>{recordTitle(table, bundle.record)}</h2>
        </div>
        <span
          className={`save-status ${saveStatus}`}
          role="status"
          aria-live="polite"
        >
          {saveStatus === "saving" && "Saving…"}
          {saveStatus === "saved" && (
            <>
              <Icon name="check" size={11} strokeWidth={1.8} />
              Saved
            </>
          )}
          {saveStatus === "error" && (
            <>
              Not saved
              <button
                type="button"
                className="save-retry"
                onClick={() => {
                  for (const [column, value] of [...failedEdits.current]) {
                    void commit(column, value);
                  }
                }}
              >
                Retry
              </button>
            </>
          )}
        </span>
        <div className="record-header-actions">
          <button
            type="button"
            className={`icon-control ${historyOpen ? "active" : ""}`}
            title="Revision history"
            aria-label="Revision history"
            aria-expanded={historyOpen}
            data-testid="record-history-toggle"
            onClick={() => {
              if (historyOpen) closeHistory();
              else void openHistory();
            }}
          >
            <Icon name="history" size={14} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className="icon-control danger"
            title="Delete record"
            aria-label="Delete record"
            onClick={() => {
              void (async () => {
                const ok = await confirmDestructive(
                  "Delete this record and its child rows? Undo can restore it.",
                  "Delete Record",
                  "Delete",
                );
                if (ok && selectedId !== null) {
                  await useStore.getState().deleteRecord(selectedId);
                }
              })();
            }}
          >
            <Icon name="trash" size={14} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className="icon-control"
            title="Close inspector"
            aria-label="Close inspector"
            onClick={() => useStore.getState().setInspectorOpen(false)}
          >
            <Icon name="x" size={14} strokeWidth={1.5} />
          </button>
        </div>
      </header>

      {historyOpen && (
        <section
          className="record-history"
          data-testid="record-history"
          aria-label="Revision history"
        >
          <div className="record-history-head">
            <span className="eyebrow">History</span>
            <button
              type="button"
              className="icon-control tiny"
              aria-label="Close revision history"
              onClick={closeHistory}
            >
              <Icon name="x" size={11} />
            </button>
          </div>
          {historyLoading ? (
            <p className="inspector-hint">Loading revisions…</p>
          ) : recordHistory.length === 0 ? (
            <p className="inspector-hint">No revisions recorded yet.</p>
          ) : (
            <ol className="revision-list">
              {[...recordHistory].reverse().map((revision) => (
                <li className="revision" key={revision.auditId}>
                  <div className="revision-head">
                    <span className="revision-operation">{revision.operation}</span>
                    <span className="revision-time">
                      {new Date(revision.timestampMs).toLocaleString()}
                    </span>
                  </div>
                  <p className="revision-summary">{revision.summary}</p>
                  <div className="revision-diffs">
                    {revision.diffs.map((diff) => (
                      <div className="revision-diff" key={diff.column}>
                        <span className="revision-column">{diff.column}</span>
                        <span className="revision-value before">
                          {valueText(diff.before) || "—"}
                        </span>
                        <span className="revision-arrow" aria-hidden="true">
                          →
                        </span>
                        <span className="revision-value after">
                          {valueText(diff.after) || "—"}
                        </span>
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="button compact revision-restore"
                    onClick={() => void restoreRevision(revision.auditId)}
                  >
                    Restore
                  </button>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      <div className="record-scroll" key={table.id + ":" + selectedId}>
        <div className={`record-form ${narrow ? "narrow" : ""}`}>
          {items.map((item) => {
            if (item.kind.kind === "section") {
              return (
                <div className="form-section" key={item.id}>
                  <span>{item.kind.title}</span>
                  <span className="form-rule" />
                </div>
              );
            }
            if (item.kind.kind === "label") {
              return (
                <div className="form-item label-item" key={item.id}>
                  {item.kind.text}
                </div>
              );
            }
            if (item.kind.kind === "field") {
              const columnName = item.kind.column;
              const column = table.columns.find(
                (candidate) => candidate.name === columnName,
              );
              if (!column) return null;
              const value = bundle.record.values[column.name] ?? "Null";
              const currency = typeof value === "object" && "Currency" in value ? value.Currency.currency : "";
              const isTotal = isComputedColumn(column) && /^(grand )?total$/i.test(column.name);
              const hideLabel = inspector.hiddenLabels.has(item.id);
              return (
                <div
                  className={`form-item ${isTotal ? "summary-total" : ""} ${
                    inspector.fullWidth.has(item.id) ? "long-field" : ""
                  } ${hideLabel ? "no-label" : ""}`}
                  key={item.id}
                >
                  {!hideLabel && (
                    <span className="field-label">
                      {column.name}
                      {column.ty.kind === "decimal" && /^tax rate$/i.test(column.name) &&
                        typeof value === "object" && "Decimal" in value &&
                        <span className="field-type">{asPercent(value.Decimal)}</span>}
                      {isComputedColumn(column) && (
                        <span className="field-type" title="Computed">ƒ {currency || "computed"}</span>
                      )}
                    </span>
                  )}
                  <FieldInput
                    key={bundle.record.id}
                    column={column}
                    value={value}
                    multiline={isMultilineField(column)}
                    onEdit={() => {
                      editing.current.add(column.name);
                      setSaveStatus((status) => status === "saved" ? "idle" : status);
                    }}
                    onCancel={() => { editing.current.delete(column.name); }}
                    onCommit={(next) => commit(column.name, next)}
                  />
                </div>
              );
            }
            if (item.kind.kind === "portal") {
              return (
                <PortalGrid
                  key={item.id + ":" + bundle.record.id}
                  relationName={item.kind.relation}
                  columns={item.kind.columns}
                  parentId={bundle.record.id}
                />
              );
            }
            return null;
          })}
        </div>
      </div>
    </aside>
  );
}

function InspectorHeader({ eyebrow, title }: { eyebrow: string; title: string }) {
  return (
    <header className="record-header">
      <div>
        <span className="eyebrow">{eyebrow}</span>
        <h2>{title}</h2>
      </div>
      <button
        type="button"
        className="icon-control"
        title="Close inspector"
        aria-label="Close inspector"
        onClick={() => useStore.getState().setInspectorOpen(false)}
      >
        <Icon name="x" size={14} strokeWidth={1.5} />
      </button>
    </header>
  );
}

// The editor keeps the exact decimal. Only the supplementary label shifts the point.
function asPercent(text: string) {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return "";
  const fraction = (match[3] ?? "").padEnd(2, "0");
  const whole = (match[2] + fraction.slice(0, 2)).replace(/^0+(?=\d)/, "");
  const suffix = fraction.slice(2).replace(/0+$/, "");
  return match[1] + whole + (suffix ? "." + suffix : "") + "%";
}

function DraftRecord({
  panel,
  compact,
  table,
  width,
  closing,
}: {
  table: Table;
  width: number;
  panel: React.RefObject<HTMLElement | null>;
  closing: boolean;
  compact: boolean;
}) {
  const draft = useStore((state) => state.recordDrafts[table.id]);
  const relations = useStore((state) => state.schema?.relations);
  const saving = Boolean(draft?.saving);
  const defaults = useRef(new Map<string, Value>());
  const values: Record<string, Value> = {};
  for (const column of table.columns) {
    if (isComputedColumn(column)) continue;
    const linked = relations?.some((r) => r.child_table === table.name && r.child_column === column.name);
    if (!defaults.current.has(column.id)) {
      defaults.current.set(column.id, linked ? column.default ?? "Null" : fallbackValue(column));
    }
    values[column.name] = draft?.values[column.id] ?? defaults.current.get(column.id) ?? "Null";
  }
  const change = (column: Column, value?: Value, invalidText?: string | null) => {
    useStore.setState((state) => {
      const previous = state.recordDrafts[table.id];
      if (previous?.saving) return state;
      const invalid = { ...previous?.invalid };
      if (invalidText != null) invalid[column.id] = invalidText;
      else delete invalid[column.id];
      const next = { ...previous?.values };
      if (value !== undefined) next[column.id] = value;
      return { recordDrafts: {
        ...state.recordDrafts, [table.id]: { values: next, invalid, focus: column.id },
      } };
    });
  };
  useFocusTrap(compact && !closing, panel);
  useEffect(() => {
    if (closing) return;
    const opener = document.activeElement;
    const fields = panel.current?.querySelectorAll<HTMLElement>(".draft-field input, .draft-field select, .draft-field textarea");
    const lastFocus = useStore.getState().recordDrafts[table.id]?.focus;
    const field = Array.from(fields ?? []).find((el) => el.closest<HTMLElement>(".draft-field")?.dataset.field === lastFocus);
    (field ?? fields?.[0])?.focus();
    return () => {
      if (opener instanceof HTMLElement && document.activeElement === document.body) opener.focus();
    };
  }, [closing, table.id, panel]);
  const [saveFailed, setSaveFailed] = useState(false);
  const panelStyle = { "--inspector-w": `${width}px` } as CSSProperties;
  const columns = table.columns.filter((column) => !isComputedColumn(column));
  const fullWidth = draftFullWidth(columns);
  const narrow = width < 340;
  const invalid = columns.find((column) => draft?.invalid[column.id] !== undefined);
  const missing = table.columns.filter(
    (column) =>
      column.required &&
      !isComputedColumn(column) &&
      isBlankDraft(values[column.name] ?? "Null"),
  );

  const save = async () => {
    setSaveFailed(false);
    const ok = await useStore.getState().insertRecord(values);
    if (!ok) setSaveFailed(true);
  };

  return (
    <aside ref={panel} inert={closing} role={compact ? "dialog" : undefined} aria-modal={compact || undefined} className={`record-panel ${closing ? "is-closing" : ""}`} data-testid="inspector" style={panelStyle} aria-label="New record">
      <header className="record-header">
        <div className="record-heading">
          <span className="eyebrow">{table.name}</span>
          <h2>New Record</h2>
        </div>
        <button
          type="button"
          className="icon-control"
          title="Cancel"
          aria-label="Cancel"
          disabled={saving}
          onClick={() => useStore.getState().cancelCreate()}
        >
          <Icon name="x" size={14} strokeWidth={1.5} />
        </button>
      </header>
      <div className="record-scroll">
        <fieldset disabled={saving} className={`draft-grid ${narrow ? "narrow" : ""}`}>
          {columns.map((column) => (
            <label
              className={`draft-field ${fullWidth.has(column.id) ? "long-field" : ""}`}
              key={column.id}
              data-field={column.id}
            >
              <DraftFieldLabel column={column} />
              <DraftField
                column={column}
                value={values[column.name] ?? null}
                invalidText={draft?.invalid[column.id]}
                onInvalid={(text) => change(column, undefined, text)}
                onChange={(value) => change(column, value)}
              />
            </label>
          ))}
        </fieldset>
      </div>
      <footer className="record-footer">
        <button
          type="button"
          className="button compact"
          disabled={saving}
          onClick={() => useStore.getState().cancelCreate()}
        >
          Cancel
        </button>
        <span className="draft-required" role="status">
          {invalid ? `Check ${invalid.name}` : missing.length > 0
            ? `Required: ${missing.map((column) => column.name).join(", ")}`
            : saveFailed
              ? "Couldn't create record. Try again."
              : ""}
        </span>
        <button
          type="button"
          className="button primary compact"
          disabled={saving || Boolean(invalid) || missing.length > 0}
          onClick={() => void save()}
        >
          {saving ? "Creating…" : "Create Record"}
        </button>
      </footer>
    </aside>
  );
}

function isBlankDraft(value: Value): boolean {
  if (value === "Null") return true;
  if (typeof value === "string") return true;
  if ("Text" in value) return value.Text.trim() === "";
  if ("Select" in value) return value.Select.trim() === "";
  if ("AttachmentRef" in value) return value.AttachmentRef.trim() === "";
  return false;
}

function orderedItems(items: LayoutItem[]): LayoutItem[] {
  return [...items].sort((left, right) =>
    left.y === right.y ? left.x - right.x : left.y - right.y,
  );
}

function inspectorLayout(
  items: LayoutItem[],
  table: Table,
): { fullWidth: Set<string>; hiddenLabels: Set<string> } {
  const fullWidth = new Set<string>();
  const hiddenLabels = new Set<string>();
  let section: LayoutItem | null = null;
  let fieldItems: LayoutItem[] = [];
  let shortRun: LayoutItem[] = [];

  const flushRun = () => {
    if (shortRun.length % 2 === 1) {
      const last = shortRun[shortRun.length - 1];
      if (last) fullWidth.add(last.id);
    }
    shortRun = [];
  };

  const closeSection = () => {
    if (section?.kind.kind === "section" && fieldItems.length === 1) {
      const field = fieldItems[0];
      if (
        field?.kind.kind === "field" &&
        field.kind.column.trim().toLowerCase() ===
          section.kind.title.trim().toLowerCase()
      ) {
        hiddenLabels.add(field.id);
      }
    }
    flushRun();
    fieldItems = [];
  };

  for (const item of items) {
    if (item.kind.kind === "section") {
      closeSection();
      section = item;
      continue;
    }
    if (item.kind.kind === "field") {
      fieldItems.push(item);
      const columnName = item.kind.column;
      const column = table.columns.find((candidate) => candidate.name === columnName);
      if (!column) continue;
      if (isLongField(column)) {
        flushRun();
        fullWidth.add(item.id);
      } else {
        shortRun.push(item);
      }
      continue;
    }
    flushRun();
  }
  closeSection();
  return { fullWidth, hiddenLabels };
}

function draftFullWidth(columns: Column[]): Set<string> {
  const fullWidth = new Set<string>();
  let shortRun: Column[] = [];
  const flushRun = () => {
    if (shortRun.length % 2 === 1) {
      const last = shortRun[shortRun.length - 1];
      if (last) fullWidth.add(last.id);
    }
    shortRun = [];
  };
  for (const column of columns) {
    if (isLongField(column)) {
      flushRun();
      fullWidth.add(column.id);
    } else {
      shortRun.push(column);
    }
  }
  flushRun();
  return fullWidth;
}

function defaultItems(table: Table): LayoutItem[] {
  const items: LayoutItem[] = [
    {
      id: "auto_section",
      kind: { kind: "section", title: table.name },
      x: 0,
      y: 0,
      w: 12,
      h: 1,
    },
  ];
  let y = 1;
  table.columns.forEach((column, index) => {
    items.push({
      id: `auto_${column.id}`,
      kind: { kind: "field", column: column.name },
      x: index % 2 === 0 ? 0 : 6,
      y,
      w: 6,
      h: 2,
    });
    if (index % 2 === 1) y += 3;
  });
  return items;
}
