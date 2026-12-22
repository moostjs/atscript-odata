import { readFileSync } from "node:fs";

import { parseMetadata } from "@atscript/odata";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { HOST, json, serve, served, stopServers, tableController } from "./helpers";

const XML = readFileSync(
  new URL("../../../odata-client/src/__tests__/fixtures/roastery/roastery.xml", import.meta.url),
  "utf8",
);
const STORED = { ID: 1, coffee_ID: 5, order_ID: 7, "@odata.etag": 'W/"1"' };

afterEach(stopServers);

/** The orders and their items, `limits` the `@db.depth.limit` of a type by its name. */
async function orders(limits: Record<string, number> = {}) {
  const service = served(parseMetadata(XML), `${HOST}/roastery`, ({ method, path, body }) => {
    if (method === "HEAD") return new Response(null);
    if (method !== "GET") return json({ ...(body as object), ID: 9 }, { status: 201 });
    return json(path.split("?")[0]!.endsWith(")") ? STORED : { value: [STORED] });
  });
  for (const [type, limit] of Object.entries(limits)) {
    (service.types[type]!.metadata as Map<string, unknown>).set("db.depth.limit", limit);
  }
  const app = await serve((moost) =>
    moost.registerControllers(
      tableController(service.table("OrderItem"), "items"),
      tableController(service.table("Order"), "orders"),
    ),
  );
  const send = async (method: string, path: string, body: unknown) => {
    service.net.calls.length = 0;
    const answer = await app.send(path, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const sent = service.net.calls.map((call) => `${call.method} ${call.path.split("?")[0]}`);
    return { status: answer.status, body: answer.body, sent };
  };
  return { send };
}

const refusal = (path: string, depth = 1, limit = 0) => {
  const message = `Nested write depth ${depth} exceeds declared @db.depth.limit ${limit} at '${path}'`;
  return { statusCode: 400, code: "DEPTH_EXCEEDED", message, errors: [{ path, message }] };
};

const coffee = {
  ID: 5,
  name: "HACK",
  origin_code: "ET",
  process_code: "W",
  price: "1",
  costPrice: "1",
  currency_code: "EUR",
  stockKg: 1,
  active: true,
};
const item = { ID: 1, order_ID: 7, coffee_ID: 5, quantityKg: 1, unitPrice: "1" };

// Skipped until the `@atscript/moost-db` floor holds it: up to 0.1.230 the write endpoints write the
// row of a to-one relation without asking `@db.depth.limit`. Its next release refuses it.
describe.skip("a write request that carries a related to-one row", () => {
  it.each<[string, string, string, unknown, string?]>([
    ["an update", "PATCH", "/items", { ID: 1, coffee: { name: "HACK" } }],
    ["an update, by its key", "PATCH", "/items", { ID: 1, coffee: { ID: 5 } }],
    ["a replace", "PUT", "/items", { ...item, coffee }],
    ["an insert", "POST", "/items", { ...item, coffee }],
    [
      "an array update",
      "PATCH",
      "/items",
      [{ ID: 1 }, { ID: 2, coffee: { name: "HACK" } }],
      "[1].coffee",
    ],
    ["an array replace", "PUT", "/items", [item, { ...item, ID: 2, coffee }], "[1].coffee"],
    ["an array insert", "POST", "/items", [item, { ...item, ID: 2, coffee }], "[1].coffee"],
  ])("is refused, and nothing is sent: %s", async (_case, method, path, body, at = "coffee") => {
    const { send } = await orders();
    const answer = await send(method, path, body);
    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject(refusal(at));
    expect(answer.sent).toEqual([]);
  });

  it("is refused below the levels the type allows", async () => {
    const { send } = await orders({ Order: 1 });
    const items = { $insert: [{ quantityKg: 1, coffee }] };
    const answer = await send("PATCH", "/orders", { ID: 7, items });
    expect([answer.status, answer.body.code]).toEqual([400, "DEPTH_EXCEEDED"]);
    expect(answer.sent).toEqual([]);
  });
});

describe("the related rows of a write request", () => {
  it("are refused on a to-many relation, in an array too", async () => {
    const { send } = await orders();
    const items = { $insert: [{ quantityKg: 1 }] };
    for (const [body, at] of [
      [{ ID: 7, items }, "items"],
      [[{ ID: 6 }, { ID: 7, items }], "[1].items"],
    ] as const) {
      const answer = await send("PATCH", "/orders", body);
      expect(answer.body).toMatchObject(refusal(at));
      expect(answer.sent).toEqual([]);
    }
  });

  it("are written where the type declares @db.depth.limit 1", async () => {
    const { send } = await orders({ OrderItem: 1 });
    const answer = await send("PATCH", "/items", { ID: 1, coffee: { name: "New" } });
    expect(answer.status).toBe(200);
    expect(answer.sent).toContain("PATCH Coffees(ID=5)");
  });

  it("are linked by their foreign key", async () => {
    const { send } = await orders();
    const answer = await send("PATCH", "/items", { ID: 1, coffee_ID: 6 });
    expect(answer.status).toBe(200);
    expect(answer.sent.filter((line) => !/^(GET|HEAD)/.test(line))).toEqual([
      "PATCH OrderItems(ID=1)",
    ]);
  });
});
