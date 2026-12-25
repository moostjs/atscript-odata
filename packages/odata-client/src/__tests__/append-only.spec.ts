import { readFileSync } from "node:fs";

import { ClientError } from "@atscript/db-client";
import { parseMetadata } from "@atscript/odata";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { describe, expect, it } from "vite-plus/test";

import { viewOf } from "../../../odata/src/__tests__/view-type";
import { createODataClientFactory, type ODataClient } from "../index";
import { fixture, json, rejection, token, type Reply } from "./helpers";

const ROOT = "https://odata.example.com/odata/v4/roastery";
const XML = readFileSync(new URL("fixtures/roastery/roastery.xml", import.meta.url), "utf8");

/** The roastery's clients, one type marked `@db.table.appendOnly` by an `annotate` block. */
function roastery(appendOnly: string, script: Reply[] = []) {
  const f = fixture(parseMetadata(XML), ROOT, script, {}, "roastery");
  (f.types[appendOnly]!.metadata as Map<string, unknown>).set("db.table.appendOnly", true);
  const odata = createODataClientFactory({
    services: [{ name: "roastery", service: f.service, types: f.types }],
  });
  const client = (type: TAtscriptAnnotatedType) =>
    odata.client(type as never) as unknown as ODataClient;
  return { ...f, odata, client };
}

const NEW = { name: "New", origin_code: "ET", process_code: "W", price: "9.50", costPrice: "4" };
const created = (row: object) => json(row, { status: 201 });

/** Every way to change or remove a coffee, with why the table takes none of it. */
const CHANGES: [string, string, (coffees: ODataClient) => Promise<unknown>][] = [
  ["update", "updated or replaced", (c) => c.update({ ID: 1, name: "x" })],
  ["update of rows", "updated or replaced", (c) => c.update([{ ID: 1, name: "x" }])],
  ["replace", "updated or replaced", (c) => c.replace({ ID: 1, name: "x" })],
  ["remove", "deleted", (c) => c.remove(1)],
  ["preflight patch", "updated or replaced", (c) => c.preflight({ ID: 1 }, "patch")],
  ["preflight replace", "updated or replaced", (c) => c.preflight({ ID: 1 }, "replace")],
];

const writesIn = (crud: object) =>
  Object.keys(crud).filter((name) => ["insert", "update", "replace", "remove"].includes(name));

describe("an @db.table.appendOnly table", () => {
  it.each(["the table", "a writable view of it"])(
    "takes inserts only, refused as a Moost server refuses it, before any call: %s",
    async (through) => {
      const { client, types, net } = roastery("Coffee", [token("T1"), created({ ID: 7, ...NEW })]);
      const Coffee = types.Coffee!;
      const coffees = client(
        through === "the table" ? Coffee : viewOf(Coffee, "CoffeeRow", { writable: true }),
      );
      for (const [write, reason, run] of CHANGES) {
        const error = (await rejection(() => run(coffees))) as ClientError;
        const message = `Table "Coffees" is insert-only (@db.table.appendOnly): its rows are not ${reason}`;
        expect(error, write).toBeInstanceOf(ClientError);
        expect(error.status, write).toBe(400);
        expect(error.body, write).toEqual({
          message,
          statusCode: 400,
          code: "INSERT_ONLY",
          errors: [{ path: "", message, code: "INSERT_ONLY" }],
        });
      }
      expect(net.calls).toEqual([]);
      expect(writesIn((await coffees.meta()).crud)).toEqual(["insert"]);
      expect(await coffees.insert(NEW)).toEqual({ insertedId: 7 });
    },
  );

  it("is refused in a batch, whose other calls go out", async () => {
    const { client, odata, types, net } = roastery("Coffee", [token("T1"), json({})]);
    const batch = odata.createBatch();
    const refused = client(types.Coffee!).remove(1, { batch: batch.changeset() });
    const read = client(types.Cafe!).query({}, { batch });
    refused.catch(() => {});
    read.catch(() => {});
    const [first] = await batch.send();
    expect(first).toMatchObject({ status: "rejected", reason: { body: { code: "INSERT_ONLY" } } });
    const sent = net.calls.at(-1)!;
    expect(sent.url).toBe(`${ROOT}/$batch`);
    expect(sent.body).toContain("GET Cafes");
    expect(sent.body).not.toContain("Coffees");
  });

  it("takes the rows an insert of its parent carries; a change of the parent carries none", async () => {
    const { client, types, net } = roastery("OrderItem", [token("T1"), created({ ID: 1 })]);
    const orders = client(types.Order!);
    const items = [{ coffee_ID: 1, quantityKg: 2 }];
    const refused = (await rejection(() => orders.update({ ID: 1, items }))) as ClientError;
    expect(refused.errors[0]).toMatchObject({ path: "items", code: "UNSUPPORTED_DEEP_UPDATE" });
    expect(net.calls).toEqual([]);
    expect(await orders.insert({ country_code: "NL", cafe_ID: 1, items })).toEqual({
      insertedId: 1,
    });
    expect(JSON.parse(net.calls.at(-1)!.body!)).toMatchObject({ items });
    // The parent keeps its own writes.
    expect(writesIn((await orders.meta()).crud)).toEqual(["insert", "update", "replace"]);
  });

  it("leaves the service's own rule for inserts: a set that takes none lists no write", async () => {
    const { client, types, net } = roastery("Country");
    const countries = client(types.Country!);
    expect(writesIn((await countries.meta()).crud)).toEqual([]);
    const insert = (await rejection(() => countries.insert({ code: "XX" }))) as ClientError;
    expect(insert.body).toMatchObject({ code: "NOT_SUPPORTED" });
    const update = (await rejection(() => countries.update({ code: "XX" }))) as ClientError;
    expect(update.body).toMatchObject({ code: "INSERT_ONLY" });
    expect(net.calls).toEqual([]);
  });
});
