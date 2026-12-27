import { DbError } from "@atscript/db";
import { ClientError } from "@atscript/db-client";
import { ODataNotSupportedError } from "@atscript/db-odata";
import { AsDbReadableController, ReadableController, dbErrorToHttp } from "@atscript/moost-db";
import { ODataError, parseMetadata } from "@atscript/odata";
import { setTranslator } from "moost";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { basicAuth, bearerAuth, callTimeout, combineAuth, type ODataAuth } from "../index";
import {
  NORTHWIND,
  json,
  readableController,
  rejection,
  serve,
  served as servedBy,
  stopServers,
  tableController,
  text,
  v2,
  v2Error,
  v2One,
  type ODataReply,
  type ODataRoute,
} from "./helpers";
import { SHOP, SHOP_XML } from "./owner-service";

afterEach(stopServers);

/**
 * Since atscript-db 0.1.197 the adapter throws a failure of the service as a `DbError` with one of
 * the store-failure codes, which every moost-db controller answers itself: `502` `STORE_FAILED`,
 * `504` `STORE_TIMEOUT`, `429` `STORE_THROTTLED` (with `Retry-After`), every `5xx` logged with its
 * cause. moost-odata's own mapping (`odataErrorInterceptor`, `UPSTREAM_*` codes) is gone.
 */

const SECRET = "User SVC_MOOST is locked in client 100 (table USR02)";
const LOGIN_PAGE = "<!DOCTYPE html><html><head><title>Logon</title></head><body></body></html>";
const FAILED = "The data service failed to answer the request";
const TIMEOUT = "The data service did not answer in time";
const THROTTLED = "The data service is busy; try again later";

interface ServedOptions {
  /** The credentials strategy in the space's `init`. */
  auth?: ODataAuth;
  /** A `callTimeout` of these milliseconds in the space's `init`, next to `auth`. */
  timeout?: number;
  /** Serve with moost-db's own `AsDbReadableController` instead of `ODataReadableController`. */
  plain?: boolean;
}

/** Northwind's `Orders` and `Customers` under `sap/`, served by declared controllers. */
async function served(reply: ODataRoute | (() => ODataReply), options: ServedOptions = {}) {
  const parts = [
    ...(options.auth ? [options.auth] : []),
    ...(options.timeout === undefined ? [] : [callTimeout(options.timeout)]),
  ];
  const space =
    parts.length === 0 ? {} : { init: parts.length > 1 ? combineAuth(...parts) : parts[0] };
  const service = servedBy("northwind-v2.xml", NORTHWIND, reply, space);
  const declare = (type: string, path: string) => {
    const table = service.table(type);
    if (options.plain) {
      @ReadableController(table, path)
      class PlainController extends AsDbReadableController {}
      return PlainController;
    }
    return readableController(table, path);
  };
  const server = await serve((app) => {
    app.registerControllers(declare("Order", "sap/Orders"), declare("Customer", "sap/Customers"));
  });
  // Only what the requests log.
  server.logs.length = 0;
  return { ...service, server };
}

/** moost-db's envelope of a store failure: the code on the envelope and on its one entry. */
function envelope(status: number, code: string, message: string, error: string) {
  return { statusCode: status, message, code, errors: [{ path: "", message, code }], error };
}

/** The one log line moost-db writes for a 5xx: the generic message, the service's error as cause. */
function logged(logs: { level: string; message: string; args: unknown[] }[], level = "error") {
  expect(logs).toHaveLength(1);
  expect(logs[0]!.level).toBe(level);
  const cause = logs[0]!.args.find((arg) => arg instanceof ODataError) as ODataError | undefined;
  expect(cause).toBeInstanceOf(ODataError);
  return { message: logs[0]!.message, cause: cause! };
}

describe("the service refuses the credentials", () => {
  it.each([
    ["basic", 401, basicAuth({ user: "SVC_MOOST", password: "wrong" })],
    ["basic", 403, basicAuth({ user: "SVC_MOOST", password: "pw" })],
    ["bearer", 401, bearerAuth("expired")],
    ["bearer", 403, bearerAuth("tok")],
  ] as const)(
    "answers 502 STORE_FAILED when the %s credentials of the technical user get %i",
    async (_kind, status, auth) => {
      const { server } = await served(() => v2Error(status, "", SECRET), { auth });

      const answer = await server.get("/sap/Orders/query", { authorization: "Bearer caller" });

      expect(answer.status).toBe(502);
      expect(answer.body).toEqual(envelope(502, "STORE_FAILED", FAILED, "Bad Gateway"));
      const { message, cause } = logged(server.logs);
      expect(message).toBe(FAILED);
      expect(cause).toMatchObject({ status, message: SECRET });
    },
  );

  it("answers 502 without a strategy, and for a function of the application's own", async () => {
    const anonymous = await served(() => v2Error(401, "", SECRET));
    const custom = await served(() => v2Error(403, "", SECRET), {
      auth: () => ({ headers: { Authorization: "Bearer mine" } }),
    });

    expect((await anonymous.server.get("/sap/Orders/query")).status).toBe(502);
    expect((await custom.server.get("/sap/Orders/query")).status).toBe(502);
  });
});

describe("the service fails", () => {
  it("answers 502 for a 404 on a collection: the service is not where it was configured", async () => {
    const { server } = await served(() =>
      v2Error(404, "/IWFND/CM_MGW/004", "Resource not found for segment 'Orders'"),
    );

    const answer = await server.get("/sap/Orders/query");

    expect(answer.status).toBe(502);
    expect(answer.body).toEqual(envelope(502, "STORE_FAILED", FAILED, "Bad Gateway"));
  });

  it("answers 429 with the Retry-After of the service, in seconds, and its wait on the entry", async () => {
    const { server } = await served(() =>
      json(
        { error: { code: "", message: { lang: "en", value: "Too many requests" } } },
        { status: 429, headers: { "retry-after": "30" } },
      ),
    );

    const answer = await server.get("/sap/Orders/query");

    expect(answer.status).toBe(429);
    expect(answer.body).toEqual({
      statusCode: 429,
      message: THROTTLED,
      code: "STORE_THROTTLED",
      errors: [
        { path: "", message: THROTTLED, code: "STORE_THROTTLED", params: { retryAfter: 30 } },
      ],
      error: "Too Many Requests",
    });
    expect(answer.headers["retry-after"]).toBe("30");
    // moost-db logs 5xx answers only.
    expect(server.logs).toEqual([]);
  });

  it("turns an HTTP date of the service into seconds, and sends none it cannot read", async () => {
    const at = (value?: string) =>
      json(
        { error: { code: "", message: { lang: "en", value: "busy" } } },
        { status: 429, headers: value === undefined ? {} : { "retry-after": value } },
      );
    const replies = [
      at(new Date(Date.now() + 120_000).toUTCString()),
      at(),
      at("soon; x=1"),
      at("Wed, 21 Oct 2015 07:28:00 GMT"),
    ];
    const { server } = await served(() => replies.shift()!);

    const answers = [];
    for (let i = 0; i < 4; i++) answers.push(await server.get("/sap/Orders/query"));

    expect(answers.map((answer) => answer.status)).toEqual([429, 429, 429, 429]);
    const seconds = Number(answers[0]!.headers["retry-after"]);
    expect(seconds).toBeGreaterThan(110);
    expect(seconds).toBeLessThanOrEqual(120);
    expect(answers.slice(1).map((answer) => answer.headers["retry-after"])).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it.each([500, 503])(
    "answers 502 for a %i of the service, logged with the cause",
    async (status) => {
      const { server } = await served(() => v2Error(status, "SY/530", "ABAP dump in ZCL_ORDERS"), {
        auth: bearerAuth("tok"),
      });

      const answer = await server.get("/sap/Orders/query");

      expect(answer.status).toBe(502);
      expect(answer.body).toEqual(envelope(502, "STORE_FAILED", FAILED, "Bad Gateway"));
      const { cause } = logged(server.logs);
      expect(cause).toMatchObject({ status, code: "SY/530", message: "ABAP dump in ZCL_ORDERS" });
    },
  );

  describe.each(["v2", "v4"] as const)(
    "a service that names a wait and a request too large, on OData %s",
    (version) => {
      /** The answers of a read and of a write to a service that answers both like this. */
      const both = async (status: number, headers: Record<string, string> = {}) => {
        const refuse: ODataRoute = (call) =>
          call.method === "HEAD"
            ? text("", { headers: { "x-csrf-token": "T1" } })
            : text("<html>nginx on host-7</html>", {
                status,
                headers: { "content-type": "text/html", ...headers },
              });
        const service = servedBy(parseMetadata(SHOP_XML[version]), SHOP, refuse, {
          init: basicAuth({ user: "SVC", password: "pw" }),
        });
        const server = await serve((app) => {
          app.registerControllers(tableController(service.table("Customer"), "customers"));
        });
        server.logs.length = 0;
        const read = await server.get("/customers/query");
        const write = await server.send("/customers", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ Id: "9", Tenant: "acme" }),
        });
        return { answers: [read, write], logs: server.logs };
      };

      it("names the wait of a 503 on the entry of its 502, without a Retry-After", async () => {
        const { answers, logs } = await both(503, { "retry-after": "30" });
        for (const { status, body, headers } of answers) {
          expect(status).toBe(502);
          expect(body.code).toBe("STORE_FAILED");
          expect(body.errors).toEqual([
            { path: "", message: FAILED, code: "STORE_FAILED", params: { retryAfter: 30 } },
          ]);
          // moost-db sends the header with a 429 only.
          expect(headers).not.toHaveProperty("retry-after");
        }
        // Logged as every failure of the service, the read's and the write's.
        expect(logs.map(({ level }) => level)).toEqual(["error", "error"]);
        const without = await both(503);
        for (const { status, body } of without.answers) {
          expect(status).toBe(502);
          expect(body.errors).toEqual([{ path: "", message: FAILED, code: "STORE_FAILED" }]);
        }
      });

      it.each([413, 414, 431])(
        "answers a %i 400 NOT_SUPPORTED: send a smaller request",
        async (status) => {
          const { answers, logs } = await both(status);
          const message = "The request is too large for the data service; send a smaller one";
          for (const answer of answers) {
            expect(answer.status).toBe(400);
            expect(answer.body).toEqual({
              statusCode: 400,
              message,
              code: "NOT_SUPPORTED",
              errors: [{ path: "", message, code: "NOT_SUPPORTED" }],
              error: "Bad Request",
            });
          }
          expect(logs).toEqual([]);
        },
      );
    },
  );

  it("answers 504 for a 504 of the service's gateway", async () => {
    const { server } = await served(() => v2Error(504, "", "Gateway timeout"));

    const answer = await server.get("/sap/Orders/query");

    expect(answer.status).toBe(504);
    expect(answer.body).toEqual(envelope(504, "STORE_TIMEOUT", TIMEOUT, "Gateway Timeout"));
  });

  it("answers 502 when the service cannot be reached", async () => {
    const { server } = await served(() =>
      Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }),
    );

    const answer = await server.get("/sap/Orders/query");

    expect(answer.status).toBe(502);
    expect(answer.body).toEqual(envelope(502, "STORE_FAILED", FAILED, "Bad Gateway"));
    expect(logged(server.logs).cause).toMatchObject({ kind: "network" });
  });

  it("answers 504 when the call times out", async () => {
    const { server } = await served(
      () => new DOMException("The operation timed out", "TimeoutError"),
    );

    const answer = await server.get("/sap/Orders/query");

    expect(answer.status).toBe(504);
    expect(answer.body).toEqual(envelope(504, "STORE_TIMEOUT", TIMEOUT, "Gateway Timeout"));
  });

  it("answers 504 when the service takes longer than the timeout of the application", async () => {
    const { server, net } = await served(
      (call) =>
        new Promise<ODataReply>((resolve) => {
          call.signal!.addEventListener("abort", () => resolve(call.signal!.reason as Error));
        }),
      { timeout: 30 },
    );

    const answer = await server.get("/sap/Orders/query");

    expect(answer.status).toBe(504);
    expect(answer.body).toEqual(envelope(504, "STORE_TIMEOUT", TIMEOUT, "Gateway Timeout"));
    expect(net.calls).toHaveLength(1);
  });

  it("answers 502 for content that is no OData answer", async () => {
    const replies = [
      text("{ not json", { headers: { "content-type": "application/json" } }),
      json({ rows: [] }),
    ];
    const { server } = await served(() => replies.shift()!, { auth: bearerAuth("tok") });

    const unparseable = await server.get("/sap/Orders/query");
    const payload = await server.get("/sap/Orders/query");

    expect(unparseable.status).toBe(502);
    expect(unparseable.body).toEqual(envelope(502, "STORE_FAILED", FAILED, "Bad Gateway"));
    expect(payload.status).toBe(502);
  });

  it("answers 502 for a login page, the page named in the logged cause", async () => {
    const { server } = await served(
      () => text(LOGIN_PAGE, { headers: { "content-type": "text/html" } }),
      {
        auth: basicAuth({ user: "SVC_MOOST", password: "pw" }),
      },
    );

    const login = await server.get("/sap/Orders/query");

    expect(login.status).toBe(502);
    expect(login.body).toEqual(envelope(502, "STORE_FAILED", FAILED, "Bad Gateway"));
    expect(logged(server.logs).cause.message).toMatch(/Expected .* \("Logon"\)/);
  });

  it("maps a failure of a key read and of a read with relations alike", async () => {
    const { server } = await served((call) => {
      if (call.path.startsWith("Orders(")) return v2Error(500, "SY/530", "Dump");
      return v2Error(503, "", "Maintenance");
    });

    const one = await server.get("/sap/Orders/one/1");
    const withRelation = await server.get("/sap/Orders/query?$with=Customer");

    expect(one.status).toBe(502);
    expect(withRelation.status).toBe(502);
    expect(server.logs.map((entry) => entry.level)).toEqual(["error", "error"]);
  });

  it("reaches the db-client as a ClientError with the envelope", async () => {
    const { server } = await served(() => v2Error(503, "", "Maintenance"));

    const error = await rejection(() => server.client("/sap/Orders").query());

    expect(error).toBeInstanceOf(ClientError);
    expect((error as ClientError).status).toBe(502);
    expect((error as ClientError).body).toMatchObject({
      message: FAILED,
      statusCode: 502,
      code: "STORE_FAILED",
    });
    expect((error as ClientError).errors).toEqual([
      { path: "", message: FAILED, code: "STORE_FAILED" },
    ]);
  });
});

describe("what the caller learns about the service", () => {
  it("says nothing the service said", async () => {
    const dump = {
      error: {
        code: "SY/530",
        message: { lang: "en", value: SECRET },
        innererror: {
          application: {
            component_id: "BC-SEC",
            service_namespace: "/SAP/",
            service_id: "ZORDERS",
          },
          transactionid: "5A1B2C3D",
          errordetails: [{ code: "00/123", message: "Dump in ZCL_SECRET", severity: "error" }],
        },
      },
    };
    const { server } = await served(() => json(dump, { status: 500 }));

    const hidden = await server.get("/sap/Orders/query");

    expect(JSON.stringify(hidden.body)).not.toMatch(
      /USR02|SVC_MOOST|ZCL_SECRET|SY\/530|sap\.example|odata/,
    );
    expect(hidden.body).toEqual(envelope(502, "STORE_FAILED", FAILED, "Bad Gateway"));
  });

  it("gets the text of the code from the application's translator", async () => {
    setTranslator({ en: {}, de: { STORE_FAILED: "Der Datendienst antwortet nicht" } });
    try {
      const { server } = await served(() => v2Error(500, "SY/530", SECRET));

      const german = await server.get("/sap/Orders/query", { "accept-language": "de" });

      expect(german.body).toMatchObject({
        statusCode: 502,
        code: "STORE_FAILED",
        message: "Der Datendienst antwortet nicht",
      });
    } finally {
      setTranslator(undefined);
    }
  });

  // What moost-odata's interceptor did before, moost-db does by itself: a controller of its own
  // classes over an OData table answers alike (500 with the service's text before).
  it("is answered alike by a controller of moost-db's own classes", async () => {
    const plain = await served(() => v2Error(401, "", SECRET), { plain: true });
    const odata = await served(() => v2Error(401, "", SECRET));

    const a = await plain.server.get("/sap/Orders/query");
    const b = await odata.server.get("/sap/Orders/query");

    expect(a.status).toBe(502);
    expect(a.body).toEqual(b.body);
    expect(JSON.stringify(a.body)).not.toContain(SECRET);
    expect(logged(plain.server.logs).cause.message).toBe(SECRET);
  });

  it("leaves the answers of moost-db alone: 400 for a bad query, 404 for a missing entity", async () => {
    const { server } = await served((call) =>
      call.path.startsWith("Orders(") ? v2Error(404, "", "Not found") : v2([]),
    );

    const bad = await server.get("/sap/Orders/query?$sort=Nope");
    const missing = await server.get("/sap/Orders/one/1");

    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ code: "UNKNOWN_FIELD", errors: [{ path: "Nope" }] });
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ code: "NOT_FOUND" });
    expect(server.logs).toEqual([]);
  });
});

describe("an operation the adapter does not implement", () => {
  const message = "updateMany writes the rows a filter matches";
  const refusal = new ODataNotSupportedError("updateMany", "Shippers", message);

  it("is moost-db's 400 NOT_SUPPORTED, its one entry coded alike", () => {
    expect(refusal).toBeInstanceOf(DbError);
    expect(dbErrorToHttp(refusal).body).toMatchObject({
      statusCode: 400,
      code: "NOT_SUPPORTED",
      message,
      errors: [{ path: "", message, code: "NOT_SUPPORTED" }],
    });
  });
});

describe("writes on a read-only controller", () => {
  // A read-only controller is moost-db's readable one: it has no write routes at all, so the
  // router answers before any controller or adapter is asked.
  it("answers 404 for every write, without a call to the service", async () => {
    // Orders takes every write, but is served with ODataReadableController.
    const { server, net } = await served(() => v2One({ OrderID: 1 }));
    const orders = server.client("/sap/Orders");

    const errors = [
      await rejection(() => orders.insert({ OrderID: 1 } as never)),
      await rejection(() => orders.update({ OrderID: 1, ShipName: "x" } as never)),
      await rejection(() => orders.replace({ OrderID: 1 } as never)),
      await rejection(() => orders.remove(1 as never)),
    ];
    const plain = await server.send("/sap/Orders", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ OrderID: 1 }),
    });

    for (const error of errors) {
      expect(error).toBeInstanceOf(ClientError);
      expect((error as ClientError).status).toBe(404);
    }
    expect(plain.status).toBe(404);
    expect(plain.body).toEqual({
      statusCode: 404,
      message: "Resource Not Found",
      error: "Not Found",
    });
    expect(net.calls).toHaveLength(0);
  });
});

describe("$size, which OData cannot express", () => {
  // OData has no length comparison to translate `$size` into: the db-client cannot spell it in a
  // URL, and moost-db's core refuses it from the application's own code, neither with a call.
  it("is refused by the db-client and by the table, without a call to the service", async () => {
    const service = await served(() => v2([]));
    const { server, net } = service;
    const filter = { filter: { ShipCity: { $size: 1 } }, controls: {} } as never;

    const fromClient = await rejection(() => server.client("/sap/Orders").query(filter));
    const fromServer = await rejection(() => service.table("Order").findMany(filter));

    expect(fromClient).toBeInstanceOf(TypeError);
    expect((fromClient as Error).message).toMatch(/\$size/);
    expect(fromServer).toBeInstanceOf(DbError);
    expect((fromServer as DbError).code).toBe("INVALID_QUERY");
    expect((fromServer as DbError).errors).toMatchObject([
      { path: "ShipCity", code: "FIELD_NOT_PERMITTED" },
    ]);
    expect(net.calls).toHaveLength(0);
  });
});
