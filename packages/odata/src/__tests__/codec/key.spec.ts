import { describe, expect, it } from "vite-plus/test";

import {
  encodePathSegment,
  formatEntityPath,
  formatKey,
  keyProperties,
  ODataValueError,
} from "../../codec";
import {
  featuresV4,
  gatewayV2,
  northwindV2,
  northwindV4,
  SAP_V2,
  SAP_V4,
  STD_V4,
  tripPin,
} from "./helpers";

const GUID = "01234567-89ab-cdef-0123-456789abcdef";

describe("formatKey", () => {
  it("names the key property also when there is only one", () => {
    expect(formatKey("NorthwindModel.Product", { ProductID: 42 }, northwindV4(), SAP_V4)).toBe(
      "(ProductID=42)",
    );
    expect(formatKey("NorthwindModel.Product", { ProductID: "42" }, northwindV2(), SAP_V2)).toBe(
      "(ProductID=42)",
    );
    expect(
      formatKey("NorthwindModel.Customer", { CustomerID: "ALFKI" }, northwindV2(), SAP_V2),
    ).toBe("(CustomerID='ALFKI')");
  });

  it("writes composite keys in key order, whatever the order of the input", () => {
    const key = { ProductID: 11, OrderID: 10248, Quantity: 5 };
    expect(formatKey("NorthwindModel.Order_Detail", key, northwindV4(), SAP_V4)).toBe(
      "(OrderID=10248,ProductID=11)",
    );
    expect(
      formatKey(
        "ZDEMO_ORDERS_SRV.OrderItem",
        { ItemNo: "000010", OrderId: "4500000001" },
        gatewayV2(),
        SAP_V2,
      ),
    ).toBe("(OrderId='4500000001',ItemNo='000010')");
  });

  it("accepts the entity type itself", () => {
    const type = northwindV4().entityTypes["NorthwindModel.Order"]!;
    expect(formatKey(type, { OrderID: 1 }, northwindV4(), SAP_V4)).toBe("(OrderID=1)");
  });

  it("uses the inherited key of a derived type", () => {
    const m = featuresV4();
    expect(keyProperties("demo.shop.v1.Order", m).map((p) => p.name)).toEqual(["id"]);
    expect(formatKey("demo.shop.v1.Order", { id: GUID }, m, SAP_V4)).toBe(`(id=${GUID})`);
    expect(formatKey("demo.shop.v1.Order", { id: GUID }, m, STD_V4)).toBe(`(id=${GUID})`);
    expect(formatKey("Trippin.Employee", { UserName: "russell" }, tripPin(), STD_V4)).toBe(
      "(UserName='russell')",
    );
  });

  it("types every key part by its property", () => {
    const m = featuresV4();
    expect(formatKey("demo.shop.v1.OrderItem", { order_id: GUID, pos: "10" }, m, STD_V4)).toBe(
      `(order_id=${GUID},pos=10)`,
    );
  });

  it("refuses a missing, null or ill-typed key part", () => {
    const m = northwindV4();
    expect(() => formatKey("NorthwindModel.Order_Detail", { OrderID: 1 }, m, SAP_V4)).toThrow(
      'Key property "ProductID" is not provided',
    );
    expect(() =>
      formatKey("NorthwindModel.Order_Detail", { OrderID: 1, ProductID: null }, m, SAP_V4),
    ).toThrow(ODataValueError);
    expect(() => formatKey("NorthwindModel.Product", { ProductID: "abc" }, m, SAP_V4)).toThrow(
      'Key property "ProductID": "abc" is not a valid Edm.Int32 value',
    );
    expect(() => formatKey("NorthwindModel.Nope", { id: 1 }, m, SAP_V4)).toThrow(
      'Entity type "NorthwindModel.Nope" is not declared in the model',
    );
    try {
      formatKey("NorthwindModel.Product", {}, m, SAP_V4);
      expect.unreachable();
    } catch (error) {
      expect((error as ODataValueError).code).toBe("MISSING_KEY");
      expect((error as ODataValueError).property).toBe("ProductID");
    }
  });
});

describe("path encoding", () => {
  it("keeps the structure of a key predicate readable and encodes the rest", () => {
    expect(encodePathSegment("Products(ProductID=42)")).toBe("Products(ProductID=42)");
    expect(encodePathSegment("Order_Details(OrderID=10248,ProductID=11)")).toBe(
      "Order_Details(OrderID=10248,ProductID=11)",
    );
    expect(encodePathSegment("Orders('A/1')")).toBe("Orders('A%2F1')");
    expect(encodePathSegment("S(K='a b?c#d%e+f&g')")).toBe("S(K='a%20b%3Fc%23d%25e%2Bf%26g')");
    expect(encodePathSegment("S(K='Müller & Söhne')")).toBe(
      "S(K='M%C3%BCller%20%26%20S%C3%B6hne')",
    );
  });

  it("builds the encoded path of an entity", () => {
    const path = (key: Record<string, unknown>) =>
      formatEntityPath("Customers", "NorthwindModel.Customer", key, northwindV2(), SAP_V2);
    expect(path({ CustomerID: "ALFKI" })).toBe("Customers(CustomerID='ALFKI')");
    expect(path({ CustomerID: "O'Neil" })).toBe("Customers(CustomerID='O''Neil')");
    expect(path({ CustomerID: "A/B C" })).toBe("Customers(CustomerID='A%2FB%20C')");
    expect(path({ CustomerID: "50%=x,y" })).toBe("Customers(CustomerID='50%25=x,y')");
  });

  it("encodes typed literals in a key", () => {
    const m = featuresV4();
    expect(formatEntityPath("Orders", "demo.shop.v1.Order", { id: GUID }, m, SAP_V4)).toBe(
      `Orders(id=${GUID})`,
    );
    const trip = tripPin();
    expect(formatEntityPath("Trips", "Trippin.Trip", { TripId: 7 }, trip, STD_V4)).toBe(
      "Trips(TripId=7)",
    );
  });
});
