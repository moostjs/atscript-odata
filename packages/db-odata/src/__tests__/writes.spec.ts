import { DbError } from "@atscript/db";
import { createSession, ODataError, parseMetadata, type ServiceModel } from "@atscript/odata";
import { describe, expect, it } from "vite-plus/test";

import { server as batchServer } from "../../../odata/src/__tests__/batch-server";
import { ODataNotSupportedError } from "../index";
import {
  DEMO_V2,
  FEATURES,
  GATEWAY,
  HOST,
  NORTHWIND,
  RAP,
  TRIPPIN,
  json,
  noContent,
  rejection,
  stack,
  text,
  v2,
  roasteryModel,
  v4,
  v2Error,
  v2One,
  type RecordedCall,
  type Reply,
  type Stack,
} from "./helpers";

const NORTHWIND_V4 = `${HOST}/V4/Northwind.svc`;

/** No CSRF token fetch: these tests are about the write requests themselves. */
const plain = { service: { csrf: false } };

/** A service and its tables over a fixture, without CSRF handling unless asked for. */
function writes(
  file: string | ServiceModel,
  root: string,
  script: Reply[],
  options: Parameters<typeof stack>[3] = {},
): Stack {
  return stack(file, root, script, {
    ...options,
    service: { ...plain.service, ...options.service },
  });
}

/** How a field operator at `path` is refused: coded as the browser client codes it. */
const operatorAt = (path: string) => ({
  code: "NOT_SUPPORTED",
  message: "Field operators ($inc, $mul) cannot be expressed in an OData write: send the new value",
  errors: [{ path, code: "UNSUPPORTED_FIELD_OPERATOR" }],
});

/** What the service was sent: method, URL below the root, `If-Match`, body. */
function sent(s: Stack): [string, string, string | undefined, unknown][] {
  return s.net.calls.map((call: RecordedCall, i) => [
    call.method,
    s.net.urls()[i]!,
    call.headers["if-match"],
    call.body,
  ]);
}

/** Shippers numbered from 1, with these company names. */
const named = (...names: string[]) =>
  names.map((CompanyName, i) => ({ ShipperID: i + 1, CompanyName })) as never;

const created = (body: unknown, headers: Record<string, string> = {}): Response =>
  json(body, { status: 201, headers });

const v4NotFound = (): Response =>
  json({ error: { code: "", message: "Not found" } }, { status: 404 });

/**
 * sap-v4.xml with `order_items` made updatable and deletable. It declares
 * `OptimisticConcurrency: []`, which on an SAP service means no version token.
 */
function writableLineItems(model: ServiceModel): void {
  const { capabilities } = model.entitySets.order_items!;
  Object.assign(capabilities, { updatable: true, deletable: true });
}

/**
 * What an `ODataNotSupportedError` holds: atscript-db's `NOT_SUPPORTED`, the adapter method that
 * refused, the entity set.
 */
const VERSION_NUMBER =
  "A version number ($cas) cannot be checked by an OData service, which compares ETags: " +
  "send the entity's version token";

function refusal(operation: string, message: string): object {
  return {
    name: "ODataNotSupportedError",
    code: "NOT_SUPPORTED",
    operation,
    message,
    errors: [{ path: "", message, code: "NOT_SUPPORTED" }],
  };
}

/** The refusal of a write to the parameters of a parameterized view. */
const viewParameters = (what: string): string =>
  `Shippers holds the parameters of a parameterized view and does not allow ${what} entities`;

const byFilter = (operation: string): string =>
  `${operation} writes the rows a filter matches; the OData adapter writes one entity of "Shippers" at a time, by its key`;

const notByKey = (operation: string, set = '"Order_Details" (OrderID, ProductID)'): string =>
  `${operation} needs a filter with an equality on every key property of ` +
  `${set}: an OData service writes one entity by its key`;

describe("creating an entity", () => {
  it("posts the row on v2 and answers with the key the service generated", async () => {
    // Shippers.ShipperID is an identity column: computed, so the engine does not send it.
    const s = writes("northwind-v2.xml", NORTHWIND, [
      created({
        d: {
          __metadata: { uri: `${NORTHWIND}/Shippers(4)` },
          ShipperID: 4,
          CompanyName: "Speedy",
          Phone: "1",
        },
      }),
    ]);

    const result = await s
      .table("Shipper")
      .insertOne({ CompanyName: "Speedy", Phone: "1" } as never);

    expect(result).toEqual({ insertedId: 4 });
    expect(sent(s)).toEqual([
      ["POST", "Shippers", undefined, { CompanyName: "Speedy", Phone: "1" }],
    ]);
    expect(s.net.calls[0]!.headers).toMatchObject({
      "content-type": "application/json",
      dataserviceversion: "2.0",
    });
  });

  it("leaves a key the service generates to it: @db.default.store, no placeholder", async () => {
    // An identity column (Northwind v2 `Shippers.ShipperID`) and a v2 key the service assigns
    // (`sap:creatable="false" sap:updatable="false"`, Gateway `OrderSet.OrderId`).
    const s = writes("northwind-v2.xml", NORTHWIND, [
      created({ d: { ShipperID: 5, CompanyName: "Speedy", Phone: null } }),
      created({ d: { ShipperID: 6, CompanyName: "Fast", Phone: null } }),
    ]);
    const shippers = s.table("Shipper");

    const key = shippers.fieldDescriptors.find((fd) => fd.path === "ShipperID")!;
    expect(key.defaultValue).toEqual({ kind: "fn", fn: "store" });
    expect(shippers.getAdapter().nativeDefaultFns()).toEqual(new Set(["store"]));
    expect(await shippers.insertOne({ CompanyName: "Speedy" } as never)).toEqual({
      insertedId: 5,
    });
    // A value given for it is passed on, and the engine drops it: the service decides.
    expect(await shippers.insertOne({ ShipperID: 0, CompanyName: "Fast" } as never)).toEqual({
      insertedId: 6,
    });
    expect(sent(s)).toEqual([
      ["POST", "Shippers", undefined, { CompanyName: "Speedy" }],
      ["POST", "Shippers", undefined, { CompanyName: "Fast" }],
    ]);

    const gateway = writes("gateway-v2-synthetic.xml", GATEWAY, [
      created({ d: { OrderId: "4500000125", CustomerId: "C1", Country: "DE" } }),
    ]);
    expect(
      await gateway.table("Order").insertOne({ CustomerId: "C1", Country: "DE" } as never),
    ).toEqual({ insertedId: "4500000125" });
    expect(sent(gateway)).toEqual([
      ["POST", "OrderSet", undefined, { CustomerId: "C1", Country: "DE" }],
    ]);
  });

  it("posts the row on v4 with the key the caller chose", async () => {
    const s = writes("northwind-v4.xml", NORTHWIND_V4, [
      created({ "@odata.context": "$metadata#Shippers/$entity", ShipperID: 7, CompanyName: "X" }),
    ]);

    const result = await s.table("Shipper").insertOne({ ShipperID: 7, CompanyName: "X" } as never);

    expect(result).toEqual({ insertedId: 7 });
    expect(sent(s)).toEqual([["POST", "Shippers", undefined, { ShipperID: 7, CompanyName: "X" }]]);
    expect(s.net.calls[0]!.headers["odata-version"]).toBe("4.0");
  });

  it("takes the key from the Location header of an answer without content", async () => {
    const s = writes("gateway-v2-synthetic.xml", GATEWAY, [
      noContent({ location: `${GATEWAY}/OrderSet('4500000123')` }),
    ]);

    const result = await s.table("Order").insertOne({ CustomerId: "C1", Country: "DE" } as never);

    expect(result).toEqual({ insertedId: "4500000123" });
    expect(sent(s)).toEqual([["POST", "OrderSet", undefined, { CustomerId: "C1", Country: "DE" }]]);
  });

  it("answers with no key when the service tells none and the key was not sent", async () => {
    const s = writes("gateway-v2-synthetic.xml", GATEWAY, [noContent()]);

    const result = await s.table("Order").insertOne({ CustomerId: "C1" } as never);

    expect(result).toEqual({ insertedId: undefined });
  });

  it("leaves out what the service maintains or takes on update only", async () => {
    const s = writes("gateway-v2-synthetic.xml", GATEWAY, [
      created({ d: { OrderId: "4500000124", CustomerId: "C1" } }),
    ]);

    await s.table("Order").insertOne({
      OrderId: "IGNORED",
      CustomerId: "C1",
      CustomerName: "computed",
      Status: "X",
      ChangedAt: 1,
    } as never);

    expect(s.net.calls[0]!.body).toEqual({ CustomerId: "C1" });
  });

  it("answers with the composite key, by field", async () => {
    const s = writes("northwind-v2.xml", NORTHWIND, [
      created({ d: { OrderID: 10248, ProductID: 11, UnitPrice: "14.0000", Quantity: 12 } }),
    ]);

    const result = await s.table("Order_Detail").insertOne({
      OrderID: 10248,
      ProductID: 11,
      UnitPrice: "14.0000",
      Quantity: 12,
      Discount: 0,
    } as never);

    expect(result).toEqual({ insertedId: { OrderID: 10248, ProductID: 11 } });
    expect(sent(s)).toEqual([
      [
        "POST",
        "Order_Details",
        undefined,
        { OrderID: 10248, ProductID: 11, UnitPrice: "14.0000", Quantity: 12, Discount: "0" },
      ],
    ]);
  });

  /**
   * A stack over a fake `$batch` service creating shippers: a company name `taken` is refused
   * (`400` at `CompanyName`), `locked` a conflict (`409` with a detail).
   */
  const shippers = (options: Parameters<typeof writes>[3] = {}) => {
    const net = batchServer(NORTHWIND_V4, (request) => {
      const body = JSON.parse(request.body ?? "{}") as { ShipperID: number; CompanyName: string };
      if (body.CompanyName === "taken") {
        return json(
          { error: { code: "DUP", message: "Company name taken", target: "CompanyName" } },
          { status: 400 },
        );
      }
      if (body.CompanyName === "locked") {
        return json(
          {
            error: {
              code: "LOCKED",
              message: "Shippers are locked",
              details: [{ code: "LOCK", message: "Try again later" }],
            },
          },
          { status: 409 },
        );
      }
      return created(body);
    });
    return {
      net,
      s: writes("northwind-v4.xml", NORTHWIND_V4, [], { ...options, fetch: net.fetch }),
    };
  };

  it("creates several rows as one $batch, each in a changeset of its own, in order", async () => {
    const { s, net } = shippers();

    const result = await s.table("Shipper").insertMany(named("A", "B"));

    expect(result).toEqual({ insertedCount: 2, insertedIds: [1, 2] });
    expect(net.batches).toEqual([
      [{ changeset: ["POST Shippers"] }, { changeset: ["POST Shippers"] }],
    ]);
  });

  it("goes on past a failed row: its entries at the row, an INSERTED entry for each row created", async () => {
    const { s } = shippers();

    const error = await rejection(() => s.table("Shipper").insertMany(named("A", "taken", "C")));

    // The paths name the row, as the table layer's validation and the
    // browser client name the rows of an array; rows 0 and 2 are created, nothing rolled back.
    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({
      code: "INVALID_QUERY",
      message: "2 of 3 rows were created; the row at [1] failed",
      errors: [
        {
          path: "[0]",
          message: "The row at [0] was created",
          code: "INSERTED",
          params: { insertedId: 1 },
        },
        { path: "[1].CompanyName", message: "Company name taken", code: "DUP" },
        {
          path: "[2]",
          message: "The row at [2] was created",
          code: "INSERTED",
          params: { insertedId: 3 },
        },
      ],
    });
  });

  it("answers every row failed with the first row's error, every row's entries at the row", async () => {
    const { s } = shippers();

    const error = await rejection(() => s.table("Shipper").insertMany(named("locked", "taken")));

    expect(error).toMatchObject({
      code: "CONFLICT",
      message: "Shippers are locked",
      // The leading message names no field: at the row, for its code, as its detail.
      errors: [
        { path: "[0]", message: "Shippers are locked", code: "LOCKED" },
        { path: "[0]", message: "Try again later", code: "LOCK" },
        { path: "[1].CompanyName", message: "Company name taken", code: "DUP" },
      ],
    });
  });

  it("creates the rows one after the other on a service created with batch: false, on past a failed one, answered alike", async () => {
    const { s, net } = shippers({ service: { batch: false } });

    const error = await rejection(() => s.table("Shipper").insertMany(named("A", "taken", "C")));

    expect(net.batches).toEqual([]);
    expect(net.log.filter((line) => line.startsWith("POST"))).toHaveLength(3);
    expect(error).toMatchObject({ message: "2 of 3 rows were created; the row at [1] failed" });
  });

  it("answers a $batch refused as a whole as a single call's failure: nothing known to have run", async () => {
    const s = writes("northwind-v4.xml", NORTHWIND_V4, [json({}, { status: 500 })]);

    const error = await rejection(() => s.table("Shipper").insertMany(named("A", "B")));

    expect(error).toMatchObject({ code: "STORE_FAILED" });
  });

  it("names no row for the one row of a single insert", async () => {
    const s = writes("northwind-v4.xml", NORTHWIND_V4, [
      json(
        { error: { code: "DUP", message: "Company name taken", target: "CompanyName" } },
        { status: 400 },
      ),
    ]);

    const error = await rejection(() =>
      s.table("Shipper").insertOne({ ShipperID: 2, CompanyName: "A" } as never),
    );

    expect(error).toMatchObject({
      errors: [{ path: "CompanyName", message: "Company name taken", code: "DUP" }],
    });
  });

  it("answers an array of one row as its single insert, as atscript-db's table does over any adapter: no row named", async () => {
    const taken = () =>
      json(
        { error: { code: "DUP", message: "Company name taken", target: "CompanyName" } },
        { status: 400 },
      );
    const s = writes("northwind-v4.xml", NORTHWIND_V4, [taken(), taken()]);
    const row = { ShipperID: 2, CompanyName: "A" } as never;

    const single = (await rejection(() => s.table("Shipper").insertOne(row))) as DbError;
    const array = (await rejection(() => s.table("Shipper").insertMany([row]))) as DbError;

    expect(array).toBeInstanceOf(DbError);
    expect([array.code, array.message]).toEqual([single.code, single.message]);
    expect(array.errors).toEqual(single.errors);
    expect(array.errors).toEqual([
      { path: "CompanyName", message: "Company name taken", code: "DUP" },
    ]);
  });
});

/**
 * A key the service fills in: CAP's `cuid` key (`ID : UUID` with `Core.ComputedDefaultValue`)
 * on `Notes`, and a key the service always computes on `Stamps`.
 */
const capKeys = (): ServiceModel =>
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
    </edmx:Edmx>`);

const CAP = `${HOST}/odata/v4/writes`;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
const SERVICE_KEY = "5e8f3c2a-9d1b-4a7e-8c6f-0b2d4e6a8c10";

/** CAP's answer to a create: the entity as stored, the key it was sent or one of its own. */
const echo =
  (key?: string) =>
  (call: RecordedCall): Response =>
    created({ ...(call.body as object), ...(key ? { ID: key } : {}) });

describe("a write the service redirects", () => {
  it("is never followed: STORE_FAILED, not the insertedId of the collection a GET would read", async () => {
    const s = writes("northwind-v2.xml", NORTHWIND, [
      new Response(null, { status: 302, headers: { location: `${NORTHWIND}/login` } }),
    ]);

    const error = await rejection(() =>
      s.table("Shipper").insertOne({ CompanyName: "Speedy", Phone: "1" } as never),
    );

    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({ code: "STORE_FAILED" });
    expect((error as DbError).cause).toMatchObject({ kind: "unexpected-content", status: 302 });
    expect(s.net.calls.map((call) => call.method)).toEqual(["POST"]);
  });
});

describe("a key the service fills in", () => {
  it("is generated by the table layer when left out of a cuid key, and sent", async () => {
    const s = writes(capKeys(), CAP, [echo()]);

    const result = await s.table("Notes").insertOne({ title: "first" } as never);

    const body = s.net.calls[0]!.body as { ID: string; title: string };
    expect(body.title).toBe("first");
    expect(body.ID).toMatch(UUID);
    expect(result).toEqual({ insertedId: body.ID });
  });

  it("is sent as given to a cuid key", async () => {
    const s = writes(capKeys(), CAP, [echo()]);

    const result = await s.table("Notes").insertOne({ ID: SERVICE_KEY, title: "mine" } as never);

    expect(s.net.calls[0]!.body).toEqual({ ID: SERVICE_KEY, title: "mine" });
    expect(result).toEqual({ insertedId: SERVICE_KEY });
  });

  it("is not sent for a computed key, and the service's key is answered", async () => {
    const s = writes(capKeys(), CAP, [echo(SERVICE_KEY), echo(SERVICE_KEY)]);
    const stamps = s.table("Stamps");

    const left = await stamps.insertOne({ text: "a" } as never);
    const placeholder = await stamps.insertOne({
      ID: "00000000-0000-0000-0000-000000000000",
      text: "b",
    } as never);

    expect(s.net.calls.map((call) => call.body)).toEqual([{ text: "a" }, { text: "b" }]);
    expect(left).toEqual({ insertedId: SERVICE_KEY });
    expect(placeholder).toEqual({ insertedId: SERVICE_KEY });
  });
});

describe("updating an entity", () => {
  it("merges the changed properties on v2, by key", async () => {
    const s = writes("northwind-v2.xml", NORTHWIND, [noContent()]);

    const result = await s.table("Shipper").updateOne({ ShipperID: 1, Phone: "2" } as never);

    expect(result).toEqual({ matchedCount: 1, modifiedCount: 1 });
    expect(sent(s)).toEqual([["MERGE", "Shippers(ShipperID=1)", undefined, { Phone: "2" }]]);
  });

  it("patches the changed properties on v4, by composite key", async () => {
    const s = writes("northwind-v4.xml", NORTHWIND_V4, [noContent()]);

    const result = await s
      .table("Order_Detail")
      .updateOne({ ProductID: 11, OrderID: 10248, Quantity: 5 } as never);

    expect(result).toEqual({ matchedCount: 1, modifiedCount: 1 });
    expect(sent(s)).toEqual([
      ["PATCH", "Order_Details(OrderID=10248,ProductID=11)", undefined, { Quantity: 5 }],
    ]);
  });

  it("matches nothing when the service does not have the entity", async () => {
    const s = writes("northwind-v4.xml", NORTHWIND_V4, [v4NotFound()]);

    expect(await s.table("Shipper").updateOne({ ShipperID: 9, Phone: "2" } as never)).toEqual({
      matchedCount: 0,
      modifiedCount: 0,
    });
  });

  it("writes a long as its text, and refuses a JSON number for it as the validator does", async () => {
    const s = writes("TripPinRESTierService.xml", TRIPPIN, [noContent()]);

    await s
      .table("Person")
      .updateOne({ UserName: "russellwhyte", Age: "9007199254740993" } as never);

    expect(sent(s)[0]![3]).toEqual({ "@odata.type": "#Trippin.Person", Age: "9007199254740993" });
    const error = await rejection(() =>
      s.table("Person").updateOne({ UserName: "russellwhyte", Age: 42 } as never),
    );
    expect(error).toMatchObject({ errors: [expect.objectContaining({ path: "Age" })] });
    expect(s.net.calls).toHaveLength(1);
  });

  it("sends a complex value as a whole: what it leaves out becomes null", async () => {
    const s = writes("TripPinRESTierService.xml", TRIPPIN, [noContent()]);

    await s.table("Person").updateOne({
      UserName: "russellwhyte",
      HomeAddress: { Address: "Main St 1", City: { Name: "Boise" } },
    } as never);

    expect(sent(s)).toEqual([
      [
        "PATCH",
        "People(UserName='russellwhyte')",
        undefined,
        {
          // Employee and Manager derive from Person: the type goes with the payload (v4).
          "@odata.type": "#Trippin.Person",
          HomeAddress: {
            Address: "Main St 1",
            City: { Name: "Boise", CountryRegion: null, Region: null },
          },
        },
      ],
    ]);
  });

  it("keeps a write-only member a complex value leaves out, and clears the one it nulls", async () => {
    const s = writes("TripPinRESTierService.xml", TRIPPIN, [noContent(), noContent()]);
    const city = (s.types.Person!.type as any).props.get("HomeAddress").type.props.get("City");
    city.type.props.get("Region").metadata.set("db.writeOnly", true);
    const update = (City: Record<string, unknown>) =>
      s.table("Person").updateOne({ UserName: "r", HomeAddress: { Address: "A", City } } as never);

    await update({ Name: "Boise" });
    await update({ Name: "Boise", Region: null });

    expect(sent(s).map(([, , , body]) => (body as any).HomeAddress.City)).toEqual([
      { Name: "Boise", CountryRegion: null },
      { Name: "Boise", CountryRegion: null, Region: null },
    ]);
  });

  it("sends an empty collection for a cleared one", async () => {
    const s = writes("TripPinRESTierService.xml", TRIPPIN, [noContent()]);
    (s.types.Person!.type as any).props.get("Emails").optional = true;

    await s.table("Person").updateOne({ UserName: "r", Emails: null } as never);

    expect(sent(s)[0]![3]).toEqual({ "@odata.type": "#Trippin.Person", Emails: [] });
  });

  it("merges into a complex value whose patch strategy is merge", async () => {
    const s = writes("TripPinRESTierService.xml", TRIPPIN, [noContent()]);
    const home = (s.types.Person!.type as any).props.get("HomeAddress");
    home.metadata.set("db.patch.strategy", "merge");

    await s.table("Person").updateOne({
      UserName: "russellwhyte",
      HomeAddress: { City: { Name: "Boise" } },
    } as never);

    // The city is replaced as a whole inside the merged address; the street stays as stored.
    expect(sent(s)[0]![3]).toEqual({
      "@odata.type": "#Trippin.Person",
      HomeAddress: { City: { Name: "Boise", CountryRegion: null, Region: null } },
    });
  });

  it("writes a whole collection, plain or with $replace", async () => {
    const s = writes("TripPinRESTierService.xml", TRIPPIN, [noContent(), noContent()]);
    const people = s.table("Person");

    await people.updateOne({ UserName: "russellwhyte", Emails: ["a@b.c"] } as never);
    await people.updateOne({ UserName: "russellwhyte", Emails: { $replace: ["d@e.f"] } } as never);

    expect(sent(s).map(([, , , body]) => body)).toEqual([
      { "@odata.type": "#Trippin.Person", Emails: ["a@b.c"] },
      { "@odata.type": "#Trippin.Person", Emails: ["d@e.f"] },
    ]);
  });

  // Quantity is an Edm.Int16, a field with limits: the table layer sends the patch of one row to
  // updateOne or, to keep the limits, to updateMany. Discount is an Edm.Single without limits.
  it("refuses field operators at the field, before any request, whichever way they come", async () => {
    const s = writes("northwind-v2.xml", NORTHWIND, []);
    const table = s.table("Order_Detail");
    const adapter = table.getAdapter();
    const key = { OrderID: 10248, ProductID: 11 };

    for (const operator of [{ $inc: 1 }, { $dec: 1 }, { $mul: 2 }]) {
      for (const field of ["Quantity", "Discount"]) {
        const error = await rejection(() =>
          table.updateOne({ ...key, [field]: operator } as never),
        );
        expect(error).toBeInstanceOf(ODataNotSupportedError);
        expect(error).toMatchObject(operatorAt(field));
      }
      const many = await rejection(() =>
        table.updateMany(key as never, { Discount: operator } as never),
      );
      expect(many).toMatchObject({ ...operatorAt("Discount"), operation: "updateMany" });
    }
    for (const ops of [{ inc: { Quantity: 1 } }, { mul: { Quantity: 2 } }]) {
      for (const operation of ["updateOne", "updateMany"] as const) {
        const error = await rejection(() => adapter[operation](key, {}, ops));
        expect(error).toBeInstanceOf(ODataNotSupportedError);
        expect(error).toMatchObject({ ...operatorAt("Quantity"), operation });
      }
    }
    expect(s.net.calls).toHaveLength(0);
  });

  it("sends nothing when every property is one the service maintains, and says whether the entity exists", async () => {
    const s = writes("northwind-v2.xml", NORTHWIND, [
      v2One({ ShipperID: 1 }),
      v2Error(404, "", "Resource not found"),
    ]);
    const adapter = s.table("Shipper").getAdapter();

    // ShipperID is computed; the table layer would strip the key, the adapter is called directly.
    const there = await adapter.updateOne({ ShipperID: 1 }, { ShipperID: 2 });
    const gone = await adapter.updateOne({ ShipperID: 9 }, { ShipperID: 2 });

    expect(there).toEqual({ matchedCount: 1, modifiedCount: 0 });
    expect(gone).toEqual({ matchedCount: 0, modifiedCount: 0 });
    expect(s.net.urls()).toEqual([
      "Shippers(ShipperID=1)?$select=ShipperID",
      "Shippers(ShipperID=9)?$select=ShipperID",
    ]);
  });

  it("answers a patch with nothing to write by a key read, on a set that cannot count", async () => {
    // The table layer counts the row of an empty patch; OrderSet demands a filter on CustomerId.
    const s = writes("gateway-v2-synthetic.xml", GATEWAY, [v2One({ OrderId: "1" })]);

    const result = await s.table("Order").updateOne({ OrderId: "1" } as never);

    expect(result).toEqual({ matchedCount: 1, modifiedCount: 0 });
    expect(s.net.urls()).toEqual(["OrderSet(OrderId='1')?$select=OrderId"]);
  });
});

describe("replacing an entity", () => {
  it("puts the whole entity on v2, without the properties the service maintains", async () => {
    const s = writes("northwind-v2.xml", NORTHWIND, [noContent()]);

    const result = await s
      .table("Shipper")
      .replaceOne({ ShipperID: 1, CompanyName: "Speedy", Phone: "3" } as never);

    expect(result).toEqual({ matchedCount: 1, modifiedCount: 1 });
    expect(sent(s)).toEqual([
      ["PUT", "Shippers(ShipperID=1)", undefined, { CompanyName: "Speedy", Phone: "3" }],
    ]);
  });

  it("takes a replace without a non-nullable property set on create only, and never sends it", async () => {
    // CustomerId is set on create only (sap:updatable="false": `@db.writable.create`) and
    // non-nullable: the table layer no longer demands it in a replace, and drops a given one.
    const etag = () => v2One({ __metadata: { etag: 'W/"1"' }, OrderId: "1" });
    const s = writes("gateway-v2-synthetic.xml", GATEWAY, [
      etag(),
      noContent(),
      etag(),
      noContent(),
    ]);
    const orders = s.table("Order");

    await orders.replaceOne({ OrderId: "1", Country: "DE" } as never);
    await orders.replaceOne({ OrderId: "1", CustomerId: "C2", Country: "FR" } as never);

    expect(sent(s)).toEqual([
      ["GET", "OrderSet(OrderId='1')", undefined, undefined],
      ["PUT", "OrderSet(OrderId='1')", 'W/"1"', { Country: "DE" }],
      ["GET", "OrderSet(OrderId='1')", undefined, undefined],
      ["PUT", "OrderSet(OrderId='1')", 'W/"1"', { Country: "FR" }],
    ]);
  });

  it("puts the whole entity on v4", async () => {
    const s = writes("northwind-v4.xml", NORTHWIND_V4, [noContent()]);

    await s.table("Shipper").replaceOne({ ShipperID: 1, CompanyName: "Speedy" } as never);

    expect(sent(s)).toEqual([
      ["PUT", "Shippers(ShipperID=1)", undefined, { ShipperID: 1, CompanyName: "Speedy" }],
    ]);
  });

  it("matches nothing when the service does not have the entity", async () => {
    const s = writes("northwind-v2.xml", NORTHWIND, [v2Error(404, "", "Resource not found")]);

    expect(
      await s.table("Shipper").replaceOne({ ShipperID: 9, CompanyName: "X" } as never),
    ).toEqual({ matchedCount: 0, modifiedCount: 0 });
  });
});

describe("a complex value or collection set on create only or never on create", () => {
  /** `place` is set on create only (`Core.Immutable`), `tags` never on create (patched in). */
  const lifecycle = (): ServiceModel => {
    const model = parseMetadata(`
      <edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
        <edmx:DataServices>
          <Schema Namespace="NS" xmlns="http://docs.oasis-open.org/odata/ns/edm">
            <ComplexType Name="Place">
              <Property Name="city" Type="Edm.String" Nullable="false"/>
            </ComplexType>
            <EntityType Name="Thing">
              <Key><PropertyRef Name="id"/></Key>
              <Property Name="id" Type="Edm.Int32" Nullable="false"/>
              <Property Name="name" Type="Edm.String"/>
              <Property Name="place" Type="NS.Place" Nullable="false">
                <Annotation Term="Core.Immutable" Bool="true"/>
              </Property>
              <Property Name="tags" Type="Collection(Edm.String)"/>
            </EntityType>
            <EntityContainer Name="Container">
              <EntitySet Name="Things" EntityType="NS.Thing"/>
            </EntityContainer>
          </Schema>
        </edmx:DataServices>
      </edmx:Edmx>`);
    model.entityTypes["NS.Thing"]!.properties.tags!.updateOnly = true;
    return model;
  };
  const ROOT = `${HOST}/things`;

  it("drops them where they may not be written: from an update, a replace, a create", async () => {
    const s = writes(lifecycle(), ROOT, [
      noContent(),
      noContent(),
      created({ id: 1, name: "a", place: { city: "Utrecht" } }),
    ]);
    const things = s.table("Thing");

    await things.updateOne({ id: 1, name: "b", place: { city: "Delft" }, tags: ["x"] } as never);
    // `place` is non-nullable: a replace no longer demands it.
    await things.replaceOne({ id: 1, name: "c" } as never);
    await things.insertOne({ id: 1, name: "a", place: { city: "Utrecht" }, tags: ["x"] } as never);

    expect(sent(s)).toEqual([
      ["PATCH", "Things(id=1)", undefined, { name: "b", tags: ["x"] }],
      ["PUT", "Things(id=1)", undefined, { id: 1, name: "c" }],
      ["POST", "Things", undefined, { id: 1, name: "a", place: { city: "Utrecht" } }],
    ]);
  });

  it('refuses them on a space with unwritable: "reject", naming the property', async () => {
    const s = writes(lifecycle(), ROOT, [], { space: { unwritable: "reject" } });
    const things = s.table("Thing");

    const updated = await rejection(() =>
      things.updateOne({ id: 1, place: { city: "Delft" } } as never),
    );
    const inserted = await rejection(() =>
      things.insertOne({ id: 1, place: { city: "Utrecht" }, tags: ["x"] } as never),
    );

    expect(updated).toBeInstanceOf(DbError);
    expect(updated).toMatchObject({
      code: "FIELD_NOT_WRITABLE",
      errors: [{ path: "place", params: { field: "place", write: "update" } }],
    });
    expect(inserted).toMatchObject({
      code: "FIELD_NOT_WRITABLE",
      errors: [{ path: "tags", params: { field: "tags", write: "insert" } }],
    });
    expect(s.net.calls).toHaveLength(0);
  });
});

describe("deleting an entity", () => {
  it("deletes by key on v2", async () => {
    const s = writes("northwind-v2.xml", NORTHWIND, [noContent()]);

    expect(await s.table("Shipper").deleteOne(1 as never)).toEqual({ deletedCount: 1 });
    expect(sent(s)).toEqual([["DELETE", "Shippers(ShipperID=1)", undefined, undefined]]);
  });

  it("deletes by composite key on v4", async () => {
    const s = writes("northwind-v4.xml", NORTHWIND_V4, [noContent()]);

    await s.table("Order_Detail").deleteOne({ OrderID: 10248, ProductID: 11 } as never);

    expect(sent(s)).toEqual([
      ["DELETE", "Order_Details(OrderID=10248,ProductID=11)", undefined, undefined],
    ]);
  });

  it("deletes nothing when the service does not have the entity", async () => {
    const s = writes("northwind-v4.xml", NORTHWIND_V4, [v4NotFound()]);

    expect(await s.table("Shipper").deleteOne(9 as never)).toEqual({ deletedCount: 0 });
  });

  describe("under a row scope, as moost-db passes the overlay of a controller", () => {
    const scope = { Name: "Exotic" };
    const supplier = (etag?: string): Response =>
      v2([{ __metadata: etag ? { etag } : {}, ID: 1, Name: "Exotic", Concurrency: 3 }]);
    const read = ["GET", "Suppliers?$top=1&$filter=(ID eq 1 and Name eq 'Exotic')"];
    const remove = ["DELETE", "Suppliers(ID=1)"];
    const lines = (s: ReturnType<typeof writes>) =>
      sent(s).map(([method, url, etag]) =>
        etag === undefined ? [method, url] : [method, url, etag],
      );

    it("reads the row by key and scope, and deletes it with the ETag of that read", async () => {
      const s = writes("odata-v2.xml", DEMO_V2, [supplier('W/"3"'), noContent()]);
      expect(await s.table("Supplier").deleteOne(1 as never, { scope } as never)).toEqual({
        deletedCount: 1,
      });
      expect(lines(s)).toEqual([read, [...remove, 'W/"3"']]);
    });

    it("deletes nothing when no row of the key is in the scope", async () => {
      const s = writes("odata-v2.xml", DEMO_V2, [v2([])]);
      expect(await s.table("Supplier").deleteOne(1 as never, { scope } as never)).toEqual({
        deletedCount: 0,
      });
      expect(lines(s)).toEqual([read]);
    });

    it("asks the scope again when the row changed in between, and leaves one that left it", async () => {
      const changed = () => v2Error(412, "", "Precondition failed");
      const s = writes("odata-v2.xml", DEMO_V2, [
        supplier('W/"3"'),
        changed(),
        supplier('W/"4"'),
        changed(),
        v2([]),
      ]);
      expect(await s.table("Supplier").deleteOne(1 as never, { scope } as never)).toEqual({
        deletedCount: 0,
      });
      expect(lines(s)).toEqual([read, [...remove, 'W/"3"'], read, [...remove, 'W/"4"'], read]);
    });

    it("deletes a row without an ETag by its key", async () => {
      const s = writes("northwind-v2.xml", NORTHWIND, [
        v2([{ ShipperID: 1, CompanyName: "Speedy" }]),
        noContent(),
      ]);
      const opts = { scope: { CompanyName: "Speedy" } };
      expect(await s.table("Shipper").deleteOne(1 as never, opts as never)).toEqual({
        deletedCount: 1,
      });
      expect(lines(s)).toEqual([
        ["GET", "Shippers?$top=1&$filter=(ShipperID eq 1 and CompanyName eq 'Speedy')"],
        ["DELETE", "Shippers(ShipperID=1)"],
      ]);
    });

    it("asks for a scope through a to-one relation as any read does", async () => {
      const s = stack("northwind-v4.xml", NORTHWIND_V4, [v4([]), v4([])], plain);
      const scope = { Customer: { $some: { Country: "Norway" } } };
      const orders = s.table("Order");
      await orders.deleteOne(1 as never, { scope } as never);
      const filter = { $and: [{ OrderID: 1 }, scope] };
      await orders.findMany({ filter, controls: { $limit: 1 } } as never);
      const [removal, read] = s.net.urls();
      expect(removal).toContain("Customer/Country eq 'Norway'");
      expect(removal).toBe(read);
    });

    it("sends the plain delete for a scope that is the key again", async () => {
      const s = writes("northwind-v2.xml", NORTHWIND, [noContent()]);
      await s.table("Shipper").deleteOne(1 as never, { scope: { ShipperID: 1 } } as never);
      expect(lines(s)).toEqual([["DELETE", "Shippers(ShipperID=1)"]]);
    });

    it("refuses a scope without a value: no row is read or deleted unscoped", async () => {
      const s = writes("northwind-v2.xml", NORTHWIND, []);
      const shippers = s.table("Shipper");
      const none = { CompanyName: undefined };
      const filter = { $and: [{ ShipperID: 1 }, none] };
      const refused = { code: "INVALID_QUERY" };
      expect(
        await rejection(() => shippers.deleteOne(1 as never, { scope: none } as never)),
      ).toMatchObject(refused);
      expect(
        await rejection(() => shippers.findOne({ filter, controls: {} } as never)),
      ).toMatchObject(refused);
      expect(s.net.calls).toHaveLength(0);
    });
  });
});

describe("a filter with conditions beside the key", () => {
  type Write = "update" | "replace" | "delete";
  type Adapter = ReturnType<ReturnType<Stack["table"]>["getAdapter"]>;

  /** Whether the entity matched, through the adapter method of each write. */
  const RUN: Record<Write, (a: Adapter, filter: object, row: object, at?: string) => unknown> = {
    update: async (a, filter, row, at) =>
      (await a.updateOne(filter, { ...row }, undefined, at)).matchedCount,
    replace: async (a, filter, row, at) =>
      (await a.replaceOne(filter, { ...row }, at)).matchedCount,
    delete: async (a, filter) => (await a.deleteOne(filter)).deletedCount,
  };
  const SERVICES = {
    v2: {
      set: "Suppliers",
      type: "Supplier",
      update: "MERGE",
      condition: { Name: "A" },
      asked: "Name eq 'A'",
      data: { Name: "B" },
      open: (script: Reply[]) => writes("odata-v2.xml", DEMO_V2, script),
      page: (etag?: string) => v2([{ __metadata: etag ? { etag } : {}, ID: 1, Name: "A" }]),
      none: () => v2([]),
      one: (etag?: string) => v2One({ __metadata: etag ? { etag } : {}, ID: 1, Name: "A" }),
    },
    v4: {
      set: "OrderItems",
      type: "OrderItem",
      update: "PATCH",
      condition: { order_ID: 7 },
      asked: "order_ID eq 7",
      data: { quantityKg: 2 },
      open: (script: Reply[]) => writes(roasteryModel(), `${HOST}/roastery`, script),
      page: (etag?: string) => v4([{ ...(etag && { "@odata.etag": etag }), ID: 1 }]),
      none: () => v4([]),
      one: (etag?: string) => json({ ...(etag && { "@odata.etag": etag }), ID: 1 }),
    },
  };
  const cases = (["v2", "v4"] as const).flatMap((version) =>
    (["update", "replace", "delete"] as const).map((write) => [write, version] as const),
  );

  describe.each(cases)("%s on OData %s", (write, version) => {
    const { set, type, update, condition, asked, data, open, page, none, one } = SERVICES[version];
    const method = { update, replace: "PUT", delete: "DELETE" }[write];
    const run = (s: Stack, at?: string) =>
      RUN[write](s.table(type).getAdapter(), { ID: 1, ...condition }, data, at);
    const lines = (s: Stack) => sent(s).map(([verb, url, etag]) => [verb, url.split("&")[0], etag]);
    const read = ["GET", `${set}?$top=1`, undefined];
    const change = (etag?: string) => [method, `${set}(ID=1)`, etag];
    const gone = () => v2Error(404, "", "Not found");
    const changed = () => v2Error(412, "", "Precondition failed");

    it("writes the entity that meets them, with the ETag it was read with", async () => {
      const s = open([page('W/"1"'), noContent()]);
      expect(await run(s)).toBe(1);
      expect(lines(s)).toEqual([read, change('W/"1"')]);
      expect(s.net.urls()[0]).toContain(`(ID eq 1 and ${asked})`);
    });

    it("writes nothing when none does, or the entity is not there", async () => {
      const s = open([none()]);
      expect(await run(s)).toBe(0);
      expect(lines(s)).toEqual([read]);
    });

    it("matches nothing when the entity goes after the read, and asks again when it changed", async () => {
      const s = open([page('W/"1"'), gone(), page('W/"1"'), changed(), none()]);
      expect([await run(s), await run(s)]).toEqual([0, 0]);
      expect(lines(s)).toEqual([read, change('W/"1"'), read, change('W/"1"'), read]);
    });

    it("reads the ETag by the key where the list comes without one", async () => {
      const s = open([page(), one('W/"1"'), noContent()]);
      expect(await run(s)).toBe(1);
      expect(lines(s)).toEqual([read, ["GET", `${set}(ID=1)`, undefined], change('W/"1"')]);
    });

    if (write === "delete") return;

    it("sends the caller's version token, not the one just read: a stale one matches nothing, once", async () => {
      const s = open([page('W/"2"'), changed(), page('W/"2"'), noContent()]);
      expect([await run(s, 'W/"1"'), await run(s, 'W/"2"')]).toEqual([0, 1]);
      expect(lines(s)).toEqual([read, change('W/"1"'), read, change('W/"2"')]);
    });

    it("sends nothing with the caller's version token when the entity does not meet them", async () => {
      const s = open([none()]);
      expect(await run(s, 'W/"1"')).toBe(0);
      expect(lines(s)).toEqual([read]);
    });
  });

  it("is sent without an If-Match on a set without ETags", async () => {
    const row = () => v2([{ ShipperID: 1, CompanyName: "Speedy", Phone: "1" }]);
    const s = writes("northwind-v2.xml", NORTHWIND, [row(), noContent(), row(), noContent()]);
    const adapter = s.table("Shipper").getAdapter();
    const filter = { $and: [{ ShipperID: 1 }, { Phone: "1" }] };
    await adapter.updateOne(filter, { Phone: "2" });
    await adapter.replaceOne(filter, { CompanyName: "Speedy", Phone: "2" });
    expect(sent(s).map(([method, , etag]) => [method, etag])).toEqual([
      ["GET", undefined],
      ["MERGE", undefined],
      ["GET", undefined],
      ["PUT", undefined],
    ]);
  });

  it("answers a patch with nothing to send by the read alone", async () => {
    const s = writes("northwind-v2.xml", NORTHWIND, [v2([{ ShipperID: 1 }]), v2([])]);
    const adapter = s.table("Shipper").getAdapter();
    const run = () => adapter.updateOne({ ShipperID: 1, Phone: "1" }, { ShipperID: 4 });
    expect(await run()).toEqual({ matchedCount: 1, modifiedCount: 0 });
    expect(await run()).toEqual({ matchedCount: 0, modifiedCount: 0 });
  });
});

describe("deleting the entities a filter names", () => {
  const s = (script: Reply[]) => writes("northwind-v2.xml", NORTHWIND, script);

  it("deletes one after the other and counts those that were there", async () => {
    const service = s([noContent(), v2Error(404, "", "Not found"), noContent()]);
    const $or = [{ ShipperID: 1 }, { ShipperID: 2 }, { $and: [{ ShipperID: 3 }] }];
    expect(await service.table("Shipper").deleteMany({ $or } as never)).toEqual({
      deletedCount: 2,
    });
    expect(sent(service).map(([method, url]) => `${method} ${url}`)).toEqual([
      "DELETE Shippers(ShipperID=1)",
      "DELETE Shippers(ShipperID=2)",
      "DELETE Shippers(ShipperID=3)",
    ]);
  });

  it.each<[string, object]>([
    ["in one object", { $or: [{ ShipperID: 1 }, { ShipperID: 2 }], Phone: "1" }],
    ["in an $and", { $and: [{ Phone: "1" }, { $or: [{ ShipperID: 1 }, { ShipperID: 2 }] }] }],
    [
      "deeper",
      { $and: [{ Phone: "1" }, { $and: [{ $or: [{ ShipperID: 1 }, { ShipperID: 2 }] }] }] },
    ],
  ])("checks a condition beside the list for each entity: %s", async (_case, filter) => {
    const service = s([v2([]), v2([{ ShipperID: 2 }]), noContent()]);
    const adapter = service.table("Shipper").getAdapter();
    expect(await adapter.deleteMany(filter)).toEqual({ deletedCount: 1 });
    expect(sent(service).map(([method, url]) => `${method} ${url}`)).toEqual([
      "GET Shippers?$top=1&$filter=(Phone eq '1' and ShipperID eq 1)",
      "GET Shippers?$top=1&$filter=(Phone eq '1' and ShipperID eq 2)",
      "DELETE Shippers(ShipperID=2)",
    ]);
  });

  it("takes a list of keys, each once, a condition beside it for each", async () => {
    const service = s([noContent(), noContent(), v2([]), v2([{ ShipperID: 2 }]), noContent()]);
    const shippers = service.table("Shipper");
    const $in = [1, 2, 1];
    expect(await shippers.deleteMany({ ShipperID: { $in } } as never)).toEqual({ deletedCount: 2 });
    const scoped = { ShipperID: { $in }, Phone: "1" };
    expect(await shippers.deleteMany(scoped as never)).toEqual({ deletedCount: 1 });
    expect(await shippers.deleteMany({ ShipperID: { $in: [] } } as never)).toEqual({
      deletedCount: 0,
    });
    expect(sent(service).map(([method, url]) => `${method} ${url}`)).toEqual([
      "DELETE Shippers(ShipperID=1)",
      "DELETE Shippers(ShipperID=2)",
      "GET Shippers?$top=1&$filter=(Phone eq '1' and ShipperID eq 1)",
      "GET Shippers?$top=1&$filter=(Phone eq '1' and ShipperID eq 2)",
      "DELETE Shippers(ShipperID=2)",
    ]);
  });

  it("takes a list beside the whole key as a condition on that entity", async () => {
    const service = s([v2([{ ShipperID: 1 }]), noContent()]);
    const filter = { $and: [{ ShipperID: 1 }, { $or: [{ Phone: "1" }, { Phone: "2" }] }] };
    const adapter = service.table("Shipper").getAdapter();
    expect(await adapter.deleteMany(filter)).toEqual({ deletedCount: 1 });
    expect(service.net.calls).toHaveLength(2);
  });

  it("ends at the first failure: what was deleted before it stays deleted", async () => {
    const service = s([noContent(), v2Error(409, "", "In use")]);
    const $or = [{ ShipperID: 1 }, { ShipperID: 2 }, { ShipperID: 3 }];
    const run = () => service.table("Shipper").deleteMany({ $or } as never);
    expect(await rejection(run)).toMatchObject({ code: "CONFLICT" });
    expect(service.net.calls).toHaveLength(2);
  });

  it.each<[string, object]>([
    ["one branch without the key", { $or: [{ ShipperID: 1 }, { Phone: "1" }] }],
    ["two lists of keys", { $and: [{ $or: [{ ShipperID: 1 }] }, { $or: [{ ShipperID: 1 }] }] }],
    ["a list that names no key", { $and: [{ Phone: "1" }, { $or: [{ Phone: "2" }] }] }],
    ["a list of values of another field", { Phone: { $in: ["1", "2"] } }],
    ["a list of keys that are none", { ShipperID: { $in: [1, null] } }],
    ["a list of keys with another operator", { ShipperID: { $in: [1, 2], $gt: 1 } }],
    ["two lists, of keys and of filters", { ShipperID: { $in: [1] }, $or: [{ ShipperID: 1 }] }],
    ["no condition", {}],
  ])("refuses any other filter before the first request: %s", async (_case, filter) => {
    const service = s([]);
    const refused = await rejection(() => service.table("Shipper").getAdapter().deleteMany(filter));
    expect(refused).toMatchObject({ code: "NOT_SUPPORTED", operation: "deleteMany" });
    expect(service.net.calls).toHaveLength(0);
  });
});

// Until the version-token contract exists upstream, a caller's ETag cannot travel through the
// table layer: the adapter reads the current one right before the write. That satisfies the
// service's If-Match requirement; the write itself is last-write-wins.
describe("If-Match where the service requires it: last write wins", () => {
  // odata-v2.xml: Supplier.Concurrency has ConcurrencyMode="Fixed".
  const supplier = (etag?: string, name = "Exotic Liquids"): Response =>
    v2One({
      __metadata: { uri: `${DEMO_V2}/Suppliers(1)`, ...(etag ? { etag } : {}) },
      ID: 1,
      Name: name,
      Concurrency: 3,
    });

  it("overwrites a change made after the caller's own read: the write is last-write-wins", async () => {
    const s = writes("odata-v2.xml", DEMO_V2, [
      // The caller reads the entity (ETag 3) and shows it in a form.
      supplier('W/"3"'),
      // Meanwhile someone else renames it: ETag 4. The pre-read sees the new ETag…
      supplier('W/"4"', "Renamed by someone else"),
      // …so the caller's write, based on ETag 3, goes through and overwrites the rename.
      noContent(),
    ]);
    const suppliers = s.table("Supplier");

    const seen = await suppliers.findById(1 as never);
    const result = await suppliers.updateOne({ ID: 1, Name: "Exotic" } as never);

    expect(seen).toMatchObject({ Name: "Exotic Liquids" });
    expect(result).toEqual({ matchedCount: 1, modifiedCount: 1 });
    expect(sent(s).slice(1)).toEqual([
      ["GET", "Suppliers(ID=1)", undefined, undefined],
      ["MERGE", "Suppliers(ID=1)", 'W/"4"', { Name: "Exotic" }],
    ]);
  });

  it("reads the current ETag on v2 right before the write and sends it as If-Match", async () => {
    const s = writes("odata-v2.xml", DEMO_V2, [
      supplier('W/"3"'),
      noContent(),
      supplier('W/"4"'),
      noContent(),
      supplier('W/"5"'),
      noContent(),
    ]);
    const suppliers = s.table("Supplier");
    const address = { Street: "1", City: "London", State: "", ZipCode: "1", Country: "UK" };

    await suppliers.updateOne({ ID: 1, Name: "Exotic" } as never);
    await suppliers.replaceOne({
      ID: 1,
      Name: "Exotic",
      Address: address,
      Concurrency: 3,
    } as never);
    await suppliers.deleteOne(1 as never);

    expect(sent(s)).toEqual([
      ["GET", "Suppliers(ID=1)", undefined, undefined],
      ["MERGE", "Suppliers(ID=1)", 'W/"3"', { Name: "Exotic" }],
      ["GET", "Suppliers(ID=1)", undefined, undefined],
      [
        "PUT",
        "Suppliers(ID=1)",
        'W/"4"',
        { ID: 1, Name: "Exotic", Address: address, Concurrency: 3 },
      ],
      ["GET", "Suppliers(ID=1)", undefined, undefined],
      ["DELETE", "Suppliers(ID=1)", 'W/"5"', undefined],
    ]);
  });

  it("reads nothing first on an SAP set whose OptimisticConcurrency is empty", async () => {
    // RAP and Gateway declare the empty list on sets whose entities carry no ETag.
    const s = writes("sap-v4.xml", RAP, [noContent(), noContent()], { patch: writableLineItems });
    expect(s.model.entitySets.order_items!.capabilities).not.toHaveProperty(
      "optimisticConcurrency",
    );
    expect(s.table("order_itemsType").fieldDescriptors.map((field) => field.path)).not.toContain(
      "__etag",
    );
    const key = { OrderNo: "4711", ItemNo: "0001", ScheduleNo: "000" };

    await s.table("order_itemsType").updateOne({ ...key, TaxId: "DE123" } as never);
    await s.table("order_itemsType").deleteOne(key as never);

    const path = "order_items(OrderNo='4711',ItemNo='0001',ScheduleNo='000')";
    expect(sent(s)).toEqual([
      ["PATCH", path, undefined, { TaxId: "DE123" }],
      ["DELETE", path, undefined, undefined],
    ]);
  });

  it("reads it on v4 when a model keeps an empty OptimisticConcurrency (CAP), naming no properties", async () => {
    const s = writes(
      "sap-v4.xml",
      RAP,
      [
        json({
          "@odata.etag": 'W/"20241105"',
          OrderNo: "4711",
          ItemNo: "0001",
          ScheduleNo: "000",
        }),
        noContent(),
        // The ETag header of the single-entity read, when the payload has none.
        json(
          { OrderNo: "4711", ItemNo: "0001", ScheduleNo: "000" },
          { headers: { etag: 'W/"2"' } },
        ),
        noContent(),
      ],
      {
        patch: (model) => {
          writableLineItems(model);
          // As the parser keeps it for services that are not SAP's.
          model.entitySets.order_items!.capabilities.optimisticConcurrency = [];
        },
      },
    );
    expect(s.model.entitySets.order_items!.capabilities.optimisticConcurrency).toEqual([]);
    const key = { OrderNo: "4711", ItemNo: "0001", ScheduleNo: "000" };

    await s.table("order_itemsType").updateOne({ ...key, TaxId: "DE123" } as never);
    await s.table("order_itemsType").deleteOne(key as never);

    const path = "order_items(OrderNo='4711',ItemNo='0001',ScheduleNo='000')";
    expect(sent(s)).toEqual([
      ["GET", path, undefined, undefined],
      ["PATCH", path, 'W/"20241105"', { TaxId: "DE123" }],
      ["GET", path, undefined, undefined],
      ["DELETE", path, 'W/"2"', undefined],
    ]);
  });

  it("sends If-Match: * when the entity has no ETag: the set wants one", async () => {
    const s = writes("odata-v2.xml", DEMO_V2, [supplier(), noContent()]);

    await s.table("Supplier").updateOne({ ID: 1, Name: "Exotic" } as never);

    expect(sent(s).map(([method, , ifMatch]) => [method, ifMatch])).toEqual([
      ["GET", undefined],
      ["MERGE", "*"],
    ]);
  });

  it("matches nothing on a 412 to If-Match: * when one more read finds the entity gone; nothing is sent again", async () => {
    const refused = (): Response => v2Error(412, "", "Precondition failed");
    const notFound = (): Response => v2Error(404, "", "Resource not found");
    const s = writes("odata-v2.xml", DEMO_V2, [
      supplier(),
      refused(),
      notFound(),
      supplier(),
      refused(),
      notFound(),
    ]);
    const suppliers = s.table("Supplier");

    expect(await suppliers.updateOne({ ID: 1, Name: "Exotic" } as never)).toEqual({
      matchedCount: 0,
      modifiedCount: 0,
    });
    expect(await suppliers.deleteOne(1 as never)).toEqual({ deletedCount: 0 });
    expect(sent(s).map(([method, , ifMatch]) => [method, ifMatch])).toEqual([
      ["GET", undefined],
      ["MERGE", "*"],
      ["GET", undefined],
      ["GET", undefined],
      ["DELETE", "*"],
      ["GET", undefined],
    ]);
  });

  it("fails a 412 to If-Match: * when one more read finds the entity: the service does not take *", async () => {
    const s = writes("odata-v2.xml", DEMO_V2, [
      supplier(),
      v2Error(412, "", "Precondition failed"),
      supplier(),
    ]);

    const error = await rejection(() =>
      s.table("Supplier").updateOne({ ID: 1, Name: "Exotic" } as never),
    );

    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({ code: "STORE_FAILED" });
    expect((error as DbError).cause).toMatchObject({
      name: "ODataServiceError",
      code: "IF_MATCH_REFUSED",
      cause: { status: 412 },
    });
    // Not matched nothing, not sent again: the write cannot be sent as the service wants it.
    expect(sent(s).map(([method, , ifMatch]) => [method, ifMatch])).toEqual([
      ["GET", undefined],
      ["MERGE", "*"],
      ["GET", undefined],
    ]);
  });

  it("reads nothing before a write to a set that declares no optimistic concurrency", async () => {
    const s = writes("northwind-v2.xml", NORTHWIND, [noContent()]);

    await s.table("Shipper").deleteOne(1 as never);

    expect(s.net.urls()).toEqual(["Shippers(ShipperID=1)"]);
  });

  it("writes nothing when the ETag read finds no entity", async () => {
    const notFound = (): Response => v2Error(404, "", "Resource not found");
    const s = writes("odata-v2.xml", DEMO_V2, [notFound(), notFound(), notFound()]);
    const suppliers = s.table("Supplier");

    expect(await suppliers.updateOne({ ID: 9, Name: "X" } as never)).toEqual({
      matchedCount: 0,
      modifiedCount: 0,
    });
    expect(await suppliers.getAdapter().replaceOne({ ID: 9 }, { ID: 9, Name: "X" })).toEqual({
      matchedCount: 0,
      modifiedCount: 0,
    });
    expect(await suppliers.deleteOne(9 as never)).toEqual({ deletedCount: 0 });
    expect(s.net.calls.map((call) => call.method)).toEqual(["GET", "GET", "GET"]);
  });

  // atscript-db 0.1.197: last-write-wins reads the ETag again after a 412, three attempts in all,
  // then SERIALIZATION_FAILURE (moost-db 503, retryable); a 412 was 409 CONFLICT with an entry
  // VERSION_MISMATCH before.
  it("reads the ETag again and writes again when the entity changed between the pre-read and the write", async () => {
    const s = writes("odata-v2.xml", DEMO_V2, [
      supplier('W/"3"'),
      v2Error(412, "", "Precondition failed"),
      supplier('W/"4"'),
      noContent(),
      supplier('W/"5"'),
      v2Error(412, "", "Precondition failed"),
      supplier('W/"6"'),
      noContent(),
    ]);
    const suppliers = s.table("Supplier");

    expect(await suppliers.updateOne({ ID: 1, Name: "Exotic" } as never)).toEqual({
      matchedCount: 1,
      modifiedCount: 1,
    });
    expect(await suppliers.deleteOne(1 as never)).toEqual({ deletedCount: 1 });
    expect(sent(s).map(([method, , ifMatch]) => [method, ifMatch])).toEqual([
      ["GET", undefined],
      ["MERGE", 'W/"3"'],
      ["GET", undefined],
      ["MERGE", 'W/"4"'],
      ["GET", undefined],
      ["DELETE", 'W/"5"'],
      ["GET", undefined],
      ["DELETE", 'W/"6"'],
    ]);
  });

  it("answers SERIALIZATION_FAILURE when the entity changed before each of three attempts", async () => {
    const race = (): Response[] =>
      [1, 2, 3].flatMap((n) => [supplier(`W/"${n}"`), v2Error(412, "", "Precondition failed")]);
    const s = writes("odata-v2.xml", DEMO_V2, [...race(), ...race()]);
    const suppliers = s.table("Supplier");

    for (const run of [
      () => suppliers.updateOne({ ID: 1, Name: "Exotic" } as never),
      () => suppliers.deleteOne(1 as never),
    ]) {
      const error = await rejection(run);
      expect(error).toBeInstanceOf(DbError);
      const message =
        'The entity of "Suppliers" changed after its ETag was read; nothing was written, try again';
      expect(error).toMatchObject({
        code: "SERIALIZATION_FAILURE",
        message,
        errors: [{ path: "", message }],
      });
      expect((error as DbError).retryable).toBe(true);
      expect((error as DbError).cause).toMatchObject({ name: "ODataError", status: 412 });
    }
    expect(s.net.calls.map((call) => call.method)).toEqual([
      "GET",
      "MERGE",
      "GET",
      "MERGE",
      "GET",
      "MERGE",
      "GET",
      "DELETE",
      "GET",
      "DELETE",
      "GET",
      "DELETE",
    ]);
  });

  it("sends a write that carries no If-Match once: a 412 to it is a precondition the service demands, not a change", async () => {
    const s = writes("northwind-v2.xml", NORTHWIND, [v2Error(412, "", "Precondition failed")]);

    const error = await rejection(() =>
      s.table("Shipper").updateOne({ ShipperID: 1, Phone: "2" } as never),
    );

    // Not read again and sent again: no ETag was read, the same request would go again.
    expect(sent(s).map(([method, , ifMatch]) => [method, ifMatch])).toEqual([["MERGE", undefined]]);
    const message =
      'The data service accepts this request only with a precondition (If-Match) that its metadata does not declare for "Shippers": nothing was applied';
    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({
      code: "STORE_FAILED",
      message,
      errors: [{ path: "", message, code: "PRECONDITION_REQUIRED" }],
      cause: { status: 412 },
    });
  });

  it("answers a 428 as a failure of the service: it wants an ETag its metadata does not announce", async () => {
    const s = writes("northwind-v2.xml", NORTHWIND, [v2Error(428, "", "Precondition required")]);

    const error = await rejection(() =>
      s.table("Shipper").updateOne({ ShipperID: 1, Phone: "2" } as never),
    );

    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({
      code: "STORE_FAILED",
      errors: [{ path: "", code: "PRECONDITION_REQUIRED" }],
      cause: { status: 428 },
    });
  });
});

describe("version tokens: conflict detection when the caller carries the ETag", () => {
  // odata-v2.xml: Supplier.Concurrency has ConcurrencyMode="Fixed", so `Suppliers` has `__etag`.
  const supplier = (etag: string, name = "Exotic Liquids"): Response =>
    v2One({ __metadata: { uri: `${DEMO_V2}/Suppliers(1)`, etag }, ID: 1, Name: name });
  const precondition = (): Response => v2Error(412, "", "Precondition failed");

  it("reads the ETag as the row's version token, also when only it is selected", async () => {
    const s = writes("odata-v2.xml", DEMO_V2, [
      supplier('W/"3"'),
      json({ d: { results: [{ __metadata: { etag: 'W/"3"' }, ID: 1, Name: "A" }, { ID: 2 }] } }),
      supplier('W/"3"'),
    ]);
    const suppliers = s.table("Supplier");

    expect(suppliers.versionColumn).toBe("__etag");
    expect(await suppliers.findById(1 as never)).toMatchObject({ ID: 1, __etag: 'W/"3"' });
    // An entity the service sends without an ETag has no token.
    expect(
      await suppliers.findMany({ filter: {}, controls: { $select: ["ID", "__etag"] } } as never),
    ).toEqual([{ ID: 1, __etag: 'W/"3"' }, { ID: 2 }]);
    expect(
      await suppliers.findOne({ filter: { ID: 1 }, controls: { $select: ["Name"] } } as never),
    ).toEqual({ Name: "Exotic Liquids" });
    // The token is no property of the service: never asked for.
    expect(s.net.urls()).toEqual([
      "Suppliers(ID=1)",
      "Suppliers?$select=ID",
      "Suppliers(ID=1)?$select=Name,ID",
    ]);
  });

  it("refuses a filter and a sort by the token before any request", async () => {
    const s = writes("odata-v2.xml", DEMO_V2, []);
    const suppliers = s.table("Supplier");

    for (const query of [
      { filter: { __etag: 'W/"3"' }, controls: {} },
      { filter: {}, controls: { $sort: { __etag: 1 } } },
    ]) {
      expect(await rejection(() => suppliers.findMany(query as never))).toMatchObject({
        code: "INVALID_QUERY",
        errors: [{ path: "__etag", code: "FIELD_NOT_PERMITTED" }],
      });
    }
    expect(s.net.calls).toHaveLength(0);
  });

  it("sends the caller's token as If-Match, without a pre-read, and matches nothing on a 412", async () => {
    const s = writes("odata-v2.xml", DEMO_V2, [precondition(), precondition(), noContent()]);
    const suppliers = s.table("Supplier");
    const address = { Street: "1", City: "London", State: "", ZipCode: "1", Country: "UK" };

    expect(
      await suppliers.updateOne({ ID: 1, Name: "Mine", $cas: { __etag: 'W/"3"' } } as never),
    ).toEqual({ matchedCount: 0, modifiedCount: 0 });
    expect(
      await suppliers.replaceOne({
        ID: 1,
        Name: "Mine",
        Address: address,
        Concurrency: 3,
        $cas: { __etag: 'W/"3"' },
      } as never),
    ).toEqual({ matchedCount: 0, modifiedCount: 0 });
    // The current token: the write goes through.
    expect(
      await suppliers.updateOne({ ID: 1, Name: "Mine", $cas: { __etag: 'W/"4"' } } as never),
    ).toEqual({ matchedCount: 1, modifiedCount: 1 });

    expect(sent(s)).toEqual([
      ["MERGE", "Suppliers(ID=1)", 'W/"3"', { Name: "Mine" }],
      [
        "PUT",
        "Suppliers(ID=1)",
        'W/"3"',
        { ID: 1, Name: "Mine", Address: address, Concurrency: 3 },
      ],
      ["MERGE", "Suppliers(ID=1)", 'W/"4"', { Name: "Mine" }],
    ]);
  });

  it("moves with every write: the next read gives the service's new token", async () => {
    const s = writes("odata-v2.xml", DEMO_V2, [
      supplier('W/"4"'),
      noContent(),
      supplier('W/"5"', "Mine"),
    ]);
    const suppliers = s.table("Supplier");

    const { __etag } = (await suppliers.findById(1 as never)) as { __etag: string };
    await suppliers.updateOne({ ID: 1, Name: "Mine", $cas: { __etag } } as never);

    expect(await suppliers.findById(1 as never)).toMatchObject({ Name: "Mine", __etag: 'W/"5"' });
    expect(s.net.calls[1]!.headers["if-match"]).toBe('W/"4"');
  });

  it("matches nothing for an entity that is gone, and compares the token of a write with nothing to send", async () => {
    const order = () => v2One({ __metadata: { etag: 'W/"4"' }, OrderId: "1" });
    const s = writes("gateway-v2-synthetic.xml", GATEWAY, [
      v2Error(404, "", "Not found"),
      order(),
      order(),
    ]);
    const adapter = s.table("Order").getAdapter();

    expect(
      await adapter.updateOne({ OrderId: "1" }, { Country: "FR" }, undefined, 'W/"4"'),
    ).toEqual({ matchedCount: 0, modifiedCount: 0 });
    // CustomerName is computed: nothing is sent, so the token is compared with the entity's.
    const computed = { CustomerName: "typed" };
    expect(await adapter.updateOne({ OrderId: "1" }, computed, undefined, 'W/"3"')).toEqual({
      matchedCount: 0,
      modifiedCount: 0,
    });
    expect(await adapter.updateOne({ OrderId: "1" }, computed, undefined, 'W/"4"')).toEqual({
      matchedCount: 1,
      modifiedCount: 0,
    });
    expect(s.net.calls.map((call) => call.method)).toEqual(["MERGE", "GET", "GET"]);
  });

  it("leaves a token out of a create: the service issues it", async () => {
    const s = writes("odata-v2.xml", DEMO_V2, [
      created({ d: { __metadata: { etag: 'W/"1"' }, ID: 7, Name: "New" } }),
    ]);
    const adapter = s.table("Supplier").getAdapter();

    expect(await adapter.insertOne({ ID: 7, Name: "New", __etag: "mine" })).toEqual({
      insertedId: 7,
    });
    expect(s.net.calls[0]!.body).toEqual({ ID: 7, Name: "New" });
  });
});

describe("what the service model does not allow", () => {
  it("refuses a write the entity set does not allow, before any request and before init", async () => {
    let asked = 0;
    const s = writes("gateway-v2-synthetic.xml", GATEWAY, [], {
      space: { init: () => ({ headers: { "x-call": String(++asked) } }) },
    });
    const customers = s.table("Customer");
    const orders = s.table("Order");

    // A single insert reaches the adapter as `insertMany`; the refusal names the adapter method.
    const refusals: [run: () => Promise<unknown>, operation: string, message: string][] = [
      [
        () => customers.insertOne({ CustomerId: "C9" } as never),
        "insertMany",
        "CustomerSet does not allow creating entities",
      ],
      [
        () => customers.insertMany([{ CustomerId: "C8" }, { CustomerId: "C9" }] as never),
        "insertMany",
        "CustomerSet does not allow creating entities",
      ],
      [
        () => customers.updateOne({ CustomerId: "C1", City: "Berlin" } as never),
        "updateOne",
        "CustomerSet does not allow changing entities",
      ],
      [
        () => customers.replaceOne({ CustomerId: "C1" } as never),
        "replaceOne",
        "CustomerSet does not allow changing entities",
      ],
      [
        () => orders.deleteOne("1" as never),
        "deleteOne",
        "OrderSet does not allow deleting entities",
      ],
    ];
    for (const [run, operation, message] of refusals) {
      const error = await rejection(run);
      expect(error).toBeInstanceOf(ODataNotSupportedError);
      expect(error).toMatchObject(refusal(operation, message));
    }
    expect(asked).toBe(0);
    expect(s.net.calls).toHaveLength(0);
  });

  it("refuses every write to an entity set RAP declares read-only", async () => {
    const s = writes("sap-v4.xml", RAP, []);
    const adapter = s.table("order_itemsType").getAdapter();
    const key = { OrderNo: "4711", ItemNo: "0001", ScheduleNo: "000" };

    expect(await rejection(() => adapter.insertOne(key))).toMatchObject(
      refusal("insertOne", "order_items does not allow creating entities"),
    );
    expect(await rejection(() => adapter.updateOne(key, { TaxId: "X" }))).toMatchObject(
      refusal("updateOne", "order_items does not allow changing entities"),
    );
    expect(await rejection(() => adapter.deleteOne(key))).toMatchObject(
      refusal("deleteOne", "order_items does not allow deleting entities"),
    );
    expect(s.net.calls).toHaveLength(0);
  });

  it("refuses every write to a draft-enabled entity set its draft steps cannot carry", async () => {
    const s = writes("v4-features-synthetic.xml", FEATURES, []);
    const adapter = s.table("Order").getAdapter();
    const why = "its key has no IsActiveEntity, which tells a draft from its active entity";
    const message = (what: string) =>
      `Orders is draft-enabled, and its draft steps cannot carry ${what} entities: ${why}`;
    const id = { id: "6f9619ff-8b86-d011-b42d-00c04fc964ff" };

    expect(await rejection(() => adapter.insertMany([{ ...id, number: "1" }]))).toMatchObject(
      refusal("insertMany", message("creating")),
    );
    expect(await rejection(() => adapter.updateOne(id, { number: "2" }))).toMatchObject(
      refusal("updateOne", message("changing")),
    );
    expect(await rejection(() => adapter.replaceOne(id, { ...id, number: "2" }))).toMatchObject(
      refusal("replaceOne", message("changing")),
    );
    expect(s.net.calls).toHaveLength(0);
  });

  it("refuses every write to the parameters of a parameterized view", async () => {
    // As v2 `sap:semantics="parameters"` marks the entity type.
    const s = writes("northwind-v2.xml", NORTHWIND, [], {
      patch: (model) => {
        model.entityTypes[model.entitySets.Shippers!.entityType]!.parameters = true;
      },
    });
    const adapter = s.table("Shipper").getAdapter();
    const key = { ShipperID: 1 };

    expect(await rejection(() => adapter.insertMany([key]))).toMatchObject(
      refusal("insertMany", viewParameters("creating")),
    );
    expect(await rejection(() => adapter.updateOne(key, { Phone: "2" }))).toMatchObject(
      refusal("updateOne", viewParameters("changing")),
    );
    expect(await rejection(() => adapter.deleteOne(key))).toMatchObject(
      refusal("deleteOne", viewParameters("deleting")),
    );
    expect(s.net.calls).toHaveLength(0);
  });

  it("refuses a write by filter", async () => {
    const s = writes("northwind-v2.xml", NORTHWIND, []);
    const shippers = s.table("Shipper");

    expect(
      await rejection(() =>
        shippers.updateMany({ CompanyName: "A" } as never, { Phone: "2" } as never),
      ),
    ).toMatchObject(refusal("updateMany", byFilter("updateMany")));
    expect(
      await rejection(() =>
        shippers.replaceMany({ CompanyName: "A" } as never, { CompanyName: "B" } as never),
      ),
    ).toMatchObject(refusal("replaceMany", byFilter("replaceMany")));
    expect(await rejection(() => shippers.deleteMany({ CompanyName: "A" } as never))).toMatchObject(
      refusal("deleteMany", notByKey("deleteMany", '"Shippers" (ShipperID)')),
    );
    expect(s.net.calls).toHaveLength(0);
  });

  it("refuses a write whose filter does not name the whole key, and a version to compare", async () => {
    const s = writes("northwind-v2.xml", NORTHWIND, []);
    const adapter = s.table("Order_Detail").getAdapter();

    expect(await rejection(() => adapter.updateOne({ OrderID: 1 }, { Quantity: 2 }))).toMatchObject(
      refusal("updateOne", notByKey("updateOne")),
    );
    expect(
      await rejection(() =>
        adapter.replaceOne({ OrderID: 1, ProductID: { $gt: 1 } }, { Quantity: 2 }),
      ),
    ).toMatchObject(refusal("replaceOne", notByKey("replaceOne")));
    expect(
      await rejection(() => adapter.deleteOne({ $and: [{ OrderID: 1 }, { Quantity: 3 }] })),
    ).toMatchObject(refusal("deleteOne", notByKey("deleteOne")));
    expect(
      await rejection(() =>
        adapter.updateOne({ OrderID: 1, ProductID: 2 }, { Quantity: 2 }, undefined, 3),
      ),
    ).toMatchObject({
      name: "DbError",
      code: "INVALID_QUERY",
      errors: [{ path: "$cas", message: VERSION_NUMBER }],
    });
    expect(s.net.calls).toHaveLength(0);
  });
});

describe("failures of a write", () => {
  it("names the fields of the messages of a 400", async () => {
    const s = writes("gateway-v2-synthetic.xml", GATEWAY, [
      json(
        {
          error: {
            code: "ZSD/012",
            message: { lang: "en", value: "Customer C9 does not exist" },
            innererror: {
              errordetails: [
                { code: "ZSD/012", message: "Customer C9 does not exist", target: "CustomerId" },
                { code: "ZSD/020", message: "Country is blocked", target: "Country" },
              ],
            },
          },
        },
        { status: 400 },
      ),
    ]);

    const error = await rejection(() =>
      s.table("Order").insertOne({ OrderId: "", CustomerId: "C9", Country: "XX" } as never),
    );

    // The leading message is the error's message; each message with a target is an entry at its
    // field, the one repeating the leading message included.
    expect(error).toMatchObject({
      code: "INVALID_QUERY",
      message: "Customer C9 does not exist",
      errors: [
        { path: "CustomerId", message: "Customer C9 does not exist", code: "ZSD/012" },
        { path: "Country", message: "Country is blocked", code: "ZSD/020" },
      ],
    });
    expect((error as DbError).errors).toHaveLength(2);
  });

  it("keeps the code of a write the engine refuses", async () => {
    const s = writes("northwind-v2.xml", NORTHWIND, []);
    const adapter = s.table("Shipper").getAdapter();

    const error = await rejection(() => adapter.insertOne({ CompanyName: "A", Nope: 1 }));

    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({
      code: "INVALID_QUERY",
      errors: [
        {
          path: "Nope",
          code: "UNKNOWN_PROPERTY",
          message: '"Nope": NorthwindModel.Shipper has no property "Nope"',
        },
      ],
      cause: { name: "ODataWriteError", code: "UNKNOWN_PROPERTY" },
    });
    expect(s.net.calls).toHaveLength(0);
  });

  it("answers a 409 of the service as a conflict, with its message", async () => {
    const s = writes("northwind-v4.xml", NORTHWIND_V4, [
      json({ error: { code: "409", message: "Entity already exists" } }, { status: 409 }),
    ]);

    const error = await rejection(() =>
      s.table("Shipper").insertOne({ ShipperID: 1, CompanyName: "A" } as never),
    );

    // A message that names no field is the error's message, and an entry at "" for its code.
    expect(error).toMatchObject({
      code: "CONFLICT",
      message: "Entity already exists",
      errors: [{ path: "", message: "Entity already exists", code: "409" }],
    });
  });

  it.each([
    ["v4", undefined],
    ["v2", "/#TRANSIENT#"],
  ])("answers two messages of the service with the fields they name (%s)", async (_v, target) => {
    // CAP: a summary (without a target on v4, with `/#TRANSIENT#` through its v2 adapter) and the
    // messages of the fields as details.
    const s = writes("northwind-v4.xml", NORTHWIND_V4, [
      json(
        {
          error: {
            code: "400",
            message: "Multiple errors occurred, see details below.",
            ...(target ? { target } : {}),
            details: [
              { code: "400", message: "This name is not allowed", target: "CompanyName" },
              { code: "400", message: "This phone is not allowed", target: "Phone" },
            ],
          },
        },
        { status: 400 },
      ),
    ]);

    const error = await rejection(() =>
      s.table("Shipper").insertOne({ ShipperID: 1, CompanyName: "A", Phone: "x" } as never),
    );

    expect(error).toMatchObject({
      code: "INVALID_QUERY",
      message: "Multiple errors occurred, see details below.",
    });
    // The summary names no field: at "" with its code, alike on v2 and v4.
    expect((error as DbError).errors.map((entry) => entry.path)).toEqual([
      "",
      "CompanyName",
      "Phone",
    ]);
  });

  it('answers a conflict with a pseudo target with its code at "" (v2)', async () => {
    const s = writes("northwind-v4.xml", NORTHWIND_V4, [
      json(
        { error: { code: "409", message: "The shipper is locked", target: "/#TRANSIENT#" } },
        { status: 409 },
      ),
    ]);

    const error = await rejection(() =>
      s.table("Shipper").updateOne({ ShipperID: 1, Phone: "2" } as never),
    );

    expect(error).toMatchObject({
      code: "CONFLICT",
      message: "The shipper is locked",
      errors: [{ path: "", message: "The shipper is locked", code: "409" }],
    });
  });

  it("answers a failure of the service STORE_FAILED, its answer in the cause", async () => {
    const s = writes("northwind-v2.xml", NORTHWIND, [v2Error(500, "SY/530", "Dump")]);

    expect(await rejection(() => s.table("Shipper").deleteOne(1 as never))).toMatchObject({
      name: "DbError",
      code: "STORE_FAILED",
      cause: { status: 500, code: "SY/530" },
    });
  });
});

describe("the context of a write", () => {
  it("makes every request of a write with what init returns for it, once per write", async () => {
    const anna = createSession();
    const ben = createSession();
    let current = { name: "anna", session: anna };
    let asked = 0;
    const token = (value: string) => text("", { headers: { "x-csrf-token": value } });
    const s = stack(
      "odata-v2.xml",
      DEMO_V2,
      [
        // anna: ETag read (the service starts her session), CSRF token, write
        supplierRow('W/"1"', "A1"),
        token("T-ANNA"),
        noContent(),
        // ben: the same in his own session
        supplierRow('W/"2"', "B1"),
        token("T-BEN"),
        noContent(),
        // anna again: her cookie and token are kept in her session
        supplierRow('W/"3"'),
        noContent(),
      ],
      {
        space: {
          init: () => {
            asked++;
            return {
              session: current.session,
              headers: { Authorization: `Bearer ${current.name}` },
            };
          },
        },
      },
    );
    const suppliers = s.table("Supplier");

    await suppliers.updateOne({ ID: 1, Name: "A" } as never);
    current = { name: "ben", session: ben };
    await suppliers.deleteOne(1 as never);
    current = { name: "anna", session: anna };
    await suppliers.updateOne({ ID: 1, Name: "B" } as never);

    expect(asked).toBe(3);
    expect(
      s.net.calls.map((call) => [
        call.method,
        call.headers.authorization,
        call.headers.cookie,
        call.headers["x-csrf-token"],
      ]),
    ).toEqual([
      ["GET", "Bearer anna", undefined, undefined],
      ["HEAD", "Bearer anna", "SAP_SESSIONID=A1", "fetch"],
      ["MERGE", "Bearer anna", "SAP_SESSIONID=A1", "T-ANNA"],
      ["GET", "Bearer ben", undefined, undefined],
      ["HEAD", "Bearer ben", "SAP_SESSIONID=B1", "fetch"],
      ["DELETE", "Bearer ben", "SAP_SESSIONID=B1", "T-BEN"],
      ["GET", "Bearer anna", "SAP_SESSIONID=A1", undefined],
      ["MERGE", "Bearer anna", "SAP_SESSIONID=A1", "T-ANNA"],
    ]);
  });

  it("keeps a session per credential by itself: two credentials never share one or its CSRF token", async () => {
    let user = "anna";
    const token = (value: string) => text("", { headers: { "x-csrf-token": value } });
    const s = stack(
      "odata-v2.xml",
      DEMO_V2,
      [
        supplierRow('W/"1"', "A1"),
        token("T-ANNA"),
        noContent(),
        supplierRow('W/"2"', "B1"),
        token("T-BEN"),
        noContent(),
        supplierRow('W/"3"'),
        noContent(),
      ],
      // Only credentials: the space finds the session for them.
      { space: { init: () => ({ headers: { Authorization: `Bearer ${user}` } }) } },
    );
    const suppliers = s.table("Supplier");

    await suppliers.updateOne({ ID: 1, Name: "A" } as never);
    user = "ben";
    await suppliers.deleteOne(1 as never);
    user = "anna";
    await suppliers.updateOne({ ID: 1, Name: "B" } as never);

    expect(
      s.net.calls.map((call) => [
        call.method,
        call.headers.authorization,
        call.headers.cookie,
        call.headers["x-csrf-token"],
      ]),
    ).toEqual([
      ["GET", "Bearer anna", undefined, undefined],
      ["HEAD", "Bearer anna", "SAP_SESSIONID=A1", "fetch"],
      ["MERGE", "Bearer anna", "SAP_SESSIONID=A1", "T-ANNA"],
      ["GET", "Bearer ben", undefined, undefined],
      ["HEAD", "Bearer ben", "SAP_SESSIONID=B1", "fetch"],
      ["DELETE", "Bearer ben", "SAP_SESSIONID=B1", "T-BEN"],
      ["GET", "Bearer anna", "SAP_SESSIONID=A1", undefined],
      ["MERGE", "Bearer anna", "SAP_SESSIONID=A1", "T-ANNA"],
    ]);
  });

  it("says that a session is required when a write without one keeps failing its CSRF check", async () => {
    const token = (value: string) =>
      text("", { headers: { "x-csrf-token": value, "set-cookie": "SAP_SESSIONID=X; path=/" } });
    const refused = () =>
      json(
        { error: { code: "", message: { lang: "en", value: "CSRF token validation failed" } } },
        { status: 403, headers: { "x-csrf-token": "Required" } },
      );
    const s = stack(
      "gateway-v2-synthetic.xml",
      GATEWAY,
      [token("T1"), refused(), token("T2"), refused()],
      {
        // A space that keeps no sessions: every call is stateless.
        space: { init: () => ({ headers: { Authorization: "Bearer anna" } }), sessions: false },
      },
    );

    const error = await rejection(() =>
      s.table("Order").insertOne({ OrderId: "", CustomerId: "C1" } as never),
    );

    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({ code: "STORE_FAILED" });
    const cause = (error as DbError).cause as ODataError;
    expect(cause).toBeInstanceOf(ODataError);
    expect(cause).toMatchObject({ kind: "csrf", status: 403, hint: "session-required" });
    expect(cause.message).toMatch(/call ran without a session/);
    expect(s.net.calls.map((call) => call.method)).toEqual(["HEAD", "POST", "HEAD", "POST"]);
  });

  it("lets an error of init reach the caller unchanged, before any request", async () => {
    const denied = new Error("No user in this request");
    const s = writes("northwind-v2.xml", NORTHWIND, [], {
      space: {
        init: () => {
          throw denied;
        },
      },
    });

    expect(await rejection(() => s.table("Shipper").deleteOne(1 as never))).toBe(denied);
    expect(s.net.calls).toHaveLength(0);
  });
});

function supplierRow(etag: string, cookie?: string): Response {
  return json(
    { d: { __metadata: { uri: `${DEMO_V2}/Suppliers(1)`, etag }, ID: 1, Concurrency: 1 } },
    cookie ? { headers: { "set-cookie": `SAP_SESSIONID=${cookie}; path=/` } } : {},
  );
}
