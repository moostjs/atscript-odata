import type { MetaResponse } from "@atscript/db-client";
import { describeEntitySet, describeField, type ServiceModel } from "@atscript/odata";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  FEATURES,
  GATEWAY,
  gatewayModel,
  model,
  readableController,
  serve,
  served,
  stopServers,
  tableController,
  v2,
  withoutInheritance,
} from "./helpers";

afterEach(stopServers);

/**
 * `/meta` of the entity sets of a service as the Moost server answers it, next to the facts of the service
 * model the browser client (`buildMeta` of `@atscript/odata-client`) builds its meta from. Each set
 * is served at `sap/<EntitySet>` by a declared controller: an `ODataTableController` for the sets
 * named in `writable`, an `ODataReadableController` for the others.
 */
async function metas(
  source: string | ServiceModel,
  root: string,
  sets: string[],
  writable: string[] = [],
) {
  const service = served(source, root, () => v2([]));
  const server = await serve((app) =>
    app.registerControllers(
      ...sets.map((set) =>
        writable.includes(set)
          ? tableController(service.tableOf(set), `sap/${set}`)
          : readableController(service.tableOf(set), `sap/${set}`),
      ),
    ),
  );
  const meta: Record<string, MetaResponse> = {};
  for (const set of sets) meta[set] = await server.client(`/sap/${set}`).meta();
  const { model, service: odata } = service;
  return {
    meta,
    set: (name: string) => describeEntitySet(model, name, odata.context),
    field: (set: string, path: string) => describeField(model, set, path, odata.context),
  };
}

describe("/meta of an entity set", () => {
  it("names the key, the relations and the search of the entity set", async () => {
    const { meta, set } = await metas(gatewayModel(), GATEWAY, ["OrderSet", "CustomerSet"]);
    const orders = meta.OrderSet!;

    expect(orders.primaryKeys).toEqual(set("OrderSet").key);
    expect(orders.preferredId).toEqual(["OrderId"]);
    expect(orders.relations).toEqual([{ name: "Items", direction: "from", isArray: true }]);
    expect(orders.searchable).toBe(true);
    expect(orders.vectorSearchable).toBe(false);
    expect(orders.geoSearchable).toBe(false);
    expect(orders.actions).toEqual([]);
    expect(orders.aggregateFns).toEqual([]);
    expect(meta.CustomerSet!.searchable).toBe(set("CustomerSet").searchable);
  });

  it("lists every field with what the service lets it be sorted and filtered by", async () => {
    const { meta, field } = await metas(gatewayModel(), GATEWAY, ["OrderSet"]);
    const { fields } = meta.OrderSet!;

    expect(Object.keys(fields)).toEqual([
      "OrderId",
      "CustomerId",
      "CustomerName",
      "Country",
      "Status",
      "StatusFc",
      "OrderDate",
      "PostingPeriod",
      "NetAmount",
      "Currency",
      "Quantity",
      "QuantityUnit",
      "Weight",
      "ContactEmail",
      "ChangedAt",
      "__etag",
    ]);
    for (const [path, served] of Object.entries(fields)) {
      const described = field("OrderSet", path);
      expect(served.sortable, path).toBe(described.sortable);
      expect(served.filterable, path).toBe(described.filterable);
    }
    // A field the service does not let you filter by takes no operator at all, `$exists` included.
    expect(fields.CustomerName).toEqual({ sortable: false, filterable: false });
    // The version token is no property of the service: neither filtered nor sorted by.
    expect(fields.__etag).toEqual({ sortable: false, filterable: false });
    expect(fields.OrderId).toMatchObject({ sortable: true, filterable: true, indexed: true });
    for (const [path, served] of Object.entries(fields)) {
      if (!served.filterable) expect(served.filterOps, path).toBeUndefined();
    }
  });

  it("flattens complex types to their leaves", async () => {
    const { meta } = await metas("v4-features-synthetic.xml", FEATURES, ["Orders"]);

    expect(Object.keys(meta.Orders!.fields)).toEqual(
      expect.arrayContaining(["price.amount", "price.currency", "shipTo.city", "tags"]),
    );
    expect(meta.Orders!.fields.price).toBeUndefined();
    expect(meta.Orders!.fields.customer).toBeUndefined();
  });

  it("serves the type with the annotations a UI reads", async () => {
    const { meta } = await metas(gatewayModel(), GATEWAY, ["OrderSet"]);
    const type = meta.OrderSet!.type as any;

    expect(type.metadata).toEqual({
      "meta.label": "Sales Order",
      "db.http.path": "/sap/OrderSet",
    });
    expect(type.type.props.OrderId.metadata).toMatchObject({
      "meta.id": true,
      "meta.label": "Order",
      "meta.readonly": true,
      "normalize.uppercase": true,
    });
    // The service computes the order number: no value constraint of its own (a form would
    // validate the read-only value); a property the caller writes keeps its MaxLength.
    expect(type.type.props.OrderId.metadata).not.toHaveProperty("expect.maxLength");
    expect(type.type.props.CustomerId.metadata).toMatchObject({
      "expect.maxLength": { length: 10 },
    });
  });

  it("marks no field read-only that is in the write model: a computed property's @meta.readonly is the type's", async () => {
    const { meta } = await metas(gatewayModel(), GATEWAY, ["OrderSet"], ["OrderSet"]);
    const orders = meta.OrderSet!;
    const props = (orders.type as any).type.props;
    // Core.Computed / sap:creatable and sap:updatable false: the generator's `@meta.readonly`.
    expect(props.OrderId.metadata["meta.readonly"]).toBe(true);
    expect(props.CustomerName.metadata["meta.readonly"]).toBe(true);
    // moost-db marks what is not in the write model (derived, computed, host fields, a writable
    // view's own fields); a write of the entity set drops a computed property instead.
    for (const [path, served] of Object.entries(orders.fields)) {
      expect(served.readOnly, path).toBeUndefined();
    }
  });
});

/**
 * Where `/meta` over the Moost server says something else than the browser client's meta says for the
 * same entity set. Each case pins what moost-db 0.1.191 answers today next to the fact of the
 * service model it cannot express; they are the evidence for capability flags in `/meta`.
 */
describe("/meta over the Moost server against the facts of the service", () => {
  it("lists every control of moost-db for rows in crud, whatever the entity set can do, and none for groups without a function to total", async () => {
    const { meta, set } = await metas(
      gatewayModel(),
      GATEWAY,
      ["OrderSet", "OrderItemSet", "CustomerSet"],
      ["OrderSet"],
    );
    const crud = {
      query: [
        "filter",
        "insights",
        "skip",
        "limit",
        "count",
        "sort",
        "nulls",
        "select",
        "search",
        "index",
        "fuzzy",
        "vector",
        "threshold",
        "rank",
        "with",
        "actions",
      ],
      pages: [
        "filter",
        "page",
        "size",
        "sort",
        "nulls",
        "select",
        "search",
        "index",
        "fuzzy",
        "vector",
        "threshold",
        "rank",
        "with",
        "actions",
      ],
      one: ["select", "with", "actions"],
    };

    // OrderSet is served with writes: only those it allows. It is not
    // deletable, so `remove` is left out, and a DELETE answers 400 NOT_SUPPORTED. The other two
    // are read-only.
    expect(meta.OrderSet!.crud).toEqual({ ...crud, insert: [], update: [], replace: [] });
    expect(set("OrderSet")).toMatchObject({ insertable: true, updatable: true, deletable: false });
    // The same for both read-only sets, although:
    expect(meta.OrderItemSet!.crud).toEqual(crud);
    expect(meta.CustomerSet!.crud).toEqual(crud);
    // - OrderItemSet cannot be read directly (the client's meta has an empty crud);
    expect(set("OrderItemSet").addressable).toBe(false);
    // - CustomerSet cannot count: a `$count` is refused (the client lists none);
    expect(set("CustomerSet").countable).toBe(false);
    // - OrderItemSet has no search, and nothing aggregates, sorts nulls or searches vectors.
    expect(set("OrderItemSet").searchable).toBe(false);
  });

  it("has no flag for an entity set that cannot count, page, or needs a filter", async () => {
    const { meta, set } = await metas(gatewayModel(), GATEWAY, ["OrderSet", "CustomerSet"]);

    expect(set("OrderSet")).toMatchObject({
      requiresFilter: true,
      requiredFilters: ["CustomerId"],
    });
    expect(set("CustomerSet")).toMatchObject({ countable: false });
    for (const key of Object.keys(meta.OrderSet!)) {
      expect(key).not.toMatch(/count|required|addressable|top|skip/i);
    }
  });

  it("lists exactly the operators a restricted filter field takes, as the browser client does", async () => {
    const { meta, field } = await metas(gatewayModel(), GATEWAY, ["OrderSet"]);
    const { fields } = meta.OrderSet!;

    expect(fields.CustomerId).toMatchObject({ filterable: true, filterOps: ["$eq"] });
    expect(fields.Country).toMatchObject({ filterable: true, filterOps: ["$eq", "$in"] });
    expect(fields.OrderDate).toMatchObject({
      filterable: true,
      filterOps: ["$eq", "$gt", "$gte", "$lt", "$lte"],
    });
    for (const path of ["CustomerId", "Country", "OrderDate"]) {
      expect(fields[path]!.filterOps, path).toEqual(field("OrderSet", path).allowedFilterOps);
    }
  });

  it("answers an operator the restriction leaves out with 400, without asking the service", async () => {
    const service = served(gatewayModel(), GATEWAY, () => v2([]));
    const server = await serve((app) =>
      app.registerControllers(readableController(service.tableOf("OrderSet"), "sap/OrderSet")),
    );

    const answer = await server.get("/sap/OrderSet/query?CustomerId=C1&Country!=DE");
    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject({
      code: "FIELD_NOT_PERMITTED",
      errors: [{ path: "Country", code: "FIELD_NOT_PERMITTED" }],
    });
    expect(answer.body.message).toContain("accepted operators: $eq, $in");
    expect(service.net.calls).toHaveLength(0);
  });

  it("calls no field groupable where the service has no function to total, as the browser client does", async () => {
    const { meta } = await metas(gatewayModel(), GATEWAY, ["OrderSet"]);
    const { fields, aggregateFns } = meta.OrderSet!;

    expect(aggregateFns).toEqual([]);
    expect(Object.keys(fields)).toContain("Country");
    for (const [path, field] of Object.entries(fields)) {
      expect(field.groupable, path).toBeUndefined();
    }
  });

  it("lists the search of the service as a named index", async () => {
    const { meta } = await metas(gatewayModel(), GATEWAY, ["OrderSet"]);

    // The client serves `searchable: true` with no index: there is nothing to choose.
    expect(meta.OrderSet!.searchIndexes).toEqual([
      {
        name: "DEFAULT",
        type: "text",
        description: "Free-text search of the OData service",
        isDefault: true,
      },
    ]);
  });

  it("keeps the annotations amounts and quantities are formatted by", async () => {
    const { meta } = await metas(gatewayModel(), GATEWAY, ["OrderSet"]);
    const props = (meta.OrderSet!.type as any).type.props;

    // moost-db keeps these from 0.1.192 on (it stripped them before), as the browser client does.
    expect(
      Object.keys(props.NetAmount.metadata)
        .filter((key) => key.startsWith("db."))
        .toSorted(),
    ).toEqual(["db.amount.currency.ref", "db.column.precision"]);
    expect(
      Object.keys(props.Quantity.metadata)
        .filter((key) => key.startsWith("db."))
        .toSorted(),
    ).toEqual(["db.column.precision", "db.unit.ref"]);
  });

  it("does not say which relations a filter can reach", async () => {
    // The synthetic v4 service with its base type folded into the entity types: the generator
    // emits no foreign key of a type in an inheritance hierarchy (its navigations are
    // `@db.rel.store`), so folded, the relation keeps its foreign key.
    const features = withoutInheritance(model("v4-features-synthetic.xml"));
    const { meta, set } = await metas(features, FEATURES, ["Orders"]);

    // On v4 the client marks the relation `filterable`; moost-db's /meta says nothing of it.
    expect(set("Orders").navigations.find((nav) => nav.name === "customer")).toMatchObject({
      filterable: true,
    });
    expect(meta.Orders!.relations).toEqual([{ name: "customer", direction: "to", isArray: false }]);
  });
});
