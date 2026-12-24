import { describe, expect, it } from "vite-plus/test";

import { ODataPayloadError } from "../../codec";
import { createSession, ODataError } from "../../transport";
import {
  changeByKey,
  isConcurrencyError,
  isNotFoundError,
  isODataWriteError,
  ODataWriteError,
  writeFailureOf,
} from "../../write";
import { tokenReply } from "../transport/helpers";
import {
  empty,
  gatewayV2,
  GATEWAY_ROOT,
  HOST,
  json,
  model,
  northwindV2,
  northwindV4,
  NORTHWIND_V2,
  NORTHWIND_V4,
  rejection,
  scriptedFetch,
  serviceOf,
  type ScriptedFetch,
  v2Meta,
} from "./helpers";

const ROOT = `${HOST}${GATEWAY_ROOT}`;
const ETAG = "W/\"datetime'2024-01-31T10%3A20%3A30.1230000'\"";
const TRIPPIN = "https://services.odata.org/TripPinRESTierService";
const NO_CSRF = { csrf: false } as const;

const bodyOf = (net: ScriptedFetch, index = 0): unknown =>
  JSON.parse(net.calls[index]!.body as string);

const orderWire = (id: string, etag = ETAG): Record<string, unknown> => ({
  __metadata: v2Meta(`${ROOT}/OrderSet('${id}')`, "ZDEMO_ORDERS_SRV.Order", etag),
  OrderId: id,
  CustomerId: "C0001",
  CustomerName: "Acme Corp",
  Country: "DE",
  Status: "",
  OrderDate: "/Date(1706659200000)/",
  NetAmount: "1234.50",
  Currency: "EUR",
  ChangedAt: "/Date(1706696430123)/",
  Items: { __deferred: { uri: `${ROOT}/OrderSet('${id}')/Items` } },
});

describe("create", () => {
  it("posts to a Gateway v2 service with a CSRF token of the session, and decodes the answer", async () => {
    const net = scriptedFetch(
      tokenReply("TOKEN-1", [["set-cookie", "SAP_SESSIONID_X01_100=abc; path=/; secure"]]),
      json(
        { d: orderWire("4500000007") },
        { status: 201, headers: { location: `${ROOT}/OrderSet('4500000007')` } },
      ),
      empty(204),
    );
    const service = serviceOf(gatewayV2(), ROOT, net, {
      query: { "sap-client": "100" },
      headers: { Authorization: "Basic dTpw" },
    });
    const session = createSession();

    const created = await service.create(
      "OrderSet",
      {
        OrderId: "",
        CustomerId: "C0001",
        CustomerName: "ignored",
        Country: "DE",
        OrderDate: "2024-01-31",
        NetAmount: "1234.50",
        Currency: "EUR",
        Items: [{ ItemNo: "000010", Product: "P-100" }],
      },
      { session },
    );

    expect(net.log()).toEqual([
      `HEAD ${ROOT}/?sap-client=100`,
      `POST ${ROOT}/OrderSet?sap-client=100`,
    ]);
    expect(net.calls[0]!.rawHeaders).toEqual({
      "X-CSRF-Token": "fetch",
      Authorization: "Basic dTpw",
    });
    expect(net.calls[1]!.rawHeaders).toEqual({
      Accept: "application/json",
      DataServiceVersion: "2.0",
      MaxDataServiceVersion: "2.0",
      "X-CSRF-Token": "TOKEN-1",
      "Content-Type": "application/json",
      Authorization: "Basic dTpw",
      Cookie: "SAP_SESSIONID_X01_100=abc",
    });
    expect(bodyOf(net, 1)).toEqual({
      CustomerId: "C0001",
      Country: "DE",
      OrderDate: "/Date(1706659200000)/",
      NetAmount: "1234.50",
      Currency: "EUR",
      Items: [{ ItemNo: "000010", Product: "P-100" }],
    });
    expect(created).toEqual({
      row: {
        OrderId: "4500000007",
        CustomerId: "C0001",
        CustomerName: "Acme Corp",
        Country: "DE",
        Status: "",
        OrderDate: "2024-01-31",
        NetAmount: "1234.50",
        Currency: "EUR",
        ChangedAt: 1706696430123,
      },
      etag: ETAG,
      key: { OrderId: "4500000007" },
      location: `${ROOT}/OrderSet('4500000007')`,
      dropped: ["OrderId", "CustomerName"],
    });
    expect(session.csrf[ROOT]?.token).toBe("TOKEN-1");

    // The token and the cookie of the session serve the next write.
    await service.update("OrderSet", { OrderId: "4500000007" }, { Country: "FR" }, { session });
    expect(net.calls[2]!.method).toBe("MERGE");
    expect(net.calls[2]!.headers).toMatchObject({
      "x-csrf-token": "TOKEN-1",
      cookie: "SAP_SESSIONID_X01_100=abc",
    });
    net.done();
  });

  it("posts to a v4 service by the standard dialect, with related entities", async () => {
    const net = scriptedFetch(
      json({ value: [] }, { headers: { "x-csrf-token": "TOKEN-G" } }),
      json(
        {
          "@odata.context": "$metadata#Orders(Order_Details())/$entity",
          "@odata.etag": 'W/"1"',
          OrderID: 11078,
          CustomerID: "VINET",
          OrderDate: "1996-07-04T00:00:00Z",
          Freight: "32.38",
          Order_Details: [{ OrderID: 11078, ProductID: 11, UnitPrice: "14.00", Quantity: 12 }],
        },
        { status: 201, headers: { location: `${NORTHWIND_V4}/Orders(11078)` } },
      ),
    );
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    const created = await service.create(
      "Orders",
      {
        CustomerID: "VINET",
        OrderDate: "1996-07-04T00:00:00Z",
        Freight: "32.38",
        Order_Details: [{ ProductID: 11, UnitPrice: "14.00", Quantity: 12 }],
      },
      { write: { returnEntity: true } },
    );

    expect(net.log()).toEqual([`HEAD ${NORTHWIND_V4}/`, `POST ${NORTHWIND_V4}/Orders`]);
    expect(net.calls[1]!.rawHeaders).toEqual({
      Accept: "application/json;IEEE754Compatible=true",
      "OData-Version": "4.0",
      "OData-MaxVersion": "4.0",
      "X-CSRF-Token": "TOKEN-G",
      "Content-Type": "application/json;IEEE754Compatible=true",
      Prefer: "return=representation",
    });
    expect(bodyOf(net, 1)).toEqual({
      CustomerID: "VINET",
      OrderDate: "1996-07-04T00:00:00Z",
      Freight: "32.38",
      Order_Details: [{ ProductID: 11, UnitPrice: "14.00", Quantity: 12 }],
    });
    expect(created).toEqual({
      row: {
        OrderID: 11078,
        CustomerID: "VINET",
        OrderDate: "1996-07-04T00:00:00Z",
        Freight: "32.38",
        Order_Details: [{ OrderID: 11078, ProductID: 11, UnitPrice: "14.00", Quantity: 12 }],
      },
      etag: 'W/"1"',
      key: { OrderID: 11078 },
      location: `${NORTHWIND_V4}/Orders(11078)`,
    });
  });

  it("answers with the key when the service returns no content", async () => {
    const net = scriptedFetch(
      empty(204, {
        "OData-EntityId": `${NORTHWIND_V4}/Orders(11079)`,
        Location: `${NORTHWIND_V4}/Orders(11079)`,
        ETag: 'W/"1"',
        "Preference-Applied": "return=minimal",
      }),
    );
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net, {
      ...NO_CSRF,
      dialect: "sap",
      write: { returnEntity: false },
    });
    const created = await service.create("Orders", { CustomerID: "VINET", Freight: "32.38" });
    expect(net.calls[0]!.rawHeaders).toEqual({
      Accept: "application/json;IEEE754Compatible=true",
      "OData-Version": "4.0",
      "OData-MaxVersion": "4.0",
      "Content-Type": "application/json;IEEE754Compatible=true",
      Prefer: "return=minimal",
    });
    // IEEE754Compatible, under the sap dialect too: decimals as strings.
    expect(bodyOf(net)).toEqual({ CustomerID: "VINET", Freight: "32.38" });
    expect(created).toEqual({
      key: { OrderID: 11079 },
      etag: 'W/"1"',
      location: `${NORTHWIND_V4}/Orders(11079)`,
    });
  });
});

describe("create answered with something other than the entity", () => {
  const airline = { AirlineCode: "ZZ", Name: "Probe Air" };

  it("rejects a redirect instead of following it, so no other answer is taken for the create", async () => {
    const net = scriptedFetch(
      new Response(null, { status: 302, headers: { location: `${TRIPPIN}/(S(new))/Airlines` } }),
    );
    const service = serviceOf(model("TripPinRESTierService.xml"), TRIPPIN, net, NO_CSRF);
    const error = await rejection(() => service.create("Airlines", airline));
    expect(error).toBeInstanceOf(ODataError);
    expect(error).toMatchObject({ kind: "unexpected-content", status: 302 });
    expect(net.log()).toEqual([`POST ${TRIPPIN}/Airlines`]);
  });

  it("rejects a collection answer instead of resolving with the payload's key", async () => {
    const net = scriptedFetch(
      json({
        "@odata.context": `${TRIPPIN}/$metadata#Airlines`,
        value: [{ AirlineCode: "AA", Name: "American Airlines" }],
      }),
    );
    const service = serviceOf(model("TripPinRESTierService.xml"), TRIPPIN, net, NO_CSRF);
    const error = await rejection(() => service.create("Airlines", airline));
    expect(error).toBeInstanceOf(ODataPayloadError);
  });
});

describe("update and replace", () => {
  it("merges on v2 with the ETag given, and answers with the new one", async () => {
    const newTag = "W/\"datetime'2024-02-01T08%3A00%3A00.0000000'\"";
    const net = scriptedFetch(empty(204, { etag: newTag }), empty(204, { etag: newTag }));
    const patch = { Country: "FR", Status: "B", CustomerName: "ignored", ChangedAt: 1 };

    const verb = serviceOf(gatewayV2(), ROOT, net, NO_CSRF);
    const updated = await verb.update("OrderSet", { OrderId: "4500000001" }, patch, { etag: ETAG });
    const tunnel = serviceOf(gatewayV2(), ROOT, net, { ...NO_CSRF, merge: "tunnel" });
    await tunnel.update("OrderSet", { OrderId: "4500000001" }, patch, { etag: "*" });

    expect(net.log()).toEqual([
      `MERGE ${ROOT}/OrderSet(OrderId='4500000001')`,
      `POST ${ROOT}/OrderSet(OrderId='4500000001')`,
    ]);
    expect(net.calls[0]!.rawHeaders).toEqual({
      Accept: "application/json",
      DataServiceVersion: "2.0",
      MaxDataServiceVersion: "2.0",
      "Content-Type": "application/json",
      "If-Match": ETAG,
    });
    expect(net.calls[1]!.rawHeaders).toMatchObject({ "If-Match": "*", "X-HTTP-Method": "MERGE" });
    expect(bodyOf(net)).toEqual({ Country: "FR", Status: "B" });
    expect(updated).toEqual({ etag: newTag, dropped: ["CustomerName", "ChangedAt"] });
  });

  it("patches on v4 and returns the entity when asked", async () => {
    const net = scriptedFetch(
      json({
        "@odata.etag": 'W/"2"',
        OrderID: 10248,
        ProductID: 11,
        Quantity: 5,
        UnitPrice: "14.00",
      }),
      empty(204, { ETag: 'W/"3"' }),
    );
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net, NO_CSRF);
    const key = { OrderID: 10248, ProductID: 11 };
    const asked = await service.update(
      "Order_Details",
      key,
      { Quantity: 5 },
      {
        etag: 'W/"1"',
        write: { returnEntity: true },
      },
    );
    const plain = await service.update("Order_Details", key, { Quantity: 6 });

    expect(net.log()).toEqual([
      `PATCH ${NORTHWIND_V4}/Order_Details(OrderID=10248,ProductID=11)`,
      `PATCH ${NORTHWIND_V4}/Order_Details(OrderID=10248,ProductID=11)`,
    ]);
    expect(net.calls[0]!.rawHeaders).toEqual({
      Accept: "application/json;IEEE754Compatible=true",
      "OData-Version": "4.0",
      "OData-MaxVersion": "4.0",
      "Content-Type": "application/json;IEEE754Compatible=true",
      "If-Match": 'W/"1"',
      Prefer: "return=representation",
    });
    expect(net.calls[1]!.headers).not.toHaveProperty("if-match");
    expect(net.calls[1]!.headers).not.toHaveProperty("prefer");
    expect(bodyOf(net)).toEqual({ Quantity: 5 });
    expect(asked).toEqual({
      row: { OrderID: 10248, ProductID: 11, Quantity: 5, UnitPrice: "14.00" },
      etag: 'W/"2"',
      key,
    });
    expect(plain).toEqual({ etag: 'W/"3"' });
  });

  it("replaces with PUT on both versions", async () => {
    const net = scriptedFetch(empty(204), empty(204));
    const v2 = serviceOf(northwindV2(), NORTHWIND_V2, net, NO_CSRF);
    await v2.replace("Customers", { CustomerID: "VINET" }, { CompanyName: "Vins", City: null });
    const v4 = serviceOf(northwindV4(), NORTHWIND_V4, net, NO_CSRF);
    const replaced = await v4.replace(
      "Customers",
      { CustomerID: "VINET" },
      { CompanyName: "Vins" },
      {
        etag: 'W/"1"',
      },
    );
    expect(net.log()).toEqual([
      `PUT ${NORTHWIND_V2}/Customers(CustomerID='VINET')`,
      `PUT ${NORTHWIND_V4}/Customers(CustomerID='VINET')`,
    ]);
    expect(bodyOf(net, 0)).toEqual({ CompanyName: "Vins", City: null });
    expect(net.calls[1]!.headers["if-match"]).toBe('W/"1"');
    expect(replaced).toEqual({});
  });
});

describe("remove", () => {
  it("deletes one entity", async () => {
    const net = scriptedFetch(empty(204));
    const service = serviceOf(northwindV2(), NORTHWIND_V2, net, NO_CSRF);
    expect(await service.remove("Customers", { CustomerID: "A B" }, { etag: 'W/"1"' })).toEqual({});
    expect(net.log()).toEqual([`DELETE ${NORTHWIND_V2}/Customers(CustomerID='A%20B')`]);
    expect(net.calls[0]!.rawHeaders).toEqual({
      Accept: "application/json",
      DataServiceVersion: "2.0",
      MaxDataServiceVersion: "2.0",
      "If-Match": 'W/"1"',
    });
    expect(net.calls[0]!.body).toBeUndefined();
  });

  it("answers with the messages of the service", async () => {
    const message = { code: "ZCUST/004", message: "Customer archived", severity: "warning" };
    const net = scriptedFetch(empty(204, { "sap-message": JSON.stringify(message) }));
    const service = serviceOf(northwindV2(), NORTHWIND_V2, net, NO_CSRF);
    expect(await service.remove("Customers", { CustomerID: "VINET" })).toEqual({
      messages: [message],
    });
  });
});

describe("an update with nothing left to write", () => {
  it("sends no request and says so", async () => {
    const net = scriptedFetch(empty(204), empty(204));
    const service = serviceOf(gatewayV2(), ROOT, net, NO_CSRF);
    const key = { OrderId: "4500000001" };
    const readOnly = { OrderId: "4500000001", CustomerName: "Acme Corp", ChangedAt: 1706696430123 };

    expect(await service.update("OrderSet", key, readOnly, { etag: ETAG })).toEqual({
      dropped: ["OrderId", "CustomerName", "ChangedAt"],
      skipped: true,
    });
    expect(await service.replace("OrderSet", key, readOnly)).toEqual({
      dropped: ["OrderId", "CustomerName", "ChangedAt"],
      skipped: true,
    });
    expect(net.calls).toEqual([]);

    // One writable member, or a patch that was empty to begin with, goes out.
    expect(await service.update("OrderSet", key, { ...readOnly, Country: "FR" })).toEqual({
      dropped: ["OrderId", "CustomerName", "ChangedAt"],
    });
    expect(await service.update("OrderSet", key, {})).toEqual({});
    expect(net.calls.map((call) => JSON.parse(call.body as string))).toEqual([
      { Country: "FR" },
      {},
    ]);
  });
});

describe("failures", () => {
  const precondition = (status: number): Response =>
    json(
      {
        error: {
          code: "/IWBEP/CM_MGW_RT/061",
          message: { lang: "en", value: "Precondition failed" },
        },
      },
      { status },
    );

  it("tells a changed entity, a missing ETag and a missing entity from other failures", async () => {
    const net = scriptedFetch(
      precondition(412),
      precondition(428),
      json(
        { error: { code: "/IWBEP/CM_MGW_RT/020", message: { value: "Not found" } } },
        { status: 404 },
      ),
      json({ error: { code: "SY/530", message: { value: "Dump" } } }, { status: 500 }),
    );
    const service = serviceOf(gatewayV2(), ROOT, net, NO_CSRF);
    const key = { OrderId: "4500000001" };

    const stale = await rejection(() =>
      service.update("OrderSet", key, { Country: "FR" }, { etag: ETAG }),
    );
    expect(stale).toBeInstanceOf(ODataError);
    expect(stale).toMatchObject({ status: 412, code: "/IWBEP/CM_MGW_RT/061" });
    expect(writeFailureOf(stale)).toBe("changed");
    expect(isConcurrencyError(stale)).toBe(true);

    // The set declares optimistic concurrency; no ETag is made up for it.
    const bare = await rejection(() => service.update("OrderSet", key, { Country: "FR" }));
    expect(net.calls[1]!.headers).not.toHaveProperty("if-match");
    expect(writeFailureOf(bare)).toBe("etag-required");
    expect(isConcurrencyError(bare)).toBe(true);
    expect(isNotFoundError(bare)).toBe(false);

    const gone = await rejection(() => service.replace("OrderSet", key, { Country: "FR" }));
    expect(writeFailureOf(gone)).toBe("not-found");
    expect(isNotFoundError(gone)).toBe(true);

    const dump = await rejection(() => service.update("OrderSet", key, { Country: "FR" }));
    expect(dump).toMatchObject({ name: "ODataError", status: 500, code: "SY/530" });
    expect(writeFailureOf(dump)).toBeUndefined();
    expect(isConcurrencyError(dump)).toBe(false);
  });

  it("refuses what the model does not allow before any call", async () => {
    const net = scriptedFetch();
    const service = serviceOf(gatewayV2(), ROOT, net);
    const key = { OrderId: "1" };
    const refusals: [() => Promise<unknown>, string][] = [
      [() => service.remove("OrderSet", key), "NOT_DELETABLE"],
      [() => service.create("CustomerSet", { CustomerId: "C9" }), "NOT_INSERTABLE"],
      [() => service.update("CustomerSet", { CustomerId: "C9" }, { City: "Ulm" }), "NOT_UPDATABLE"],
      [() => service.update("OrderSet", key, { Nope: 1 }), "UNKNOWN_PROPERTY"],
      [() => service.replace("OrderSet", key, { Items: [] }), "UNSUPPORTED_DEEP_UPDATE"],
      [() => service.create("OrderSet", { NetAmount: "x" }), "INVALID_VALUE"],
      [() => service.update("OrderSet", {}, { Country: "FR" }), "INVALID_KEY"],
      [() => service.call("Nope"), "UNKNOWN_OPERATION"],
      [() => service.call("ReleaseOrder", { OrderId: "1", Nope: { a: 1 } }), "INVALID_VALUE"],
    ];
    for (const [run, code] of refusals) {
      const error = await rejection(run);
      expect(error).toBeInstanceOf(ODataWriteError);
      expect(isODataWriteError(error)).toBe(true);
      expect(error).toMatchObject({ code });
    }
    const draft = serviceOf(model("v4-features-synthetic.xml"), "/odata/v4/shop", net);
    expect(await rejection(() => draft.create("Orders", {}))).toMatchObject({
      name: "ODataWriteError",
      code: "DRAFT_NOT_SUPPORTED",
    });
    expect(net.calls).toEqual([]);
  });

  it("applies the write options of the service and of the call", async () => {
    const net = scriptedFetch(empty(204), empty(204));
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net, {
      ...NO_CSRF,
      write: { returnEntity: false },
    });
    const key = { CustomerID: "A" };
    await service.update("Customers", key, { City: "Ulm" });
    await service.update("Customers", key, { City: "Ulm" }, { write: { returnEntity: true } });
    expect(net.calls.map((call) => call.rawHeaders.Prefer)).toEqual([
      "return=minimal",
      "return=representation",
    ]);
    net.done();
  });

  it("carries the headers and the signal of the call", async () => {
    const net = scriptedFetch(empty(204));
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net, NO_CSRF);
    const { signal } = new AbortController();
    await service.update(
      "Customers",
      { CustomerID: "A" },
      { City: "Ulm" },
      {
        signal,
        headers: { "sap-language": "DE" },
      },
    );
    expect(net.calls[0]!.signal).toBe(signal);
    expect(net.calls[0]!.headers["sap-language"]).toBe("DE");
  });
});

describe("call", () => {
  it("calls a v2 function import with GET and no token, and an action with POST and one", async () => {
    const net = scriptedFetch(
      json({ d: { GetOpenOrderCount: 42 } }),
      tokenReply("TOKEN-1"),
      json(
        { d: orderWire("4500000001") },
        {
          headers: {
            "sap-message": '{"code":"ZORDER/007","message":"Order released","severity":"success"}',
          },
        },
      ),
    );
    const service = serviceOf(gatewayV2(), ROOT, net);
    expect(await service.call("GetOpenOrderCount")).toEqual({ value: 42 });

    const released = await service.call(
      "ReleaseOrder",
      { Note: "go ahead" },
      {
        bound: { entitySet: "OrderSet", key: { OrderId: "4500000001" } },
        etag: ETAG,
      },
    );
    expect(net.log()).toEqual([
      `GET ${ROOT}/GetOpenOrderCount`,
      `HEAD ${ROOT}/`,
      `POST ${ROOT}/ReleaseOrder?OrderId='4500000001'&Note='go%20ahead'`,
    ]);
    expect(net.calls[2]!.rawHeaders).toEqual({
      Accept: "application/json",
      DataServiceVersion: "2.0",
      MaxDataServiceVersion: "2.0",
      "X-CSRF-Token": "TOKEN-1",
      "If-Match": ETAG,
    });
    expect(net.calls[2]!.body).toBeUndefined();
    expect(released).toEqual({
      value: {
        OrderId: "4500000001",
        CustomerId: "C0001",
        CustomerName: "Acme Corp",
        Country: "DE",
        Status: "",
        OrderDate: "2024-01-31",
        NetAmount: "1234.50",
        Currency: "EUR",
        ChangedAt: 1706696430123,
      },
      etag: ETAG,
      messages: [{ code: "ZORDER/007", message: "Order released", severity: "success" }],
    });
  });

  it("declares a v2 action as JSON under the standard dialect, and still sends no body", async () => {
    const net = scriptedFetch(empty(204), empty(204));
    const demo = model("odata-v2-with-actions.xml");
    const parameters = { Name: "Milk", Rating: 4, Price: "3.5" };

    // Not an SAP document: the standard dialect by default.
    const standard = serviceOf(demo, "/odata/v2/demo", net, NO_CSRF);
    await standard.call("CreateProduct", parameters);
    const sap = serviceOf(demo, "/odata/v2/demo", net, { ...NO_CSRF, dialect: "sap" });
    await sap.call("CreateProduct", parameters);

    expect(net.log()).toEqual([
      "POST /odata/v2/demo/CreateProduct?Name='Milk'&Rating=4&Price=3.5M",
      "POST /odata/v2/demo/CreateProduct?Name='Milk'&Rating=4&Price=3.5",
    ]);
    expect(net.calls[0]!.rawHeaders).toEqual({
      Accept: "application/json",
      DataServiceVersion: "2.0",
      MaxDataServiceVersion: "2.0",
      "Content-Type": "application/json",
    });
    expect(net.calls[1]!.rawHeaders).toEqual({
      Accept: "application/json",
      DataServiceVersion: "2.0",
      MaxDataServiceVersion: "2.0",
    });
    expect(net.calls.map((call) => call.body)).toEqual([undefined, undefined]);
  });

  it("calls v4 functions, unbound and bound", async () => {
    const net = scriptedFetch(
      json({ "@odata.context": "$metadata#Airports/$entity", IcaoCode: "KJFK", Name: "JFK" }),
      json({ value: [{ TripId: 1, Name: "Trip in US", Budget: 3000 }] }),
      empty(204),
    );
    const service = serviceOf(model("TripPinRESTierService.xml"), TRIPPIN, net);
    const russell = { entitySet: "People", key: { UserName: "russellwhyte" } };
    expect(await service.call("GetNearestAirport", { lat: 33.63, lon: -84.42 })).toEqual({
      value: { IcaoCode: "KJFK", Name: "JFK" },
    });
    expect(
      await service.call("GetFriendsTrips", { userName: "scottketchum" }, { bound: russell }),
    ).toEqual({
      value: [{ TripId: 1, Name: "Trip in US", Budget: 3000 }],
    });
    expect(await service.call("GetFavoriteAirline", undefined, { bound: russell })).toEqual({
      value: undefined,
    });
    expect(net.log()).toEqual([
      `GET ${TRIPPIN}/GetNearestAirport(lat=33.63,lon=-84.42)`,
      `GET ${TRIPPIN}/People(UserName='russellwhyte')/Trippin.GetFriendsTrips(userName='scottketchum')`,
      `GET ${TRIPPIN}/People(UserName='russellwhyte')/Trippin.GetFavoriteAirline()`,
    ]);
    expect(net.calls[0]!.headers).not.toHaveProperty("content-type");
  });

  it("calls v4 actions with a JSON body and by the qualified name under both presets", async () => {
    const reply = (): Response => json({ "@odata.context": "$metadata#Edm.Boolean", value: true });
    const net = scriptedFetch(reply(), empty(204), reply(), empty(204));
    const russell = { entitySet: "People", key: { UserName: "russellwhyte" } };
    const trippin = model("TripPinRESTierService.xml");

    const standard = serviceOf(trippin, TRIPPIN, net, NO_CSRF);
    expect(
      await standard.call("UpdateLastName", { lastName: "O'Neil" }, { bound: russell }),
    ).toEqual({
      value: true,
    });
    expect(await standard.call("ResetDataSource")).toEqual({ value: undefined });

    const sap = serviceOf(trippin, TRIPPIN, net, { ...NO_CSRF, dialect: "sap" });
    await sap.call("UpdateLastName", { lastName: "O'Neil" }, { bound: russell, etag: 'W/"1"' });
    await sap.call("ResetDataSource");

    expect(net.log()).toEqual([
      `POST ${TRIPPIN}/People(UserName='russellwhyte')/Trippin.UpdateLastName`,
      `POST ${TRIPPIN}/ResetDataSource`,
      `POST ${TRIPPIN}/People(UserName='russellwhyte')/Trippin.UpdateLastName`,
      `POST ${TRIPPIN}/ResetDataSource`,
    ]);
    expect(bodyOf(net, 0)).toEqual({ lastName: "O'Neil" });
    expect(net.calls[0]!.rawHeaders).toEqual({
      Accept: "application/json;IEEE754Compatible=true",
      "OData-Version": "4.0",
      "OData-MaxVersion": "4.0",
      "Content-Type": "application/json;IEEE754Compatible=true",
    });
    expect(bodyOf(net, 1)).toEqual({});
    expect(bodyOf(net, 2)).toEqual({ lastName: "O'Neil" });
    expect(net.calls[2]!.rawHeaders).toEqual({
      Accept: "application/json;IEEE754Compatible=true",
      "OData-Version": "4.0",
      "OData-MaxVersion": "4.0",
      "Content-Type": "application/json;IEEE754Compatible=true",
      "If-Match": 'W/"1"',
    });
    expect(bodyOf(net, 3)).toEqual({});
  });

  it("lets a service error through, with its messages", async () => {
    const net = scriptedFetch(
      json(
        {
          error: {
            code: "ZORDER/001",
            message: "Order cannot be released",
            target: "Status",
            details: [{ code: "ZORDER/002", message: "Status is final", target: "Status" }],
          },
        },
        { status: 400 },
      ),
    );
    const service = serviceOf(model("v4-features-synthetic.xml"), "/odata/v4/shop", net, NO_CSRF);
    const error = await rejection(() =>
      service.call(
        "cancel",
        { reason: "late" },
        {
          bound: { entitySet: "Orders", key: { id: "01234567-89ab-cdef-0123-456789abcdef" } },
        },
      ),
    );
    expect(error).toBeInstanceOf(ODataError);
    expect(error).toMatchObject({
      status: 400,
      code: "ZORDER/001",
      target: "Status",
      details: [{ code: "ZORDER/002", message: "Status is final", target: "Status" }],
    });
    expect(writeFailureOf(error)).toBeUndefined();
  });
});

describe("a service that creates what an update or replace does not find", () => {
  const airline = { AirlineCode: "ZZ", Name: "New" };
  const key = { AirlineCode: "ZZ" };
  const answers = () => serviceOf(model("TripPinRESTierService.xml"), TRIPPIN, scripted(), NO_CSRF);
  const scripted = () =>
    scriptedFetch(json(airline, { status: 201 }), json(airline, { status: 201 }));

  it("says so, unless an If-Match kept it from creating", async () => {
    const service = answers();
    expect(await service.replace("Airlines", key, airline)).toMatchObject({ created: true });
    const conditional = await service.replace("Airlines", key, airline, { etag: 'W/"1"' });
    expect(conditional).not.toHaveProperty("created");
  });

  it("matches nothing: there was no entity to change", async () => {
    const service = answers();
    for (const mode of ["update", "replace"] as const) {
      const change = await changeByKey(
        (etag) => service[mode]("Airlines", key, { Name: "New" }, { etag }),
        { read: () => Promise.reject(new Error("nothing is read")) },
      );
      expect(change).toEqual({ matched: false, modified: false });
    }
  });
});

describe("changeByKey of an entity that has to meet conditions", () => {
  /** A write whose condition read answers `read`; what the write was called with. */
  async function change(read: { etag?: string } | undefined, options: object = {}) {
    const sent: unknown[] = [];
    const result = await changeByKey(
      (etag) => {
        sent.push(etag);
        return Promise.resolve({});
      },
      { read: () => Promise.resolve(read), conditional: true, ...options },
    );
    return { sent, matched: result.matched };
  }

  it("reads first and writes with that ETag, or without one where the set has none", async () => {
    expect(await change({ etag: "1" })).toEqual({ sent: ["1"], matched: true });
    expect(await change({})).toEqual({ sent: [undefined], matched: true });
    expect(await change({}, { readEtag: true })).toEqual({ sent: ["*"], matched: true });
  });

  it("writes with the caller's token after the read", async () => {
    expect(await change({ etag: "2" }, { etag: "1" })).toEqual({ sent: ["1"], matched: true });
  });

  it("writes nothing when the read finds none, with a token or without", async () => {
    expect(await change(undefined)).toEqual({ sent: [], matched: false });
    expect(await change(undefined, { etag: "1" })).toEqual({ sent: [], matched: false });
  });
});
