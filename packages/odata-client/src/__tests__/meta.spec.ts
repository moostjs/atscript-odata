import {
  defineAnnotatedType,
  deserializeAnnotatedType,
  type TAtscriptAnnotatedType,
  type TAtscriptTypeObject,
} from "@atscript/typescript/utils";
import { metaSerializeOptions, serializeMetaType } from "@atscript/db/meta";
import { buildServiceTypes } from "@atscript/odata";
import { createTableDef, type ColumnDef } from "@atscript/ui";
import {
  columnDefaultCondition,
  columnFilterConditions,
  columnFilterKind,
} from "@atscript/ui-table";
import { describe, expect, it } from "vite-plus/test";

import { viewOf } from "../../../odata/src/__tests__/view-type";
import { buildMeta } from "../index";
import { clientView } from "../views";
import { features, gateway, northwindV2, northwindV4 } from "./helpers";

const COMPARISONS = ["$eq", "$ne", "$gt", "$gte", "$lt", "$lte", "$in", "$nin", "$exists"];

function orderMeta() {
  const { model, types } = gateway();
  return buildMeta({ model, entitySet: "OrderSet", type: types.Order! });
}

function propOf(type: TAtscriptAnnotatedType, name: string): TAtscriptAnnotatedType {
  return (type as TAtscriptAnnotatedType<TAtscriptTypeObject>).type.props.get(name)!;
}

function column(columns: ColumnDef[], path: string): ColumnDef {
  const found = columns.find((candidate) => candidate.path === path);
  if (!found) throw new Error(`No column "${path}"`);
  return found;
}

/** Every annotation key used anywhere in a serialized type. */
function annotationKeys(node: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const item of node) annotationKeys(item, into);
  } else if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "metadata" && value !== null && typeof value === "object") {
        for (const name of Object.keys(value)) into.add(name);
      }
      annotationKeys(value, into);
    }
  }
  return into;
}

describe("buildMeta: an SAP Gateway v2 entity set", () => {
  it("lists every scalar field with the set's sort and filter capabilities", () => {
    const meta = orderMeta();
    expect(meta.fields).toEqual({
      // sap:creatable="false" sap:updatable="false": the service computes it (`@db.default.store`).
      // Its `@meta.readonly` is the model's own annotation, in the type: it is in the write model
      // (a write drops it), so no `readOnly` here, as moost-db serves it.
      OrderId: { sortable: true, filterable: true, indexed: true },
      // sap:filter-restriction="single-value"
      CustomerId: { sortable: true, filterable: true, filterOps: ["$eq"] },
      // sap:sortable="false" sap:filterable="false", computed
      CustomerName: { sortable: false, filterable: false },
      // sap:filter-restriction="multi-value"
      Country: { sortable: true, filterable: true, filterOps: ["$eq", "$in"] },
      Status: { sortable: true, filterable: true },
      StatusFc: { sortable: false, filterable: false },
      // sap:filter-restriction="interval"
      OrderDate: {
        sortable: true,
        filterable: true,
        filterOps: ["$eq", "$gt", "$gte", "$lt", "$lte"],
      },
      PostingPeriod: { sortable: true, filterable: true },
      NetAmount: { sortable: true, filterable: true },
      Currency: { sortable: true, filterable: true },
      Quantity: { sortable: true, filterable: true },
      QuantityUnit: { sortable: true, filterable: true },
      Weight: { sortable: true, filterable: true },
      ContactEmail: { sortable: true, filterable: true },
      ChangedAt: { sortable: true, filterable: true },
      // The version token (ConcurrencyMode="Fixed" on ChangedAt): no property of the service.
      __etag: { sortable: false, filterable: false },
    });
  });

  it("names the key, the relations, the reads and writes that work and nothing else", () => {
    const { type: _type, fields: _fields, ...rest } = orderMeta();
    expect(rest).toEqual({
      searchable: true,
      vectorSearchable: false,
      geoSearchable: false,
      searchIndexes: [],
      primaryKeys: ["OrderId"],
      preferredId: ["OrderId"],
      // v2 has no lambda operators: the relation cannot be filtered by its rows.
      relations: [{ name: "Items", direction: "from", isArray: true }],
      actions: [],
      // sap:deletable="false": no remove.
      crud: {
        query: ["filter", "skip", "limit", "count", "sort", "select", "search", "with"],
        one: ["select", "with"],
        pages: ["filter", "page", "size", "sort", "select", "search", "with"],
        insert: [],
        update: [],
        replace: [],
      },
      // The entity's ETag, as moost-db names a table's version column.
      versionColumn: "__etag",
      aggregateFns: [],
      aggregateExpressions: false,
      conditionalAggregates: false,
      distinctFieldLists: false,
      nestedAggregates: false,
    });
    // No optimistic concurrency, no version column.
    const { model, types } = gateway();
    expect(
      buildMeta({ model, entitySet: "CustomerSet", type: types.Customer! }),
    ).not.toHaveProperty("versionColumn");
  });

  it("lists pages, but no $count, for a set that cannot count", () => {
    const { model, types } = gateway();
    const meta = buildMeta({ model, entitySet: "CustomerSet", type: types.Customer! });
    expect(meta.searchable).toBe(true);
    expect(meta.crud).toEqual({
      query: ["filter", "skip", "limit", "sort", "select", "search"],
      pages: ["filter", "page", "size", "sort", "select", "search"],
      one: ["select"],
    });
  });

  it("advertises no read at all for a set that cannot be addressed", () => {
    const { model, types } = gateway();
    const meta = buildMeta({ model, entitySet: "OrderItemSet", type: types.OrderItem! });
    expect(meta.crud).toEqual({});
    expect(meta.searchable).toBe(false);
    expect(meta.primaryKeys).toEqual(["OrderId", "ItemNo"]);
    expect(meta.relations).toEqual([{ name: "Order", direction: "to", isArray: false }]);
  });
});

describe("buildMeta: an OData v4 entity set", () => {
  const meta = () => {
    const { model, types } = features();
    return buildMeta({ model, entitySet: "Orders", type: types.Order! });
  };

  it("flattens complex properties, lists collections as leaves and skips navigations", () => {
    const { fields } = meta();
    expect(Object.keys(fields)).toEqual([
      // inherited from the base type
      "id",
      "createdAt",
      "number",
      "sku",
      "permissions",
      "color",
      "price.amount",
      "price.currency",
      "shipTo.street",
      "shipTo.city",
      "shipTo.postalCode",
      "tags",
      "quantity",
      "uom",
      "total",
      "currency",
      "status",
      "statusText",
      "statusFc",
      "customer_id",
      "__etag",
    ]);
    // Orders declares $apply (Aggregation.ApplySupported): a single value can be grouped by.
    expect(fields["price.amount"]).toEqual({ sortable: true, filterable: true, groupable: true });
    // A collection can be selected, never compared or sorted by.
    expect(fields.tags).toEqual({ sortable: false, filterable: false });
    expect(fields).not.toHaveProperty("price");
    expect(fields).not.toHaveProperty("customer");
  });

  it("lists the operators of text that is no Edm.String: it takes no $regex", () => {
    const { fields } = meta();
    // Edm.Guid
    expect(fields.id).toEqual({
      sortable: true,
      filterable: true,
      groupable: true,
      filterOps: COMPARISONS,
      indexed: true,
    });
    expect(fields.customer_id!.filterOps).toEqual(COMPARISONS);
    // an enumeration
    expect(fields.color!.filterOps).toEqual(COMPARISONS);
    // Edm.String: everything, so nothing is listed
    expect(fields.number).toEqual({ sortable: true, filterable: true, groupable: true });
    // a number takes no pattern anyway
    expect(fields.statusFc).toEqual({ sortable: true, filterable: true, groupable: true });
  });

  it("applies Capabilities.FilterRestrictions, also to an inherited property", () => {
    const { fields } = meta();
    expect(fields.status!.filterOps).toEqual(["$eq"]);
    expect(fields.createdAt!.filterOps).toEqual(["$eq", "$gt", "$gte", "$lt", "$lte"]);
  });

  it("marks a relation as filterable by its rows and drops paging a set that cannot count", () => {
    // Foreign keys of types in an OData inheritance hierarchy are not generated (their
    // navigations are `@db.rel.store`): here Order and Customer take the members of their base
    // type as their own, so the relation keeps its foreign key.
    const { model } = features();
    const document = model.entityTypes["demo.shop.v1.Document"]!;
    for (const name of ["demo.shop.v1.Order", "demo.shop.v1.Customer"]) {
      const type = model.entityTypes[name]!;
      type.properties = { ...document.properties, ...type.properties };
      type.navigations = { ...document.navigations, ...type.navigations };
      if (type.key.length === 0) type.key = document.key;
      delete type.baseType;
    }
    const { types } = buildServiceTypes(model, { service: "svc" });
    const { relations, crud, searchable } = buildMeta({
      model,
      entitySet: "Orders",
      type: types.Order!,
    });
    expect(relations).toEqual([
      { name: "customer", direction: "to", isArray: false, filterable: true },
    ]);
    // Not countable: no $count on /query; its /pages count the rows known. Declared not pageable
    // as well, which is advisory: $skip / $limit stay. It declares $apply: /query takes $groupBy.
    expect(crud).toEqual({
      query: ["filter", "skip", "limit", "sort", "select", "with", "groupBy"],
      pages: ["filter", "page", "size", "sort", "select", "with"],
      one: ["select", "with"],
    });
    expect(searchable).toBe(false);
  });

  it("lists a navigation without a foreign key as a store relation, as moost-db does", () => {
    // Northwind v4 declares no referential constraint: every navigation is @db.rel.store.
    const { model, types } = northwindV4();
    const meta = buildMeta({ model, entitySet: "Orders", type: types.Order! });
    expect(meta.relations).toEqual([
      { name: "Customer", direction: "store", isArray: false, filterable: true },
      { name: "Employee", direction: "store", isArray: false, filterable: true },
      { name: "Order_Details", direction: "store", isArray: true, filterable: true },
      { name: "Shipper", direction: "store", isArray: false, filterable: true },
    ]);
    expect(Object.keys(meta.fields)).not.toContain("Customer");
    expect(meta.crud.query).toContain("with");
    // atscript-ui reads the relations as it reads any other.
    expect(createTableDef(meta).relations.map((relation) => relation.name)).toEqual([
      "Customer",
      "Employee",
      "Order_Details",
      "Shipper",
    ]);
  });

  it("follows the service default: free-text search is on for v4 unless restricted", () => {
    const { model, types } = northwindV4();
    const northwind = buildMeta({ model, entitySet: "Customers", type: types.Customer! });
    expect(northwind.searchable).toBe(true);
    expect(northwind.crud.pages).toContain("search");
  });
});

describe("buildMeta: failures", () => {
  it("refuses an entity set the model does not have and a type that is no interface", () => {
    const { model, types } = gateway();
    expect(() => buildMeta({ model, entitySet: "Nowhere", type: types.Order! })).toThrow(
      'The service model has no entity set "Nowhere"',
    );
    const scalar = defineAnnotatedType().designType("string").$type;
    expect(() => buildMeta({ model, entitySet: "OrderSet", type: scalar })).toThrow(
      'The type of entity set "OrderSet" is not an interface',
    );
  });

  it("offers only a presence test on a property whose type has no literal form", () => {
    const { model, types } = gateway();
    model.entityTypes["ZDEMO_ORDERS_SRV.Order"]!.properties.Weight!.type = {
      kind: "primitive",
      name: "Untyped",
    };
    const meta = buildMeta({ model, entitySet: "OrderSet", type: types.Order! });
    expect(meta.fields.Weight).toEqual({
      sortable: true,
      filterable: true,
      filterOps: ["$exists"],
    });
    const weight = column(createTableDef(meta).columns, "Weight");
    expect(columnFilterConditions(weight)).toEqual(["null", "notNull"]);
  });

  it("lists a property the model does not know as selectable only", () => {
    const { model, types } = gateway();
    // A stale compiled type: the model was regenerated without the property.
    delete model.entityTypes["ZDEMO_ORDERS_SRV.Order"]!.properties.Weight;
    const meta = buildMeta({ model, entitySet: "OrderSet", type: types.Order! });
    expect(meta.fields.Weight).toEqual({ sortable: false, filterable: false });
  });
});

describe("the served type", () => {
  // F5 (atscript-db 0.1.197): the browser serializes with moost-db's own code, so a client cannot
  // tell its /meta type from a Moost server's for the same type (a copy of it before).
  it("is byte for byte what moost-db's serializer gives for the same type", () => {
    const { model, types } = gateway();
    types.Order!.metadata.set("db.http.path", "/odata/orders/OrderSet");
    for (const [entitySet, type] of [
      ["OrderSet", types.Order!],
      ["OrderItemSet", types.OrderItem!],
    ] as const) {
      const served = buildMeta({ model, entitySet, type }).type;
      expect(JSON.stringify(served), entitySet).toBe(
        JSON.stringify(serializeMetaType(type, metaSerializeOptions())),
      );
    }
  });

  it("is serialized as moost-db serves it", () => {
    const { type } = orderMeta();
    expect(type.$v).toBe(2);
    const keys = annotationKeys(type);
    // Storage annotations stay on the server side of an atscript-db backend.
    expect(keys.has("db.table")).toBe(false);
    expect(keys.has("db.space")).toBe(false);
    for (const kept of [
      "db.column.precision",
      "db.amount.currency.ref",
      "db.unit.ref",
      "meta.id",
      "meta.label",
      "meta.readonly",
      "expect.maxLength",
      "normalize.uppercase",
      "db.rel.from",
      "db.rel.FK",
      "ui.table.exclude",
      "ui.valueHelp",
    ]) {
      expect(keys.has(kept), kept).toBe(true);
    }
  });

  it("restores to a working type with the same properties", () => {
    const { model, types } = gateway();
    const meta = buildMeta({ model, entitySet: "OrderSet", type: types.Order! });
    const restored = deserializeAnnotatedType(
      meta.type,
    ) as TAtscriptAnnotatedType<TAtscriptTypeObject>;
    expect([...restored.type.props.keys()]).toEqual([
      ...(types.Order as TAtscriptAnnotatedType<TAtscriptTypeObject>).type.props.keys(),
    ]);
    expect(restored.metadata.get("meta.label" as never)).toBe("Sales Order");
    // The plain type requires the version token; the db validator (forms, the preflight) does not.
    expect(
      restored.validator().validate({ OrderId: "1", CustomerId: "C1", __etag: 'W/"1"' }, true),
    ).toBe(true);
  });

  it("serves a foreign key as a shallow reference to its target, with the target's URL", () => {
    const { types } = gateway();
    types.Order!.metadata.set("db.http.path", "/odata/orders/OrderSet");
    const served = serializeMetaType(types.OrderItem!);
    const orderId = (served.type as { props: Record<string, any> }).props.OrderId;
    expect(orderId.metadata["db.rel.FK"]).toBe(true);
    expect(orderId.ref).toEqual({
      field: "OrderId",
      type: {
        id: "Order",
        metadata: {
          "meta.label": "Sales Order",
          "db.http.path": "/odata/orders/OrderSet",
        },
      },
    });
    // A navigation is served with its whole target, as write payloads need it.
    const order = (served.type as { props: Record<string, any> }).props.Order;
    expect(Object.keys(order.type.props)).toContain("NetAmount");
  });

  it("points a foreign-key chain at its terminal field, as moost-db does", () => {
    const dictionary = defineAnnotatedType("object").id("Dictionary");
    dictionary.annotate("db.http.path" as never, "/api/dictionary" as never);
    dictionary.prop("code", defineAnnotatedType().designType("string").$type);
    const issue = defineAnnotatedType("object").id("Issue");
    const issueCode = defineAnnotatedType().ref(dictionary.$type, ["code"]);
    issueCode.annotate("db.rel.FK" as never, true as never);
    issue.prop("code", issueCode.$type);
    const view = defineAnnotatedType("object").id("IssueView");
    view.prop("code", defineAnnotatedType().ref(issue.$type, ["code"]).$type);

    const served = serializeMetaType(view.$type);
    const code = (served.type as { props: Record<string, any> }).props.code;
    // The direct hop is Issue.code; the value domain is Dictionary.code, reached through an FK.
    expect(code.ref).toEqual({
      field: "code",
      type: { id: "Dictionary", metadata: { "db.http.path": "/api/dictionary" } },
    });
    expect(code.metadata["db.rel.FK"]).toBe(true);
  });

  it("carries the write lifecycle in the type, as moost-db serves it, and no readOnly in fields", () => {
    const meta = orderMeta();
    // CustomerId: `sap:updatable="false"`; Status: `sap:creatable="false"`.
    expect(props(meta).CustomerId!.metadata).toMatchObject({ "db.writable.create": true });
    expect(props(meta).Status!.metadata).toMatchObject({ "db.writable.update": true });
    expect(props(meta).Country!.metadata).not.toHaveProperty("db.writable.create");
    expect(props(meta).Country!.metadata).not.toHaveProperty("db.writable.update");
    for (const name of ["CustomerId", "Status"]) {
      expect(meta.fields[name], name).not.toHaveProperty("readOnly");
    }
  });

  it("serves the currency, unit and precision annotations as moost-db does, no other db.* key", () => {
    // The generated model uses the reference forms; a literal currency or unit comes from the
    // developer's own annotations.
    const { model, types } = gateway();
    propOf(types.Order!, "Weight").metadata.set("db.unit" as never, "KG" as never);
    propOf(types.Order!, "Weight").metadata.set("db.index.plain" as never, "weight" as never);
    const keys = annotationKeys(
      buildMeta({ model, entitySet: "OrderSet", type: types.Order! }).type,
    );
    for (const kept of [
      "db.amount.currency.ref",
      "db.column.precision",
      "db.unit",
      "db.unit.ref",
    ]) {
      expect(keys.has(kept), kept).toBe(true);
    }
    expect(keys.has("db.index.plain")).toBe(false);
  });
});

describe("atscript-ui reads the metadata", () => {
  it("createTableDef turns it into the table's columns", () => {
    const def = createTableDef(orderMeta());
    // StatusFc is hidden in the service (@ui.table.exclude); Items is a relation, not a column.
    expect(def.columns.map((c) => c.path)).toEqual([
      "OrderId",
      "CustomerId",
      "CustomerName",
      "Country",
      "Status",
      "OrderDate",
      "PostingPeriod",
      "NetAmount",
      "Currency",
      "Quantity",
      "QuantityUnit",
      "Weight",
      "ContactEmail",
      "ChangedAt",
    ]);
    expect(def.fetchableFields.has("StatusFc")).toBe(true);
    expect(column(def.columns, "OrderId")).toMatchObject({
      label: "Order",
      type: "text",
      valueKind: "string",
      sortable: true,
      filterable: true,
      nullable: false,
    });
    // The service computes the order number: it carries no value constraint, so no maximum
    // length (a form would otherwise validate the read-only value). A property the caller writes
    // keeps its MaxLength.
    expect(column(def.columns, "OrderId").maxLen).toBeUndefined();
    expect(column(def.columns, "CustomerId")).toMatchObject({ maxLen: 10 });
    expect(column(def.columns, "CustomerName")).toMatchObject({
      label: "Customer Name",
      sortable: false,
      filterable: false,
    });
    expect(column(def.columns, "OrderDate")).toMatchObject({ valueKind: "date", nullable: true });
    expect(column(def.columns, "NetAmount")).toMatchObject({
      type: "number",
      valueKind: "decimal",
    });
    expect(column(def.columns, "ChangedAt")).toMatchObject({
      type: "datetime",
      valueKind: "timestamp",
    });
    expect(def.primaryKeys).toEqual(["OrderId"]);
    expect(def.preferredId).toEqual(["OrderId"]);
    expect(def.searchable).toBe(true);
    expect(def.canRemove).toBe(false);
    expect(def.relations).toEqual([{ name: "Items", direction: "from", isArray: true }]);
    expect(def.actions).toMatchObject({ table: [], row: [], rows: [] });
  });

  it("offers the filter conditions the reported operators allow", () => {
    const { columns } = createTableDef(orderMeta());
    const conditions = (path: string) => columnFilterConditions(column(columns, path));
    // Nothing reported: every condition of the kind.
    expect(conditions("Status")).toEqual([
      "eq",
      "ne",
      "contains",
      "starts",
      "ends",
      "bw",
      "null",
      "notNull",
      "regex",
    ]);
    expect(conditions("NetAmount")).toEqual([
      "eq",
      "ne",
      "gt",
      "gte",
      "lt",
      "lte",
      "bw",
      "null",
      "notNull",
    ]);
    // single-value and multi-value: equality only (several values are OR'd by the table).
    expect(conditions("CustomerId")).toEqual(["eq"]);
    expect(conditions("Country")).toEqual(["eq"]);
    expect(columnDefaultCondition(column(columns, "CustomerId"))).toBe("eq");
    // Not filterable at all.
    expect(conditions("CustomerName")).toEqual([]);
  });

  it("offers interval conditions on a date; atscript-ui also keeps 'ne', which is no interval", () => {
    const { columns } = createTableDef(orderMeta());
    const orderDate = column(columns, "OrderDate");
    expect(columnFilterKind(orderDate)).toBe("date");
    // A date condition is sent as a period ($gte + $lt). "ne" is sent as two open ranges
    // OR'd, which the interval restriction does not allow: atscript-ui decides by operator names
    // (ui-table column-filter.ts, TEMPORAL_OPS.ne), so the metadata cannot switch it off.
    expect(columnFilterConditions(orderDate)).toEqual(["eq", "ne", "gt", "gte", "lt", "lte", "bw"]);
  });

  it("offers no pattern condition on text that is no Edm.String", () => {
    const { model, types } = features();
    const { columns } = createTableDef(
      buildMeta({ model, entitySet: "Orders", type: types.Order! }),
    );
    expect(columnFilterConditions(column(columns, "customer_id"))).toEqual(["eq", "ne", "bw"]);
    expect(columnFilterConditions(column(columns, "color"))).toEqual([
      "eq",
      "ne",
      "bw",
      "null",
      "notNull",
    ]);
    // single-value on a status: equality
    expect(columnFilterConditions(column(columns, "status"))).toEqual(["eq"]);
    // nested fields are columns too
    expect(column(columns, "shipTo.city")).toMatchObject({ sortable: true, filterable: true });
    expect(columns.some((c) => c.path === "tags")).toBe(true);
  });

  it("gets the currency, unit and scale of an amount, as moost-db serves them", () => {
    // atscript-ui reads the currency, unit and precision annotations from the served type
    // (ui/src/form/measurement.ts); moost-db serves them in /meta, as is done here.
    const { columns } = createTableDef(orderMeta());
    expect(column(columns, "NetAmount")).toMatchObject({
      currencyRefField: "Currency",
      precisionScale: 2,
    });
    expect(column(columns, "Quantity")).toMatchObject({
      unitRefField: "QuantityUnit",
      precisionScale: 3,
    });
  });

  it("reads a Northwind table the same way", () => {
    const { model, types } = northwindV2();
    const def = createTableDef(buildMeta({ model, entitySet: "Orders", type: types.Order! }));
    expect(def.columns.map((c) => c.path)).toEqual([
      "OrderID",
      "CustomerID",
      "EmployeeID",
      "OrderDate",
      "RequiredDate",
      "ShippedDate",
      "ShipVia",
      "Freight",
      "ShipName",
      "ShipAddress",
      "ShipCity",
      "ShipRegion",
      "ShipPostalCode",
      "ShipCountry",
    ]);
    expect(column(def.columns, "OrderID")).toMatchObject({ valueKind: "integer", type: "number" });
    expect(def.relations.map((relation) => relation.name)).toEqual([
      "Customer",
      "Employee",
      "Order_Details",
      "Shipper",
    ]);
  });
});

/** The properties of a served type, with their metadata. */
const props = (meta: { type: { type: unknown } }) =>
  (meta.type.type as { props: Record<string, { metadata: Record<string, unknown> }> }).props;

describe("buildMeta of a view", () => {
  /** A view of the Gateway Order: its fields, a host field per entry of `hosts`. */
  function orderView(hosts: Record<string, string[]>, writable = true) {
    const { model, types } = gateway();
    const Order = types.Order!;
    const type = viewOf(Order, "OrderRow", { name: "OrderRows", writable, hosts });
    const meta = buildMeta({ model, entitySet: "OrderSet", type, view: clientView(type, Order) });
    return { meta, order: buildMeta({ model, entitySet: "OrderSet", type: Order }) };
  }
  it("lists a host field as moost-db does, read-only in fields, the entity set's keys, relations and writes", () => {
    const { meta, order } = orderView({ lineCount: ["OrderId"] });
    expect(meta.fields.lineCount).toEqual({
      sortable: false,
      filterable: false,
      hostComputed: true,
      readOnly: true,
    });
    // `fields` says it, not the type (Atscript DB 0.1.209 injects no `@meta.readonly`).
    expect(props(meta).lineCount!.metadata).toMatchObject({ "db.compute.host": ["OrderId"] });
    expect(props(meta).lineCount!.metadata["meta.readonly"]).toBeUndefined();
    expect(props(meta).CustomerId!.metadata["meta.readonly"]).toBeUndefined();
    const { lineCount: _host, ...fields } = meta.fields;
    expect(fields).toEqual(order.fields);
    expect(meta.primaryKeys).toEqual(order.primaryKeys);
    expect(meta.relations).toEqual(order.relations);
    expect(meta.crud).toEqual(order.crud);
  });

  it("leaves out a host field whose input the type lacks, from fields and type alike", () => {
    const { meta } = orderView({ lineCount: ["OrderId"], gone: ["Dropped"] });
    expect(meta.fields.gone).toBeUndefined();
    expect(props(meta).gone).toBeUndefined();
    expect(meta.fields.lineCount).toBeDefined();
  });

  it("lists no write for a view that is not @db.view.writable", () => {
    const { meta, order } = orderView({}, false);
    expect(order.crud.update).toBeDefined();
    expect(Object.keys(meta.crud).toSorted()).toEqual(["one", "pages", "query"]);
  });

  it("lists no @db.ignore field nor its children, as moost-db does; the type keeps them", () => {
    const { model, types } = gateway();
    const Order = types.Order!;
    const type = viewOf(Order, "OrderRow", {
      name: "OrderRows",
      writable: true,
      hosts: { lineCount: ["OrderId"] },
      extra: (view) => {
        const memo = defineAnnotatedType().designType("string").tags("string");
        memo.annotate("db.ignore" as never, true as never);
        view.prop("memo", memo.optional().$type);
        const scratch = defineAnnotatedType("object")
          .prop("text", defineAnnotatedType().designType("string").tags("string").$type)
          .prop("count", defineAnnotatedType().designType("number").tags("number").$type);
        scratch.annotate("db.ignore" as never, true as never);
        view.prop("scratch", scratch.optional().$type);
      },
    });
    const meta = buildMeta({ model, entitySet: "OrderSet", type, view: clientView(type, Order) });
    const order = buildMeta({ model, entitySet: "OrderSet", type: Order });

    expect(Object.keys(meta.fields).filter((path) => /^(memo|scratch)(\.|$)/.test(path))).toEqual(
      [],
    );
    const { lineCount, ...fields } = meta.fields;
    expect(lineCount).toEqual({
      sortable: false,
      filterable: false,
      hostComputed: true,
      readOnly: true,
    });
    expect(fields).toEqual(order.fields);
    expect(props(meta).memo).toBeDefined();
    expect(props(meta).scratch).toBeDefined();
  });

  it("marks a host field read-only in a view that takes no writes too, as moost-db does", () => {
    const { meta } = orderView({ lineCount: ["OrderId"] }, false);
    expect(meta.fields.lineCount!.readOnly).toBe(true);
    expect(Object.keys(meta.fields).filter((path) => meta.fields[path]!.readOnly)).toEqual([
      "lineCount",
    ]);
  });
});
