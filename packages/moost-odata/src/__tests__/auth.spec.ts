import { setTimeout as delay } from "node:timers/promises";

import { createSession } from "@atscript/odata";
import { createEventContext, defineEventKind, slot } from "@wooksjs/event-core";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  basicAuth,
  bearerAuth,
  callTimeout,
  combineAuth,
  currentIncomingRequest,
  staticHeaders,
  type ODataAuth,
} from "../index";
import {
  NORTHWIND,
  gate,
  readableController,
  serve,
  served as servedBy,
  stopServers,
  v2,
  type ODataCall,
  type ODataRoute,
} from "./helpers";

afterEach(stopServers);

const ROW = { OrderID: 10248, CustomerID: "VINET" };

/** Northwind's `Orders` and `Customers` served by declared controllers, the space's `init` being `auth`. */
async function served(auth: ODataAuth | undefined, route: ODataRoute = () => v2([ROW])) {
  const service = servedBy("northwind-v2.xml", NORTHWIND, route, auth ? { init: auth } : {});
  const server = await serve((app) =>
    app.registerControllers(
      readableController(service.table("Order"), "sap/Orders"),
      readableController(service.table("Customer"), "sap/Customers"),
    ),
  );
  return { ...service, server };
}

describe("credentials of a technical user", () => {
  it("authenticates every OData call with HTTP Basic, whatever the caller sent", async () => {
    const { server, net } = await served(basicAuth({ user: "SVC_MOOST", password: "s3cr:et ü" }));

    await server.get("/sap/Orders/query", { authorization: "Bearer of-the-caller", cookie: "a=1" });

    const expected = `Basic ${Buffer.from("SVC_MOOST:s3cr:et ü", "utf8").toString("base64")}`;
    expect(net.calls).toHaveLength(1);
    expect(net.calls[0]!.headers.authorization).toBe(expected);
    expect(net.calls[0]!.headers.cookie).toBeUndefined();
  });

  it("refuses a Basic user name that cannot be encoded", () => {
    expect(() => basicAuth({ user: "a:b", password: "x" })).toThrow(/cannot contain ":"/);
    expect(() => basicAuth({ user: "", password: "x" })).toThrow(/must not be empty/);
  });

  it("sends a fixed bearer token", async () => {
    const { server, net } = await served(bearerAuth("tok-1"));

    await server.get("/sap/Orders/query");

    expect(net.calls[0]!.headers.authorization).toBe("Bearer tok-1");
  });

  it("asks a token function at every table operation, in the request it is for", async () => {
    const asked: (string | undefined)[] = [];
    let issued = 0;
    const { server, net } = await served(
      bearerAuth(async (request) => {
        asked.push(request.header("X-Tenant"));
        await delay(1);
        return `tok-${++issued}`;
      }),
    );

    await server.get("/sap/Orders/query", { "x-tenant": "t1" });
    await server.get("/sap/Orders/one/10248", { "x-tenant": "t2" });

    expect(asked).toEqual(["t1", "t2"]);
    expect(net.calls.map((call) => call.headers.authorization)).toEqual([
      "Bearer tok-1",
      "Bearer tok-2",
    ]);
  });

  it("fails the request without a call when there is no token", async () => {
    expect(() => bearerAuth("")).toThrow(/no token/);
    const { server, net } = await served(bearerAuth(() => ""));

    const answer = await server.get("/sap/Orders/query");

    expect(answer.status).toBe(500);
    expect(net.calls).toHaveLength(0);
  });
});

describe("the end user's own credentials", () => {
  it("never reach the service: the server sends only the credentials it was given", async () => {
    const { server, net } = await served(basicAuth({ user: "u", password: "p" }), () =>
      v2([{ ...ROW, Customer: null }]),
    );

    await server.get("/sap/Orders/query?$with=Customer", {
      authorization: "Bearer anna",
      cookie: "MYSAPSSO2=abc; SAP_SESSIONID_X=1",
      "accept-language": "de",
    });

    expect(net.paths()).toEqual(["Orders?$top=1000&$expand=Customer"]);
    const [call] = net.calls;
    expect(call!.headers.authorization).toBe("Basic dTpw");
    expect(call!.headers.cookie).toBeUndefined();
    expect(call!.headers["accept-language"]).toBeUndefined();
  });
});

describe("combining strategies", () => {
  it("adds static headers to a technical user's credentials", async () => {
    const { server, net } = await served(
      combineAuth(bearerAuth("tech"), staticHeaders({ "x-api-key": "k1", "sap-language": "EN" })),
    );

    await server.get("/sap/Orders/query", { authorization: "Bearer anna" });

    expect(net.calls[0]!.headers).toMatchObject({
      authorization: "Bearer tech",
      "x-api-key": "k1",
      "sap-language": "EN",
    });
  });

  it("lets a later part replace a header of an earlier one, in any case", async () => {
    const auth = combineAuth(
      staticHeaders({ authorization: "Basic fallback", "X-Flag": "a" }),
      () => ({ headers: { Authorization: "Bearer later" } }),
      async () => undefined,
    );

    expect(await auth()).toEqual({ headers: { Authorization: "Bearer later", "X-Flag": "a" } });
  });

  it("merges sessions, read options, limits and signals", async () => {
    const session = createSession();
    const first = new AbortController();
    const second = new AbortController();
    const auth = combineAuth(
      () => ({ signal: first.signal, read: { selectUnits: false }, maxPages: 5 }),
      () => ({ session }),
      () => ({ signal: second.signal, read: { selectUnits: true } }),
    );

    const init = (await auth())!;

    expect(init.session).toBe(session);
    expect(init.maxPages).toBe(5);
    expect(init.read).toEqual({ selectUnits: true });
    expect(init.signal!.aborted).toBe(false);
    second.abort();
    expect(init.signal!.aborted).toBe(true);
  });

  it("answers nothing when no part has anything to say", async () => {
    expect(await combineAuth()()).toBeUndefined();
    expect(
      await combineAuth(
        async () => undefined,
        () => undefined,
      )(),
    ).toBeUndefined();
  });

  it("accepts a function of the application as the whole strategy", async () => {
    const { server, net } = await served(() => {
      const request = currentIncomingRequest();
      return { headers: { "x-on-behalf-of": request.header("x-user") ?? "nobody" } };
    });

    await server.get("/sap/Orders/query", { "x-user": "anna" });

    expect(net.calls[0]!.headers["x-on-behalf-of"]).toBe("anna");
    expect(net.calls[0]!.headers.authorization).toBeUndefined();
  });

  it("calls the service anonymously without a strategy", async () => {
    const { server, net } = await served(undefined);

    await server.get("/sap/Orders/query", { authorization: "Bearer anna", cookie: "a=1" });

    expect(net.calls[0]!.headers.authorization).toBeUndefined();
    expect(net.calls[0]!.headers.cookie).toBeUndefined();
  });

  it("limits a table operation with callTimeout", async () => {
    expect(() => callTimeout(0)).toThrow(/positive number/);
    const init = await callTimeout(5)();
    expect(init!.signal!.aborted).toBe(false);
    await delay(20);
    expect(init!.signal!.aborted).toBe(true);
  });
});

describe("the request a call is made for", () => {
  it("reads headers and cookies of the current request", async () => {
    const seen: unknown[] = [];
    const { server } = await served(() => {
      const request = currentIncomingRequest();
      seen.push([
        request.header("X-Tenant"),
        request.cookie("sid"),
        request.cookie("SID"),
        request.cookie("quoted"),
        request.cookie("missing"),
        request.event !== undefined,
      ]);
      return undefined;
    });

    await server.get("/sap/Orders/query", {
      "x-tenant": "t1",
      cookie: 'other=1; sid=a%20b; quoted="q"',
    });

    // Wooks' `useCookies`: names are case-sensitive, a quoted value keeps its quotes.
    expect(seen).toEqual([["t1", "a b", undefined, '"q"', undefined, true]]);
  });

  it("has no request outside an HTTP event, where a technical user still works", async () => {
    const technical = await served(basicAuth({ user: "u", password: "p" }));
    await technical.table("Order").findMany({ filter: {}, controls: {} } as never);

    expect(currentIncomingRequest()).toMatchObject({ headers: {}, event: undefined });
    expect(currentIncomingRequest().cookie("sid")).toBeUndefined();
    expect(technical.net.calls[0]!.headers.authorization).toBe("Basic dTpw");
  });

  it("has no request inside an event of another kind (a job, a CLI command)", () => {
    const job = defineEventKind("job", { name: slot<string>() });
    const request = createEventContext({ logger: console }, job, { name: "nightly" }, () =>
      currentIncomingRequest(),
    );

    expect(request).toMatchObject({ headers: {}, event: undefined });
    expect(request.header("x-tenant")).toBeUndefined();
    expect(request.cookie("sid")).toBeUndefined();
  });
});

describe("overlapping requests", () => {
  it("never mix the credentials of two requests held open at the same time", async () => {
    const arrived: ODataCall[] = [];
    const both = gate();
    // A token the server obtained itself for each of its tenants, never the caller's.
    const tokens: Record<string, string> = { a: "token-a", b: "token-b" };
    const { server, net } = await served(
      bearerAuth((request) => tokens[request.header("x-tenant") ?? ""] ?? ""),
      async (call) => {
        // Hold the call of each request until both requests are inside the service.
        arrived.push(call);
        if (arrived.length === 2) both.open();
        await both.promise;
        const token = call.headers.authorization;
        return v2([
          {
            OrderID: 1,
            CustomerID: "VINET",
            ShipName: token,
            Customer: { CustomerID: "VINET", CompanyName: token },
          },
        ]);
      },
    );

    const [a, b] = await Promise.all([
      server.get("/sap/Orders/query?$with=Customer", { "x-tenant": "a" }),
      server.get("/sap/Orders/query?$with=Customer", { "x-tenant": "b" }),
    ]);

    expect(a.body).toEqual([
      {
        OrderID: 1,
        CustomerID: "VINET",
        ShipName: "Bearer token-a",
        Customer: { CustomerID: "VINET", CompanyName: "Bearer token-a" },
      },
    ]);
    expect(b.body).toEqual([
      {
        OrderID: 1,
        CustomerID: "VINET",
        ShipName: "Bearer token-b",
        Customer: { CustomerID: "VINET", CompanyName: "Bearer token-b" },
      },
    ]);
    expect(net.calls).toHaveLength(2);
  });

  it("keep their own request through asynchronous strategies and slow answers", async () => {
    const users = Array.from({ length: 24 }, (_, index) => `user-${index}`);
    const { server, net } = await served(
      combineAuth(
        async () => {
          // The request is read after other requests had their turn.
          await delay(Math.random() * 10);
          return { headers: { "x-user": currentIncomingRequest().header("x-user") ?? "nobody" } };
        },
        bearerAuth(async (request) => {
          await delay(Math.random() * 10);
          return `token-of-${request.header("x-user")}`;
        }),
      ),
      async (call) => {
        await delay(Math.random() * 10);
        return v2([
          { OrderID: 1, ShipName: `${call.headers["x-user"]}|${call.headers.authorization}` },
        ]);
      },
    );

    const answers = await Promise.all(
      users.map((user) => server.get("/sap/Orders/query", { "x-user": user })),
    );

    expect(answers.map((answer) => answer.body[0].ShipName)).toEqual(
      users.map((user) => `${user}|Bearer token-of-${user}`),
    );
    expect(net.calls).toHaveLength(users.length);
  });
});
