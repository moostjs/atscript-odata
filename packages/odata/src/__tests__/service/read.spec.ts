import { describe, expect, it } from "vite-plus/test";

import { ODataQueryError } from "../../query";
import { createSession, ODataError } from "../../transport";
import {
  gatewayV2,
  GATEWAY_ROOT,
  HOST,
  json,
  model,
  northwindV2,
  northwindV4,
  NORTHWIND_V2,
  NORTHWIND_V4,
  RAP_ROOT,
  rejection,
  sapV4,
  scriptedFetch,
  serviceOf,
  urls,
  v2Meta,
} from "./helpers";

const ORDER_ETAG = "W/\"datetime'2024-01-31T10%3A20%3A30.1230000'\"";
const orderUri = (id: string): string => `${HOST}${GATEWAY_ROOT}/OrderSet('${id}')`;

describe("read, OData v2", () => {
  it("reads a Gateway entity set: URL, envelope, values, expanded items, ETags", async () => {
    const net = scriptedFetch(
      json({
        d: {
          __count: "37",
          results: [
            {
              __metadata: v2Meta(orderUri("4500000001"), "ZDEMO_ORDERS_SRV.Order", ORDER_ETAG),
              OrderId: "4500000001",
              OrderDate: "/Date(1706659200000)/",
              NetAmount: "1234.50",
              Currency: "EUR",
              ChangedAt: "/Date(1706696430123)/",
              Items: {
                results: [
                  {
                    __metadata: v2Meta(
                      `${HOST}${GATEWAY_ROOT}/OrderItemSet(OrderId='4500000001',ItemNo='000010')`,
                      "ZDEMO_ORDERS_SRV.OrderItem",
                    ),
                    OrderId: "4500000001",
                    ItemNo: "000010",
                    Product: "P-100",
                    Order: { __deferred: { uri: `${orderUri("4500000001")}/Order` } },
                  },
                ],
              },
            },
            {
              __metadata: v2Meta(orderUri("4500000002"), "ZDEMO_ORDERS_SRV.Order"),
              OrderId: "4500000002",
              OrderDate: "/Date(1704067200000)/",
              NetAmount: "0.00",
              Currency: "USD",
              ChangedAt: null,
              Items: { results: [] },
            },
          ],
        },
      }),
    );
    const service = serviceOf(gatewayV2(), `${HOST}${GATEWAY_ROOT}/`, net, {
      query: { "sap-client": "100" },
    });

    const result = await service.read({
      entitySet: "OrderSet",
      filter: { CustomerId: "C0001", OrderDate: { $gte: "2024-01-01" } },
      select: ["OrderId", "OrderDate", "NetAmount", "ChangedAt"],
      orderBy: [{ path: "OrderDate", desc: true }],
      top: 2,
      count: true,
      expand: [{ navigation: "Items" }],
    });

    expect(net.log()).toEqual([
      `GET ${HOST}${GATEWAY_ROOT}/OrderSet?$top=2` +
        "&$filter=(CustomerId%20eq%20'C0001'%20and%20OrderDate%20ge%20datetime'2024-01-01T00:00:00')" +
        "&$select=OrderId,OrderDate,NetAmount,Currency,ChangedAt,Items" +
        "&$orderby=OrderDate%20desc&$inlinecount=allpages&$expand=Items&sap-client=100",
    ]);
    expect(net.calls[0]!.headers).toMatchObject({
      accept: "application/json",
      dataserviceversion: "2.0",
      maxdataserviceversion: "2.0",
    });
    expect(result).toEqual({
      count: 37,
      etags: [ORDER_ETAG, undefined],
      rows: [
        {
          OrderId: "4500000001",
          OrderDate: "2024-01-31",
          NetAmount: "1234.50",
          Currency: "EUR",
          ChangedAt: 1706696430123,
          Items: [{ OrderId: "4500000001", ItemNo: "000010", Product: "P-100" }],
        },
        {
          OrderId: "4500000002",
          OrderDate: "2024-01-01",
          NetAmount: "0.00",
          Currency: "USD",
          ChangedAt: null,
          Items: [],
        },
      ],
    });
  });

  it("reads Northwind: timestamps, decimals, a to-one expansion, an empty one", async () => {
    const net = scriptedFetch(
      json({
        d: {
          results: [
            {
              __metadata: v2Meta(`${NORTHWIND_V2}/Orders(10248)`, "NorthwindModel.Order"),
              OrderID: 10248,
              CustomerID: "VINET",
              OrderDate: "/Date(836438400000)/",
              ShippedDate: null,
              Freight: "32.3800",
              Customer: {
                __metadata: v2Meta(`${NORTHWIND_V2}/Customers('VINET')`, "NorthwindModel.Customer"),
                CustomerID: "VINET",
                CompanyName: "Vins et alcools Chevalier",
                Orders: { __deferred: { uri: `${NORTHWIND_V2}/Customers('VINET')/Orders` } },
              },
              Employee: null,
              Order_Details: { __deferred: { uri: `${NORTHWIND_V2}/Orders(10248)/Order_Details` } },
            },
          ],
        },
      }),
    );
    const service = serviceOf(northwindV2(), NORTHWIND_V2, net);

    const result = await service.read({
      entitySet: "Orders",
      filter: { Freight: { $gt: 10 }, ShipCountry: "France" },
      expand: [{ navigation: "Customer" }, { navigation: "Employee" }],
    });

    expect(urls(net)).toEqual([
      `${NORTHWIND_V2}/Orders?$filter=(Freight gt 10M and ShipCountry eq 'France')&$expand=Customer,Employee`,
    ]);
    expect(result).toEqual({
      rows: [
        {
          OrderID: 10248,
          CustomerID: "VINET",
          OrderDate: 836438400000,
          ShippedDate: null,
          Freight: "32.3800",
          Customer: { CustomerID: "VINET", CompanyName: "Vins et alcools Chevalier" },
          Employee: null,
        },
      ],
    });
    expect(result.count).toBeUndefined();
    expect(result.etags).toBeUndefined();
  });

  it("accepts the old envelope without `results`", async () => {
    const net = scriptedFetch(json({ d: [{ CustomerID: "ALFKI", CompanyName: "Alfreds" }] }));
    const service = serviceOf(northwindV2(), NORTHWIND_V2, net);
    expect(await service.read({ entitySet: "Customers" })).toEqual({
      rows: [{ CustomerID: "ALFKI", CompanyName: "Alfreds" }],
    });
  });
});

describe("read, OData v4", () => {
  it("reads Northwind: URL, envelope, values, nested expansions", async () => {
    const net = scriptedFetch(
      json({
        "@odata.context": `${NORTHWIND_V4}/$metadata#Orders(OrderID,OrderDate,Freight,Customer(CompanyName,CustomerID),Order_Details())`,
        "@odata.count": 77,
        value: [
          {
            "@odata.etag": 'W/"8"',
            OrderID: 10248,
            OrderDate: "1996-07-04T00:00:00Z",
            Freight: 32.38,
            Customer: { CustomerID: "VINET", CompanyName: "Vins et alcools Chevalier" },
            "Order_Details@odata.count": 3,
            Order_Details: [
              { OrderID: 10248, ProductID: 11, UnitPrice: 14, Quantity: 12, Discount: 0 },
              { OrderID: 10248, ProductID: 42, UnitPrice: 9.8, Quantity: 10, Discount: 0.15 },
            ],
          },
          {
            "@odata.etag": 'W/"3"',
            OrderID: 10251,
            OrderDate: "1996-07-08T02:00:00+02:00",
            Freight: 41.34,
            Customer: null,
            "Order_Details@odata.count": 0,
            Order_Details: [],
          },
        ],
      }),
    );
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);

    const result = await service.read({
      entitySet: "Orders",
      filter: { ShipCountry: "France", Freight: { $gt: 10 } },
      select: ["OrderID", "OrderDate", "Freight"],
      orderBy: [{ path: "OrderID" }],
      top: 2,
      skip: 4,
      count: true,
      expand: [
        { navigation: "Customer", select: ["CompanyName"] },
        { navigation: "Order_Details", top: 2, count: true },
      ],
    });

    expect(urls(net)).toEqual([
      `${NORTHWIND_V4}/Orders?$top=2&$skip=4&$filter=(ShipCountry eq 'France' and Freight gt 10)` +
        "&$select=OrderID,OrderDate,Freight&$orderby=OrderID asc&$count=true" +
        "&$expand=Customer($select=CompanyName,CustomerID),Order_Details($top=2;$count=true)",
    ]);
    expect(net.calls[0]!.headers).toMatchObject({
      accept: "application/json;IEEE754Compatible=true",
      "odata-version": "4.0",
      "odata-maxversion": "4.0",
    });
    expect(result).toEqual({
      count: 77,
      etags: ['W/"8"', 'W/"3"'],
      expandCounts: [{ Order_Details: 3 }, { Order_Details: 0 }],
      rows: [
        {
          OrderID: 10248,
          OrderDate: "1996-07-04T00:00:00Z",
          Freight: "32.38",
          Customer: { CustomerID: "VINET", CompanyName: "Vins et alcools Chevalier" },
          Order_Details: [
            { OrderID: 10248, ProductID: 11, UnitPrice: "14", Quantity: 12, Discount: 0 },
            { OrderID: 10248, ProductID: 42, UnitPrice: "9.8", Quantity: 10, Discount: 0.15 },
          ],
        },
        {
          OrderID: 10251,
          OrderDate: "1996-07-08T02:00:00+02:00",
          Freight: "41.34",
          Customer: null,
          Order_Details: [],
        },
      ],
    });
  });

  it("reads a RAP entity set: dates, decimals, control information dropped", async () => {
    const net = scriptedFetch(
      json({
        "@odata.context": "$metadata#order_items",
        "@odata.metadataEtag": 'W/"20240315101500"',
        "@odata.count": 1,
        value: [
          {
            "@odata.etag": 'W/"SADL-020240315101500C~20240315101500"',
            OrderNo: "0100000042",
            ItemNo: "0001",
            ScheduleNo: "000",
            OrderDate: "2024-03-15",
            DeliveryDate: null,
            OrderAmount: 1250.5,
            "OrderAmount@odata.type": "#Decimal",
            OrderCurrency: "EUR",
            SAP__Messages: [],
          },
        ],
      }),
    );
    const service = serviceOf(sapV4(), RAP_ROOT, net, { query: { "sap-language": "EN" } });

    const result = await service.read({
      entitySet: "order_items",
      filter: { OrderDate: { $gte: "2024-01-01" }, Partner: { $in: ["1000001", "1000002"] } },
      count: true,
    });

    expect(urls(net)).toEqual([
      `${RAP_ROOT}/order_items?$filter=(OrderDate ge 2024-01-01 and (Partner eq '1000001' or Partner eq '1000002'))&$count=true&sap-language=EN`,
    ]);
    expect(result).toEqual({
      count: 1,
      etags: ['W/"SADL-020240315101500C~20240315101500"'],
      rows: [
        {
          OrderNo: "0100000042",
          ItemNo: "0001",
          ScheduleNo: "000",
          OrderDate: "2024-03-15",
          DeliveryDate: null,
          OrderAmount: "1250.5",
          OrderCurrency: "EUR",
          SAP__Messages: [],
        },
      ],
    });
  });

  it("reads a count the service sends as text", async () => {
    const net = scriptedFetch(json({ "@odata.count": "1200", value: [] }));
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net, { dialect: "standard" });
    const result = await service.read({ entitySet: "Orders", count: true, top: 0 });
    expect(result).toEqual({ rows: [], count: 1200 });
  });
});

describe("dialects", () => {
  it("writes v4 literals and case-insensitive patterns by the dialect", async () => {
    const spec = {
      entitySet: "Orders",
      filter: { OrderDate: { $gte: "1996-07-04T00:00:00Z" }, ShipName: { $regex: "/^vins/i" } },
    };
    const sap = scriptedFetch(json({ value: [] }));
    await serviceOf(northwindV4(), NORTHWIND_V4, sap, { dialect: "sap" }).read(spec);
    expect(urls(sap)).toEqual([
      `${NORTHWIND_V4}/Orders?$filter=(OrderDate ge 1996-07-04T00:00:00Z and startswith(ShipName,'vins'))`,
    ]);
    expect(sap.calls[0]!.headers.accept).toBe("application/json;IEEE754Compatible=true");

    const standard = scriptedFetch(
      json({ value: [{ OrderID: 10248, Freight: "32.3800", OrderDate: "1996-07-04T00:00:00Z" }] }),
    );
    const service = serviceOf(northwindV4(), NORTHWIND_V4, standard, { dialect: "standard" });
    const result = await service.read(spec);
    expect(urls(standard)).toEqual([
      `${NORTHWIND_V4}/Orders?$filter=(OrderDate ge 1996-07-04T00:00:00Z and startswith(tolower(ShipName),tolower('vins')))`,
    ]);
    expect(standard.calls[0]!.headers.accept).toBe("application/json;IEEE754Compatible=true");
    expect(result.rows).toEqual([
      { OrderID: 10248, Freight: "32.3800", OrderDate: "1996-07-04T00:00:00Z" },
    ]);
  });

  it("writes v2 numeric literals and null checks by the dialect", async () => {
    const spec = {
      entitySet: "Orders",
      filter: { Freight: { $gt: 10 }, ShipRegion: { $exists: false } },
    };
    const sap = scriptedFetch(json({ d: { results: [] } }));
    await serviceOf(northwindV2(), NORTHWIND_V2, sap, { dialect: "sap" }).read(spec);
    const standard = scriptedFetch(json({ d: { results: [] } }));
    await serviceOf(northwindV2(), NORTHWIND_V2, standard, { dialect: "standard" }).read(spec);
    expect(urls(sap)).toEqual([
      `${NORTHWIND_V2}/Orders?$filter=(Freight gt 10 and (ShipRegion eq '' or ShipRegion eq null))`,
    ]);
    expect(urls(standard)).toEqual([
      `${NORTHWIND_V2}/Orders?$filter=(Freight gt 10M and ShipRegion eq null)`,
    ]);
  });

  it("sends a v2 search as SAP Gateway's `search` under either preset", async () => {
    const net = scriptedFetch(json({ d: { results: [] } }), json({ d: { results: [] } }));
    const spec = { entitySet: "CustomerSet", search: "acme & co" };
    await serviceOf(gatewayV2(), GATEWAY_ROOT, net, { dialect: "sap" }).read(spec);
    await serviceOf(gatewayV2(), GATEWAY_ROOT, net, { dialect: "standard" }).read(spec);
    expect(net.log()).toEqual([
      `GET ${GATEWAY_ROOT}/CustomerSet?search=acme%20%26%20co`,
      `GET ${GATEWAY_ROOT}/CustomerSet?search=acme%20%26%20co`,
    ]);
  });
});

describe("a filter that matches nothing", () => {
  it("answers empty without calling the service", async () => {
    const net = scriptedFetch();
    const service = serviceOf(gatewayV2(), GATEWAY_ROOT, net);
    const filter = { CustomerId: { $in: [] } };
    expect(await service.read({ entitySet: "OrderSet", filter })).toEqual({ rows: [] });
    expect(await service.read({ entitySet: "OrderSet", filter, count: true })).toEqual({
      rows: [],
      count: 0,
    });
    const v4 = serviceOf(northwindV4(), NORTHWIND_V4, net);
    expect(await v4.read({ entitySet: "Orders", filter: { $or: [] }, count: true })).toEqual({
      rows: [],
      count: 0,
    });
    expect(net.calls).toEqual([]);
  });
});

describe("errors", () => {
  it("lets a query error through unchanged, before any call", async () => {
    const net = scriptedFetch();
    const service = serviceOf(gatewayV2(), GATEWAY_ROOT, net);
    const unknown = await rejection(() => service.read({ entitySet: "Nope" }));
    expect(unknown).toBeInstanceOf(ODataQueryError);
    expect(unknown).toMatchObject({ code: "UNKNOWN_ENTITY_SET", path: "Nope" });
    expect(net.calls).toEqual([]);
  });

  it("sends a read without the filter the set declares mandatory, and passes a 400 on", async () => {
    // OrderSet declares sap:requires-filter; most such sets answer all the same.
    const message = "Specify a customer";
    const net = scriptedFetch(
      json({ d: { results: [] } }),
      json(
        { error: { code: "ZORDERS/001", message: { lang: "en", value: message } } },
        { status: 400 },
      ),
    );
    const service = serviceOf(gatewayV2(), GATEWAY_ROOT, net);
    expect(await service.read({ entitySet: "OrderSet" })).toEqual({ rows: [] });
    const refused = await rejection(() => service.read({ entitySet: "OrderSet" }));
    expect(refused).toBeInstanceOf(ODataError);
    expect(refused).toMatchObject({ status: 400, code: "ZORDERS/001", message });
    expect(urls(net)).toEqual([`${GATEWAY_ROOT}/OrderSet`, `${GATEWAY_ROOT}/OrderSet`]);
  });

  it("lets a service error through unchanged", async () => {
    const net = scriptedFetch(
      json(
        {
          error: {
            code: "/IWBEP/CM_MGW_RT/020",
            message: { lang: "en", value: "Resource not found for segment 'CustomerSet'" },
          },
        },
        { status: 404 },
      ),
      json({ error: { code: "SY/530", message: "Dump" } }, { status: 500 }),
    );
    const service = serviceOf(gatewayV2(), GATEWAY_ROOT, net);
    const missing = await rejection(() => service.read({ entitySet: "CustomerSet" }));
    expect(missing).toBeInstanceOf(ODataError);
    expect(missing).toMatchObject({
      kind: "http",
      status: 404,
      code: "/IWBEP/CM_MGW_RT/020",
      message: "Resource not found for segment 'CustomerSet'",
    });
    const failed = await rejection(() => service.read({ entitySet: "CustomerSet" }));
    expect(failed).toMatchObject({ name: "ODataError", status: 500, code: "SY/530" });
  });

  it("refuses a body that is not a collection", async () => {
    const net = scriptedFetch(json({ value: [] }));
    const service = serviceOf(gatewayV2(), GATEWAY_ROOT, net);
    const error = await rejection(() => service.read({ entitySet: "CustomerSet" }));
    expect(error).toMatchObject({ name: "ODataPayloadError", code: "INVALID_PAYLOAD" });
  });
});

describe("read options", () => {
  it("applies the service defaults and the overrides of a call", async () => {
    const net = scriptedFetch(json({ d: { results: [] } }), json({ d: { results: [] } }));
    const service = serviceOf(gatewayV2(), GATEWAY_ROOT, net, { read: { selectUnits: false } });
    const spec = { entitySet: "OrderSet", filter: { CustomerId: "C1" }, select: ["NetAmount"] };
    await service.read(spec);
    await service.read(spec, { read: { selectUnits: true } });
    expect(urls(net)).toEqual([
      `${GATEWAY_ROOT}/OrderSet?$filter=CustomerId eq 'C1'&$select=NetAmount,OrderId`,
      `${GATEWAY_ROOT}/OrderSet?$filter=CustomerId eq 'C1'&$select=NetAmount,Currency,OrderId`,
    ]);
  });

  it("refuses what the entity set does not allow, before any call", async () => {
    const net = scriptedFetch();
    const service = serviceOf(gatewayV2(), GATEWAY_ROOT, net);
    const spec = { entitySet: "CustomerSet", count: true };
    expect(await rejection(() => service.read(spec))).toMatchObject({ code: "NOT_COUNTABLE" });
    expect(await rejection(() => service.count(spec))).toMatchObject({ code: "NOT_COUNTABLE" });
    net.done();
  });
});

describe("what a call carries to the transport", () => {
  it("sends the headers of the service and of the call", async () => {
    const net = scriptedFetch(json({ d: { results: [] } }), json({ d: { results: [] } }));
    const seen: string[] = [];
    const service = serviceOf(gatewayV2(), GATEWAY_ROOT, net, {
      headers: (request) => {
        seen.push(request.path);
        return { Authorization: "Bearer user-1", "sap-language": "EN" };
      },
    });
    await service.read({ entitySet: "CustomerSet" }, { headers: { "sap-language": "DE" } });
    await service.read({ entitySet: "CustomerSet" });
    expect(seen).toEqual(["CustomerSet", "CustomerSet"]);
    expect(net.calls[0]!.headers).toMatchObject({
      authorization: "Bearer user-1",
      "sap-language": "DE",
    });
    expect(net.calls[1]!.headers["sap-language"]).toBe("EN");
  });

  it("keeps cookies in the session of the call, and nowhere else", async () => {
    const reply = (): Response =>
      json(
        { d: { results: [] } },
        { headers: { "set-cookie": "SAP_SESSIONID_X01_100=abc; path=/; secure; HttpOnly" } },
      );
    const net = scriptedFetch(reply(), reply(), reply());
    const service = serviceOf(gatewayV2(), `${HOST}${GATEWAY_ROOT}`, net);
    const session = createSession();
    await service.read({ entitySet: "CustomerSet" }, { session });
    await service.read({ entitySet: "CustomerSet" }, { session });
    await service.read({ entitySet: "CustomerSet" });
    expect(session.cookies).toEqual({ [HOST]: { SAP_SESSIONID_X01_100: "abc" } });
    expect(net.calls.map((call) => call.headers.cookie)).toEqual([
      undefined,
      "SAP_SESSIONID_X01_100=abc",
      undefined,
    ]);
  });

  it("passes the signal on, and an abort back", async () => {
    const controller = new AbortController();
    const net = scriptedFetch((call) => {
      controller.abort();
      call.signal!.throwIfAborted();
      return json({ d: { results: [] } });
    });
    const service = serviceOf(gatewayV2(), GATEWAY_ROOT, net, { credentials: "include" });
    const error = await rejection(() =>
      service.read({ entitySet: "CustomerSet" }, { signal: controller.signal }),
    );
    expect(net.calls[0]!.signal).toBe(controller.signal);
    expect(net.calls[0]!.credentials).toBe("include");
    expect(error).toMatchObject({ name: "ODataError", kind: "aborted" });
  });
});

describe("search: false", () => {
  it("takes a v4 set without SearchRestrictions as not searchable, refused before any request", async () => {
    const net = scriptedFetch(json({ value: [] }));
    expect(
      serviceOf(northwindV4(), NORTHWIND_V4, net).model.entitySets.Orders!.capabilities,
    ).toMatchObject({ searchable: true });

    const service = serviceOf(northwindV4(), NORTHWIND_V4, net, { search: false });
    expect(service.model.entitySets.Orders!.capabilities.searchable).toBe(false);
    const refused = await rejection(() => service.read({ entitySet: "Orders", search: "Alfreds" }));
    expect(refused).toBeInstanceOf(ODataQueryError);
    expect(refused).toMatchObject({ code: "NOT_SEARCHABLE" });
    expect(net.calls).toEqual([]);
    // The rest of the read is as before.
    await service.read({ entitySet: "Orders" });
    expect(net.calls).toHaveLength(1);
  });

  it("keeps search where the metadata declares it, and takes nothing else away", () => {
    const declared = model("rap-value-help-v4-synthetic.xml");
    const service = serviceOf(declared, "/vh", scriptedFetch(), { search: false });
    expect(service.model.entitySets.CustomerVH!.capabilities.searchable).toBe(true);
    expect(service.model.entitySets.CountryVH!.capabilities.searchable).toBe(false);
    // The given model is not changed.
    const nw = northwindV4();
    serviceOf(nw, NORTHWIND_V4, scriptedFetch(), { search: false });
    expect(nw.entitySets.Orders!.capabilities.searchable).toBe(true);
  });

  it("holds for the service's value-help services too", () => {
    const main = gatewayV2();
    main.valueHelpServices = { "../vh/$metadata": { path: "../vh", model: northwindV4() } };
    const service = serviceOf(main, GATEWAY_ROOT, scriptedFetch(), { search: false });
    const help = service.valueHelpService("../vh/$metadata")!;
    expect(help.model.entitySets.Orders!.capabilities.searchable).toBe(false);
  });

  it("changes nothing on v2, whose sets are searchable only by sap:searchable", () => {
    const service = serviceOf(gatewayV2(), GATEWAY_ROOT, scriptedFetch(), { search: false });
    expect(service.model.entitySets).toEqual(gatewayV2().entitySets);
  });
});
