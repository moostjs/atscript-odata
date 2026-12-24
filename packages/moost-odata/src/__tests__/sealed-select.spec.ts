import type { UniqueryControls } from "@atscript/db";
import { defineAnnotatedType, type TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { Inherit } from "moost";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { answered, roastery } from "../../../odata/src/__tests__/selections";
import { propsOf, viewOf } from "../../../odata/src/__tests__/view-type";
import { ODataReadableController } from "../index";
import {
  json,
  HOST,
  readableController,
  serve,
  served,
  stopServers,
  type ODataRoute,
} from "./helpers";

afterEach(stopServers);

/** A shipper as the service holds it: `Phone` is write-only, `CompanyName` masked by a hook. */
const SHIPPER = { ShipperID: 1, CompanyName: "MASKED", Phone: "SECRET", Undeclared: "SECRET" };
const ORDER = { OrderID: 7, ShipVia: 1, ShipCity: "SECRET", Shipper: SHIPPER };
const FIELDS = ["ShipperID", "CompanyName", "Phone"];

/** The service at its worst: every entity comes whole, whatever `$select` asks for. */
const route: ODataRoute = ({ path }) => {
  const row = () => ({
    ...(path.startsWith("Order") ? ORDER : SHIPPER),
    Orders: [{ ...ORDER, Shipper: { ...SHIPPER } }],
  });
  return /^\w+\(/.test(path) ? json(row()) : json({ value: [row()], "@odata.count": 1 });
};

const seal = (type: TAtscriptAnnotatedType, field: string) =>
  (propsOf(type).get(field)!.metadata as Map<string, unknown>).set("db.writeOnly", true);

/** A permission layer that takes `CompanyName` out of whatever is asked for. */
class Masked extends ODataReadableController<any> {
  protected override transformProjection(
    select?: UniqueryControls["$select"],
  ): UniqueryControls["$select"] | undefined {
    if (Array.isArray(select)) {
      const kept = select.filter((item) => item !== "CompanyName");
      if (kept.length > 0) return kept;
    }
    const excluded = Array.isArray(select) ? {} : (select as Record<string, 0> | undefined);
    return { ...excluded, CompanyName: 0 } as UniqueryControls["$select"];
  }
}
Inherit()(Masked);

/** The shippers (`/s`, masked `/masked`, without their key `/keyless`) and the orders (`/o`). */
async function shippers() {
  const service = served("northwind-v4.xml", HOST, route);
  seal(service.types.Shipper!, "Phone");
  seal(service.types.Order!, "ShipCity");
  const props = propsOf(service.types.Shipper!);
  const keyless = defineAnnotatedType("object")
    .annotate("db.view" as never, "Shippers" as never)
    .prop("CompanyName", props.get("CompanyName")!)
    .prop("Phone", props.get("Phone")!)
    .id("KeylessShippers").$type;
  const server = await serve((app) =>
    app.registerControllers(
      readableController(service.table("Shipper"), "s"),
      readableController(service.table("Shipper"), "masked", Masked),
      readableController(service.space.getView(keyless), "keyless"),
      readableController(service.table("Order"), "o"),
    ),
  );
  return { server, service };
}

const minus = (names: string[]) => names.map((name) => `-${name}`);

/** Every `$select` over `fields`: included, excluded, and the two mixed, each field first once. */
function selects(fields: string[]): string[] {
  const sets: string[][] = [[]];
  for (const field of fields) sets.push(...sets.map((set) => [...set, field]));
  const orders = sets.slice(1).flatMap((set) => set.map((f) => [f, ...set.filter((o) => o !== f)]));
  const all = orders.flatMap(([first, ...rest]) => [
    [first, ...rest],
    minus([first!, ...rest]),
    [first, ...minus(rest)],
    [`-${first}`, ...rest],
  ]);
  return [...new Set(all.map((names) => names.join(",")))];
}

type Reads = [name: string, at: string, fields: string[], query: (select: string) => string];

const READS: Reads[] = [
  ["the rows of a table", "/s", FIELDS, (s) => `$select=${s}`],
  ["the rows of a masked table", "/masked", FIELDS, (s) => `$select=${s}`],
  ["the rows of a view without a key", "/keyless", ["CompanyName", "Phone"], (s) => `$select=${s}`],
  ["a related row", "/o", FIELDS, (s) => `$with=Shipper($select=${s})`],
  ["related rows", "/s", ["OrderID", "ShipCity"], (s) => `$with=Orders($select=${s})`],
  ["rows two levels down", "/s", FIELDS, (s) => `$with=Orders($with=Shipper($select=${s}))`],
];

describe("no $select, plain, excluding or mixed, reads a sealed field", () => {
  it.each(READS)("of %s", async (_name, at, fields, query) => {
    const { server, service } = await shippers();
    const words = at === "/masked" ? ["SECRET", "MASKED"] : ["SECRET"];
    const sealed = at === "/masked" ? /Phone|ShipCity|CompanyName/ : /Phone|ShipCity/;
    const found: string[] = [];
    for (const select of selects(fields)) {
      for (const read of at === "/keyless" ? ["query", "pages"] : ["query", "pages", "one/1"]) {
        const path = `${at}/${read}?${query(select)}`;
        const { status, body } = await server.get(path);
        const text = JSON.stringify(body);
        if (
          ![200, 400].includes(status) ||
          (status === 200 && words.some((w) => text.includes(w)))
        ) {
          found.push(`${path}: ${status} ${text}`);
        }
      }
    }
    expect(found).toEqual([]);
    // The service is not asked for one either, nor for all properties for want of a list.
    for (const path of service.net.paths()) {
      expect(path).not.toMatch(sealed);
      expect(path).toContain("$select=");
      if (path.includes("$expand")) expect(path).toMatch(/\$expand=\w+\(\$select=/);
    }
  });
});

it("a projection hook that answers true and false reads what it names", async () => {
  for (const [projection, row] of [
    [{ ShipperID: true }, { ShipperID: 1 }],
    [{ CompanyName: false }, { ShipperID: 1 }],
  ] as const) {
    class Hooked extends ODataReadableController<any> {
      protected override transformProjection() {
        return projection as unknown as UniqueryControls["$select"];
      }
    }
    Inherit()(Hooked);
    const service = served("northwind-v4.xml", HOST, route);
    seal(service.types.Shipper!, "Phone");
    const server = await serve((app) =>
      app.registerControllers(readableController(service.table("Shipper"), "s", Hooked)),
    );
    expect((await server.get("/s/query")).body).toEqual([row]);
  }
});

/** A permission layer that hides the currency by `transformProjection`. */
class Projected extends ODataReadableController<any> {
  protected override transformProjection(
    select?: UniqueryControls["$select"],
  ): UniqueryControls["$select"] | undefined {
    if (!Array.isArray(select)) return ["ID", "price"];
    return select.filter((field) => field !== "currency_code");
  }
}
Inherit()(Projected);

/** One that hides it by `hasField`, on the rows and on related ones. */
class Hidden extends ODataReadableController<any> {
  protected override hasField(path: string): boolean {
    return !/(^|\.)currency_code$/.test(path) && super.hasField(path);
  }
}
Inherit()(Hidden);

// Atscript DB reads the currency of a selected amount with it (`@db.amount.currency.ref`).
describe("the currency of a selected amount, hidden", () => {
  const COFFEE = { ID: 1, name: "Sample", price: "18.50", currency_code: "SECRET" };
  const ITEM = { ID: 7, unitPrice: "18.50", currency_code: "SECRET", coffee: COFFEE };

  /** The coffees (`/c`) and the order items (`/i`), served by `Base`, the currency `sealed` or not. */
  async function coffees(Base: typeof ODataReadableController<any>, sealed: boolean) {
    const service = served(roastery(), HOST, ({ path }) => {
      const row = path.startsWith("Coffees") ? COFFEE : ITEM;
      return json(/^\w+\(/.test(path) ? row : { value: [row], "@odata.count": 1 });
    });
    if (sealed) {
      seal(service.types.Coffee!, "currency_code");
      seal(service.types.OrderItem!, "currency_code");
    }
    const server = await serve((app) =>
      app.registerControllers(
        readableController(service.table("Coffee"), "c", Base),
        readableController(service.table("OrderItem"), "i", Base),
      ),
    );
    return { server, service };
  }

  const LAYERS: [string, typeof ODataReadableController<any>, boolean][] = [
    ["transformProjection", Projected, false],
    ["hasField", Hidden, false],
    ["@db.writeOnly", ODataReadableController, true],
  ];
  const amount = { price: "18.50" };
  const related = { unitPrice: "18.50", coffee: { price: "18.50" } };

  it.each(LAYERS)("by %s, is neither read nor returned", async (layer, Base, sealed) => {
    const { server, service } = await coffees(Base, sealed);
    const reads: [string, string, object][] = [
      ["/c", "$select=price", { ID: 1, ...amount }],
      ["/c", "$select=name,price", { ID: 1, name: "Sample", ...amount }],
      ["/i", "$select=unitPrice&$with=coffee($select=price)", { ID: 7, ...related }],
    ];
    // Without a `$select`, `hasField` hides nothing: it judges the fields a request names.
    if (layer === "transformProjection") reads.push(["/c", "", { ID: 1, ...amount }]);
    for (const [at, query, row] of reads) {
      for (const read of ["query", "pages", `one/${at === "/c" ? 1 : 7}`]) {
        const { status, body } = await server.get(`${at}/${read}?${query}`);
        const [answered] = [body.data ?? body].flat();
        expect([at, read, status, answered]).toEqual([at, read, 200, row]);
      }
    }
    expect(service.net.paths().join()).not.toContain("currency_code");
  });
});

describe("a $select that leaves nothing it may read", () => {
  it("of sealed fields only answers the key, on a set without a version", async () => {
    const { server } = await shippers();
    const id = { ShipperID: 1 };
    expect((await server.get("/s/query?$select=Phone")).body).toEqual([id]);
    expect((await server.get("/s/pages?$select=Phone")).body.data).toEqual([id]);
    expect((await server.get("/s/one/1?$select=Phone")).body).toEqual(id);
    expect((await server.get("/masked/query?$select=Phone,CompanyName")).body).toEqual([id]);
    const { body } = await server.get("/o/query?$with=Shipper($select=Phone)");
    expect(body[0].Shipper).toEqual(id);
  });

  it("of sealed fields only answers the key and the version", async () => {
    const service = served(roastery(), HOST, ({ path }) => json({ value: [answered(path)] }));
    seal(service.types.Coffee!, "name");
    const server = await serve((app) =>
      app.registerControllers(readableController(service.table("Coffee"), "c")),
    );
    const { body } = await server.get("/c/query?$select=name");
    expect(body).toEqual([{ ID: 1, __etag: "c" }]);
    expect(service.net.paths()).toEqual(["Coffees?$top=1000&$select=ID"]);
  });

  it("is refused without a key, before the service is called", async () => {
    const { server, service } = await shippers();
    for (const [select, message] of [
      ["Phone", "it names no readable field"],
      ["-CompanyName", "it excludes every field"],
    ]) {
      const { status, body } = await server.get(`/keyless/query?$select=${select}`);
      expect(status).toBe(400);
      expect(body.errors).toMatchObject([{ path: "$select", message }]);
    }
    expect(service.net.paths()).toEqual([]);
  });

  it("of host fields only answers the key and them, and is refused without a key", async () => {
    // The caller may see the host field, not the fields of the service.
    class Rows extends ODataReadableController<any> {
      protected override hasField(path: string): boolean {
        return path === "mark" || (path === "ShipperID" && super.hasField(path));
      }
      protected computeHost(rows: Record<string, unknown>[]) {
        for (const row of rows) row.mark = 1;
      }
    }
    Inherit()(Rows);
    const service = served("northwind-v4.xml", HOST, route);
    const rowsOf = (id: string, fields?: string[]) => {
      const view = viewOf(service.types.Shipper!, id, { hosts: { mark: [] }, fields });
      const { metadata } = propsOf(view).get("mark")!;
      (metadata as Map<string, unknown>).set("db.compute.host", true);
      return service.space.getView(view as never);
    };
    const server = await serve((app) =>
      app.registerControllers(
        readableController(rowsOf("Keyed"), "keyed", Rows),
        readableController(rowsOf("Keyless", ["CompanyName"]), "keyless", Rows),
      ),
    );
    expect((await server.get("/keyed/query?$select=mark")).body).toEqual([
      { ShipperID: 1, mark: 1 },
    ]);
    service.net.calls.length = 0;
    const { status, body } = await server.get("/keyless/query?$select=mark");
    expect([status, body.errors[0].message]).toEqual([400, "it excludes every field"]);
    expect(service.net.paths()).toEqual([]);
  });

  it("is refused when it mixes included and excluded fields, at every level", async () => {
    const { server, service } = await shippers();
    for (const path of [
      "/s/query?$select=Phone,-CompanyName",
      "/s/pages?$select=-CompanyName,ShipperID",
      "/s/one/1?$select=Phone,-ShipperID",
      "/o/query?$with=Shipper($select=Phone,-CompanyName)",
      "/s/one/1?$with=Orders($with=Shipper($select=Phone,-CompanyName))",
    ]) {
      const { status, body } = await server.get(path);
      expect([path, status, body.errors[0].path]).toEqual([path, 400, "$select"]);
    }
    expect(service.net.paths()).toEqual([]);
  });
});

// The service does not say which fields its free-text search reads.
it("a set with a sealed field is not searchable, and /meta says so", async () => {
  const { server, service } = await shippers();
  expect((await server.get("/s/meta")).body).toMatchObject({
    searchable: false,
    searchIndexes: [],
  });
  expect((await server.get("/s/query?$search=x")).status).toBe(400);
  expect(service.net.paths()).toEqual([]);
});

// WHY: a number excluded after a list was taken for an index of it, so a short URL made an array
// as long as the number says, on every read.
it("a $select repeated with an excluded number is refused, however it is nested", async () => {
  const { server, service } = await shippers();
  const select = "$select=ShipperID&$select=-300000";
  for (const read of ["query", "pages", "one/1"]) {
    for (const path of [`/s/${read}?${select}`, `/o/${read}?$with=Shipper(${select})`]) {
      const { status, body } = await server.get(path);
      expect([path, status]).toEqual([path, 400]);
      expect(JSON.stringify(body).length).toBeLessThan(1000);
    }
  }
  expect(service.net.paths()).toEqual([]);
});

it("an empty $select reads every field a request may read, at every level", async () => {
  const { server, service } = await shippers();
  const row = { ShipperID: 1, CompanyName: "MASKED" };
  for (const $select of [[], {}]) {
    const query = { controls: { $select } } as never;
    const client = server.client("/s");
    expect(await client.query(query)).toEqual([row]);
    expect((await client.pages(query)).data).toEqual([row]);
    expect(await client.one(1, query)).toEqual(row);
    const $with = [{ name: "Shipper", controls: { $select } }];
    const [order] = await server.client("/o").query({ controls: { $with } } as never);
    expect(order).toMatchObject({ Shipper: row });
    expect(JSON.stringify(order)).not.toContain("SECRET");
  }
  expect(service.net.paths().join()).not.toMatch(/Phone|ShipCity/);
});
