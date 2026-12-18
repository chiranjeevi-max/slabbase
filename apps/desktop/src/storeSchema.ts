import type { StoreApi } from "zustand";
import { api } from "./api";
import type { RowView } from "./rowView";
import { stepFormHistory } from "./storeForms";
import { layoutFor, type WorkspaceRequests } from "./storeWorkspace";
import type { AppStore } from "./storeTypes";

export function schemaActions({
  set,
  get,
  notify,
  notifyError,
  rows,
  requests,
}: {
  set: StoreApi<AppStore>["setState"];
  get: StoreApi<AppStore>["getState"];
  notify: AppStore["notify"];
  notifyError: (error: unknown) => void;
  rows: RowView;
  requests: WorkspaceRequests;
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
  | "refreshAfterImport"
> {
  // Skip the caller's page reload if reconciliation already started one
  // or the workspace changed while the reads were in flight.
  const refreshMeta = async (rename?: { oldName: string; newName: string }) => {
    const workspace = get().workspaceGeneration;
    const [schema, info, undoState] = await Promise.all([
      api.getSchema(),
      api.workspaceInfo(),
      api.undoState(),
    ]);
    const before = get();
    if (workspace !== before.workspaceGeneration) return true;
    set({ schema, info: info ?? before.info, undoState });
    // Reconcile applies the new Query before its first await, so the active
    // table below is already the one the schema left us with.
    const loading = rows.reconcile(rename);
    const activeTable = get().activeTable;
    const selectedLayoutId = schema.layouts.find(
      (layout) => layout.id === before.activeLayoutId && layout.table === activeTable,
    )?.id;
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
    const workspace = get().workspaceGeneration;
    if (!(await refreshMeta())) await rows.refresh();
    if (workspace === get().workspaceGeneration) await get().refreshBundle();
  };

  const applyHistory = async (action: "undo" | "redo") => {
    if (get().pendingFormSaves.length) return;
    const local = stepFormHistory(get(), action);
    if (local) {
      set(local);
      return;
    }
    try {
      const undoState = await api[action]();
      set((current) => ({ undoState, historyTick: current.historyTick + 1 }));
      await refreshWorkspaceData();
      if (get().auditOpen) await get().openAudit();
      const undone = undoState.redo_label ? "Undid change" : "Undone";
      notify("info", action === "undo" ? undone : "Redone");
    } catch (error) {
      notifyError(error);
    }
  };

  return {
    undo: () => applyHistory("undo"),
    redo: () => applyHistory("redo"),

    createTable: async (draft) => {
      if (get().busy) return false;
      const workspace = get().workspaceGeneration;
      const isCurrent = () => !get().busy && workspace === get().workspaceGeneration;
      try {
        const write = api.createTable(draft);
        requests.tableWrites.add(write);
        const table = await write.finally(() => requests.tableWrites.delete(write));
        // A failed open leaves this workspace active. Refresh its committed
        // table without replacing the error that explains why Open failed.
        let switching = requests.latestSwitch;
        while (switching) {
          await Promise.allSettled([switching]);
          if (!requests.latestSwitch || requests.latestSwitch === switching) break;
          switching = requests.latestSwitch;
        }
        if (!isCurrent()) return false;
        await refreshMeta();
        if (!isCurrent()) return false;
        await get().selectTable(table.name);
        if (!isCurrent()) return false;
        if (!switching) notify("success", `Table ${table.name} created`);
        return true;
      } catch (error) {
        if (isCurrent()) notifyError(error);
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

    refreshAfterImport: async () => {
      await refreshWorkspaceData();
    },
  };
}
