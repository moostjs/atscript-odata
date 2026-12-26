import { DbError, type AtscriptDbTable, type TDbFieldMeta } from "@atscript/db";
import { describeField } from "@atscript/odata";
import { describe, expect, it } from "vite-plus/test";

import { ODataAdapter } from "../index";
import {
  DEMO_V2,
  FEATURES,
  GATEWAY,
  NORTHWIND,
  RAP,
  TRIPPIN,
  rejection,
  stack,
  v2,
  v2One,
  type Stack,
} from "./helpers";

const q = (filter: object = {}, controls: object = {}) => ({ filter, controls }) as never;

/** The stored fields of a table: its descriptors without the navigation properties. */
function stored(table: AtscriptDbTable): TDbFieldMeta[] {
  const relations = [...table.relations.keys()];
  return table.fieldDescriptors.filter(
    (fd) => !relations.some((name) => fd.path === name || fd.path.startsWith(`${name}.`)),
  );
}

/** What `/meta` is built from, per stored field: `path type flags`. */
function describeFields(table: AtscriptDbTable): string[] {
  return stored(table).map((fd) => {
    const flags = [
      fd.isPrimaryKey ? "key" : "",
      table.canFilterField(fd) ? "filter" : "",
      table.canSortField(fd) ? "sort" : "",
    ].filter(Boolean);
    return `${fd.path} ${fd.designType} ${flags.join("+") || "-"}`;
  });
}

describe("what the table reports about itself", () => {
  it("declares filter and sort capabilities per property from the service model", () => {
    const { table } = stack("gateway-v2-synthetic.xml", GATEWAY, []);

    expect(describeFields(table("Order"))).toEqual([
      "OrderId string key+filter+sort",
      "CustomerId string filter+sort",
      "CustomerName string -",
      "Country string filter+sort",
      "Status string filter+sort",
      "StatusFc number -",
      "OrderDate string filter+sort",
      "PostingPeriod string filter+sort",
      "NetAmount decimal filter+sort",
      "Currency string filter+sort",
      "Quantity decimal filter+sort",
      "QuantityUnit string filter+sort",
      "Weight decimal filter+sort",
      "ContactEmail string filter+sort",
      "ChangedAt number filter+sort",
      // The version token: ConcurrencyMode="Fixed" on ChangedAt.
      "__etag string -",
    ]);
  });

  it("describes a complex type as an object with its members as paths", () => {
    const { table } = stack("odata-v2.xml", DEMO_V2, []);

    expect(describeFields(table("Supplier"))).toEqual([
      "ID number key+filter+sort",
      "Name string filter+sort",
      "Address object -",
      "Address.Street string filter+sort",
      "Address.City string filter+sort",
      "Address.State string filter+sort",
      "Address.ZipCode string filter+sort",
      "Address.Country string filter+sort",
      "Concurrency number filter+sort",
      "__etag string -",
    ]);
  });

  it("allows neither filter nor sort on a collection, its members, or a complex value as a whole", () => {
    const { table } = stack("TripPinRESTierService.xml", TRIPPIN, []);

    expect(describeFields(table("Person"))).toEqual([
      "UserName string key+filter+sort",
      "FirstName string filter+sort",
      "LastName string filter+sort",
      "MiddleName string filter+sort",
      "Gender string filter+sort",
      // Edm.Int64: a long.
      "Age long filter+sort",
      "Emails array -",
      "AddressInfo array -",
      "AddressInfo.Address string -",
      "AddressInfo.City object -",
      "AddressInfo.City.Name string -",
      "AddressInfo.City.CountryRegion string -",
      "AddressInfo.City.Region string -",
      "HomeAddress object -",
      "HomeAddress.Address string filter+sort",
      "HomeAddress.City object -",
      "HomeAddress.City.Name string filter+sort",
      "HomeAddress.City.CountryRegion string filter+sort",
      "HomeAddress.City.Region string filter+sort",
      "FavoriteFeature string filter+sort",
      "Features array -",
    ]);
  });

  it("reports the capabilities of a table with a base type, whose type carries no marks", () => {
    const { table } = stack("v4-features-synthetic.xml", FEATURES, []);

    const fields = describeFields(table("Order"));

    expect(fields).toContain("id string key+filter+sort");
    expect(fields).toContain("tags array -");
    expect(fields).toContain("price object -");
    expect(fields).toContain("price.amount decimal filter+sort");
    expect(fields).toContain("shipTo.postalCode string filter+sort");
  });

  it("reports keys and relations as the generated types declare them", () => {
    const { table } = stack("northwind-v2.xml", NORTHWIND, []);

    expect(table("Order").primaryKeys).toEqual(["OrderID"]);
    expect(table("Order_Detail").primaryKeys).toEqual(["OrderID", "ProductID"]);
    expect(
      [...table("Order").relations].map(([name, relation]) => `${name} ${relation.direction}`),
    ).toEqual(["Customer to", "Employee to", "Order_Details from", "Shipper to"]);
    expect(
      [...table("Order").foreignKeys.values()].map(
        (fk) => `${fk.fields.join(",")} → ${fk.targetTable}`,
      ),
    ).toEqual(["CustomerID → Customers", "EmployeeID → Employees", "ShipVia → Shippers"]);
  });

  it("offers free-text search where the entity set does", () => {
    const gateway = stack("gateway-v2-synthetic.xml", GATEWAY, []);
    const northwind = stack("northwind-v2.xml", NORTHWIND, []);

    expect(gateway.table("Customer").isSearchable()).toBe(true);
    expect(gateway.table("Customer").getSearchIndexes()).toEqual([
      {
        name: "DEFAULT",
        type: "text",
        description: "Free-text search of the OData service",
        isDefault: true,
      },
    ]);
    expect(northwind.table("Order").isSearchable()).toBe(false);
    expect(northwind.table("Order").getSearchIndexes()).toEqual([]);
  });

  it("declares what the adapter can and cannot do", () => {
    const { table } = stack("northwind-v2.xml", NORTHWIND, []);
    const orders = table("Order");
    const adapter = orders.getAdapter();

    expect(adapter).toBeInstanceOf(ODataAdapter);
    expect(adapter.supportsNestedObjects()).toBe(true);
    expect(adapter.supportsNativeForeignKeys()).toBe(true);
    expect(adapter.supportsNativeRelations()).toBe(false);
    expect(adapter.supportsWithInRead()).toBe(true);
    // A to-one related row filters reads; a write filters by key only.
    expect(adapter.supportsRelationFilters("read")).toBe(true);
    expect(adapter.supportsRelationFilters("write")).toBe(false);
    expect(adapter.supportsNativePatch()).toBe(false);
    expect(adapter.supportsInsertIgnore()).toBe(false);
    expect(adapter.supportsWriteLimit()).toBe(false);
    expect(adapter.supportsReadLocks()).toBe(false);
    expect(adapter.isolationLevels().size).toBe(0);
    expect(orders.aggregateFns().size).toBe(0);
    expect(orders.calendarBucketUnits().size).toBe(0);
    expect(orders.supportsAggregateExpressions()).toBe(false);
    expect(orders.supportsAggregateSearch()).toBe(true); // no totals on OData v2, nothing to combine
    expect(orders.supportsNullsPlacement()).toBe(false);
    expect(orders.isVectorSearchable()).toBe(false);
    expect(orders.isGeoSearchable()).toBe(false);
  });

  it("tells which writes the service model allows on the entity set", () => {
    const gateway = stack("gateway-v2-synthetic.xml", GATEWAY, []);
    const features = stack("v4-features-synthetic.xml", FEATURES, []);
    const allowed = (s: Stack, type: string) =>
      (s.table(type).getAdapter() as unknown as ODataAdapter).allowedWrites;

    expect(allowed(gateway, "Order")).toEqual({ insert: true, update: true, delete: false });
    expect(allowed(gateway, "Customer")).toEqual({ insert: false, update: false, delete: false });
    // Neither addressable nor writable; addressability alone would close it.
    expect(allowed(gateway, "OrderItem")).toEqual({ insert: false, update: false, delete: false });
    // Draft-enabled: no write at all.
    expect(allowed(features, "Order")).toEqual({ insert: false, update: false, delete: false });
    expect(allowed(features, "Customer")).toEqual({ insert: true, update: true, delete: true });
    // The parameters of a parameterized view (v2 `sap:semantics="parameters"`): no write either,
    // although the service declares no restriction.
    const parameters = stack("v4-features-synthetic.xml", FEATURES, [], {
      patch: (model) => {
        model.entityTypes[model.entitySets.Customers!.entityType]!.parameters = true;
      },
    });
    expect(allowed(parameters, "Customer")).toEqual({
      insert: false,
      update: false,
      delete: false,
    });
  });

  it("binds to the entity set the table is named after (@db.table)", () => {
    const { table, types, space } = stack("gateway-v2-synthetic.xml", GATEWAY, []);
    const adapter = table("Order").getAdapter() as unknown as ODataAdapter;
    expect(adapter.entitySet.name).toBe("OrderSet");
    expect(types.Customer!.metadata.get("db.table" as never)).toBe("CustomerSet");
    expect(
      (space.getTable(types.Customer!).getAdapter() as unknown as ODataAdapter).entitySet.name,
    ).toBe("CustomerSet");
  });

  it("refuses a type whose entity set the service does not have", () => {
    const other = stack("northwind-v2.xml", NORTHWIND, []);
    const { space } = stack("gateway-v2-synthetic.xml", GATEWAY, []);

    expect(() => space.getTable(other.types.Shipper!)).toThrow(
      'The OData service has no entity set "Shippers"',
    );
  });
});

describe("filter operators (filterOps)", () => {
  const STRING_OPS = [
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
  ];

  it("lists the operators the service allows: none where it cannot filter, a restriction's own", () => {
    const { table } = stack("gateway-v2-synthetic.xml", GATEWAY, []);
    const orders = table("Order");
    const ops = (path: string) =>
      orders.filterOps(orders.storedDescriptors.find((fd) => fd.path === path)!);

    expect(ops("CustomerName")).toEqual([]); // sap:filterable="false"
    expect(ops("CustomerId")).toEqual(["$eq"]); // single-value
    expect(ops("Country")).toEqual(["$eq", "$in"]); // multi-value
    expect(ops("OrderDate")).toEqual(["$eq", "$gt", "$gte", "$lt", "$lte"]); // interval
    expect(ops("Status")).toEqual(STRING_OPS);
    expect(ops("OrderId")).toEqual(STRING_OPS);
  });

  it("keeps $eq and $in on a key and a foreign key the service does not let you filter by", async () => {
    // Real services do declare such keys; the table layer reads by them itself and refuses a
    // table whose key or foreign key lacks either operator.
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [v2One({ OrderID: 7 })], {
      patch: (model) => {
        const order = model.entityTypes["NorthwindModel.Order"]!.properties;
        order.OrderID!.filterable = false;
        order.CustomerID!.filterable = false;
        order.Freight!.filterable = false;
      },
    });
    const orders = table("Order");
    const ops = (path: string) =>
      orders.filterOps(orders.storedDescriptors.find((fd) => fd.path === path)!);

    expect(orders.primaryKeys).toEqual(["OrderID"]);
    expect(ops("OrderID")).toEqual(["$eq", "$in"]);
    expect(ops("CustomerID")).toEqual(["$eq", "$in"]);
    expect(ops("Freight")).toEqual([]);
    const fd = (path: string) => orders.storedDescriptors.find((d) => d.path === path)!;
    expect([orders.canFilterField(fd("OrderID")), orders.canFilterField(fd("Freight"))]).toEqual([
      true,
      false,
    ]);
    // An equality on the whole key is a key read, which needs no filter.
    expect(await orders.findById(7)).toMatchObject({ OrderID: 7 });
    expect(net.urls()).toEqual(["Orders(OrderID=7)"]);
  });

  it("refuses a lone $exists where the service cannot filter, and an unlisted operator, before any request", async () => {
    const gateway = stack("gateway-v2-synthetic.xml", GATEWAY, []);
    const orders = gateway.table("Order");
    for (const [filter, field, op] of [
      [{ CustomerId: "C1", CustomerName: { $exists: true } }, "CustomerName", "$exists"],
      [{ CustomerId: "C1", Country: { $ne: "DE" } }, "Country", "$ne"],
      [{ CustomerId: { $in: ["C1", "C2"] } }, "CustomerId", "$in"],
    ] as const) {
      const error = await rejection(() => orders.findMany(q(filter)));
      expect(error, op).toBeInstanceOf(DbError);
      expect(error, op).toMatchObject({
        code: "INVALID_QUERY",
        errors: [{ path: field, code: "FIELD_NOT_PERMITTED", params: { field, op: "filter" } }],
      });
    }
    expect(gateway.net.calls).toHaveLength(0);

    const rap = stack("sap-v4.xml", RAP, []);
    const error = await rejection(() =>
      rap.table("order_itemsType").findMany(q({ OrderAmount: { $gt: "0.5" } })),
    );
    expect((error as DbError).errors[0]!.message).toContain(
      "the adapter does not accept $gt on this field (accepted operators: $eq, $in)",
    );
    expect(rap.net.calls).toHaveLength(0);
  });
});

describe("agreement with the query layer", () => {
  const fixtures: [file: string, root: string, type: string][] = [
    ["gateway-v2-synthetic.xml", GATEWAY, "Order"],
    ["gateway-v2-synthetic.xml", GATEWAY, "Customer"],
    ["v4-features-synthetic.xml", FEATURES, "Order"],
    ["v4-features-synthetic.xml", FEATURES, "Customer"],
    ["TripPinRESTierService.xml", TRIPPIN, "Person"],
    ["TripPinRESTierService.xml", TRIPPIN, "Airport"],
    ["odata-v2.xml", DEMO_V2, "Supplier"],
    ["northwind-v2.xml", NORTHWIND, "Order"],
  ];

  it.each(fixtures)("%s %s: the table answers what describeField answers", (file, root, type) => {
    const s = stack(file, root, []);
    const table = s.table(type);
    const entitySet = (table.getAdapter() as unknown as ODataAdapter).entitySet.name;
    const fields = stored(table);
    expect(fields.length).toBeGreaterThan(0);

    const keyFields = new Set([
      ...table.primaryKeys,
      ...[...table.foreignKeys.values()].flatMap((fk) => fk.fields),
    ]);
    for (const fd of fields) {
      const described = describeField(s.model, entitySet, fd.path, s.service.context);
      expect([fd.path, table.canFilterField(fd), table.canSortField(fd)]).toEqual([
        fd.path,
        described.filterOps.includes("$eq") || keyFields.has(fd.path),
        described.sortable,
      ]);
      // The operators a filter UI is offered; a key or foreign key also takes $eq and $in.
      const allowed = described.allowedFilterOps.filter((op) => op !== "$some" && op !== "$none");
      expect([fd.path, [...table.filterOps(fd)!].toSorted()]).toEqual([
        fd.path,
        [...new Set([...allowed, ...(keyFields.has(fd.path) ? ["$eq", "$in"] : [])])].toSorted(),
      ]);
    }
  });

  it("does not call a property filterable that takes a null check only", () => {
    const s = stack("v4-features-synthetic.xml", FEATURES, []);
    const adapter = s.table("Order").getAdapter();

    // Edm.Untyped has no literal form; the generated type leaves the property out.
    expect(describeField(s.model, "Orders", "payload", s.service.context)).toMatchObject({
      filterable: true,
      filterOps: ["$exists"],
    });
    expect(adapter.canFilterField({ path: "payload" } as TDbFieldMeta)).toBe(false);
  });
});

describe("the capability gate of the table layer", () => {
  it("refuses a filter on a non-filterable property before any request", async () => {
    const { table, net } = stack("gateway-v2-synthetic.xml", GATEWAY, []);
    const orders = table("Order");

    for (const run of [
      () => orders.findMany(q({ CustomerId: "C1", CustomerName: "ACME" })),
      () => orders.findOne(q({ CustomerName: { $regex: "^AC" } })),
      () => orders.count(q({ StatusFc: { $gt: 1 } })),
      () => orders.findManyWithCount(q({ $or: [{ CustomerId: "C1" }, { CustomerName: "ACME" }] })),
    ]) {
      const error = await rejection(run);
      expect(error).toBeInstanceOf(DbError);
      expect(error).toMatchObject({
        code: "INVALID_QUERY",
        errors: [{ code: "FIELD_NOT_PERMITTED", params: { op: "filter" } }],
      });
    }
    expect(net.calls).toHaveLength(0);
  });

  it("refuses a sort the caller asks for on a non-sortable property before any request", async () => {
    const { table, net } = stack("gateway-v2-synthetic.xml", GATEWAY, []);

    const error = await rejection(() =>
      table("Order").findMany(q({ CustomerId: "C1" }, { $sort: { CustomerName: 1 } })),
    );

    expect(error).toMatchObject({
      code: "INVALID_QUERY",
      errors: [
        {
          path: "CustomerName",
          code: "FIELD_NOT_PERMITTED",
          params: { field: "CustomerName", op: "sort" },
        },
      ],
    });
    expect(net.calls).toHaveLength(0);
  });

  it("refuses a collection, a complex value and a path through a collection", async () => {
    const { table, net } = stack("TripPinRESTierService.xml", TRIPPIN, []);
    const people = table("Person");

    for (const run of [
      () => people.findMany(q({ Emails: "a@b.c" })),
      () => people.findMany(q({ "AddressInfo.Address": "x" })),
      () => people.findMany(q({}, { $sort: { HomeAddress: 1 } })),
      () => people.findMany(q({}, { $sort: { "AddressInfo.City.Name": 1 } })),
    ]) {
      expect(await rejection(run)).toMatchObject({ code: "INVALID_QUERY" });
    }
    expect(net.calls).toHaveLength(0);
  });

  it("refuses a relational predicate and a filter value of another type", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, []);
    const orders = table("Order");

    expect(
      await rejection(() => orders.findMany(q({ Customer: { $some: { City: "Reims" } } }))),
    ).toMatchObject({ code: "REL_FILTER_NOT_SUPPORTED", errors: [{ path: "Customer" }] });
    expect(await rejection(() => orders.findMany(q({ OrderID: "abc" })))).toMatchObject({
      code: "INVALID_QUERY",
      errors: [{ path: "OrderID" }],
    });
    expect(net.calls).toHaveLength(0);
  });
});

describe("the primary key as sort tie-breaker", () => {
  /** OrderSet with a key the service cannot sort by. */
  const unsortableKey = (script: Response[]): Stack =>
    stack("gateway-v2-synthetic.xml", GATEWAY, script, {
      patch: (model) => model.entitySets.OrderSet!.capabilities.nonSortable.push("OrderId"),
    });

  it("leaves a key property the service cannot sort by out of $orderby", async () => {
    const { table, net } = unsortableKey([v2([]), v2([])]);
    const orders = table("Order");
    expect(orders.canSortField(stored(orders).find((fd) => fd.path === "OrderId")!)).toBe(false);

    await orders.findMany(q({ CustomerId: "C1" }, { $sort: { Country: 1 } }));
    await orders.findMany(q({ CustomerId: "C1" }, { $sort: { OrderDate: -1, Country: 1 } }));

    expect(net.urls()).toEqual([
      "OrderSet?$filter=CustomerId eq 'C1'&$orderby=Country asc",
      "OrderSet?$filter=CustomerId eq 'C1'&$orderby=OrderDate desc,Country asc",
    ]);
  });

  it("keeps the sortable part of a composite key", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [v2([])], {
      patch: (model) => model.entitySets.Order_Details!.capabilities.nonSortable.push("ProductID"),
    });

    await table("Order_Detail").findMany(q({}, { $sort: { Quantity: -1 } }));

    expect(net.urls()).toEqual(["Order_Details?$orderby=Quantity desc,OrderID desc"]);
  });

  it("drops such a key from a $sort that reaches the adapter directly", async () => {
    const { table, net } = unsortableKey([v2([]), v2([], { __count: "0" })]);
    const adapter = table("Order").getAdapter();

    await adapter.findMany({ filter: { CustomerId: "C1" }, controls: { $sort: { OrderId: 1 } } });
    await adapter.findManyWithCount({
      filter: { CustomerId: "C1" },
      controls: { $sort: { OrderId: 1 }, $limit: 10 },
    });

    expect(net.urls()).toEqual([
      "OrderSet?$filter=CustomerId eq 'C1'",
      "OrderSet?$top=10&$filter=CustomerId eq 'C1'&$inlinecount=allpages",
    ]);
  });

  // moost-db orders `/pages` by the primary key when the request has no `$sort`, and adds that
  // sort after its own capability gate; the table layer then checks it like a caller's sort.
  it("cannot save a $sort by such a key that goes through the table: the table layer refuses it", async () => {
    const { table, net } = unsortableKey([]);

    const error = await rejection(() =>
      table("Order").findManyWithCount(
        q({ CustomerId: "C1" }, { $sort: { OrderId: 1 }, $limit: 10 }),
      ),
    );

    expect(error).toMatchObject({
      code: "INVALID_QUERY",
      errors: [{ path: "OrderId", code: "FIELD_NOT_PERMITTED", params: { op: "sort" } }],
    });
    expect(net.calls).toHaveLength(0);
  });

  it("still fails a sort by any other property the service cannot sort by", async () => {
    const { table, net } = unsortableKey([]);

    const error = await rejection(() =>
      table("Order")
        .getAdapter()
        .findMany({ filter: { CustomerId: "C1" }, controls: { $sort: { CustomerName: 1 } } }),
    );

    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({
      code: "INVALID_QUERY",
      errors: [
        {
          path: "CustomerName",
          code: "FIELD_NOT_PERMITTED",
          params: { field: "CustomerName", op: "sort" },
        },
      ],
      cause: { name: "ODataQueryError", code: "NOT_SORTABLE" },
    });
    expect(net.calls).toHaveLength(0);
  });
});
