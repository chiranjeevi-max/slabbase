import { useEffect, useMemo, useState } from "react";
import { useTransient } from "../presence";
import { api } from "../api";
import type { Layout, LayoutItem, Table, RecordBundle } from "../bindings";
import { useStore } from "../store";
import { activeFormDraft, isSavingLayout, sameLayout } from "../storeForms";
import { layoutFor } from "../storeWorkspace";
import { confirmDestructive } from "../native";
import { newItemId, portalColumns, recordTitle, valueText } from "../types";
import { Icon } from "./Icons";
import { ItemInspector, StudioItem } from "./StudioItem";
import { StudioPalette } from "./StudioPalette";
import {
  GRID_COLUMNS,
  gridItemStyle,
  MAX_GRID_ROW,
  ROW_HEIGHT,
  type GridRect,
  type StudioItemSource,
} from "./studioGeometry";

export function FormStudio() {
  const state = useStudioState();
  const { table, layout, startForm } = state;

  if (!table) {
    return <div className="canvas-empty">Select a table to design a form.</div>;
  }

  if (!layout) {
    return (
      <div className="canvas-empty">
        <span className="empty-glyph">
          <Icon name="form" size={32} strokeWidth={1.2} />
        </span>
        <h2>No form for {table.name}</h2>
        <p>Start with every field placed, then drag items on the grid.</p>
        <div className="empty-actions">
          <button type="button" className="button primary" onClick={startForm}>
            Create Form
          </button>
        </div>
      </div>
    );
  }

  return <StudioEditor state={state} table={table} layout={layout} />;
}

function StudioEditor({
  state,
  table,
  layout,
}: {
  state: ReturnType<typeof useStudioState>;
  table: Table;
  layout: Layout;
}) {
  const {
    schema,
    inspectorOpen,
    update,
    selectedId,
    setSelectedId,
    startForm,
    save,
    saving,
    dirty,
    setDragItem,
    relations,
    portalRelation,
    setPortalRelation,
    chooseLayout,
  } = state;
  const [preview, setPreview] = useState(false);
  const [palette, setPalette] = useState(true);
  const selected = layout.items.find((item) => item.id === selectedId) ?? null;

  const updateItem = (id: string, patch: Partial<LayoutItem>) => {
    update({
      ...layout,
      items: layout.items.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    });
  };

  const addItem = (source: StudioItemSource, position?: GridRect) => {
    const { kind, w, h } = source;
    const nextRow = Math.max(0, ...layout.items.map((item) => item.y + item.h)) + 1;
    const geometry = position ?? { x: 0, y: Math.min(MAX_GRID_ROW, nextRow), w, h };
    const item = { ...geometry, id: newItemId(kind.kind), kind };
    update({ ...layout, items: [...layout.items, item] });
    setSelectedId(item.id);
  };

  return (
    <div className="studio">
      <div className="studio-toolbar">
        <div className="studio-title">
          <button
            type="button"
            className="icon-control"
            disabled={preview}
            title="Toggle form elements"
            aria-label="Toggle form elements"
            aria-pressed={palette && !preview}
            onClick={() => setPalette(!palette)}
          >
            <Icon name="sidebar" size={14} />
          </button>
          <span className="studio-caption">{table.name}</span>
          <input
            className="layout-name"
            value={layout.name}
            aria-label="Form name"
            onChange={(event) => update({ ...layout, name: event.target.value })}
          />
          {dirty && (
            <span className="studio-dirty" role="status">
              Unsaved
            </span>
          )}
        </div>
        <div className="studio-actions">
          <div className="segmented studio-mode">
            <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>
              Design
            </button>
            <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>
              Preview
            </button>
          </div>
          <select
            className="select toolbar-select"
            value={layout.id}
            aria-label="Form layout"
            onChange={(event) => chooseLayout(event.target.value)}
          >
            {schema?.layouts
              .filter((candidate) => candidate.table === table.name)
              .map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            {layout.id === "" && <option value="">Unsaved Form</option>}
          </select>
          <button
            type="button"
            className="button compact"
            onClick={() => {
              setPreview(false);
              startForm();
            }}
          >
            New Form
          </button>
          <button type="button" className="button primary compact" onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Save Form"}
          </button>
        </div>
      </div>

      <div className="studio-body">
        {preview ? (
          <FormPreview table={table} layout={layout} />
        ) : (
          <>
            {palette && (
              <StudioPalette
                table={table}
                layout={layout}
                onDragItem={setDragItem}
                addItem={addItem}
                portalRelation={portalRelation}
                setPortalRelation={setPortalRelation}
                relations={relations}
              />
            )}

            <StudioCanvas
              state={state}
              layout={layout}
              table={table}
              addItem={addItem}
              updateItem={updateItem}
            />

            {inspectorOpen && (
              <aside className="studio-inspector" aria-label="Form item inspector">
                <header className="inspector-header">
                  <span>Inspector</span>
                </header>
                {selected ? (
                  <ItemInspector
                    item={state.guide ? { ...selected, ...state.guide } : selected}
                    table={table}
                    relations={relations}
                    onChange={(patch) => updateItem(selected.id, patch)}
                    onRemove={() => {
                      update({
                        ...layout,
                        items: layout.items.filter((item) => item.id !== selected.id),
                      });
                      setSelectedId(null);
                    }}
                  />
                ) : (
                  <div className="inspector-body">
                    <p className="inspector-hint">
                      Select an item on the canvas to adjust its position.
                    </p>
                  </div>
                )}
              </aside>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const PREVIEW_ROWS = 5;

function FormPreview({ table, layout }: { table: Table; layout: Layout }) {
  const id = useStore((state) => state.selectedId ?? state.rows[0]?.id);
  const schema = useStore((state) => state.schema);
  const revision = useStore((state) => state.historyTick + state.saveTick);
  const [bundle, setBundle] = useState<RecordBundle | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (id === undefined) return;
    let active = true;
    setFailed(false);
    setBundle(null);
    void api.readBundle(table.name, id, PREVIEW_ROWS).then(
      (result) => {
        if (active) setBundle(result);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [table.name, id, revision, schema?.tables, schema?.relations]);
  if (id === undefined || !bundle || bundle.record.id !== id) {
    return (
      <div className="canvas-empty" role="status">
        {id === undefined
          ? "Select a record in Table to preview this form."
          : failed
            ? "Couldn’t read this record. Select another record in Table."
            : "Loading preview…"}
      </div>
    );
  }
  const height = Math.max(520, ...layout.items.map((item) => (item.y + item.h) * ROW_HEIGHT + 32));
  return (
    <div className="canvas-wrap">
      <p className="preview-title">{recordTitle(table, bundle.record)} · Read-only preview</p>
      <div className="canvas form-preview" style={{ height }}>
        {layout.items.map((item) => {
          const kind = item.kind;
          if (kind.kind === "portal") {
            const rows = bundle.portals[kind.relation] ?? [];
            const child = schema?.relations.find(
              (relation) => relation.name === kind.relation,
            )?.child_table;
            const columns = portalColumns(schema?.tables.find((t) => t.name === child), kind.columns)
              .map((column) => column.name);
            return (
              <div className="preview-item" key={item.id} style={gridItemStyle(item)}>
                <strong>{kind.relation}</strong>
                <table style={{ minWidth: columns.length * 88 }}>
                  <thead>
                    <tr>
                      {columns.map((name) => (
                        <th key={name}>{name}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, Math.min(kind.rows, PREVIEW_ROWS)).map((row) => (
                      <tr key={row.id}>
                        {columns.map((name) => (
                          <td key={name} dir="auto">
                            {valueText(row.values[name]) || "—"}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!rows.length && <span>No related records</span>}
              </div>
            );
          }
          return (
            <div className="preview-item" key={item.id} style={gridItemStyle(item)}>
              {kind.kind === "field" ? (
                <>
                  <span className="field-label">{kind.column}</span>
                  <div dir="auto">{valueText(bundle.record.values[kind.column]) || "—"}</div>
                </>
              ) : kind.kind === "section" ? (
                <div className="studio-section">
                  {kind.title}
                  <span className="form-rule" />
                </div>
              ) : (
                kind.text
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function useStudioState() {
  const schema = useStore((state) => state.schema);
  const activeTable = useStore((state) => state.activeTable);
  const activeLayoutId = useStore((state) => state.activeLayoutId);
  const inspectorOpen = useStore((state) => state.inspectorOpen);
  const saveLayout = useStore((state) => state.saveLayout);
  const setFormStatus = useStore((state) => state.setFormStatus);
  const draft = useStore(activeFormDraft);
  const update = useStore((state) => state.setFormDraft);
  const layout =
    draft?.layout ??
    schema?.layouts.find((item) => item.id === activeLayoutId && item.table === activeTable) ??
    layoutFor(schema, activeTable);
  const dirty = useMemo(() => {
    if (!draft) return false;
    const saved = schema?.layouts.find((item) => item.id === draft.layout.id);
    return !saved || !sameLayout(draft.layout, saved);
  }, [draft, schema]);
  const saving = useStore((state) => layout !== null && isSavingLayout(state, layout));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [snap, setSnap] = useState<GridRect | null>(null);
  const [dragItem, setCurrentDragItem] = useState<StudioItemSource | null>(null);
  const [guide, setGuide] = useState<GridRect | null>(null);

  const table = schema?.tables.find((candidate) => candidate.name === activeTable);
  const relations = useMemo(
    () => schema?.relations.filter((relation) => relation.parent_table === activeTable) ?? [],
    [schema, activeTable],
  );
  const [portalRelation, setPortalRelation] = useState(relations[0]?.name ?? "");

  const setDragItem = (item: StudioItemSource | null) => {
    setCurrentDragItem(item);
    setSnap(null);
  };

  const replaceDraft = async (next: Layout | null) => {
    if (draft && dirty) {
      const message = next
        ? "Discard the unsaved form changes and start a new form?"
        : "Discard the unsaved form and return to the saved one?";
      if (!(await confirmDestructive(message, "Discard Changes", "Discard"))) return;
      // Only the same draft and edits in the active workspace slot were confirmed.
      const active = activeFormDraft(useStore.getState());
      if (active?.token !== draft.token || active.layout !== draft.layout) return;
    }
    setSelectedId(null);
    update(next, "replace");
  };

  const chooseLayout = (id: string) => {
    // A new draft occupies the saved layout's slot until its first save.
    if (id === activeLayoutId && layout?.id === "") {
      void replaceDraft(null);
      return;
    }
    setSelectedId(null);
    useStore.getState().selectLayout(id);
  };

  const startForm = () => {
    if (table) void replaceDraft(defaultLayout(table));
  };

  const save = () => {
    if (layout) void saveLayout(layout);
  };

  useEffect(() => {
    setPortalRelation((current) =>
      relations.some((relation) => relation.name === current) ? current : (relations[0]?.name ?? ""),
    );
  }, [relations]);

  useEffect(() => {
    if (!layout) {
      setFormStatus(null);
      return;
    }
    setFormStatus({ name: layout.name, items: layout.items.length });
    return () => setFormStatus(null);
  }, [layout, setFormStatus]);

  return {
    schema,
    inspectorOpen,
    layout,
    update,
    startForm,
    selectedId,
    setSelectedId,
    snap,
    setSnap,
    dragItem,
    setDragItem,
    save,
    saving,
    dirty,
    guide,
    setGuide,
    table,
    relations,
    portalRelation,
    setPortalRelation,
    chooseLayout,
  };
}

function StudioCanvas({
  state,
  layout,
  table,
  addItem,
  updateItem,
}: {
  state: ReturnType<typeof useStudioState>;
  layout: Layout;
  table: Table;
  addItem: (source: StudioItemSource, position: GridRect) => void;
  updateItem: (id: string, patch: Partial<LayoutItem>) => void;
}) {
  const {
    dragItem,
    setDragItem,
    snap,
    setSnap,
    guide,
    setGuide,
    selectedId,
    setSelectedId,
    schema,
    relations,
  } = state;
  const resize = useTransient(guide);
  const canvasHeight = Math.max(
    520,
    Math.max(guide ? guide.y + guide.h : 0, ...layout.items.map((item) => item.y + item.h)) * ROW_HEIGHT + 80,
  );

  const dropPosition = (event: React.DragEvent<HTMLDivElement>, { w, h }: StudioItemSource) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!(rect.width > 0)) return null;
    const rawX = ((event.clientX - rect.left) / rect.width) * GRID_COLUMNS;
    const zoom = rect.width / event.currentTarget.offsetWidth;
    const rawY = (event.clientY - rect.top) / (ROW_HEIGHT * zoom);
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return null;
    return {
      x: Math.max(0, Math.min(GRID_COLUMNS - w, Math.round(rawX))),
      y: Math.max(0, Math.min(MAX_GRID_ROW, Math.floor(rawY))),
      w,
      h,
    };
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (!dragItem) return;
    event.preventDefault();
    setDragItem(null);
    const position = dropPosition(event, dragItem);
    if (!position) return;
    if (dragItem.id) {
      updateItem(dragItem.id, { x: position.x, y: position.y });
    } else {
      addItem(dragItem, position);
    }
  };

  return (
    <div className="canvas-wrap">
      <div
        className={`canvas ${dragItem ? "dragging" : ""}`}
        style={{ height: canvasHeight }}
        onDragOver={(event) => {
          if (!dragItem) return;
          event.preventDefault();
          setSnap(dropPosition(event, dragItem));
        }}
        onDragLeave={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          ) {
            setSnap(null);
          }
        }}
        onDrop={handleDrop}
        onClick={() => setSelectedId(null)}
      >
        {snap && <div className="snap-preview" style={gridItemStyle(snap)} />}
        {(snap || guide) && (
          <AlignmentGuides
            rect={(snap ?? guide)!}
            items={layout.items}
            exclude={dragItem?.id ?? selectedId}
          />
        )}
        {layout.items.map((item) => (
          <StudioItem
            key={item.id}
            item={item}
            table={table}
            schemaRelations={relations}
            schema={schema}
            selected={item.id === selectedId}
            onSelect={() => {
              setSelectedId(item.id);
              useStore.getState().setInspectorOpen(true);
            }}
            onDragState={setDragItem}
            onResize={(patch) => updateItem(item.id, patch)}
            preview={item.id === selectedId ? guide : null}
            onGuide={setGuide}
          />
        ))}
        {resize.value && (
          <div
            ref={resize.ref}
            className={`resize-guide-box ${resize.className}`}
            data-align-start={resize.value.x + resize.value.w <= 2}
            aria-hidden="true"
            style={gridItemStyle(resize.value)}
          >
            <span>
              {resize.value.w} × {resize.value.h}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

function AlignmentGuides({
  rect,
  items,
  exclude,
}: {
  rect: GridRect;
  items: LayoutItem[];
  exclude: string | null;
}) {
  const others = items.filter((item) => item.id !== exclude);
  const x = [rect.x, rect.x + rect.w].find((edge) =>
    others.some((item) => item.x === edge || item.x + item.w === edge),
  );
  const y = [rect.y, rect.y + rect.h].find((edge) =>
    others.some((item) => item.y === edge || item.y + item.h === edge),
  );
  return (
    <>
      {x !== undefined && <span className="guide-x" style={{ left: (x * 100) / GRID_COLUMNS + "%" }} />}
      {y !== undefined && <span className="guide-y" style={{ top: y * ROW_HEIGHT }} />}
    </>
  );
}

function defaultLayout(table: Table): Layout {
  const items: LayoutItem[] = [
    {
      id: newItemId("section"),
      kind: { kind: "section", title: table.name },
      x: 0,
      y: 0,
      w: 12,
      h: 1,
    },
  ];
  let y = 2;
  table.columns.forEach((column, index) => {
    items.push({
      id: newItemId("field"),
      kind: { kind: "field", column: column.name },
      x: index % 2 === 0 ? 0 : 6,
      y,
      w: 6,
      h: 2,
    });
    if (index % 2 === 1) y += 3;
  });
  return {
    id: "",
    name: `${table.name} Form`,
    table: table.name,
    grid: { columns: 12, row_height: 28 },
    items,
    updated_at: Date.now(),
  };
}
