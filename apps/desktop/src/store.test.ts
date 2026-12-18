import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import type { Layout, UndoState, WorkspaceInfoDto } from "./bindings";
import { activeFormDraft } from "./storeForms";

vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  api: {
    closeWorkspace: vi.fn(async () => {}),
    openWorkspace: vi.fn(),
    createWorkspace: vi.fn(),
    createTable: vi.fn(),
    workspaceInfo: vi.fn(),
    loadSample: vi.fn(),
    getSchema: vi.fn(),
    integrityCheck: vi.fn(),
    saveLayout: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    undoState: vi.fn(),
  },
}));

const { useStore } = await import("./store");

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  useStore.setState(useStore.getInitialState(), true);
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("form saves", () => {
  const layout: Layout = {
    id: "", name: "Contacts", table: "Clients", items: [],
    grid: { columns: 12, row_height: 28 }, updated_at: 0,
  };
  const saved = { ...layout, id: "contacts", updated_at: 1 };

  beforeEach(() => {
    vi.stubGlobal("window", { setTimeout: vi.fn() });
    vi.mocked(api.undoState).mockResolvedValue(useStore.getState().undoState);
    useStore.setState({
      activeTable: layout.table,
      schema: { tables: [], layouts: [], relations: [] },
    });
    useStore.getState().setFormDraft(layout);
  });

  it("rebases each edit made during the first save onto the assigned layout ID", async () => {
    const { setView, saveLayout, setFormDraft, undo, redo } = useStore.getState();
    setView("form");
    const write = deferred<Layout>();
    vi.mocked(api.saveLayout).mockReturnValueOnce(write.promise);
    const pending = saveLayout(layout);
    setFormDraft({ ...layout, name: "First edit" });
    setFormDraft({ ...layout, name: "Second edit" });
    write.resolve(saved);
    await pending;
    const current = () => activeFormDraft(useStore.getState())?.layout;
    await undo();
    expect(current()).toEqual({ ...saved, name: "First edit" });
    await undo();
    expect(current()).toEqual(saved);
    await redo();
    expect(current()).toEqual({ ...saved, name: "First edit" });
    expect(api.undo).not.toHaveBeenCalled();
  });

  it.each(["success", "failure"])("blocks a second write until %s after discard", async (outcome) => {
    const { selectLayout, setFormDraft, saveLayout } = useStore.getState();
    selectLayout(saved.id);
    setFormDraft(saved);
    const write = deferred<Layout>();
    vi.mocked(api.saveLayout).mockReturnValueOnce(write.promise);
    const pending = saveLayout(saved);
    setFormDraft(layout, "replace");
    setFormDraft(null);
    const edited = { ...saved, name: "Edited after discard" };
    setFormDraft(edited);
    expect(await saveLayout(edited)).toBeNull();
    expect(api.saveLayout).toHaveBeenCalledTimes(1);

    if (outcome === "success") write.resolve(saved);
    else write.reject(new Error("Save failed"));
    await pending;
    expect(activeFormDraft(useStore.getState())?.layout).toBe(edited);
    vi.mocked(api.saveLayout).mockResolvedValueOnce(edited);
    expect(await saveLayout(edited)).toBe(edited);
    expect(api.saveLayout).toHaveBeenCalledTimes(2);
  });

  it("blocks undo and redo while a discarded form is saving", async () => {
    const { saveLayout, setFormDraft, undo, redo } = useStore.getState();
    vi.mocked(api.saveLayout).mockResolvedValueOnce(saved);
    const pending = saveLayout(layout);
    setFormDraft(null);
    await Promise.all([pending, undo(), redo()]);
    expect(api.undo).not.toHaveBeenCalled();
    expect(api.redo).not.toHaveBeenCalled();
  });

  it("lets a replacement draft save independently in the same slot", async () => {
    const { saveLayout, setFormDraft } = useStore.getState();
    const oldWrite = deferred<Layout>();
    const replacement = { ...layout, name: "Replacement" };
    const newer = { ...replacement, id: "replacement" };
    vi.mocked(api.saveLayout).mockReturnValueOnce(oldWrite.promise).mockResolvedValueOnce(newer);
    const first = saveLayout(layout);
    setFormDraft(replacement, "replace");
    expect(await saveLayout(replacement)).toBe(newer);
    expect(useStore.getState().pendingFormSaves).toHaveLength(1);
    oldWrite.resolve(saved);
    await first;
    expect(useStore.getState().activeLayoutId).toBe(newer.id);
    expect(useStore.getState().pendingFormSaves).toHaveLength(0);
  });

  it("keeps the newer undo state when the previous save's metadata arrives last", async () => {
    const { saveLayout, setFormDraft, undoState } = useStore.getState();
    const stale = deferred<UndoState>();
    const edited = { ...saved, name: "Second version" };
    vi.mocked(api.saveLayout).mockResolvedValueOnce(saved).mockResolvedValueOnce(edited);
    vi.mocked(api.undoState)
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce({ ...undoState, depth: 2 });
    const first = saveLayout(layout);
    await vi.waitFor(() => expect(api.undoState).toHaveBeenCalledOnce());
    setFormDraft(edited);
    await saveLayout(edited);
    stale.resolve({ ...undoState, depth: 1 });
    await first;
    expect(useStore.getState().undoState.depth).toBe(2);
    expect(useStore.getState().toast?.message).toBe("Form Second version saved");
  });

  it("keeps edits retryable when a save fails and uses the assigned ID after a retry", async () => {
    vi.mocked(api.saveLayout).mockRejectedValueOnce(new Error("Save failed"));
    const { saveLayout, setFormDraft } = useStore.getState();
    const first = saveLayout(layout);
    const edited = { ...layout, name: "Updated contacts" };
    setFormDraft(edited);
    expect(await first).toBeNull();
    expect(activeFormDraft(useStore.getState())?.layout).toBe(edited);

    vi.mocked(api.saveLayout).mockResolvedValueOnce({ ...saved, name: edited.name });
    vi.mocked(api.undoState).mockRejectedValueOnce(new Error("Undo state unavailable"));
    await saveLayout(edited);
    expect(useStore.getState().activeLayoutId).toBe(saved.id);
    expect(activeFormDraft(useStore.getState())).toBeUndefined();
    expect(useStore.getState().toast?.message).toBe("Undo state unavailable");
  });

  it("ignores a late save after closing and reopening the same table", async () => {
    const write = deferred<Layout>();
    vi.mocked(api.saveLayout).mockReturnValueOnce(write.promise);
    const pending = useStore.getState().saveLayout(layout);
    await useStore.getState().closeWorkspace();
    useStore.setState({ activeTable: layout.table, schema: { tables: [], layouts: [], relations: [] } });
    useStore.getState().setFormDraft({ ...layout, name: "Different workspace" });
    write.resolve(saved);
    await pending;
    expect(useStore.getState().schema?.layouts).toEqual([]);
    expect(activeFormDraft(useStore.getState())?.layout?.name).toBe("Different workspace");
  });
});

describe("workspace readiness", () => {
  const info = {
    name: "Studio", path: "Studio.slab", formatVersion: 2, journalMode: "wal", tables: [],
  };

  beforeEach(() => {
    const recent = new Map<string, string>();
    vi.stubGlobal("window", {
      setTimeout: vi.fn(),
      localStorage: {
        getItem: (key: string) => recent.get(key) ?? null,
        setItem: (key: string, value: string) => recent.set(key, value),
        removeItem: (key: string) => recent.delete(key),
      },
    });
    vi.mocked(api.getSchema).mockResolvedValue({ layouts: [], relations: [], tables: [] });
    vi.mocked(api.undoState).mockResolvedValue(useStore.getState().undoState);
  });

  it.each(["success", "failure"])("waits for table write %s before replacing the writer", async (outcome) => {
    const write = deferred<Awaited<ReturnType<typeof api.createTable>>>();
    vi.mocked(api.createTable).mockReturnValueOnce(write.promise);
    const next = { ...info, path: "New.slab", name: "New" };
    vi.mocked(api.openWorkspace).mockResolvedValueOnce(next);
    useStore.setState({ info });
    const draft = { name: "Orders", columns: [] };
    const creating = useStore.getState().createTable(draft);
    const opening = useStore.getState().openWorkspace(next.path);
    expect(api.openWorkspace).not.toHaveBeenCalled();
    if (outcome === "failure") write.reject(new Error("Write failed"));
    else write.resolve({ ...draft, id: "old", created_at: 1 });
    expect(await creating).toBe(false);
    expect(await opening).toBe(true);
    expect(useStore.getState().info).toBe(next);
    expect(useStore.getState().activeTable).toBeNull();
    expect(api.getSchema).toHaveBeenCalledTimes(1);
  });

  it("refreshes a committed table when the requested workspace fails to open", async () => {
    const table = { name: "Orders", id: "orders", created_at: 1, columns: [] };
    vi.mocked(api.createTable).mockResolvedValueOnce(table);
    vi.mocked(api.openWorkspace).mockRejectedValueOnce(new Error("Unavailable"));
    vi.mocked(api.getSchema).mockResolvedValueOnce({ tables: [table], layouts: [], relations: [] });
    vi.mocked(api.workspaceInfo).mockResolvedValueOnce(info);
    useStore.setState({ info, activeTable: table.name });
    const creating = useStore.getState().createTable({ name: table.name, columns: [] });
    expect(await useStore.getState().openWorkspace("Missing.slab")).toBe(false);
    expect(await creating).toBe(true);
    expect(useStore.getState().schema?.tables).toEqual([table]);
    expect(useStore.getState().toast?.tone).toBe("error");
  });

  it.each(["success", "failure"])("waits for a replacement Open to settle with %s", async (outcome) => {
    const table = { name: "Orders", id: "orders", created_at: 1, columns: [] };
    const first = deferred<WorkspaceInfoDto>();
    const next = deferred<WorkspaceInfoDto>();
    const started = deferred<void>();
    vi.mocked(api.createTable).mockResolvedValueOnce(table);
    vi.mocked(api.openWorkspace).mockImplementationOnce(() => {
      started.resolve();
      return first.promise;
    }).mockReturnValueOnce(next.promise);
    const replacement = { ...info, path: "Other.slab" };
    const tables = outcome === "failure" ? [table] : [];
    vi.mocked(api.getSchema).mockResolvedValueOnce({ tables, layouts: [], relations: [] });
    vi.mocked(api.workspaceInfo).mockResolvedValueOnce(info);
    useStore.setState({ info, activeTable: table.name });
    const creating = useStore.getState().createTable({ name: table.name, columns: [] });
    const earlier = useStore.getState().openWorkspace("Missing.slab");
    await started.promise;
    // Start the next Open in a separate event, after the write has observed the first.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const later = useStore.getState().openWorkspace(replacement.path);
    first.reject(new Error("Unavailable"));
    await earlier;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(api.getSchema).not.toHaveBeenCalled();
    if (outcome === "failure") next.reject(new Error("Still unavailable"));
    else next.resolve(replacement);
    expect(await later).toBe(outcome === "success");
    expect(await creating).toBe(outcome === "failure");
    expect(useStore.getState().schema?.tables).toEqual(tables);
    expect(api.getSchema).toHaveBeenCalledTimes(1);
  });

  it("does not send a table draft to storage during a workspace switch", async () => {
    const replacement = deferred<WorkspaceInfoDto>();
    vi.mocked(api.openWorkspace).mockReturnValueOnce(replacement.promise);
    useStore.setState({ info });
    const opening = useStore.getState().openWorkspace("New.slab");
    const created = await useStore.getState().createTable({ name: "Orders", columns: [] });
    replacement.resolve({ ...info, path: "New.slab", name: "New" });
    await opening;
    expect(created).toBe(false);
    expect(api.createTable).not.toHaveBeenCalled();
  });

  it.each(["metadata", "selection"])("ignores a table creation after switching during %s", async (stage) => {
    const table = { id: "old", name: "Orders", columns: [], created_at: 1 };
    const schema = { tables: [table], layouts: [], relations: [] };
    const pause = deferred<void>();
    const started = deferred<void>();
    const waitAt = async (step: string) => {
      if (stage !== step) return;
      started.resolve();
      await pause.promise;
    };
    vi.mocked(api.createTable).mockResolvedValueOnce(table);
    vi.mocked(api.getSchema).mockImplementationOnce(async () => {
      await waitAt("metadata");
      return schema;
    });
    vi.mocked(api.workspaceInfo).mockResolvedValue(info);
    const selectTable = vi.fn(() => waitAt("selection"));
    useStore.setState({ info, schema, activeTable: table.name, selectTable });
    const pending = useStore.getState().createTable({ name: table.name, columns: [] });
    await started.promise;
    await useStore.getState().closeWorkspace();
    const next = { tables: [], layouts: [], relations: [] };
    useStore.setState({ schema: next, info: { ...info, name: "New" }, toast: null });
    pause.resolve();
    expect(await pending).toBe(false);
    expect(selectTable).toHaveBeenCalledTimes(stage === "selection" ? 1 : 0);
    expect(useStore.getState().schema).toBe(next);
    expect(useStore.getState().toast).toBeNull();
  });

  it.each(["success", "failure"])("ignores a late integrity %s from a closed workspace", async (outcome) => {
    const report = deferred<Awaited<ReturnType<typeof api.integrityCheck>>>();
    vi.mocked(api.integrityCheck).mockReturnValueOnce(report.promise);
    useStore.setState({ info });
    const pending = useStore.getState().checkIntegrity();
    expect(useStore.getState().integrity).toBe("checking");
    await useStore.getState().closeWorkspace();
    if (outcome === "failure") report.reject(new Error("Previous workspace closed"));
    else report.resolve({
      integrity: "ok", foreignKeyViolations: 0, journalMode: "wal", pageCount: 2,
      auditChain: true, auditEntries: 1, auditTamper: null,
    });
    await pending;
    expect(useStore.getState().integrity).toBe("unchecked");
    expect(useStore.getState().integrityCheckedAt).toBeNull();
    expect(useStore.getState().integrityReport).toBeNull();
  });

  it.each([
    ["openWorkspace", () => useStore.getState().openWorkspace(info.path)],
    ["createWorkspace", () => useStore.getState().createWorkspace(info.path, info.name)],
    ["loadSample", () => useStore.getState().loadSample()],
  ] as const)(
    "orders the next open behind %s and publishes only the newer workspace",
    async (method, start) => {
      const newer = { ...info, path: "Newer.slab", name: "Newer" };
      const earlier = deferred<WorkspaceInfoDto>();
      const later = deferred<WorkspaceInfoDto>();
      vi.mocked(api[method]).mockReturnValueOnce(earlier.promise);
      vi.mocked(api.openWorkspace).mockReturnValueOnce(later.promise);
      const first = start();
      const second = useStore.getState().openWorkspace(newer.path);
      expect(api.openWorkspace).not.toHaveBeenCalledWith(newer.path);
      earlier.resolve(info);
      await first;
      expect(useStore.getState().busy).toBe(true);
      expect(window.localStorage.getItem("slabbase.recent")).toBeNull();
      later.resolve(newer);
      expect(await second).toBe(true);
      expect(useStore.getState().info).toBe(newer);
      expect(api.getSchema).toHaveBeenCalledTimes(1);
      expect(api.undoState).toHaveBeenCalledTimes(1);
      expect(window.localStorage.getItem("slabbase.recent")).toBe(newer.path);
    },
  );

  it("continues opening after a superseded request fails", async () => {
    vi.mocked(api.openWorkspace)
      .mockRejectedValueOnce(new Error("Older request failed"))
      .mockResolvedValueOnce(info);
    const first = useStore.getState().openWorkspace("Missing.slab");
    const second = useStore.getState().openWorkspace(info.path);
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect(useStore.getState().info).toBe(info);
    expect(useStore.getState().toast?.message).toBe("Workspace opened");
  });

  it("does not reopen a workspace after a later close", async () => {
    vi.mocked(api.openWorkspace).mockResolvedValueOnce(info);
    const first = useStore.getState().openWorkspace(info.path);
    const closed = useStore.getState().closeWorkspace();
    await closed;
    expect(await first).toBe(false);
    expect(useStore.getState().info).toBeNull();
    expect(window.localStorage.getItem("slabbase.recent")).toBeNull();
  });

  it("reports an incomplete create to the sample launcher", async () => {
    const { undoState } = useStore.getState();
    useStore.setState({ undoState: { ...undoState, depth: 1, can_undo: true } });
    vi.mocked(api.createWorkspace).mockResolvedValueOnce(info);
    vi.mocked(api.undoState).mockRejectedValueOnce(new Error("Undo state unavailable"));
    const created = await useStore.getState().createWorkspace(info.path, info.name);
    expect(created).toBe(false);
    expect(window.localStorage.getItem("slabbase.recent")).toBeNull();
    expect(useStore.getState().toast?.message).toBe("Undo state unavailable");
    expect(useStore.getState().busy).toBe(false);
    expect(useStore.getState().undoState).toEqual(undoState);
  });

  it("does not replace a sample metadata error with success", async () => {
    vi.mocked(api.loadSample).mockResolvedValueOnce(info);
    vi.mocked(api.undoState).mockRejectedValueOnce(new Error("Undo state unavailable"));
    await useStore.getState().loadSample();
    expect(useStore.getState().toast?.message).toBe("Undo state unavailable");
    expect(useStore.getState().booting).toBe(false);
  });

  it("keeps the newer recent path when the same workspace opens twice", async () => {
    vi.mocked(api.openWorkspace).mockResolvedValue(info);
    const stale = deferred<UndoState>();
    vi.mocked(api.undoState).mockReturnValueOnce(stale.promise);
    const first = useStore.getState().openWorkspace(info.path);
    await vi.waitFor(() => expect(api.undoState).toHaveBeenCalledOnce());
    expect(await useStore.getState().openWorkspace(info.path)).toBe(true);
    stale.resolve({ ...useStore.getState().undoState, depth: 1 });
    expect(await first).toBe(false);
    expect(useStore.getState().undoState.depth).toBe(0);
    expect(window.localStorage.getItem("slabbase.recent")).toBe(info.path);
  });
});

describe("closing a workspace", () => {
  beforeEach(() => {
    useStore.setState({
      activeTable: "Clients",
      sort: [{ column: "name", direction: "asc" }],
      filters: [{ column: "name", op: "contains", value: { Text: "ada" } }],
    });
  });

  it("leaves no query behind for the next workspace", async () => {
    await useStore.getState().closeWorkspace();
    const state = useStore.getState();
    expect(state.activeTable).toBeNull();
    expect(state.sort).toEqual([]);
    expect(state.filters).toEqual([]);
    expect(state.rows).toEqual([]);
  });
});
