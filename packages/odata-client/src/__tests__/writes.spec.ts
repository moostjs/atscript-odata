import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";

import {
  ClientError,
  ClientValidationError,
  TransportError,
  VersionMismatchError,
  type TDbDeleteResult,
  type TDbInsertManyResult,
  type TDbInsertResult,
  type TDbUpdateResult,
} from "@atscript/db-client";
import {
  buildServiceTypes,
  createODataService,
  createSession,
  ODataError,
  ODataWriteError,
  parseMetadata,
  type ODataFetch,
  type ODataSession,
} from "@atscript/odata";
import { defineAnnotatedType, type TAtscriptTypeObject } from "@atscript/typescript/utils";
import { describe, expect, expectTypeOf, it, vi } from "vite-plus/test";

import {
  createODataClientFactory,
  ODataClient,
  toClientError,
  type ODataClientOptions,
} from "../index";
import {
  empty,
  fixture,
  fixtureXml,
  gateway,
  gatewayModel,
  GATEWAY_ROOT,
  json,
  model,
  northwindV2,
  NORTHWIND_V2,
  northwindV4,
  NORTHWIND_V4,
  odataError,
  rejection,
  scriptedFetch,
  text,
  token,
  TRIPPIN,
  tripPin,
  v2Rows,
  type Fixture,
  type RecordedCall,
  type Reply,
} from "./helpers";
import { server as batchServer } from "../../../odata/src/__tests__/batch-server";
import { CAS_REFUSALS } from "../../../odata/src/__tests__/refusals";

const RAP_ROOT = "/sap/opu/odata4/sap/z_demo_orders/srvd/sap/z_demo_orders/0001";
const ETAG = "W/\"datetime'2024-01-31T10%3A20%3A30.1230000'\"";

/** A person of TripPin's `People`, every required member given. */
const PERSON = {
  UserName: "r",
  FirstName: "R",
  LastName: "W",
  Gender: "Male",
  FavoriteFeature: "Feature1",
  Features: [],
};

function clientOf(
  fixture: Fixture,
  entitySet: string,
  typeName: string,
  options: Partial<ODataClientOptions> = {},
): ODataClient {
  return new ODataClient({
    service: fixture.service,
    entitySet,
    type: fixture.types[typeName]!,
    ...options,
  });
}

/** `METHOD url` of every call, percent-encoding undone. */
const log = (net: Fixture["net"]): string[] =>
  net.calls.map((call) => `${call.method} ${decodeURIComponent(call.url)}`);

type Row = Record<string, unknown>;

const bodyOf = (call: RecordedCall | undefined): unknown =>
  call?.body === undefined ? undefined : JSON.parse(call.body);

/**
 * The RAP v4 entity set, made writable. It declares `OptimisticConcurrency` with no property,
 * which on an SAP service means no version token. `emptyList` keeps the empty list in the model,
 * as the parser does for CAP and other services: ETags in use, the properties not named.
 */
const rapItems = (script: Reply[] = [], emptyList = false): Fixture & { client: ODataClient } => {
  const serviceModel = model("sap-v4.xml");
  const { capabilities } = serviceModel.entitySets.order_items!;
  capabilities.insertable = true;
  capabilities.updatable = true;
  capabilities.deletable = true;
  if (emptyList) capabilities.optimisticConcurrency = [];
  const rap = fixture(serviceModel, RAP_ROOT, script);
  return { ...rap, client: clientOf(rap, "order_items", "order_itemsType") };
};

/** A Gateway v2 order as the service sends it. */
const orderWire = (id: string, etag = ETAG): Record<string, unknown> => ({
  __metadata: {
    id: `${GATEWAY_ROOT}/OrderSet('${id}')`,
    uri: `${GATEWAY_ROOT}/OrderSet('${id}')`,
    type: "ZDEMO_ORDERS_SRV.Order",
    etag,
  },
  OrderId: id,
  CustomerId: "C1",
  CustomerName: "Acme Corp",
  Country: "DE",
  Status: "",
  NetAmount: "1234.50",
  Currency: "EUR",
  ChangedAt: "/Date(1706696430123)/",
});

const orders = (script: Reply[], options?: Partial<ODataClientOptions>) => {
  const gw = gateway(script);
  return { ...gw, client: clientOf(gw, "OrderSet", "Order", options) };
};

const customersV2 = (script: Reply[], options?: Partial<ODataClientOptions>) => {
  const nw = northwindV2(script);
  return { ...nw, client: clientOf(nw, "Customers", "Customer", options) };
};

/** Customers numbered from `C0000`, with these company names. */
const customers = (...names: string[]) =>
  names.map((CompanyName, i) => ({ CustomerID: `C000${i}`, CompanyName }));

/** A token fetch answered by a service that hands out no CSRF token (generic OData). */
const noToken = (): Response => empty(200);

const customerV2 = (id: string, name: string): Response =>
  json(
    {
      d: {
        __metadata: { uri: `${NORTHWIND_V2}/Customers('${id}')`, type: "NorthwindModel.Customer" },
        CustomerID: id,
        CompanyName: name,
      },
    },
    { status: 201 },
  );

describe("insert", () => {
  it("posts the row and answers { insertedId } with the key the service assigned (v2)", async () => {
    const fixture = northwindV2([
      noToken(),
      json(
        {
          d: {
            __metadata: { uri: `${NORTHWIND_V2}/Orders(11078)`, type: "NorthwindModel.Order" },
            OrderID: 11078,
            CustomerID: "VINET",
            Freight: "32.3800",
          },
        },
        { status: 201, headers: { location: `${NORTHWIND_V2}/Orders(11078)` } },
      ),
    ]);
    const client = clientOf(fixture, "Orders", "Order");
    // OrderID is an identity column: computed, and required by the type.
    const result = await client.insert({ CustomerID: "VINET", Freight: "32.38" });
    expect(result).toEqual({ insertedId: 11078 });
    expect(log(fixture.net)).toEqual([`HEAD ${NORTHWIND_V2}/`, `POST ${NORTHWIND_V2}/Orders`]);
    expect(fixture.net.calls[0]!.headers["x-csrf-token"]).toBe("fetch");
    expect(fixture.net.calls[1]!.headers["content-type"]).toBe("application/json");
    expect(bodyOf(fixture.net.calls[1])).toEqual({ CustomerID: "VINET", Freight: "32.38" });
  });

  it("leaves out what the service computes, and answers the key of a Gateway order", async () => {
    const { client, net } = orders([
      token("TOKEN-1"),
      json({ d: orderWire("4500000007") }, { status: 201 }),
    ]);
    // A key given anyway is not sent; Status may only be set by an update.
    const result = await client.insert({
      OrderId: "",
      CustomerId: "C1",
      Country: "DE",
      Status: "A",
    });
    expect(result).toEqual({ insertedId: "4500000007" });
    expect(log(net)).toEqual([`HEAD ${GATEWAY_ROOT}/`, `POST ${GATEWAY_ROOT}/OrderSet`]);
    expect(net.calls[1]!.headers["x-csrf-token"]).toBe("TOKEN-1");
    expect(bodyOf(net.calls[1])).toEqual({ CustomerId: "C1", Country: "DE" });
  });

  it("asks a v4 service for the entity with returning: true and answers it as row", async () => {
    const fixture = northwindV4([
      noToken(),
      json(
        { "@odata.etag": 'W/"1"', CustomerID: "NEWCO", CompanyName: "New Co", City: null },
        { status: 201 },
      ),
    ]);
    const client = clientOf(fixture, "Customers", "Customer");
    const result = await client.insert(
      { CustomerID: "NEWCO", CompanyName: "New Co" },
      { returning: true },
    );
    expect(result).toEqual({
      insertedId: "NEWCO",
      row: { CustomerID: "NEWCO", CompanyName: "New Co", City: null },
    });
    expect(log(fixture.net)).toEqual([`HEAD ${NORTHWIND_V4}/`, `POST ${NORTHWIND_V4}/Customers`]);
    expect(fixture.net.calls[1]!.headers.prefer).toBe("return=representation");
  });

  it("posts a row without a required foreign key: the service decides (a Moost server refuses it)", async () => {
    const root = "https://odata.example.com/odata/v4/roastery";
    const xml = readFileSync(new URL("fixtures/roastery/roastery.xml", import.meta.url), "utf8");
    const row = { order_ID: 7, quantityKg: 1, unitPrice: "1" };
    const script = [json({ ...row, ID: 9 }, { status: 201 })];
    const f = fixture(parseMetadata(xml), root, script, { csrf: false });
    expect(await clientOf(f, "OrderItems", "OrderItem").insert(row)).toEqual({ insertedId: 9 });
    expect(bodyOf(f.net.calls[0])).toEqual(row);
  });

  it("answers the key object of a composite key, from the answer's headers or the row", async () => {
    const fixture = northwindV4([
      noToken(),
      empty(204, { "OData-EntityId": `${NORTHWIND_V4}/Order_Details(OrderID=10248,ProductID=11)` }),
      empty(204),
    ]);
    const client = clientOf(fixture, "Order_Details", "Order_Detail");
    const row = { OrderID: 10248, ProductID: 11, UnitPrice: "14.00", Quantity: 12, Discount: 0 };
    expect(await client.insert(row)).toEqual({ insertedId: { OrderID: 10248, ProductID: 11 } });
    // No content and no header: the row's own key, which the service does not compute.
    expect(await client.insert({ ...row, ProductID: 42 })).toEqual({
      insertedId: { OrderID: 10248, ProductID: 42 },
    });
    expect(fixture.net.calls[1]!.headers).not.toHaveProperty("prefer");
  });

  /**
   * The customers of Northwind v2 behind a fake `$batch` service: a company name `taken` is
   * refused (`400` at `CompanyName`), `locked` a conflict. `batch: false`: the service's, which
   * makes no `$batch` of its own.
   */
  const batchingCustomers = (options: { batch?: false } = {}) => {
    const net = batchServer(NORTHWIND_V2, (request) => {
      if (request.method === "HEAD") return empty(200);
      const { CustomerID, CompanyName } = JSON.parse(request.body ?? "{}") as Record<
        string,
        string
      >;
      if (CompanyName === "taken") {
        return odataError(400, "Name taken", {
          details: [{ code: "X", message: "Name taken", target: "CompanyName", severity: "error" }],
        });
      }
      if (CompanyName === "locked") return odataError(409, "Customers are locked");
      return customerV2(CustomerID!, CompanyName!);
    });
    const serviceModel = model("northwind-v2.xml");
    const service = createODataService({
      model: serviceModel,
      baseUrl: NORTHWIND_V2,
      fetch: net.fetch,
      ...options,
    });
    const { types } = buildServiceTypes(serviceModel, { service: "svc" });
    const client = new ODataClient({
      service,
      entitySet: "Customers",
      type: types.Customer!,
    });
    return { client, net };
  };

  it("creates an array as one $batch, each row in a changeset of its own: { insertedCount, insertedIds }", async () => {
    const { client, net } = batchingCustomers();
    const result = await client.insert(customers("A", "B"));
    expect(result).toEqual({ insertedCount: 2, insertedIds: ["C0000", "C0001"] });
    expect(net.batches).toEqual([
      [{ changeset: ["POST Customers"] }, { changeset: ["POST Customers"] }],
    ]);
    expect(await client.insert([])).toEqual({ insertedCount: 0, insertedIds: [] });
    // One row is one POST.
    await client.insert([customers("A")[0]!]);
    expect(net.log.at(-1)).toBe("POST Customers");
  });

  it("keeps the result types of Client", () => {
    // Type-level only: the calls are never made.
    const typed = (client: ODataClient) => {
      expectTypeOf(client.insert({})).resolves.toEqualTypeOf<TDbInsertResult>();
      expectTypeOf(client.insert([{}])).resolves.toEqualTypeOf<TDbInsertManyResult>();
      expectTypeOf(client.update({})).resolves.toEqualTypeOf<TDbUpdateResult>();
      expectTypeOf(client.replace({})).resolves.toEqualTypeOf<TDbUpdateResult>();
      expectTypeOf(client.remove("X")).resolves.toEqualTypeOf<TDbDeleteResult>();
    };
    expect(typed).toBeTypeOf("function");
  });

  it("validates before any call, as Client's preflight does", async () => {
    const { client, net } = orders([]);
    const single = await rejection(() => client.insert({ CustomerId: "C1", Country: "GERMANY" }));
    expect(single).toBeInstanceOf(ClientValidationError);
    expect((single as ClientValidationError).status).toBe(400);
    expect((single as ClientValidationError).errors.map((entry) => entry.path)).toEqual([
      "Country",
    ]);
    // CustomerId is required on create.
    const many = await rejection(() => client.insert([{ CustomerId: "C1" }, { Country: "DE" }]));
    expect((many as ClientValidationError).errors.map((entry) => entry.path)).toEqual([
      "[1].CustomerId",
    ]);
    expect(net.calls).toEqual([]);
  });

  it("refuses onConflict and $cas before any call", async () => {
    const { client, net } = customersV2([]);
    const conflict = (await rejection(() =>
      client.insert({ CustomerID: "X", CompanyName: "X" }, { onConflict: "ignore" }),
    )) as ClientError;
    expect(conflict.status).toBe(400);
    expect(conflict.body.code).toBe("INVALID_QUERY");
    expect(conflict.errors).toEqual([
      { path: "$onConflict", message: conflict.message, code: "UNSUPPORTED_CONTROL" },
    ]);
    const cas = (await rejection(() =>
      client.insert([{ CustomerID: "X", CompanyName: "X", $cas: { version: 1 } }] as never),
    )) as ClientError;
    // No property of the type, as a Moost server refuses it.
    expect(cas).toBeInstanceOf(ClientValidationError);
    expect(cas.status).toBe(400);
    expect(cas.errors).toMatchObject([{ path: "[0].$cas", code: "UNEXPECTED_PROPERTY" }]);
    expect(net.calls).toEqual([]);
  });

  it("maps the service's messages to field paths", async () => {
    const { client } = orders([
      token("T"),
      odataError(400, "The order cannot be created", {
        code: "ZORDERS/001",
        details: [
          {
            code: "ZORDERS/030",
            message: "Customer C1 is blocked",
            target: "CustomerId",
            severity: "error",
          },
          {
            code: "ZORDERS/031",
            message: "Unknown country",
            target: "/OrderSet('')/Country",
            severity: "error",
          },
        ],
      }),
    ]);
    const error = (await rejection(() =>
      client.insert({ CustomerId: "C1", Country: "XX" }),
    )) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(400);
    expect(error.body.code).toBe("INVALID_QUERY");
    expect(error.errors).toEqual([
      { path: "", message: "The order cannot be created", code: "ZORDERS/001" },
      { path: "CustomerId", message: "Customer C1 is blocked", code: "ZORDERS/030" },
      { path: "Country", message: "Unknown country", code: "ZORDERS/031" },
    ]);
  });

  it("goes on past a failed row: its entries at the row, an INSERTED entry for each row created, as a Moost server answers", async () => {
    const { client } = batchingCustomers();
    const error = (await rejection(() =>
      client.insert(customers("A", "taken", "C")),
    )) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect([error.status, error.body.code, error.message]).toEqual([
      400,
      "INVALID_QUERY",
      "2 of 3 rows were created; the row at [1] failed",
    ]);
    expect(error.errors).toEqual([
      {
        path: "[0]",
        message: "The row at [0] was created",
        code: "INSERTED",
        params: { insertedId: "C0000" },
      },
      { path: "[1].CompanyName", message: "Name taken", code: "X" },
      {
        path: "[2]",
        message: "The row at [2] was created",
        code: "INSERTED",
        params: { insertedId: "C0002" },
      },
    ]);
  });

  it("answers every row failed with the first row's error, every row's entries at the row", async () => {
    const { client } = batchingCustomers();
    const error = (await rejection(() =>
      client.insert(customers("locked", "taken")),
    )) as ClientError;
    expect([error.status, error.body.code, error.message]).toEqual([
      409,
      "CONFLICT",
      "Customers are locked",
    ]);
    expect(error.errors.map((entry) => entry.path)).toEqual(["[0]", "[1].CompanyName"]);
  });

  it("answers an array of one row as its single insert, as a Moost server does: its failure, no row named", async () => {
    const { client, net } = batchingCustomers();
    const single = (await rejection(() => client.insert(customers("taken")[0]!))) as ClientError;
    const array = (await rejection(() => client.insert(customers("taken")))) as ClientError;

    expect(net.batches).toEqual([]);
    expect(array).toBeInstanceOf(ClientError);
    expect([array.status, array.body.code, array.message]).toEqual([
      single.status,
      single.body.code,
      single.message,
    ]);
    expect(array.errors).toEqual(single.errors);
    expect(array.errors.map((entry) => entry.path)).toEqual(["CompanyName"]);
    expect(await client.insert(customers("A"))).toEqual({
      insertedCount: 1,
      insertedIds: ["C0000"],
    });
  });

  it("keeps the engine's error as the cause of an array insert's error, out of its body, as of one row's", async () => {
    const causeOf = async (data: unknown): Promise<unknown> => {
      const error = (await rejection(() =>
        batchingCustomers().client.insert(data as never),
      )) as ClientError;
      expect(Object.keys(error)).not.toContain("cause");
      return error.cause;
    };
    const conflict = { status: 409, message: "Customers are locked" };
    for (const data of [
      customers("locked")[0],
      customers("locked"),
      customers("A", "locked"),
      customers("locked", "taken"),
    ]) {
      const cause = await causeOf(data);
      expect(cause).toBeInstanceOf(ODataError);
      expect(cause).toMatchObject(conflict);
    }
  });

  it("creates the rows one after the other with batch: false, on past a failed one, answered alike", async () => {
    const off = batchingCustomers({ batch: false });
    const error = (await rejection(() =>
      off.client.insert(customers("A", "taken", "C")),
    )) as ClientError;
    const perCall = batchingCustomers();
    await perCall.client.insert(customers("A", "B"), { batch: false });
    expect(off.net.batches).toEqual([]);
    expect(off.net.log.filter((line) => line.startsWith("POST"))).toEqual([
      "POST Customers",
      "POST Customers",
      "POST Customers",
    ]);
    expect(error.message).toBe("2 of 3 rows were created; the row at [1] failed");
    expect(perCall.net.batches).toEqual([]);
  });
});

describe("a key the service fills in", () => {
  const GUID = "8c2d5e9a-4c1f-4d0e-9b3a-2f6e1a7c5d40";
  const ROOT = "/odata/v4/writes";
  /** CAP's `cuid` key on `Notes`, and a key the service always computes on `Stamps`. */
  const capWrites = (script: Reply[] = []) =>
    fixture(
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
              <EntityType Name="Stamps">
                <Key><PropertyRef Name="ID"/></Key>
                <Property Name="ID" Type="Edm.Guid" Nullable="false">
                  <Annotation Term="Core.Computed" Bool="true"/>
                </Property>
                <Property Name="text" Type="Edm.String"/>
              </EntityType>
              <EntityContainer Name="EntityContainer">
                <EntitySet Name="Notes" EntityType="WritesService.Notes"/>
                <EntitySet Name="Stamps" EntityType="WritesService.Stamps"/>
              </EntityContainer>
            </Schema>
          </edmx:DataServices>
        </edmx:Edmx>`),
      ROOT,
      script,
    );

  it("leaves out a cuid key the caller does not give: the service assigns it", async () => {
    const fx = capWrites([noToken(), json({ ID: GUID, title: "first" }, { status: 201 })]);
    const result = await clientOf(fx, "Notes", "Notes").insert({ title: "first" });
    expect(result).toEqual({ insertedId: GUID });
    expect(bodyOf(fx.net.calls[1])).toEqual({ title: "first" });
  });

  it("sends a cuid key the caller gives, as the term allows", async () => {
    const fx = capWrites([noToken(), json({ ID: GUID, title: "mine" }, { status: 201 })]);
    await clientOf(fx, "Notes", "Notes").insert({ ID: GUID, title: "mine" });
    expect(bodyOf(fx.net.calls[1])).toEqual({ ID: GUID, title: "mine" });
  });

  it("leaves out a computed key whether given or not, and answers the service's key", async () => {
    const fx = capWrites([
      noToken(),
      json({ ID: GUID, text: "a" }, { status: 201 }),
      json({ ID: GUID, text: "b" }, { status: 201 }),
    ]);
    const stamps = clientOf(fx, "Stamps", "Stamps");
    expect(await stamps.insert({ text: "a" })).toEqual({ insertedId: GUID });
    expect(await stamps.insert({ ID: "00000000-0000-0000-0000-000000000000", text: "b" })).toEqual({
      insertedId: GUID,
    });
    expect(bodyOf(fx.net.calls[1])).toEqual({ text: "a" });
    expect(bodyOf(fx.net.calls[2])).toEqual({ text: "b" });
  });

  it("refuses a replace without it, as a Moost server does: the key names the row", async () => {
    const fx = capWrites();
    for (const name of ["Notes", "Stamps"]) {
      const error = await rejection(() => clientOf(fx, name, name).replace({}));
      expect(error).toBeInstanceOf(ClientValidationError);
      expect(error).toMatchObject({ status: 400, errors: [{ path: "ID", code: "TYPE" }] });
    }
    expect(fx.net.calls).toEqual([]);
  });

  it("serves the cuid key with a uuid default, so a create form does not demand it", async () => {
    const meta = await clientOf(capWrites(), "Notes", "Notes").meta();
    const id = (meta.type as { type: { props: Record<string, { metadata: object }> } }).type.props
      .ID!;
    expect(id.metadata).toMatchObject({ "meta.id": true, "db.default.uuid": true });
    expect(id.metadata).not.toHaveProperty("db.column.derived");
    expect(meta.fields.ID).not.toHaveProperty("derived");
  });

  it("serves a computed key with a store default, from the generated type", async () => {
    const meta = await clientOf(capWrites(), "Stamps", "Stamps").meta();
    const id = (meta.type as { type: { props: Record<string, { metadata: object }> } }).type.props
      .ID!;
    expect(id.metadata).toMatchObject({
      "meta.id": true,
      "meta.readonly": true,
      "db.default.store": true,
    });
    expect(id.metadata).not.toHaveProperty("db.default.uuid");
    expect(id.metadata).not.toHaveProperty("db.column.derived");
  });
});

/** The served annotations of a property of the entity type. */
const servedMetadata = (meta: { type: unknown }, name: string) =>
  (meta.type as { type: { props: Record<string, { metadata: object }> } }).type.props[name]!
    .metadata;

describe("a key the service generates, other than a GUID", () => {
  it("inserts a Northwind v2 shipper without the identity key: no placeholder", async () => {
    const fx = northwindV2([
      noToken(),
      json({ d: { ShipperID: 4, CompanyName: "Speedy", Phone: null } }, { status: 201 }),
    ]);
    const shippers = clientOf(fx, "Shippers", "Shipper");
    expect(servedMetadata(await shippers.meta(), "ShipperID")).toMatchObject({
      "db.default.store": true,
    });
    expect(await shippers.insert({ CompanyName: "Speedy" })).toEqual({ insertedId: 4 });
    expect(bodyOf(fx.net.calls[1])).toEqual({ CompanyName: "Speedy" });
  });

  it("inserts a Gateway v2 order without the number the service assigns: no placeholder", async () => {
    const { client, net } = orders([
      token("T"),
      json({ d: orderWire("4500000008") }, { status: 201 }),
    ]);
    expect(servedMetadata(await client.meta(), "OrderId")).toMatchObject({
      "meta.id": true,
      "db.default.store": true,
    });
    expect(await client.insert({ CustomerId: "C1", Country: "DE" })).toEqual({
      insertedId: "4500000008",
    });
    expect(bodyOf(net.calls[1])).toEqual({ CustomerId: "C1", Country: "DE" });
  });
});

describe('a key no create sets (a lone v2 sap:creatable="false")', () => {
  it("is never taken from the payload: the service assigns it", async () => {
    const assigned = gatewayModel();
    const key = assigned.entityTypes["ZDEMO_ORDERS_SRV.Order"]!.properties.OrderId!;
    Object.assign(key, { computed: false, updateOnly: true });
    // The service answers without the entity, its key or a Location.
    const fx = fixture(assigned, GATEWAY_ROOT, [token("T"), empty(204)]);
    const client = clientOf(fx, "OrderSet", "Order");

    const result = await client.insert({ OrderId: "mine", CustomerId: "C1" });

    expect(result.insertedId).toBeUndefined();
    expect(bodyOf(fx.net.calls[1])).toEqual({ CustomerId: "C1" });
  });
});

describe('a number an SAP service declares Nullable="false"', () => {
  const ROOT = "/sap/opu/odata/sap/ZDEMO_ITEMS_SRV";
  /** A Gateway v2 item: SAP stores 0 for a number a create leaves out. */
  const items = (script: Reply[] = []) => {
    const fx = fixture(
      parseMetadata(`
        <edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"
            xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"
            xmlns:sap="http://www.sap.com/Protocols/SAPData">
          <edmx:DataServices m:DataServiceVersion="2.0">
            <Schema Namespace="ZDEMO_ITEMS_SRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
              <EntityType Name="Item">
                <Key><PropertyRef Name="ItemId"/></Key>
                <Property Name="ItemId" Type="Edm.String" Nullable="false" MaxLength="10"/>
                <Property Name="Quantity" Type="Edm.Int32" Nullable="false"/>
                <Property Name="Price" Type="Edm.Decimal" Nullable="false" Precision="13" Scale="2"/>
                <Property Name="Note" Type="Edm.String" MaxLength="40"/>
              </EntityType>
              <EntityContainer Name="ZDEMO_ITEMS_SRV_Entities" m:IsDefaultEntityContainer="true">
                <EntitySet Name="ItemSet" EntityType="ZDEMO_ITEMS_SRV.Item"/>
              </EntityContainer>
            </Schema>
          </edmx:DataServices>
        </edmx:Edmx>`),
      ROOT,
      script,
    );
    return { ...fx, client: clientOf(fx, "ItemSet", "Item") };
  };
  const stored = (row: Record<string, unknown>) =>
    json({ d: { Quantity: 0, Price: "0.00", Note: null, ...row } }, { status: 201 });

  it("is left out of a create that does not give it: no placeholder, the service stores 0", async () => {
    const { client, net } = items([
      token("T"),
      stored({ ItemId: "1", Note: "first" }),
      stored({ ItemId: "2", Quantity: 3, Price: "9.50" }),
    ]);
    expect(await client.insert({ ItemId: "1", Note: "first" })).toEqual({ insertedId: "1" });
    expect(bodyOf(net.calls[1])).toEqual({ ItemId: "1", Note: "first" });
    // A value given is sent: the property is writable.
    await client.insert({ ItemId: "2", Quantity: 3, Price: "9.50" });
    expect(bodyOf(net.calls[2])).toEqual({ ItemId: "2", Quantity: 3, Price: "9.50" });
  });

  it("is served with a store default, writable: no @meta.readonly, no readOnly field", async () => {
    const meta = await items().client.meta();
    for (const name of ["Quantity", "Price"]) {
      expect(servedMetadata(meta, name), name).toMatchObject({ "db.default.store": true });
      expect(servedMetadata(meta, name), name).not.toHaveProperty("meta.readonly");
      expect(meta.fields[name], name).not.toHaveProperty("readOnly");
    }
  });

  it("is left out of a replace that does not give it: the PUT resets it to 0", async () => {
    const { client, net } = items([token("T"), empty(204)]);
    expect(await client.replace({ ItemId: "1", Note: "second" })).toEqual({
      matchedCount: 1,
      modifiedCount: 1,
    });
    expect(log(net).at(-1)).toBe(`PUT ${ROOT}/ItemSet(ItemId='1')`);
    expect(bodyOf(net.calls.at(-1))).toEqual({ ItemId: "1", Note: "second" });
  });

  it("is still refused empty in an update, as the service refuses null", async () => {
    const { client, net } = items();
    const error = await rejection(() => client.update({ ItemId: "1", Quantity: null } as never));
    expect(error).toBeInstanceOf(ClientValidationError);
    expect((error as ClientValidationError).errors.map((entry) => entry.path)).toEqual([
      "Quantity",
    ]);
    expect(net.calls).toEqual([]);
  });
});

describe("a write the service redirects", () => {
  it("is never followed, and fails as the login page a read would meet: 401 UNEXPECTED_CONTENT", async () => {
    const fixture = northwindV4([
      noToken(),
      new Response(null, { status: 302, headers: { location: "https://login.example.com/sso" } }),
    ]);
    const client = clientOf(fixture, "Customers", "Customer");
    const error = (await rejection(() =>
      client.insert({ CustomerID: "NEWCO", CompanyName: "New Co" }),
    )) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(401);
    expect(error.body).toMatchObject({ statusCode: 401, code: "UNEXPECTED_CONTENT" });
    expect(error.body.message).toMatch(/redirect to https:\/\/login\.example\.com\/sso/);
    expect(log(fixture.net)).toEqual([`HEAD ${NORTHWIND_V4}/`, `POST ${NORTHWIND_V4}/Customers`]);
  });
});

describe("update", () => {
  it("merges the changed members on v2, the key in the URL: { matchedCount: 1, modifiedCount: 1 }", async () => {
    const { client, net } = customersV2([noToken(), empty(204)]);
    const result = await client.update({ CustomerID: "ALFKI", City: "Berlin", Fax: null });
    expect(result).toEqual({ matchedCount: 1, modifiedCount: 1 });
    expect(log(net)).toEqual([
      `HEAD ${NORTHWIND_V2}/`,
      `MERGE ${NORTHWIND_V2}/Customers(CustomerID='ALFKI')`,
    ]);
    expect(bodyOf(net.calls[1])).toEqual({ City: "Berlin", Fax: null });
    // The set declares no optimistic concurrency: no ETag is read, none is sent.
    expect(net.calls[1]!.headers).not.toHaveProperty("if-match");
  });

  it("patches on v4, by a composite key", async () => {
    const fixture = northwindV4([noToken(), empty(204, { etag: 'W/"2"' })]);
    const client = clientOf(fixture, "Order_Details", "Order_Detail");
    expect(await client.update({ OrderID: 10248, ProductID: 11, Quantity: 5 })).toEqual({
      matchedCount: 1,
      modifiedCount: 1,
    });
    expect(log(fixture.net)).toEqual([
      `HEAD ${NORTHWIND_V4}/`,
      `PATCH ${NORTHWIND_V4}/Order_Details(OrderID=10248,ProductID=11)`,
    ]);
    expect(bodyOf(fixture.net.calls[1])).toEqual({ Quantity: 5 });
  });

  it("answers { 0, 0 } for an entity that does not exist, as moost-db does", async () => {
    const { client } = customersV2([noToken(), odataError(404, "Resource not found")]);
    expect(await client.update({ CustomerID: "NOPE", City: "Berlin" })).toEqual({
      matchedCount: 0,
      modifiedCount: 0,
    });
  });

  it("writes an array row by row and sums the counts", async () => {
    const { client, net } = customersV2([
      noToken(),
      empty(204),
      odataError(404, "Resource not found"),
      empty(204),
    ]);
    const result = await client.update([
      { CustomerID: "ALFKI", City: "Berlin" },
      { CustomerID: "NOPE", City: "Berlin" },
      { CustomerID: "ANATR", City: "Berlin" },
    ]);
    expect(result).toEqual({ matchedCount: 2, modifiedCount: 2 });
    expect(log(net).slice(1)).toEqual([
      `MERGE ${NORTHWIND_V2}/Customers(CustomerID='ALFKI')`,
      `MERGE ${NORTHWIND_V2}/Customers(CustomerID='NOPE')`,
      `MERGE ${NORTHWIND_V2}/Customers(CustomerID='ANATR')`,
    ]);
  });

  it("writes nothing for a patch of only the key, and tells whether the entity exists", async () => {
    const { client, net } = customersV2([
      json({ d: { CustomerID: "ALFKI" } }),
      odataError(404, "Resource not found"),
    ]);
    expect(await client.update({ CustomerID: "ALFKI" })).toEqual({
      matchedCount: 1,
      modifiedCount: 0,
    });
    // An `undefined` member is one not given.
    expect(await client.update({ CustomerID: "NOPE", CompanyName: undefined })).toEqual({
      matchedCount: 0,
      modifiedCount: 0,
    });
    expect(log(net)).toEqual([
      `GET ${NORTHWIND_V2}/Customers(CustomerID='ALFKI')`,
      `GET ${NORTHWIND_V2}/Customers(CustomerID='NOPE')`,
    ]);
  });

  it("refuses a patch without the whole key, naming the key property", async () => {
    const fixture = northwindV2([]);
    const details = clientOf(fixture, "Order_Details", "Order_Detail");
    const single = (await rejection(() =>
      details.update({ OrderID: 1, Quantity: 2 }),
    )) as ClientError;
    expect(single.status).toBe(400);
    expect(single.body.code).toBe("INVALID_QUERY");
    expect(single.errors[0]).toMatchObject({ path: "ProductID", code: "INVALID_KEY" });
    const many = (await rejection(() =>
      details.update([
        { OrderID: 1, ProductID: 1, Quantity: 2 },
        { ProductID: 2, Quantity: 2 },
      ]),
    )) as ClientError;
    expect(many.errors[0]!.path).toBe("[1].OrderID");
    expect(fixture.net.calls).toEqual([]);
  });

  it("validates the patch before any call", async () => {
    const { client, net } = orders([]);
    const error = await rejection(() =>
      client.update({ OrderId: "4500000001", Country: "GERMANY" }),
    );
    expect(error).toBeInstanceOf(ClientValidationError);
    expect((error as ClientValidationError).errors.map((entry) => entry.path)).toEqual(["Country"]);
    expect(net.calls).toEqual([]);
  });

  it("normalizes the patch as the type says (upper-case key) before it is sent", async () => {
    const { client, net } = rapItems([token("T"), empty(204)]);
    await client.update({ OrderNo: "d1", ItemNo: "0010", ScheduleNo: "001", Partner: "P1" });
    expect(log(net)[1]).toBe(
      `PATCH ${RAP_ROOT}/order_items(OrderNo='D1',ItemNo='0010',ScheduleNo='001')`,
    );
  });

  it.each(Object.entries(CAS_REFUSALS))(
    "refuses $cas as a Moost server does: %s",
    async (_name, { cas, path, message, token }) => {
      const { client, net, row } =
        token === false
          ? { ...customersV2([]), row: { CustomerID: "ALFKI", City: "Berlin" } }
          : { ...orders([]), row: { OrderId: "1", Country: "FR" } };
      const refusal = async (data: unknown, at: string) => {
        const error = (await rejection(() => client.update(data as never))) as ClientError;
        expect(error).toBeInstanceOf(ClientError);
        expect(error.body).toMatchObject({ statusCode: 400, code: "INVALID_QUERY", message });
        expect(error.errors).toEqual([{ path: at, message, code: "INVALID_QUERY" }]);
      };
      await refusal({ ...row, $cas: cas }, path);
      await refusal([row, { ...row, $cas: cas }], `[1].${path}`);
      expect(net.calls).toEqual([]);
    },
  );

  describe("patch constructs", () => {
    const person = (script: Reply[] = []) => {
      const trip = tripPin(script);
      return { ...trip, client: clientOf(trip, "People", "Person") };
    };
    const key = { UserName: "russellwhyte" };

    it("writes a long as its text, and refuses a JSON number for it as the validator does", async () => {
      const { client, net } = person([noToken(), empty(204)]);
      await client.update({ ...key, Age: "9007199254740993" });
      expect(bodyOf(net.calls[1])).toEqual({
        "@odata.type": "#Trippin.Person",
        Age: "9007199254740993",
      });
      const error = (await rejection(() =>
        client.update({ ...key, Age: 42 } as never),
      )) as ClientValidationError;
      expect(error).toBeInstanceOf(ClientValidationError);
      expect(error.errors.map((entry) => entry.path)).toEqual(["Age"]);
      expect(net.calls).toHaveLength(2);
    });

    it("sends $replace as the whole collection, like a plain array", async () => {
      const { client, net } = person([noToken(), empty(204), empty(204)]);
      await client.update({ ...key, Emails: { $replace: ["russell@example.com"] } });
      await client.update({ ...key, Emails: ["russell@example.com"], Features: [] });
      expect(log(net).slice(1)).toEqual([
        `PATCH ${TRIPPIN}/People(UserName='russellwhyte')`,
        `PATCH ${TRIPPIN}/People(UserName='russellwhyte')`,
      ]);
      // Employee and Manager derive from Person: the type goes with the payload (v4).
      const type = { "@odata.type": "#Trippin.Person" };
      expect(bodyOf(net.calls[1])).toEqual({ ...type, Emails: ["russell@example.com"] });
      expect(bodyOf(net.calls[2])).toEqual({
        ...type,
        Emails: ["russell@example.com"],
        Features: [],
      });
    });

    // Every refusal carries its code on the entry: the client's own under NOT_SUPPORTED (as a
    // Moost server answers a field operator), the engine's under INVALID_QUERY.
    const refused: [string, Record<string, unknown>, string, string, string?][] = [
      [
        "$insert on an array",
        { Emails: { $insert: ["a@x"] } },
        "UNSUPPORTED_ARRAY_OPERATOR",
        "Emails",
      ],
      [
        "$remove on an array",
        { Emails: { $remove: ["a@x"] } },
        "UNSUPPORTED_ARRAY_OPERATOR",
        "Emails",
      ],
      [
        "$update on an array of objects",
        { AddressInfo: { $update: [{ Address: "x" }] } },
        "UNSUPPORTED_ARRAY_OPERATOR",
        "AddressInfo",
      ],
      [
        "$upsert next to $replace",
        { AddressInfo: { $replace: [], $upsert: [{ Address: "x" }] } },
        "UNSUPPORTED_ARRAY_OPERATOR",
        "AddressInfo",
      ],
      ["$inc on a long", { Age: { $inc: 1 } }, "UNSUPPORTED_FIELD_OPERATOR", "Age"],
      ["$mul on a long", { Age: { $mul: 2 } }, "UNSUPPORTED_FIELD_OPERATOR", "Age"],
      [
        "an operator inside a complex value",
        { HomeAddress: { City: { Name: { $dec: 1 } } } },
        "UNSUPPORTED_FIELD_OPERATOR",
        "HomeAddress.City.Name",
      ],
      [
        "related entities of a to-many navigation",
        { Friends: { $insert: [{ UserName: "x" }] } },
        "UNSUPPORTED_DEEP_UPDATE",
        "Friends",
        "INVALID_QUERY",
      ],
      [
        "a related entity of a to-one navigation",
        { BestFriend: { UserName: "x" } },
        "UNSUPPORTED_DEEP_UPDATE",
        "BestFriend",
        "INVALID_QUERY",
      ],
    ];

    it.each(refused)(
      "refuses %s: 400, stable code, field path, no call",
      async (_, patch, code, path, top = "NOT_SUPPORTED") => {
        const { client, net } = person();
        const error = (await rejection(() => client.update({ ...key, ...patch }))) as ClientError;
        expect(error).toBeInstanceOf(ClientError);
        expect(error).not.toBeInstanceOf(ClientValidationError);
        expect(error.status).toBe(400);
        expect(error.body.code).toBe(top);
        expect(error.errors).toEqual([{ path, message: error.message, code }]);
        expect(net.calls).toEqual([]);
      },
    );

    it("names the row of an array in the path", async () => {
      const { client } = person();
      const error = (await rejection(() =>
        client.update([
          { ...key, Age: "3" },
          { ...key, Age: { $inc: 1 } },
        ]),
      )) as ClientError;
      expect(error.errors[0]!.path).toBe("[1].Age");
    });
  });
});

describe("replace", () => {
  it("puts the whole entity on v2 and v4", async () => {
    const v2 = customersV2([noToken(), empty(204)]);
    expect(
      await v2.client.replace({ CustomerID: "ALFKI", CompanyName: "Alfreds", City: "Berlin" }),
    ).toEqual({
      matchedCount: 1,
      modifiedCount: 1,
    });
    expect(log(v2.net)[1]).toBe(`PUT ${NORTHWIND_V2}/Customers(CustomerID='ALFKI')`);
    expect(bodyOf(v2.net.calls[1])).toEqual({
      CustomerID: "ALFKI",
      CompanyName: "Alfreds",
      City: "Berlin",
    });

    const fixture = northwindV4([noToken(), odataError(404, "Not found", { v4: true })]);
    const v4 = clientOf(fixture, "Customers", "Customer");
    expect(await v4.replace({ CustomerID: "NOPE", CompanyName: "Nope" })).toEqual({
      matchedCount: 0,
      modifiedCount: 0,
    });
    expect(log(fixture.net)[1]).toBe(`PUT ${NORTHWIND_V4}/Customers(CustomerID='NOPE')`);
  });

  it.each(["v2", "v4"] as const)(
    "answers 400 NOT_SUPPORTED where the service allows no PUT (405), an update works (%s)",
    async (version) => {
      const v4 = version === "v4";
      const script = [
        noToken(),
        odataError(405, "Use an update", { v4, code: "X/1" }),
        empty(405),
        empty(204),
      ];
      const fixture = v4 ? northwindV4(script) : northwindV2(script);
      const client = clientOf(fixture, "Customers", "Customer");
      const row = { CustomerID: "ALFKI", CompanyName: "Alfreds" };
      const own = "The service does not allow PUT on this resource (HTTP 405)";
      for (const [message, code] of [
        ["Use an update", "X/1"],
        // No code of the service's to list: the message says it all, as for a 400.
        [own, undefined],
      ]) {
        const error = (await rejection(() => client.replace(row))) as ClientError;
        expect(error).toBeInstanceOf(ClientError);
        expect(error.body).toEqual({
          message,
          statusCode: 400,
          code: "NOT_SUPPORTED",
          errors: code ? [{ path: "", message, code }] : [],
        });
        expect(error.cause).toMatchObject({ name: "ODataError", status: 405 });
      }
      expect(await client.update(row)).toMatchObject({ matchedCount: 1 });
    },
  );

  it("validates the whole row, and refuses related entities", async () => {
    const { client, net } = customersV2([]);
    // CompanyName is required in a whole row.
    const invalid = await rejection(() => client.replace({ CustomerID: "ALFKI", City: "Berlin" }));
    expect(invalid).toBeInstanceOf(ClientValidationError);
    expect((invalid as ClientValidationError).errors.map((entry) => entry.path)).toEqual([
      "CompanyName",
    ]);
    const deep = (await rejection(() =>
      client.replace({ CustomerID: "ALFKI", CompanyName: "A", Orders: [] }),
    )) as ClientError;
    expect(deep.body.code).toBe("INVALID_QUERY");
    expect(deep.errors[0]).toMatchObject({ path: "Orders", code: "UNSUPPORTED_DEEP_UPDATE" });
    expect(net.calls).toEqual([]);
  });
});

describe("a navigation without a foreign key", () => {
  it("is never written: a value in a @db.rel.store navigation is refused before any request", async () => {
    // Northwind v4 declares no referential constraint: Customer/Orders is @db.rel.store.
    const fixture = northwindV4([]);
    const customers = clientOf(fixture, "Customers", "Customer");

    const error = await rejection(() =>
      customers.insert({ CustomerID: "NEW01", CompanyName: "New", Orders: [{ OrderID: 1 }] }),
    );

    expect(error).toBeInstanceOf(ClientValidationError);
    expect((error as ClientValidationError).errors).toMatchObject([
      { path: "Orders", code: "NAV_STORE_WRITE" },
    ]);
    expect(fixture.net.calls).toEqual([]);
  });
});

describe("remove", () => {
  it("deletes by the key value or a key object: { deletedCount: 1 }", async () => {
    const { client, net } = customersV2([noToken(), empty(204), empty(204)]);
    expect(await client.remove("ALFKI")).toEqual({ deletedCount: 1 });
    // What atscript-ui's table hands over: the preferred id of the row.
    expect(await client.remove({ CustomerID: "ANATR" })).toEqual({ deletedCount: 1 });
    expect(log(net)).toEqual([
      `HEAD ${NORTHWIND_V2}/`,
      `DELETE ${NORTHWIND_V2}/Customers(CustomerID='ALFKI')`,
      `DELETE ${NORTHWIND_V2}/Customers(CustomerID='ANATR')`,
    ]);
    expect(net.calls[1]!.body).toBeUndefined();
    expect(net.calls[1]!.headers).not.toHaveProperty("if-match");
  });

  it("deletes by a composite key on v4", async () => {
    const fixture = northwindV4([noToken(), empty(204)]);
    const client = clientOf(fixture, "Order_Details", "Order_Detail");
    expect(await client.remove({ OrderID: 10248, ProductID: 11 })).toEqual({ deletedCount: 1 });
    expect(log(fixture.net)[1]).toBe(
      `DELETE ${NORTHWIND_V4}/Order_Details(OrderID=10248,ProductID=11)`,
    );
  });

  it("answers a missing entity with the 404 moost-db answers", async () => {
    const { client } = customersV2([noToken(), odataError(404, "Resource not found for segment")]);
    const error = (await rejection(() => client.remove("NOPE"))) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(404);
    expect(error.body).toEqual({ message: "Not found", statusCode: 404, code: "NOT_FOUND" });
  });

  it("refuses an id that is no key before any call", async () => {
    const fixture = northwindV2([]);
    const details = clientOf(fixture, "Order_Details", "Order_Detail");
    const scalar = (await rejection(() => details.remove(10248))) as ClientError;
    expect(scalar.body.code).toBe("INVALID_QUERY");
    const partial = (await rejection(() => details.remove({ OrderID: 10248 }))) as ClientError;
    expect(partial.errors[0]).toMatchObject({ path: "ProductID", code: "INVALID_KEY" });
    expect(fixture.net.calls).toEqual([]);
  });
});

/**
 * `preflight(data, mode)`: what insert ("insert"), update ("patch") and replace ("replace") check
 * and prepare before they send anything, run without sending. The writes run the same step, so a
 * payload that passes is the one the write sends, and one that fails fails the write alike.
 */
describe("preflight", () => {
  /** The errors a call rejects with, of the class it rejects with. */
  const refusal = async (run: () => Promise<unknown>) => {
    const error = (await rejection(run)) as ClientError;
    return { type: error.constructor, status: error.status, errors: error.errors };
  };

  it('"insert": answers the row as insert() sends it, the token left out, and sends nothing', async () => {
    const { client, net } = orders([
      token("T"),
      json({ d: orderWire("4500000009") }, { status: 201 }),
    ]);
    const draft = { CustomerId: "C1", Country: "DE", __etag: "mine" };
    const prepared = await client.preflight(draft as never, "insert");
    expect(prepared).toEqual({ CustomerId: "C1", Country: "DE" });
    expect(draft.__etag).toBe("mine");
    expect(net.calls).toEqual([]);
    await client.insert(draft as never);
    expect(bodyOf(net.calls[1])).toEqual(prepared);
    // An array, as insert() takes it.
    expect(await client.preflight([draft, { CustomerId: "C2" }] as never, "insert")).toEqual([
      { CustomerId: "C1", Country: "DE" },
      { CustomerId: "C2" },
    ]);
    expect(net.calls).toHaveLength(2);
  });

  it('"patch": normalized and translated as update() sends it, the key in the URL', async () => {
    const { client, net } = rapItems([token("T"), empty(204)]);
    const patch = { OrderNo: "d1", ItemNo: "0010", ScheduleNo: "001", Partner: "P1" };
    const prepared = await client.preflight(patch, "patch");
    expect(prepared).toEqual({ ...patch, OrderNo: "D1" });
    expect(net.calls).toEqual([]);
    await client.update(patch);
    expect(log(net)[1]).toBe(
      `PATCH ${RAP_ROOT}/order_items(OrderNo='D1',ItemNo='0010',ScheduleNo='001')`,
    );
    expect(bodyOf(net.calls[1])).toEqual({ Partner: prepared.Partner });

    const trip = tripPin([]);
    const people = clientOf(trip, "People", "Person");
    expect(
      await people.preflight(
        [{ UserName: "russellwhyte", Emails: { $replace: ["russell@example.com"] } }],
        "patch",
      ),
    ).toEqual([{ UserName: "russellwhyte", Emails: ["russell@example.com"] }]);
    expect(trip.net.calls).toEqual([]);
  });

  it('"patch" and "replace": the version token is not in the payload, update() sends it as If-Match', async () => {
    const etag = 'W/"read-by-the-form"';
    const { client, net } = orders([token("T"), empty(204)]);
    const row = { OrderId: "4500000001", Country: "FR" };
    expect(await client.preflight({ ...row, __etag: etag } as never, "patch")).toEqual(row);
    expect(await client.preflight({ ...row, $cas: { __etag: etag } } as never, "patch")).toEqual(
      row,
    );
    expect(
      await client.preflight({ ...row, CustomerId: "C1", __etag: etag } as never, "replace"),
    ).toEqual({ ...row, CustomerId: "C1" });
    expect(net.calls).toEqual([]);
    await client.update({ ...row, $cas: { __etag: etag } } as never);
    expect(net.calls[1]!.headers["if-match"]).toBe(etag);
    expect(bodyOf(net.calls[1])).toEqual({ Country: "FR" });
  });

  it('"replace": answers the whole row as replace() sends it', async () => {
    const { client, net } = customersV2([noToken(), empty(204)]);
    const row = { CustomerID: "ALFKI", CompanyName: "Alfreds", City: "Berlin" };
    const prepared = await client.preflight(row, "replace");
    expect(prepared).toEqual(row);
    expect(net.calls).toEqual([]);
    await client.replace(row);
    expect(bodyOf(net.calls[1])).toEqual(prepared);
  });

  it("throws what the write throws, with the same paths, one row or an array", async () => {
    const { client, net } = orders([]);
    const customers = customersV2([]);
    const details = clientOf(northwindV2([]), "Order_Details", "Order_Detail");
    const cases: [string, () => Promise<unknown>, () => Promise<unknown>, string[]][] = [
      [
        "an invalid insert",
        () => client.preflight({ CustomerId: "C1", Country: "GERMANY" }, "insert"),
        () => client.insert({ CustomerId: "C1", Country: "GERMANY" }),
        ["Country"],
      ],
      [
        "a required member left out of an insert",
        () => client.preflight([{ CustomerId: "C1" }, { Country: "DE" }], "insert"),
        () => client.insert([{ CustomerId: "C1" }, { Country: "DE" }]),
        ["[1].CustomerId"],
      ],
      [
        "an invalid patch",
        () => client.preflight([{ OrderId: "1" }, { OrderId: "2", Country: "GERMANY" }], "patch"),
        () => client.update([{ OrderId: "1" }, { OrderId: "2", Country: "GERMANY" }]),
        ["[1].Country"],
      ],
      [
        "a patch without the whole key",
        () => details.preflight([{ ProductID: 2, Quantity: 2 }], "patch"),
        () => details.update([{ ProductID: 2, Quantity: 2 }]),
        ["[0].OrderID"],
      ],
      [
        "a replace without a required member",
        () => customers.client.preflight({ CustomerID: "ALFKI", City: "Berlin" }, "replace"),
        () => customers.client.replace({ CustomerID: "ALFKI", City: "Berlin" }),
        ["CompanyName"],
      ],
      [
        "related entities in a replace",
        () =>
          customers.client.preflight({ CustomerID: "A", CompanyName: "A", Orders: [] }, "replace"),
        () => customers.client.replace({ CustomerID: "A", CompanyName: "A", Orders: [] }),
        ["Orders"],
      ],
      [
        "a field operator in a patch",
        () => customers.client.preflight({ CustomerID: "A", Fax: { $inc: 1 } } as never, "patch"),
        () => customers.client.update({ CustomerID: "A", Fax: { $inc: 1 } } as never),
        ["Fax"],
      ],
    ];
    for (const [label, preflight, write, paths] of cases) {
      const expected = await refusal(write);
      expect(await refusal(preflight), label).toEqual(expected);
      expect(
        expected.errors.map((entry) => entry.path),
        label,
      ).toEqual(paths);
    }
    expect(net.calls).toEqual([]);
    expect(customers.net.calls).toEqual([]);
  });

  it("refuses $cas where the write refuses it: on an insert, and on a set without a version token", async () => {
    const { client, net } = customersV2([]);
    const cases: [() => Promise<unknown>, () => Promise<unknown>, string, string][] = [
      [
        () =>
          client.preflight({ CustomerID: "A", City: "B", $cas: { version: 3 } } as never, "patch"),
        () => client.update({ CustomerID: "A", City: "B", $cas: { version: 3 } } as never),
        "$cas",
        "INVALID_QUERY",
      ],
      [
        () =>
          client.preflight(
            [{ CustomerID: "A", CompanyName: "A", $cas: { version: 1 } }] as never,
            "insert",
          ),
        () => client.insert([{ CustomerID: "A", CompanyName: "A", $cas: { version: 1 } }] as never),
        "[0].$cas",
        "UNEXPECTED_PROPERTY",
      ],
    ];
    for (const [preflight, write, path, code] of cases) {
      const error = (await rejection(preflight)) as ClientError;
      expect(error).toBeInstanceOf(ClientError);
      expect(error.status).toBe(400);
      expect(error.errors).toMatchObject([{ path, code }]);
      expect(await refusal(preflight)).toEqual(await refusal(write));
    }
    expect(net.calls).toEqual([]);
  });
});

/**
 * Writes are last-write-wins until a version token can travel with a row. Where the entity set
 * declares optimistic concurrency, the client reads the current ETag right before the write only
 * to satisfy the service's If-Match requirement.
 */
describe("version tokens: conflict detection when the caller carries the ETag", () => {
  const stale = 'W/"read-by-the-form"';
  const current = 'W/"changed-by-someone-else"';
  const precondition = (etag?: string) =>
    odataError(412, "Precondition failed", etag ? { headers: { etag } } : {});

  it("gives every row read its ETag as __etag, and never asks the service for it", async () => {
    const { client, net } = orders([
      json({ d: orderWire("4500000001") }),
      v2Rows([orderWire("4500000001"), { ...orderWire("4500000002"), __metadata: {} }], 2),
      v2Rows([orderWire("4500000001")], 1),
    ]);
    expect(await client.one("4500000001")).toMatchObject({ OrderId: "4500000001", __etag: ETAG });
    const page = await client.pages({ filter: { CustomerId: "C1" } }, 1, 10);
    expect(page.data.map((row: Record<string, unknown>) => row.__etag)).toEqual([ETAG, undefined]);
    const rows = await client.query({
      filter: { CustomerId: "C1" },
      controls: { $select: ["OrderId", "__etag"] },
    });
    expect(rows[0]).toMatchObject({ __etag: ETAG });
    expect(decodeURIComponent(net.calls[2]!.url)).toMatch(/\$select=OrderId$/);
    const meta = await client.meta();
    expect(meta.versionColumn).toBe("__etag");
    expect(servedMetadata(meta, "__etag")).toMatchObject({
      "db.column.version": true,
      "db.column.version.token": true,
    });
  });

  // atscript-db 0.1.197: as moost-db tells a mismatch from a missing row, the entity is read after
  // the 412; its current token is `currentVersion` (the ETag of the 412's answer before).
  it("sends the row's token as If-Match without a pre-read; a 412 is moost-db's VersionMismatchError", async () => {
    const { client, net } = orders([
      json({ d: orderWire("4500000001", stale) }),
      token("T"),
      precondition('W/"not-read"'),
      json({ d: orderWire("4500000001", current) }),
      precondition(),
      odataError(404, "Not found"),
    ]);
    const row = (await client.one("4500000001")) as Record<string, unknown>;

    const named = (await rejection(() =>
      client.update({ ...row, Country: "FR" } as never),
    )) as VersionMismatchError;
    expect(named).toBeInstanceOf(VersionMismatchError);
    expect(named.status).toBe(409);
    expect(named.currentVersion).toBe(current);
    // moost-db's body, but for `error: "Conflict"`, which Wooks adds to every HTTP error.
    expect(named.body).toEqual({
      message: "version_mismatch",
      statusCode: 409,
      code: "VERSION_MISMATCH",
      params: { currentVersion: current },
      kind: "version_mismatch",
      currentVersion: current,
    });
    // Gone by the time it is read: moost-db's 404.
    const gone = (await rejection(() =>
      client.update({ OrderId: "4500000001", Country: "FR", $cas: { __etag: stale } } as never),
    )) as ClientError;
    expect(gone).not.toBeInstanceOf(VersionMismatchError);
    expect(gone.body).toEqual({ message: "Not found", statusCode: 404, code: "NOT_FOUND" });

    expect(log(net).slice(1)).toEqual([
      `HEAD ${GATEWAY_ROOT}/`,
      `MERGE ${GATEWAY_ROOT}/OrderSet(OrderId='4500000001')`,
      `GET ${GATEWAY_ROOT}/OrderSet(OrderId='4500000001')`,
      `MERGE ${GATEWAY_ROOT}/OrderSet(OrderId='4500000001')`,
      `GET ${GATEWAY_ROOT}/OrderSet(OrderId='4500000001')`,
    ]);
    expect(net.calls[2]!.headers["if-match"]).toBe(stale);
    // Neither what the service maintains (or takes on create only) nor the token is sent.
    expect(bodyOf(net.calls[2])).toEqual({
      Country: "FR",
      Status: "",
      NetAmount: "1234.50",
      Currency: "EUR",
    });
  });

  // moost-db sums the rows of an array write with tokens: a row that matches nothing counts
  // { 0, 0 } (a VersionMismatchError at [i] before atscript-db 0.1.197).
  it("counts a row of an array whose token is stale or whose entity is gone as { 0, 0 }", async () => {
    const { client, net } = orders([
      token("T"),
      precondition(),
      empty(204),
      odataError(404, "Not found"),
    ]);
    const rows = ["4500000001", "4500000002", "4500000003"].map((OrderId) => ({
      OrderId,
      Country: "FR",
      __etag: stale,
    }));
    expect(await client.update(rows as never)).toEqual({ matchedCount: 1, modifiedCount: 1 });
    expect(log(net).filter((line) => line.startsWith("GET"))).toEqual([]);
  });

  it("writes with the current token, and the token moves", async () => {
    const { client, net } = orders([
      json({ d: orderWire("4500000001", stale) }),
      token("T"),
      empty(204),
      json({ d: orderWire("4500000001", current) }),
      empty(204),
    ]);
    const row = (await client.one("4500000001")) as Record<string, unknown>;
    expect(await client.replace({ ...row, Country: "FR" } as never)).toEqual({
      matchedCount: 1,
      modifiedCount: 1,
    });
    const next = (await client.one("4500000001")) as Record<string, unknown>;
    expect(next.__etag).toBe(current);
    await client.update({ OrderId: "4500000001", Country: "IT", __etag: next.__etag } as never);
    expect([net.calls[2]!.headers["if-match"], net.calls[4]!.headers["if-match"]]).toEqual([
      stale,
      current,
    ]);
  });

  it("answers a missing entity with 404, and compares the token of a write with nothing to send", async () => {
    const { client } = orders([
      token("T"),
      odataError(404, "Not found"),
      odataError(404, "Not found"),
      json({ d: orderWire("4500000001", current) }),
      json({ d: orderWire("4500000001", current) }),
    ]);
    const gone = (await rejection(() =>
      client.update({ OrderId: "4500000001", Country: "FR", __etag: stale } as never),
    )) as ClientError;
    expect([gone.status, gone.body.code]).toEqual([404, "NOT_FOUND"]);
    // Only read-only members: nothing is sent, the token is compared with the entity's.
    const old = (await rejection(() =>
      client.update({ OrderId: "4500000001", CustomerName: "x", __etag: stale } as never),
    )) as VersionMismatchError;
    expect(old.currentVersion).toBe(current);
    expect(
      await client.update({ OrderId: "4500000001", CustomerName: "x", __etag: current } as never),
    ).toEqual({ matchedCount: 1, modifiedCount: 0 });
  });

  it("refuses a $cas that differs from the row's token", async () => {
    const { client, net } = orders([]);
    const row = { OrderId: "1", Country: "FR", __etag: stale, $cas: { __etag: current } };
    const error = (await rejection(() => client.update(row as never))) as ClientError;
    const message = 'Ambiguous version: "__etag" and "$cas.__etag" differ';
    expect(error.body).toMatchObject({ statusCode: 400, code: "INVALID_QUERY", message });
    expect(error.errors).toEqual([{ path: "$cas", message, code: "INVALID_QUERY" }]);
    expect(net.calls).toEqual([]);
  });

  it("leaves the token out of an insert, and refuses $cas there", async () => {
    const { client, net } = orders([
      token("T"),
      json({ d: orderWire("4500000009", 'W/"1"') }, { status: 201 }),
    ]);
    const created = (await client.insert(
      { CustomerId: "C1", Country: "DE", __etag: "mine" } as never,
      { returning: true },
    )) as { insertedId: unknown; row: Record<string, unknown> };
    expect(created).toMatchObject({ insertedId: "4500000009", row: { __etag: 'W/"1"' } });
    expect(bodyOf(net.calls[1])).toEqual({ CustomerId: "C1", Country: "DE" });
    const cas = (await rejection(() =>
      client.insert({ CustomerId: "C1", $cas: { __etag: stale } } as never),
    )) as ClientError;
    expect(cas).toBeInstanceOf(ClientValidationError);
    expect(cas.errors).toMatchObject([{ path: "$cas", code: "UNEXPECTED_PROPERTY" }]);
  });
});

describe("If-Match where the service requires it (last write wins)", () => {
  it("overwrites a change made after the caller read the row", async () => {
    const before = 'W/"read-by-the-form"';
    const after = 'W/"changed-by-someone-else"';
    const { client, net } = orders([
      json({ d: orderWire("4500000001", before) }),
      // Someone else writes the order; then the form saves.
      json({ d: orderWire("4500000001", after) }),
      token("T"),
      empty(204),
    ]);
    const row = await client.one("4500000001");
    expect(row).toMatchObject({ OrderId: "4500000001" });
    expect(await client.update({ OrderId: "4500000001", Country: "FR" })).toEqual({
      matchedCount: 1,
      modifiedCount: 1,
    });
    // The ETag of the pre-read goes out, not the one the caller saw: no conflict is detected.
    expect(net.calls[3]!.headers["if-match"]).toBe(after);
  });

  it("reads the entity's ETag right before a v2 update and sends it as If-Match", async () => {
    // OrderSet declares ConcurrencyMode="Fixed" on ChangedAt.
    const { client, net } = orders([
      json({ d: orderWire("4500000001") }),
      token("T"),
      empty(204, { etag: 'W/"next"' }),
    ]);
    expect(await client.update({ OrderId: "4500000001", Country: "FR" })).toEqual({
      matchedCount: 1,
      modifiedCount: 1,
    });
    expect(log(net)).toEqual([
      `GET ${GATEWAY_ROOT}/OrderSet(OrderId='4500000001')`,
      `HEAD ${GATEWAY_ROOT}/`,
      `MERGE ${GATEWAY_ROOT}/OrderSet(OrderId='4500000001')`,
    ]);
    expect(net.calls[2]!.headers["if-match"]).toBe(ETAG);
    expect(bodyOf(net.calls[2])).toEqual({ Country: "FR" });
  });

  it("does so for a replace, whose read-only members the engine leaves out", async () => {
    const { client, net } = orders([json({ d: orderWire("4500000001") }), token("T"), empty(204)]);
    await client.replace({ OrderId: "4500000001", CustomerId: "C1", Country: "FR" });
    expect(log(net)[2]).toBe(`PUT ${GATEWAY_ROOT}/OrderSet(OrderId='4500000001')`);
    expect(net.calls[2]!.headers["if-match"]).toBe(ETAG);
    // OrderId is computed, CustomerId can be set on create only.
    expect(bodyOf(net.calls[2])).toEqual({ Country: "FR" });
  });

  it("takes a replace without a create-only property: nothing demands it", async () => {
    const { client, net } = orders([json({ d: orderWire("4500000001") }), token("T"), empty(204)]);
    // CustomerId is non-nullable and set on create only (`@db.writable.create`).
    await client.replace({ OrderId: "4500000001", Country: "FR" });
    expect(log(net)[2]).toBe(`PUT ${GATEWAY_ROOT}/OrderSet(OrderId='4500000001')`);
    expect(bodyOf(net.calls[2])).toEqual({ Country: "FR" });
  });

  it("reads nothing first and sends no If-Match on an SAP set with an empty OptimisticConcurrency", async () => {
    // RAP and Gateway declare the empty list on sets whose entities carry no ETag.
    const { client, net } = rapItems([token("T"), empty(204)]);
    expect((await client.meta()).versionColumn).toBeUndefined();
    await client.update({ OrderNo: "D1", ItemNo: "0010", ScheduleNo: "001", Partner: "P1" });
    expect(log(net)).toEqual([
      `HEAD ${RAP_ROOT}/`,
      `PATCH ${RAP_ROOT}/order_items(OrderNo='D1',ItemNo='0010',ScheduleNo='001')`,
    ]);
    expect(net.calls[1]!.headers["if-match"]).toBeUndefined();
    expect(bodyOf(net.calls[1])).toEqual({ Partner: "P1" });
  });

  it("takes an empty OptimisticConcurrency the model keeps for what it says: ETags are in use (v4)", async () => {
    // As the parser keeps it for CAP and other services that are not SAP's.
    const { client, net } = rapItems(
      [
        json({ "@odata.etag": 'W/"20240131"', OrderNo: "D1", ItemNo: "0010", ScheduleNo: "001" }),
        token("T"),
        empty(204),
      ],
      true,
    );
    await client.update({ OrderNo: "D1", ItemNo: "0010", ScheduleNo: "001", Partner: "P1" });
    expect(log(net)).toEqual([
      `GET ${RAP_ROOT}/order_items(OrderNo='D1',ItemNo='0010',ScheduleNo='001')`,
      `HEAD ${RAP_ROOT}/`,
      `PATCH ${RAP_ROOT}/order_items(OrderNo='D1',ItemNo='0010',ScheduleNo='001')`,
    ]);
    expect(net.calls[2]!.headers["if-match"]).toBe('W/"20240131"');
    expect(bodyOf(net.calls[2])).toEqual({ Partner: "P1" });
  });

  it("reads the ETag before a delete (v4, a set naming its ETag property)", async () => {
    const trip = tripPin([
      json({ "@odata.etag": 'W/"7"', AirlineCode: "AA", Name: "American Airlines" }),
      noToken(),
      empty(204),
    ]);
    const client = clientOf(trip, "Airlines", "Airline");
    expect(await client.remove("AA")).toEqual({ deletedCount: 1 });
    expect(log(trip.net)).toEqual([
      `GET ${TRIPPIN}/Airlines(AirlineCode='AA')`,
      `HEAD ${TRIPPIN}/`,
      `DELETE ${TRIPPIN}/Airlines(AirlineCode='AA')`,
    ]);
    expect(trip.net.calls[2]!.headers["if-match"]).toBe('W/"7"');
  });

  it("writes nothing when the ETag read finds no entity", async () => {
    const { client, net } = orders([odataError(404, "Not found"), odataError(404, "Not found")]);
    expect(await client.update({ OrderId: "4500000009", Country: "FR" })).toEqual({
      matchedCount: 0,
      modifiedCount: 0,
    });
    const trip = tripPin([odataError(404, "Not found", { v4: true })]);
    const airlines = clientOf(trip, "Airlines", "Airline");
    const error = (await rejection(() => airlines.remove("XX"))) as ClientError;
    expect(error.status).toBe(404);
    expect(error.body.code).toBe("NOT_FOUND");
    expect(trip.net.calls).toHaveLength(1);
    expect(net.calls).toHaveLength(1);
  });

  it("answers an update whose members are all read-only with { 1, 0 } and sends nothing", async () => {
    const { client, net } = orders([json({ d: orderWire("4500000001") })]);
    expect(await client.update({ OrderId: "4500000001", CustomerName: "x", ChangedAt: 1 })).toEqual(
      {
        matchedCount: 1,
        modifiedCount: 0,
      },
    );
    expect(log(net)).toEqual([`GET ${GATEWAY_ROOT}/OrderSet(OrderId='4500000001')`]);
  });

  it("sends If-Match: * when the entity comes without an ETag: the set wants one", async () => {
    const plain = orderWire("4500000001");
    plain.__metadata = {
      uri: `${GATEWAY_ROOT}/OrderSet('4500000001')`,
      type: "ZDEMO_ORDERS_SRV.Order",
    };
    const { client, net } = orders([json({ d: plain }), token("T"), empty(204)]);
    await client.update({ OrderId: "4500000001", Country: "FR" });
    expect(net.calls[2]!.headers["if-match"]).toBe("*");
  });

  it("matches nothing on a 412 to If-Match: * when one more read finds the entity gone; a TransportError when it is there", async () => {
    const plain = orderWire("4500000001");
    plain.__metadata = {
      uri: `${GATEWAY_ROOT}/OrderSet('4500000001')`,
      type: "ZDEMO_ORDERS_SRV.Order",
    };
    const { client, net } = orders([
      json({ d: plain }),
      token("T"),
      odataError(412, "Precondition failed"),
      odataError(404, "Not found"),
      json({ d: plain }),
      odataError(412, "Precondition failed"),
      json({ d: plain }),
    ]);
    expect(await client.update({ OrderId: "4500000001", Country: "FR" })).toEqual({
      matchedCount: 0,
      modifiedCount: 0,
    });
    // Still there: the service does not take `*`, which no retry changes.
    const refused = (await rejection(() =>
      client.update({ OrderId: "4500000001", Country: "FR" }),
    )) as TransportError;
    expect(refused).toBeInstanceOf(TransportError);
    expect(refused.message).toMatch(
      /^MERGE .*OrderSet\(OrderId='4500000001'\): The service answered If-Match: \* with 412 although/,
    );
    expect(net.calls.map((call) => [call.method, call.headers["if-match"]])).toEqual([
      ["GET", undefined],
      ["HEAD", undefined],
      ["MERGE", "*"],
      ["GET", undefined],
      ["GET", undefined],
      ["MERGE", "*"],
      ["GET", undefined],
    ]);
  });

  // atscript-db 0.1.197, as a Moost server writes: the ETag is read again after a 412, three
  // attempts in all (a VersionMismatchError without `currentVersion` at once before).
  it("reads the ETag again and writes again after a 412 (a change between the pre-read and the write)", async () => {
    const { client, net } = orders([
      json({ d: orderWire("4500000001", 'W/"1"') }),
      token("T"),
      odataError(412, "Precondition failed", { code: "/IWBEP/CM_MGW_RT/061" }),
      json({ d: orderWire("4500000001", 'W/"2"') }),
      empty(204),
    ]);
    expect(await client.update({ OrderId: "4500000001", Country: "FR" })).toEqual({
      matchedCount: 1,
      modifiedCount: 1,
    });
    expect(
      net.calls.filter((call) => call.method === "MERGE").map((call) => call.headers["if-match"]),
    ).toEqual(['W/"1"', 'W/"2"']);
  });

  it("answers moost-db's 503 SERIALIZATION_FAILURE when the entity changed before each of three attempts", async () => {
    const race = () => [
      json({ d: orderWire("4500000001") }),
      odataError(412, "Precondition failed", { code: "/IWBEP/CM_MGW_RT/061" }),
    ];
    const { client, net } = orders([race()[0]!, token("T"), race()[1]!, ...race(), ...race()]);
    const error = (await rejection(() =>
      client.update({ OrderId: "4500000001", Country: "FR" }),
    )) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error).not.toBeInstanceOf(VersionMismatchError);
    const message =
      'The entity of "OrderSet" changed after its ETag was read; nothing was written, try again';
    expect(error.status).toBe(503);
    expect(error.body).toEqual({
      message,
      statusCode: 503,
      code: "SERIALIZATION_FAILURE",
      errors: [{ path: "", message }],
    });
    expect(net.calls.filter((call) => call.method === "MERGE")).toHaveLength(3);
  });

  it("does the same for a delete", async () => {
    const etag = (n: number) => json({ "@odata.etag": `W/"${n}"`, AirlineCode: "AA" });
    const changed = () => odataError(412, "Precondition failed", { v4: true });
    const trip = tripPin([etag(1), noToken(), changed(), etag(2), changed(), etag(3), changed()]);
    const error = (await rejection(() =>
      clientOf(trip, "Airlines", "Airline").remove("AA"),
    )) as ClientError;
    expect(error.status).toBe(503);
    expect(error.body.code).toBe("SERIALIZATION_FAILURE");
    expect(trip.net.calls.filter((call) => call.method === "DELETE")).toHaveLength(3);
  });

  it("sends a write that carries no If-Match once: a 412 to it is the service's, no change and no retry", async () => {
    const { client, net } = customersV2([noToken(), odataError(412, "Precondition failed")]);
    const error = (await rejection(() =>
      client.update({ CustomerID: "ALFKI", City: "X" }),
    )) as ClientError;
    expect(error).not.toBeInstanceOf(VersionMismatchError);
    expect(error.status).toBe(412);
    expect(error.body.message).toBe("Precondition failed");
    expect(net.calls.map((call) => [call.method, call.headers["if-match"]])).toEqual([
      ["HEAD", undefined],
      ["MERGE", undefined],
    ]);
  });

  it("leaves a 428 of a set that declares no concurrency to the caller", async () => {
    const { client } = customersV2([noToken(), odataError(428, "Precondition required")]);
    const error = (await rejection(() =>
      client.update({ CustomerID: "ALFKI", City: "X" }),
    )) as ClientError;
    expect(error).not.toBeInstanceOf(VersionMismatchError);
    expect(error.status).toBe(428);
  });
});

describe("what the entity set does not allow", () => {
  const writes: [string, (client: ODataClient) => Promise<unknown>][] = [
    ["insert", (client) => client.insert({})],
    ["update", (client) => client.update({})],
    ["replace", (client) => client.replace({})],
    ["remove", (client) => client.remove("X")],
    ["preflight insert", (client) => client.preflight({}, "insert")],
    ["preflight patch", (client) => client.preflight({}, "patch")],
    ["preflight replace", (client) => client.preflight({}, "replace")],
  ];

  // Each refusal of `writeRefusal` (`NOT_INSERTABLE`, …): what a Moost server answers for it.
  const sets: [label: string, make: () => Fixture & { client: ODataClient }, set: string][] = [
    [
      "a Gateway set that allows nothing",
      () => {
        const gw = gateway();
        return { ...gw, client: clientOf(gw, "CustomerSet", "Customer") };
      },
      "CustomerSet",
    ],
    [
      "a set reached only through a navigation",
      () => {
        const gw = gateway();
        return { ...gw, client: clientOf(gw, "OrderItemSet", "OrderItem") };
      },
      "OrderItemSet",
    ],
    [
      "a draft-enabled v4 set",
      () => {
        const fx = fixture(model("v4-features-synthetic.xml"), "/odata/v4/features");
        return { ...fx, client: clientOf(fx, "Orders", "Order") };
      },
      "Orders",
    ],
    [
      "the parameters of a parameterized view",
      () => {
        // As v2 `sap:semantics="parameters"` marks the entity type of a set that otherwise takes
        // creates and updates.
        const gw = gateway();
        gw.model.entityTypes["ZDEMO_ORDERS_SRV.Order"]!.parameters = true;
        return { ...gw, client: clientOf(gw, "OrderSet", "Order") };
      },
      "OrderSet",
    ],
    [
      "a RAP set with insert, update and delete restrictions",
      () => {
        const rap = fixture(model("sap-v4.xml"), RAP_ROOT);
        return { ...rap, client: clientOf(rap, "order_items", "order_itemsType") };
      },
      "order_items",
    ],
  ];

  it.each(sets)(
    "%s: every refused write is a 400 NOT_SUPPORTED, as a Moost server answers it, no call",
    async (_, make, set) => {
      const { client, net } = make();
      for (const [operation, run] of writes) {
        const error = (await rejection(() => run(client))) as ClientError;
        expect(error, operation).toBeInstanceOf(ClientError);
        expect(error.status, operation).toBe(400);
        expect(error.body.code, operation).toBe("NOT_SUPPORTED");
        expect(error.message, operation).toMatch(new RegExp(`^${set} `));
        expect(error.errors, operation).toEqual([
          { path: "", message: error.message, code: "NOT_SUPPORTED" },
        ]);
      }
      expect(net.calls).toEqual([]);
      // The metadata offers none of them.
      const crud = (await client.meta()).crud;
      expect(Object.keys(crud).filter((name) => writes.some(([op]) => op === name))).toEqual([]);
    },
  );

  it("refuses only what the set does not allow: a Gateway order cannot be deleted", async () => {
    const { client } = orders([]);
    const error = (await rejection(() => client.remove("4500000001"))) as ClientError;
    expect(error.status).toBe(400);
    expect(error.body).toEqual({
      message: "OrderSet does not allow deleting entities",
      statusCode: 400,
      code: "NOT_SUPPORTED",
      errors: [{ path: "", message: error.message, code: "NOT_SUPPORTED" }],
    });
    expect(Object.keys((await client.meta()).crud)).toEqual([
      "query",
      "one",
      "pages",
      "insert",
      "update",
      "replace",
    ]);
  });
});

describe("errors of a write", () => {
  it("maps a refusal by the entity set to 400 NOT_SUPPORTED, every other engine write error to 400 INVALID_QUERY", () => {
    const capability = toClientError(
      new ODataWriteError("NOT_UPDATABLE", "OrderSet does not allow changing entities", {
        path: "OrderSet",
      }),
    ) as ClientError;
    expect(capability.status).toBe(400);
    expect(capability.body.code).toBe("NOT_SUPPORTED");
    expect(capability.errors).toEqual([
      { path: "", message: capability.message, code: "NOT_SUPPORTED" },
    ]);
    const payload = toClientError(
      new ODataWriteError("INVALID_VALUE", "Items.0.Quantity: not a number", {
        path: "Items.0.Quantity",
      }),
    ) as ClientError;
    expect(payload.status).toBe(400);
    expect(payload.body.code).toBe("INVALID_QUERY");
    expect(payload.errors).toEqual([
      { path: "Items.0.Quantity", message: payload.message, code: "INVALID_VALUE" },
    ]);
  });

  it("maps the target of a v4 error and its details to field paths", async () => {
    const trip = tripPin([
      noToken(),
      odataError(400, "The person is invalid", {
        v4: true,
        code: "E1",
        details: [
          { code: "E2", message: "Unknown city", target: "HomeAddress/City/Name" },
          { code: "E3", message: "Too old", target: "Age" },
        ],
      }),
    ]);
    const error = (await rejection(() =>
      clientOf(trip, "People", "Person").update({ UserName: "russellwhyte", Age: "300" }),
    )) as ClientError;
    expect(error.status).toBe(400);
    expect(error.errors).toEqual([
      { path: "", message: "The person is invalid", code: "E1" },
      { path: "HomeAddress.City.Name", message: "Unknown city", code: "E2" },
      { path: "Age", message: "Too old", code: "E3" },
    ]);
  });

  // CAP v4 sends the summary without a target, its v2 adapter with the
  // pseudo target `/#TRANSIENT#`; both list the messages of the fields as details. The summary,
  // which names no field, is listed once at "" with the service's code, alike on v2 and v4.
  it.each([
    ["v4", undefined],
    ["v2", "/#TRANSIENT#"],
  ])(
    'lists the fields of two messages, and the summary at "" with its code (%s)',
    async (_version, target) => {
      const trip = tripPin([
        noToken(),
        json(
          {
            error: {
              code: "MULTIPLE_ERRORS",
              message: "Multiple errors occurred, see details below.",
              ...(target ? { target } : {}),
              details: [
                { code: "400", message: "This age is not allowed", target: "Age" },
                { code: "400", message: "This name is not allowed", target: "FirstName" },
              ],
            },
          },
          { status: 400 },
        ),
      ]);
      const error = (await rejection(() =>
        clientOf(trip, "People", "Person").update({ UserName: "russellwhyte", Age: "300" }),
      )) as ClientError;
      expect(error.message).toBe("Multiple errors occurred, see details below.");
      expect(error.errors.map((entry) => [entry.path, entry.code])).toEqual([
        ["", "MULTIPLE_ERRORS"],
        ["Age", "400"],
        ["FirstName", "400"],
      ]);
    },
  );

  it.each([
    ["v4", undefined],
    ["v2", "/#TRANSIENT#"],
  ])('lists a conflict that names no field at "" with its code (%s)', async (_version, target) => {
    const trip = tripPin([
      noToken(),
      json(
        { error: { code: "409", message: "The person is locked", ...(target ? { target } : {}) } },
        { status: 409 },
      ),
    ]);
    const error = (await rejection(() =>
      clientOf(trip, "People", "Person").update({ UserName: "russellwhyte", Age: "30" }),
    )) as ClientError;
    expect(error.status).toBe(409);
    expect(error.body.code).toBe("CONFLICT");
    expect(error.message).toBe("The person is locked");
    expect(error.errors).toEqual([{ path: "", message: "The person is locked", code: "409" }]);
  });

  it("names the row of an array write that the service refused", async () => {
    const { client } = customersV2([
      noToken(),
      empty(204),
      odataError(400, "Invalid city", {
        details: [{ code: "C1", message: "Invalid city", target: "City", severity: "error" }],
      }),
    ]);
    const error = (await rejection(() =>
      client.update([
        { CustomerID: "ALFKI", City: "Berlin" },
        { CustomerID: "ANATR", City: "?" },
      ]),
    )) as ClientError;
    expect(error.errors).toEqual([{ path: "[1].City", message: "Invalid city", code: "C1" }]);
  });

  it.each(["update", "replace"] as const)(
    "keeps the engine's error as the cause of the row's error of an array %s, out of its body",
    async (mode) => {
      const { client } = customersV2([
        noToken(),
        empty(204),
        odataError(400, "Invalid city", {
          details: [{ code: "C1", message: "Invalid city", target: "City", severity: "error" }],
        }),
      ]);
      const error = (await rejection(() =>
        client[mode]([
          { CustomerID: "ALFKI", CompanyName: "A", City: "Berlin" },
          { CustomerID: "ANATR", CompanyName: "B", City: "?" },
        ]),
      )) as ClientError;
      expect(error.errors).toEqual([{ path: "[1].City", message: "Invalid city", code: "C1" }]);
      expect(error.cause).toBeInstanceOf(ODataError);
      expect(error.cause).toMatchObject({ status: 400, message: "Invalid city" });
      expect(Object.keys(error)).not.toContain("cause");
    },
  );

  it("gives a network failure as a TransportError: the write may have happened", async () => {
    const { client } = customersV2([noToken(), new TypeError("fetch failed")]);
    const error = (await rejection(() =>
      client.insert({ CustomerID: "X", CompanyName: "X" }),
    )) as TransportError;
    expect(error).toBeInstanceOf(TransportError);
    expect(error.method).toBe("POST");
    expect(error.url).toBe(`${NORTHWIND_V2}/Customers`);
  });

  it("reads a login page answered to a write as 401", async () => {
    const { client } = customersV2([
      noToken(),
      text("<!DOCTYPE html><html><head><title>Logon</title></head></html>", "text/html"),
    ]);
    const error = (await rejection(() =>
      client.insert({ CustomerID: "X", CompanyName: "X" }),
    )) as ClientError;
    expect(error.status).toBe(401);
    expect(error.body.code).toBe("UNEXPECTED_CONTENT");
  });
});

describe("sessions and the CSRF token", () => {
  it("fetches the token once for all clients of a service, a per-call locale notwithstanding", async () => {
    const gw = gateway([
      token("TOKEN-1"),
      json({ d: orderWire("4500000007") }, { status: 201 }),
      json({ d: orderWire("4500000008") }, { status: 201 }),
      empty(204),
    ]);
    const first = clientOf(gw, "OrderSet", "Order", { locale: "de" });
    const second = clientOf(gw, "OrderSet", "Order", { locale: () => "fr" });
    await first.insert({ CustomerId: "C1" });
    await second.insert({ CustomerId: "C2" });
    expect(log(gw.net)).toEqual([
      `HEAD ${GATEWAY_ROOT}/`,
      `POST ${GATEWAY_ROOT}/OrderSet`,
      `POST ${GATEWAY_ROOT}/OrderSet`,
    ]);
    expect(gw.net.calls[1]!.headers).toMatchObject({
      "x-csrf-token": "TOKEN-1",
      "accept-language": "de",
    });
    expect(gw.net.calls[2]!.headers).toMatchObject({
      "x-csrf-token": "TOKEN-1",
      "accept-language": "fr",
    });
  });

  it("shares the token between the clients a factory creates", async () => {
    const gw = gateway(
      [
        token("TOKEN-1"),
        json({ d: orderWire("4500000007") }, { status: 201 }),
        json({ d: orderWire("4500000008") }, { status: 201 }),
      ],
      "orders",
    );
    const factory = createODataClientFactory({
      services: [{ name: "orders", service: gw.service, types: gw.types }],
    });
    await factory("/odata/orders/OrderSet", { locale: "de" }).insert({ CustomerId: "C1" });
    await factory("/odata/orders/OrderSet", { locale: "de" }).insert({ CustomerId: "C2" });
    expect(gw.net.calls.filter((call) => call.method === "HEAD")).toHaveLength(1);
  });

  it("uses the session the call defaults name", async () => {
    const session = createSession();
    const { client } = orders(
      [token("TOKEN-S"), json({ d: orderWire("4500000007") }, { status: 201 })],
      { call: { session } },
    );
    await client.insert({ CustomerId: "C1" });
    expect(session.csrf[GATEWAY_ROOT]?.token).toBe("TOKEN-S");
  });

  it.each(["a client", "a fixed registration"] as const)(
    "uses the session the service was created with, its CSRF token and cookies (%s)",
    async (through) => {
      const session = createSession();
      // Root-relative service root: its cookies are kept under "".
      session.cookies[""] = { sid: "S-1" };
      session.csrf[GATEWAY_ROOT] = { token: "TOKEN-S", fetchedAt: Date.now() };
      const gw = fixture(
        gatewayModel(),
        GATEWAY_ROOT,
        [json({ d: orderWire("4500000007") }, { status: 201 })],
        { session },
        "orders",
      );
      const client =
        through === "a client"
          ? clientOf(gw, "OrderSet", "Order")
          : createODataClientFactory({
              services: [{ name: "orders", service: gw.service, types: gw.types }],
            })("/odata/orders/OrderSet");
      await client.insert({ CustomerId: "C1" });
      // The session's token is sent: none is fetched.
      expect(log(gw.net)).toEqual([`POST ${GATEWAY_ROOT}/OrderSet`]);
      expect(gw.net.calls[0]!.headers).toMatchObject({
        "x-csrf-token": "TOKEN-S",
        cookie: "sid=S-1",
      });
    },
  );

  describe("of a service whose headers are a function, which may act for a user per call", () => {
    const user = new AsyncLocalStorage<string>();
    /** A factory over a service answering each user a cookie of their own. */
    const factoryOf = (options: { session?: ODataSession } = {}) => {
      const calls: { url: string; user?: string; cookie?: string }[] = [];
      const fetch: ODataFetch = async (url, init) => {
        const headers = init.headers as Record<string, string>;
        if (url.endsWith("$metadata")) {
          return text(fixtureXml("gateway-v2-synthetic.xml"), "application/xml");
        }
        calls.push({ url, user: headers["X-User"], cookie: headers.Cookie });
        return json(
          { d: { results: [] } },
          { headers: { "set-cookie": `ticket=${headers["X-User"]}; path=/` } },
        );
      };
      const headers = () => ({ "X-User": user.getStore() ?? "nobody" });
      const odata = createODataClientFactory({
        services: [{ name: "orders", baseUrl: GATEWAY_ROOT, fetch, headers, ...options }],
      });
      const read = (name: string) =>
        user.run(name, () => odata("/odata/orders/CustomerSet").query());
      return { calls, odata, read };
    };

    it("shares nothing between the calls on a server", async () => {
      const { calls, odata, read } = factoryOf();
      await odata.connect();
      await Promise.all([read("alice"), read("bob")]);
      await read("bob");
      expect(calls.map((call) => [call.user, call.cookie])).toEqual([
        ["alice", undefined],
        ["bob", undefined],
        ["bob", undefined],
      ]);
      // A plain read each: no pass of two users is one $batch.
      expect(calls.every((call) => call.url.includes("/CustomerSet?"))).toBe(true);
    });

    it("uses the session it is given, and shares one in a browser", async () => {
      const given = factoryOf({ session: createSession() });
      await given.read("alice");
      await given.read("alice");
      expect(given.calls[1]!.cookie).toBe("ticket=alice");

      vi.stubGlobal("document", {});
      const inBrowser = factoryOf();
      await inBrowser.read("alice");
      await inBrowser.read("alice");
      vi.unstubAllGlobals();
      expect(inBrowser.calls[1]!.cookie).toBe("ticket=alice");
    });
  });

  describe("of clients whose call headers hold credentials, over one engine", () => {
    /** An engine answering each caller a cookie of their own, and a client per caller. */
    const engine = (options: { session?: ODataSession } = {}) => {
      const calls: { method: string; user?: string; cookie?: string; token?: string }[] = [];
      const fetch: ODataFetch = async (_url, init) => {
        const headers = init.headers as Record<string, string>;
        const user = headers.Authorization;
        calls.push({
          method: init.method ?? "GET",
          user,
          cookie: headers.Cookie,
          token: headers["X-CSRF-Token"],
        });
        const answer = { "set-cookie": `ticket=${user}; path=/`, "x-csrf-token": `T-${user}` };
        return init.method === "POST"
          ? json({ d: orderWire("4500000007") }, { status: 201, headers: answer })
          : json({ d: { results: [] } }, { headers: answer });
      };
      const gw = gatewayModel();
      const service = createODataService({ baseUrl: GATEWAY_ROOT, model: gw, fetch, ...options });
      const type = buildServiceTypes(gw, { service: "orders" }).types.Order!;
      const as = (headers?: Record<string, string>) =>
        new ODataClient({ service, entitySet: "OrderSet", type, call: { headers } });
      return { calls, as };
    };

    it("shares neither cookies nor token between them on a server", async () => {
      const { calls, as } = engine();
      // A client without credentials has the shared session; the others do not join it.
      await as({ "Accept-Language": "de", traceparent: "00-1" }).query();
      await as({ "accept-language": "de" }).query();
      expect(calls[1]!.cookie).toBe("ticket=undefined");
      calls.length = 0;

      for (const user of ["alice", "bob", "alice"]) {
        await as({ Authorization: user }).query();
        await as({ Authorization: user }).insert({ CustomerId: "C1" });
      }
      for (const call of calls) {
        expect([undefined, `ticket=${call.user}`]).toContain(call.cookie);
        if (call.method === "POST") expect(call.token).toBe(`T-${call.user}`);
      }
      expect(calls.filter((call) => call.method === "POST")).toHaveLength(3);
    });

    it("uses the service's session, and shares one in a browser", async () => {
      const given = engine({ session: createSession() });
      await given.as({ Authorization: "alice" }).query();
      await given.as({ Authorization: "alice" }).query();
      expect(given.calls[1]!.cookie).toBe("ticket=alice");

      vi.stubGlobal("document", {});
      const inBrowser = engine();
      await inBrowser.as({ Authorization: "alice" }).query();
      await inBrowser.as({ Authorization: "alice" }).query();
      vi.unstubAllGlobals();
      expect(inBrowser.calls[1]!.cookie).toBe("ticket=alice");
    });

    it("sends no pass of a factory with such headers as one $batch, unless it has a session", async () => {
      const urls = async (call: { headers: Record<string, string>; session?: ODataSession }) => {
        const sent: string[] = [];
        const fetch: ODataFetch = async (url) => {
          if (url.endsWith("$metadata")) {
            return text(fixtureXml("gateway-v2-synthetic.xml"), "application/xml");
          }
          sent.push(url);
          return json({ d: { results: [] } });
        };
        const odata = createODataClientFactory({
          services: [{ name: "orders", baseUrl: GATEWAY_ROOT, fetch }],
          call,
        });
        await odata.connect();
        const read = () => odata("/odata/orders/CustomerSet").query();
        await Promise.allSettled([read(), read()]);
        return sent;
      };
      const headers = { Authorization: "alice" };
      const batch = `${GATEWAY_ROOT}/$batch`;
      expect((await urls({ headers })).every((url) => url.includes("/CustomerSet?"))).toBe(true);
      expect(await urls({ headers, session: createSession() })).toContain(batch);
      expect(await urls({ headers: { "Accept-Language": "de" } })).toContain(batch);
    });
  });

  it("uses the session a service was connected with", async () => {
    const session = createSession();
    const net = scriptedFetch(
      text(fixtureXml("gateway-v2-synthetic.xml"), "application/xml"),
      token("TOKEN-C"),
      json({ d: orderWire("4500000007") }, { status: 201 }),
    );
    const factory = createODataClientFactory({
      services: [{ name: "orders", baseUrl: GATEWAY_ROOT, fetch: net.fetch, session }],
    });
    await factory("/odata/orders/OrderSet").insert({ CustomerId: "C1" });
    expect(session.csrf[GATEWAY_ROOT]?.token).toBe("TOKEN-C");
  });
});

describe("what a write says of complex values, write-only and ignored fields", () => {
  /** TripPin's people, `annotate` marking fields by path, and an app field the service lacks. */
  function people(
    annotate: Record<string, [key: string, value: unknown]>,
    script: Reply[] = [empty()],
  ) {
    const service = fixture(model("TripPinRESTierService.xml"), TRIPPIN, script, { csrf: false });
    const type = service.types.Person!;
    for (const [path, [key, value]] of Object.entries(annotate)) {
      let props = (type.type as TAtscriptTypeObject).props;
      const segments = path.split(".");
      const last = segments.pop()!;
      for (const segment of segments) {
        props = (props.get(segment)!.type as TAtscriptTypeObject).props;
      }
      let node = props.get(last);
      if (!node) props.set(last, (node = defineAnnotatedType().designType("string").$type));
      node.optional = true;
      (node.metadata as Map<string, unknown>).set(key, value);
    }
    return { ...service, client: clientOf(service, "People", "Person") };
  }
  const sentBody = (net: Fixture["net"]) => {
    const { "@odata.type": _type, ...body } = bodyOf(net.calls.at(-1)) as Record<string, unknown>;
    return body;
  };

  it("empties what a complex value leaves out, as a Moost server does", async () => {
    const { client, net } = people({}, [empty(), empty()]);
    const patch = { UserName: "r", HomeAddress: { City: { Name: "Boise", Region: undefined } } };
    const whole = {
      HomeAddress: { Address: null, City: { Name: "Boise", CountryRegion: null, Region: null } },
    };
    await client.update(patch);
    expect(sentBody(net)).toEqual(whole);
    expect(await client.preflight(patch, "patch")).toEqual({ UserName: "r", ...whole });
    // A replace resets it by leaving it out.
    await client.replace({ ...PERSON, HomeAddress: { City: { Name: "Boise" } } });
    expect(sentBody(net)).toMatchObject({ HomeAddress: { City: { Name: "Boise" } } });
    expect(sentBody(net).HomeAddress).not.toHaveProperty("Address");
  });

  it("keeps a write-only member it leaves out, and every member of a merged value", async () => {
    const sealed = people({ "HomeAddress.City.Region": ["db.writeOnly", true] });
    await sealed.client.update({ UserName: "r", HomeAddress: { City: { Name: "Boise" } } });
    expect(sentBody(sealed.net)).toEqual({
      HomeAddress: { Address: null, City: { Name: "Boise", CountryRegion: null } },
    });
    const merged = people({ HomeAddress: ["db.patch.strategy", "merge"] });
    await merged.client.update({ UserName: "r", HomeAddress: { Address: "Main St" } });
    expect(sentBody(merged.net)).toEqual({ HomeAddress: { Address: "Main St" } });
  });

  it("sends an empty collection for a cleared one", async () => {
    const { client, net } = people({ Emails: ["ui.label", "Emails"] });
    await client.update({ UserName: "r", Emails: null });
    expect(sentBody(net)).toEqual({ Emails: [] });
  });

  it("drops an ignored field from every write, flat and nested, and from preflight's payload", async () => {
    const { client, net } = people(
      {
        note: ["db.ignore", true],
        "HomeAddress.hint": ["db.ignore", true],
        "HomeAddress.City": ["db.ignore", true],
      },
      [empty(), empty(), empty(), empty()],
    );
    const HomeAddress = { Address: "A", hint: "h", City: { Name: "Boise" } };
    const row = { ...PERSON, note: "n", HomeAddress, AddressInfo: [{ Address: "B", hint: "h" }] };
    const stored = { ...PERSON, HomeAddress: { Address: "A" }, AddressInfo: [{ Address: "B" }] };
    await client.insert(row);
    expect(sentBody(net)).toEqual(stored);
    await client.replace(row);
    expect(sentBody(net)).toEqual(stored);
    await client.update({ UserName: "r", note: "n", HomeAddress });
    expect(sentBody(net)).toEqual({ HomeAddress: { Address: "A" } });
    await client.update([{ UserName: "r", FirstName: "S", note: "n" }]);
    expect(sentBody(net)).toEqual({ FirstName: "S" });
    expect(await client.preflight([row], "insert")).toEqual([stored]);
    expect(await client.preflight(row, "replace")).toEqual(stored);
    expect(row).toMatchObject({ note: "n", HomeAddress: { hint: "h" } });
  });

  it("drops it from each row of an array insert", async () => {
    const service = fixture(model("TripPinRESTierService.xml"), TRIPPIN, [empty(), empty()], {
      csrf: false,
      batch: false,
    });
    const props = (service.types.Person!.type as TAtscriptTypeObject).props;
    const note = defineAnnotatedType().designType("string").$type;
    (note.metadata as Map<string, unknown>).set("db.ignore", true);
    props.set("note", note);
    await clientOf(service, "People", "Person").insert([
      { ...PERSON, note: "n" },
      { ...PERSON, UserName: "s", note: "n" },
    ]);
    expect(service.net.calls.map((call) => bodyOf(call))).toEqual([
      expect.not.objectContaining({ note: "n" }),
      expect.not.objectContaining({ note: "n" }),
    ]);
  });

  it("sends nothing for a patch of ignored fields alone", async () => {
    const annotate: Parameters<typeof people>[0] = {
      note: ["db.ignore", true],
      "HomeAddress.hint": ["db.ignore", true],
      HomeAddress: ["db.patch.strategy", "merge"],
    };
    const { client, net } = people(annotate, [json({ UserName: "r" })]);
    const patch = { UserName: "r", note: "n", HomeAddress: { hint: "h" }, LastName: undefined };
    expect(await client.update(patch)).toEqual({ matchedCount: 1, modifiedCount: 0 });
    // The one call is the read of whether the row is there.
    expect(net.calls.map((call) => call.method)).toEqual(["GET"]);
    expect(await client.preflight(patch, "patch")).toEqual({ UserName: "r" });
  });
});

describe("unknown fields where the model says @expect.unknownProps 'strip'", () => {
  type Marked = { metadata: Map<string, unknown>; type: TAtscriptTypeObject };
  const strip = (...types: unknown[]) => {
    for (const type of types) (type as Marked).metadata.set("expect.unknownProps", "strip");
  };
  const refused = async (run: () => Promise<unknown>) => {
    const error = (await rejection(run)) as ClientValidationError;
    expect(error).toBeInstanceOf(ClientValidationError);
    return error.errors.map(({ path, code }) => [path, code]);
  };

  it("v2: are left out of a row and of the related rows created with it", async () => {
    const created = () => json({ d: orderWire("1") }, { status: 201 });
    const { client, net, types } = orders([token("T"), created(), created(), empty(), empty()]);
    strip(types.Order, types.OrderItem);
    const given = { CustomerId: "C1", Nope: 1, Items: [{ ItemNo: "10", Product: "P", Bad: 2 }] };
    const before = structuredClone(given);
    await client.insert(given as never);
    expect(bodyOf(net.calls.at(-1))).toEqual({
      CustomerId: "C1",
      Items: [{ ItemNo: "10", Product: "P" }],
    });
    expect(given).toEqual(before);
    // An unknown field is nothing to write; `$cas` is one on an insert, as on a Moost server.
    await client.insert({ CustomerId: "C1", $cas: { version: 1 } } as never);
    expect(bodyOf(net.calls.at(-1))).toEqual({ CustomerId: "C1" });
    await client.update({ OrderId: "1", Country: "DE", Nope: 1, __etag: ETAG } as never);
    expect(bodyOf(net.calls.at(-1))).toEqual({ Country: "DE" });
    expect(net.calls.at(-1)!.headers["if-match"]).toBe(ETAG);
  });

  const people = (script: Reply[] = [], batch?: false) => {
    const service = fixture(model("TripPinRESTierService.xml"), TRIPPIN, script, {
      csrf: false,
      ...(batch === undefined ? {} : { batch }),
    });
    const { props } = service.types.Person!.type as TAtscriptTypeObject;
    const address = props.get("HomeAddress")!;
    const items = (props.get("AddressInfo")!.type as unknown as { of: unknown }).of;
    return { ...service, client: clientOf(service, "People", "Person"), address, items };
  };
  const ROW = {
    ...PERSON,
    Nope: 1,
    HomeAddress: { Address: "A", hint: { deep: 1 } },
    AddressInfo: [{ Address: "B", hint: "h" }],
  };
  const STORED = {
    ...PERSON,
    HomeAddress: { Address: "A" },
    AddressInfo: [{ Address: "B" }],
  };

  it("v4: are left out of every write, flat, nested and in a list, and of preflight's payload", async () => {
    const { client, net, types, address, items } = people(
      [empty(), empty(), empty(), empty(), empty()],
      false,
    );
    strip(types.Person, address, items);
    const before = structuredClone(ROW);
    const sent = () => {
      const { "@odata.type": _type, ...body } = bodyOf(net.calls.at(-1)) as Row;
      return body;
    };
    await client.insert(ROW as never);
    expect(sent()).toEqual(STORED);
    await client.insert([ROW, { ...ROW, UserName: "s" }] as never);
    expect(net.calls).toHaveLength(3);
    expect(sent()).toEqual({ ...STORED, UserName: "s" });
    await client.replace(ROW as never);
    expect(sent()).toEqual(STORED);
    await client.update({ UserName: "r", FirstName: "S", Nope: 1 } as never);
    expect(sent()).toEqual({ FirstName: "S" });
    expect(await client.preflight([ROW] as never, "insert")).toEqual([STORED]);
    expect(await client.preflight(ROW as never, "replace")).toEqual(STORED);
    expect(ROW).toEqual(before);
  });

  it("are refused as before in an object that does not say so, and without the annotation", async () => {
    const { client, net, types, address } = people();
    expect(await refused(() => client.insert(ROW as never))).toEqual([
      ["AddressInfo.0.hint", "UNEXPECTED_PROPERTY"],
      ["HomeAddress.hint", "UNEXPECTED_PROPERTY"],
      ["Nope", "UNEXPECTED_PROPERTY"],
    ]);
    client.invalidateMeta();
    strip(types.Person, address);
    expect(await refused(() => client.insert(ROW as never))).toEqual([
      ["AddressInfo.0.hint", "UNEXPECTED_PROPERTY"],
    ]);
    expect(net.calls).toEqual([]);
  });

  it("does not take a wrong value of a known field for one", async () => {
    const { client, types } = people();
    strip(types.Person);
    expect(
      await refused(() => client.insert({ ...PERSON, FirstName: 1, Nope: 1 } as never)),
    ).toEqual([["FirstName", "TYPE"]]);
  });
});
