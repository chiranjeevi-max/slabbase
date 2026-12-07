import type { StoreApi } from "zustand";
import { api } from "./api";
import type { RowView } from "./rowView";
import { layoutFor } from "./storeWorkspace";
import type { AppStore } from "./storeTypes";

export function schemaActions({
  set,
  get,
  notify,
  notifyError,
  rows,
}: {
  set: StoreApi<AppStore>["setState"];
  get: StoreApi<AppStore>["getState"];
  notify: AppStore["notify"];
  notifyError: (error: unknown) => void;
  rows: RowView;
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
  // Resolves true when the schema forced a Query change, which already
  // loads its first page.
  const refreshMeta = async (rename?: { oldName: string; newName: string }) => {
    const [schema, info, undoState] = await Promise.all([
      api.getSchema(),
      api.workspaceInfo(),
      api.undoState(),
    ]);
    const before = get();
    set({ schema, info: info ?? before.info, undoState });
    // Reconcile applies the new Query before its first await, so the active
    // table below is already the one the schema left us with.
    const loading = rows.reconcile(rename);
    const activeTable = get().activeTable;
    const selectedLayoutId = schema.layouts.find(
      (layout) => layout.id === before.activeLayoutId && layout.table === activeTable,
    )?.id;
    // Let Form Studio attach the first saved ID without replacing its active draft.
    const editingWithoutLayout = before.view === "form" && before.activeTable === activeTable
      && before.activeLayoutId === null;
    set({
      activeLayoutId: selectedLayoutId
        ?? (editingWithoutLayout ? null : layoutFor(schema, activeTable)?.id ?? null),
    });
    // A draft or open record belongs to the table that just went away.
    if (activeTable !== before.activeTable) get().closeRecord();
    return loading;
  };

  const refreshWorkspaceData = async () => {
    if (!(await refreshMeta())) await rows.refresh();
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
        await refreshWorkspaceData();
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
