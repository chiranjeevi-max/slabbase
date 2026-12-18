import type { StoreApi } from "zustand";
import { api } from "./api";
import type { Layout, Schema, WorkspaceInfoDto } from "./bindings";
import type { RowView } from "./rowView";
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

function rememberRecent(path: string): void {
  try {
    window.localStorage.setItem(RECENT_KEY, path);
  } catch {
    // A full or blocked localStorage must not prevent opening the workspace.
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

// Startup and every file switch use the same workspace-scoped defaults.
export const EMPTY_WORKSPACE = {
  info: null,
  schema: null,
  undoState: {
    can_undo: false,
    can_redo: false,
    undo_label: null,
    redo_label: null,
    depth: 0,
  },
  activeLayoutId: null,
  paletteOpen: false,
  schemaOpen: false,
  schemaTab: "table",
  schemaTargetTable: null,
  importOpen: false,
  printOpen: false,
  auditOpen: false,
  audit: [],
  auditHasMore: false,
  integrity: "unchecked",
  integrityReport: null,
  integrityCheckedAt: null,
  schemaSelection: null,
  graphPositions: {},
  formStatus: null,
  formDrafts: {},
  recordDrafts: {},
  pendingFormSaves: [],
  filterChoice: null,
  view: "table",
} satisfies Partial<AppStore>;

export interface WorkspaceRequests {
  latestSwitch: Promise<WorkspaceInfoDto | null> | null;
  tableWrites: Set<Promise<unknown>>;
}

export function workspaceActions({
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

  const resetWorkspace = (booting: boolean) => {
    auditEpoch += 1;
    get().closeRecord();
    rows.reset();
    const workspaceGeneration = get().workspaceGeneration + 1;
    set({ ...EMPTY_WORKSPACE, workspaceGeneration, booting });
  };

  // The shell switches one shared database. Order the switches themselves,
  // but let a newer one supersede metadata and page reads from the last one.
  const loadWorkspace = async (
    load: () => Promise<WorkspaceInfoDto | null>,
    success?: string,
    openedPath?: string,
  ): Promise<boolean> => {
    // Native workers can acquire the lifecycle lock in either order. Wait for
    // submitted table writes before dispatching a switch, even if a write fails.
    const { tableWrites } = requests;
    const previous = requests.latestSwitch ?? (tableWrites.size ? Promise.allSettled(tableWrites) : null);
    const request = previous ? previous.then(load, load) : load();
    requests.latestSwitch = request;
    set({ busy: true });
    try {
      const info = await request;
      // A rejected open leaves the current workspace intact. Once storage
      // switches files, its previous schema and drafts no longer apply.
      resetWorkspace(info !== null);
      if (requests.latestSwitch !== request || !info) return false;

      const [schema, undoState] = await Promise.all([api.getSchema(), api.undoState()]);
      if (requests.latestSwitch !== request) return false;
      set({ info, schema, undoState, booting: false });
      // Reconcile selects the table synchronously, before the first page arrives.
      const loading = rows.reconcile();
      set({ activeLayoutId: layoutFor(schema, get().activeTable)?.id ?? null });
      await loading;
      if (requests.latestSwitch !== request) return false;
      if (success) {
        if (info.path) rememberRecent(info.path);
        notify("success", success);
      }
      return true;
    } catch (error) {
      if (requests.latestSwitch !== request) return false;
      if (openedPath) forgetRecent(openedPath);
      notifyError(error);
      return false;
    } finally {
      if (requests.latestSwitch === request) {
        requests.latestSwitch = null;
        set({ booting: false, busy: false });
      }
    }
  };

  return {
    initialize: async () => {
      await loadWorkspace(api.workspaceInfo);
    },

    openWorkspace: (path) =>
      loadWorkspace(() => api.openWorkspace(path), "Workspace opened", path),

    createWorkspace: (path, name) =>
      loadWorkspace(() => api.createWorkspace(path, name), "Workspace created"),

    loadSample: async () => {
      await loadWorkspace(api.loadSample, "Sample studio loaded");
    },

    closeWorkspace: async () => {
      await loadWorkspace(async () => {
        await api.closeWorkspace();
        return null;
      });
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
      const { workspaceGeneration, integrity } = get();
      if (integrity === "checking") return;
      set({ integrity: "checking", integrityReport: null, integrityCheckedAt: null });
      try {
        const report = await api.integrityCheck();
        if (workspaceGeneration !== get().workspaceGeneration) return;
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
        if (workspaceGeneration !== get().workspaceGeneration) return;
        set({ integrity: "failed" });
        notifyError(error);
      }
    },
  };
}
