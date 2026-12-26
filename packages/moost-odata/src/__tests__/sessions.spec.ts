import type { ODataSessionOptions } from "@atscript/db-odata";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { bearerAuth, type ODataAuth } from "../index";
import {
  NORTHWIND,
  json,
  readableController,
  serve,
  served,
  stopServers,
  type ODataRoute,
} from "./helpers";

afterEach(async () => {
  vi.useRealTimers();
  await stopServers();
});

/**
 * A service that logs every caller on: an answer to a call without a session cookie sets one,
 * numbered per credential.
 */
function loggingOn(): { route: ODataRoute; logons: string[] } {
  const logons: string[] = [];
  const route: ODataRoute = (call) => {
    const headers: [string, string][] = [];
    if (!/SAP_SESSIONID=/.test(call.headers.cookie ?? "")) {
      const user = (call.headers.authorization ?? "anonymous").replace("Bearer ", "");
      logons.push(user);
      const id = `${user}-${logons.filter((name) => name === user).length}`;
      headers.push(["set-cookie", `SAP_SESSIONID=${id}; path=/; HttpOnly`]);
    }
    return json({ d: { results: [] } }, { headers });
  };
  return { route, logons };
}

/**
 * Northwind's `Orders` served by a declared controller, its space calling the service with the
 * token `tokens` gives for the request's `x-tenant` (one the server obtained itself), the space
 * keeping its sessions as `sessions` says.
 */
async function withSessions(
  options: { init?: ODataAuth; sessions?: ODataSessionOptions | false } = {},
) {
  const { route, logons } = loggingOn();
  const init =
    options.init ?? bearerAuth((request) => `tech-${request.header("x-tenant") ?? "none"}`);
  const service = served("northwind-v2.xml", NORTHWIND, route, {
    init,
    ...(options.sessions === undefined ? {} : { sessions: options.sessions }),
  });
  const server = await serve((app) =>
    app.registerControllers(readableController(service.table("Order"), "sap/Orders")),
  );
  const call = (tenant: string) => server.get("/sap/Orders/query", { "x-tenant": tenant });
  return {
    ...service,
    server,
    logons,
    call,
    cookies: () => service.net.calls.map((c) => c.headers.cookie),
  };
}

describe("sessions with the service", () => {
  it("are kept per credential: its cookies come back, another credential's never", async () => {
    const { call, cookies, logons } = await withSessions();

    await call("a");
    await call("b");
    await call("a");
    await call("b");
    await call("a");

    expect(cookies()).toEqual([
      undefined,
      undefined,
      "SAP_SESSIONID=tech-a-1",
      "SAP_SESSIONID=tech-b-1",
      "SAP_SESSIONID=tech-a-1",
    ]);
    expect(logons).toEqual(["tech-a", "tech-b"]);
  });

  it("are the caller's for a read by POST too", async () => {
    const { call, server, cookies, net } = await withSessions();
    const post = (tenant: string) =>
      server.send("/sap/Orders/query", {
        method: "POST",
        headers: { "content-type": "application/json", "x-tenant": tenant },
        body: JSON.stringify({ q: "" }),
      });

    await post("a");
    expect((await post("b")).headers["set-cookie"]).toBeUndefined();
    await call("a");
    await post("b");

    expect(cookies()).toEqual([
      undefined,
      undefined,
      "SAP_SESSIONID=tech-a-1",
      "SAP_SESSIONID=tech-b-1",
    ]);
    expect(net.calls.map((call) => call.headers.authorization)).toEqual(
      ["a", "b", "a", "b"].map((tenant) => `Bearer tech-${tenant}`),
    );
  });

  it("follow a token that rotates: a new token starts a session of its own", async () => {
    let token = "t1";
    const { server, cookies } = await withSessions({ init: bearerAuth(() => token) });

    await server.get("/sap/Orders/query");
    await server.get("/sap/Orders/query");
    token = "t2";
    await server.get("/sap/Orders/query");

    expect(cookies()).toEqual([undefined, "SAP_SESSIONID=t1-1", undefined]);
  });

  it("are not kept for calls without credentials: they stay stateless", async () => {
    const { call, cookies, logons } = await withSessions({ init: () => undefined });

    await call("a");
    await call("a");

    expect(cookies()).toEqual([undefined, undefined]);
    expect(logons).toEqual(["anonymous", "anonymous"]);
  });

  it("are not kept at all with sessions: false", async () => {
    const { call, cookies } = await withSessions({ sessions: false });

    await call("a");
    await call("a");

    expect(cookies()).toEqual([undefined, undefined]);
  });

  it("expire after ttl unused, and the longest unused is dropped beyond max", async () => {
    const now = vi.spyOn(Date, "now");
    const expiring = await withSessions({ sessions: { ttl: 60_000 } });
    now.mockReturnValue(1_000_000);
    await expiring.call("a");
    now.mockReturnValue(1_050_000);
    await expiring.call("a");
    now.mockReturnValue(1_111_000);
    await expiring.call("a");
    now.mockRestore();
    expect(expiring.cookies()).toEqual([undefined, "SAP_SESSIONID=tech-a-1", undefined]);
    expect(expiring.logons).toEqual(["tech-a", "tech-a"]);

    const bounded = await withSessions({ sessions: { max: 1 } });
    await bounded.call("a");
    await bounded.call("b");
    await bounded.call("a");
    expect(bounded.cookies()).toEqual([undefined, undefined, undefined]);
  });
});
