import type { ODataSpace } from "@atscript/db-odata";
import { createODataSpace } from "@atscript/db-odata";
import {
  ALL_OWNERS,
  clearDbSpaces,
  DbAction,
  DbActionIDs,
  DbActionRow,
  provideDbSpace,
  ReadableController,
  TableController,
} from "@atscript/moost-db";
import { Post } from "@moostjs/event-http";
import { Inherit } from "moost";
import { afterAll, afterEach, describe, expect, it } from "vite-plus/test";

import {
  basicAuth,
  ODataOperation,
  ODataReadableController,
  ODataTableController,
  valueHelpControllers,
} from "../index";
import { generateService, removeCompiled, type GeneratedService } from "./compile";
import { rejection, serve, stopServers, type Server } from "./helpers";
import { shop, SHOP, SHOP_XML, type Shop, type ShopOptions, type Version } from "./owner-service";

/**
 * A table with an owner (`@db.table.ownedBy`) over an OData service: the application's `annotate`
 * blocks name the owner of the generated types, its controllers say whose rows a request is for.
 */

afterEach(stopServers);
afterEach(clearDbSpaces);
afterAll(removeCompiled);

/** The application's `.as` file: the owner of each type, compared exactly. */
const rules = (exact = "@db.column.collate 'binary'") => {
  const owner = (type: string, more = "") => `
@db.table.ownedBy 'Tenant'
${more}
export annotate ${type} {
  ${exact}
  Tenant
}
`;
  return `import { Order, Item, Customer, Slot } from './shop'
${owner("Order", "@db.depth.limit 1")}${owner("Item")}${owner("Customer")}${owner("Slot")}`;
};

/** A view of the orders, in a file of its own. */
const VIEW = `
import { Order } from './rules'
@db.view 'OrderRows'
@db.space 'shop'
@db.view.for Order
@db.view.writable
export interface OrderRow extends Order {}
`;

interface World extends Shop {
  generated: GeneratedService;
  types: Record<string, any>;
  space: ODataSpace;
}

async function world(
  version: Version,
  options: ShopOptions & { sources?: Record<string, string> } = {},
): Promise<World> {
  // A generated module holds one live state per process: each server gets its own.
  const generated = await generateService(
    SHOP_XML[version],
    { name: "shop", controllers: { writable: ["Orders", "Items", "Customers", "Slots"] } },
    { rules: rules(), ...options.sources },
  );
  const service = shop(version, options);
  const space = createODataSpace({
    baseUrl: SHOP,
    fetch: service.net.fetch,
    model: generated.module.model,
    types: generated.types,
    init: basicAuth({ user: "SVC", password: "pw" }),
    logger: { warn() {}, error() {}, info() {}, log() {}, debug() {} } as never,
  });
  provideDbSpace(space, "shop");
  return { ...service, generated, types: generated.types as Record<string, any>, space };
}

/** A controller of `type` at `path`, whose requests are for the rows of `acme`. */
function owned(type: any, path: string, Base: any = ODataTableController): Function {
  @TableController(type, path)
  class Controller extends Base {
    protected rowOwner() {
      return "acme";
    }
  }
  return Controller;
}

/** The controllers of the shop: the orders over their generated base, the rest over ours. */
const all = ({ types, generated }: World) => [
  owned(types.Order, "orders", generated.controllers.OrdersBase),
  owned(types.Item, "items"),
  owned(types.Customer, "customers"),
  owned(types.Slot, "slots"),
];

async function start(given: World, controllers: Function[]): Promise<Server> {
  await given.space.connect();
  return serve((app) => app.registerControllers(...controllers));
}

const sender = (app: Server) => (method: string, path: string, body?: unknown) =>
  app.send(path, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const release = (...ids: string[]) => ({ ids: ids.map((Id) => ({ Id })) });

describe.each<Version>(["v4", "v2"])("a table with an owner on OData %s", (version) => {
  it("reads the rows of the request's owner only, related rows included", async () => {
    const given = await world(version);
    const app = await start(given, all(given));
    const ids = async (path: string) => (await app.get(path)).body.map((row: any) => row.Id);

    expect(await ids("/orders/query")).toEqual(["1", "2"]);
    expect(await ids("/orders/query?Tenant=other")).toEqual([]);
    expect(await ids("/orders/query?Id=3^Tenant=other")).toEqual([]);
    expect((await app.get("/orders/query?$count")).body).toBe(2);
    expect((await app.get("/orders/one/1")).body).toMatchObject({ Id: "1", Tenant: "acme" });
    expect((await app.get("/orders/one/3")).status).toBe(404);
    expect((await app.get("/slots/one?Tenant=other&Id=s1")).status).toBe(404);
    // Order 2 names a customer of "other": the service hands it on, the check leaves it out.
    const withCustomer = (await app.get("/orders/query?$with=Customer")).body;
    expect(withCustomer.map((row: any) => row.Customer)).toEqual([
      { Id: "A", Tenant: "acme", Name: "Mine" },
      null,
    ]);
    if (version === "v4") {
      const [order] = (await app.get("/orders/query?Id=1&$with=Items")).body;
      expect(order.Items.map((item: any) => item.Id)).toEqual(["i1", "i2"]);
    } else {
      // OData v2 has no filter in an expansion of several rows: refused, never unscoped.
      expect((await app.get("/orders/query?$with=Items")).body).toMatchObject({
        statusCode: 400,
        code: "NOT_SUPPORTED",
      });
    }
    expect(given.writes()).toEqual([]);
    expect(app.logs).toEqual([]);
  });

  it("serves /meta with the writes the set allows, the owner filled in by the server", async () => {
    const given = await world(version);
    const app = await start(given, all(given));

    const meta = (await app.get("/orders/meta")).body;

    expect(Object.keys(meta.crud)).toEqual(expect.arrayContaining(["insert", "update", "remove"]));
    expect(meta.actions.map((action: any) => action.name)).toContain("release");
    expect(meta.fields.Tenant).toMatchObject({ readOnly: true });
  });

  it("writes the owner's rows and never one of somebody else", async () => {
    const given = await world(version);
    const app = await start(given, all(given));
    const go = sender(app);
    const foreign = () =>
      JSON.stringify(
        Object.values(given.rows).flatMap((set) => set.filter((r) => r.Tenant === "other")),
      );
    const before = foreign();

    expect((await go("PATCH", "/orders", { Id: "1", Note: "n" })).body.matchedCount).toBe(1);
    expect((await go("PUT", "/orders", { Id: "1", Note: "m" })).body.matchedCount).toBe(1);
    expect((await go("DELETE", "/orders/2")).body.deletedCount).toBe(1);
    expect((await go("POST", "/orders", { Id: "9", Note: "n" })).status).toBe(201);
    expect(given.rows.Orders!.find((row) => row.Id === "9")).toMatchObject({ Tenant: "acme" });

    given.sent.length = 0;
    const token = { __etag: 'W/"1"' };
    const nothing = { matchedCount: 0, modifiedCount: 0 };
    const missing = { statusCode: 404, code: "NOT_FOUND" };
    const mismatch = { statusCode: 400, code: "OWNER_MISMATCH" };
    const cases: [string, string, unknown, object][] = [
      ["PATCH", "/orders", { Id: "3", Note: "x" }, nothing],
      ["PATCH", "/orders", { Id: "3", Note: "x", ...token }, missing],
      ["PATCH", "/orders", { Id: "3", Note: "x", $cas: token }, missing],
      ["PUT", "/orders", { Id: "3", Note: "x" }, nothing],
      ["PUT", "/orders", { Id: "3", Note: "x", ...token }, missing],
      ["DELETE", "/orders/3", undefined, missing],
      ["PATCH", "/customers", { Id: "B", Name: "x" }, nothing],
      ["DELETE", "/customers/B", undefined, missing],
      ["DELETE", "/slots?Tenant=other&Id=s1", undefined, missing],
      ["PATCH", "/slots", { Tenant: "other", Id: "s1", Note: "x" }, mismatch],
      ["POST", "/orders", { Id: "8", Tenant: "other" }, mismatch],
      ["PATCH", "/orders", { Id: "1", Tenant: "other" }, mismatch],
      ["PATCH", "/items", { Id: "i1", OrderId: "3" }, { statusCode: 400, code: "FK_VIOLATION" }],
    ];
    for (const [method, path, body, answer] of cases) {
      expect((await go(method, path, body)).body, `${method} ${path}`).toMatchObject(answer);
    }
    expect(given.writes()).toEqual([]);
    expect(foreign()).toBe(before);
  });

  it("does not write a row that gets another owner after the check, where the set has ETags", async () => {
    const given = await world(version, {
      beforeWrite: (rows) => {
        for (const row of [...rows.Orders!, ...rows.Customers!]) {
          if (row.Tenant !== "acme") continue;
          row.Tenant = "other";
          if (row.version) row.version++;
        }
      },
    });
    const go = sender(await start(given, all(given)));

    const order = await go("PATCH", "/orders", { Id: "1", Note: "x" });
    expect(order.body).toEqual({ matchedCount: 0, modifiedCount: 0 });
    expect(given.rows.Orders![0]).toMatchObject({ Tenant: "other", Note: "mine 1" });
  });

  it("deletes the children a nested write leaves out, each with the owner", async () => {
    const given = await world(version);
    const app = await start(given, all(given));

    const answer = await sender(app)("PATCH", "/orders", {
      Id: "1",
      Items: { $replace: [{ Id: "i9", Text: "new" }] },
    });

    expect(answer.status).toBe(200);
    // i5, an item of "other" under the same order, stays.
    expect(given.rows.Items!.map((item) => item.Id)).toEqual(["i3", "i5", "i9"]);
    expect(given.rows.Items!.at(-1)).toMatchObject({ Tenant: "acme", OrderId: "1" });
  });

  it("runs an operation on the owner's rows only", async () => {
    const given = await world(version);
    const app = await start(given, all(given));
    const go = sender(app);
    const call = (id: string) =>
      version === "v4" ? `POST Orders(Id='${id}')/shop.release` : `POST release?Id='${id}'`;
    const calls = () => given.writes().map((line) => line.replace(/ If-Match.*/, ""));

    const own = await go("POST", "/orders/actions/release", release("1", "2"));
    expect(own.body).toMatchObject({ matched: 2, processed: 2 });
    expect(calls()).toEqual([call("1"), call("2")]);
    // The rows the gate loaded are not read again: its read, and the ETag of each row.
    expect(given.sent.filter((line) => line.startsWith("GET Orders?"))).toHaveLength(1);

    given.sent.length = 0;
    expect((await go("POST", "/orders/actions/release", release("3"))).status).toBe(409);
    expect((await go("POST", "/orders/actions/release", release("1", "3"))).status).toBe(409);
    const query = { query: { q: "Id=3" } };
    expect((await go("POST", "/orders/actions/release", query)).body.matched).toBe(0);
    expect(calls()).toEqual([]);

    await go("POST", "/orders/actions/release", { query: { q: "" } });
    expect(calls()).toEqual([call("1"), call("2")]);
  });

  it("answers 404, before any call, when an override passes on a row of somebody else", async () => {
    const given = await world(version);
    // What the override hands on beside the rows it is given.
    let added: object[] = [];
    @TableController(given.types.Order, "orders")
    class Orders extends given.generated.controllers.OrdersBase {
      rowOwner() {
        return "acme";
      }

      // An override of the generated method: whatever it hands on runs with the server's account.
      op_release(rows: object[]) {
        return super.op_release([...rows, ...added]);
      }
    }
    const app = await start(given, [Orders]);
    const go = sender(app);
    const run = async (...rows: object[]) => {
      added = rows;
      return (await go("POST", "/orders/actions/release", release("1"))).status;
    };

    expect(await run({ Id: "3" })).toBe(404);
    expect(await run({ Id: "3", __etag: 'W/"1"' })).toBe(404);
    expect(await run({ Id: "3", Tenant: "acme" })).toBe(404);
    expect(await run({ Id: "1" }, { Id: "3" })).toBe(404);
    // Nor any other row that the action was not asked for.
    expect(await run({ Id: "2" })).toBe(404);
    expect(given.writes()).toEqual([]);
    expect(await run()).toBe(201);
    expect(given.writes()).toHaveLength(1);
  });

  it("runs an action on one row for the owner's row only", async () => {
    const given = await world(version);
    const { ops } = given.generated.module;
    // What the action hands on in place of the row it is asked for.
    let other: object | undefined;
    @TableController(given.types.Order, "orders")
    class Orders extends given.generated.controllers.OrdersBase {
      rowOwner() {
        return "acme";
      }

      @Post("actions/releaseOne")
      @DbAction("releaseOne", { label: "Release" })
      @ODataOperation(ops.Orders!.release)
      releaseOne(@DbActionRow() asked: object) {
        return this.runOperation({ rows: [other ?? asked] });
      }

      @Post("actions/releaseThree")
      @DbAction("releaseThree", { label: "Release" })
      @ODataOperation(ops.Orders!.release)
      releaseThree() {
        return this.runOperation({ ids: [{ Id: "3" }] });
      }
    }
    const go = sender(await start(given, [Orders]));
    const call = async (name: string, Id?: string) =>
      (await go("POST", `/orders/actions/${name}`, Id ? { ids: { Id } } : {})).status;

    expect(await call("releaseOne", "3")).toBe(404);
    expect(await call("releaseThree")).toBe(404);
    other = { Id: "3" };
    expect(await call("releaseOne", "1")).toBe(404);
    expect(given.writes()).toEqual([]);
    other = undefined;
    expect(await call("releaseOne", "1")).toBe(201);
    expect(given.writes()).toHaveLength(1);
  });

  it("serves the rows of all where the controller says so", async () => {
    const given = await world(version);
    @TableController(given.types.Order, "orders")
    class Orders extends given.generated.controllers.OrdersBase {
      rowOwner() {
        return ALL_OWNERS;
      }
    }
    const app = await start(given, [Orders]);

    expect((await app.get("/orders/query")).body).toHaveLength(3);
    const answer = await sender(app)("POST", "/orders/actions/release", release("3"));
    expect(answer.body).toMatchObject({ processed: 1 });
  });

  it("takes the owner by the name of its field, from one base for sets with and without it", async () => {
    // Orders and customers have an owner, items have none.
    const sources = {
      rules: rules()
        .split(/(?=\n@db.table.ownedBy)/)
        .filter((block) => !/annotate (Item|Slot) /.test(block))
        .join(""),
    };
    const given = await world(version, { sources });
    @Inherit()
    class Base extends (ODataTableController as any) {
      rowOwner() {
        return { Tenant: "acme" };
      }
    }
    @TableController(given.types.Order, "orders")
    class Orders extends Base {}
    @TableController(given.types.Item, "items")
    class Items extends Base {}
    const app = await start(given, [Orders, Items]);

    expect((await app.get("/orders/query")).body.map((row: any) => row.Id)).toEqual(["1", "2"]);
    expect((await app.get("/items/query")).body).toHaveLength(4);
  });

  it("limits the related rows of a set without an owner, whose rowOwner() names the field", async () => {
    const [head, order] = rules().split(/(?=\n@db.table.ownedBy)/);
    const given = await world(version, { sources: { rules: head! + order! } });
    @TableController(given.types.Item, "items")
    class Items extends (ODataTableController as any) {
      rowOwner() {
        return { Tenant: "acme" };
      }
    }
    @TableController(given.types.Item, "unnamed")
    class Unnamed extends (ODataTableController as any) {}
    const app = await start(given, [Items, Unnamed]);

    const { body } = await app.get("/items/query?$with=Order");
    expect(body.map((row: any) => [row.Id, row.Order?.Id])).toEqual([
      ["i1", "1"],
      ["i2", "1"],
      ["i3", undefined],
      ["i5", "1"],
    ]);
    given.sent.length = 0;
    const refused = (await app.get("/unnamed/query?$with=Order")).body;
    expect(refused).toMatchObject({ statusCode: 500, code: "OWNER_MISSING" });
    expect(given.sent).toEqual([]);
  });

  it("serves a view with the owner of its entry, its writes and operations too", async () => {
    const given = await world(version, { sources: { rows: VIEW } });
    const { OrderRow } = given.generated.own.rows as Record<string, any>;
    const { ops } = given.generated.module;
    @TableController(OrderRow, "rows")
    class Rows extends (ODataTableController as any) {
      rowOwner() {
        return "acme";
      }

      @Post("actions/release")
      @DbAction("release", { label: "Release" })
      @ODataOperation(ops.Orders!.release)
      release(@DbActionIDs() ids: object[]) {
        return this.runOperation({ ids });
      }
    }
    const app = await start(given, [Rows]);
    const go = sender(app);

    expect((await app.get("/rows/query")).body.map((row: any) => row.Id)).toEqual(["1", "2"]);
    expect(Object.keys((await app.get("/rows/meta")).body.crud)).toContain("update");
    expect((await go("PATCH", "/rows", { Id: "1", Note: "n" })).body.matchedCount).toBe(1);
    expect((await go("POST", "/rows/actions/release", release("1"))).status).toBe(201);

    given.sent.length = 0;
    expect((await go("PATCH", "/rows", { Id: "3", Note: "x" })).body.matchedCount).toBe(0);
    expect((await go("DELETE", "/rows/3")).status).toBe(404);
    expect((await go("POST", "/rows/actions/release", release("3"))).status).toBe(409);
    expect(given.writes()).toEqual([]);
  });

  describe("without a word that the service compares the owner exactly", () => {
    // Such a service answers the check read of a row of ACME for acme, and the write by key that
    // follows would change it.
    const loose = { ignoresCase: true, sources: { rules: rules(""), rows: VIEW } };
    const ofAcmeInCapitals = async () => {
      const given = await world(version, loose);
      given.rows.Orders!.push({ Id: "5", Tenant: "ACME", Note: "of ACME", version: 1 });
      return given;
    };

    it("does not start", async () => {
      for (const make of [
        (given: World) =>
          owned(given.types.Order, "orders", given.generated.controllers.OrdersBase),
        (given: World) => owned((given.generated.own.rows as any).OrderRow, "rows"),
        (given: World) => {
          @ReadableController(given.types.Order, "orders")
          class Orders extends (ODataReadableController as any) {
            rowOwner() {
              return "acme";
            }
          }
          return Orders;
        },
      ]) {
        const given = await ofAcmeInCapitals();
        const error = (await rejection(() => start(given, [make(given)]))) as Error;
        expect(error.message).toContain('"Tenant" of "Orders"');
        expect(given.sent).toEqual([]);
        await stopServers();
        clearDbSpaces();
      }
    });

    it("refuses the calls of a script, before the read that would find the wrong row", async () => {
      const given = await ofAcmeInCapitals();
      await given.space.connect();

      const spec = { entitySet: "Orders", filter: { Tenant: "acme", Id: "5" } };
      const { rows } = await given.space.service.read(spec);
      expect(rows).toEqual([expect.objectContaining({ Tenant: "ACME" })]);

      given.sent.length = 0;
      const update = async () =>
        (given.space.getTable(given.types.Order) as any)
          .of("acme")
          .updateOne({ Id: "5", Note: "x" });
      expect(((await rejection(update)) as Error).message).toContain('"Tenant" of "Orders"');
      expect(given.sent).toEqual([]);
    });
  });

  it("does not start without rowOwner()", async () => {
    const given = await world(version);
    @TableController(given.types.Order, "orders")
    class Orders extends given.generated.controllers.OrdersBase {}

    const error = (await rejection(() => start(given, [Orders]))) as Error;
    expect(error.message).toContain("rowOwner()");
  });

  it("keeps the owner when the live service differs from the saved one", async () => {
    const more = '<Property Name="Extra" Type="Edm.String"/>';
    const live = SHOP_XML[version].replace('<Property Name="CustomerId"', `${more}$&`);
    const given = await world(version, { live });
    const app = await start(given, all(given));

    expect(given.space.connection!.fast).toBe(false);
    expect((await app.get("/orders/query")).body.map((row: any) => row.Id)).toEqual(["1", "2"]);
    const changed = await sender(app)("PATCH", "/orders", { Id: "3", Note: "x" });
    expect(changed.body.matchedCount).toBe(0);
    expect(given.writes()).toEqual([]);
  });
});

describe("value-help controllers of a set with an owner", () => {
  const help = (given: World, base?: any) => {
    given.types.Order.type.props
      .get("CustomerId")
      .metadata.set("ui.valueHelp", { target: () => given.types.Customer, field: "Id" });
    const orders = owned(given.types.Order, "orders");
    return [orders, ...valueHelpControllers(given.space, { prefix: "vh", own: [orders], base })];
  };

  it("serve the owner's rows, by rowOwner() of their base", async () => {
    @Inherit()
    class Help extends (ODataReadableController as any) {
      rowOwner() {
        return "acme";
      }
    }
    const given = await world("v4");
    await given.space.connect();
    const app = await start(given, help(given, Help));

    const { body } = await app.get("/vh/shop/Customers/query");
    expect(body.map((row: any) => row.Id)).toEqual(["A"]);
    expect((await app.get("/vh/shop/Customers/one/B")).status).toBe(404);
  });

  it("do not start without it", async () => {
    const given = await world("v4");
    await given.space.connect();

    const error = (await rejection(() => start(given, help(given)))) as Error;
    expect(error.message).toContain("rowOwner()");
  });
});
