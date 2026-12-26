import { readFileSync } from "node:fs";

import { ClientValidationError } from "@atscript/db-client";
import { parseMetadata } from "@atscript/odata";
import { afterAll, expect, it } from "vite-plus/test";

import { createODataClientFactory, type ODataClient } from "../index";
import { compileService, removeCompiled } from "./compile";
import { fixture, json, rejection, token, v4Rows } from "./helpers";

afterAll(removeCompiled);

const ROOT = "https://odata.example.com/odata/v4/roastery";
const XML = readFileSync(new URL("fixtures/roastery/roastery.xml", import.meta.url), "utf8");

/** Types a day `string.date`, as release 0.0.31 generated it. */
const asDates = (as: string) =>
  as.replace(
    /^( +)(\w+\??): string\.day$/gm,
    String.raw`$1@expect.pattern '^\d{4}-\d{2}-\d{2}$$', '', 'Invalid date (expected YYYY-MM-DD).'
$1$2: string.date`,
  );

it("reads, filters and writes the days of a model that types them `string.date`", async () => {
  const model = parseMetadata(XML);
  let source = "";
  const types = await compileService(model, "roastery", (as) => (source = asDates(as)));
  expect(source).toContain("orderDate?: string.date");
  expect(source).not.toContain("string.day");
  const { service, net } = fixture(
    model,
    ROOT,
    [v4Rows([{ ID: 1, orderDate: "2026-02-28" }]), token("T1"), json({ ID: 2 }, { status: 201 })],
    {},
    "roastery",
  );
  const odata = createODataClientFactory({
    services: [{ name: "roastery", service, types: types as never }],
  });
  const orders = odata.client(types.Order as never) as unknown as ODataClient;

  const rows = await orders.query({
    filter: { orderDate: { $gte: "2026-02-28" } },
    controls: { $select: ["ID", "orderDate"] },
  });
  expect(rows).toEqual([expect.objectContaining({ ID: 1, orderDate: "2026-02-28" })]);
  expect(net.urls()[0]).toContain("$filter=orderDate ge 2026-02-28");

  const order = { country_code: "ET", cafe_ID: 1 };
  const refused = await rejection(() => orders.insert({ ...order, orderDate: "28.02.2026" }));
  expect(refused).toBeInstanceOf(ClientValidationError);
  expect((refused as ClientValidationError).errors).toEqual([
    expect.objectContaining({ path: "orderDate" }),
  ]);
  expect(net.calls).toHaveLength(1);

  expect(await orders.insert({ ...order, orderDate: "2026-02-28" })).toEqual({ insertedId: 2 });
  expect(JSON.parse(String(net.calls.at(-1)!.body))).toMatchObject({ orderDate: "2026-02-28" });
});
