import { describe, expect, it } from "vite-plus/test";

import {
  featuresV4,
  northwindV2,
  northwindV4,
  odataV2,
  queryError,
  reader,
  SAP_V2,
  SAP_V4,
  STD_V4,
  tripPin,
} from "./helpers";

describe("$expand on v4", () => {
  const products = reader(northwindV4(), SAP_V4, "Products");
  const orders = reader(northwindV4(), SAP_V4, "Orders");

  it("lists navigations", () => {
    expect(products({ expand: [{ navigation: "Category" }] })).toBe("Products?$expand=Category");
    expect(products({ expand: [{ navigation: "Category" }, { navigation: "Supplier" }] })).toBe(
      "Products?$expand=Category,Supplier",
    );
    expect(products({ expand: [] })).toBe("Products");
  });

  it("nests expansions", () => {
    expect(
      products({
        expand: [
          {
            navigation: "Order_Details",
            expand: [{ navigation: "Order", expand: [{ navigation: "Employee" }] }],
          },
        ],
      }),
    ).toBe("Products?$expand=Order_Details($expand=Order($expand=Employee))");
  });

  it("writes the options of an expansion inside it", () => {
    expect(
      orders({
        expand: [
          {
            navigation: "Order_Details",
            filter: { Quantity: { $gt: 10 } },
            select: ["Quantity"],
            orderBy: [{ path: "Quantity", desc: true }],
            top: 5,
            skip: 10,
            count: true,
            expand: [{ navigation: "Product", select: ["ProductName"] }],
          },
        ],
      }),
    ).toBe(
      "Orders?$expand=Order_Details($filter=Quantity gt 10;$select=Quantity,OrderID,ProductID;$top=5;$skip=10;$orderby=Quantity desc;$count=true;$expand=Product($select=ProductName,ProductID))",
    );
  });

  it("translates nested filters against the target type, with the dialect's literals", () => {
    const customers = (ctx: typeof SAP_V4) =>
      reader(
        northwindV4(),
        ctx,
        "Customers",
      )({
        expand: [
          {
            navigation: "Orders",
            filter: {
              OrderDate: { $gte: "2024-01-01T00:00:00Z" },
              $or: [{ ShipCountry: "France" }, { ShipName: { $regex: "/^Vins/i" } }],
            },
          },
        ],
      });
    expect(customers(SAP_V4)).toBe(
      "Customers?$expand=Orders($filter=(OrderDate ge 2024-01-01T00:00:00Z and (ShipCountry eq 'France' or startswith(ShipName,'Vins'))))",
    );
    expect(customers(STD_V4)).toBe(
      "Customers?$expand=Orders($filter=(OrderDate ge 2024-01-01T00:00:00Z and (ShipCountry eq 'France' or startswith(tolower(ShipName),tolower('Vins')))))",
    );
  });

  it("keeps root and nested options apart", () => {
    expect(
      orders({
        filter: { ShipCountry: "France" },
        select: ["OrderDate"],
        top: 10,
        expand: [
          { navigation: "Customer", select: ["CompanyName"] },
          { navigation: "Order_Details", filter: { Quantity: { $gt: 10 } } },
        ],
      }),
    ).toBe(
      "Orders?$top=10&$filter=ShipCountry eq 'France'&$select=OrderDate,OrderID&$expand=Customer($select=CompanyName,CustomerID),Order_Details($filter=Quantity gt 10)",
    );
  });

  it("adds units inside an expansion and drops an empty nested filter", () => {
    const customers = reader(featuresV4(), SAP_V4, "Customers");
    expect(customers({ expand: [{ navigation: "orders", select: ["total"], filter: {} }] })).toBe(
      "Customers?$expand=orders($select=total,currency,id)",
    );
  });

  it("expands self-references and inherited navigations", () => {
    const people = reader(tripPin(), STD_V4, "People");
    expect(
      people({
        expand: [
          { navigation: "Friends", top: 3, expand: [{ navigation: "Trips", select: ["Name"] }] },
          { navigation: "BestFriend" },
        ],
      }),
    ).toBe("People?$expand=Friends($top=3;$expand=Trips($select=Name,TripId)),BestFriend");
  });

  it("refuses unknown navigations, duplicates and unknown nested members", () => {
    const unknown = queryError(() => products({ expand: [{ navigation: "Nope" }] }));
    expect(unknown.code).toBe("UNKNOWN_NAVIGATION");
    expect(unknown.path).toBe("Nope");
    const property = queryError(() => products({ expand: [{ navigation: "ProductName" }] }));
    expect(property.code).toBe("UNKNOWN_NAVIGATION");
    const nested = queryError(() =>
      products({ expand: [{ navigation: "Category", expand: [{ navigation: "Nope" }] }] }),
    );
    expect(nested.path).toBe("Category.Nope");
    const twice = queryError(() =>
      products({ expand: [{ navigation: "Category" }, { navigation: "Category", select: [] }] }),
    );
    expect(twice.code).toBe("UNSUPPORTED_EXPAND");
    const member = queryError(() =>
      products({ expand: [{ navigation: "Category", filter: { Nope: 1 } }] }),
    );
    expect(member.code).toBe("UNKNOWN_PROPERTY");
    expect(member.path).toBe("Category.Nope");
    const select = queryError(() =>
      products({ expand: [{ navigation: "Category", select: ["Nope"] }] }),
    );
    expect(select.path).toBe("Category.Nope");
  });
});

describe("$expand on v2", () => {
  const products = reader(northwindV2(), SAP_V2, "Products");
  const orders = reader(northwindV2(), SAP_V2, "Orders");

  it("writes paths, one per innermost navigation", () => {
    expect(products({ expand: [{ navigation: "Category" }] })).toBe("Products?$expand=Category");
    expect(
      products({
        expand: [
          {
            navigation: "Order_Details",
            expand: [{ navigation: "Order", expand: [{ navigation: "Employee" }] }],
          },
        ],
      }),
    ).toBe("Products?$expand=Order_Details/Order/Employee");
    expect(
      orders({
        expand: [
          { navigation: "Customer" },
          {
            navigation: "Order_Details",
            expand: [{ navigation: "Product" }, { navigation: "Order" }],
          },
        ],
      }),
    ).toBe("Orders?$expand=Customer,Order_Details/Product,Order_Details/Order");
  });

  it("hoists the selects of expansions with their path", () => {
    expect(
      orders({
        select: ["OrderDate"],
        expand: [{ navigation: "Customer", select: ["CompanyName", "City"] }],
      }),
    ).toBe(
      "Orders?$select=OrderDate,OrderID,Customer/CompanyName,Customer/City,Customer/CustomerID&$expand=Customer",
    );
    expect(
      orders({
        select: ["OrderID"],
        expand: [
          {
            navigation: "Order_Details",
            select: ["Quantity"],
            expand: [{ navigation: "Product", select: ["ProductName"] }],
          },
        ],
      }),
    ).toBe(
      "Orders?$select=OrderID,Order_Details/Quantity,Order_Details/OrderID,Order_Details/ProductID,Order_Details/Product/ProductName,Order_Details/Product/ProductID&$expand=Order_Details/Product",
    );
  });

  it("names every level once $select is present", () => {
    // The root selects nothing itself: all of its properties.
    expect(orders({ expand: [{ navigation: "Customer", select: ["CompanyName"] }] })).toBe(
      "Orders?$select=*,Customer/CompanyName,Customer/CustomerID&$expand=Customer",
    );
    // An expansion selects nothing itself: the whole related entity.
    expect(orders({ select: ["OrderDate"], expand: [{ navigation: "Customer" }] })).toBe(
      "Orders?$select=OrderDate,OrderID,Customer&$expand=Customer",
    );
    // A level in between.
    expect(
      orders({
        select: ["OrderID"],
        expand: [
          {
            navigation: "Order_Details",
            expand: [{ navigation: "Product", select: ["ProductName"] }],
          },
        ],
      }),
    ).toBe(
      "Orders?$select=OrderID,Order_Details/*,Order_Details/Product/ProductName,Order_Details/Product/ProductID&$expand=Order_Details/Product",
    );
    expect(
      orders({
        select: ["OrderID"],
        expand: [
          {
            navigation: "Order_Details",
            select: ["Quantity"],
            expand: [{ navigation: "Product" }],
          },
        ],
      }),
    ).toBe(
      "Orders?$select=OrderID,Order_Details/Quantity,Order_Details/OrderID,Order_Details/ProductID,Order_Details/Product&$expand=Order_Details/Product",
    );
    // No select anywhere: no $select.
    expect(orders({ expand: [{ navigation: "Customer" }] })).toBe("Orders?$expand=Customer");
  });

  it("refuses a filter on an expansion", () => {
    const error = queryError(() =>
      products({ expand: [{ navigation: "Category", filter: { CategoryName: "Beverages" } }] }),
    );
    expect(error.code).toBe("UNSUPPORTED_ON_V2");
    expect(error.path).toBe("Category");
    expect(error.message).toBe(
      '"Category": a filter on an expansion cannot be expressed in OData v2',
    );
    // An empty filter asks for nothing.
    expect(products({ expand: [{ navigation: "Category", filter: {} }] })).toBe(
      "Products?$expand=Category",
    );
  });

  it("refuses what a v2 expansion cannot carry", () => {
    const cases = [
      { navigation: "Order_Details", filter: { Quantity: { $gt: 10 } } },
      { navigation: "Order_Details", top: 5 },
      { navigation: "Order_Details", skip: 5 },
      { navigation: "Order_Details", orderBy: [{ path: "Quantity" }] },
      { navigation: "Order_Details", count: true },
      { navigation: "Category", top: 1 },
      { navigation: "Category", orderBy: [{ path: "CategoryName" }] },
    ];
    for (const expand of cases) {
      const error = queryError(() => products({ expand: [expand] }));
      expect(error.code).toBe("UNSUPPORTED_ON_V2");
      expect(error.path).toBe(expand.navigation);
    }
    // Also below another expansion.
    const below = queryError(() =>
      orders({
        expand: [
          {
            navigation: "Order_Details",
            expand: [{ navigation: "Product", filter: { ProductName: "Chai" } }],
          },
        ],
      }),
    );
    expect(below.code).toBe("UNSUPPORTED_ON_V2");
    expect(below.path).toBe("Order_Details.Product");
    expect(below.message).toBe(
      '"Order_Details.Product": a filter on an expansion cannot be expressed in OData v2',
    );
  });

  it("refuses a filter on an expansion of a single entity too", () => {
    const error = queryError(() =>
      products({
        key: { ProductID: 1 },
        expand: [{ navigation: "Category", filter: { CategoryName: "Beverages" } }],
      }),
    );
    expect(error.code).toBe("UNSUPPORTED_ON_V2");
    expect(error.message).toBe(
      '"Category": a filter on an expansion cannot be expressed in OData v2',
    );
  });

  it("selects complex properties of an expansion as a whole", () => {
    expect(
      reader(
        odataV2(),
        SAP_V2,
        "Products",
      )({
        select: ["Name"],
        expand: [{ navigation: "Supplier", select: ["Address.City"] }],
      }),
    ).toBe("Products?$select=Name,ID,Supplier/Address,Supplier/ID&$expand=Supplier");
  });
});
