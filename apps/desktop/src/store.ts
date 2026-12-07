import { firstEditableColumn, layoutFor, workspaceActions } from "./storeWorkspace";
import { schemaActions } from "./storeSchema";
import { recordActions } from "./storeRecords";
import { create } from "zustand";
import { api, frameRecords, isCancelledError, SlabError } from "./api";
import {
  applyAppearance,
  initialAppearance,
  mergeAppearance,
  resolveTheme,
  saveAppearance,
} from "./appearance";
import type {
  Filter,
  PageQuery,
  SortSpec,
  UndoState,
} from "./bindings";

import type { AppStore, Tone, Toast } from "./storeTypes";

export type { AppStore, FormStatus, Tone, Toast } from "./storeTypes";

const PAGE_SIZE = 200;

const EMPTY_UNDO: UndoState = {
  can_undo: false,
  can_redo: false,
  undo_label: null,
  redo_label: null,
  depth: 0,
};

let pageRequest = 0;
const inspectorRequest = { token: 0 };
let toastCounter = 0;

function describeError(error: unknown): { message: string; code?: string } {
  if (error instanceof SlabError) return { message: error.message, code: error.code };
  if (error instanceof Error) return { message: error.message };
  return { message: "Unexpected failure" };
}

// Filtered counts come only from the page. Table metadata counts every row,
// so it stands in only for an unfiltered view. Null means the applied filter
// has no count yet: the loaded rows may still belong to the previous query.
export function rowTotal(state: AppStore): number | null {
  if (state.totalRows !== null) return state.totalRows;
  if (state.filters.length > 0) return null;
  return (
    state.info?.tables.find((table) => table.name === state.activeTable)?.rowCount ??
    state.rows.length
  );
}

export function errorText(error: unknown): string {
  const described = describeError(error);
  return described.code ? `${described.code}: ${described.message}` : described.message;
}

export function pageQueryFor(
  state: Pick<AppStore, "activeTable" | "sort" | "filters">,
  cursor: PageQuery["cursor"] = null,
  limit = PAGE_SIZE,
): PageQuery {
  return {
    table: state.activeTable ?? "",
    limit,
    cursor,
    sort: state.sort,
    filters: state.filters,
    search: null,
  };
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

  const loadFirstPage = async () => {
    const state = get();
    if (!state.activeTable) {
      set({
        rows: [],
        hasMore: false,
        nextCursor: null,
        totalRows: null,
        elapsedMs: 0,
        loadingRows: false,
        pageError: null,
      });
      return;
    }
    const token = ++pageRequest;
    set({ loadingRows: true, pageError: null });
    try {
      const query: PageQuery = {
        table: state.activeTable,
        limit: PAGE_SIZE,
        cursor: null,
        sort: state.sort,
        filters: state.filters,
        search: null,
      };
      const page = await api.pageRows(query);
      if (token !== pageRequest) return;
      set({
        rows: frameRecords(page),
        nextCursor: page.next_cursor,
        hasMore: page.next_cursor !== null,
        totalRows: page.total_rows,
        elapsedMs: page.elapsed_ms,
        indexHint: page.index_hint,
        loadingRows: false,
        pageError: null,
      });
    } catch (error) {
      if (token !== pageRequest) return;
      set({ loadingRows: false });
      if (isCancelledError(error)) return;
      // The grid owns this failure: a persistent inline bar with Retry is
      // clearer than a transient toast that competes with it. Keep the stable
      // error code out of the sentence; the UI reports the cause in plain text.
      set({ pageError: describeError(error).message });
    }
  };

  return {
    ...recordActions({ set, get, notify, notifyError, inspectorRequest, loadFirstPage }),
    ...schemaActions({ set, get, notify, notifyError }),
    ...workspaceActions({
      set,
      get,
      notify,
      notifyError,
      inspectorRequest,
      invalidatePage: () => { pageRequest += 1; },
      loadFirstPage,
    }),
    info: null,
    schema: null,
    booting: true,
    busy: false,
    appearance: initialAppearance,
    resolvedTheme: resolveTheme(initialAppearance.theme),
    appearanceOpen: false,
    formStatus: null,
    formDrafts: {},
    toast: null,

    activeTable: null,
    activeLayoutId: null,
    view: "table",
    inspectorOpen: false,
    rows: [],
    nextCursor: null,
    hasMore: false,
    totalRows: null,
    elapsedMs: 0,
    loadingRows: false,
    pageError: null,
    sort: [],
    filters: [],
    filterColumn: "id",
    filterText: "",
    indexHint: null,

    selectedId: null,
    bundle: null,
    bundleTable: null,
    creating: false,
    undoState: EMPTY_UNDO,
    historyOpen: false,
    recordHistory: [],
    historyLoading: false,

    paletteOpen: false,
    schemaOpen: false,
    schemaTab: "table",
    schemaTargetTable: null,
    importOpen: false,
    printOpen: false,
    auditOpen: false,
    audit: [],
    auditHasMore: false,
    saveTick: 0,
    historyTick: 0,
    integrity: "ok",
    integrityReport: null,
    integrityCheckedAt: null,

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
      if (state.activeTable === table) {
        // Choosing the open table from Form or Schema view still means "show
        // its records"; keep the grid state and only switch the view.
        if (state.view !== "table") get().setView("table");
        return;
      }
      inspectorRequest.token += 1;
      set({
        activeTable: table,
        activeLayoutId: layoutFor(state.schema, table)?.id ?? null,
        selectedId: null,
        bundle: null,
        bundleTable: null,
        creating: false,
        rows: [],
        nextCursor: null,
        hasMore: true,
        totalRows: null,
        loadingRows: false,
        pageError: null,
        sort: [],
        filters: [],
        filterText: "",
        indexHint: null,
        filterColumn: firstEditableColumn(state.schema, table),
        view: "table",
        inspectorOpen: false,
        historyOpen: false,
        historyLoading: false,
        recordHistory: [],
      });
      await loadFirstPage();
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
      const state = get();
      const current = state.sort[0];
      const sort: SortSpec[] =
        current?.column === column
          ? [{ column, direction: current.direction === "asc" ? "desc" : "asc" }]
          : [{ column, direction: "asc" }];
      set({ sort });
      await get().loadFirstPage();
    },

    setFilterColumn: (column) => set({ filterColumn: column }),

    applyFilter: async (text) => {
      const state = get();
      const filters: Filter[] = text.trim()
        ? [
            {
              column: state.filterColumn,
              op: "contains",
              // The box may hold stray spaces; match what the user means.
              value: { Text: text.trim() },
            },
          ]
        : [];
      // The kept total counted the previous filter.
      set({ filters, filterText: text, totalRows: null });
      await get().loadFirstPage();
    },

    clearFilter: async () => {
      set({ filters: [], filterText: "", totalRows: null });
      await get().loadFirstPage();
    },

    loadFirstPage,

    applyIndexHint: async () => {
      const state = get();
      const hint = state.indexHint;
      if (!hint) return;
      try {
        await api.createIndex(hint.table, hint.column);
        set({ indexHint: null });
        await get().loadFirstPage();
        notify("success", `Index created on ${hint.column}`);
      } catch (error) {
        notifyError(error);
      }
    },

    dismissIndexHint: () => set({ indexHint: null }),

    loadMore: async () => {
      const state = get();
      if (!state.activeTable || state.loadingRows || !state.hasMore) return;
      const token = pageRequest;
      const query: PageQuery = {
        table: state.activeTable,
        limit: PAGE_SIZE,
        cursor: state.nextCursor,
        sort: state.sort,
        filters: state.filters,
        search: null,
      };
      set({ loadingRows: true, pageError: null });
      try {
        const page = await api.pageRows(query);
        if (token !== pageRequest) return;
        set((current) => {
          const seen = new Set(current.rows.map((row) => row.id));
          const appended = frameRecords(page).filter((row) => !seen.has(row.id));
          return {
            rows: [...current.rows, ...appended],
            nextCursor: page.next_cursor,
            hasMore: page.next_cursor !== null,
            // Storage counts matches on the first page only.
            totalRows: page.total_rows ?? current.totalRows,
            loadingRows: false,
            pageError: null,
            elapsedMs: page.elapsed_ms,
            indexHint: page.index_hint ?? current.indexHint,
          };
        });
      } catch (error) {
        if (token !== pageRequest) return;
        set({ loadingRows: false });
        if (isCancelledError(error)) return;
        set({ pageError: describeError(error).message });
      }
    },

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
