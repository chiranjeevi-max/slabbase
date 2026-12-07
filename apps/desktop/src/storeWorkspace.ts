import type { StoreApi } from "zustand";
import { api } from "./api";
import type { Layout, Schema } from "./bindings";
import type { AppStore } from "./storeTypes";
import { isComputedColumn } from "./types";

export function firstTable(schema: Schema | null): string | null {
  return schema?.tables[0]?.name ?? null;
}

export function layoutFor(schema: Schema | null, table: string | null): Layout | null {
  if (!schema || !table) return null;
  return schema.layouts.find((layout) => layout.table === table) ?? null;
}

// Computed columns cannot be filtered, so they never seed the filter picker.
export function firstEditableColumn(schema: Schema | null, table: string | null): string {
  const definition = schema?.tables.find((candidate) => candidate.name === table);
  return definition?.columns.find((column) => !isComputedColumn(column))?.name ?? "id";
}

const RECENT_KEY = "slabbase.recent";

// Record the path only once storage has accepted it. The launcher shortcut
// is a convenience: a full or blocked localStorage must not keep the
// workspace that just opened off the screen.
function rememberRecent(path: string): void {
  try {
    window.localStorage.setItem(RECENT_KEY, path);
  } catch {
    // The workspace is open either way.
  }
}

function forgetRecent(path: string): void {
  try {
    if (window.localStorage.getItem(RECENT_KEY) === path) {
      window.localStorage.removeItem(RECENT_KEY);
    }
  } catch {
    // The failed open is reported on its own.
  }
}

// Storage returns the log newest first, one page per call.
const AUDIT_PAGE = 100;

// Overlays and check results describe one workspace. Opening or closing a
// workspace must not leave the previous one's drawer or integrity verdict up.
const WORKSPACE_SCOPED_RESET = {
  paletteOpen: false,
  schemaOpen: false,
  importOpen: false,
  printOpen: false,
  auditOpen: false,
  audit: [],
  auditHasMore: false,
  integrity: "ok",
  integrityReport: null,
  integrityCheckedAt: null,
  formDrafts: {},
} satisfies Partial<AppStore>;

export function workspaceActions({
  set,
  get,
  notify,
  notifyError,
  inspectorRequest,
  invalidatePage,
  loadFirstPage,
}: {
  set: StoreApi<AppStore>["setState"];
  get: StoreApi<AppStore>["getState"];
  notify: AppStore["notify"];
  notifyError: (error: unknown) => void;
  inspectorRequest: { token: number };
  invalidatePage: () => void;
  loadFirstPage: AppStore["loadFirstPage"];
}): Pick<AppStore,
  | "initialize"
  | "openWorkspace"
  | "createWorkspace"
  | "loadSample"
  | "closeWorkspace"
  | "openAudit"
  | "loadOlderAudit"
  | "closeAudit"
  | "backup"
  | "checkIntegrity"
> {
  // Only the latest audit read may land: one that started before a close or
  // a newer reload must not reopen the drawer or replace a newer page.
  let auditEpoch = 0;
  // Rows consumed from storage. It runs ahead of the loaded list when new
  // changes push already-loaded entries onto the next page.
  let auditOffset = 0;

  return {
    initialize: async () => {
      invalidatePage();
      inspectorRequest.token += 1;
      auditEpoch += 1;
      set({
        ...WORKSPACE_SCOPED_RESET,
        booting: true,
        bundle: null,
        bundleTable: null,
        selectedId: null,
        loadingRows: false,
        pageError: null,
      });
      try {
        const info = await api.workspaceInfo();
        if (!info) {
          set({ info: null, schema: null, booting: false, activeTable: null });
          return;
        }
        const schema = await api.getSchema();
        const undoState = await api.undoState();
        const activeTable = firstTable(schema);
        set({
          info,
          schema,
          undoState,
          booting: false,
          activeTable,
          activeLayoutId: layoutFor(schema, activeTable)?.id ?? null,
          filterColumn: firstEditableColumn(schema, activeTable),
          rows: [],
          totalRows: null,
          pageError: null,
          selectedId: null,
          bundle: null,
          bundleTable: null,
          creating: false,
          inspectorOpen: false,
        });
        if (activeTable) await loadFirstPage();
      } catch (error) {
        set({ booting: false, info: null, schema: null });
        notifyError(error);
      }
    },

    openWorkspace: async (path) => {
      invalidatePage();
      inspectorRequest.token += 1;
      set({ busy: true });
      try {
        await api.openWorkspace(path);
        rememberRecent(path);
        set({ busy: false, view: "table", sort: [], filters: [], filterText: "", inspectorOpen: false });
        await get().initialize();
        notify("success", "Workspace opened");
        return true;
      } catch (error) {
        // A recent workspace that was moved or deleted would otherwise stay
        // on the launcher as a button that always fails.
        forgetRecent(path);
        set({ busy: false });
        notifyError(error);
        return false;
      }
    },

    createWorkspace: async (path, name) => {
      invalidatePage();
      inspectorRequest.token += 1;
      set({ busy: true });
      try {
        await api.createWorkspace(path, name);
        rememberRecent(path);
        set({ busy: false, view: "table", sort: [], filters: [], filterText: "", inspectorOpen: false });
        await get().initialize();
        notify("success", "Workspace created");
        return true;
      } catch (error) {
        set({ busy: false });
        notifyError(error);
        return false;
      }
    },

    loadSample: async () => {
      invalidatePage();
      inspectorRequest.token += 1;
      set({ busy: true });
      try {
        await api.loadSample();
        set({ busy: false, view: "table", sort: [], filters: [], filterText: "", inspectorOpen: false });
        await get().initialize();
        notify("success", "Sample studio loaded");
      } catch (error) {
        set({ busy: false });
        notifyError(error);
      }
    },

    closeWorkspace: async () => {
      invalidatePage();
      inspectorRequest.token += 1;
      auditEpoch += 1;
      try {
        await api.closeWorkspace();
        set({
          ...WORKSPACE_SCOPED_RESET,
          info: null,
          schema: null,
          rows: [],
          totalRows: null,
          pageError: null,
          bundle: null,
          bundleTable: null,
          selectedId: null,
          activeTable: null,
          view: "table",
          inspectorOpen: false,
          loadingRows: false,
        });
      } catch (error) {
        notifyError(error);
      }
    },

    openAudit: async () => {
      const epoch = ++auditEpoch;
      try {
        const audit = await api.auditEntries(AUDIT_PAGE, 0);
        if (epoch !== auditEpoch) return;
        auditOffset = audit.length;
        set({ audit, auditHasMore: audit.length === AUDIT_PAGE, auditOpen: true });
      } catch (error) {
        notifyError(error);
      }
    },

    loadOlderAudit: async () => {
      const loaded = get().audit;
      const seen = new Set(loaded.map((entry) => entry.id));
      try {
        // Storage pages by offset, newest first. Skip pages that only repeat
        // loaded entries so a burst of new changes cannot stall paging.
        let offset = auditOffset;
        let page = await api.auditEntries(AUDIT_PAGE, offset);
        offset += page.length;
        while (page.length === AUDIT_PAGE && page.every((entry) => seen.has(entry.id))) {
          page = await api.auditEntries(AUDIT_PAGE, offset);
          offset += page.length;
        }
        // An undo can reload the first page while this request is in flight.
        if (get().audit !== loaded) return;
        auditOffset = offset;
        set({
          audit: [...loaded, ...page.filter((entry) => !seen.has(entry.id))],
          auditHasMore: page.length === AUDIT_PAGE,
        });
      } catch (error) {
        notifyError(error);
      }
    },

    closeAudit: () => {
      auditEpoch += 1;
      set({ auditOpen: false });
    },

    backup: async (path) => {
      try {
        await api.backup(path);
        notify("success", "Backup written");
        return true;
      } catch (error) {
        notifyError(error);
        return false;
      }
    },

    checkIntegrity: async () => {
      try {
        const report = await api.integrityCheck();
        const healthy =
          report.integrity === "ok" &&
          report.foreignKeyViolations === 0 &&
          report.auditChain;
        set({
          integrity: healthy ? "ok" : "check",
          integrityReport: report,
          integrityCheckedAt: Date.now(),
        });
        notify(
          healthy ? "success" : "error",
          report.auditTamper
            ? `Audit chain: ${report.auditTamper}`
            : `SQLite integrity: ${report.integrity}; foreign keys: ${report.foreignKeyViolations}; audit entries: ${report.auditEntries}`,
        );
      } catch (error) {
        notifyError(error);
      }
    },
  };
}
