import type { FilterExpr } from "@atscript/db";
import { createODataSpace, type ODataLiveSpaceOptions, type ODataSpace } from "@atscript/db-odata";
import {
  clearDbSpaces,
  provideDbSpace,
  ReadableController,
  TableController,
  type TDbControlsType,
} from "@atscript/moost-db";
import type { WithRelation } from "@uniqu/core";
import { Post } from "@moostjs/event-http";
import { Controller, Inherit } from "moost";
import { afterAll, afterEach, describe, expect, it } from "vite-plus/test";

import {
  basicAuth,
  currentIncomingRequest,
  ODataOperation,
  ODataReadableController,
  ODataTableController,
} from "../index";
import { generateService, removeCompiled } from "./compile";
import { serve, stopServers, type Server } from "./helpers";
import { shop, SHOP, SHOP_XML, type Version } from "./owner-service";

/**
 * Reading by `POST /query` and `/pages` with `{ q }`, the way of a query too long for an address:
 * the controllers over an OData service answer it as the GET, with every rule of theirs.
 */

afterEach(stopServers);
afterEach(clearDbSpaces);
afterAll(removeCompiled);

const OWNERS = `import { Order, Customer } from './shop'
@db.table.ownedBy 'Tenant'
export annotate Order {
  @db.column.collate 'binary'
  Tenant
}
@db.table.ownedBy 'Tenant'
export annotate Customer {
  @db.column.collate 'binary'
  Tenant
}
`;

interface WorldOptions extends Pick<ODataLiveSpaceOptions, "init" | "batch"> {
  xml?: string;
  live?: string;
  owners?: boolean;
}

async function world(version: Version, options: WorldOptions = {}) {
  const { xml = SHOP_XML[version], live = xml, owners, ...connection } = options;
  const generated = await generateService(
    xml,
    { name: "shop", controllers: { writable: ["Orders"] } },
    owners ? { rules: OWNERS } : {},
  );
  const service = shop(version, { live });
  const space = createODataSpace({
    baseUrl: SHOP,
    fetch: service.net.fetch,
    model: generated.module.model,
    types: generated.types,
    init: basicAuth({ user: "SVC", password: "pw" }),
    logger: { warn() {}, error() {}, info() {}, log() {}, debug() {} } as never,
    ...connection,
  });
  provideDbSpace(space, "shop");
  return { ...service, ...generated, types: generated.types as Record<string, any>, space };
}

/** Starts a server as an app does: its controllers are declared, then the space connects. */
async function start({ space }: { space: ODataSpace }, ...controllers: Function[]) {
  await space.connect();
  return serve((app) => app.registerControllers(...controllers));
}

/** `POST <path>` with a JSON body. */
const post = (app: Server, path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.send(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

/** The answer of the GET, which the POST has to give too. */
async function both(app: Server, path: string, q: string, headers: Record<string, string> = {}) {
  const get = await app.get(`${path}?${q}`, headers);
  const byPost = await post(app, path, { q }, headers);
  expect([q, byPost.status, byPost.body]).toEqual([q, get.status, get.body]);
  return get;
}

const ids = (body: any): string[] => (body.data ?? body).map((row: any) => row.Id);

describe.each<Version>(["v4", "v2"])("reading by POST on OData %s", (version) => {
  it("keeps the scope of the rows and of related rows, and what is hidden", async () => {
    const given = await world(version);
    const { types, sent } = given;
    const scope = { Tenant: "acme" };
    @TableController(types.Order, "orders")
    class Orders extends ODataTableController<any> {
      protected override transformFilter(filter: FilterExpr): FilterExpr {
        return { $and: [filter, scope] };
      }
      protected override validateControls(
        controls: Record<string, unknown>,
        type: TDbControlsType,
      ) {
        const error = super.validateControls(controls, type);
        for (const relation of (controls.$with ?? []) as WithRelation[]) relation.filter = scope;
        return error;
      }
      protected override hasField(path: string): boolean {
        return path !== "Note" && super.hasField(path);
      }
      protected override transformProjection(select?: any) {
        return Array.isArray(select) && select.length > 0 ? select : { ...select, Note: 0 };
      }
    }
    const app = await start(given, Orders);

    for (const path of ["/orders/query", "/orders/pages"]) {
      const { body } = await both(app, path, "$with=Customer");
      expect(ids(body)).toEqual(["1", "2"]);
      const rows = body.data ?? body;
      expect(rows.map((row: any) => row.Customer?.Name)).toEqual(["Mine", undefined]);
      expect(JSON.stringify(body)).not.toMatch(/SECRET|Note|mine 1/);
      expect(ids((await both(app, path, "Id=3")).body)).toEqual([]);
      expect((await both(app, path, "Note=x")).status).toBe(400);
      expect((await both(app, path, "$select=Note")).status).toBe(400);
    }
    expect((await both(app, "/orders/query", "$count")).body).toBe(2);
    expect(sent.every((line) => line.startsWith("GET "))).toBe(true);
    expect(app.logs).toEqual([]);
  });

  it("answers the rows of the request's owner, whom the caller's headers name", async () => {
    const given = await world(version, { owners: true });
    const { types, controllers } = given;
    @TableController(types.Order, "orders")
    class Orders extends controllers.OrdersBase {
      rowOwner() {
        return currentIncomingRequest().header("x-tenant");
      }
    }
    const app = await start(given, Orders);

    const acme = { "x-tenant": "acme" };
    const other = { "x-tenant": "other" };
    expect(ids((await both(app, "/orders/query", "", acme)).body)).toEqual(["1", "2"]);
    expect(ids((await both(app, "/orders/pages", "", other)).body)).toEqual(["3"]);
    expect(ids((await both(app, "/orders/query", "Tenant=other", acme)).body)).toEqual([]);
    const { body } = await both(app, "/orders/query", "$with=Customer", acme);
    expect(body.map((row: any) => row.Customer?.Id)).toEqual(["A", undefined]);
  });

  it("answers 404 for a set the live service no longer has", async () => {
    const live = SHOP_XML[version].replace(/<EntitySet Name="Slots"[^>]*\/>/, "");
    const given = await world(version, { live });
    const { types, sent, space } = given;
    const table = space.getTable(types.Slot);
    @TableController(table, "slots")
    class Slots extends ODataTableController {}
    @ReadableController(table, "rows")
    class SlotRows extends ODataReadableController {}
    const app = await start(given, Slots, SlotRows);

    for (const path of ["/slots/query", "/slots/pages", "/rows/query", "/rows/pages"]) {
      expect((await both(app, path, "")).status).toBe(404);
    }
    expect(sent).toEqual([]);
  });

  it("works on the read-only base, which still takes no other POST", async () => {
    const given = await world(version);
    const { types } = given;
    @ReadableController(types.Order, "orders")
    class Orders extends ODataReadableController {}
    const app = await start(given, Orders);

    expect(ids((await both(app, "/orders/query", "Id=3")).body)).toEqual(["3"]);
    expect((await post(app, "/orders", { Id: "9" })).status).toBe(404);
    expect((await app.get("/orders/meta")).body).toMatchObject({ readsByPost: true });
    expect(given.writes()).toEqual([]);
  });
});

/** The operations `query` (bound to an order) and `pages` (unbound), as a service may call them. */
const NAMED: Record<Version, string> = {
  v4: SHOP_XML.v4
    .replace(
      '<Action Name="release"',
      `<Action Name="query" IsBound="true"><Parameter Name="_it" Type="self.Order" Nullable="false"/></Action>
      <Action Name="pages"><Parameter Name="Text" Type="Edm.String" MaxLength="5"/></Action>
      $&`,
    )
    .replace("</EntityContainer>", '<ActionImport Name="pages" Action="self.pages"/>$&'),
  v2: SHOP_XML.v2.replace(
    '<FunctionImport Name="release"',
    `<FunctionImport Name="query" m:HttpMethod="POST" sap:action-for="SHOP.Order"><Parameter Name="Id" Type="Edm.String" Mode="In" Nullable="false"/></FunctionImport>
    <FunctionImport Name="pages" m:HttpMethod="POST"><Parameter Name="Text" Type="Edm.String" Mode="In" MaxLength="5"/></FunctionImport>
    $&`,
  ),
};

describe.each<Version>(["v4", "v2"])("operations called query and pages on OData %s", (version) => {
  async function named() {
    const given = await world(version, { xml: NAMED[version] });
    @TableController(given.types.Order, "orders")
    class Orders extends given.controllers.OrdersBase {}
    const operations = (path: string): Function => {
      @Inherit()
      @Controller(path)
      class Operations extends given.controllers.ShopOperationsBase {}
      return Operations;
    };
    return { ...given, Orders, operations };
  }

  it("have routes of their own beside the reads", async () => {
    const given = await named();
    const { Orders, operations } = given;
    const app = await start(given, Orders, operations("ops"));

    expect(ids((await both(app, "/orders/query", "")).body)).toEqual(["1", "2", "3"]);
    expect(ids((await both(app, "/orders/pages", "")).body)).toEqual(["1", "2", "3"]);
    expect(given.writes()).toEqual([]);
    const meta = (await app.get("/orders/meta")).body;
    expect(meta).toMatchObject({ readsByPost: true });
    expect(meta.actions.map((action: any) => action.name)).toContain("query");

    const ran = await post(app, "/orders/actions/query", { ids: [{ Id: "1" }] });
    expect(ran.body).toMatchObject({ matched: 1, processed: 1 });
    expect((await post(app, "/ops/pages", { Text: "a" })).status).toBe(201);
    expect(given.writes()).toHaveLength(2);
  });

  it("share a path with the reads when the app gives both controllers one: the body decides", async () => {
    for (const operationsFirst of [true, false]) {
      const given = await named();
      const { Orders, operations } = given;
      const controllers = [Orders, operations("orders")];
      const app = await start(given, ...(operationsFirst ? controllers.toReversed() : controllers));

      expect(ids((await post(app, "/orders/pages", { q: "Id=1" })).body)).toEqual(["1"]);
      expect(given.writes()).toEqual([]);
      expect((await post(app, "/orders/pages", { Text: "a" })).status).toBe(201);
      expect(given.writes()).toHaveLength(1);
      await stopServers();
      clearDbSpaces();
    }
  });

  it("an operation of the app's own at POST /query is called; the class then reads by GET", async () => {
    const given = await named();
    const { types, module } = given;
    @TableController(types.Order, "orders")
    class Orders extends ODataTableController {
      @Post("query")
      @ODataOperation(module.ops.Orders!.query)
      run() {
        return this.runOperation({ ids: [{ Id: "1" }] });
      }
    }
    const app = await start(given, Orders);
    await post(app, "/orders/query", { q: "" });
    expect(given.writes()).toHaveLength(1);
    expect((await app.get("/orders/meta")).body.readsByPost).toBeUndefined();
    expect(ids((await app.get("/orders/query")).body)).toEqual(["1", "2", "3"]);
  });
});

describe.each<Version>(["v4", "v2"])("a long list of keys on OData %s", (version) => {
  /**
   * Reads order 1 with `count` keys of ten characters beside it, through Atscript DB's client:
   * the method it asks the server with, and what the service receives.
   */
  async function read(count: number, options: WorldOptions = {}) {
    const given = await world(version, options);
    @TableController(given.types.Order, "orders")
    class Orders extends ODataTableController {}
    const app = await start(given, Orders);
    const asked: string[] = [];
    const client = app.client("/orders", {
      fetch: (url, init) => {
        if (!(url as string).endsWith("/meta")) asked.push(init!.method!);
        return fetch(url, init);
      },
    });
    const { net } = given;
    net.calls.length = 0;

    const keys = Array.from({ length: count }, (_, i) => String(4500000000 + i));
    const filter = { Id: { $in: ["1", ...keys] } };
    expect(ids(await client.query({ filter } as never))).toEqual(["1"]);

    const reads = net.calls.filter((call) => call.method === "GET");
    expect(reads).toHaveLength(1);
    // Every key is in the one read, however it travels.
    expect(reads[0]!.path.match(/Id eq '/g)).toHaveLength(count + 1);
    return { asked, batches: net.batches.length, length: reads[0]!.url.length };
  }

  it("is one read of the service: a GET, and a $batch above 4,096 characters", async () => {
    expect(await read(100)).toEqual({ asked: ["GET"], batches: 0, length: 3069 });
    expect(await read(200)).toMatchObject({ asked: ["GET"], batches: 1 });
    expect(await read(600)).toMatchObject({ asked: ["POST"], batches: 1 });
  });

  it("goes as a long GET when the space makes no $batch", async () => {
    const { asked, batches, length } = await read(600, { batch: false });
    expect({ asked, batches }).toEqual({ asked: ["POST"], batches: 0 });
    expect(length).toBeGreaterThan(18_000);
  });
});
