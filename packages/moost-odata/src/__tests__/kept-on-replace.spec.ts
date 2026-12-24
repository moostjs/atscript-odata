import { Inherit } from "moost";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { roastery } from "../../../odata/src/__tests__/selections";
import { ODataTableController } from "../index";
import { gatewayModel, HOST, serve, served, stopServers, tableController } from "./helpers";

afterEach(stopServers);

const REFUSED = {
  code: "NOT_SUPPORTED",
  errors: [{ path: "keep", message: expect.stringContaining("use an update (PATCH)") }],
};

/** A set with a version token, whose writes ask the service for a CSRF token and the ETag. */
const SETS = {
  v2: {
    model: gatewayModel,
    set: "OrderSet",
    row: { OrderId: "1", Country: "FR" },
    field: "Country",
    /** The key, the version and a field set on create only. */
    ownRules: ["OrderId", "__etag", "CustomerId"],
  },
  v4: {
    model: roastery,
    set: "Coffees",
    row: {
      ID: 1,
      name: "Sidamo",
      origin_code: "ET",
      process_code: "W",
      price: "18.50",
      costPrice: "9.00",
    },
    field: "name",
    ownRules: ["ID", "__etag"],
  },
};

describe.each(["v2", "v4"] as const)("fields a replace keeps as stored (%s)", (version) => {
  const { model, set, row, field, ownRules } = SETS[version];

  /** The set served by a controller that keeps `fields` on a replace. */
  async function keeping(fields: string[]) {
    const service = served(model(), HOST, ({ method }) =>
      method === "GET" || method === "HEAD"
        ? new Response(JSON.stringify(version === "v2" ? { d: row } : row), {
            headers: { "content-type": "application/json", etag: 'W/"1"', "x-csrf-token": "T" },
          })
        : new Response(null, { status: 204 }),
    );
    @Inherit()
    class Keeping extends ODataTableController {
      protected override keptOnReplace() {
        return fields;
      }
    }
    const table = service.tableOf(set);
    const server = await serve((app) =>
      app.registerControllers(tableController(table, "rows", Keeping)),
    );
    const send = (method: string, body: unknown) =>
      server.send("/rows", {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const writes = () =>
      service.net.calls.filter(({ method }) => !["GET", "HEAD"].includes(method));
    return { send, table, writes, calls: service.net.calls };
  }

  it("are refused on a PUT before any request, a PATCH writes the row", async () => {
    const { send, writes, calls } = await keeping([field]);
    for (const body of [row, [row, row]]) {
      const answer = await send("PUT", body);
      expect(answer).toMatchObject({ status: 400, body: REFUSED });
    }
    expect(calls).toEqual([]);

    expect(await send("PATCH", row)).toMatchObject({ status: 200, body: { matchedCount: 1 } });
    expect(writes()).toHaveLength(1);
  });

  it("are refused in a table call too", async () => {
    const { table, calls } = await keeping([]);
    await expect(table.replaceOne(row as never, { keep: [field] })).rejects.toMatchObject(REFUSED);
    await expect(table.bulkReplace([row] as never, { keep: [field] })).rejects.toMatchObject(
      REFUSED,
    );
    expect(calls).toEqual([]);
  });

  it("with rules of their own leave it a plain replace", async () => {
    const { send, table, writes } = await keeping(ownRules);
    expect(await send("PUT", row)).toMatchObject({ status: 200, body: { matchedCount: 1 } });
    expect(await table.replaceOne(row as never, { keep: ownRules })).toMatchObject({
      matchedCount: 1,
    });
    expect(writes().map(({ method }) => method)).toEqual(["PUT", "PUT"]);
  });
});
