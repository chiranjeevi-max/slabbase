import type { StoreApi } from "zustand";
import { api } from "./api";
import type { Layout } from "./bindings";
import type { AppStore } from "./storeTypes";

function draftKey(state: AppStore): string {
  return `${state.activeTable ?? ""}|${state.activeLayoutId ?? ""}`;
}

export function activeFormDraft(state: AppStore) {
  return state.formDrafts[draftKey(state)];
}

function finishSave(state: AppStore, key: string, snapshot: Layout, saved?: Layout) {
  const entry = state.formDrafts[key];
  // A replacement draft can reuse the key, but not the pending snapshot.
  if (entry?.pending !== snapshot) return {};

  const formDrafts = { ...state.formDrafts };
  delete formDrafts[key];
  if (!saved) {
    if (entry.layout) formDrafts[key] = { layout: entry.layout };
    return { formDrafts };
  }
  if (entry.layout && entry.layout !== snapshot) {
    formDrafts[`${saved.table}|${saved.id}`] = {
      layout: { ...entry.layout, id: saved.id, updated_at: saved.updated_at },
    };
  }
  return {
    formDrafts,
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
      if (layout === null) delete formDrafts[key];
      else if (mode === "replace") formDrafts[key] = { layout };
      else formDrafts[key] = { ...formDrafts[key], layout };
      set({ formDrafts });
    },

    saveLayout: async (layout) => {
      const state = get();
      const { workspaceGeneration } = state;
      const key = draftKey(state);
      const draft = state.formDrafts[key];
      if (draft?.pending) return null;
      set({ formDrafts: { ...state.formDrafts, [key]: { ...draft, pending: layout } } });

      let saved: Layout;
      try {
        saved = await api.saveLayout(layout);
      } catch (error) {
        if (get().workspaceGeneration !== workspaceGeneration) return null;
        set(finishSave(get(), key, layout));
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

      set({ schema: { ...current.schema, layouts }, ...finishSave(current, key, layout, saved) });
      try {
        const undoState = await api.undoState();
        if (get().workspaceGeneration !== workspaceGeneration) return saved;
        set({ undoState });
        notify("success", `Form ${saved.name} saved`);
      } catch (error) {
        if (get().workspaceGeneration === workspaceGeneration) notifyError(error);
      }
      return saved;
    },
  };
}
