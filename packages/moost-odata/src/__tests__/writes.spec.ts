import { ClientError, VersionMismatchError } from "@atscript/db-client";
import { parseMetadata, type ServiceModel } from "@atscript/odata";
import { Inherit } from "moost";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { CAS_REFUSALS } from "../../../odata/src/__tests__/refusals";
import { ODataTableController, bearerAuth } from "../index";
import {
  GATEWAY,
  HOST,
  NORTHWIND,
  gatewayModel,
  json,
  model,
  readableController,
  rejection,
  serve,
  served,
  stopServers,
  tableController,
  text,
  v2,
  v2Error,
  v2One,
  type ODataCall,
  type ODataRoute,
} from "./helpers";

afterEach(stopServers);

const USER = { "x-user": "anna" };

/** The CSRF token fetch of a write, answered with a token; `undefined` for any other call. */
function csrf(call: ODataCall): Response | undefined {
  if (call.headers["x-csrf-token"] !== "fetch") return undefined;
  return text("", { headers: { "x-csrf-token": "T1", "set-cookie": "SAP_SESSIONID=S1; path=/" } });
}

const created = (row: Record<string, unknown>): Response => json({ d: row }, { status: 201 });
const noContent = (): Response => new Response(null, { status: 204 });

/**
 * A token the server obtained for each of its users (`x-user`): the space keeps a session with
 * the service per token, which a write in Node needs.
 */
const perUser = () => ({
  init: bearerAuth((request) => `tech-${request.header("x-user") ?? "nobody"}`),
});

/**
 * Northwind v2 (no restrictions: every set takes every write), its space calling with a session
 * per user, `Shippers`, `Order_Details` and `Orders` served by declared `ODataTableController`s.
 */
async function northwind(route: ODataRoute, Base?: typeof ODataTableController<any>) {
  const service = served("northwind-v2.xml", NORTHWIND, (call) => csrf(call) ?? route(call), {
    init: perUser().init,
  });
  const server = await serve((app) =>
    app.registerControllers(
      tableController(service.table("Shipper"), "sap/Shippers", Base),
      tableController(service.table("Order_Detail"), "sap/Order_Details", Base),
      tableController(service.table("Order"), "sap/Orders", Base),
    ),
  );
  return { ...service, server };
}

/**
 * The synthetic Gateway service: OrderSet takes creates and updates (an `ODataTableController`), the
 * others no write (`ODataReadableController`s).
 */
async function gateway(route: ODataRoute, init = perUser().init) {
  const service = served(gatewayModel(), GATEWAY, (call) => csrf(call) ?? route(call), { init });
  const server = await serve((app) =>
    app.registerControllers(
      tableController(service.tableOf("OrderSet"), "sales/OrderSet"),
      readableController(service.tableOf("OrderItemSet"), "sales/OrderItemSet"),
      readableController(service.tableOf("CustomerSet"), "sales/CustomerSet"),
    ),
  );
  return { ...service, server };
}

const writesOf = (calls: ODataCall[]): string[] =>
  calls
    .filter((call) => call.method !== "GET" && call.method !== "HEAD")
    .map((call) => `${call.method} ${call.path}`);

describe("writes through the REST controllers", () => {
  it("serves POST, PATCH, PUT and DELETE on an entity set the service lets you write to", async () => {
    const { server, net } = await northwind((call) => {
      if (call.method === "POST") return created({ ShipperID: 4, CompanyName: "Speedy" });
      return noContent();
    });
    const shippers = server.client("/sap/Shippers", { headers: USER });

    // ShipperID is an identity column: a value sent is dropped, the service's key comes back.
    const inserted = await shippers.insert({ ShipperID: 0, CompanyName: "Speedy" } as never);
    const updated = await shippers.update({ ShipperID: 4, Phone: "1" } as never);
    const replaced = await shippers.replace({
      ShipperID: 4,
      CompanyName: "Fast",
      Phone: "2",
    } as never);
    const removed = await shippers.remove(4 as never);

    expect(inserted).toEqual({ insertedId: 4 });
    expect(updated).toEqual({ matchedCount: 1, modifiedCount: 1 });
    expect(replaced).toEqual({ matchedCount: 1, modifiedCount: 1 });
    expect(removed).toEqual({ deletedCount: 1 });
    expect(net.calls.map((call) => [call.method, call.path])).toEqual([
      ["HEAD", ""],
      ["POST", "Shippers"],
      ["MERGE", "Shippers(ShipperID=4)"],
      ["PUT", "Shippers(ShipperID=4)"],
      ["DELETE", "Shippers(ShipperID=4)"],
    ]);
    // One session for the user: the cookie of the token fetch and its token on every write.
    for (const call of net.calls.slice(1)) {
      expect(call.headers).toMatchObject({ cookie: "SAP_SESSIONID=S1", "x-csrf-token": "T1" });
    }
    expect(server.logs).toEqual([]);
  });

  it.each(Object.entries(CAS_REFUSALS))(
    "refuses $cas as the browser client does: %s",
    async (_name, { cas, path, message, token }) => {
      const [source, root, type, row] =
        token === false
          ? ([
              model("northwind-v2.xml"),
              NORTHWIND,
              "Shipper",
              { ShipperID: 1, Phone: "1" },
            ] as const)
          : ([gatewayModel(), GATEWAY, "Order", { OrderId: "1", Country: "FR" }] as const);
      const service = served(source, root, () => noContent());
      const server = await serve((app) =>
        app.registerControllers(tableController(service.table(type), "rows")),
      );

      const answer = await server.send("/rows", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...row, $cas: cas }),
      });

      expect(answer.body).toMatchObject({ statusCode: 400, code: "INVALID_QUERY", message });
      expect(answer.body.errors).toEqual([{ path, message, code: "INVALID_QUERY" }]);
      expect(service.net.calls).toEqual([]);
    },
  );

  it("deletes by composite key, and answers a missing entity as moost-db does", async () => {
    const { server, net } = await northwind((call) =>
      call.path.includes("ProductID=11") ? noContent() : v2Error(404, "", "Resource not found"),
    );
    const details = server.client("/sap/Order_Details", { headers: USER });

    const removed = await details.remove({ OrderID: 10248, ProductID: 11 } as never);
    const missing = await rejection(() =>
      details.remove({ OrderID: 10248, ProductID: 99 } as never),
    );
    const unmatched = await details.update({ OrderID: 10248, ProductID: 99, Quantity: 1 } as never);

    expect(removed).toEqual({ deletedCount: 1 });
    expect(missing).toBeInstanceOf(ClientError);
    expect(missing).toMatchObject({ status: 404, body: { code: "NOT_FOUND" } });
    // moost-db answers a PATCH that matched nothing with its counts, not with 404.
    expect(unmatched).toEqual({ matchedCount: 0, modifiedCount: 0 });
    expect(writesOf(net.calls)).toEqual([
      "DELETE Order_Details(OrderID=10248,ProductID=11)",
      "DELETE Order_Details(OrderID=10248,ProductID=99)",
      "MERGE Order_Details(OrderID=10248,ProductID=99)",
    ]);
  });

  it("answers what the service refuses about a payload with 400, by field", async () => {
    const { server } = await northwind(() =>
      json(
        {
          error: {
            code: "",
            message: { lang: "en", value: "Invalid shipper" },
            innererror: {
              errordetails: [{ code: "", message: "Phone is malformed", target: "Phone" }],
            },
          },
        },
        { status: 400 },
      ),
    );

    const error = await rejection(() =>
      server
        .client("/sap/Shippers", { headers: USER })
        .update({ ShipperID: 1, Phone: "x" } as never),
    );

    expect(error).toMatchObject({
      status: 400,
      body: {
        statusCode: 400,
        code: "INVALID_QUERY",
        message: "Invalid shipper",
        errors: [{ path: "Phone", message: "Phone is malformed" }],
      },
    });
    // The leading message names no field: it is the answer's message, not an entry.
    expect((error as ClientError).errors).toHaveLength(1);
  });

  it("answers a failure of the service on a write as on a read, and keeps the $search refusal", async () => {
    const { server } = await northwind(() => v2Error(503, "", "Maintenance"));
    const shippers = server.client("/sap/Shippers", { headers: USER });

    const failed = await rejection(() =>
      shippers.insert({ ShipperID: 0, CompanyName: "A" } as never),
    );
    const searched = await server.get("/sap/Shippers/query?$search=speedy", USER);

    expect(failed).toMatchObject({
      status: 502,
      body: { code: "STORE_FAILED", errors: [{ path: "", code: "STORE_FAILED" }] },
    });
    expect(searched.status).toBe(400);
    expect(searched.body).toMatchObject({
      errors: [{ path: "$search", message: '"Shippers" has no free-text search' }],
    });
  });
});

describe("a key the service generates", () => {
  it("is left out of a create: no placeholder, the service's key is the answer", async () => {
    const nw = await northwind((call) =>
      call.method === "POST" ? created({ ShipperID: 5, CompanyName: "Speedy" }) : noContent(),
    );
    const gw = await gateway((call) =>
      call.method === "POST" ? created({ OrderId: "4500000126", CustomerId: "C1" }) : noContent(),
    );
    const shippers = nw.server.client("/sap/Shippers", { headers: USER });
    const orders = gw.server.client("/sales/OrderSet", { headers: USER });

    // db-client's preflight validates against /meta, as a create form does.
    expect(await shippers.insert({ CompanyName: "Speedy" } as never)).toEqual({ insertedId: 5 });
    expect(await orders.insert({ CustomerId: "C1", Country: "DE" } as never)).toEqual({
      insertedId: "4500000126",
    });
    expect(nw.net.calls.find((call) => call.method === "POST")!.body).toEqual({
      CompanyName: "Speedy",
    });
    expect(gw.net.calls.find((call) => call.method === "POST")!.body).toEqual({
      CustomerId: "C1",
      Country: "DE",
    });
    for (const [client, key] of [
      [shippers, "ShipperID"],
      [orders, "OrderId"],
    ] as const) {
      const { type } = await client.meta();
      expect((type as any).type.props[key].metadata).toMatchObject({
        "meta.id": true,
        "meta.readonly": true,
        "db.default.store": true,
      });
    }
  });
});

describe('a number an SAP service declares Nullable="false"', () => {
  const ROOT = `${HOST}/sap/opu/odata4/sap/zdemo_items/srvd/sap/zdemo_items/0001`;
  /** A RAP v4 item: SAP stores 0 for a number a create leaves out. */
  const rapItems = (): ServiceModel =>
    parseMetadata(`
      <edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
        <edmx:DataServices>
          <Schema Namespace="com.sap.gateway.srvd.zdemo_items.v0001" Alias="SAP__self"
              xmlns="http://docs.oasis-open.org/odata/ns/edm">
            <EntityType Name="ItemType">
              <Key><PropertyRef Name="ItemId"/></Key>
              <Property Name="ItemId" Type="Edm.String" Nullable="false" MaxLength="10"/>
              <Property Name="Quantity" Type="Edm.Int32" Nullable="false"/>
              <Property Name="Price" Type="Edm.Decimal" Nullable="false" Precision="13" Scale="2"/>
              <Property Name="Note" Type="Edm.String" Nullable="false" MaxLength="40"/>
            </EntityType>
            <EntityContainer Name="Container">
              <EntitySet Name="Item" EntityType="SAP__self.ItemType"/>
            </EntityContainer>
          </Schema>
        </edmx:DataServices>
      </edmx:Edmx>`);

  it("is left out of a create that does not give it: neither the preflight nor the server refuses it", async () => {
    const service = served(
      rapItems(),
      ROOT,
      (call) =>
        csrf(call) ??
        (call.method === "POST"
          ? json({ Quantity: 0, Price: 0, ...(call.body as object) }, { status: 201 })
          : noContent()),
      { init: perUser().init },
    );
    const server = await serve((app) =>
      app.registerControllers(tableController(service.tableOf("Item"), "rap/Items")),
    );
    const items = server.client("/rap/Items", { headers: USER });

    // db-client's preflight validates against /meta, as a create form does; then the server.
    expect(await items.insert({ ItemId: "1", Note: "first" } as never)).toEqual({
      insertedId: "1",
    });
    // The server's validation alone, without the preflight.
    const answer = await server.send("/rap/Items", {
      method: "POST",
      headers: { "content-type": "application/json", ...USER },
      body: JSON.stringify({ ItemId: "2", Note: "second" }),
    });

    expect(answer.status).toBe(201);
    expect(service.net.calls.filter((call) => call.method === "POST").map((c) => c.body)).toEqual([
      { ItemId: "1", Note: "first" },
      { ItemId: "2", Note: "second" },
    ]);
    const { type, fields } = await items.meta();
    for (const name of ["Quantity", "Price"]) {
      expect((type as any).type.props[name].metadata, name).toMatchObject({
        "db.default.store": true,
      });
      expect((type as any).type.props[name].metadata, name).not.toHaveProperty("meta.readonly");
      expect(fields[name], name).not.toHaveProperty("readOnly");
    }
  });
});

describe("404 or 400", () => {
  it("answers 404 on a read-only controller (no write routes), 400 for a write the set refuses", async () => {
    const { server, net } = await gateway(() => v2([]));
    const customers = server.client("/sales/CustomerSet", { headers: USER });
    const orders = server.client("/sales/OrderSet", { headers: USER });

    const onReadOnly = await rejection(() => customers.insert({ CustomerId: "C9" } as never));
    const refused = await rejection(() => orders.remove("4500000001" as never));
    const meta = await orders.meta();

    expect(onReadOnly).toMatchObject({ status: 404 });
    // The set allows no delete, and /meta says so: a client could have known.
    expect(meta.crud).not.toHaveProperty("remove");
    expect(refused).toMatchObject({
      status: 400,
      body: {
        statusCode: 400,
        code: "NOT_SUPPORTED",
        message: "OrderSet does not allow deleting entities",
        errors: [{ path: "", code: "NOT_SUPPORTED" }],
      },
    });
    expect(net.calls).toHaveLength(0);
  });

  it("answers 404 for the writes of a writable set served by an ODataReadableController", async () => {
    const service = served("northwind-v2.xml", NORTHWIND, () => noContent());
    const server = await serve((app) =>
      app.registerControllers(readableController(service.table("Shipper"), "sap/Shippers")),
    );

    const answer = await server.send("/sap/Shippers/1", { method: "DELETE" });

    expect(answer.status).toBe(404);
    expect((await server.client("/sap/Shippers").meta()).crud).not.toHaveProperty("insert");
    expect(service.net.calls).toHaveLength(0);
  });
});

/** The write controls a `crud` of `/meta` lists. */
const writeControls = (crud: object) =>
  Object.keys(crud).filter((key) => ["insert", "update", "replace", "remove"].includes(key));

/**
 * One set per restriction (`NoInsert`, `NoUpdate`, `NoDelete`),
 * here Northwind's `Shippers` with one capability switched off each time.
 */
describe("an ODataTableController offers only the writes the set allows", () => {
  const restricted = async (flag: "insertable" | "updatable" | "deletable") => {
    const shippers = model("northwind-v2.xml");
    shippers.entitySets.Shippers!.capabilities[flag] = false;
    const service = served(shippers, NORTHWIND, () => noContent(), { init: perUser().init });
    const server = await serve((app) =>
      app.registerControllers(tableController(service.table("Shipper"), "sap/Shippers")),
    );
    const meta = await server.client("/sap/Shippers").meta();
    return { server, crud: meta.crud, net: service.net };
  };

  it.each([
    ["insertable", ["update", "replace", "remove"], "POST", "", "creating"],
    ["updatable", ["insert", "remove"], "PATCH", "", "changing"],
    ["updatable", ["insert", "remove"], "PUT", "", "changing"],
    ["deletable", ["insert", "update", "replace"], "DELETE", "/1", "deleting"],
  ] as const)(
    "without %s: crud lists %j, and a %s answers moost-db's 400 NOT_SUPPORTED before any request",
    async (flag, listed, method, suffix, what) => {
      const { server, crud, net } = await restricted(flag);

      const answer = await server.send(`/sap/Shippers${suffix}`, {
        method,
        headers: { "content-type": "application/json", ...USER },
        ...(method === "DELETE"
          ? {}
          : { body: JSON.stringify({ ShipperID: 1, CompanyName: "A", Phone: "1" }) }),
      });

      expect(writeControls(crud)).toEqual(listed);
      expect(answer.status).toBe(400);
      expect(answer.body).toMatchObject({
        statusCode: 400,
        code: "NOT_SUPPORTED",
        message: `Shippers does not allow ${what} entities`,
        errors: [{ path: "", code: "NOT_SUPPORTED" }],
      });
      expect(net.calls).toHaveLength(0);
    },
  );

  it("lists every write on a set that allows them all", async () => {
    const { server } = await northwind(noContent);

    const { crud } = await server.client("/sap/Shippers").meta();

    expect(crud).toMatchObject({ insert: [], update: [], replace: [], remove: [] });
  });
});

describe("an ODataTableController over a set that takes no writes", () => {
  const start = async (source: string | ServiceModel, root: string, type: string) => {
    const service = served(source, root, () => v2([]));
    const server = await serve((app) =>
      app.registerControllers(tableController(service.table(type), `sap/${type}`)),
    );
    return { server, net: service.net };
  };
  // Northwind's Shippers with its entity type marked as view parameters, as v2
  // `sap:semantics="parameters"` marks one.
  const parameters = () => {
    const shippers = model("northwind-v2.xml");
    shippers.entityTypes[shippers.entitySets.Shippers!.entityType]!.parameters = true;
    return shippers;
  };

  it("starts, lists no write in crud, and answers a write with 400 NOT_SUPPORTED, nothing sent", async () => {
    const { server, net } = await start(gatewayModel(), GATEWAY, "Customer");

    const { crud } = await server.client("/sap/Customer").meta();
    const answer = await server.send("/sap/Customer", {
      method: "POST",
      headers: { "content-type": "application/json", ...USER },
      body: JSON.stringify({ CustomerId: "C1" }),
    });

    expect(writeControls(crud)).toEqual([]);
    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject({
      statusCode: 400,
      code: "NOT_SUPPORTED",
      message: "CustomerSet does not allow creating entities",
      errors: [{ path: "", code: "NOT_SUPPORTED" }],
    });
    expect(net.calls).toHaveLength(0);
  });

  // A DELETE needs no body, so the refusal is what answers, not the validation of a row.
  it.each([
    [
      "reached only through a navigation",
      gatewayModel,
      GATEWAY,
      "OrderItem",
      "?OrderId=1&ItemNo=10",
      "OrderItemSet cannot be addressed directly, only through a navigation",
    ],
    [
      "draft-enabled, its key without IsActiveEntity",
      (): string => "v4-features-synthetic.xml",
      `${HOST}/features`,
      "Order",
      "/7e9a1b2c-0000-4000-8000-000000000001",
      "Orders is draft-enabled, and its draft steps cannot carry deleting entities: its key has no IsActiveEntity, which tells a draft from its active entity",
    ],
    [
      "the parameters of a view",
      parameters,
      NORTHWIND,
      "Shipper",
      "/1",
      "Shippers holds the parameters of a parameterized view and does not allow deleting entities",
    ],
  ] as const)(
    "%s: starts, lists no write in crud, and a DELETE answers 400 naming why",
    async (_what, source, root, type, key, why) => {
      const { server, net } = await start(source(), root, type);

      const { crud } = await server.client(`/sap/${type}`).meta();
      const answer = await server.send(`/sap/${type}${key}`, { method: "DELETE", headers: USER });

      expect(writeControls(crud)).toEqual([]);
      expect(answer.status).toBe(400);
      expect(answer.body).toMatchObject({ statusCode: 400, code: "NOT_SUPPORTED", message: why });
      expect(net.calls).toHaveLength(0);
    },
  );
});

describe("concurrency over the Moost server", () => {
  const ETAG = "W/\"datetime'2024-11-05T10:00:00'\"";

  // atscript-db 0.1.197: a write without the caller's token reads the ETag again after a 412 and
  // sends again, three attempts in all, then SERIALIZATION_FAILURE (409 CONFLICT before).
  it("writes again when the entity changed between the ETag read and the write", async () => {
    let refusals = 1;
    // OrderSet declares optimistic concurrency (ChangedAt): the adapter reads the ETag first.
    const { server, net } = await gateway((call) => {
      if (call.method === "GET") return v2One({ __metadata: { etag: ETAG }, OrderId: "1" });
      return refusals-- > 0 ? v2Error(412, "", "Precondition failed") : noContent();
    });

    const answer = await server
      .client("/sales/OrderSet", { headers: USER })
      .update({ OrderId: "1", Country: "DE" } as never);

    expect(answer).toEqual({ matchedCount: 1, modifiedCount: 1 });
    expect(net.calls.map((call) => call.method).filter((method) => method !== "HEAD")).toEqual([
      "GET",
      "MERGE",
      "GET",
      "MERGE",
    ]);
  });

  it("answers 503 SERIALIZATION_FAILURE when it changed before each of three attempts", async () => {
    const { server, net } = await gateway((call) =>
      call.method === "GET"
        ? v2One({ __metadata: { etag: ETAG }, OrderId: "1" })
        : v2Error(412, "", "Precondition failed"),
    );

    const answer = await server.send("/sales/OrderSet", {
      method: "PATCH",
      headers: { "content-type": "application/json", ...USER },
      body: JSON.stringify({ OrderId: "1", Country: "DE" }),
    });

    const message =
      'The entity of "OrderSet" changed after its ETag was read; nothing was written, try again';
    expect(answer.status).toBe(503);
    expect(answer.body).toEqual({
      statusCode: 503,
      code: "SERIALIZATION_FAILURE",
      message,
      errors: [{ path: "", message }],
      error: "Service Unavailable",
    });
    expect(net.calls.filter((call) => call.method === "MERGE")).toHaveLength(3);
    expect(net.calls.find((call) => call.method === "MERGE")!.headers["if-match"]).toBe(ETAG);
    // moost-db logs a 503 as a warning, with the service's 412 as the cause.
    expect(server.logs.map((entry) => entry.level)).toEqual(["warn"]);
  });
});

describe("version tokens over the Moost server", () => {
  // OrderSet declares optimistic concurrency (ChangedAt): its rows carry `__etag`.
  const order = (etag: string, country = "DE") =>
    v2One({ __metadata: { etag }, OrderId: "1", CustomerId: "C1", Country: country });

  it("reads the token, answers a stale one with 409 and the current token, takes the current one", async () => {
    let etag = 'W/"2"';
    let country = "DE";
    const { server, net } = await gateway((call) => {
      if (call.method === "GET") return order(etag, country);
      if (call.headers["if-match"] !== etag) return v2Error(412, "", "Precondition failed");
      country = (call.body as { Country: string }).Country;
      etag = 'W/"3"';
      return noContent();
    });
    const orders = server.client("/sales/OrderSet", { headers: USER });

    const row = (await orders.one("1" as never)) as Record<string, unknown>;
    expect(row).toMatchObject({ OrderId: "1", Country: "DE", __etag: 'W/"2"' });

    // A token read before someone else's change: 409 with the service's current token.
    const stale = await rejection(() =>
      orders.update({ OrderId: "1", Country: "FR", __etag: 'W/"1"' } as never),
    );
    expect(stale).toBeInstanceOf(VersionMismatchError);
    expect(stale).toMatchObject({
      status: 409,
      currentVersion: 'W/"2"',
      body: { code: "VERSION_MISMATCH", currentVersion: 'W/"2"' },
    });

    // The current token: written, and the token moves.
    expect(await orders.update({ OrderId: "1", Country: "FR", ...pick(row) } as never)).toEqual({
      matchedCount: 1,
      modifiedCount: 1,
    });
    expect(await orders.one("1" as never)).toMatchObject({ Country: "FR", __etag: 'W/"3"' });

    // No pre-read with a token: If-Match is the caller's, and the token is never a property.
    const merges = net.calls.filter((call) => call.method === "MERGE");
    expect(merges.map((call) => [call.headers["if-match"], call.body])).toEqual([
      ['W/"1"', { Country: "FR" }],
      ['W/"2"', { Country: "FR" }],
    ]);
  });

  it("serves the token in /meta's type, and ignores it in a create", async () => {
    const { server, net } = await gateway((call) =>
      call.method === "POST"
        ? created({ __metadata: { etag: 'W/"1"' }, OrderId: "4500000127", CustomerId: "C1" })
        : noContent(),
    );
    const orders = server.client("/sales/OrderSet", { headers: USER });

    const { type } = await orders.meta();
    expect((type as any).type.props.__etag.metadata).toMatchObject({
      "db.column.version": true,
      "db.column.version.token": true,
    });
    expect(
      await orders.insert({ CustomerId: "C1", Country: "DE", __etag: "mine" } as never),
    ).toEqual({ insertedId: "4500000127" });
    expect(net.calls.find((call) => call.method === "POST")!.body).toEqual({
      CustomerId: "C1",
      Country: "DE",
    });
  });
});

describe("properties set on create only or never on create, over the Moost server", () => {
  // OrderSet: CustomerId is set on create only (`sap:updatable="false"`: `@db.writable.create`),
  // Status never on create (`sap:creatable="false"`: `@db.writable.update`).
  const ETAG = 'W/"1"';
  const route = (call: ODataCall) => {
    if (call.method === "GET") return v2One({ __metadata: { etag: ETAG }, OrderId: "1" });
    if (call.method === "POST") {
      return created({ __metadata: { etag: ETAG }, OrderId: "4500000127", CustomerId: "C1" });
    }
    return noContent();
  };
  const orderSet = async (unwritable?: "strip" | "reject") => {
    const service = served(gatewayModel(), GATEWAY, (call) => csrf(call) ?? route(call), {
      init: perUser().init,
      ...(unwritable ? { unwritable } : {}),
    });
    const server = await serve((app) =>
      app.registerControllers(tableController(service.tableOf("OrderSet"), "sales/OrderSet")),
    );
    const send = (method: string, body: unknown) =>
      server.send("/sales/OrderSet", {
        method,
        headers: { "content-type": "application/json", ...USER },
        body: JSON.stringify(body),
      });
    return { server, net: service.net, send };
  };

  it("carries both flags in /meta's type, and no readOnly in fields", async () => {
    const { server } = await orderSet();
    const { type, fields } = await server.client("/sales/OrderSet").meta();
    const props = (type as any).type.props;
    expect(props.CustomerId.metadata).toMatchObject({ "db.writable.create": true });
    expect(props.Status.metadata).toMatchObject({ "db.writable.update": true });
    expect(props.Country.metadata).not.toHaveProperty("db.writable.create");
    for (const name of ["CustomerId", "Status"]) {
      expect(fields[name], name).not.toHaveProperty("readOnly");
      expect(props[name].metadata, name).not.toHaveProperty("meta.readonly");
    }
  });

  it("drops them by default: an update keeps the create-only value, a create sends no update-only one", async () => {
    const { send, net } = await orderSet();

    // Values the validation would refuse (CustomerId MaxLength 10, Status MaxLength 1): dropped
    // before it, so only the flags can let these through.
    const patched = await send("PATCH", { OrderId: "1", CustomerId: "C2345678901", Country: "FR" });
    const posted = await send("POST", { CustomerId: "C1", Country: "DE", Status: "AB" });
    // A create's update-only `null` is no value.
    const nulled = await send("POST", { CustomerId: "C1", Status: null });

    expect([patched.status, posted.status, nulled.status]).toEqual([200, 201, 201]);
    expect(patched.body).toEqual({ matchedCount: 1, modifiedCount: 1 });
    expect(writesOf(net.calls)).toEqual([
      "MERGE OrderSet(OrderId='1')",
      "POST OrderSet",
      "POST OrderSet",
    ]);
    expect(
      net.calls
        .filter((call) => call.method === "MERGE" || call.method === "POST")
        .map((c) => c.body),
    ).toEqual([{ Country: "FR" }, { CustomerId: "C1", Country: "DE" }, { CustomerId: "C1" }]);
  });

  it('refuses them with unwritable: "reject": 400 FIELD_NOT_WRITABLE naming the property, nothing sent', async () => {
    const { send, net } = await orderSet("reject");

    const patched = await send("PATCH", { OrderId: "1", CustomerId: "C2", Country: "FR" });
    const replaced = await send("PUT", { OrderId: "1", CustomerId: "C2", Country: "FR" });
    const posted = await send("POST", { CustomerId: "C1", Country: "DE", Status: "A" });

    for (const [answer, field, write] of [
      [patched, "CustomerId", "update"],
      [replaced, "CustomerId", "update"],
      [posted, "Status", "insert"],
    ] as const) {
      expect(answer.status, field).toBe(400);
      expect(answer.body, field).toMatchObject({
        statusCode: 400,
        code: "FIELD_NOT_WRITABLE",
        errors: [{ path: field, code: "FIELD_NOT_WRITABLE", params: { field, write } }],
      });
    }
    expect(writesOf(net.calls)).toEqual([]);
    // What the field may be written by still goes through.
    expect((await send("PATCH", { OrderId: "1", Status: "A" })).status).toBe(200);
    expect((await send("POST", { CustomerId: "C1" })).status).toBe(201);
  });

  it("takes a replace without the create-only property, which the PUT leaves out", async () => {
    const { send, net } = await orderSet();

    // CustomerId is non-nullable: a replace no longer demands it.
    const replaced = await send("PUT", { OrderId: "1", Country: "FR" });
    const given = await send("PUT", { OrderId: "1", CustomerId: "C2", Country: "FR" });

    expect([replaced.status, given.status]).toEqual([200, 200]);
    const puts = net.calls.filter((call) => call.method === "PUT");
    expect(puts.map((call) => call.body)).toEqual([{ Country: "FR" }, { Country: "FR" }]);
  });
});

/** The version token of a row read through the Moost server. */
const pick = (row: Record<string, unknown>) => ({ __etag: row.__etag });

describe("sessions for writes", () => {
  // STORE_FAILED since atscript-db 0.1.197 (moost-odata's 502 UPSTREAM_SESSION_REQUIRED before);
  // the remedy is in the logged cause.
  it("answers a write refused for want of a session with 502 STORE_FAILED", async () => {
    const service = served(
      gatewayModel(),
      GATEWAY,
      (call) =>
        call.method === "HEAD"
          ? text("", {
              headers: { "x-csrf-token": "T1", "set-cookie": "SAP_SESSIONID=S1; path=/" },
            })
          : v2Error(403, "", "CSRF token validation failed", {
              headers: { "x-csrf-token": "Required" },
            }),
      // A space that keeps no sessions: every call is stateless.
      { init: bearerAuth("tech"), sessions: false },
    );
    const server = await serve((app) =>
      app.registerControllers(tableController(service.tableOf("OrderSet"), "OrderSet")),
    );

    const error = await rejection(() =>
      server.client("/OrderSet").insert({ OrderId: "", CustomerId: "C1" } as never),
    );

    expect(error).toMatchObject({
      status: 502,
      body: {
        statusCode: 502,
        code: "STORE_FAILED",
        message: "The data service failed to answer the request",
      },
    });
    const entry = server.logs.find((log) => log.level === "error");
    const cause = entry!.args.find((arg) => arg instanceof Error && arg.name === "ODataError");
    expect((cause as Error).message).toMatch(/call ran without a session/);
    expect(service.net.calls.map((call) => call.method)).toEqual(["HEAD", "POST", "HEAD", "POST"]);
  });
});

describe("controller classes of the application", () => {
  it("runs the write hooks of a per-service base class", async () => {
    const actions: unknown[] = [];
    // One base class for the entity sets of a service, as the README shows it.
    @Inherit()
    class Audited extends ODataTableController {
      protected override onWrite(action: any, data: any): unknown {
        actions.push(action);
        return { ...data, Phone: "audited" };
      }
    }
    const { server, net } = await northwind(
      (call) => (call.method === "POST" ? created({ ShipperID: 5 }) : noContent()),
      Audited,
    );

    await server
      .client("/sap/Shippers", { headers: USER })
      .insert({ ShipperID: 0, CompanyName: "A" } as never);

    expect(actions).toEqual(["insert"]);
    expect(net.calls.find((call) => call.method === "POST")!.body).toEqual({
      CompanyName: "A",
      Phone: "audited",
    });
  });
});

/** The shapes of a CAP writes service: a key the table layer generates, and array inserts. */
describe("writes as CAP takes them", () => {
  const ROOT = `${HOST}/odata/v4/writes`;
  const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
  const capWrites = (): ServiceModel =>
    parseMetadata(`
      <edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
        <edmx:DataServices>
          <Schema Namespace="WritesService" xmlns="http://docs.oasis-open.org/odata/ns/edm">
            <EntityType Name="Notes">
              <Key><PropertyRef Name="ID"/></Key>
              <Property Name="ID" Type="Edm.Guid" Nullable="false">
                <Annotation Term="Core.ComputedDefaultValue" Bool="true"/>
              </Property>
              <Property Name="title" Type="Edm.String"/>
            </EntityType>
            <EntityType Name="Counters">
              <Key><PropertyRef Name="name"/></Key>
              <Property Name="name" Type="Edm.String" Nullable="false"/>
              <Property Name="label" Type="Edm.String"/>
              <Property Name="value" Type="Edm.Int32"/>
            </EntityType>
            <EntityContainer Name="EntityContainer">
              <EntitySet Name="Notes" EntityType="WritesService.Notes"/>
              <EntitySet Name="Counters" EntityType="WritesService.Counters"/>
            </EntityContainer>
          </Schema>
        </edmx:DataServices>
      </edmx:Edmx>`);

  /** CAP: no CSRF token; a create answers the entity it stored. */
  const cap = async (route: ODataRoute) => {
    const service = served(capWrites(), ROOT, route);
    const server = await serve((app) =>
      app.registerControllers(
        tableController(service.table("Notes"), "api/Notes"),
        tableController(service.table("Counters"), "api/Counters"),
      ),
    );
    return { ...service, server };
  };
  const stored = (call: ODataCall) =>
    call.method === "POST" ? json(call.body, { status: 201 }) : json({}, { status: 200 });

  it("creates a note without a key: the table layer generates the cuid, which is sent", async () => {
    const { server, net } = await cap(stored);
    const notes = server.client("/api/Notes");

    const result = (await notes.insert({ title: "first" } as never)) as unknown as {
      insertedId: string;
    };
    const meta = await notes.meta();

    const body = net.calls.find((call) => call.method === "POST")!.body as { ID: string };
    expect(body).toMatchObject({ title: "first" });
    expect(body.ID).toMatch(UUID);
    expect(result.insertedId).toBe(body.ID);
    // A create form over this /meta does not demand the key either.
    expect((meta.type as any).type.props.ID.metadata).toMatchObject({
      "meta.id": true,
      "db.default.uuid": true,
    });
  });

  it("refuses a replace without its generated key, which names the row, and sends nothing", async () => {
    const { server, net, space, types } = await cap(stored);
    const ID = "11111111-1111-1111-1111-111111111111";
    const put = (body: unknown) =>
      server.send("/api/Notes", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    expect(await put({ title: "x" })).toMatchObject({
      status: 400,
      body: { errors: [{ path: "ID", code: "TYPE" }] },
    });
    expect(await put([{ ID, title: "x" }, { title: "y" }])).toMatchObject({
      status: 400,
      body: { errors: [{ path: "[1].ID", code: "TYPE" }] },
    });
    await expect(
      space.getTable(types.Notes!).replaceOne({ title: "x" } as never),
    ).rejects.toMatchObject({ errors: [{ path: "ID", code: "TYPE" }] });
    expect(net.calls).toEqual([]);
  });

  it("sends an array insert as one $batch, a changeset per row: the rows after a refused one still run", async () => {
    const { server, net } = await cap((call) => {
      if (call.method !== "POST") return json({}, { status: 200 });
      const row = call.body as { label?: string };
      return row.label === "refused"
        ? json(
            { error: { code: "400", message: "This label is not allowed", target: "label" } },
            { status: 400 },
          )
        : json(row, { status: 201 });
    });

    const answer = await server.send("/api/Counters", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify([
        { name: "a", label: "fine", value: 1 },
        { name: "b", label: "refused", value: 1 },
        { name: "c", label: "fine", value: 1 },
      ]),
    });

    // The first failed row's status and code; every row named, the created ones with their ids.
    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject({
      code: "INVALID_QUERY",
      message: "2 of 3 rows were created; the row at [1] failed",
      errors: [
        {
          path: "[0]",
          message: "The row at [0] was created",
          code: "INSERTED",
          params: { insertedId: "a" },
        },
        { path: "[1].label", message: "This label is not allowed", code: "400" },
        {
          path: "[2]",
          message: "The row at [2] was created",
          code: "INSERTED",
          params: { insertedId: "c" },
        },
      ],
    });
    expect(net.batches).toEqual([
      [
        { changeset: ["POST Counters"] },
        { changeset: ["POST Counters"] },
        { changeset: ["POST Counters"] },
      ],
    ]);
  });

  it("names no row for a single POST", async () => {
    const { server } = await cap(() =>
      json(
        { error: { code: "400", message: "This label is not allowed", target: "label" } },
        { status: 400 },
      ),
    );

    const answer = await server.send("/api/Counters", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "b", label: "refused", value: 1 }),
    });

    expect(answer.body).toMatchObject({ errors: [{ path: "label" }] });
  });

  it("answers a POST of an array of one row as moost-db does over any adapter: the single POST's answer, no row named", async () => {
    const { server, net } = await cap((call) => {
      if (call.method !== "POST") return json({}, { status: 200 });
      return (call.body as { label?: string }).label === "refused"
        ? json(
            { error: { code: "400", message: "This label is not allowed", target: "label" } },
            { status: 400 },
          )
        : json(call.body, { status: 201 });
    });
    const post = (body: unknown) =>
      server.send("/api/Counters", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const row = { name: "b", label: "refused", value: 1 };

    const single = await post(row);
    const array = await post([row]);
    const created = await post([{ name: "a", label: "fine", value: 1 }]);

    expect(array.status).toBe(single.status);
    expect(array.body).toEqual(single.body);
    expect(array.body).toMatchObject({ errors: [{ path: "label" }] });
    expect(created.body).toEqual({ insertedCount: 1, insertedIds: ["a"] });
    expect(net.batches).toEqual([]);
  });
});
