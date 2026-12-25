import { readFileSync } from "node:fs";

import { parseMetadata } from "@atscript/odata";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { describe, expect, it } from "vite-plus/test";

import { propsOf, viewOf } from "../../../odata/src/__tests__/view-type";
import { createODataClientFactory, type ODataClient } from "../index";
import { fixture, json, model, rejection, token, TRIPPIN, v4Rows, type Reply } from "./helpers";

const ROOT = "https://odata.example.com/odata/v4/roastery";
const XML = readFileSync(new URL("fixtures/roastery/roastery.xml", import.meta.url), "utf8");

const COFFEE = { ID: 1, name: "Yirgacheffe", price: 18.5, costPrice: 9, currency_code: "EUR" };
/** What is left of it. */
const KEPT = { ID: 1, name: "Yirgacheffe", price: "18.5", currency_code: "EUR" };
/** Every property of Coffee but `costPrice`. */
const SELECT =
  "ID,name,origin_code,originName,region_code,regionName,process_code,processName,roastLevel,score,notes,price,currency_code,stockKg,active,modifiedAt";

const ignore = (type: TAtscriptAnnotatedType, field: string) =>
  (propsOf(type).get(field)!.metadata as Map<string, unknown>).set("db.ignore", true);

/** The roastery's clients, `costPrice` of Coffee marked `@db.ignore` by an `annotate` block. */
function roastery(script: Reply[], hide = true) {
  const f = fixture(parseMetadata(XML), ROOT, script, {}, "roastery");
  if (hide) ignore(f.types.Coffee!, "costPrice");
  const odata = createODataClientFactory({
    services: [{ name: "roastery", service: f.service, types: f.types }],
  });
  const client = (type: string) => odata.client(f.types[type] as never) as unknown as ODataClient;
  const paths = () => f.net.urls().map((url) => url.replace(`${ROOT}/`, ""));
  return { ...f, odata, client, paths };
}

describe("an @db.ignore property in the browser", () => {
  it("is neither asked for nor handed on by query, pages and one, as on a Moost server", async () => {
    const { client, paths } = roastery([
      v4Rows([{ ...COFFEE }]),
      json({ value: [{ ...COFFEE }], "@odata.count": 1 }),
      json(COFFEE),
      v4Rows([{ ...COFFEE }]),
    ]);
    const coffees = client("Coffee");
    expect(await coffees.query()).toEqual([KEPT]);
    expect((await coffees.pages({}, 1, 10)).data).toEqual([KEPT]);
    expect(await coffees.one(1 as never)).toEqual(KEPT);
    await coffees.query({ controls: { $select: { name: 0 } } } as never);
    expect(paths()).toEqual([
      `Coffees?$top=1000&$select=${SELECT}`,
      `Coffees?$top=10&$select=${SELECT}&$orderby=ID asc&$count=true`,
      `Coffees(ID=1)?$select=${SELECT}`,
      `Coffees?$top=1000&$select=${SELECT.replace("name,", "")}`,
    ]);
  });

  it("is left out of related rows", async () => {
    const item = { ID: 7, coffee_ID: 1, coffee: { ...COFFEE } };
    const { client, paths } = roastery([v4Rows([item]), v4Rows([{ ...item }])]);
    const items = client("OrderItem");
    const read = [{ ID: 7, coffee_ID: 1, coffee: KEPT }];
    expect(await items.query({ controls: { $with: [{ name: "coffee" }] } } as never)).toEqual(read);
    expect(await items.query({ controls: { $with: ["coffee"] } } as never)).toEqual(read);
    expect(paths()).toEqual([
      `OrderItems?$top=1000&$expand=coffee($select=${SELECT})`,
      `OrderItems?$top=1000&$expand=coffee($select=${SELECT})`,
    ]);
  });

  it("stays out of a read with an empty $select, which reads every other field", async () => {
    const item = { ID: 7, coffee_ID: 1, coffee: { ...COFFEE } };
    const { client, paths } = roastery([v4Rows([{ ...COFFEE }]), v4Rows([item])]);
    expect(await client("Coffee").query({ controls: { $select: [] } } as never)).toEqual([KEPT]);
    const $with = [{ name: "coffee", controls: { $select: {} } }];
    expect(await client("OrderItem").query({ controls: { $with } } as never)).toEqual([
      { ID: 7, coffee_ID: 1, coffee: KEPT },
    ]);
    expect(paths()).toEqual([
      `Coffees?$top=1000&$select=${SELECT}`,
      `OrderItems?$top=1000&$expand=coffee($select=${SELECT})`,
    ]);
  });

  it("is left out of a page of related rows the service sends separately", async () => {
    const item = (ID: number) => ({ ID, order_ID: 7, coffee: { ...COFFEE } });
    const { client, paths } = roastery([
      v4Rows([{ ID: 7, items: [item(1)], "items@odata.nextLink": "Orders(7)/items?$skiptoken=1" }]),
      v4Rows([item(2)]),
    ]);
    const items = { name: "items", controls: { $with: ["coffee"] } };
    expect(await client("Order").query({ controls: { $with: [items] } } as never)).toEqual([
      {
        ID: 7,
        items: [
          { ID: 1, order_ID: 7, coffee: KEPT },
          { ID: 2, order_ID: 7, coffee: KEPT },
        ],
      },
    ]);
    expect(paths()[1]).toBe("Orders(7)/items?$skiptoken=1");
  });

  it("leaves out an optional complex value that shows nothing without it, whatever the service sent", async () => {
    const people = [
      undefined,
      null,
      {},
      { Address: "Secret St. 1", City: { Name: "Boise" } },
      { Address: null, City: null },
    ].map((HomeAddress, i) =>
      Object.assign({ UserName: `p${i}` }, HomeAddress === undefined ? {} : { HomeAddress }),
    );
    const row = { UserName: "r", HomeAddress: null, Friends: people, BestFriend: people[3] };
    const f = fixture(
      model("TripPinRESTierService.xml"),
      TRIPPIN,
      [v4Rows(people), json(people[3]), v4Rows([row])],
      {},
      "trippin",
    );
    const address = propsOf(f.types.Person!).get("HomeAddress")!;
    ignore(address, "Address");
    ignore(address, "City");
    const client = createODataClientFactory({
      services: [{ name: "trippin", service: f.service, types: f.types }],
    }).client(f.types.Person as never) as unknown as ODataClient;
    const names = people.map(({ UserName }) => ({ UserName }));

    expect(await client.query()).toStrictEqual(names);
    expect(await client.one("p3" as never)).toStrictEqual(names[3]);
    const related = { controls: { $with: [{ name: "Friends" }, { name: "BestFriend" }] } };
    expect(await client.query(related as never)).toStrictEqual([
      { UserName: "r", Friends: names, BestFriend: names[3] },
    ]);
  });

  it("stays out of a $select that leaves out a member of a complex property", async () => {
    const f = fixture(model("TripPinRESTierService.xml"), TRIPPIN, [v4Rows([])], {}, "trippin");
    ignore(f.types.Person!, "LastName");
    const people = createODataClientFactory({
      services: [{ name: "trippin", service: f.service, types: f.types }],
    }).client(f.types.Person as never) as unknown as ODataClient;
    await people.query({ controls: { $select: { "HomeAddress.City": 0 } } } as never);
    const select = new URL(f.net.urls()[0]!).searchParams.get("$select")!.split(",");
    expect(select).toContain("HomeAddress/Address");
    expect(select).toContain("FirstName");
    expect(select).not.toContain("HomeAddress");
    expect(select).not.toContain("LastName");
  });

  it("is refused in a $select, as any unknown field", async () => {
    const { client, paths } = roastery([]);
    const refused = await rejection(() =>
      client("Coffee").query({ controls: { $select: ["ID", "costPrice"] } } as never),
    );
    expect(refused).toMatchObject({
      status: 400,
      body: { message: 'Unknown field "costPrice"', errors: [{ path: "costPrice" }] },
    });
    expect(paths()).toEqual([]);
  });

  it.each<[string, string, string, object]>([
    [
      "a filter",
      "Coffee",
      "costPrice",
      { filter: { $or: [{ ID: 1 }, { costPrice: { $gt: 5 } }] } },
    ],
    ["a sort", "Coffee", "costPrice", { controls: { $sort: { costPrice: -1 } } }],
    [
      "a filter through a relation",
      "OrderItem",
      "coffee.costPrice",
      { filter: { "coffee.costPrice": 9 } },
    ],
    [
      "a filter of related rows",
      "Order",
      "items.coffee.costPrice",
      { filter: { items: { $some: { "coffee.costPrice": 9 } } } },
    ],
    [
      "the filter of a relation read with the rows",
      "OrderItem",
      "costPrice",
      { controls: { $with: [{ name: "coffee", filter: { costPrice: 9 } }] } },
    ],
    [
      "the sort of a relation read with the rows",
      "OrderItem",
      "costPrice",
      { controls: { $with: [{ name: "coffee", controls: { $sort: { costPrice: 1 } } }] } },
    ],
  ])("is refused in %s, as in a $select", async (_use, type, field, query) => {
    const { client, paths } = roastery([]);
    const refusal = {
      status: 400,
      body: {
        message: `Unknown field "${field}"`,
        errors: [{ path: field, code: "UNKNOWN_FIELD" }],
      },
    };
    expect(await rejection(() => client(type).query(query as never))).toMatchObject(refusal);
    expect(await rejection(() => client(type).pages(query as never, 1, 10))).toMatchObject(refusal);
    if ("filter" in query) {
      expect(await rejection(() => client(type).count(query as never))).toMatchObject(refusal);
    }
    expect(paths()).toEqual([]);
  });

  it.each<[string, object, object?]>([
    ["$groupBy", { $select: ["costPrice"], $groupBy: ["costPrice"] }],
    [
      "an aggregate",
      { $select: ["name", { $fn: "sum", $field: "costPrice", $as: "sum" }], $groupBy: ["name"] },
    ],
    ["the filter", { $select: ["name"], $groupBy: ["name"] }, { costPrice: 9 }],
  ])("is refused in %s of a grouped read", async (_use, controls, filter = {}) => {
    const { client, paths } = roastery([]);
    const refused = await rejection(() =>
      client("Coffee").aggregate({ filter, controls } as never),
    );
    expect(refused).toMatchObject({
      status: 400,
      body: {
        message: 'Unknown field "costPrice"',
        errors: [{ path: "costPrice", code: "UNKNOWN_FIELD" }],
      },
    });
    expect(paths()).toEqual([]);
  });

  it("may give its name to an aggregate, which is no use of the field", async () => {
    const { client, paths } = roastery([v4Rows([])]);
    const $select = ["name", { $fn: "sum", $field: "stockKg", $as: "costPrice" }];
    const controls = { $select, $groupBy: ["name"], $sort: { costPrice: -1 } };
    await client("Coffee").aggregate({ controls } as never);
    expect(paths()).toHaveLength(1);
  });

  it("is left out of the row an insert returns", async () => {
    const { client } = roastery([token("T1"), json(COFFEE, { status: 201 })]);
    const coffee = {
      name: "Yirgacheffe",
      origin_code: "ET",
      process_code: "W",
      price: "18.5",
      costPrice: "9",
      currency_code: "EUR",
      stockKg: 1,
      active: true,
    };
    const { row } = (await client("Coffee").insert(coffee as never, { returning: true })) as {
      row: unknown;
    };
    expect(row).toEqual(KEPT);
  });

  it("is left out of a view's rows, a field of the view's own asked for by nobody", async () => {
    const { odata, types, paths } = roastery([v4Rows([{ ...COFFEE }])]);
    const view = viewOf(types.Coffee!, "CoffeeRow", {
      name: "CoffeeRows",
      hosts: { soldKg: ["ID"] },
    });
    odata.computeHost(view as never, async (rows: Record<string, unknown>[]) => {
      for (const row of rows) row.soldKg = 10;
    });
    const rows = await (odata.client(view as never) as unknown as ODataClient).query();
    expect(rows).toEqual([{ ...KEPT, soldKg: 10 }]);
    expect(paths()).toEqual([`Coffees?$top=1000&$select=${SELECT}`]);
  });

  it("changes nothing for a type without one", async () => {
    const { client, paths } = roastery([v4Rows([{ ...COFFEE }])], false);
    expect(await client("Coffee").query()).toEqual([{ ...KEPT, costPrice: "9" }]);
    expect(paths()).toEqual(["Coffees?$top=1000"]);
  });
});
