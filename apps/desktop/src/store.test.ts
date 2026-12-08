import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  api: {
    closeWorkspace: vi.fn(async () => {}),
  },
}));

const { useStore } = await import("./store");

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
