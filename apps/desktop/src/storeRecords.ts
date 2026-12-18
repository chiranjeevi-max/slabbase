import type { StoreApi } from "zustand";
import { api, isCancelledError, SlabError } from "./api";
import type { RowView } from "./rowView";
import type { AppStore } from "./storeTypes";

export function recordActions({
  set,
  get,
  notify,
  notifyError,
  inspectorRequest,
  rows,
}: {
  set: StoreApi<AppStore>["setState"];
  get: StoreApi<AppStore>["getState"];
  notify: AppStore["notify"];
  notifyError: (error: unknown) => void;
  inspectorRequest: { token: number };
  rows: RowView;
}): Pick<AppStore,
  | "openHistory"
  | "closeHistory"
  | "restoreRevision"
  | "selectRow"
  | "jumpToRecord"
  | "closeRecord"
  | "refreshBundle"
  | "beginCreate"
  | "cancelCreate"
  | "updateCell"
  | "insertRecord"
  | "deleteRecord"
  | "updatePortalRow"
  | "insertPortalRow"
  | "deletePortalRow"
> {
  let latestBundleRequest = 0;

  const clearDraft = (tableId: string | undefined) => {
    if (!tableId) return;
    const recordDrafts = { ...get().recordDrafts };
    delete recordDrafts[tableId];
    set({ recordDrafts });
  };

  const loadBundle = async (table: string, id: number, token: number) => {
    const request = ++latestBundleRequest;
    const isCurrent = () => {
      const current = get();
      return request === latestBundleRequest &&
        token === inspectorRequest.token &&
        current.activeTable === table &&
        current.selectedId === id;
    };

    try {
      const record = await api.readRecord(table, id);
      if (!isCurrent()) return;
      set({ bundle: { record, portals: {} }, bundleTable: table });
    } catch (error) {
      if (!isCurrent() || isCancelledError(error)) return;
      if (error instanceof SlabError && error.code === "SLAB_E_NOT_FOUND") {
        get().closeRecord();
        return;
      }
      notifyError(error);
    }
  };

  return {
    openHistory: async () => {
      const state = get();
      if (!state.activeTable || state.selectedId === null) return;
      const table = state.activeTable;
      const id = state.selectedId;
      const token = inspectorRequest.token;
      set({ historyOpen: true, historyLoading: true });
      try {
        const recordHistory = await api.recordHistory(table, id);
        if (token !== inspectorRequest.token) return;
        const current = get();
        if (current.activeTable !== table || current.selectedId !== id) return;
        set({ recordHistory, historyLoading: false });
      } catch (error) {
        if (token !== inspectorRequest.token) return;
        set({ historyLoading: false });
        notifyError(error);
      }
    },

    closeHistory: () => set({ historyOpen: false, recordHistory: [] }),

    restoreRevision: async (auditId) => {
      const state = get();
      if (!state.activeTable || state.selectedId === null) return false;
      const table = state.activeTable;
      const id = state.selectedId;
      try {
        await api.restoreRecordRevision(table, id, auditId);
        const [undoState, recordHistory] = await Promise.all([
          api.undoState(),
          api.recordHistory(table, id),
        ]);
        const current = get();
        if (current.activeTable === table && current.selectedId === id) {
          set({ undoState, recordHistory });
        } else {
          set({ undoState });
        }
        await rows.refresh();
        await get().refreshBundle();
        notify("success", "Revision restored");
        return true;
      } catch (error) {
        notifyError(error);
        return false;
      }
    },

    selectRow: async (id, intent = "inspect") => {
      const state = get();
      if (!state.activeTable || (state.creating && state.inspectorOpen)) return;
      if (state.creating) get().closeRecord();
      if (intent === "highlight") {
        set({ selectedId: id });
        return;
      }
      const table = state.activeTable;
      const token = ++inspectorRequest.token;
      set({
        selectedId: id,
        inspectorOpen: true,
        historyOpen: false,
        historyLoading: false,
        recordHistory: [],
      });
      await loadBundle(table, id, token);
    },

    jumpToRecord: async (table, id) => {
      // selectTable also brings an already-active table back to Table view,
      // the only view that renders the record inspector.
      await get().selectTable(table);
      if (get().creating) get().closeRecord();
      await get().selectRow(id);
    },

    closeRecord: () => {
      inspectorRequest.token += 1;
      set({
        selectedId: null,
        bundle: null,
        bundleTable: null,
        creating: false,
        inspectorOpen: false,
        historyOpen: false,
        historyLoading: false,
        recordHistory: [],
      });
    },

    refreshBundle: async () => {
      const state = get();
      if (!state.activeTable || state.selectedId === null) return;
      const table = state.activeTable;
      const id = state.selectedId;
      const token = inspectorRequest.token;
      await loadBundle(table, id, token);
    },

    beginCreate: () => {
      inspectorRequest.token += 1;
      // The draft lives in the record inspector, which only Table view renders.
      set({
        view: "table",
        creating: true,
        selectedId: null,
        bundle: null,
        bundleTable: null,
        inspectorOpen: true,
      });
    },

    cancelCreate: () => {
      const state = get();
      clearDraft(state.schema?.tables.find((item) => item.name === state.activeTable)?.id);
      get().closeRecord();
    },

    updateCell: async (table, id, column, value) => {
      try {
        const record = await api.updateRow(table, id, { [column]: value });
        const undoState = await api.undoState();
        rows.putRecord(table, record);
        set((latest) => ({ undoState, saveTick: latest.saveTick + 1 }));
        await get().refreshBundle();
        const info = await api.workspaceInfo();
        if (info) set({ info });
        return true;
      } catch (error) {
        notifyError(error);
        return false;
      }
    },

    insertRecord: async (values) => {
      const state = get();
      const table = state.activeTable;
      const tableId = state.schema?.tables.find((item) => item.name === table)?.id;
      if (!table || !tableId || !state.creating) return false;
      const draft = state.recordDrafts[tableId];
      if (draft?.saving) return false;

      const submitted = { values: {}, invalid: {}, ...draft, saving: true };
      set({ recordDrafts: { ...state.recordDrafts, [tableId]: submitted } });
      const sameWorkspace = () => state.workspaceGeneration === get().workspaceGeneration;
      let record;
      try {
        record = await api.insertRow(table, values);
      } catch (error) {
        if (!sameWorkspace()) return false;
        const { recordDrafts } = get();
        if (recordDrafts[tableId] === submitted) {
          set({ recordDrafts: { ...recordDrafts, [tableId]: { ...submitted, saving: false } } });
        }
        notifyError(error);
        return false;
      }
      if (!sameWorkspace()) return true;

      // The insert committed. A failed refresh must never invite a second insert.
      const current = get();
      const recordDrafts = { ...current.recordDrafts };
      const ownsDraft = recordDrafts[tableId] === submitted;
      if (ownsDraft) delete recordDrafts[tableId];
      const show = ownsDraft && current.activeTable === table && current.creating;
      if (show) inspectorRequest.token++;
      set({
        recordDrafts,
        saveTick: current.saveTick + 1,
        ...(show && {
          creating: false,
          selectedId: record.id,
          bundle: { record, portals: {} },
          bundleTable: table,
        }),
      });

      const [undo, info] = await Promise.allSettled([api.undoState(), api.workspaceInfo(), rows.refresh()]);
      if (!sameWorkspace()) return true;
      // A newer write may already have published its metadata during the page read.
      const latest = get();
      if (undo.status === "fulfilled" && latest.undoState === current.undoState) set({ undoState: undo.value });
      if (info.status === "fulfilled" && info.value && latest.info === current.info) set({ info: info.value });
      if (undo.status === "rejected" || info.status === "rejected") {
        notify("error", `Record #${record.id} created in ${table}. Couldn’t refresh workspace details.`);
      } else {
        const visible = latest.view === "table" && latest.inspectorOpen
          && latest.activeTable === table && latest.selectedId === record.id;
        notify("success", visible ? "Record created" : `Record #${record.id} created in ${table}.`);
      }
      return true;
    },

    deleteRecord: async (id) => {
      const state = get();
      if (!state.activeTable) return;
      const table = state.activeTable;
      try {
        await api.deleteRow(table, id);
        const [undoState, info] = await Promise.all([api.undoState(), api.workspaceInfo()]);
        const current = get();
        if (current.activeTable !== table) {
          set({ undoState, info: info ?? current.info });
          return;
        }
        if (current.selectedId !== id) {
          // The user selected another row, or opened a draft, while the delete
          // was in flight. Leave that selection alone.
          set({ undoState, info: info ?? current.info });
          await rows.refresh();
          notify("success", "Record deleted");
          return;
        }
        inspectorRequest.token += 1;
        set({
          selectedId: null,
          bundle: null,
          bundleTable: null,
          undoState,
          info: info ?? current.info,
          inspectorOpen: false,
        });
        await rows.refresh();
        notify("success", "Record deleted");
      } catch (error) {
        notifyError(error);
      }
    },

    updatePortalRow: async (table, id, column, value) => {
      try {
        const record = await api.updateRow(table, id, { [column]: value });
        const undoState = await api.undoState();
        const current = get();
        set({ undoState, saveTick: current.saveTick + 1 });
        await get().refreshBundle();
        rows.putRecord(table, record);
        const info = await api.workspaceInfo();
        if (info) set({ info });
        return record;
      } catch (error) {
        notifyError(error);
        return null;
      }
    },

    insertPortalRow: async (table, values) => {
      const state = get();
      try {
        const record = await api.insertRow(table, values);
        const [undoState, info] = await Promise.all([api.undoState(), api.workspaceInfo()]);
        set({ undoState, info: info ?? state.info, saveTick: state.saveTick + 1 });
        await get().refreshBundle();
        if (state.activeTable === table) await rows.refresh();
        return record;
      } catch (error) {
        notifyError(error);
        return null;
      }
    },

    deletePortalRow: async (table, id) => {
      try {
        await api.deleteRow(table, id);
        const [undoState, info] = await Promise.all([api.undoState(), api.workspaceInfo()]);
        set({ undoState, info: info ?? get().info });
        await get().refreshBundle();
        return true;
      } catch (error) {
        notifyError(error);
        return false;
      }
    },
  };
}
