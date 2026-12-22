import { defineAnnotatedType, type TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { describe, expect, it } from "vite-plus/test";

import { propsOf } from "../../../odata/src/__tests__/view-type";
import {
  DEMO_V2,
  HOST,
  ORDERS,
  TRIPPIN,
  json,
  roasteryModel,
  stack,
  v2,
  v4,
  valueHelpModel,
  type Reply,
} from "./helpers";

const ROASTERY = `${HOST}/odata/v4/roastery`;

const q = (filter: object = {}, controls: object = {}) => ({ filter, controls }) as never;

/** What the service answers for a coffee: more than its metadata declares. */
const COFFEE = {
  ID: 1,
  name: "Yirgacheffe",
  price: 18.5,
  costPrice: 3.2,
  currency_code: "EUR",
  undeclared: "x",
};

/** An order item as the service answers it. */
const item = (ID: number) => ({ ID, order_ID: 7, quantityKg: 2, unitPrice: 9, extra: "x" });

const roastery = (...script: Reply[]) => stack(roasteryModel(), ROASTERY, script);

/** A type written by hand over an entity set: some properties of the generated type. */
function handWritten(
  kind: "db.view" | "db.table",
  set: string,
  props: Record<string, TAtscriptAnnotatedType>,
): TAtscriptAnnotatedType {
  const handle = defineAnnotatedType("object").annotate(kind as never, set as never);
  for (const [name, node] of Object.entries(props)) handle.prop(name, node);
  return handle.id("HandWritten").$type;
}

const done = () => new Response(null, { status: 204 });

const ignore = (node: TAtscriptAnnotatedType) =>
  (node.metadata as Map<string, unknown>).set("db.ignore", true);

describe("a type with fewer properties than its entity set", () => {
  it.each(["db.view", "db.table"] as const)(
    "reads and hands on only what it declares, without a $select too (%s)",
    async (kind) => {
      const s = roastery(
        v4([{ ...COFFEE }], { "@odata.count": 1 }),
        json(COFFEE),
        v4([{ ...COFFEE }]),
        v4([{ ...COFFEE }]),
      );
      const coffee = propsOf(s.types.Coffee!);
      const type = handWritten(kind, "Coffees", {
        ID: coffee.get("ID")!,
        name: coffee.get("name")!,
      });
      const table = kind === "db.view" ? s.space.getView(type) : s.space.getTable(type);
      const row = { ID: 1, name: "Yirgacheffe" };

      expect(await table.findManyWithCount(q())).toEqual({ data: [row], count: 1 });
      expect(await table.findOne(q({ ID: 1 }))).toEqual(row);
      expect(await table.search("ethiopia", q())).toEqual([row]);
      expect(await table.findMany(q({}, { $select: [] }))).toEqual([row]);
      expect(s.net.urls()).toEqual([
        "Coffees?$select=ID,name&$count=true",
        "Coffees(ID=1)?$select=ID,name",
        'Coffees?$select=ID,name&$search="ethiopia"',
        "Coffees?$select=ID,name",
      ]);
    },
  );

  it("cuts a complex value to the members it declares, on OData v2 and v4", async () => {
    const supplier = { ID: 0, Name: "E", Address: { Street: "NE 228th", City: "Sammamish" } };
    const s = stack("odata-v2.xml", DEMO_V2, [v2([supplier]), v2([supplier])]);
    const props = propsOf(s.types.Supplier!);
    const address = defineAnnotatedType("object").prop(
      "City",
      propsOf(props.get("Address")!).get("City")!,
    );
    const type = handWritten("db.table", "Suppliers", {
      ID: props.get("ID")!,
      Address: address.optional().$type,
    });
    const table = s.space.getTable(type);
    const cut = { ID: 0, Address: { City: "Sammamish" } };
    expect(await table.findMany(q())).toEqual([cut]);
    // The complex property selected whole, too.
    expect(await table.findMany(q({}, { $select: ["Address"] }))).toEqual([
      { Address: cut.Address },
    ]);

    const person = { UserName: "r", HomeAddress: { Address: "187 Suffolk Ln.", City: null } };
    const t = stack("TripPinRESTierService.xml", TRIPPIN, [v4([person])]);
    ignore(propsOf(propsOf(t.types.Person!).get("HomeAddress")!).get("Address")!);
    expect(await t.table("Person").findMany(q())).toEqual([
      { UserName: "r", HomeAddress: { City: null } },
    ]);
    // Every property of the set is declared: the read asks for all, as before.
    expect(t.net.urls()).toEqual(["People"]);
  });
});

describe("a property marked @db.ignore", () => {
  it("is left out of related rows, also of a page of them the service sends separately", async () => {
    const s = roastery(
      v4([{ ID: 7, items: [item(1)], "items@odata.nextLink": "Orders(7)/items?$skiptoken=1" }]),
      v4([item(2)]),
    );
    ignore(propsOf(s.types.OrderItem!).get("unitPrice")!);

    const read = q({}, { $select: ["ID"], $with: [{ name: "items" }] });
    const [order] = await s.space.getTable(s.types.Order!).findMany(read);

    expect(s.net.urls()).toHaveLength(2);
    expect(order).toEqual({
      ID: 7,
      items: [
        { ID: 1, order_ID: 7, quantityKg: 2 },
        { ID: 2, order_ID: 7, quantityKg: 2 },
      ],
    });
  });

  it("is neither asked for nor handed on, related rows included", async () => {
    const item = { ID: 7, coffee_ID: 1, coffee: { ...COFFEE } };
    const s = roastery(v4([{ ...COFFEE }]), v4([item]));
    ignore(propsOf(s.types.Coffee!).get("costPrice")!);

    const [coffee] = await s.table("Coffee").findMany(q());
    const [read] = await s.table("OrderItem").findMany(q({}, { $with: [{ name: "coffee" }] }));

    const kept = { ID: 1, name: "Yirgacheffe", price: "18.5", currency_code: "EUR" };
    expect(coffee).toEqual(kept);
    expect(read).toEqual({ ID: 7, coffee_ID: 1, coffee: kept });
    const [coffees, items] = s.net.urls();
    const select =
      "ID,name,origin_code,originName,region_code,regionName,process_code,processName,roastLevel,score,notes,price,currency_code,stockKg,active,modifiedAt";
    expect(coffees).toBe(`Coffees?$select=${select}`);
    expect(items).toBe(`OrderItems?$expand=coffee($select=${select})`);
  });

  it("holds for a value-help set, whose generated type is read without a $select", async () => {
    const row = { Country: "DE", CountryName: "Germany", Undeclared: "x" };
    const s = stack(valueHelpModel(), ORDERS, [v4([{ ...row }]), v4([{ ...row }])]);
    expect(await s.table("ZDEMO_COUNTRY_VHType").findMany(q())).toEqual([
      { Country: "DE", CountryName: "Germany" },
    ]);
    const t = stack(valueHelpModel(), ORDERS, [v4([{ ...row }])]);
    ignore(propsOf(t.types.ZDEMO_COUNTRY_VHType!).get("CountryName")!);
    expect(await t.table("ZDEMO_COUNTRY_VHType").findMany(q())).toEqual([{ Country: "DE" }]);
    expect(s.net.urls()[0]).toMatch(/\/ZDEMO_COUNTRY_VH$/);
    expect(t.net.urls()[0]).toMatch(/\/ZDEMO_COUNTRY_VH\?\$select=Country$/);
  });
});

// Skipped until the `@atscript/db` floor holds its fix: up to 0.1.230 the table layer drops an
// `@db.ignore` field from an insert and a replace at the top level only, and from no update. Its next
// release drops it from every write, nested ones too, before the adapter is called.
describe.skip("a write of a row with @db.ignore fields", () => {
  const person = {
    UserName: "r",
    FirstName: "R",
    LastName: "W",
    Gender: "Male",
    FavoriteFeature: "Feature1",
    Features: [],
  };
  /** TripPin's people: `note` and `HomeAddress.hint` the app's own, two properties marked. */
  function people(...script: Reply[]) {
    const s = stack("TripPinRESTierService.xml", TRIPPIN, script, { service: { csrf: false } });
    const props = propsOf(s.types.Person!);
    const home = propsOf(props.get("HomeAddress")!);
    for (const [level, name] of [
      [props, "note"],
      [home, "hint"],
    ] as const) {
      const own = defineAnnotatedType().designType("string").optional().$type;
      (level as Map<string, TAtscriptAnnotatedType>).set(name, own);
      ignore(own);
    }
    ignore(props.get("MiddleName")!);
    ignore(home.get("City")!);
    const bodies = () =>
      s.net.calls.map((call) => {
        const { "@odata.type": _type, ...body } = call.body as Record<string, unknown>;
        return body;
      });
    return { ...s, table: s.table("Person"), bodies };
  }
  const own = {
    note: "n",
    MiddleName: "M",
    HomeAddress: { Address: "A", hint: "h", City: { Name: "Boise" } },
  };
  it("leaves them out of an insert, a replace and an update, flat and nested", async () => {
    const { table, bodies } = people(done(), done(), done());
    await table.insertOne({ ...person, ...own } as never);
    await table.replaceOne({ ...person, ...own } as never);
    await table.updateOne({ UserName: "r", ...own } as never);
    expect(bodies()).toEqual([
      { ...person, HomeAddress: { Address: "A" } },
      { ...person, HomeAddress: { Address: "A" } },
      { HomeAddress: { Address: "A" } },
    ]);
  });

  it("sends no change for an update that holds nothing else", async () => {
    const { table, net } = people(json({ UserName: "r" }));
    await table.updateOne({ UserName: "r", note: "n", MiddleName: "M" } as never);
    expect(net.calls.map((call) => call.method)).toEqual(["GET"]);
  });
});

describe("a full generated type", () => {
  it("asks for everything and hands on what it declares: no undeclared property, no relation not asked for", async () => {
    const s = roastery(
      v4([{ ID: 7, coffee_ID: 1, coffee: { ...COFFEE }, undeclared: "x" }]),
      v4([{ ID: 7, coffee_ID: 1, coffee: { ...COFFEE }, undeclared: "x" }]),
    );
    const items = s.table("OrderItem");
    expect(await items.findMany(q())).toEqual([{ ID: 7, coffee_ID: 1 }]);
    const { undeclared: _undeclared, ...coffee } = { ...COFFEE, price: "18.5", costPrice: "3.2" };
    expect(await items.findMany(q({}, { $with: [{ name: "coffee" }] }))).toEqual([
      { ID: 7, coffee_ID: 1, coffee },
    ]);
    expect(s.net.urls()).toEqual(["OrderItems", "OrderItems?$expand=coffee"]);
  });
});
