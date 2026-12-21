import { describe, expect, it } from "vite-plus/test";

import {
  decodeEntity,
  encodeEntity,
  ODataPayloadError,
  ODataValueError,
  structuredMembers,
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
const CUSTOMER = "89abcdef-0123-4567-89ab-cdef01234567";

describe("decodeEntity, v2", () => {
  it("decodes a Gateway entity: __metadata, /Date()/, decimals, deferred navigation", () => {
    const wire = {
      __metadata: {
        id: "https://host/sap/opu/odata/sap/ZDEMO_ORDERS_SRV/OrderSet('4500000001')",
        uri: "https://host/sap/opu/odata/sap/ZDEMO_ORDERS_SRV/OrderSet('4500000001')",
        type: "ZDEMO_ORDERS_SRV.Order",
        etag: "W/\"datetime'2024-01-31T10%3A20%3A30.1230000'\"",
      },
      OrderId: "4500000001",
      CustomerId: "C0001",
      CustomerName: "Acme Corp",
      Country: "DE",
      Status: "A",
      StatusFc: 1,
      OrderDate: "/Date(1706659200000)/",
      PostingPeriod: "001",
      NetAmount: "1234.50",
      Currency: "EUR",
      Quantity: "10.000",
      QuantityUnit: "PC",
      Weight: "0.5",
      ContactEmail: "",
      ChangedAt: "/Date(1706696430123)/",
      Items: {
        __deferred: {
          uri: "https://host/sap/opu/odata/sap/ZDEMO_ORDERS_SRV/OrderSet('4500000001')/Items",
        },
      },
    };
    expect(decodeEntity(wire, "ZDEMO_ORDERS_SRV.Order", gatewayV2(), SAP_V2)).toEqual({
      etag: "W/\"datetime'2024-01-31T10%3A20%3A30.1230000'\"",
      data: {
        OrderId: "4500000001",
        CustomerId: "C0001",
        CustomerName: "Acme Corp",
        Country: "DE",
        Status: "A",
        StatusFc: 1,
        OrderDate: "2024-01-31",
        PostingPeriod: "001",
        NetAmount: "1234.50",
        Currency: "EUR",
        Quantity: "10.000",
        QuantityUnit: "PC",
        Weight: "0.5",
        ContactEmail: "",
        ChangedAt: 1706696430123,
      },
    });
  });

  it("unwraps expanded navigations: { results }, a bare array, an object, null", () => {
    const wire = {
      __metadata: { uri: "…/Orders(10248)", type: "NorthwindModel.Order" },
      OrderID: 10248,
      CustomerID: "VINET",
      OrderDate: "/Date(836438400000)/",
      Freight: "32.3800",
      ShipName: null,
      Customer: {
        __metadata: { uri: "…/Customers('VINET')", type: "NorthwindModel.Customer" },
        CustomerID: "VINET",
        CompanyName: "Vins et alcools Chevalier",
        Orders: { __deferred: { uri: "…/Customers('VINET')/Orders" } },
      },
      Employee: null,
      Shipper: { __deferred: { uri: "…/Orders(10248)/Shipper" } },
      Order_Details: {
        results: [
          {
            __metadata: { uri: "…/Order_Details(OrderID=10248,ProductID=11)" },
            OrderID: 10248,
            ProductID: 11,
            UnitPrice: "14.0000",
            Quantity: 12,
            Discount: 0,
            Product: {
              __metadata: { uri: "…/Products(11)" },
              ProductID: 11,
              ProductName: "Queso Cabrales",
              UnitPrice: "21.0000",
              Discontinued: false,
              Category: { __deferred: { uri: "…" } },
            },
            Order: { __deferred: { uri: "…" } },
          },
          {
            __metadata: { uri: "…/Order_Details(OrderID=10248,ProductID=42)" },
            OrderID: 10248,
            ProductID: 42,
            UnitPrice: "9.8000",
            Quantity: 10,
            Discount: "0.15",
            Product: null,
          },
        ],
        __next: "…/Orders(10248)/Order_Details?$skiptoken=10248,42",
      },
    };
    const { data, etag } = decodeEntity(wire, "NorthwindModel.Order", northwindV2(), SAP_V2);
    expect(etag).toBeUndefined();
    expect(data).toEqual({
      OrderID: 10248,
      CustomerID: "VINET",
      OrderDate: 836438400000,
      Freight: "32.3800",
      ShipName: null,
      Customer: { CustomerID: "VINET", CompanyName: "Vins et alcools Chevalier" },
      Employee: null,
      Order_Details: [
        {
          OrderID: 10248,
          ProductID: 11,
          UnitPrice: "14.0000",
          Quantity: 12,
          Discount: 0,
          Product: {
            ProductID: 11,
            ProductName: "Queso Cabrales",
            UnitPrice: "21.0000",
            Discontinued: false,
          },
        },
        {
          OrderID: 10248,
          ProductID: 42,
          UnitPrice: "9.8000",
          Quantity: 10,
          Discount: 0.15,
          Product: null,
        },
      ],
    });
  });

  it("returns the v2 inline count of an expanded navigation beside the data", () => {
    const wire = {
      CustomerID: "VINET",
      Orders: {
        __count: "5",
        results: [{ OrderID: 10248, Order_Details: { results: [], __count: "3" } }],
        __next: "…/Customers('VINET')/Orders?$skiptoken=10248",
      },
    };
    expect(decodeEntity(wire, "NorthwindModel.Customer", northwindV2(), SAP_V2)).toEqual({
      counts: { Orders: 5 },
      data: { CustomerID: "VINET", Orders: [{ OrderID: 10248, Order_Details: [] }] },
      // Only a first page: the engine follows its link, and the rest joins these rows.
      partial: [
        {
          path: ["Orders"],
          target: "NorthwindModel.Order",
          rows: [{ OrderID: 10248, Order_Details: [] }],
          link: "…/Customers('VINET')/Orders?$skiptoken=10248",
        },
      ],
    });
  });

  it("accepts an old-style bare array for a to-many navigation", () => {
    const wire = {
      CategoryID: 1,
      CategoryName: "Beverages",
      Picture: "3q2+7w==",
      Products: [{ ProductID: 1, UnitPrice: "18.0000" }],
    };
    expect(decodeEntity(wire, "NorthwindModel.Category", northwindV2(), SAP_V2).data).toEqual({
      CategoryID: 1,
      CategoryName: "Beverages",
      Picture: "3q2+7w==",
      Products: [{ ProductID: 1, UnitPrice: "18.0000" }],
    });
  });

  it("passes unknown members through and still drops deferred stubs", () => {
    const wire = {
      CustomerId: "C1",
      Extension: "/Date(0)/",
      Flags: { a: 1 },
      to_Unknown: { __deferred: { uri: "…" } },
    };
    expect(decodeEntity(wire, "ZDEMO_ORDERS_SRV.Customer", gatewayV2(), SAP_V2).data).toEqual({
      CustomerId: "C1",
      Extension: "/Date(0)/",
      Flags: { a: 1 },
    });
  });
});

describe("decodeEntity, v4", () => {
  it("drops control information and keeps the etag", () => {
    const wire = {
      "@odata.context": "$metadata#Orders/$entity",
      "@odata.etag": 'W/"2024-01-31T10:20:30.1234567Z"',
      "@odata.id": `Orders(${GUID})`,
      "@odata.editLink": `Orders(${GUID})`,
      id: GUID,
      createdAt: "2024-01-31T10:20:30.1234567Z",
      number: "A-1",
      sku: "SKU1",
      permissions: "Read,Write",
      color: "Red",
      "color@odata.type": "#demo.shop.types.v1.Color",
      price: { amount: 12.5, currency: "EUR" },
      shipTo: {
        "@odata.type": "#demo.shop.types.v1.PostalAddress",
        street: "Main",
        postalCode: "1",
      },
      tags: ["a", "b"],
      "tags@odata.type": "#Collection(String)",
      quantity: 3,
      uom: "PC",
      total: 37.5,
      "total@odata.type": "#Decimal",
      currency: "EUR",
      status: "O",
      customer_id: CUSTOMER,
      payload: { anything: [1, 2] },
      "customer@odata.navigationLink": `Orders(${GUID})/customer`,
      "items@odata.count": 2,
      "items@odata.nextLink": "Orders/items?$skiptoken=2",
      // The advertisement of a bound action (RAP sends it for the actions a row allows).
      "#demo.shop.v1.cancel": {},
      "#demo.shop.v1.release": { title: "Release", target: `Orders(${GUID})/demo.shop.v1.release` },
      dynamicNote: "open type member",
    };
    expect(decodeEntity(wire, "demo.shop.v1.Order", featuresV4(), SAP_V4)).toEqual({
      etag: 'W/"2024-01-31T10:20:30.1234567Z"',
      counts: { items: 2 },
      data: {
        id: GUID,
        createdAt: "2024-01-31T10:20:30.1234567Z",
        number: "A-1",
        sku: "SKU1",
        permissions: "Read,Write",
        color: "Red",
        price: { amount: "12.5", currency: "EUR" },
        shipTo: { street: "Main", postalCode: "1" },
        tags: ["a", "b"],
        quantity: "3",
        uom: "PC",
        total: "37.5",
        currency: "EUR",
        status: "O",
        customer_id: CUSTOMER,
        payload: { anything: [1, 2] },
        dynamicNote: "open type member",
      },
    });
  });

  it("decodes expanded navigations recursively", () => {
    const wire = {
      "@odata.context": "$metadata#Orders(customer(),items())/$entity",
      id: GUID,
      total: "10.00",
      customer: {
        "@odata.etag": 'W/"1"',
        id: CUSTOMER,
        name: "Acme",
        createdAt: "2024-01-01T00:00Z",
        "orders@odata.navigationLink": "Customers/orders",
      },
      items: [
        { order_id: GUID, pos: 10, "order@odata.associationLink": "x" },
        { order_id: GUID, pos: 20, order: { id: GUID, total: 1 } },
      ],
    };
    expect(decodeEntity(wire, "demo.shop.v1.Order", featuresV4(), STD_V4).data).toEqual({
      id: GUID,
      total: "10.00",
      customer: { id: CUSTOMER, name: "Acme", createdAt: "2024-01-01T00:00:00Z" },
      items: [
        { order_id: GUID, pos: 10 },
        { order_id: GUID, pos: 20, order: { id: GUID, total: "1" } },
      ],
    });
  });

  it("decodes TripPin: enums, Int64, complex, collections, nested expansion", () => {
    const wire = {
      "@odata.context": "https://services.odata.org/TripPinRESTierService/$metadata#People/$entity",
      UserName: "russellwhyte",
      FirstName: "Russell",
      LastName: "Whyte",
      MiddleName: null,
      Gender: "Male",
      Age: "34",
      Emails: ["Russell@example.com", "Russell@contoso.com"],
      FavoriteFeature: "Feature1",
      Features: ["Feature1", "Feature2"],
      AddressInfo: [
        {
          Address: "187 Suffolk Ln.",
          City: { Name: "Boise", CountryRegion: "United States", Region: "ID" },
        },
      ],
      HomeAddress: null,
      BestFriend: null,
      Friends: [{ UserName: "scottketchum", Gender: 0, Age: 28 }],
      Trips: [
        {
          TripId: 0,
          ShareId: "9d9b2fa0-efbf-490e-a5e3-bac8f7d47354",
          Name: "Trip in US",
          Budget: 3000,
          Tags: ["business", "New York meeting"],
          StartsAt: "2014-01-01T00:00:00Z",
          EndsAt: "2014-01-04T00:00:00Z",
          PlanItems: [
            {
              "@odata.type": "#Trippin.Flight",
              PlanItemId: 11,
              ConfirmationCode: "JH58493",
              StartsAt: "2014-01-01T08:00:00+01:00",
              EndsAt: "2014-01-01T09:20:00Z",
              Duration: "PT1H20M",
              SeatNumber: null,
              FlightNumber: "VA1930",
              Airline: { AirlineCode: "VA", Name: "Vietnam Airlines", "@odata.etag": 'W/"x"' },
            },
          ],
        },
      ],
    };
    expect(decodeEntity(wire, "Trippin.Person", tripPin(), STD_V4).data).toEqual({
      UserName: "russellwhyte",
      FirstName: "Russell",
      LastName: "Whyte",
      MiddleName: null,
      Gender: "Male",
      // An Int64 is a long: its text, also where the service sent a number.
      Age: "34",
      Emails: ["Russell@example.com", "Russell@contoso.com"],
      FavoriteFeature: "Feature1",
      Features: ["Feature1", "Feature2"],
      AddressInfo: [
        {
          Address: "187 Suffolk Ln.",
          City: { Name: "Boise", CountryRegion: "United States", Region: "ID" },
        },
      ],
      HomeAddress: null,
      BestFriend: null,
      Friends: [{ UserName: "scottketchum", Gender: "Male", Age: "28" }],
      Trips: [
        {
          TripId: 0,
          ShareId: "9d9b2fa0-efbf-490e-a5e3-bac8f7d47354",
          Name: "Trip in US",
          Budget: 3000,
          Tags: ["business", "New York meeting"],
          StartsAt: "2014-01-01T00:00:00Z",
          EndsAt: "2014-01-04T00:00:00Z",
          PlanItems: [
            {
              PlanItemId: 11,
              ConfirmationCode: "JH58493",
              StartsAt: "2014-01-01T08:00:00+01:00",
              EndsAt: "2014-01-01T09:20:00Z",
              Duration: "PT1H20M",
              SeatNumber: null,
              FlightNumber: "VA1930",
              // A navigation of the derived type the payload names.
              Airline: { AirlineCode: "VA", Name: "Vietnam Airlines" },
            },
          ],
        },
      ],
    });
  });

  it("returns the inline counts of expanded navigations beside the data", () => {
    const wire = {
      CustomerID: "VINET",
      "Orders@odata.count": 5,
      "Orders@odata.nextLink": "Customers('VINET')/Orders?$skiptoken=2",
      Orders: [
        {
          OrderID: 10248,
          "Order_Details@odata.count": 3,
          Order_Details: [{ OrderID: 10248, ProductID: 11 }],
          Employee: { EmployeeID: 5, "Orders@odata.count": "42", Orders: [] },
        },
      ],
      "CustomerDemographics@count": 0,
      CustomerDemographics: [],
    };
    const decoded = decodeEntity(wire, "NorthwindModel.Customer", northwindV4(), STD_V4);
    // Counts below a to-many expansion belong to single orders and are not reported.
    expect(decoded.counts).toEqual({ Orders: 5, CustomerDemographics: 0 });
    expect(decoded.data).toEqual({
      CustomerID: "VINET",
      Orders: [
        {
          OrderID: 10248,
          Order_Details: [{ OrderID: 10248, ProductID: 11 }],
          Employee: { EmployeeID: 5, Orders: [] },
        },
      ],
      CustomerDemographics: [],
    });
    // Below a to-one expansion a count still has one path.
    const order = decodeEntity(wire.Orders[0], "NorthwindModel.Order", northwindV4(), STD_V4);
    expect(order.counts).toEqual({ Order_Details: 3, "Employee.Orders": 42 });
    expect(
      decodeEntity({ CustomerID: "X" }, "NorthwindModel.Customer", northwindV4(), STD_V4),
    ).toEqual({
      data: { CustomerID: "X" },
    });
  });

  it("understands the 4.01 control information without the odata prefix", () => {
    const wire = {
      "@context": "…",
      "@etag": 'W/"7"',
      "@id": "Products(1)",
      ProductID: 1,
      UnitPrice: 18,
      "UnitPrice@type": "Decimal",
    };
    expect(decodeEntity(wire, "NorthwindModel.Product", northwindV4(), STD_V4)).toEqual({
      etag: 'W/"7"',
      data: { ProductID: 1, UnitPrice: "18" },
    });
  });

  it("refuses a payload that is not an object", () => {
    expect(() => decodeEntity([], "NorthwindModel.Product", northwindV4(), SAP_V4)).toThrow(
      ODataPayloadError,
    );
    expect(() => decodeEntity(null, "NorthwindModel.Product", northwindV4(), SAP_V4)).toThrow(
      ODataPayloadError,
    );
  });

  it("decodes by an unknown type name as far as it can", () => {
    const wire = { "@odata.etag": "x", a: 1, n: { __deferred: {} } };
    expect(decodeEntity(wire, "Missing.Type", northwindV4(), SAP_V4)).toEqual({
      etag: "x",
      data: { a: 1 },
    });
  });
});

describe("encodeEntity", () => {
  it("encodes a v2 payload and leaves navigations out", () => {
    const data = {
      OrderId: "4500000001",
      CustomerId: "C0001",
      OrderDate: "2024-01-31",
      NetAmount: "1234.50",
      Quantity: 10,
      StatusFc: 3,
      ChangedAt: 1706696430123,
      ContactEmail: null,
      Country: undefined,
      Items: [{ OrderId: "4500000001", ItemNo: "000010" }],
      Extension: "kept",
    };
    expect(encodeEntity(data, "ZDEMO_ORDERS_SRV.Order", gatewayV2(), SAP_V2)).toEqual({
      OrderId: "4500000001",
      CustomerId: "C0001",
      OrderDate: "/Date(1706659200000)/",
      NetAmount: "1234.50",
      Quantity: "10",
      StatusFc: 3,
      ChangedAt: "/Date(1706696430123)/",
      ContactEmail: null,
      Extension: "kept",
    });
  });

  it("encodes a v4 payload with inherited and complex members", () => {
    const data = {
      id: GUID,
      createdAt: new Date(Date.UTC(2024, 0, 31, 10, 20, 30)),
      number: "A-1",
      permissions: ["Read", "Write"],
      color: 1,
      price: { amount: "12.50", currency: "EUR" },
      tags: ["a"],
      total: "37.50",
      customer_id: CUSTOMER,
      customer: { id: CUSTOMER },
      items: [],
    };
    const m = featuresV4();
    expect(encodeEntity(data, "demo.shop.v1.Order", m, SAP_V4)).toEqual({
      id: GUID,
      createdAt: "2024-01-31T10:20:30.000Z",
      number: "A-1",
      permissions: "Read,Write",
      color: "Green",
      price: { amount: "12.50", currency: "EUR" },
      tags: ["a"],
      total: "37.50",
      customer_id: CUSTOMER,
    });
    expect(encodeEntity(data, "demo.shop.v1.Order", m, STD_V4)).toMatchObject({
      price: { amount: "12.50", currency: "EUR" },
      total: "37.50",
    });
  });

  it("round-trips what decodeEntity produced", () => {
    const wire = {
      OrderID: 10248,
      CustomerID: "VINET",
      OrderDate: "/Date(836438400000)/",
      Freight: "32.3800",
      ShipName: null,
    };
    const m = northwindV2();
    const { data } = decodeEntity(wire, "NorthwindModel.Order", m, SAP_V2);
    expect(encodeEntity(data, "NorthwindModel.Order", m, SAP_V2)).toEqual(wire);
  });

  it("names the property a value is wrong for", () => {
    try {
      encodeEntity({ ProductID: "abc" }, "NorthwindModel.Product", northwindV4(), SAP_V4);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ODataValueError);
      expect((error as ODataValueError).property).toBe("ProductID");
      expect((error as ODataValueError).message).toBe(
        'ProductID: "abc" is not a valid Edm.Int32 value',
      );
    }
  });
});

describe("structuredMembers", () => {
  it("merges the members of an inherited type once per model", () => {
    const shop = featuresV4();
    const members = structuredMembers("demo.shop.v1.Order", "entity", shop);
    expect(shop.entityTypes["demo.shop.v1.Order"]!.baseType).toBeDefined();
    expect(structuredMembers("demo.shop.v1.Order", "entity", shop)).toBe(members);
    // Another model is another service: a copy with a changed base type is read anew.
    const changed = structuredClone(shop);
    delete changed.entityTypes["demo.shop.v1.Order"]!.baseType;
    expect(structuredMembers("demo.shop.v1.Order", "entity", changed)).not.toEqual(members);
  });
});
