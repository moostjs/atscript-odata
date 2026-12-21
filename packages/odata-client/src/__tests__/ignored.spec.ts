import { readFileSync } from "node:fs";

import { parseMetadata } from "@atscript/odata";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { describe, expect, it } from "vite-plus/test";

import { propsOf, viewOf } from "../../../odata/src/__tests__/view-type";
import { createODataClientFactory, type ODataClient } from "../index";
import { fixture, json, rejection, token, v4Rows, type Reply } from "./helpers";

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
