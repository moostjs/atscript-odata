import type { FilterExpr } from "@uniqu/core";
import { describe, expect, it } from "vite-plus/test";

import { resolveType, structuredMembers } from "../../codec/types";
import type { PropertyModel, ServiceModel } from "../../edm/model";
import type { ProtocolContext } from "../../protocol";
import {
  allowedWrites,
  describeEntitySet,
  describeField,
  isODataQueryError,
  ODataQueryError,
  planRead,
  type FieldOperator,
} from "../../query";
import {
  context,
  featuresV4,
  gatewayV2,
  model,
  northwindV2,
  northwindV4,
  odataV2,
  sapV4,
  SAP_V2,
  SAP_V4,
  STD_V4,
  tripPin,
} from "./helpers";

const OPERATORS: FieldOperator[] = [
  "$eq",
  "$ne",
  "$gt",
  "$gte",
  "$lt",
  "$lte",
  "$in",
  "$nin",
  "$exists",
  "$regex",
  "$some",
  "$none",
];

/** Two valid values of a property's type, as a caller would write them. */
function samples(property: PropertyModel | undefined, service: ServiceModel): [unknown, unknown] {
  if (!property) return ["A", "B"];
  const type = resolveType(property.type, service);
  if (type.kind === "enum") {
    const names = type.enumType?.members.map((member) => member.name) ?? [];
    return [names[0], names[1] ?? names[0]];
  }
  if (type.kind !== "primitive") return ["A", "B"];
  switch (type.name) {
    case "Boolean":
      return [true, false];
    case "Byte":
    case "SByte":
    case "Int16":
    case "Int32":
    case "Int64":
      return [1, 2];
    case "Decimal":
      return ["1.5", "2.5"];
    case "Double":
    case "Single":
      return [1.5, 2.5];
    case "Guid":
      return ["01234567-89ab-cdef-0123-456789abcdef", "11234567-89ab-cdef-0123-456789abcdef"];
    case "DateTime":
      return property.dateOnly ? ["2024-01-31", "2024-02-01"] : [1706696430000, 1706696431000];
    case "DateTimeOffset":
      return ["2024-01-31T10:20:30Z", "2024-02-01T10:20:30Z"];
    case "Date":
      return ["2024-01-31", "2024-02-01"];
    case "Time":
    case "TimeOfDay":
      return ["12:30:00", "13:30:00"];
    case "Duration":
      return ["PT1H", "PT2H"];
    case "Binary":
      return ["AQID", "BAUG"];
    default:
      return ["A", "B"];
  }
}

function operand(op: FieldOperator, [first, second]: [unknown, unknown]): unknown {
  switch (op) {
    case "$in":
    case "$nin":
      return [first, second];
    case "$exists":
      return true;
    case "$regex":
      return "/^A/";
    case "$some":
    case "$none":
      return {};
    default:
      return first;
  }
}

function accepted(run: () => unknown): boolean {
  try {
    run();
    return true;
  } catch (error) {
    if (error instanceof ODataQueryError) return false;
    throw error;
  }
}

/** Every path worth asking about: members, complex members below them, and to-one hops. */
function pathsOf(service: ServiceModel, entityType: string): string[] {
  const paths: string[] = ["Nope", "Nope.Deeper"];
  const walk = (typeName: string, kind: "entity" | "complex", prefix: string, depth: number) => {
    const members = structuredMembers(typeName, kind, service);
    if (!members) return;
    for (const property of Object.values(members.properties)) {
      paths.push(`${prefix}${property.name}`);
      if (property.type.kind === "complex" && depth < 3) {
        walk(property.type.name, "complex", `${prefix}${property.name}.`, depth + 1);
      }
    }
    for (const navigation of Object.values(members.navigations)) {
      paths.push(`${prefix}${navigation.name}`);
      if (depth < 1) walk(navigation.target, "entity", `${prefix}${navigation.name}.`, depth + 1);
    }
  };
  walk(entityType, "entity", "", 0);
  return paths;
}

/** The model with every set addressable: what a path allows is not about how the set is reached. */
function addressable(service: ServiceModel): ServiceModel {
  const clone = structuredClone(service);
  for (const set of Object.values(clone.entitySets)) set.capabilities.addressable = true;
  return clone;
}

/** Northwind with capability lists only: no marks on the properties themselves. */
function restrictedNorthwind(): ServiceModel {
  const service = structuredClone(northwindV4());
  Object.assign(service.entitySets.Products!.capabilities, {
    nonFilterable: ["UnitPrice", "Supplier", "Category/Description"],
    nonSortable: ["ProductName", "Category/CategoryName", "Supplier"],
    requiredInFilter: ["Discontinued"],
    filterRestrictions: {
      CategoryID: "multi-value",
      UnitsInStock: "interval",
      ProductID: "single-value",
    },
  });
  Object.assign(service.entitySets.Categories!.capabilities, {
    nonFilterable: ["CategoryName"],
    nonSortable: ["Description"],
  });
  service.entitySets.Suppliers!.capabilities.sortable = false;
  return service;
}

const FIXTURES: [string, () => ServiceModel, ProtocolContext[]][] = [
  ["northwind-v4 with capability lists", restrictedNorthwind, [SAP_V4, STD_V4]],
  ["northwind-v2", northwindV2, [SAP_V2]],
  ["northwind-v4", northwindV4, [SAP_V4]],
  ["TripPin", tripPin, [STD_V4, SAP_V4]],
  ["gateway-v2-synthetic", gatewayV2, [SAP_V2, context("v2", "standard")]],
  ["v4-features-synthetic", featuresV4, [SAP_V4, STD_V4]],
  ["sap-v4", sapV4, [SAP_V4]],
  ["odata-v2", odataV2, [SAP_V2]],
  ["hana-v4-param", () => model("hana-v4-param.xml"), [SAP_V4]],
];

describe("describeField says exactly what planRead accepts", () => {
  it.each(FIXTURES)("%s: every path of every entity set", (_, load, contexts) => {
    const service = addressable(load());
    let checked = 0;
    for (const ctx of contexts) {
      for (const set of Object.values(service.entitySets).slice(0, 12)) {
        const required = set.capabilities.requiredInFilter.map((listed) =>
          listed.replace(/\//g, "."),
        );
        const mandatory = (except?: string): FilterExpr[] =>
          required
            .filter((path) => path !== except)
            .map((path) => ({
              [path]: samples(describeField(service, set.name, path, ctx).property, service)[0],
            }));
        const plans = (filter: FilterExpr, orderBy?: string) =>
          accepted(() =>
            planRead(
              {
                entitySet: set.name,
                filter,
                ...(orderBy === undefined ? {} : { orderBy: [{ path: orderBy }] }),
              },
              service,
              ctx,
            ),
          );

        for (const path of pathsOf(service, set.entityType)) {
          const field = describeField(service, set.name, path, ctx);
          const values = samples(field.property, service);
          const usable: FieldOperator[] = [];
          for (const op of OPERATORS) {
            const filter: FilterExpr = {
              $and: [...mandatory(path), { [path]: { [op]: operand(op, values) } }],
            };
            if (plans(filter)) usable.push(op);
          }
          const insensitive = plans({
            $and: [...mandatory(path), { [path]: { $regex: "/a/i" } }],
          });
          const sortable = plans({ $and: mandatory() }, path);
          expect({
            set: set.name,
            path,
            filterOps: field.filterOps,
            filterable: field.filterable,
            sortable: field.sortable,
            caseInsensitivePatterns: field.caseInsensitivePatterns,
          }).toEqual({
            set: set.name,
            path,
            filterOps: usable,
            filterable: usable.length > 0,
            sortable,
            caseInsensitivePatterns: insensitive,
          });
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(10);
  });

  it("reports the key properties a set can be sorted by, as planRead sorts", () => {
    for (const [, load, contexts] of FIXTURES) {
      const service = addressable(load());
      const ctx = contexts[0]!;
      for (const set of Object.values(service.entitySets).slice(0, 12)) {
        const described = describeEntitySet(service, set.name, ctx);
        const sortable = described.key.filter((name) =>
          accepted(() => {
            const filter = Object.fromEntries(
              described.requiredFilters.map((path) => [
                path,
                samples(describeField(service, set.name, path, ctx).property, service)[0],
              ]),
            );
            planRead({ entitySet: set.name, filter, orderBy: [{ path: name }] }, service, ctx);
          }),
        );
        expect([set.name, described.sortableKey]).toEqual([set.name, sortable]);
      }
    }
  });
});

describe("describeField", () => {
  const ALL: FieldOperator[] = [
    "$eq",
    "$ne",
    "$gt",
    "$gte",
    "$lt",
    "$lte",
    "$in",
    "$nin",
    "$exists",
  ];

  it("describes a string, a number and a non-filterable property (v2 sap:* attributes)", () => {
    const field = (path: string) => describeField(gatewayV2(), "OrderSet", path, SAP_V2);
    expect(field("Status")).toEqual({
      path: "Status",
      kind: "property",
      property: gatewayV2().entityTypes["ZDEMO_ORDERS_SRV.Order"]!.properties.Status,
      filterable: true,
      sortable: true,
      // OData v2 has no $apply.
      groupable: false,
      filterOps: [...ALL, "$regex"],
      allowedFilterOps: [...ALL, "$regex"],
      requiredInFilter: false,
      caseInsensitivePatterns: true,
    });
    expect(field("NetAmount")).toMatchObject({
      filterable: true,
      sortable: true,
      filterOps: ALL,
      caseInsensitivePatterns: false,
    });
    expect(field("CustomerName")).toMatchObject({
      kind: "property",
      filterable: false,
      sortable: false,
      filterOps: [],
      allowedFilterOps: [],
    });
  });

  it("narrows the operators by the service's filter restriction", () => {
    const field = (path: string) => describeField(gatewayV2(), "OrderSet", path, SAP_V2);
    expect(field("CustomerId")).toMatchObject({
      filterOps: [...ALL, "$regex"],
      allowedFilterOps: ["$eq"],
      filterRestriction: "single-value",
      requiredInFilter: true,
    });
    expect(field("Country")).toMatchObject({
      allowedFilterOps: ["$eq", "$in"],
      filterRestriction: "multi-value",
      requiredInFilter: false,
    });
    expect(field("OrderDate")).toMatchObject({
      filterOps: ALL,
      allowedFilterOps: ["$eq", "$gt", "$gte", "$lt", "$lte"],
      filterRestriction: "interval",
    });
    expect(field("Status").filterRestriction).toBeUndefined();
    // v4 Capabilities.FilterRestrictions
    expect(describeField(featuresV4(), "Orders", "status", SAP_V4)).toMatchObject({
      allowedFilterOps: ["$eq"],
      filterRestriction: "single-value",
      requiredInFilter: true,
    });
    expect(describeField(sapV4(), "order_items", "OrderAmount", SAP_V4)).toMatchObject({
      filterOps: ALL,
      allowedFilterOps: ["$eq", "$in"],
    });
  });

  it("describes enums, collections, complex values and their members", () => {
    const field = (path: string) => describeField(tripPin(), "People", path, STD_V4);
    expect(field("Gender")).toMatchObject({ filterOps: ALL, sortable: true });
    expect(field("Emails")).toMatchObject({ kind: "property", filterable: false, sortable: false });
    expect(field("HomeAddress")).toMatchObject({ filterable: false, sortable: false });
    expect(field("HomeAddress.City.Name")).toMatchObject({
      kind: "property",
      filterOps: [...ALL, "$regex"],
      sortable: true,
    });
    expect(field("AddressInfo.Address")).toMatchObject({ kind: "unknown", filterable: false });
    expect(field("Nope")).toEqual({
      path: "Nope",
      kind: "unknown",
      filterable: false,
      sortable: false,
      groupable: false,
      filterOps: [],
      allowedFilterOps: [],
      requiredInFilter: false,
      caseInsensitivePatterns: false,
    });
    expect(field("").kind).toBe("unknown");
  });

  it("describes navigations by version", () => {
    expect(describeField(tripPin(), "People", "Friends", STD_V4)).toMatchObject({
      kind: "navigation",
      filterable: true,
      sortable: false,
      filterOps: ["$some", "$none"],
    });
    expect(describeField(tripPin(), "People", "BestFriend", STD_V4).filterOps).toEqual([
      "$exists",
      "$some",
      "$none",
    ]);
    expect(describeField(northwindV2(), "Products", "Category", SAP_V2)).toMatchObject({
      kind: "navigation",
      filterable: false,
      filterOps: [],
    });
    // A property of a related entity is filterable and sortable on both versions.
    expect(describeField(northwindV2(), "Products", "Category.CategoryName", SAP_V2)).toMatchObject(
      { kind: "property", filterable: true, sortable: true },
    );
    expect(describeField(northwindV2(), "Products", "Order_Details.Quantity", SAP_V2).kind).toBe(
      "unknown",
    );
  });

  it("applies the rules of the set a navigation leads to", () => {
    const service = addressable(gatewayV2());
    expect(describeField(service, "OrderItemSet", "Order.Status", SAP_V2)).toMatchObject({
      filterable: true,
      sortable: true,
    });
    expect(describeField(service, "OrderItemSet", "Order.CustomerName", SAP_V2)).toMatchObject({
      filterable: false,
      sortable: false,
    });
  });

  it("describes an undeclared member of an open type as unknown, and types with no literal", () => {
    const field = (path: string) => describeField(featuresV4(), "Orders", path, STD_V4);
    expect(field("dynamicNote")).toMatchObject({
      kind: "unknown",
      filterOps: [],
      sortable: false,
    });
    expect(field("payload")).toMatchObject({ kind: "property", filterOps: ["$exists"] });
    expect(field("tags")).toMatchObject({ filterable: false, sortable: false });
    expect(field("sku").filterOps).toContain("$regex");
    expect(field("shipTo.position").filterOps).toEqual(["$exists"]);
  });

  it("follows the set as a whole", () => {
    const service = structuredClone(northwindV4());
    Object.assign(service.entitySets.Products!.capabilities, {
      filterable: false,
      sortable: false,
    });
    expect(describeField(service, "Products", "ProductName", SAP_V4)).toMatchObject({
      filterable: false,
      sortable: false,
      filterOps: [],
    });
    expect(describeField(service, "Products", "Category", SAP_V4).filterable).toBe(false);
  });

  it("describes an entity type that has no set by the marks on its properties", () => {
    const service = structuredClone(northwindV4());
    const product = service.entityTypes["NorthwindModel.Product"]!.properties;
    Object.assign(product.ProductName!, { filterable: false, sortable: false });
    Object.assign(product.UnitPrice!, { filterRestriction: "interval", requiredInFilter: true });
    const field = (path: string) =>
      describeField(service, { entityType: "NorthwindModel.Product" }, path, SAP_V4);
    expect(field("ProductName")).toMatchObject({ filterable: false, sortable: false });
    expect(field("UnitPrice")).toMatchObject({
      filterOps: ALL,
      allowedFilterOps: ["$eq", "$gt", "$gte", "$lt", "$lte"],
      filterRestriction: "interval",
      requiredInFilter: true,
      sortable: true,
    });
    expect(field("Category.CategoryName").filterable).toBe(true);
  });

  it("refuses a set or type the model does not have", () => {
    for (const target of ["Nope", "toString", { entityType: "Nope.Type" }]) {
      expect(() => describeField(northwindV4(), target, "x", SAP_V4)).toThrow(ODataQueryError);
    }
    expect(() => describeEntitySet(northwindV4(), "Nope", SAP_V4)).toThrow(
      'The service has no entity set "Nope"',
    );
  });
});

describe("describeEntitySet", () => {
  it("describes a Gateway set", () => {
    expect(describeEntitySet(gatewayV2(), "OrderSet", SAP_V2)).toEqual({
      name: "OrderSet",
      entityType: "ZDEMO_ORDERS_SRV.Order",
      addressable: true,
      filterable: true,
      sortable: true,
      searchable: true,
      countable: true,
      aggregateFns: [],
      requiresFilter: true,
      requiredFilters: ["CustomerId"],
      key: ["OrderId"],
      sortableKey: ["OrderId"],
      navigations: [
        {
          name: "Items",
          target: "ZDEMO_ORDERS_SRV.OrderItem",
          collection: true,
          expandable: true,
          filterable: false,
        },
      ],
      insertable: true,
      updatable: true,
      deletable: false,
      optimisticConcurrency: ["ChangedAt"],
      parameters: false,
    });
    expect(describeEntitySet(gatewayV2(), "OrderItemSet", SAP_V2)).toMatchObject({
      addressable: false,
      searchable: false,
      key: ["OrderId", "ItemNo"],
      sortableKey: ["OrderId", "ItemNo"],
    });
    expect(describeEntitySet(gatewayV2(), "CustomerSet", SAP_V2).countable).toBe(false);
  });

  it("describes a v4 set with an inherited key and restricted navigations", () => {
    expect(describeEntitySet(featuresV4(), "Orders", SAP_V4)).toMatchObject({
      entityType: "demo.shop.v1.Order",
      countable: false,
      searchable: false,
      requiresFilter: true,
      requiredFilters: ["status"],
      key: ["id"],
      sortableKey: ["id"],
      navigations: [
        { name: "customer", collection: false, expandable: true, filterable: true },
        { name: "items", collection: true, expandable: false, filterable: true },
      ],
    });
  });

  it("tells the writes the service allows, and offers none where a host cannot write", () => {
    const writes = (service: ServiceModel, set: string) =>
      allowedWrites(describeEntitySet(service, set, SAP_V2));
    expect(writes(gatewayV2(), "OrderSet")).toEqual({ insert: true, update: true, delete: false });
    // Reached only through a navigation: whatever the set allows, a host cannot address it.
    const hidden = structuredClone(gatewayV2());
    hidden.entitySets.OrderSet!.capabilities.addressable = false;
    expect(describeEntitySet(hidden, "OrderSet", SAP_V2)).toMatchObject({
      addressable: false,
      insertable: true,
      updatable: true,
    });
    expect(writes(hidden, "OrderSet")).toEqual({ insert: false, update: false, delete: false });
    const drafted = structuredClone(gatewayV2());
    drafted.entitySets.OrderSet!.capabilities.draft = "root";
    expect(describeEntitySet(drafted, "OrderSet", SAP_V2).draft).toBe("root");
    expect(writes(drafted, "OrderSet")).toEqual({ insert: false, update: false, delete: false });
    expect(describeEntitySet(northwindV4(), "Orders", SAP_V4)).not.toHaveProperty(
      "optimisticConcurrency",
    );
  });

  it("describes a set of view parameters as one nothing is written to", () => {
    // As v2 `sap:semantics="parameters"` marks its entity type: its entities are parameter values.
    const service = structuredClone(gatewayV2());
    const set = service.entitySets.CustomerSet!;
    Object.assign(set.capabilities, { insertable: true, updatable: true, deletable: true });
    service.entityTypes[set.entityType]!.parameters = true;
    const described = describeEntitySet(service, "CustomerSet", SAP_V2);
    expect(described).toMatchObject({
      addressable: true,
      insertable: true,
      updatable: true,
      deletable: true,
      parameters: true,
    });
    expect(allowedWrites(described)).toEqual({ insert: false, update: false, delete: false });
    expect(describeEntitySet(featuresV4(), "Orders", SAP_V4).parameters).toBe(false);
  });

  it("leaves out key properties the set cannot sort by", () => {
    const service = structuredClone(northwindV4());
    service.entitySets.Order_Details!.capabilities.nonSortable = ["ProductID"];
    expect(describeEntitySet(service, "Order_Details", SAP_V4)).toMatchObject({
      key: ["OrderID", "ProductID"],
      sortableKey: ["OrderID"],
    });
    service.entitySets.Order_Details!.capabilities.sortable = false;
    expect(describeEntitySet(service, "Order_Details", SAP_V4).sortableKey).toEqual([]);
    service.entityTypes["NorthwindModel.Product"]!.properties.ProductID!.sortable = false;
    expect(describeEntitySet(service, "Products", SAP_V4).sortableKey).toEqual([]);
  });
});

describe("error guards", () => {
  it("recognizes a query error, also one from another copy of the package", () => {
    const error = new ODataQueryError("UNKNOWN_PROPERTY", "x", { path: "a" });
    expect(isODataQueryError(error)).toBe(true);
    const foreign = Object.assign(new Error("x"), {
      name: "ODataQueryError",
      code: "NOT_SORTABLE",
    });
    expect(isODataQueryError(foreign)).toBe(true);
    for (const value of [new Error("x"), { name: "ODataQueryError", code: "X" }, null, "x"]) {
      expect(isODataQueryError(value)).toBe(false);
    }
  });
});
