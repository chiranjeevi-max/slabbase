import { EMPTY_WORKSPACE, firstEditableColumn, layoutFor, workspaceActions } from "./storeWorkspace";
import { schemaActions } from "./storeSchema";
import { recordActions } from "./storeRecords";
import { formActions, formHistory } from "./storeForms";
import { create } from "zustand";
import { api, SlabError } from "./api";
import { createRowView, EMPTY_ROW_VIEW, pageQuery } from "./rowView";
import { isComputedColumn } from "./types";
import {
  applyAppearance,
  initialAppearance,
  mergeAppearance,
  resolveTheme,
  saveAppearance,
} from "./appearance";
import type { Filter, PageQuery, SortSpec, UndoState } from "./bindings";

import type { AppStore, Tone, Toast } from "./storeTypes";

export type { AppStore, FormStatus, Tone, Toast } from "./storeTypes";
export { appliedFilterText, rowTotal } from "./rowView";

const inspectorRequest = { token: 0 };
let toastCounter = 0;

function describeError(error: unknown): { message: string; code?: string } {
  if (error instanceof SlabError) return { message: error.message, code: error.code };
  if (error instanceof Error) return { message: error.message };
  return { message: "Unexpected failure" };
}

export function errorText(error: unknown): string {
  const described = describeError(error);
  return described.code ? `${described.code}: ${described.message}` : described.message;
}

/** Rows one export or print page asks storage for. */
const EXPORT_LIMIT = 500;

/** The current Query, as a bounded walk for export and print. */
export function exportQuery(state: Pick<AppStore, "activeTable" | "sort" | "filters">): PageQuery {
  return pageQuery(state, null, EXPORT_LIMIT);
}

/**
 * The column the filter box searches: the user's pick for this table, else
 * the applied filter's column, else the table's first filterable column.
 * "id" is only the fallback for a table with nothing else to filter.
 */
export function filterColumnFor(state: AppStore): string {
  const fallback = state.filters[0]?.column ?? firstEditableColumn(state.schema, state.activeTable);
  const choice = state.filterChoice;
  if (!choice || choice.table !== state.activeTable || choice.column === "id") return fallback;
  const columns = state.schema?.tables.find((table) => table.name === state.activeTable)?.columns;
  const filterable = columns?.some(
    (column) => column.name === choice.column && !isComputedColumn(column),
  );
  return filterable ? choice.column : fallback;
}

export const useStore = create<AppStore>((set, get) => {
  const notify = (tone: Tone, message: string, code?: string) => {
    const toast: Toast = { id: ++toastCounter, tone, message, code };
    set({ toast });
    window.setTimeout(() => {
      set((state) => (state.toast?.id === toast.id ? { toast: null } : {}));
    }, 4_800);
  };

  const notifyError = (error: unknown) => {
    const described = describeError(error);
    notify("error", described.message, described.code);
  };

  const rows = createRowView(get, set, (query) => api.pageRows(query));
  const requests = { tableWrites: new Set<Promise<unknown>>(), latestSwitch: null };

  return {
    ...recordActions({ set, get, notify, notifyError, inspectorRequest, rows }),
    ...formActions({ set, get, notify, notifyError }),
    ...schemaActions({ set, get, notify, notifyError, rows, requests }),
    ...workspaceActions({ set, get, notify, notifyError, rows, requests }),
    ...EMPTY_WORKSPACE,
    ...EMPTY_ROW_VIEW,
    workspaceGeneration: 0,
    booting: true,
    busy: false,
    appearance: initialAppearance,
    resolvedTheme: resolveTheme(initialAppearance.theme),
    appearanceOpen: false,
    toast: null,

    inspectorOpen: false,
    selectedId: null,
    bundle: null,
    bundleTable: null,
    creating: false,
    historyOpen: false,
    recordHistory: [],
    historyLoading: false,

    saveTick: 0,
    historyTick: 0,

    notify,
    clearToast: () => set({ toast: null }),

    setAppearance: (patch) => {
      const appearance = mergeAppearance(get().appearance, patch);
      saveAppearance(appearance);
      const resolvedTheme = applyAppearance(appearance);
      set({ appearance, resolvedTheme });
    },

    setAppearanceOpen: (open) => set({ appearanceOpen: open }),

    setFormStatus: (status) => set({ formStatus: status }),

    selectTable: async (table) => {
      const state = get();
      const target = state.schema?.tables.find((item) => item.name === table);
      const resume = target && state.recordDrafts[target.id];
      if (state.activeTable === table) {
        if (resume && state.selectedId === null) get().beginCreate();
        else if (state.view !== "table") get().setView("table");
        return;
      }
      get().closeRecord();
      set({ activeLayoutId: layoutFor(state.schema, table)?.id ?? null, view: "table" });
      const loading = rows.changeQuery({ activeTable: table });
      if (resume) get().beginCreate();
      await loading;
    },

    selectLayout: (id) => {
      set({ activeLayoutId: id, view: "form", inspectorOpen: true });
    },

    setView: (view) => {
      if (view === "table") {
        const state = get();
        set({
          view,
          inspectorOpen: state.selectedId !== null || state.creating,
        });
      } else if (view === "form") set({ view, inspectorOpen: true });
      else set({ view, inspectorOpen: false });
    },

    toggleInspector: () => set((state) => ({ inspectorOpen: !state.inspectorOpen })),

    setInspectorOpen: (open) => set({ inspectorOpen: open }),

    setSort: async (column) => {
      const current = get().sort[0];
      const sort: SortSpec[] =
        current?.column === column
          ? [{ column, direction: current.direction === "asc" ? "desc" : "asc" }]
          : [{ column, direction: "asc" }];
      await rows.changeQuery({ sort });
    },

    setFilterColumn: (column) => {
      const table = get().activeTable;
      if (table) set({ filterChoice: { table, column } });
    },

    applyFilter: async (text) => {
      // The box may hold stray spaces; match what the user means.
      const value = text.trim();
      const filters: Filter[] = value
        ? [{ column: filterColumnFor(get()), op: "contains", value: { Text: value } }]
        : [];
      await rows.changeQuery({ filters });
    },

    clearFilter: () => rows.changeQuery({ filters: [] }),

    refreshRows: rows.refresh,

    applyIndexHint: async () => {
      const hint = get().indexHint;
      if (!hint) return;
      try {
        await api.createIndex(hint.table, hint.column);
        rows.dismissIndexHint();
        await rows.refresh();
        notify("success", `Index created on ${hint.column}`);
      } catch (error) {
        notifyError(error);
      }
    },

    dismissIndexHint: rows.dismissIndexHint,

    loadMore: rows.loadMore,

    setPaletteOpen: (open) => set({ paletteOpen: open }),
    setSchemaOpen: (open) => set({ schemaOpen: open }),
    openSchema: (tab, table) =>
      set({
        schemaOpen: true,
        schemaTab: tab,
        schemaTargetTable: table ?? get().activeTable,
      }),
    setImportOpen: (open) => set({ importOpen: open }),
    setPrintOpen: (open) => set({ printOpen: open }),
  };
});

// History can only act on layouts once their committed IDs are in the picker.
export function useUndoState(): UndoState {
  const undo = useStore((state) => state.undoState);
  const saving = useStore((state) => state.pendingFormSaves.length > 0);
  const draft = useStore(formHistory);
  if (saving) return { ...undo, can_undo: false, can_redo: false };
  if (!draft) return undo;
  const depth = draft.past?.length ?? 0;
  return {
    depth, can_undo: depth > 0, can_redo: Boolean(draft.future?.length),
    undo_label: "form edit", redo_label: "form edit",
  };
}

if (typeof window !== "undefined") {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", () => {
    const state = useStore.getState();
    if (state.appearance.theme !== "system") return;
    const resolvedTheme = applyAppearance(state.appearance);
    useStore.setState({ resolvedTheme });
  });

  const transparency = window.matchMedia("(prefers-reduced-transparency: reduce)");
  transparency.addEventListener("change", () => {
    const state = useStore.getState();
    const resolvedTheme = applyAppearance(state.appearance);
    useStore.setState({ resolvedTheme });
  });
}
