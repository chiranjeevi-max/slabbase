import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import type { Layout } from "./bindings";
import { activeFormDraft } from "./storeForms";

vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  api: {
    closeWorkspace: vi.fn(async () => {}),
    openWorkspace: vi.fn(),
    createWorkspace: vi.fn(),
    loadSample: vi.fn(),
    getSchema: vi.fn(),
    saveLayout: vi.fn(),
    undoState: vi.fn(),
  },
}));

const { useStore } = await import("./store");

afterEach(() => {
  useStore.setState(useStore.getInitialState(), true);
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
    useStore.setState({
      activeTable: layout.table,
      schema: { tables: [], layouts: [], relations: [] },
    });
    useStore.getState().setFormDraft(layout);
  });

  it("keeps edits retryable when a save fails and uses the assigned ID after a retry", async () => {
    vi.mocked(api.saveLayout).mockRejectedValueOnce(new Error("Save failed"));
    const { saveLayout, setFormDraft } = useStore.getState();
    const first = saveLayout(layout);
    const edited = { ...layout, name: "Updated contacts" };
    setFormDraft(edited);
    expect(await first).toBeNull();
    expect(activeFormDraft(useStore.getState())).toEqual({ layout: edited });

    vi.mocked(api.saveLayout).mockResolvedValueOnce({ ...saved, name: edited.name });
    vi.mocked(api.undoState).mockRejectedValueOnce(new Error("Undo state unavailable"));
    await saveLayout(edited);
    expect(useStore.getState().activeLayoutId).toBe(saved.id);
    expect(activeFormDraft(useStore.getState())).toBeUndefined();
    expect(useStore.getState().toast?.message).toBe("Undo state unavailable");
  });

  it("ignores a late save after closing and reopening the same table", async () => {
    let finish!: (result: Layout) => void;
    vi.mocked(api.saveLayout).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const pending = useStore.getState().saveLayout(layout);
    await useStore.getState().closeWorkspace();
    useStore.setState({ activeTable: layout.table, schema: { tables: [], layouts: [], relations: [] } });
    useStore.getState().setFormDraft({ ...layout, name: "Different workspace" });
    finish(saved);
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
  });

  it("reports an incomplete create to the sample launcher", async () => {
    vi.mocked(api.createWorkspace).mockResolvedValueOnce(info);
    vi.mocked(api.undoState).mockRejectedValueOnce(new Error("Undo state unavailable"));
    const created = await useStore.getState().createWorkspace(info.path, info.name);
    expect(created).toBe(false);
    expect(window.localStorage.getItem("slabbase.recent")).toBeNull();
    expect(useStore.getState().toast?.message).toBe("Undo state unavailable");
    expect(useStore.getState().busy).toBe(false);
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
    const undo = useStore.getState().undoState;
    let finish!: (result: typeof undo) => void;
    vi.mocked(api.undoState)
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(undo);
    const first = useStore.getState().openWorkspace(info.path);
    await Promise.resolve();
    expect(await useStore.getState().openWorkspace(info.path)).toBe(true);
    finish(undo);
    expect(await first).toBe(false);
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
