import { describe, expect, it } from "vite-plus/test";

import { ODataQueryError } from "../../query";
import { ODataError } from "../../transport";
import {
  gatewayV2,
  GATEWAY_ROOT,
  HOST,
  json,
  northwindV2,
  northwindV4,
  NORTHWIND_V2,
  NORTHWIND_V4,
  rejection,
  scriptedFetch,
  serviceOf,
  text,
  urls,
  v2Meta,
} from "./helpers";

const ORDER_ETAG = "W/\"datetime'2024-01-31T10%3A20%3A30.1230000'\"";
const ORDER_URI = `${HOST}${GATEWAY_ROOT}/OrderSet('4500000001')`;

const notFound = (): Response =>
  json(
    {
      error: {
        code: "/IWBEP/CM_MGW_RT/020",
        message: { lang: "en", value: "Resource not found for segment 'Order'" },
      },
    },
    { status: 404 },
  );

describe("readOne", () => {
  it("reads a v2 entity by key, with its ETag and an expansion", async () => {
    const net = scriptedFetch(
      json({
        d: {
          __metadata: v2Meta(ORDER_URI, "ZDEMO_ORDERS_SRV.Order", ORDER_ETAG),
          OrderId: "4500000001",
          CustomerId: "C0001",
          OrderDate: "/Date(1706659200000)/",
          NetAmount: "1234.50",
          Currency: "EUR",
          Quantity: "10.000",
          QuantityUnit: "PC",
          ChangedAt: "/Date(1706696430123)/",
          Items: {
            results: [
              {
                __metadata: v2Meta(`${ORDER_URI}/Items('000010')`, "ZDEMO_ORDERS_SRV.OrderItem"),
                OrderId: "4500000001",
                ItemNo: "000010",
                Product: "P-100",
              },
            ],
          },
        },
      }),
    );
    const service = serviceOf(gatewayV2(), GATEWAY_ROOT, net, { query: { "sap-client": "100" } });

    const found = await service.readOne({
      entitySet: "OrderSet",
      key: { OrderId: "4500000001" },
      expand: [{ navigation: "Items" }],
    });

    expect(net.log()).toEqual([
      `GET ${GATEWAY_ROOT}/OrderSet(OrderId='4500000001')?$expand=Items&sap-client=100`,
    ]);
    expect(found).toEqual({
      etag: ORDER_ETAG,
      row: {
        OrderId: "4500000001",
        CustomerId: "C0001",
        OrderDate: "2024-01-31",
        NetAmount: "1234.50",
        Currency: "EUR",
        Quantity: "10.000",
        QuantityUnit: "PC",
        ChangedAt: 1706696430123,
        Items: [{ OrderId: "4500000001", ItemNo: "000010", Product: "P-100" }],
      },
    });
  });

  it("reads a v4 entity by key and percent-encodes the key", async () => {
    const net = scriptedFetch(
      json({
        "@odata.context": `${NORTHWIND_V4}/$metadata#Customers(CompanyName,CustomerID)/$entity`,
        "@odata.etag": 'W/"12"',
        CustomerID: "A/B C",
        CompanyName: "Slash & Space",
      }),
    );
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    const found = await service.readOne({
      entitySet: "Customers",
      key: { CustomerID: "A/B C" },
      select: ["CompanyName"],
    });
    expect(net.log()).toEqual([
      `GET ${NORTHWIND_V4}/Customers(CustomerID='A%2FB%20C')?$select=CompanyName,CustomerID`,
    ]);
    expect(found).toEqual({
      row: { CustomerID: "A/B C", CompanyName: "Slash & Space" },
      etag: 'W/"12"',
    });
  });

  it("takes the ETag from the response header when the payload has none", async () => {
    const net = scriptedFetch(
      json({ OrderID: 10248, Freight: 32.38 }, { headers: { ETag: 'W/"77"' } }),
      json({ OrderID: 10249, Freight: 11.61 }),
    );
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    expect(await service.readOne({ entitySet: "Orders", key: { OrderID: 10248 } })).toEqual({
      row: { OrderID: 10248, Freight: "32.38" },
      etag: 'W/"77"',
    });
    expect(await service.readOne({ entitySet: "Orders", key: { OrderID: 10249 } })).toEqual({
      row: { OrderID: 10249, Freight: "11.61" },
    });
  });

  it("resolves with undefined on 404", async () => {
    const net = scriptedFetch(notFound(), text("Not Found", "text/plain", { status: 404 }));
    const v2 = serviceOf(gatewayV2(), GATEWAY_ROOT, net);
    expect(await v2.readOne({ entitySet: "OrderSet", key: { OrderId: "1" } })).toBeUndefined();
    const v4 = serviceOf(northwindV4(), NORTHWIND_V4, net);
    expect(await v4.readOne({ entitySet: "Orders", key: { OrderID: 1 } })).toBeUndefined();
    net.done();
  });

  it.each([
    [400, "http"],
    [401, "http"],
    [403, "http"],
    [500, "http"],
  ] as const)("lets a %i through", async (status, kind) => {
    const net = scriptedFetch(json({ error: { code: "ZX/001", message: "No" } }, { status }));
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    const error = await rejection(() =>
      service.readOne({ entitySet: "Orders", key: { OrderID: 1 } }),
    );
    expect(error).toBeInstanceOf(ODataError);
    expect(error).toMatchObject({ kind, status, code: "ZX/001", message: "No" });
  });

  it("lets a network failure and a login page through", async () => {
    const net = scriptedFetch(
      new TypeError("fetch failed"),
      text("<html><head><title>Logon</title></head></html>", "text/html"),
    );
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    const read = (): Promise<unknown> =>
      service.readOne({ entitySet: "Orders", key: { OrderID: 1 } });
    expect(await rejection(read)).toMatchObject({ name: "ODataError", kind: "network" });
    expect(await rejection(read)).toMatchObject({ name: "ODataError", kind: "unexpected-content" });
  });

  it("refuses a key that does not fit, and a read without one", async () => {
    const net = scriptedFetch();
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    const partial = await rejection(() =>
      service.readOne({ entitySet: "Order_Details", key: { OrderID: 1 } }),
    );
    expect(partial).toBeInstanceOf(ODataQueryError);
    expect(partial).toMatchObject({ code: "INVALID_KEY", path: "ProductID" });
    const keyless = await rejection(() =>
      service.readOne({ entitySet: "Orders" } as {
        entitySet: string;
        key: Record<string, unknown>;
      }),
    );
    expect(keyless).toMatchObject({ name: "ODataQueryError", code: "INVALID_KEY" });
    expect(net.calls).toEqual([]);
  });

  it("applies read options of the service and of the call", async () => {
    const entity = (): Response => json({ d: { OrderId: "1" } });
    const net = scriptedFetch(entity(), entity());
    const service = serviceOf(gatewayV2(), GATEWAY_ROOT, net, { read: { selectUnits: false } });
    const spec = { entitySet: "OrderSet", key: { OrderId: "1" }, select: ["NetAmount"] };
    expect(await service.readOne(spec)).toEqual({ row: { OrderId: "1" } });
    await service.readOne(spec, { read: { selectUnits: true } });
    expect(urls(net)).toEqual([
      `${GATEWAY_ROOT}/OrderSet(OrderId='1')?$select=NetAmount,OrderId`,
      `${GATEWAY_ROOT}/OrderSet(OrderId='1')?$select=NetAmount,Currency,OrderId`,
    ]);
  });
});

describe("count", () => {
  it("asks /$count and reads the plain-text answer (v2)", async () => {
    const net = scriptedFetch(text("37"));
    const service = serviceOf(gatewayV2(), GATEWAY_ROOT, net, { query: { "sap-client": "100" } });
    const total = await service.count({
      entitySet: "OrderSet",
      filter: { CustomerId: "C0001", Status: { $ne: "X" } },
      top: 10,
      orderBy: [{ path: "OrderDate" }],
    });
    expect(total).toBe(37);
    expect(net.log()).toEqual([
      `GET ${GATEWAY_ROOT}/OrderSet/$count?$filter=(CustomerId%20eq%20'C0001'%20and%20Status%20ne%20'X')&sap-client=100`,
    ]);
    expect(net.calls[0]!.headers).toMatchObject({
      accept: "text/plain, application/json;q=0.5",
      dataserviceversion: "2.0",
    });
  });

  it("asks /$count with a search (v4)", async () => {
    const net = scriptedFetch(text("﻿12\n", "text/plain;charset=utf-8"));
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    expect(await service.count({ entitySet: "Products", search: "tofu" })).toBe(12);
    expect(urls(net)).toEqual([`${NORTHWIND_V4}/Products/$count?$search="tofu"`]);
  });

  it("answers 0 without a call when the filter matches nothing", async () => {
    const net = scriptedFetch();
    const service = serviceOf(northwindV2(), NORTHWIND_V2, net);
    expect(await service.count({ entitySet: "Orders", filter: { OrderID: { $in: [] } } })).toBe(0);
    expect(net.calls).toEqual([]);
  });

  it("carries session-less call options and lets errors through", async () => {
    const net = scriptedFetch(json({ error: { code: "X", message: "Denied" } }, { status: 403 }));
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    const error = await rejection(() =>
      service.count({ entitySet: "Orders" }, { headers: { "sap-language": "DE" } }),
    );
    expect(error).toMatchObject({ name: "ODataError", status: 403, message: "Denied" });
    expect(net.calls[0]!.headers["sap-language"]).toBe("DE");
    expect(
      await rejection(() =>
        serviceOf(gatewayV2(), GATEWAY_ROOT, net).count({ entitySet: "CustomerSet" }),
      ),
    ).toMatchObject({ name: "ODataQueryError", code: "NOT_COUNTABLE" });
  });

  it("asks /$count after a read that asked for its count and got none, with its filter and search", async () => {
    const net = scriptedFetch(json({ value: [{ ProductID: 1 }] }), text("41"), json({ value: [] }));
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    const spec = {
      entitySet: "Products",
      filter: { Discontinued: false },
      search: "tofu",
      select: ["ProductID"],
      orderBy: [{ path: "ProductID" }],
      top: 1,
      skip: 3,
    };
    const counted = await service.read({ ...spec, count: true });
    expect(counted.count).toBe(41);
    // Without `count` nothing more is asked.
    expect((await service.read(spec)).count).toBeUndefined();
    expect(urls(net)).toEqual([
      `${NORTHWIND_V4}/Products?$top=1&$skip=3&$filter=Discontinued eq false&$select=ProductID&$search="tofu"&$orderby=ProductID asc&$count=true`,
      `${NORTHWIND_V4}/Products/$count?$filter=Discontinued eq false&$search="tofu"`,
      `${NORTHWIND_V4}/Products?$top=1&$skip=3&$filter=Discontinued eq false&$select=ProductID&$search="tofu"&$orderby=ProductID asc`,
    ]);
  });

  it.each([["many"], [""], ["-1"], ["1.5"], ['{"d":{}}']])(
    "refuses an answer that is not a count: %j",
    async (body) => {
      const net = scriptedFetch(text(body));
      const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
      const error = await rejection(() => service.count({ entitySet: "Orders" }));
      expect(error).toMatchObject({
        name: "ODataPayloadError",
        message: "Not a $count response: expected a non-negative whole number",
      });
    },
  );
});
