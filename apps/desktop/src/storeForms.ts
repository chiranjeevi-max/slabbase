import type { StoreApi } from "zustand";
import { api } from "./api";
import type { Layout } from "./bindings";
import type { AppStore, FormDraft } from "./storeTypes";

function draftKey(state: AppStore): string {
  return `${state.activeTable ?? ""}|${state.activeLayoutId ?? ""}`;
}

export function activeFormDraft(state: AppStore) {
  return state.formDrafts[draftKey(state)];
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
  const saved = state.schema?.layouts.find((item) => item.id === next.id);
  const updated: FormDraft = {
    ...draft,
    layout: next,
    clean: next === saved,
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
    formDrafts[`${saved.table}|${saved.id}`] = {
      token: draft.token,
      past: [saved],
      layout: { ...draft.layout, id: saved.id, updated_at: saved.updated_at },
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
