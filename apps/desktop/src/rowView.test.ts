import { describe, expect, it } from "vitest";
import type { PageFrame, PageQuery, Schema } from "./bindings";
import { createRowView, EMPTY_ROW_VIEW } from "./rowView";
import type { AppStore } from "./storeTypes";

const schema = {
  tables: [
    {
      name: "Clients",
      columns: [{ name: "name" }, { name: "city" }],
    },
    { name: "Invoices", columns: [{ name: "amount" }] },
  ],
  relations: [],
  layouts: [],
} as unknown as Schema;

function page(ids: number[], total: number | null = null, next: string | null = null): PageFrame {
  return {
    columns: ["name"],
    rows: ids.map((id) => ({ id, values: [{ Text: `row ${id}` }] })),
    next_cursor: next as PageFrame["next_cursor"],
    elapsed_ms: 1,
    total_rows: total,
    index_hint: null,
  };
}

// A store stand-in and a page loader whose answers the test releases by hand.
function harness(initial: Partial<AppStore> = {}) {
  let state = { ...EMPTY_ROW_VIEW, schema, info: null, ...initial } as AppStore;
  const get = () => state;
  const set = (patch: Partial<AppStore> | ((s: AppStore) => Partial<AppStore>)) => {
    state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  };
  const pending: {
    query: PageQuery;
    resolve: (frame: PageFrame) => void;
    reject: (error: Error) => void;
  }[] = [];
  const pageRows = (query: PageQuery) =>
    new Promise<PageFrame>((resolve, reject) => pending.push({ query, resolve, reject }));
  const view = createRowView(get, set as never, pageRows);
  return { view, get, pending };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("row view", () => {
  it("forgets the Total on a Query change until its first page lands", async () => {
    const { view, get, pending } = harness({ activeTable: "Clients", rows: page([1, 2]).rows.map((r) => ({ id: r.id, values: {} })), totalRows: 2 });
    const before = get().queryGeneration;
    const done = view.changeQuery({
      filters: [{ column: "name", op: "contains", value: { Text: "a" } }],
    });
    expect(get().totalRows).toBeNull();
    expect(get().queryGeneration).toBe(before + 1);
    // Same table: the old rows stay visible while the new page loads.
    expect(get().rows).toHaveLength(2);
    pending[0]!.resolve(page([1], 1));
    await done;
    expect(get().totalRows).toBe(1);
    expect(get().rows.map((row) => row.id)).toEqual([1]);
  });

  it("does not continue a new Query from the old one's cursor", async () => {
    const { view, get, pending } = harness({
      activeTable: "Clients",
      nextCursor: { column: "id", value: { Integer: 200 }, row_id: 200 },
      hasMore: true,
    });
    const done = view.changeQuery({
      filters: [{ column: "name", op: "contains", value: { Text: "a" } }],
    });
    pending[0]!.reject(new Error("offline"));
    await done;
    expect(get().pageError).toBe("offline");
    void view.loadMore();
    expect(pending).toHaveLength(1);
  });

  it("keeps its place on a Refresh", async () => {
    const { view, get, pending } = harness({ activeTable: "Clients", totalRows: 2 });
    const before = get().queryGeneration;
    const done = view.refresh();
    expect(get().totalRows).toBe(2);
    expect(get().queryGeneration).toBe(before);
    pending[0]!.resolve(page([1, 2], 2));
    await done;
    expect(get().rows).toHaveLength(2);
  });

  it("drops a page that a newer request superseded", async () => {
    const { view, get, pending } = harness({ activeTable: "Clients" });
    const first = view.changeQuery({ sort: [{ column: "name", direction: "asc" }] });
    const second = view.changeQuery({ sort: [{ column: "name", direction: "desc" }] });
    pending[1]!.resolve(page([2, 1]));
    await second;
    pending[0]!.resolve(page([1, 2]));
    await first;
    expect(get().rows.map((row) => row.id)).toEqual([2, 1]);
  });

  it("drops a load-more page that a Refresh superseded", async () => {
    const { view, get, pending } = harness({ activeTable: "Clients", hasMore: true });
    const more = view.loadMore();
    const fresh = view.refresh();
    pending[1]!.resolve(page([1, 2]));
    await fresh;
    pending[0]!.resolve(page([3, 4]));
    await more;
    expect(get().rows.map((row) => row.id)).toEqual([1, 2]);
  });

  it("prunes a dropped sort column and reloads", async () => {
    const { view, get, pending } = harness({
      activeTable: "Clients",
      sort: [{ column: "gone", direction: "asc" }],
    });
    const done = view.reconcile();
    await settle();
    expect(get().sort).toEqual([]);
    expect(pending[0]!.query.sort).toEqual([]);
    pending[0]!.resolve(page([1]));
    expect(await done).toBe(true);
  });

  it("does nothing when the schema still fits the Query", async () => {
    const sort = [{ column: "name", direction: "asc" as const }];
    const { view, get, pending } = harness({ activeTable: "Clients", sort });
    const before = get().queryGeneration;
    expect(await view.reconcile()).toBe(false);
    expect(get().queryGeneration).toBe(before);
    expect(get().sort).toBe(sort);
    expect(pending).toHaveLength(0);
  });

  it("follows a rename of the active table and keeps its sort", async () => {
    const renamed = { ...schema, tables: [{ ...schema.tables[0]!, name: "People" }] } as Schema;
    const sort = [{ column: "name", direction: "asc" as const }];
    const { view, get } = harness({ activeTable: "Clients", schema: renamed, sort });
    void view.reconcile({ oldName: "Clients", newName: "People" });
    expect(get().activeTable).toBe("People");
    expect(get().sort).toEqual(sort);
  });

  it("falls back to the first table when the active one went away", () => {
    const { view, get } = harness({
      activeTable: "Dropped",
      sort: [{ column: "name", direction: "asc" }],
    });
    void view.reconcile();
    expect(get().activeTable).toBe("Clients");
    expect(get().sort).toEqual([]);
  });

  it("puts a saved record back only into its own table", () => {
    const { view, get } = harness({
      activeTable: "Clients",
      rows: [{ id: 7, values: { name: { Text: "old" } } }],
    });
    view.putRecord("Invoices", { id: 7, values: { amount: { Text: "foreign" } } });
    expect(get().rows[0]!.values).toEqual({ name: { Text: "old" } });
    view.putRecord("Clients", { id: 7, values: { name: { Text: "new" } } });
    expect(get().rows[0]!.values).toEqual({ name: { Text: "new" } });
  });

  it("resets everything and ignores a page still in flight", async () => {
    const { view, get, pending } = harness({ activeTable: "Clients" });
    const done = view.refresh();
    view.reset();
    pending[0]!.resolve(page([1]));
    await done;
    expect(get().activeTable).toBeNull();
    expect(get().rows).toEqual([]);
    expect(get().loadingRows).toBe(false);
  });
});
