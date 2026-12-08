import type { StoreApi } from "zustand";
import { frameRecords, isCancelledError } from "./api";
import type { PageFrame, PageQuery, Record as SlabRecord } from "./bindings";
import type { AppStore } from "./storeTypes";
import { isComputedColumn } from "./types";

// The row view is the only writer of the fields in EMPTY_ROW_VIEW. Every
// other slice goes through the operations `createRowView` returns: a Query
// change starts over, a Refresh keeps its place, reconcile follows a schema
// change.

export const PAGE_SIZE = 200;

type RowViewFields = Pick<
  AppStore,
  | "activeTable"
  | "sort"
  | "filters"
  | "queryGeneration"
  | "rows"
  | "nextCursor"
  | "hasMore"
  | "totalRows"
  | "elapsedMs"
  | "loadingRows"
  | "pageError"
  | "indexHint"
>;

type QueryFields = Pick<AppStore, "activeTable" | "sort" | "filters">;

export const EMPTY_ROW_VIEW: RowViewFields = {
  activeTable: null,
  sort: [],
  filters: [],
  queryGeneration: 0,
  rows: [],
  nextCursor: null,
  hasMore: false,
  totalRows: null,
  elapsedMs: 0,
  loadingRows: false,
  pageError: null,
  indexHint: null,
};

export interface RowView {
  /** A Query change: another table, sort, or set of applied filters. */
  changeQuery: (next: Partial<QueryFields>) => Promise<void>;
  /** Reload the current Query after the data changed, keeping its place. */
  refresh: () => Promise<void>;
  /**
   * Bring the Query in line with the schema in the store: follow a rename of
   * the active table, fall back to the first table when it went away, and
   * drop sort or filter columns it no longer has. Resolves true when that was
   * a Query change, which loads its own first page.
   */
  reconcile: (rename?: { oldName: string; newName: string }) => Promise<boolean>;
  loadMore: () => Promise<void>;
  /** Swap in a just-saved record if it is on screen. */
  putRecord: (table: string, record: SlabRecord) => void;
  dismissIndexHint: () => void;
  /** Forget the Query and every loaded row, and drop any page in flight. */
  reset: () => void;
}

const failure = (error: unknown) =>
  error instanceof Error ? error.message : "Unexpected failure";

export function createRowView(
  get: StoreApi<AppStore>["getState"],
  set: StoreApi<AppStore>["setState"],
  pageRows: (query: PageQuery) => Promise<PageFrame>,
): RowView {
  // Only the newest request may land: a query change, refresh, or reset
  // supersedes every page still in flight.
  let request = 0;

  const queryFor = (cursor: PageQuery["cursor"]) => pageQuery(get(), cursor, PAGE_SIZE);

  // ponytail: a refresh reloads only the first page, so a view scrolled past
  // PAGE_SIZE rows shrinks back to it; reload the loaded depth if that bites.
  const loadFirst = async () => {
    const token = ++request;
    if (!get().activeTable) {
      set({
        rows: [],
        nextCursor: null,
        hasMore: false,
        totalRows: null,
        elapsedMs: 0,
        loadingRows: false,
        pageError: null,
      });
      return;
    }
    set({ loadingRows: true, pageError: null });
    try {
      const page = await pageRows(queryFor(null));
      if (token !== request) return;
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
      if (token !== request) return;
      set({ loadingRows: false });
      if (isCancelledError(error)) return;
      // The grid owns this failure: a persistent inline bar with Retry is
      // clearer than a transient toast that competes with it.
      set({ pageError: failure(error) });
    }
  };

  const changeQuery = (next: Partial<QueryFields>) => {
    const state = get();
    const activeTable = next.activeTable === undefined ? state.activeTable : next.activeTable;
    const tableChanged = activeTable !== state.activeTable;
    set({
      activeTable,
      sort: next.sort ?? (tableChanged ? [] : state.sort),
      filters: next.filters ?? (tableChanged ? [] : state.filters),
      queryGeneration: state.queryGeneration + 1,
      // The kept total and cursor belong to the previous query: loading more
      // must wait for the new first page. Rows of the same table stay on
      // screen until that page replaces them; another table's rows must not
      // show at all.
      totalRows: null,
      nextCursor: null,
      hasMore: false,
      ...(tableChanged ? { rows: [], indexHint: null, pageError: null } : {}),
    });
    return loadFirst();
  };

  return {
    changeQuery,

    refresh: loadFirst,

    reconcile: async (rename) => {
      const state = get();
      const tables = state.schema?.tables ?? [];
      const renamed = rename !== undefined && state.activeTable === rename.oldName;
      const preferred = renamed ? rename.newName : state.activeTable;
      const activeTable = tables.some((table) => table.name === preferred)
        ? preferred
        : tables[0]?.name ?? null;
      if (activeTable !== preferred) {
        await changeQuery({ activeTable, sort: [], filters: [] });
        return true;
      }
      // Storage rejects an unknown sort or filter column, and Retry would
      // replay the same query forever.
      const columns = tables.find((table) => table.name === activeTable)?.columns ?? [];
      const sortable = (name: string) =>
        name === "id" || columns.some((column) => column.name === name);
      const filterable = (name: string) =>
        name === "id" ||
        columns.some((column) => column.name === name && !isComputedColumn(column));
      const sort = state.sort.filter((spec) => sortable(spec.column));
      const filters = state.filters.filter((filter) => filterable(filter.column));
      if (renamed || sort.length < state.sort.length || filters.length < state.filters.length) {
        await changeQuery({ activeTable, sort, filters });
        return true;
      }
      return false;
    },

    loadMore: async () => {
      const state = get();
      if (!state.activeTable || state.loadingRows || !state.hasMore) return;
      const token = request;
      set({ loadingRows: true, pageError: null });
      try {
        const page = await pageRows(queryFor(state.nextCursor));
        if (token !== request) return;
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
        if (token !== request) return;
        set({ loadingRows: false });
        if (isCancelledError(error)) return;
        set({ pageError: failure(error) });
      }
    },

    putRecord: (table, record) => {
      // Compare the live table: a record saved before a table switch must not
      // land in the new table's rows under a colliding id.
      if (get().activeTable !== table) return;
      set((state) => ({
        rows: state.rows.map((row) => (row.id === record.id ? record : row)),
      }));
    },

    dismissIndexHint: () => set({ indexHint: null }),

    reset: () => {
      request += 1;
      set({ ...EMPTY_ROW_VIEW, queryGeneration: get().queryGeneration + 1 });
    },
  };
}

/** The storage request for the current Query, starting at `cursor`. */
export function pageQuery(
  state: QueryFields,
  cursor: PageQuery["cursor"],
  limit: number,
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

/**
 * The Total for the current Query. Table metadata counts every row, so it
 * stands in only for an unfiltered view; null means the applied filter has
 * no count yet.
 */
export function rowTotal(state: AppStore): number | null {
  if (state.totalRows !== null) return state.totalRows;
  if (state.filters.length > 0) return null;
  return (
    state.info?.tables.find((table) => table.name === state.activeTable)?.rowCount ??
    state.rows.length
  );
}

/** The text of the applied filter, as the filter box shows it. */
export function appliedFilterText(state: Pick<AppStore, "filters">): string {
  const value = state.filters[0]?.value;
  return value !== null && typeof value === "object" && "Text" in value ? value.Text : "";
}
