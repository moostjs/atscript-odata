import type { FilterExpr } from "@uniqu/core";
import { describe, expect, it } from "vite-plus/test";

import type { ServiceModel } from "../../edm/model";
import { buildCountRequest } from "../../query";
import {
  featuresV4,
  gatewayV2,
  northwindV2,
  northwindV4,
  queryError,
  reader,
  SAP_V2,
  SAP_V4,
  sapV4,
  STD_V4,
} from "./helpers";

/** The filter every read of the restricted sets needs to get past `requiredInFilter`. */
const CUSTOMER = { CustomerId: "C1" };
const STATUS = { status: "O" };

describe("entity set capabilities (v2 sap:* attributes)", () => {
  const orders = reader(gatewayV2(), SAP_V2, "OrderSet");
  const items = reader(gatewayV2(), SAP_V2, "OrderItemSet");
  const customers = reader(gatewayV2(), SAP_V2, "CustomerSet");

  it("refuses an unknown entity set", () => {
    const error = queryError(() => reader(gatewayV2(), SAP_V2, "NopeSet")());
    expect(error.code).toBe("UNKNOWN_ENTITY_SET");
    expect(error.path).toBe("NopeSet");
    expect(queryError(() => reader(gatewayV2(), SAP_V2, "toString")()).code).toBe(
      "UNKNOWN_ENTITY_SET",
    );
  });

  it("refuses a set that is not addressable", () => {
    const error = queryError(() => items());
    expect(error.code).toBe("NOT_ADDRESSABLE");
    expect(queryError(() => items({ key: { OrderId: "1", ItemNo: "10" } })).code).toBe(
      "NOT_ADDRESSABLE",
    );
  });

  it("refuses filtering and sorting by properties marked non-filterable / non-sortable", () => {
    const filter = queryError(() => orders({ filter: { ...CUSTOMER, CustomerName: "Acme" } }));
    expect(filter.code).toBe("NOT_FILTERABLE");
    expect(filter.path).toBe("CustomerName");
    expect(filter.message).toBe('"CustomerName" cannot be used in a filter on OrderSet');
    expect(
      queryError(() => orders({ filter: { ...CUSTOMER, $or: [{ Status: "A" }, { StatusFc: 1 }] } }))
        .path,
    ).toBe("StatusFc");
    const sort = queryError(() =>
      orders({ filter: CUSTOMER, orderBy: [{ path: "CustomerName" }] }),
    );
    expect(sort.code).toBe("NOT_SORTABLE");
    expect(sort.path).toBe("CustomerName");
    expect(orders({ filter: CUSTOMER, orderBy: [{ path: "OrderDate", desc: true }] })).toBe(
      "OrderSet?$filter=CustomerId eq 'C1'&$orderby=OrderDate desc",
    );
  });

  it("refuses search where the set is not searchable", () => {
    expect(orders({ filter: CUSTOMER, search: "x" })).toBe(
      "OrderSet?$filter=CustomerId eq 'C1'&search=x",
    );
    const error = queryError(() => reader(northwindV2(), SAP_V2, "Products")({ search: "chai" }));
    expect(error.code).toBe("NOT_SEARCHABLE");
    expect(error.message).toBe("Products does not support free-text search");
  });

  it("refuses counting where the set is not countable", () => {
    expect(queryError(() => customers({ count: true })).code).toBe("NOT_COUNTABLE");
    expect(customers({ count: false })).toBe("CustomerSet");
  });

  it("pages a set marked not pageable all the same: sap:pageable is advisory", () => {
    // SAP Gateway honours $top on such sets. The set is not addressable either; lift that.
    const model: ServiceModel = structuredClone(gatewayV2());
    model.entitySets.OrderItemSet!.capabilities.addressable = true;
    expect(model.entitySets.OrderItemSet!.capabilities.topSupported).toBe(false);
    const set = reader(model, SAP_V2, "OrderItemSet");
    expect(set({ top: 10 })).toBe("OrderItemSet?$top=10");
    expect(set({ top: 10, skip: 20 })).toBe("OrderItemSet?$top=10&$skip=20");
    expect(set({ skip: 0 })).toBe("OrderItemSet");
  });

  it("follows a navigation to the capabilities of the set it is bound to", () => {
    const model: ServiceModel = structuredClone(gatewayV2());
    model.entitySets.OrderItemSet!.capabilities.addressable = true;
    const set = reader(model, SAP_V2, "OrderItemSet");
    expect(set({ filter: { "Order.Status": "A" } })).toBe(
      "OrderItemSet?$filter=Order/Status eq 'A'",
    );
    const filter = queryError(() => set({ filter: { "Order.CustomerName": "Acme" } }));
    expect(filter.code).toBe("NOT_FILTERABLE");
    expect(filter.path).toBe("Order.CustomerName");
    expect(filter.message).toBe('"Order.CustomerName" cannot be used in a filter on OrderSet');
    expect(queryError(() => set({ orderBy: [{ path: "Order.StatusFc" }] })).code).toBe(
      "NOT_SORTABLE",
    );
    // A path-based entry on the set the read starts from.
    model.entitySets.OrderItemSet!.capabilities.nonFilterable = ["Order/Country"];
    const path = queryError(() => set({ filter: { "Order.Country": "DE" } }));
    expect(path.message).toBe('"Order.Country" cannot be used in a filter on OrderItemSet');
  });
});

describe("entity set capabilities (v4 Capabilities.* annotations)", () => {
  const orders = reader(featuresV4(), SAP_V4, "Orders");

  it("refuses what the annotations rule out", () => {
    expect(queryError(() => orders({ filter: { ...STATUS, tags: "x" } })).code).toBe(
      "NOT_FILTERABLE",
    );
    expect(queryError(() => orders({ filter: STATUS, orderBy: [{ path: "tags" }] })).code).toBe(
      "NOT_SORTABLE",
    );
    expect(queryError(() => orders({ filter: STATUS, count: true })).code).toBe("NOT_COUNTABLE");
    // TopSupported / SkipSupported false are advisory: paging is sent.
    expect(orders({ filter: STATUS, top: 5, skip: 5 })).toBe(
      "Orders?$top=5&$skip=5&$filter=status eq 'O'",
    );
    expect(queryError(() => orders({ filter: STATUS, search: "x" })).code).toBe("NOT_SEARCHABLE");
    expect(orders({ filter: STATUS, orderBy: [{ path: "number" }] })).toBe(
      "Orders?$filter=status eq 'O'&$orderby=number asc",
    );
  });

  it("refuses expanding a navigation listed as non-expandable", () => {
    const error = queryError(() => orders({ filter: STATUS, expand: [{ navigation: "items" }] }));
    expect(error.code).toBe("NOT_EXPANDABLE");
    expect(error.path).toBe("items");
    expect(error.message).toBe('"items" cannot be expanded on Orders');
    expect(orders({ filter: STATUS, expand: [{ navigation: "customer" }] })).toBe(
      "Orders?$filter=status eq 'O'&$expand=customer",
    );
    // Reached through another set, the restriction of the target set still applies.
    const customers = reader(featuresV4(), SAP_V4, "Customers");
    const nested = queryError(() =>
      customers({ expand: [{ navigation: "orders", expand: [{ navigation: "items" }] }] }),
    );
    expect(nested.code).toBe("NOT_EXPANDABLE");
    expect(nested.path).toBe("orders.items");
  });

  it("applies the target set's rules to the options of an expansion", () => {
    const customers = reader(featuresV4(), SAP_V4, "Customers");
    const filter = queryError(() =>
      customers({ expand: [{ navigation: "orders", filter: { tags: "x" } }] }),
    );
    expect(filter.code).toBe("NOT_FILTERABLE");
    expect(filter.path).toBe("orders.tags");
    expect(
      queryError(() =>
        customers({ expand: [{ navigation: "orders", orderBy: [{ path: "tags" }] }] }),
      ).code,
    ).toBe("NOT_SORTABLE");
    expect(
      queryError(() => customers({ expand: [{ navigation: "orders", count: true }] })).code,
    ).toBe("NOT_COUNTABLE");
    expect(customers({ expand: [{ navigation: "orders", filter: { number: "A-1" } }] })).toBe(
      "Customers?$expand=orders($filter=number eq 'A-1')",
    );
  });

  it("applies the target set's rules inside a lambda", () => {
    const customers = reader(featuresV4(), STD_V4, "Customers");
    expect(customers({ filter: { orders: { $some: { number: "A-1" } } } as FilterExpr })).toBe(
      "Customers?$filter=orders/any(d:d/number eq 'A-1')",
    );
    const error = queryError(() =>
      customers({ filter: { orders: { $some: { tags: "x" } } } as FilterExpr }),
    );
    expect(error.code).toBe("NOT_FILTERABLE");
    expect(error.path).toBe("orders.tags");
  });

  it("refuses filtering and sorting where the whole set forbids it", () => {
    const model: ServiceModel = structuredClone(northwindV4());
    Object.assign(model.entitySets.Products!.capabilities, { filterable: false, sortable: false });
    const products = reader(model, SAP_V4, "Products");
    const filter = queryError(() => products({ filter: { ProductID: 1 } }));
    expect(filter.code).toBe("NOT_FILTERABLE");
    expect(filter.message).toBe("Products does not support filtering");
    expect(queryError(() => products({ orderBy: [{ path: "ProductID" }] })).code).toBe(
      "NOT_SORTABLE",
    );
    expect(products({ filter: {}, orderBy: [] })).toBe("Products");
    // Also as the target of an expansion.
    const categories = reader(model, SAP_V4, "Categories");
    expect(
      queryError(() =>
        categories({ expand: [{ navigation: "Products", filter: { ProductID: 1 } }] }),
      ).code,
    ).toBe("NOT_FILTERABLE");
  });

  it("honours type-level marks on a property", () => {
    const model: ServiceModel = structuredClone(northwindV4());
    const name = model.entityTypes["NorthwindModel.Product"]!.properties.ProductName!;
    name.filterable = false;
    name.sortable = false;
    const products = reader(model, SAP_V4, "Products");
    expect(queryError(() => products({ filter: { ProductName: "x" } })).code).toBe(
      "NOT_FILTERABLE",
    );
    expect(queryError(() => products({ orderBy: [{ path: "ProductName" }] })).code).toBe(
      "NOT_SORTABLE",
    );
  });
});

describe("mandatory filters", () => {
  // OrderSet is sap:requires-filter, CustomerId sap:required-in-filter; v4 Orders RequiresFilter
  // with status as a required property.
  const orders = reader(gatewayV2(), SAP_V2, "OrderSet");
  const v4Orders = reader(featuresV4(), SAP_V4, "Orders");

  it("are advisory: the read is sent without them, and the service decides", () => {
    // SAP Gateway answered most such reads; one that needs the filter answers 400.
    expect(orders()).toBe("OrderSet");
    expect(orders({ filter: {} })).toBe("OrderSet");
    expect(orders({ search: "x" })).toBe("OrderSet?search=x");
    expect(orders({ filter: { Status: "A" } })).toBe("OrderSet?$filter=Status eq 'A'");
    expect(orders({ filter: { $or: [{ CustomerId: "C1" }, { Status: "A" }] } })).toBe(
      "OrderSet?$filter=(CustomerId eq 'C1' or Status eq 'A')",
    );
    expect(buildCountRequest({ entitySet: "OrderSet" }, gatewayV2(), SAP_V2).path).toBe(
      "OrderSet/$count",
    );
    expect(v4Orders({ filter: { number: "1" } })).toBe("Orders?$filter=number eq '1'");
    expect(orders({ key: { OrderId: "1" } })).toBe("OrderSet(OrderId='1')");
  });
});

describe("filter expression restrictions", () => {
  it("are left to the service", () => {
    const lax = reader(gatewayV2(), SAP_V2, "OrderSet");
    expect(lax({ filter: { CustomerId: { $in: ["C1", "C2"] } } })).toBe(
      "OrderSet?$filter=(CustomerId eq 'C1' or CustomerId eq 'C2')",
    );
    expect(
      lax({
        filter: { ...CUSTOMER, Country: { $regex: "/^D/" }, OrderDate: { $ne: "2024-01-01" } },
      }),
    ).toBe(
      "OrderSet?$filter=(CustomerId eq 'C1' and startswith(Country,'D') and OrderDate ne datetime'2024-01-01T00:00:00')",
    );
    // The production RAP fixture marks its amounts multi-value; a range on them goes out.
    expect(
      reader(sapV4(), SAP_V4, "order_items")({ filter: { OrderAmount: { $gte: "10" } } }),
    ).toBe("order_items?$filter=OrderAmount ge 10");
    // The other refusals are not affected.
    expect(queryError(() => lax({ filter: { ...CUSTOMER, CustomerName: "x" } })).code).toBe(
      "NOT_FILTERABLE",
    );
  });
});
