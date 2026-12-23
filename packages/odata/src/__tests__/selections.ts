import { readFileSync } from "node:fs";

import { expect } from "vite-plus/test";

import type { ServiceModel } from "../edm/model";
import { parseMetadata } from "../edm/parse";

const ROASTERY = "../../../odata-client/src/__tests__/fixtures/roastery/roastery.xml";
const ETAG = "@odata.etag";

type Row = Record<string, unknown>;

const coffee: Row = { ID: 1, name: "Sidamo", price: "18.50", currency_code: "EUR", [ETAG]: "c" };
const item: Row = { ID: 7, quantityKg: 2, unitPrice: "9.50", currency_code: "EUR", [ETAG]: "i" };

/** The service of these reads: its coffees and order items have a currency and an ETag. */
export const roastery = (): ServiceModel =>
  parseMetadata(readFileSync(new URL(ROASTERY, import.meta.url), "utf8"));

/** How it answers a read of one of the two sets: rows of what each `$select` names, with an ETag. */
export function answered(path: string, stored = coffee): Row {
  const cut = (row: Row, select?: string) =>
    select
      ? Object.fromEntries([...select.split(","), ETAG].map((name) => [name, row[name]]))
      : row;
  const row = path.startsWith("Coffees") ? stored : item;
  const own = cut(row, /[?&]\$select=([^&]*)/.exec(path)?.[1]);
  if (!path.includes("$expand=coffee")) return own;
  return { ...own, coffee: cut(coffee, /coffee\(\$select=([^)]*)/.exec(path)?.[1]) };
}

/** A read of `Coffees` or `OrderItems`, and the row it returns. */
export interface Selection {
  set: "Coffees" | "OrderItems";
  controls: { $select?: unknown; $with?: unknown };
  row: Row;
}

const { [ETAG]: __etag, ...stored } = coffee;
const { ID, name, price, currency_code } = stored;
const related = (controls: object): Selection["controls"] => ({
  $select: ["quantityKg"],
  $with: [{ name: "coffee", controls }],
});
const ofItem = (row: Row): Row => ({ ID: 7, quantityKg: 2, __etag: "i", coffee: row });

/**
 * What the rows of a read hold, in the browser client and from a Moost server alike: a row of the
 * read itself is complete enough to show and save, a related row holds what its entry names and
 * nothing the service sends unasked.
 */
export const SELECTIONS: Record<string, Selection> = {
  "no $select": { set: "Coffees", controls: {}, row: { ...stored, __etag } },
  "a field": { set: "Coffees", controls: { $select: ["name"] }, row: { ID, name, __etag } },
  "an amount": {
    set: "Coffees",
    controls: { $select: ["price"] },
    row: { ID, price, currency_code, __etag },
  },
  "an amount, in a map": {
    set: "Coffees",
    controls: { $select: { price: 1 } },
    row: { ID, price, currency_code, __etag },
  },
  "an amount, its currency and the version named": {
    set: "Coffees",
    controls: { $select: ["price", "currency_code", "__etag"] },
    row: { ID, price, currency_code, __etag },
  },
  "the version alone": { set: "Coffees", controls: { $select: ["__etag"] }, row: { ID, __etag } },
  "all but the currency": {
    set: "Coffees",
    controls: { $select: { currency_code: 0 } },
    row: { ID, name, price, __etag },
  },
  "all but the version": { set: "Coffees", controls: { $select: { __etag: 0 } }, row: stored },
  "all but the version and a field": {
    set: "Coffees",
    controls: { $select: { __etag: 0, name: 0 } },
    row: { ID, price, currency_code },
  },
  "all but the key": {
    set: "Coffees",
    controls: { $select: { ID: 0 } },
    row: { ...stored, __etag },
  },
  "a related row": { set: "OrderItems", controls: related({}), row: ofItem(stored) },
  "an amount of a related row": {
    set: "OrderItems",
    controls: related({ $select: ["price"] }),
    row: ofItem({ price }),
  },
  "a related row's key, named": {
    set: "OrderItems",
    controls: related({ $select: ["ID", "price"] }),
    row: ofItem({ ID, price }),
  },
  "all but the key of a related row": {
    set: "OrderItems",
    controls: related({ $select: { ID: 0 } }),
    row: ofItem({ name, price, currency_code }),
  },
  "all but the currency of a related row": {
    set: "OrderItems",
    controls: related({ $select: { currency_code: 0 } }),
    row: ofItem({ ID, name, price }),
  },
};

/** The service with one coffee, which takes a change with the current ETag and gives it the next. */
export function editable(): (
  path: string,
  call: { method: string; headers: Record<string, string>; body?: unknown },
) => Response {
  let version = 1;
  let stored: Row = { ...coffee, [ETAG]: `W/"${version}"` };
  return (path, { method, headers, body }) => {
    if (method === "HEAD") return new Response(null);
    if (method === "GET") return Response.json(answered(path, stored));
    if (headers["if-match"] !== stored[ETAG]) {
      return Response.json({ error: { message: "Changed" } }, { status: 412 });
    }
    const change = typeof body === "string" ? JSON.parse(body) : body;
    stored = { ...stored, ...change, [ETAG]: `W/"${++version}"` };
    return new Response(null, { status: 204 });
  };
}

/** What a save of a row read with a `$select` does, through the client of either host. */
export async function savesWhatItRead(client: {
  one(id: never, query: never): Promise<unknown>;
  update(rows: never): Promise<unknown>;
}): Promise<void> {
  const update = (rows: unknown) => client.update(rows as never);
  const read = await client.one(1 as never, { controls: { $select: ["price"] } } as never);
  const copy = { ...(read as Row), price: "19.00" };
  expect(await update(copy)).toMatchObject({ matchedCount: 1 });
  // The version moved with that save: the copy is out of date.
  await expect(update(copy)).rejects.toMatchObject({
    status: 409,
    body: { code: "VERSION_MISMATCH", currentVersion: 'W/"2"' },
  });
  expect(await update([copy])).toMatchObject({ matchedCount: 0 });
  // A change sent without a version is not checked.
  const { __etag: _version, ...unversioned } = copy as Row;
  expect(await update(unversioned)).toMatchObject({ matchedCount: 1 });
}
