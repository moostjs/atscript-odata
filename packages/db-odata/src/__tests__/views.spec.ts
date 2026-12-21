import type { AtscriptDbView } from "@atscript/db";
import { defineAnnotatedType } from "@atscript/typescript/utils";
import { describe, expect, it } from "vite-plus/test";

import { propsOf, viewOf } from "../../../odata/src/__tests__/view-type";
import { ODataAdapter } from "../index";
import {
  DEMO_V2,
  HOST,
  TRIPPIN,
  json,
  noContent,
  roasteryModel as roastery,
  stack,
  v2,
  v4,
  type Reply,
} from "./helpers";

const ROASTERY = `${HOST}/odata/v4/roastery`;

/** A query as the table API takes it; the generated row types are not known to these tests. */
const q = (filter: object = {}, controls: object = {}) => ({ filter, controls }) as never;

const COFFEE = {
  ID: 1,
  name: "Yirgacheffe",
  price: 18.5,
  currency_code: "EUR",
  active: true,
  modifiedAt: "2026-11-30T10:00:00Z",
};

/** The roastery over a scripted `fetch`, with a projection view of Coffee and a writable one. */
function roasteryViews(script: Reply[]) {
  const s = stack(roastery(), ROASTERY, script);
  const Coffee = s.types.Coffee!;
  const card = viewOf(Coffee, "CoffeeCards", { fields: ["ID", "name", "price", "currency_code"] });
  const row = viewOf(Coffee, "CoffeeRows", { writable: true, hosts: { soldKg: ["ID"] } });
  return {
    ...s,
    Coffee,
    card: s.space.getView(card) as AtscriptDbView,
    row: s.space.getView(row) as AtscriptDbView,
  };
}

describe("a managed view on an OData space: read through its entity set", () => {
  it("reads only the view's columns: findMany, findOne by key, findManyWithCount, search", async () => {
    const { card, net } = roasteryViews([
      v4([COFFEE]),
      json(COFFEE),
      v4([COFFEE], { "@odata.count": 1 }),
      v4([COFFEE]),
    ]);
    const cards = [{ ID: 1, name: "Yirgacheffe", price: "18.5", currency_code: "EUR" }];

    expect(await card.findMany(q())).toEqual(cards);
    expect(await card.findOne(q({ ID: 1 }))).toEqual(cards[0]);
    expect(await card.findManyWithCount(q({ name: "Yirgacheffe" }, { $limit: 5 }))).toEqual({
      data: cards,
      count: 1,
    });
    expect(await card.search("ethiopia", q())).toEqual(cards);
    expect(net.urls()).toEqual([
      "Coffees?$select=ID,name,price,currency_code",
      "Coffees(ID=1)?$select=ID,name,price,currency_code",
      "Coffees?$top=5&$filter=name eq 'Yirgacheffe'&$select=ID,name,price,currency_code&$count=true",
      'Coffees?$select=ID,name,price,currency_code&$search="ethiopia"',
    ]);
  });

  it("takes the read's own inclusion, and an exclusion of the view's columns", async () => {
    const { card, net } = roasteryViews([v4([COFFEE]), v4([COFFEE])]);
    await card.findMany(q({}, { $select: ["name"] }));
    await card.findMany(q({}, { $select: { price: 0 } }));
    // The key always comes along, as for a table.
    expect(net.urls()).toEqual([
      "Coffees?$select=name,ID",
      "Coffees?$select=ID,name,currency_code",
    ]);
  });

  it("counts and aggregates over the entity set", async () => {
    const { card, net } = roasteryViews([json(3), v4([{ currency_code: "EUR", total: 55.5 }])]);
    expect(await card.count(q({ price: { $gt: 10 } }))).toBe(3);
    expect(
      await card.aggregate(
        q(
          {},
          {
            $groupBy: ["currency_code"],
            $select: ["currency_code", { $fn: "sum", $field: "price", $as: "total" }],
          },
        ),
      ),
    ).toEqual([{ currency_code: "EUR", total: "55.5" }]);
    expect(net.urls()).toEqual([
      "Coffees/$count?$filter=price gt 10",
      "Coffees?$apply=groupby((currency_code),aggregate(price with sum as total))",
    ]);
  });

  it("filters by a to-one related row of the entry", async () => {
    const s = stack(roastery(), ROASTERY, [v4([{ ID: 7, coffee_ID: 1, quantityKg: 5 }])]);
    const lines = s.space.getView(
      viewOf(s.types.OrderItem!, "ItemLines", {
        fields: ["ID", "coffee_ID", "quantityKg", "coffee"],
      }),
    );
    expect(await lines.findMany(q({ coffee: { $some: { active: true } } }))).toEqual([
      { ID: 7, coffee_ID: 1, quantityKg: 5 },
    ]);
    expect(s.net.urls()).toEqual([
      "OrderItems?$filter=(coffee ne null and coffee/active eq true)&$select=ID,coffee_ID,quantityKg",
    ]);
  });

  it("reads a writable view's host field from nothing and writes through its entry table", async () => {
    const read = () => json(COFFEE, { headers: { etag: 'W/"1"' } });
    const { row, net, Coffee, space } = roasteryViews([v4([COFFEE]), read(), read(), noContent()]);
    // The adapter never selects a host field: the db layer plans it away.
    await row.findMany(q({}, { $select: ["name", "soldKg"] }));
    expect(net.urls()).toEqual(["Coffees?$select=name,ID"]);
    expect(row.entryTable).toBe(space.getTable(Coffee));
    await row.entryTable!.updateOne({ ID: 1, name: "Sidamo" } as never);
    expect(net.calls.at(-1)).toMatchObject({ method: "PATCH", body: { name: "Sidamo" } });
  });

  it("refuses a view that is no projection with atscript-db's message", () => {
    const s = stack(roastery(), ROASTERY, []);
    const { Coffee, OrderItem } = s.types;
    const joined = viewOf(Coffee!, "CoffeeItems", {
      fields: ["ID", "name"],
      annotate: (handle) =>
        handle.annotate(
          "db.view.joins" as never,
          {
            target: () => OrderItem,
            condition: {
              left: { type: () => OrderItem, field: "coffee_ID" },
              op: "$eq",
              right: { type: () => Coffee, field: "ID" },
            },
          } as never,
          true,
        ),
    });
    expect(() => s.space.getView(joined)).toThrow(
      /^View "CoffeeItems": ODataAdapter has no native views, so the view is read through its entry table .* it joins "OrderItems"$/,
    );
  });

  it("reads an external view (no @db.view.for) as the entity set it names, with an adapter of its own", async () => {
    const s = stack(roastery(), ROASTERY, [v4([{ ID: 1, name: "Yirgacheffe" }])]);
    const external = defineAnnotatedType("object")
      .annotate("db.view" as never, "Coffees" as never)
      .prop("ID", propsOf(s.types.Coffee!).get("ID")!)
      .prop("name", propsOf(s.types.Coffee!).get("name")!)
      .id("CoffeeNames").$type;
    const view = s.space.getView(external);
    expect(view.getAdapter()).toBeInstanceOf(ODataAdapter);
    expect(await view.findMany(q({}, { $select: ["ID", "name"] }))).toEqual([
      { ID: 1, name: "Yirgacheffe" },
    ]);
    expect(s.net.urls()).toEqual(["Coffees?$select=ID,name"]);
  });
});

describe("a complex property of a view's entry", () => {
  it("is read whole through the view's narrowed select on OData v2", async () => {
    const supplier = {
      ID: 0,
      Name: "Exotic Liquids",
      Address: { Street: "NE 228th", City: "Sammamish", Country: "USA" },
    };
    const s = stack("odata-v2.xml", DEMO_V2, [v2([supplier])]);
    const view = s.space.getView(
      viewOf(s.types.Supplier!, "SupplierCards", { fields: ["ID", "Name", "Address"] }),
    );
    expect(await view.findMany(q())).toEqual([supplier]);
    expect(s.net.urls()).toEqual(["Suppliers?$select=ID,Name,Address"]);
  });

  it("keeps its members on OData v4", async () => {
    const person = {
      UserName: "russellwhyte",
      HomeAddress: {
        Address: "187 Suffolk Ln.",
        City: { Name: "Boise", CountryRegion: "United States", Region: "ID" },
      },
    };
    const s = stack("TripPinRESTierService.xml", TRIPPIN, [v4([person])]);
    const view = s.space.getView(
      viewOf(s.types.Person!, "PersonCards", { fields: ["UserName", "HomeAddress"] }),
    );
    expect(await view.findMany(q())).toEqual([person]);
    expect(s.net.urls()).toEqual(["People?$select=UserName,HomeAddress"]);
  });

  // Skipped until the `@atscript/db` floor holds its fix: up to 0.1.230 the adapter it reads a
  // managed view through hands on the entry's whole complex value, which this package cannot see
  // (it is given the entry's type, not the view's).
  it.skip("is cut to the members the view declares", async () => {
    const supplier = {
      ID: 0,
      Name: "Exotic Liquids",
      Address: { Street: "NE 228th", City: "Sammamish", Country: "USA" },
    };
    const s = stack("odata-v2.xml", DEMO_V2, [v2([supplier]), v2([supplier])]);
    const props = propsOf(s.types.Supplier!);
    const address = defineAnnotatedType("object")
      .prop("City", propsOf(props.get("Address")!).get("City")!)
      .optional().$type;
    const view = s.space.getView(
      viewOf(s.types.Supplier!, "SupplierCities", {
        fields: ["ID"],
        extra: (handle) => handle.prop("Address", address),
      }),
    );
    expect(await view.findMany(q())).toEqual([{ ID: 0, Address: { City: "Sammamish" } }]);
    expect(await view.findMany(q({}, { $select: ["Address"] }))).toEqual([
      { Address: { City: "Sammamish" } },
    ]);
  });
});
