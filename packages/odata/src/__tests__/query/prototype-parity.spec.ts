import type { FilterExpr } from "@uniqu/core";
import { describe, expect, it } from "vite-plus/test";

import { formatEntityPath } from "../../codec";
import type { ServiceModel } from "../../edm/model";
import { planRead } from "../../query";
import { filterer, northwindV2, northwindV4, queryError, reader, SAP_V2, SAP_V4 } from "./helpers";

const pattern = ($regex: string): FilterExpr => ({ ProductName: { $regex } });

/** The service with its Products searchable. */
function searchable(service: ServiceModel): ServiceModel {
  const copy = structuredClone(service);
  copy.entitySets.Products!.capabilities.searchable = true;
  return copy;
}

/**
 * The requests notsapodata's own tests assert (not-sap/packages/odata/src, `*.spec.ts`), rebuilt
 * with the `sap` dialect. Each case names the prototype filter it stands for; the expected string
 * is the prototype's, verbatim, unless the case is under "intended differences".
 */
describe("parity with notsapodata: identical requests", () => {
  const v4 = filterer(northwindV4(), SAP_V4, "Products");
  const v2 = filterer(northwindV2(), SAP_V2, "Products");

  it("generated-filters: basic operations", () => {
    // { ProductID: { eq: '42' } }
    expect(v4({ ProductID: { $eq: "42" } })).toBe("ProductID eq 42");
    // [{ ProductID: { gt: '10' } }, { UnitPrice: { lt: '50' } }]
    expect(v4({ $and: [{ ProductID: { $gt: "10" } }, { UnitPrice: { $lt: "50" } }] })).toBe(
      "(ProductID gt 10 and UnitPrice lt 50)",
    );
    // { ProductID: { gt: '10' }, ProductName: 'Abc' }
    expect(v4({ ProductID: { $gt: "10" }, ProductName: "Abc" })).toBe(
      "(ProductID gt 10 and ProductName eq 'Abc')",
    );
  });

  it("generated-filters: string functions", () => {
    // { contains: 'Chai' } / { starts: 'Ch' } / { ends: 'ea' }
    expect(v4(pattern("/Chai/"))).toBe("contains(ProductName,'Chai')");
    expect(v4(pattern("/^Ch/"))).toBe("startswith(ProductName,'Ch')");
    expect(v4(pattern("/ea$/"))).toBe("endswith(ProductName,'ea')");
    // entity-type.ts: `contains` becomes `substringof` on v2
    expect(v2(pattern("/Chai/"))).toBe("substringof('Chai',ProductName)");
  });

  it("generated-filters: comparison operators", () => {
    expect(v4({ UnitPrice: { $lt: "10" } })).toBe("UnitPrice lt 10");
    expect(v4({ UnitPrice: { $lte: "10" } })).toBe("UnitPrice le 10");
    expect(v4({ UnitPrice: { $gt: "50" } })).toBe("UnitPrice gt 50");
    expect(v4({ UnitPrice: { $gte: "50" } })).toBe("UnitPrice ge 50");
    expect(v4({ ProductID: { $eq: "42" } })).toBe("ProductID eq 42");
    // { notEq: '13' }
    expect(v4({ ProductID: { $ne: "13" } })).toBe("ProductID ne 13");
    // { bw: ['10', '50'] }
    expect(v4({ UnitPrice: { $gte: "10", $lte: "50" } })).toBe(
      "(UnitPrice ge 10 and UnitPrice le 50)",
    );
    // v2 numbers carry no type suffix either (format-edm.ts)
    expect(v2({ UnitPrice: { $gte: "10.5" } })).toBe("UnitPrice ge 10.5");
  });

  it("generated-filters: logical operators", () => {
    expect(v4({ $or: [{ ProductID: "1" }, { ProductID: "2" }, { ProductID: "3" }] })).toBe(
      "(ProductID eq 1 or ProductID eq 2 or ProductID eq 3)",
    );
    expect(
      v4({
        $and: [{ ProductID: { $gt: "10" } }, { UnitPrice: { $lt: "50" } }, { Discontinued: false }],
      }),
    ).toBe("(ProductID gt 10 and UnitPrice lt 50 and Discontinued eq false)");
    expect(
      v4({
        $and: [
          { $or: [{ CategoryID: "1" }, { CategoryID: "2" }] },
          { $and: [{ UnitPrice: { $gt: "10" } }, { Discontinued: false }] },
        ],
      }),
    ).toBe(
      "((CategoryID eq 1 or CategoryID eq 2) and (UnitPrice gt 10 and Discontinued eq false))",
    );
    expect(
      v4({
        $or: [
          {
            $and: [
              { $or: [{ CategoryID: "1" }, { CategoryID: "2" }] },
              { UnitPrice: { $gt: "10" } },
            ],
          },
          { $and: [{ CategoryID: "3" }, { UnitPrice: { $lt: "5" } }] },
        ],
      }),
    ).toBe(
      "(((CategoryID eq 1 or CategoryID eq 2) and UnitPrice gt 10) or (CategoryID eq 3 and UnitPrice lt 5))",
    );
  });

  it("generated-filters: empty, notEmpty and negated string operators", () => {
    // { empty: true } / { notEmpty: true } on Edm.String
    expect(v4({ ProductName: { $exists: false } })).toBe(
      "(ProductName eq '' or ProductName eq null)",
    );
    expect(v4({ ProductName: { $exists: true } })).toBe(
      "(ProductName ne '' and ProductName ne null)",
    );
    // { notContains: 'Coffee' } / { notStarts: 'Ch' } / { notEnds: 'ea' }
    expect(v4({ $not: pattern("/Coffee/") })).toBe("not contains(ProductName,'Coffee')");
    expect(v4({ $not: pattern("/^Ch/") })).toBe("not startswith(ProductName,'Ch')");
    expect(v4({ $not: pattern("/ea$/") })).toBe("not endswith(ProductName,'ea')");
    // format-filters.ts: notSubstringof on v2
    expect(v2({ $not: pattern("/Coffee/") })).toBe("not substringof('Coffee',ProductName)");
  });

  it("generated-query-params: sorting, selection, paging, count", () => {
    const products = reader(northwindV4(), SAP_V4, "Products");
    // sorters: [{ name: 'CategoryID', desc: false }, { name: 'ProductName', desc: true }]
    expect(
      products({
        orderBy: [
          { path: "CategoryID", desc: false },
          { path: "ProductName", desc: true },
        ],
      }),
    ).toBe("Products?$orderby=CategoryID asc,ProductName desc");
    // select: ['ProductID', 'ProductName', 'UnitPrice']
    expect(products({ select: ["ProductID", "ProductName", "UnitPrice"] })).toBe(
      "Products?$select=ProductID,ProductName,UnitPrice",
    );
    expect(products({ top: 20, skip: 40 })).toBe("Products?$top=20&$skip=40");
    // inlinecount: 'allpages'
    expect(products({ count: true })).toBe("Products?$count=true");
    expect(reader(northwindV2(), SAP_V2, "Products")({ count: true })).toBe(
      "Products?$inlinecount=allpages",
    );
  });

  it("generated-query-params: combined parameters, in the prototype's parameter order", () => {
    const products = reader(northwindV4(), SAP_V4, "Products");
    expect(
      products({
        top: 10,
        skip: 20,
        filter: { $and: [{ CategoryID: "1" }, { Discontinued: false }] },
        select: ["ProductID", "ProductName", "UnitPrice"],
        orderBy: [{ path: "ProductName", desc: false }],
      }),
    ).toBe(
      "Products?$top=10&$skip=20&$filter=(CategoryID eq 1 and Discontinued eq false)&$select=ProductID,ProductName,UnitPrice&$orderby=ProductName asc",
    );
    expect(
      v4({
        $and: [
          pattern("/Coffee/"),
          { UnitPrice: { $gt: "10" } },
          { UnitsInStock: { $lte: "50" } },
          { Discontinued: false },
        ],
      }),
    ).toBe(
      "(contains(ProductName,'Coffee') and UnitPrice gt 10 and UnitsInStock le 50 and Discontinued eq false)",
    );
    expect(v4({ $or: [pattern("/Chai/"), pattern("/Coffee/"), pattern("/Tea/")] })).toBe(
      "(contains(ProductName,'Chai') or contains(ProductName,'Coffee') or contains(ProductName,'Tea'))",
    );
  });

  it("entity-type.ts: search goes to `search` on v2 and `$search` on v4", () => {
    // Northwind declares no search; a searchable copy stands in for the prototype's service.
    expect(reader(searchable(northwindV2()), SAP_V2, "Products")({ search: "chai" })).toBe(
      "Products?search=chai",
    );
    expect(reader(searchable(northwindV4()), SAP_V4, "Products")({ search: "chai" })).toBe(
      "Products?$search=chai",
    );
  });

  it("generated-keys: named key predicates", () => {
    const path = (set: string, type: string, key: Record<string, unknown>) =>
      formatEntityPath(set, `NorthwindModel.${type}`, key, northwindV4(), SAP_V4);
    expect(path("Products", "Product", { ProductID: "42" })).toBe("Products(ProductID=42)");
    expect(path("Order_Details", "Order_Detail", { OrderID: "10248", ProductID: "11" })).toBe(
      "Order_Details(OrderID=10248,ProductID=11)",
    );
    expect(path("Categories", "Category", { CategoryID: "1" })).toBe("Categories(CategoryID=1)");
  });

  it("format-edm.ts: prefixed literals on v2; v4 bare (recorded SAP v4 traffic writes them bare)", () => {
    const guid = "01234567-89ab-cdef-0123-456789abcdef";
    const model = structuredClone(northwindV4());
    const product = model.entityTypes["NorthwindModel.Product"]!.properties;
    product.Token = {
      ...product.ProductName!,
      name: "Token",
      type: { kind: "primitive", name: "Guid" },
    };
    // notsapodata writes guid'…' here; the OData 4 form is bare.
    expect(filterer(model, SAP_V4, "Products")({ Token: guid })).toBe(`Token eq ${guid}`);
    // 'Edm.DateTimeOffset': notsapodata writes datetimeoffset'<Date#toISOString>'; v4 is bare.
    expect(
      filterer(
        northwindV4(),
        SAP_V4,
        "Orders",
      )({ OrderDate: { $gt: new Date(Date.UTC(2024, 0, 1)) } }),
    ).toBe("OrderDate gt 2024-01-01T00:00:00.000Z");
    // 'Edm.DateTime' from a calendar date: datetime'<date>T00:00:00'
    expect(filterer(northwindV2(), SAP_V2, "Orders")({ OrderDate: { $gt: "2024-01-01" } })).toBe(
      "OrderDate gt datetime'2024-01-01T00:00:00'",
    );
  });

  it("generated-expands: v2 path chain", () => {
    const products = reader(northwindV2(), SAP_V2, "Products");
    // entitySet.expand('Order_Details').expand('Order').expand('Employee')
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
  });

  it("generated-expands: v4 nested options, in the prototype's option order", () => {
    const customers = reader(northwindV4(), SAP_V4, "Customers");
    // .expand('Orders', { top: 10 }).expand('Order_Details', { skip: 5 }).expand('Product')
    expect(
      customers({
        expand: [
          {
            navigation: "Orders",
            top: 10,
            expand: [{ navigation: "Order_Details", skip: 5, expand: [{ navigation: "Product" }] }],
          },
        ],
      }),
    ).toBe("Customers?$expand=Orders($top=10;$expand=Order_Details($skip=5;$expand=Product))");
    // filter, then select, then the nested expand; `Employee($top=5)` as the prototype writes it
    const products = reader(northwindV4(), SAP_V4, "Products");
    expect(
      products({
        expand: [
          {
            navigation: "Order_Details",
            filter: { Quantity: { $gt: 10 } },
            select: ["OrderID", "ProductID", "Quantity"],
            expand: [{ navigation: "Order", expand: [{ navigation: "Employee", top: 5 }] }],
          },
        ],
      }),
    ).toBe(
      "Products?$expand=Order_Details($filter=Quantity gt 10;$select=OrderID,ProductID,Quantity;$expand=Order($expand=Employee($top=5)))",
    );
  });
});

describe("parity with notsapodata: intended differences", () => {
  it("$select always carries the key properties", () => {
    // Prototype: Order_Details($filter=Quantity gt 10;$select=OrderID,Quantity;…) and
    // Category($select=CategoryName). The key identifies the row for the hosts.
    const products = reader(northwindV4(), SAP_V4, "Products");
    expect(
      products({
        expand: [
          {
            navigation: "Order_Details",
            select: ["OrderID", "Quantity"],
            expand: [
              {
                navigation: "Product",
                expand: [{ navigation: "Category", select: ["CategoryName"] }],
              },
            ],
          },
        ],
      }),
    ).toBe(
      "Products?$expand=Order_Details($select=OrderID,Quantity,ProductID;$expand=Product($expand=Category($select=CategoryName,CategoryID)))",
    );
    // Prototype (entity-expand.spec): selectV2 = ['Orders/OrderId', 'Orders/OrderDate'].
    expect(
      reader(
        northwindV2(),
        SAP_V2,
        "Customers",
      )({
        select: ["CompanyName"],
        expand: [{ navigation: "Orders", select: ["OrderID", "OrderDate"] }],
      }),
    ).toBe(
      "Customers?$select=CompanyName,CustomerID,Orders/OrderID,Orders/OrderDate&$expand=Orders",
    );
  });

  it("a v2 $select made only of expansion selects keeps the root's own properties", () => {
    // Prototype: $select=Orders/OrderID alone, which asks for nothing of the customer itself.
    expect(
      reader(
        northwindV2(),
        SAP_V2,
        "Customers",
      )({
        expand: [{ navigation: "Orders", select: ["OrderID"] }],
      }),
    ).toBe("Customers?$select=*,Orders/OrderID&$expand=Orders");
  });

  it("a v2 filter on an expansion is never hoisted: to one it is asked of the related set, to many refused", () => {
    // Prototype (generated-expands): the filter goes into the root $filter with the path in
    // front, as "(root) and (hoisted)". Hoisting restricts the roots, while a filter on a relation
    // is meant to restrict the related rows.
    const product = { navigation: "Product", filter: { ProductName: "Chai" } };
    const { request, related } = planRead(
      { entitySet: "Order_Details", expand: [product] },
      northwindV2(),
      SAP_V2,
    );
    expect(request.query).toEqual([["$expand", "Product"]]);
    expect(related).toMatchObject([{ entitySet: "Products", filter: product.filter }]);
    const customers = reader(northwindV2(), SAP_V2, "Customers");
    const orders = { navigation: "Orders", filter: { OrderID: 1 } };
    expect(queryError(() => customers({ expand: [orders] })).code).toBe("UNSUPPORTED_ON_V2");
  });

  it("no default $top, and a sort direction is always written", () => {
    // Prototype: $top=1000 when no top is given; `sorters: ['ProductName']` → "ProductName".
    const products = reader(northwindV4(), SAP_V4, "Products");
    expect(products()).toBe("Products");
    expect(products({ orderBy: [{ path: "ProductName" }] })).toBe(
      "Products?$orderby=ProductName asc",
    );
  });

  it("a v2 datetime literal has no zone designator", () => {
    // Prototype, from a Date or a string: datetime'2024-01-01T10:20:30.000Z'. The v2 literal is
    // local to the property; the prototype's own calendar-date path writes it without "Z".
    expect(
      filterer(
        northwindV2(),
        SAP_V2,
        "Orders",
      )({
        OrderDate: { $gt: new Date(Date.UTC(2024, 0, 1, 10, 20, 30)) },
      }),
    ).toBe("OrderDate gt datetime'2024-01-01T10:20:30'");
  });

  it("Edm.Date from a Date object is the date, not the time", () => {
    // Prototype bug: toISOString().slice(10) → "T00:00:00.000Z".
    const model = structuredClone(northwindV4());
    const order = model.entityTypes["NorthwindModel.Order"]!.properties;
    order.OrderDate = { ...order.OrderDate!, type: { kind: "primitive", name: "Date" } };
    expect(filterer(model, SAP_V4, "Orders")({ OrderDate: new Date(Date.UTC(2024, 0, 31)) })).toBe(
      "OrderDate eq 2024-01-31",
    );
  });

  it("a property the model does not have is refused, not written unquoted", () => {
    // Prototype: an unknown field's value goes into the filter as is (Name eq Chai).
    const products = filterer(northwindV4(), SAP_V4, "Products");
    expect(queryError(() => products({ Nope: "Chai" })).code).toBe("UNKNOWN_PROPERTY");
  });
});
