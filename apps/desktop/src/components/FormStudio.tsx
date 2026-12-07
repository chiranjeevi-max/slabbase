import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Layout, LayoutItem, Table } from "../bindings";
import { useStore } from "../store";
import { confirmDestructive } from "../native";
import { newItemId } from "../types";
import { Icon } from "./Icons";
import { ItemInspector, StudioItem } from "./StudioItem";
import { StudioPalette } from "./StudioPalette";
import {
  GRID_COLUMNS, gridItemStyle, MAX_GRID_ROW, ROW_HEIGHT, type GridRect, type StudioItemSource,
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
          <button
            type="button"
            className="button primary"
            onClick={startForm}
          >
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
    schema, inspectorOpen, update, selectedId, setSelectedId, startForm, save, saving,
    dirty, setDragItem, relations, portalRelation, setPortalRelation, chooseLayout,
  } = state;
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
            onClick={startForm}
          >
            New Form
          </button>
          <button
            type="button"
            className="button primary compact"
            onClick={() => void save()}
            disabled={saving}
          >
            {saving ? "Saving…" : "Save Form"}
          </button>
        </div>
      </div>

      <div className="studio-body">
        <StudioPalette
          table={table}
          layout={layout}
          onDragItem={setDragItem}
          addItem={addItem}
          portalRelation={portalRelation}
          setPortalRelation={setPortalRelation}
          relations={relations}
        />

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
                item={selected}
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
      </div>
    </div>
  );

}

// Bumped when New Form or a confirmed discard replaces a key's draft, so a save
// that finishes later never hands its id to an unrelated draft.
const draftEpochs = new Map<string, number>();

// Drafts outlive the editor. When a save lands, the draft it came from takes
// the saved id, even if the user has left Form view, so the next save
// updates that layout instead of creating another. Returns the moved draft
// when the user kept editing during the save.
function settleDraft(draftKey: string, snapshot: Layout, saved: Layout): Layout | undefined {
  let moved: Layout | undefined;
  useStore.setState((state) => {
    const draft = state.formDrafts[draftKey];
    if (!draft) return {};
    const formDrafts = { ...state.formDrafts };
    delete formDrafts[draftKey];
    if (draft !== snapshot) {
      moved = { ...draft, id: saved.id, updated_at: saved.updated_at };
      formDrafts[`${saved.table}|${saved.id}`] = moved;
    }
    return { formDrafts };
  });
  return moved;
}

function useStudioState() {
  const schema = useStore((state) => state.schema);
  const activeTable = useStore((state) => state.activeTable);
  const activeLayoutId = useStore((state) => state.activeLayoutId);
  const inspectorOpen = useStore((state) => state.inspectorOpen);
  const saveLayout = useStore((state) => state.saveLayout);
  const setFormStatus = useStore((state) => state.setFormStatus);
  const [layout, setCurrentLayout] = useState<Layout | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [snap, setSnap] = useState<GridRect | null>(null);
  const [dragItem, setCurrentDragItem] = useState<StudioItemSource | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [guide, setGuide] = useState<GridRect | null>(null);
  const layoutRef = useRef<Layout | null>(null);
  const loadedLayout = useRef<{ key: string; updatedAt: number } | null>(null);
  const dirtyRef = useRef(false);
  const pendingSave = useRef<Layout | null>(null);
  const setLayout = useCallback((next: Layout | null) => {
    layoutRef.current = next;
    setCurrentLayout(next);
  }, []);

  const table = schema?.tables.find((candidate) => candidate.name === activeTable);
  const relations = useMemo(
    () => schema?.relations.filter((relation) => relation.parent_table === activeTable) ?? [],
    [schema, activeTable],
  );
  const [portalRelation, setPortalRelation] = useState<string>("");
  const key = `${activeTable ?? ""}|${activeLayoutId ?? ""}`;

  const setDragItem = (item: StudioItemSource | null) => {
    setCurrentDragItem(item);
    setSnap(null);
  };

  // The draft also lives in the store so leaving Form view, switching tables,
  // or dropping below the compact width does not lose it with this component.
  const storeDraft = (draftKey: string, draft: Layout | null) => {
    useStore.setState((state) => {
      const formDrafts = { ...state.formDrafts };
      if (draft) formDrafts[draftKey] = draft;
      else delete formDrafts[draftKey];
      return { formDrafts };
    });
  };

  const update = (next: Layout) => {
    dirtyRef.current = true;
    setDirty(true);
    setLayout(next);
    storeDraft(key, next);
  };

  const loadSaved = (existing: Layout | null, updatedAt: number) => {
    setLayout(existing);
    setSelectedId(null);
    setCurrentDragItem(null);
    setSnap(null);
    setGuide(null);
    setPortalRelation(relations[0]?.name ?? "");
    loadedLayout.current = { key, updatedAt };
    dirtyRef.current = false;
    setDirty(false);
    pendingSave.current = null;
  };

  const chooseLayout = (id: string) => {
    // A new form for a table that already has one keeps the saved layout's
    // id as the active one, so picking it changes nothing in the store.
    // Treat that pick as "go back to the saved form" and discard the draft.
    if (id !== activeLayoutId || layoutRef.current?.id !== "") {
      useStore.getState().selectLayout(id);
      return;
    }
    void confirmDestructive(
      "Discard the unsaved form and return to the saved one?",
      "Discard Changes",
      "Discard",
    ).then((ok) => {
      if (!ok) return;
      draftEpochs.set(key, (draftEpochs.get(key) ?? 0) + 1);
      storeDraft(key, null);
      const existing = schema?.layouts.find((candidate) => candidate.id === id) ?? null;
      loadSaved(existing, existing?.updated_at ?? -1);
    });
  };

  const startForm = () => {
    if (!table) return;
    const begin = () => {
      pendingSave.current = null;
      draftEpochs.set(key, (draftEpochs.get(key) ?? 0) + 1);
      setSelectedId(null);
      update(defaultLayout(table));
    };
    if (!dirty) {
      begin();
      return;
    }
    void confirmDestructive(
      "Discard the unsaved form changes and start a new form?",
      "Discard Changes",
      "Discard",
    ).then((ok) => {
      if (ok) begin();
    });
  };

  const save = async () => {
    const snapshot = layoutRef.current;
    if (!snapshot) return;
    const draftKey = key;
    const epoch = draftEpochs.get(draftKey) ?? 0;
    pendingSave.current = snapshot;
    // Keep the live draft mounted through the metadata refresh inside saveLayout.
    dirtyRef.current = true;
    setSaving(true);
    const saved = await saveLayout(snapshot);
    setSaving(false);
    const moved =
      saved && (draftEpochs.get(draftKey) ?? 0) === epoch
        ? settleDraft(draftKey, snapshot, saved)
        : undefined;
    const current = useStore.getState();
    if (pendingSave.current !== snapshot || current.view !== "form"
      || current.activeTable !== activeTable || current.activeLayoutId !== activeLayoutId) {
      // The editor is gone, but the user picked no other form: the saved one
      // is what Form view should open next.
      if (saved && current.view !== "form" && current.activeTable === activeTable
        && current.activeLayoutId === activeLayoutId
        && (draftEpochs.get(draftKey) ?? 0) === epoch) {
        useStore.setState({ activeLayoutId: saved.id });
      }
      return;
    }
    pendingSave.current = null;
    const draft = layoutRef.current;
    if (!saved || !draft) return;

    const editedSinceSave = draft !== snapshot;
    const savedKey = `${saved.table}|${saved.id}`;
    const next = editedSinceSave
      ? (moved ?? { ...draft, id: saved.id, updated_at: saved.updated_at })
      : saved;
    dirtyRef.current = editedSinceSave;
    setDirty(editedSinceSave);
    loadedLayout.current = { key: savedKey, updatedAt: saved.updated_at };
    setLayout(next);
    if (current.activeLayoutId !== saved.id) useStore.setState({ activeLayoutId: saved.id });
  };

  useEffect(() => {
    const existing =
      schema?.layouts.find(
        (candidate) => candidate.id === activeLayoutId && candidate.table === activeTable,
      ) ?? schema?.layouts.find((candidate) => candidate.table === activeTable);
    const updatedAt = existing?.updated_at ?? -1;
    const loaded = loadedLayout.current;
    if (
      loaded &&
      loaded.key === key &&
      layoutRef.current !== null &&
      (dirtyRef.current || loaded.updatedAt === updatedAt)
    ) {
      // Keep local form edits and selection when a schema refresh leaves this
      // layout unchanged. Only the portal picker needs the current relations.
      const names = relations.map((relation) => relation.name);
      setPortalRelation((current) =>
        names.includes(current) ? current : (names[0] ?? ""),
      );
      return;
    }
    loadSaved(existing ?? null, updatedAt);
    const draft = useStore.getState().formDrafts[key];
    if (draft) {
      setLayout(draft);
      dirtyRef.current = true;
      setDirty(true);
    }
  }, [schema, activeTable, activeLayoutId, key, relations, setLayout]);

  useEffect(() => () => {
    pendingSave.current = null;
  }, []);

  useEffect(() => {
    if (!layout) {
      setFormStatus(null);
      return;
    }
    setFormStatus({ name: layout.name, items: layout.items.length });
    return () => setFormStatus(null);
  }, [layout, setFormStatus]);

  return {
    schema, inspectorOpen, layout, update, startForm, selectedId, setSelectedId,
    snap, setSnap, dragItem, setDragItem, save, saving, dirty, guide, setGuide,
    table, relations, portalRelation, setPortalRelation, chooseLayout,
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
    dragItem, setDragItem, snap, setSnap, guide, setGuide,
    selectedId, setSelectedId, schema, relations,
  } = state;
  const canvasHeight = Math.max(
    520,
    Math.max(0, ...layout.items.map((item) => item.y + item.h)) * ROW_HEIGHT + 80,
  );

  const dropPosition = (event: React.DragEvent<HTMLDivElement>, { w, h }: StudioItemSource) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!(rect.width > 0)) return null;
    const rawX = ((event.clientX - rect.left) / rect.width) * GRID_COLUMNS;
    const rawY = (event.clientY - rect.top) / ROW_HEIGHT;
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
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
            setSnap(null);
          }
        }}
        onDrop={handleDrop}
        onClick={() => setSelectedId(null)}
      >
        {snap && <div className="snap-preview" style={gridItemStyle(snap)} />}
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
            onGuide={setGuide}
          />
        ))}
        {guide && (
          <div className="resize-guide-box" style={gridItemStyle(guide)}>
            <span>
              {guide.w} × {guide.h}
            </span>
          </div>
        )}
      </div>
    </div>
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
