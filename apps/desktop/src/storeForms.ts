import type { StoreApi } from "zustand";
import { api } from "./api";
import type { Layout, LayoutItemKind } from "./bindings";
import type { AppStore, FormDraft } from "./storeTypes";

function draftKey(state: AppStore): string {
  return `${state.activeTable ?? ""}|${state.activeLayoutId ?? ""}`;
}

export function activeFormDraft(state: AppStore) {
  return state.formDrafts[draftKey(state)];
}

function sameContent(a: LayoutItemKind, b: LayoutItemKind): boolean {
  if (a === b) return true;
  switch (a.kind) {
    case "field": return b.kind === "field" && a.column === b.column;
    case "label": return b.kind === "label" && a.text === b.text;
    case "section": return b.kind === "section" && a.title === b.title;
    case "portal":
      return b.kind === "portal" && a.relation === b.relation && a.rows === b.rows
        && a.columns.length === b.columns.length && a.columns.every((name, i) => name === b.columns[i]);
  }
}

// A schema reload can change the timestamp and object key order without an edit.
export function sameLayout(a: Layout, b: Layout): boolean {
  if (a === b) return true;
  return a.name === b.name && a.table === b.table
    && a.grid.columns === b.grid.columns && a.grid.row_height === b.grid.row_height
    && a.items.length === b.items.length && a.items.every((item, i) => {
      const other = b.items[i];
      return item === other || (other !== undefined && item.id === other.id
        && item.x === other.x && item.y === other.y && item.w === other.w && item.h === other.h
        && sameContent(item.kind, other.kind));
    });
}

export function formHistory(state: AppStore) {
  return state.view === "form" && !state.auditOpen ? activeFormDraft(state) : undefined;
}

// Layout edits are local until Save Form. Never fall through to a database
// undo when the active draft's history is exhausted.
export function stepFormHistory(state: AppStore, direction: "undo" | "redo") {
  const draft = formHistory(state);
  if (!draft) return null;
  const { past = [], future = [], layout } = draft;
  const undo = direction === "undo";
  const next = (undo ? past : future).at(-1);
  if (!next) return {};
  const updated: FormDraft = {
    ...draft,
    layout: next,
    past: undo ? past.slice(0, -1) : [...past, layout],
    future: undo ? [...future, layout] : future.slice(0, -1),
  };
  return { formDrafts: { ...state.formDrafts, [draftKey(state)]: updated } };
}

export function isSavingLayout(state: AppStore, layout: Layout): boolean {
  // Saved IDs are unique across the workspace. New forms have only a draft token.
  const token = activeFormDraft(state)?.token;
  return state.pendingFormSaves.some((pending) =>
    layout.id ? pending.layout.id === layout.id : pending.token === token,
  );
}

function finishSave(state: AppStore, key: string, snapshot: FormDraft, saved?: Layout) {
  const pendingFormSaves = state.pendingFormSaves.filter((pending) => pending !== snapshot);
  const draft = state.formDrafts[key];
  if (!saved || draft?.token !== snapshot.token) return { pendingFormSaves };

  const formDrafts = { ...state.formDrafts };
  delete formDrafts[key];
  if (draft.layout !== snapshot.layout) {
    // The submitted layout marks the boundary between committed edits and
    // edits made while saving. It may already have aged out of the undo limit.
    const past = draft.past ?? [];
    const boundary = past.lastIndexOf(snapshot.layout);
    const rebase = (layout: Layout) => ({ ...layout, id: saved.id, updated_at: saved.updated_at });
    formDrafts[`${saved.table}|${saved.id}`] = {
      token: draft.token,
      past: boundary < 0 ? past.map(rebase) : [saved, ...past.slice(boundary + 1).map(rebase)],
      layout: rebase(draft.layout),
    };
  }
  return {
    formDrafts,
    pendingFormSaves,
    activeLayoutId: draftKey(state) === key ? saved.id : state.activeLayoutId,
  };
}

export function formActions({
  set,
  get,
  notify,
  notifyError,
}: {
  set: StoreApi<AppStore>["setState"];
  get: StoreApi<AppStore>["getState"];
  notify: AppStore["notify"];
  notifyError: (error: unknown) => void;
}): Pick<AppStore, "setFormDraft" | "saveLayout"> {
  return {
    setFormDraft: (layout, mode = "edit") => {
      const state = get();
      const key = draftKey(state);
      const formDrafts = { ...state.formDrafts };
      if (layout === null) {
        delete formDrafts[key];
      } else {
        const previous = mode === "edit" ? formDrafts[key] : undefined;
        const base = previous?.layout ?? state.schema?.layouts.find((item) => item.id === layout.id);
        const past = base ? [...(previous?.past ?? []), base].slice(-80) : [];
        formDrafts[key] = { token: previous?.token ?? Symbol(), layout, past };
      }
      set({ formDrafts });
    },

    saveLayout: async (layout) => {
      const state = get();
      const { workspaceGeneration } = state;
      const key = draftKey(state);
      if (!state.schema || isSavingLayout(state, layout)) return null;
      const snapshot = { token: state.formDrafts[key]?.token ?? Symbol(), layout };
      set({ pendingFormSaves: [...state.pendingFormSaves, snapshot] });

      let saved: Layout;
      try {
        saved = await api.saveLayout(layout);
      } catch (error) {
        if (get().workspaceGeneration !== workspaceGeneration) return null;
        set(finishSave(get(), key, snapshot));
        notifyError(error);
        return null;
      }

      const current = get();
      if (current.workspaceGeneration !== workspaceGeneration || !current.schema) return null;
      // Publish the committed ID even if the subsequent undo-state read fails.
      const layouts = [...current.schema.layouts];
      const index = layouts.findIndex((item) => item.id === saved.id);
      if (index < 0) layouts.push(saved);
      else layouts[index] = saved;

      const schema = { ...current.schema, layouts };
      set({ schema, ...finishSave(current, key, snapshot, saved) });
      // A later save or history command owns the next undo-state read.
      const isCurrent = () => get().schema === schema && get().historyTick === current.historyTick;
      try {
        const undoState = await api.undoState();
        if (!isCurrent()) return saved;
        set({ undoState });
        notify("success", `Form ${saved.name} saved`);
      } catch (error) {
        if (isCurrent()) notifyError(error);
      }
      return saved;
    },
  };
}
