import type { ServiceModel } from "@atscript/odata";
import { describe, expect, it } from "vite-plus/test";

import {
  HOST,
  NORTHWIND,
  json,
  model,
  noContent,
  rejection,
  roasteryModel,
  stack,
  text,
  v2,
  v2Error,
  v2One,
  v4,
} from "./helpers";

type Row = Record<string, unknown>;

/** A service with the rows of two entity sets, the parents and their children. */
interface Shop {
  v2: boolean;
  root: string;
  model: () => ServiceModel;
  parent: { type: string; set: string; key: string; field: string; nav: string; row: Row };
  child: { type: string; set: string; key: string; fk: string; field: string; row: Row };
}

const SHOPS: Record<string, Shop> = {
  // Every entity has an ETag.
  v4: {
    v2: false,
    root: `${HOST}/roastery`,
    model: roasteryModel,
    parent: {
      type: "Order",
      set: "Orders",
      key: "ID",
      field: "country_code",
      nav: "items",
      row: { cafe_ID: 1, deliveryDate: "2026-01-01" },
    },
    child: {
      type: "OrderItem",
      set: "OrderItems",
      key: "ID",
      fk: "order_ID",
      field: "quantityKg",
      row: { coffee_ID: 5 },
    },
  },
  // No entity has one.
  v2: {
    v2: true,
    root: NORTHWIND,
    model: () => model("northwind-v2.xml"),
    parent: {
      type: "Category",
      set: "Categories",
      key: "CategoryID",
      field: "CategoryName",
      nav: "Products",
      row: {},
    },
    child: {
      type: "Product",
      set: "Products",
      key: "ProductID",
      fk: "CategoryID",
      field: "ReorderLevel",
      row: { ProductName: "Tea", Discontinued: false },
    },
  },
};

/** Whether a row meets a `$filter` of equalities in `and` groups, joined by `or`. */
const meets = (row: Row, filter: string): boolean =>
  filter.split(" or ").some((group) =>
    group.split(" and ").every((term) => {
      const [name, value] = term.replaceAll(/[()]/g, "").split(" eq ");
      return String(row[name!]) === value!.replaceAll("'", "");
    }),
  );

describe.each(Object.entries(SHOPS))("the children a write carries, on OData %s", (_name, shop) => {
  const { parent, child } = shop;
  const update = shop.v2 ? "MERGE" : "PATCH";
  const parentRow = (key: number): Row => ({
    [parent.key]: key,
    [parent.field]: "A",
    ...parent.row,
  });
  const childRow = (key: number, fk = 7): Row => ({
    [child.key]: key,
    [child.fk]: fk,
    [child.field]: 1,
    ...child.row,
  });

  /** The service: the parents 7 and 8, the children 1 and 2 of 7 and 3 of 8. */
  function serve(options: { before?: (write: string, rows: Row[]) => void } = {}) {
    const sets: Record<string, { key: string; rows: Row[] }> = {
      [parent.set]: {
        key: parent.key,
        rows: [parentRow(7), parentRow(8)],
      },
      [child.set]: { key: child.key, rows: [childRow(1), childRow(2), childRow(3, 8)] },
    };
    const writes: unknown[][] = [];
    const answer = (row: Row): Row =>
      shop.v2 ? row : { ...row, "@odata.etag": `W/"${String(row[child.key])}"` };
    const fetch = async (url: string, init: RequestInit): Promise<Response> => {
      const [path, search = ""] = decodeURIComponent(url)
        .slice(shop.root.length + 1)
        .split("?");
      const [, set, id] = /^(\w+)(?:\(\w+=(\d+)\))?/.exec(path!)!;
      const { key, rows } = sets[set!]!;
      const method = init.method ?? "GET";
      if (method !== "GET") {
        const target = id === undefined ? set! : `${set}(${id})`;
        options.before?.(`${method} ${target}`, sets[child.set]!.rows);
        const body = typeof init.body === "string" ? (JSON.parse(init.body) as Row) : undefined;
        writes.push(body ? [method, target, body] : [method, target]);
        if (method === "POST") {
          const row = answer({ ...body, [key]: 9 });
          return json(shop.v2 ? { d: row } : row, { status: 201 });
        }
      }
      const filter = new URLSearchParams(search.replaceAll("+", "%2B")).get("$filter");
      const found = rows.filter((row) =>
        id === undefined ? !filter || meets(row, filter) : String(row[key]) === id,
      );
      if (path!.endsWith("/$count")) return text(String(found.length));
      if (id === undefined) return shop.v2 ? v2(found) : v4(found.map(answer));
      if (found.length === 0) return v2Error(404, "", "Not found");
      if (method === "DELETE") rows.splice(rows.indexOf(found[0]!), 1);
      if (method !== "GET") return noContent();
      return shop.v2 ? v2One(found[0]!) : json(answer(found[0]!));
    };
    const s = stack(shop.model(), shop.root, [], {
      fetch: fetch as never,
      service: { csrf: false },
    });
    for (const type of [parent.type, child.type]) {
      (s.types[type]!.metadata as Map<string, unknown>).set("db.depth.limit", 1);
    }
    s.table(child.type);
    const parents = s.table(parent.type);
    const patch = (children: unknown, key = 7) =>
      parents.updateOne({
        [parent.key]: key,
        [parent.field]: "B",
        [parent.nav]: children,
      } as never);
    const replace = (children?: unknown) =>
      parents.replaceOne({
        [parent.key]: 7,
        ...parent.row,
        [parent.field]: "B",
        ...(children === undefined ? {} : { [parent.nav]: children }),
      } as never);
    return { patch, replace, writes };
  }

  const patched = [update, `${parent.set}(7)`, { [parent.field]: "B" }];
  const put = ["PUT", `${parent.set}(7)`, expect.objectContaining({ [parent.field]: "B" })];
  const change = { [child.field]: 5 };
  const replaced = (key: number) => [
    "PUT",
    `${child.set}(${key})`,
    expect.objectContaining({ [child.fk]: 7, ...change }),
  ];
  const { [child.fk]: _fk, [child.key]: _key, ...fresh } = { ...childRow(0), ...change };
  const created = ["POST", child.set, expect.objectContaining({ [child.fk]: 7, ...change })];

  it.each<[string, unknown, unknown[][]]>([
    ["$insert", { $insert: [fresh] }, [created]],
    [
      "$update",
      { $update: [{ [child.key]: 1, ...change }] },
      [[update, `${child.set}(1)`, change]],
    ],
    [
      "$upsert",
      { $upsert: [{ [child.key]: 2, ...change }, fresh] },
      [[update, `${child.set}(2)`, change], created],
    ],
    ["$remove of one", { $remove: [{ [child.key]: 1 }] }, [["DELETE", `${child.set}(1)`]]],
    [
      "$remove of several",
      { $remove: [{ [child.key]: 1 }, { [child.key]: 2 }] },
      [
        ["DELETE", `${child.set}(1)`],
        ["DELETE", `${child.set}(2)`],
      ],
    ],
    [
      "$replace",
      { $replace: [{ [child.key]: 2, ...fresh }, fresh] },
      [["DELETE", `${child.set}(1)`], replaced(2), created],
    ],
  ])("writes the parent, then each child of a patch: %s", async (_op, children, writes) => {
    const s = serve();
    expect(await s.patch(children)).toMatchObject({ matchedCount: 1 });
    expect(s.writes).toEqual([patched, ...writes]);
  });

  it("writes the parent, then each child of a replace", async () => {
    const s = serve();
    await s.replace([{ [child.key]: 2, ...fresh }, fresh]);
    expect(s.writes).toEqual([put, ["DELETE", `${child.set}(1)`], replaced(2), created]);
  });

  it("leaves the children as they are on a replace without them", async () => {
    const s = serve();
    expect(await s.replace()).toMatchObject({ matchedCount: 1 });
    expect(s.writes).toEqual([put]);
  });

  it("refuses the child of another parent before anything is written", async () => {
    const entry = { [child.key]: 3, ...change };
    for (const run of [
      (s: ReturnType<typeof serve>) => s.patch({ $update: [entry] }),
      (s: ReturnType<typeof serve>) => s.patch({ $remove: [{ [child.key]: 3 }] }),
      (s: ReturnType<typeof serve>) => s.patch({ $upsert: [entry] }),
      (s: ReturnType<typeof serve>) => s.patch({ $replace: [{ ...fresh, ...entry }] }),
      (s: ReturnType<typeof serve>) => s.replace([{ ...fresh, ...entry }]),
    ]) {
      const s = serve();
      expect(await rejection(() => run(s))).toMatchObject({ code: "CONFLICT" });
      expect(s.writes).toEqual([]);
    }
  });

  it("does not write a child that went to another parent meanwhile", async () => {
    const s = serve({
      before: (write, rows) => {
        if (write === `${update} ${parent.set}(7)`) rows[0]![child.fk] = 8;
      },
    });
    const run = () => s.patch({ $update: [{ [child.key]: 1, ...change }] });
    expect(await rejection(run)).toMatchObject({ code: "CONFLICT" });
    expect(s.writes).toEqual([patched]);
  });
});

describe("the children a write carries, the foreign key part of their key", () => {
  /** Order 1 with the products 11 and 12, order 2 with 11. */
  function serve() {
    const rows = [
      { OrderID: 1, ProductID: 11 },
      { OrderID: 1, ProductID: 12 },
      { OrderID: 2, ProductID: 11 },
    ];
    const writes: string[] = [];
    const fetch = async (url: string, init: RequestInit): Promise<Response> => {
      const [path, search = ""] = decodeURIComponent(url)
        .slice(NORTHWIND.length + 1)
        .split("?");
      if (init.method !== "GET") {
        writes.push(`${init.method} ${path}`);
        return noContent();
      }
      if (path!.endsWith(")")) return v2One({ OrderID: 1 });
      const filter = new URLSearchParams(search).get("$filter")!;
      return v2(rows.filter((row) => meets(row, filter)));
    };
    const s = stack("northwind-v2.xml", NORTHWIND, [], {
      fetch: fetch as never,
      service: { csrf: false },
    });
    (s.types.Order!.metadata as Map<string, unknown>).set("db.depth.limit", 1);
    s.table("Order_Detail");
    const orders = s.table("Order");
    const order = { OrderID: 1, ShipCity: "Oslo" };
    const patch = (Order_Details: unknown) =>
      orders.updateOne({ ...order, Order_Details } as never);
    const replace = (Order_Details: unknown) =>
      orders.replaceOne({ ...order, Order_Details } as never);
    return { patch, replace, writes };
  }
  const detail = { UnitPrice: "1", Quantity: 3, Discount: 0 };

  it("writes and removes the parent's own", async () => {
    const s = serve();
    await s.patch({
      $update: [{ OrderID: 1, ProductID: 12, Quantity: 3 }],
      $remove: [{ OrderID: 1, ProductID: 11 }],
    });
    expect(s.writes).toEqual([
      "MERGE Orders(OrderID=1)",
      "DELETE Order_Details(OrderID=1,ProductID=11)",
      "MERGE Order_Details(OrderID=1,ProductID=12)",
    ]);
  });

  it.each(["patch", "replace"] as const)(
    "gives the entries of a list the parent's key and removes the others (%s)",
    async (write) => {
      const s = serve();
      const list = [{ ProductID: 12, ...detail }];
      await s[write](write === "patch" ? { $replace: list } : list);
      expect(s.writes).toEqual([
        `${write === "patch" ? "MERGE" : "PUT"} Orders(OrderID=1)`,
        "DELETE Order_Details(OrderID=1,ProductID=11)",
        "PUT Order_Details(OrderID=1,ProductID=12)",
      ]);
    },
  );

  it.each([
    ["stored", 11],
    ["not stored", 12],
  ])("refuses a key of another parent before anything is written: %s", async (_case, ProductID) => {
    const s = serve();
    for (const op of ["$update", "$remove"]) {
      const run = () => s.patch({ [op]: [{ OrderID: 2, ProductID }] });
      expect(await rejection(run)).toMatchObject({ code: "CONFLICT" });
    }
    expect(s.writes).toEqual([]);
  });
});
