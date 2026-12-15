import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import type { Layout } from "./bindings";
import { activeFormDraft } from "./storeForms";

vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  api: {
    closeWorkspace: vi.fn(async () => {}),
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
