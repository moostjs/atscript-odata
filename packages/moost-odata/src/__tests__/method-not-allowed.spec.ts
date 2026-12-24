import { afterEach, describe, expect, it } from "vite-plus/test";

import { roastery } from "../../../odata/src/__tests__/selections";
import { gatewayModel, HOST, serve, served, stopServers, tableController } from "./helpers";

afterEach(stopServers);

const SETS = {
  v2: { model: gatewayModel, set: "OrderSet", row: { OrderId: "1", Country: "FR" } },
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
  },
};

const OWN = "The service does not allow PUT on this resource (HTTP 405)";
const PAGE = "<html><head><title>405 on http://internal:4004</title></head></html>";

describe.each(["v2", "v4"] as const)("a service that allows no PUT (405, OData %s)", (version) => {
  const { model, set, row } = SETS[version];
  const text = "Use an update";
  const error = { code: "X/1", message: version === "v2" ? { lang: "en", value: text } : text };

  async function refusing(body: string | null, type: string) {
    const service = served(model(), HOST, ({ method }) => {
      const headers = { "content-type": "application/json", etag: 'W/"1"', "x-csrf-token": "T" };
      if (method === "PUT")
        return new Response(body, { status: 405, headers: { "content-type": type } });
      return method === "GET" || method === "HEAD"
        ? new Response(JSON.stringify(version === "v2" ? { d: row } : row), { headers })
        : new Response(null, { status: 204 });
    });
    const table = service.tableOf(set);
    const server = await serve((app) => app.registerControllers(tableController(table, "rows")));
    const send = (method: string, payload: unknown) =>
      server.send("/rows", {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    return { send, table };
  }

  it.each<[string, string | null, string, string, string?]>([
    ["an OData error", JSON.stringify({ error }), "application/json", text, "X/1"],
    ["an empty body", null, "text/plain", OWN],
    ["a page of the web server", PAGE, "text/html", OWN],
  ])(
    "answers a replace 400 NOT_SUPPORTED, a PATCH works: %s",
    async (_case, body, type, message, code) => {
      const { send, table } = await refusing(body, type);
      for (const payload of [row, [row]]) {
        const answer = await send("PUT", payload);
        expect(answer.status).toBe(400);
        expect(answer.body).toMatchObject({
          message,
          statusCode: 400,
          code: "NOT_SUPPORTED",
          errors: code ? [{ path: "", message, code }] : [],
        });
      }
      await expect(table.replaceOne(row as never)).rejects.toMatchObject({
        code: "NOT_SUPPORTED",
        cause: { status: 405 },
      });
      expect(await send("PATCH", row)).toMatchObject({ status: 200, body: { matchedCount: 1 } });
    },
  );
});
