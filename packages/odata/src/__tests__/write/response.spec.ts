import { describe, expect, it } from "vite-plus/test";

import type { ODataResponse } from "../../protocol";
import { ODataError } from "../../transport";
import {
  isConcurrencyError,
  isNotFoundError,
  parseEntityKey,
  readWriteResponse,
  writeFailureOf,
} from "../../write";
import {
  featuresV4,
  gatewayV2,
  northwindV2,
  northwindV4,
  SAP_V2,
  SAP_V4,
  STD_V2,
  STD_V4,
} from "./helpers";

const GUID = "01234567-89ab-cdef-0123-456789abcdef";
const ROOT = "https://sap.example.com/sap/opu/odata/sap/ZDEMO_ORDERS_SRV";
const ORDER = { entityType: "ZDEMO_ORDERS_SRV.Order", entitySet: "OrderSet" };
const NW_ORDER = { entityType: "NorthwindModel.Order", entitySet: "Orders" };

const answer = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): ODataResponse => ({ status, headers, body });

describe("readWriteResponse", () => {
  it("reads the entity a v2 create answers with", () => {
    const etag = "W/\"datetime'2024-01-31T10%3A20%3A30.1230000'\"";
    const response = answer(
      201,
      {
        d: {
          __metadata: {
            id: `${ROOT}/OrderSet('4500000007')`,
            uri: `${ROOT}/OrderSet('4500000007')`,
            type: "ZDEMO_ORDERS_SRV.Order",
            etag,
          },
          OrderId: "4500000007",
          CustomerId: "C0001",
          OrderDate: "/Date(1706659200000)/",
          NetAmount: "1234.50",
          ChangedAt: "/Date(1706696430123)/",
          Items: { __deferred: { uri: `${ROOT}/OrderSet('4500000007')/Items` } },
        },
      },
      { location: `${ROOT}/OrderSet('4500000007')`, etag: 'W/"header"' },
    );
    expect(readWriteResponse(response, ORDER, gatewayV2(), SAP_V2)).toEqual({
      row: {
        OrderId: "4500000007",
        CustomerId: "C0001",
        OrderDate: "2024-01-31",
        NetAmount: "1234.50",
        ChangedAt: 1706696430123,
      },
      etag,
      key: { OrderId: "4500000007" },
      location: `${ROOT}/OrderSet('4500000007')`,
    });
  });

  it("reads the entity a v4 create answers with, deep insert included", () => {
    const response = answer(201, {
      "@odata.context": "$metadata#Orders(Order_Details())/$entity",
      "@odata.etag": 'W/"7"',
      OrderID: 11078,
      CustomerID: "VINET",
      Freight: 32.38,
      Order_Details: [{ OrderID: 11078, ProductID: 11, UnitPrice: 14, Quantity: 12 }],
    });
    expect(readWriteResponse(response, NW_ORDER, northwindV4(), SAP_V4)).toEqual({
      row: {
        OrderID: 11078,
        CustomerID: "VINET",
        Freight: "32.38",
        Order_Details: [{ OrderID: 11078, ProductID: 11, UnitPrice: "14", Quantity: 12 }],
      },
      etag: 'W/"7"',
      key: { OrderID: 11078 },
    });
  });

  it("reads key, ETag and location from an answer without content", () => {
    const created = answer(204, undefined, {
      "odata-entityid": "https://host/odata/v4/northwind/Orders(11078)",
      location: "https://host/odata/v4/northwind/Orders(11078)",
      etag: 'W/"1"',
      "preference-applied": "return=minimal",
    });
    expect(readWriteResponse(created, NW_ORDER, northwindV4(), STD_V4)).toEqual({
      key: { OrderID: 11078 },
      etag: 'W/"1"',
      location: "https://host/odata/v4/northwind/Orders(11078)",
    });
    // The entity id is the canonical URL; the location may be something else.
    const edit = answer(204, undefined, {
      "odata-entityid": "Orders(OrderID=11079)",
      location: "https://host/odata/v4/northwind/Drafts/123",
    });
    expect(readWriteResponse(edit, NW_ORDER, northwindV4(), STD_V4)).toEqual({
      key: { OrderID: 11079 },
      location: "https://host/odata/v4/northwind/Drafts/123",
    });
    // An update answers with the new ETag and nothing else.
    expect(
      readWriteResponse(answer(204, undefined, { etag: 'W/"2"' }), ORDER, gatewayV2(), SAP_V2),
    ).toEqual({
      etag: 'W/"2"',
    });
    expect(readWriteResponse(answer(204, undefined), ORDER, gatewayV2(), SAP_V2)).toEqual({});
  });

  it("takes the ETag header when the returned entity carries none", () => {
    const response = answer(200, { OrderID: 1, Freight: "2.00" }, { etag: 'W/"9"' });
    expect(readWriteResponse(response, NW_ORDER, northwindV4(), STD_V4)).toEqual({
      row: { OrderID: 1, Freight: "2.00" },
      etag: 'W/"9"',
      key: { OrderID: 1 },
    });
  });

  it("hands the messages of the answer on", () => {
    const messages = [{ code: "ZORDER/012", message: "Order saved", severity: "success" }];
    expect(
      readWriteResponse({ ...answer(204, undefined), messages }, ORDER, gatewayV2(), SAP_V2),
    ).toEqual({ messages });
  });

  it("refuses a body that is not an entity", () => {
    expect(() => readWriteResponse(answer(201, { d: [] }), ORDER, gatewayV2(), SAP_V2)).toThrow(
      "Not an OData v2 entity response",
    );
  });
});

describe("parseEntityKey", () => {
  const item = "ZDEMO_ORDERS_SRV.OrderItem";

  it("reads the key predicate of an entity URL", () => {
    const order = (url: string): unknown =>
      parseEntityKey(url, "ZDEMO_ORDERS_SRV.Order", gatewayV2(), SAP_V2);
    expect(order(`${ROOT}/OrderSet('4500000007')`)).toEqual({ OrderId: "4500000007" });
    expect(order(`${ROOT}/OrderSet(OrderId='4500000007')?sap-client=100`)).toEqual({
      OrderId: "4500000007",
    });
    expect(order("OrderSet('A%2FB%20C')")).toEqual({ OrderId: "A/B C" });
    expect(order("OrderSet('O''Neil%2C%20(1)%3D2')/")).toEqual({ OrderId: "O'Neil, (1)=2" });
    expect(
      parseEntityKey(
        `${ROOT}/OrderItemSet(OrderId='1',ItemNo='000010')`,
        item,
        gatewayV2(),
        SAP_V2,
      ),
    ).toEqual({ OrderId: "1", ItemNo: "000010" });
    expect(
      parseEntityKey("OrderItemSet(ItemNo='000010',OrderId='A,B')", item, gatewayV2(), SAP_V2),
    ).toEqual({ ItemNo: "000010", OrderId: "A,B" });
  });

  it("converts the literals of both versions to Atscript-side values", () => {
    expect(
      parseEntityKey(
        "Order_Details(OrderID=10248,ProductID=11)",
        "NorthwindModel.Order_Detail",
        northwindV4(),
        STD_V4,
      ),
    ).toEqual({ OrderID: 10248, ProductID: 11 });
    const customer = "demo.shop.v1.Customer";
    expect(parseEntityKey(`Customers(${GUID})`, customer, featuresV4(), STD_V4)).toEqual({
      id: GUID,
    });
    expect(parseEntityKey(`Customers(id=guid'${GUID}')`, customer, featuresV4(), SAP_V4)).toEqual({
      id: GUID,
    });
    // OData 2 suffixes on the types that carry them.
    expect(
      parseEntityKey(
        "Order_Details_Extendeds(Discount=0.15f,OrderID=10248,ProductID=11,ProductName='Queso%20Cabrales',Quantity=12,UnitPrice=14.0000M)",
        "NorthwindModel.Order_Details_Extended",
        northwindV2(),
        STD_V2,
      ),
    ).toEqual({
      Discount: 0.15,
      OrderID: 10248,
      ProductID: 11,
      ProductName: "Queso Cabrales",
      Quantity: 12,
      UnitPrice: "14.0000",
    });
  });

  it("answers nothing for a URL that does not fit the type", () => {
    const order = "ZDEMO_ORDERS_SRV.Order";
    for (const url of [
      `${ROOT}/OrderSet`,
      `${ROOT}/OrderSet('1',ItemNo='2')`,
      `${ROOT}/OrderSet(Nope='1')`,
      `${ROOT}/OrderSet('%E0%A4%A')`,
      "",
    ]) {
      expect(parseEntityKey(url, order, gatewayV2(), SAP_V2)).toBeUndefined();
    }
    expect(parseEntityKey("OrderItemSet('1','2')", item, gatewayV2(), SAP_V2)).toBeUndefined();
    expect(parseEntityKey("X(1)", "No.Such.Type", gatewayV2(), SAP_V2)).toBeUndefined();
  });
});

describe("write failures", () => {
  const failed = (
    status: number,
    kind: "http" | "network" | "csrf" = "http",
    ifMatch: string | null = 'W/"1"',
  ): ODataError =>
    new ODataError({
      kind,
      status,
      message: "Precondition failed",
      request: {
        method: "MERGE",
        url: `${ROOT}/OrderSet('1')`,
        ...(ifMatch === null ? {} : { ifMatch }),
      },
    });

  it("tells the failures a host handles itself by the status, and a 412 by the If-Match it answered", () => {
    expect(writeFailureOf(failed(404))).toBe("not-found");
    expect(writeFailureOf(failed(410))).toBe("not-found");
    expect(writeFailureOf(failed(412))).toBe("changed");
    // `*` holds for any entity there is; no If-Match: the service demands a precondition.
    expect(writeFailureOf(failed(412, "http", "*"))).toBe("not-found");
    expect(writeFailureOf(failed(412, "http", null))).toBe("etag-required");
    expect(writeFailureOf(failed(428))).toBe("etag-required");
    for (const status of [400, 401, 403, 409, 500]) {
      expect(writeFailureOf(failed(status))).toBeUndefined();
    }
    expect(writeFailureOf(failed(403, "csrf"))).toBeUndefined();
    expect(writeFailureOf(failed(0, "network"))).toBeUndefined();
    expect(writeFailureOf(new Error("412"))).toBeUndefined();
    expect(writeFailureOf(undefined)).toBeUndefined();
  });

  it("groups them the way a host asks", () => {
    expect(isNotFoundError(failed(404))).toBe(true);
    expect(isNotFoundError(failed(412))).toBe(false);
    expect(isConcurrencyError(failed(412))).toBe(true);
    expect(isConcurrencyError(failed(428))).toBe(true);
    expect(isConcurrencyError(failed(404))).toBe(false);
    expect(isConcurrencyError(failed(409))).toBe(false);
    // An error of another copy of the package.
    const foreign = Object.assign(new Error("gone"), {
      name: "ODataError",
      kind: "http",
      status: 404,
    });
    expect(isNotFoundError(foreign)).toBe(true);
  });
});
