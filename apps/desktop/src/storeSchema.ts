import type { StoreApi } from "zustand";
import { api } from "./api";
import type { Schema } from "./bindings";
import { firstEditableColumn, firstTable, layoutFor } from "./storeWorkspace";
import type { AppStore } from "./storeTypes";
import { isComputedColumn } from "./types";

// The page query must only name columns the active table still has: storage
// rejects an unknown sort or filter column, and Retry would replay the same
// query forever. A schema change that moves to another table starts clean; a
// rename of the active table keeps its view.
function gridQueryFor(
  schema: Schema,
  activeTable: string | null,
  state: Pick<AppStore, "activeTable" | "sort" | "filters" | "filterColumn" | "filterText">,
  renamedSelection: boolean,
): Pick<AppStore, "sort" | "filters" | "filterColumn" | "filterText"> {
  if (activeTable !== state.activeTable && !renamedSelection) {
    return {
      sort: [],
      filters: [],
      filterText: "",
      filterColumn: firstEditableColumn(schema, activeTable),
    };
  }
  const columns = schema.tables.find((table) => table.name === activeTable)?.columns ?? [];
  const sortable = (name: string) =>
    name === "id" || columns.some((column) => column.name === name);
  const filterable = (name: string) =>
    name === "id" ||
    columns.some((column) => column.name === name && !isComputedColumn(column));
  // Keep the same arrays when nothing was dropped: the grid treats a new sort
  // array as a new sort and resets its position.
  const sort = state.sort.every((spec) => sortable(spec.column))
    ? state.sort
    : state.sort.filter((spec) => sortable(spec.column));
  const filters = state.filters.every((filter) => filterable(filter.column))
    ? state.filters
    : state.filters.filter((filter) => filterable(filter.column));
  // "id" is only the fallback for a table with nothing else to filter.
  const fallback = firstEditableColumn(schema, activeTable);
  return {
    sort,
    filters,
    // Clear the text with its filter so the box never shows a query the grid
    // is not applying.
    filterText: filters === state.filters ? state.filterText : "",
    filterColumn:
      filterable(state.filterColumn) && (state.filterColumn !== "id" || fallback === "id")
        ? state.filterColumn
        : fallback,
  };
}

export function schemaActions({
  set,
  get,
  notify,
  notifyError,
}: {
  set: StoreApi<AppStore>["setState"];
  get: StoreApi<AppStore>["getState"];
  notify: AppStore["notify"];
  notifyError: (error: unknown) => void;
}): Pick<AppStore,
  | "undo"
  | "redo"
  | "createTable"
  | "addColumn"
  | "createRelation"
  | "renameTable"
  | "renameColumn"
  | "dropTable"
  | "dropColumn"
  | "dropRelation"
  | "toggleIndex"
  | "saveLayout"
  | "refreshAfterImport"
> {
  const refreshMeta = async (rename?: { oldName: string; newName: string }) => {
    const [schema, info, undoState] = await Promise.all([
      api.getSchema(),
      api.workspaceInfo(),
      api.undoState(),
    ]);
    const state = get();
    const renamedSelection = rename && state.activeTable === rename.oldName;
    const preferredTable = renamedSelection ? rename.newName : state.activeTable;
    const activeTable =
      preferredTable && schema.tables.some((table) => table.name === preferredTable)
        ? preferredTable
        : firstTable(schema);
    const selectedLayoutId = schema.layouts.find(
      (layout) => layout.id === state.activeLayoutId && layout.table === activeTable,
    )?.id;
    // Let Form Studio attach the first saved ID without replacing its active draft.
    const editingWithoutLayout = state.view === "form" && state.activeTable === activeTable
      && state.activeLayoutId === null;
    const activeLayoutId = selectedLayoutId
      ?? (editingWithoutLayout ? null : layoutFor(schema, activeTable)?.id ?? null);
    set({
      ...gridQueryFor(schema, activeTable, state, Boolean(renamedSelection)),
      schema,
      info: info ?? state.info,
      undoState,
      activeTable,
      activeLayoutId,
      // A draft or open record belongs to the table that just went away.
      ...(activeTable === state.activeTable
        ? {}
        : {
            selectedId: null,
            bundle: null,
            bundleTable: null,
            creating: false,
            inspectorOpen: false,
          }),
      ...(renamedSelection
        ? {
            rows: [],
            nextCursor: null,
            hasMore: true,
            creating: false,
            inspectorOpen: false,
            historyOpen: false,
            historyLoading: false,
            recordHistory: [],
          }
        : {}),
    });
  };

  const refreshWorkspaceData = async () => {
    await refreshMeta();
    await get().loadFirstPage();
    await get().refreshBundle();
  };

  return {
    undo: async () => {
      try {
        const undoState = await api.undo();
        set((current) => ({ undoState, historyTick: current.historyTick + 1 }));
        await refreshWorkspaceData();
        if (get().auditOpen) await get().openAudit();
        notify("info", undoState.redo_label ? `Undid change` : "Undone");
      } catch (error) {
        notifyError(error);
      }
    },

    redo: async () => {
      try {
        const undoState = await api.redo();
        set((current) => ({ undoState, historyTick: current.historyTick + 1 }));
        await refreshWorkspaceData();
        if (get().auditOpen) await get().openAudit();
        notify("info", "Redone");
      } catch (error) {
        notifyError(error);
      }
    },

    createTable: async (draft) => {
      try {
        const table = await api.createTable(draft);
        await refreshMeta();
        await get().selectTable(table.name);
        notify("success", `Table ${table.name} created`);
        return true;
      } catch (error) {
        notifyError(error);
        return false;
      }
    },

    addColumn: async (table, draft) => {
      try {
        await api.addColumn(table, draft);
        await refreshWorkspaceData();
        notify("success", `Column ${draft.name} added`);
        return true;
      } catch (error) {
        notifyError(error);
        return false;
      }
    },

    createRelation: async (draft) => {
      try {
        await api.createRelation(draft);
        await refreshMeta();
        await get().refreshBundle();
        notify("success", `Relation ${draft.name} created`);
        return true;
      } catch (error) {
        notifyError(error);
        return false;
      }
    },

    renameTable: async (oldName, newName) => {
      try {
        await api.renameTable(oldName, newName);
        await refreshMeta({ oldName, newName });
        await get().loadFirstPage();
        notify("success", `Table renamed to ${newName}`);
        return true;
      } catch (error) {
        notifyError(error);
        return false;
      }
    },

    renameColumn: async (table, oldName, newName) => {
      try {
        await api.renameColumn(table, oldName, newName);
        await refreshWorkspaceData();
        notify("success", `Column renamed to ${newName}`);
        return true;
      } catch (error) {
        notifyError(error);
        return false;
      }
    },

    dropTable: async (name) => {
      try {
        await api.dropTable(name);
        await refreshMeta();
        set({
          rows: [],
          nextCursor: null,
          hasMore: true,
          selectedId: null,
          bundle: null,
          bundleTable: null,
          creating: false,
          inspectorOpen: false,
        });
        if (get().activeTable) await get().loadFirstPage();
        notify("success", `Table ${name} dropped`);
        return true;
      } catch (error) {
        notifyError(error);
        return false;
      }
    },

    dropColumn: async (table, column) => {
      try {
        await api.dropColumn(table, column);
        await refreshWorkspaceData();
        notify("success", `Column ${column} dropped`);
        return true;
      } catch (error) {
        notifyError(error);
        return false;
      }
    },

    dropRelation: async (name) => {
      try {
        await api.dropRelation(name);
        await refreshMeta();
        await get().refreshBundle();
        notify("success", `Relation ${name} dropped`);
        return true;
      } catch (error) {
        notifyError(error);
        return false;
      }
    },

    toggleIndex: async (table, column, enabled) => {
      try {
        const indexes = await api.toggleIndex(table, column, enabled);
        notify("success", enabled ? `Index enabled on ${column}` : `Index removed from ${column}`);
        return indexes;
      } catch (error) {
        notifyError(error);
        return null;
      }
    },

    saveLayout: async (layout) => {
      try {
        const saved = await api.saveLayout(layout);
        await refreshMeta();
        notify("success", `Form ${saved.name} saved`);
        return saved;
      } catch (error) {
        notifyError(error);
        return null;
      }
    },

    refreshAfterImport: async () => {
      await refreshWorkspaceData();
    },
  };
}
