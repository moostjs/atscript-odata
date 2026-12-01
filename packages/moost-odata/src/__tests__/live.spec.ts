import { readFileSync } from "node:fs";

import type { AtscriptDbTable, FilterExpr, TCrudPermissions } from "@atscript/db";
import { createODataSpace } from "@atscript/db-odata";
import {
  AsDbController,
  AsDbReadableController,
  ReadableController,
  TableController,
  clearDbSpaces,
  provideDbSpace,
  type TDbRequestContext,
} from "@atscript/moost-db";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import {
  buildServiceTypes,
  metadataDigest,
  parseMetadata,
  pruneModel,
  type ServiceModel,
} from "@atscript/odata";
import { Inherit } from "moost";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  ODataReadableController,
  ODataTableController,
  allowedCrud,
  basicAuth,
  refuseGoneEntitySet,
  refuseUnappliedSearch,
} from "../index";
import {
  GATEWAY,
  fakeOData,
  json,
  readableController,
  serve,
  stopServers,
  tableController,
  text,
  v2,
} from "./helpers";

afterEach(stopServers);
afterEach(clearDbSpaces);

const XML = readFileSync(
  new URL(
    "../../../odata/src/__tests__/fixtures/metadata/gateway-v2-synthetic.xml",
    import.meta.url,
  ),
  "utf8",
);

/** The generated model module's model and the types the app imports. */
function generated(): { model: ServiceModel; types: Record<string, unknown> } {
  const model: ServiceModel = {
    ...pruneModel(parseMetadata(XML)),
    build: { service: "sales", metadata: metadataDigest(XML), valueHelps: {} },
  };
  return { model, types: buildServiceTypes(model, { service: "sales" }).types };
}

/** A live space whose service answers `$metadata` with `live`. */
function liveSpace(live: string) {
  const { model, types } = generated();
  const net = fakeOData(GATEWAY, (call) => {
    if (call.path.startsWith("$metadata"))
      return text(live, { headers: { "content-type": "application/xml" } });
    if (call.method === "HEAD") return text("", { headers: { "x-csrf-token": "T1" } });
    if (call.method === "POST")
      return json({ d: { ...(call.body as object), OrderId: "4500000001" } }, { status: 201 });
    return v2([]);
  });
  const warn = vi.fn();
  const space = createODataSpace({
    baseUrl: GATEWAY,
    fetch: net.fetch,
    model,
    types,
    init: basicAuth({ user: "SVC", password: "pw" }),
    logger: { warn, error: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() } as never,
  });
  return { space, net, warn, types };
}

/**
 * A Moost server over a live space whose service answers `$metadata` with `live`: controllers
 * declared at import over `space.getTable(Type)`, the space connected before `app.init()`.
 */
async function server(live: string) {
  const { space, net, warn, types } = liveSpace(live);
  // The decorators run at import, before the space is connected.
  const orders = tableController(
    space.getTable(types.Order as never) as AtscriptDbTable,
    "sales/OrderSet",
  );
  const customers = readableController(
    space.getTable(types.Customer as never),
    "sales/CustomerSet",
  );
  await space.connect();
  const app = await serve((moost) => moost.registerControllers(orders, customers));
  return { app, net, warn, types, space };
}

describe("a Moost server over a live space", () => {
  it("binds controllers by model token: the space registered under the types' @db.space", async () => {
    const { space, net, types } = liveSpace(XML);
    const Order = types.Order as TAtscriptAnnotatedType;
    expect(Order.metadata.get("db.space" as never)).toBe("sales");

    @TableController(Order, "sales/OrderSet")
    class OrderSetController extends ODataTableController {}
    @ReadableController(types.Customer as TAtscriptAnnotatedType)
    class CustomerSetController extends ODataReadableController {}

    provideDbSpace(space, "sales");
    await space.connect();
    const app = await serve((moost) =>
      moost.registerControllers(OrderSetController, CustomerSetController),
    );

    expect(await app.client("/sales/OrderSet").query({} as never)).toEqual([]);
    // Without a prefix the route is the table's name, the entity set's.
    expect((await app.get("/CustomerSet/query")).status).toBe(200);
    expect(net.calls.filter((call) => call.method === "GET").map((call) => call.path)).toEqual([
      "$metadata",
      "OrderSet?$top=1000",
      "CustomerSet?$top=1000",
    ]);
  });

  it("runs on the live document: its lengths validate, its new properties are served", async () => {
    const live = XML.replace(
      '<Property Name="PostingPeriod" Type="Edm.String" MaxLength="3"',
      '<Property Name="Note" Type="Edm.String" MaxLength="20" /><Property Name="PostingPeriod" Type="Edm.String" MaxLength="6"',
    );
    expect(live).not.toBe(XML);
    const { app, net, warn } = await server(live);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/PostingPeriod: expect.maxLength 3 → 6/);

    const meta = await app.client("/sales/OrderSet").meta();
    expect(Object.keys(meta.fields)).toContain("Note");
    const created = await app
      .client("/sales/OrderSet")
      .insert({ CustomerId: "C1", PostingPeriod: "123456" } as never);
    expect(created).toMatchObject({ insertedId: "4500000001" });
    const post = net.calls.find((call) => call.method === "POST");
    expect(post!.body).toMatchObject({ CustomerId: "C1", PostingPeriod: "123456" });
    // The server's own credentials.
    expect(post!.headers.authorization).toBe("Basic U1ZDOnB3");
  });

  it("starts without an entity set gone live, answering it 404, and refuses writes the live set no longer takes", async () => {
    const live = XML.replace(/<EntitySet Name="CustomerSet"[^>]*\/>/, "").replace(
      '<EntitySet Name="OrderSet" EntityType="ZDEMO_ORDERS_SRV.Order"',
      '<EntitySet Name="OrderSet" EntityType="ZDEMO_ORDERS_SRV.Order" sap:creatable="false" sap:updatable="false"',
    );
    const { app, net, warn } = await server(live);
    // One warning at the start, naming both.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/entity set\(s\) gone: CustomerSet/);
    expect(warn.mock.calls[0]![0]).toMatch(/allow fewer writes: OrderSet: insert, update/);

    const reads = net.calls.length;
    for (const path of [
      "/sales/CustomerSet/query",
      "/sales/CustomerSet/meta",
      "/sales/CustomerSet/one/C1",
    ]) {
      const answer = await app.get(path);
      // moost-db's own 404, the answer of a missing row (UPSTREAM_GONE before atscript-db 0.1.197).
      expect(answer.status, path).toBe(404);
      expect(answer.body, path).toEqual({
        statusCode: 404,
        code: "NOT_FOUND",
        message: "Not found",
        error: "Not Found",
      });
    }
    expect(net.calls).toHaveLength(reads);
    expect(app.logs).toEqual([]);

    const meta = await app.client("/sales/OrderSet").meta();
    expect(meta.crud.insert).toBeUndefined();
    expect(meta.crud.update).toBeUndefined();
    const refused = await app.send("/sales/OrderSet", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ CustomerId: "C1" }),
    });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: "NOT_SUPPORTED" });
  });
});

describe("an entity set gone live", () => {
  const live = XML.replace(/<EntitySet Name="CustomerSet"[^>]*\/>/, "");

  it("is refused in prepareRequest: a subclass's own prepareRequest runs after super's", async () => {
    const { space, net, types } = liveSpace(live);
    const seen: string[] = [];
    @Inherit()
    class Audited extends ODataReadableController {
      protected override async prepareRequest(ctx: TDbRequestContext): Promise<void> {
        await super.prepareRequest(ctx);
        seen.push(ctx.endpoint);
      }
    }
    const customers = readableController(
      space.getTable(types.Customer as never),
      "sales/CustomerSet",
      Audited,
    );
    const orders = readableController(
      space.getTable(types.Order as never),
      "sales/OrderSet",
      Audited,
    );
    await space.connect();
    const app = await serve((moost) => moost.registerControllers(customers, orders));

    expect((await app.get("/sales/CustomerSet/meta")).status).toBe(404);
    expect((await app.get("/sales/CustomerSet/query")).status).toBe(404);
    expect((await app.get("/sales/OrderSet/query")).status).toBe(200);
    expect(seen).toEqual(["query"]);
    expect(net.calls.map((call) => call.path)).toEqual(["$metadata", "OrderSet?$top=1000"]);
  });

  // The adapter's plain Error: a fault of the server's build, which moost-db answers 500 and logs.
  it("answers 500 on a controller of moost-db's own class, logged", async () => {
    const { space, types } = liveSpace(live);
    @ReadableController(space.getTable(types.Customer as never), "sales/CustomerSet")
    class PlainController extends AsDbReadableController {}
    await space.connect();
    const app = await serve((moost) => moost.registerControllers(PlainController));

    const answer = await app.get("/sales/CustomerSet/query");

    expect(answer.status).toBe(500);
    const text = 'The OData service no longer has the entity set "CustomerSet"';
    const logged = app.logs.filter(
      (entry) =>
        entry.message.includes(text) || entry.args.some((arg) => String(arg).includes(text)),
    );
    expect(logged.map((entry) => entry.level)).toContain("error");
  });
});

// A controller of another base over an OData table (an ARBAC controller of aooth, here moost-db's
// own class standing in for it) adds what the OData bases add with the three exported helpers.
describe("the helpers for a controller of another base", () => {
  it("refuse a set gone live, an unapplied $search, and prune crud as the bases do", async () => {
    const { space, net, types } = liveSpace(
      XML.replace(/<EntitySet Name="CustomerSet"[^>]*\/>/, ""),
    );
    @Inherit()
    class OtherBase extends AsDbController {
      protected override async prepareRequest(ctx: TDbRequestContext): Promise<void> {
        refuseGoneEntitySet(this.readable);
        await super.prepareRequest?.(ctx);
      }

      protected override applySearchFallback(
        filter: FilterExpr | undefined,
        controls: Record<string, unknown>,
      ): FilterExpr | undefined {
        const applied = super.applySearchFallback(filter, controls);
        refuseUnappliedSearch(this.readable, filter, controls, applied);
        return applied;
      }

      protected override buildCrud(): TCrudPermissions {
        return allowedCrud(super.buildCrud(), this.readable);
      }
    }
    @TableController(
      space.getTable(types.Customer as never) as AtscriptDbTable,
      "sales/CustomerSet",
    )
    class CustomerSetController extends OtherBase {}
    @TableController(
      space.getTable(types.OrderItem as never) as AtscriptDbTable,
      "sales/OrderItemSet",
    )
    class OrderItemSetController extends OtherBase {}
    @TableController(space.getTable(types.Order as never) as AtscriptDbTable, "sales/OrderSet")
    class OrderSetController extends OtherBase {}
    await space.connect();
    const app = await serve((moost) =>
      moost.registerControllers(CustomerSetController, OrderItemSetController, OrderSetController),
    );

    expect((await app.get("/sales/CustomerSet/meta")).status).toBe(404);
    expect((await app.get("/sales/CustomerSet/query")).body).toMatchObject({ code: "NOT_FOUND" });
    const searched = await app.get("/sales/OrderItemSet/query?$search=x");
    expect(searched.status).toBe(400);
    expect(searched.body).toMatchObject({ errors: [{ path: "$search", code: "INVALID_QUERY" }] });
    const items = await app.client("/sales/OrderItemSet").meta();
    expect(
      Object.keys(items.crud).filter((key) =>
        ["insert", "update", "replace", "remove"].includes(key),
      ),
    ).toEqual([]);
    const orders = await app.client("/sales/OrderSet").meta();
    expect(orders.crud.remove).toBeUndefined();
    expect(orders.crud.insert).toBeDefined();
    expect(net.calls.map((call) => call.path)).toEqual(["$metadata"]);
  });
});
