import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { createSession, createTransport, ODataError } from "../../transport";
import { SAP } from "./helpers";

interface Seen {
  method: string;
  url: string;
  cookie: string | undefined;
  token: string | undefined;
  body: string;
}

async function read(request: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of request) body += String(chunk);
  return body;
}

/**
 * A stand-in for SAP Gateway's session handling, reached through Node's own `fetch`: the token
 * fetch opens a session and returns a token bound to it; a write needs both.
 */
describe("transport over Node's fetch", () => {
  let server: Server;
  let baseUrl: string;
  const seen: Seen[] = [];
  const tokens = new Map<string, string>();

  beforeAll(async () => {
    server = createServer((request, response) => {
      void read(request).then((body) => {
        const cookie = request.headers.cookie;
        const token = request.headers["x-csrf-token"] as string | undefined;
        seen.push({ method: request.method!, url: request.url!, cookie, token, body });
        const sid = /SAP_SESSIONID_GWD_100=([^;]+)/.exec(cookie ?? "")?.[1];

        // A service that sends calls without a session to a login page, as SSO does.
        if (request.url!.includes("/Moved")) {
          response.writeHead(302, { location: "/login" });
          response.end();
        } else if (request.url === "/login") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end('{"d":{"results":[]}}');
        } else if (token === "fetch") {
          const id = sid ?? `s${tokens.size + 1}`;
          tokens.set(id, `token-of-${id}`);
          response.writeHead(200, {
            "x-csrf-token": tokens.get(id),
            "set-cookie": [
              `SAP_SESSIONID_GWD_100=${id}; path=/; HttpOnly`,
              "sap-usercontext=sap-client=100; path=/",
            ],
          });
          response.end();
        } else if (request.method === "GET") {
          response.writeHead(200, { "content-type": "application/json", etag: 'W/"1"' });
          response.end('{"d":{"results":[]}}');
        } else if (sid && tokens.get(sid) === token) {
          response.writeHead(204, {
            "sap-message": '{"code":"Z/1","message":"Saved","severity":"success"}',
          });
          response.end();
        } else {
          response.writeHead(403, { "x-csrf-token": "Required", "content-type": "text/plain" });
          response.end("CSRF token validation failed");
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/sap/opu/odata/sap/ZSALES_SRV/`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("keeps a session per end user: HEAD token fetch, cookies replayed, MERGE as a verb", async () => {
    const transport = createTransport({ baseUrl, version: "v2", dialect: SAP });
    const alice = createSession();
    const bob = createSession();

    const merged = await transport.send(
      { method: "MERGE", path: "Orders('1')", body: { Note: "ä" } },
      { session: alice },
    );
    await transport.send({ method: "DELETE", path: "Orders('2')" }, { session: bob });
    const page = await transport.send(
      { method: "GET", path: "Orders", query: [["$filter", "Name eq 'A B'"]] },
      { session: alice },
    );

    expect(merged.status).toBe(204);
    expect(merged.messages).toEqual([{ code: "Z/1", message: "Saved", severity: "success" }]);
    expect(page.body).toEqual({ d: { results: [] } });
    expect(page.headers.etag).toBe('W/"1"');
    expect(seen).toEqual([
      {
        method: "HEAD",
        url: "/sap/opu/odata/sap/ZSALES_SRV/",
        cookie: undefined,
        token: "fetch",
        body: "",
      },
      {
        method: "MERGE",
        url: "/sap/opu/odata/sap/ZSALES_SRV/Orders('1')",
        cookie: "SAP_SESSIONID_GWD_100=s1; sap-usercontext=sap-client=100",
        token: "token-of-s1",
        body: '{"Note":"ä"}',
      },
      {
        method: "HEAD",
        url: "/sap/opu/odata/sap/ZSALES_SRV/",
        cookie: undefined,
        token: "fetch",
        body: "",
      },
      {
        method: "DELETE",
        url: "/sap/opu/odata/sap/ZSALES_SRV/Orders('2')",
        cookie: "SAP_SESSIONID_GWD_100=s2; sap-usercontext=sap-client=100",
        token: "token-of-s2",
        body: "",
      },
      {
        method: "GET",
        // `fetch` itself writes a quote in a query as %27 (WHATWG URL); everything else arrives
        // as the transport wrote it.
        url: "/sap/opu/odata/sap/ZSALES_SRV/Orders?$filter=Name%20eq%20%27A%20B%27",
        cookie: "SAP_SESSIONID_GWD_100=s1; sap-usercontext=sap-client=100",
        token: undefined,
        body: "",
      },
    ]);
    const origin = new URL(baseUrl).origin;
    expect(alice.cookies[origin]!.SAP_SESSIONID_GWD_100).toBe("s1");
    expect(bob.cookies[origin]!.SAP_SESSIONID_GWD_100).toBe("s2");
  });

  it("a token without its session cookie is refused: the reason the store exists", async () => {
    const transport = createTransport({ baseUrl, version: "v2", dialect: SAP });
    const session = createSession();
    await transport.send({ method: "DELETE", path: "Orders('1')" }, { session });
    session.cookies = {};
    seen.length = 0;

    // The cached token no longer matches a session; the retry fetches a new pair and succeeds.
    await transport.send({ method: "DELETE", path: "Orders('1')" }, { session });
    expect(seen.map((call) => call.method)).toEqual(["DELETE", "HEAD", "DELETE"]);
  });

  it("does not follow a redirect of a write, which fetch would repeat as a GET; a read follows it", async () => {
    const transport = createTransport({ baseUrl, version: "v2", dialect: SAP, csrf: false });
    seen.length = 0;
    const error = await transport
      .send({ method: "POST", path: "Moved", body: { Name: "x" } })
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ODataError);
    expect(error).toMatchObject({ kind: "unexpected-content", status: 302 });
    expect(seen.map((call) => `${call.method} ${call.url}`)).toEqual([
      "POST /sap/opu/odata/sap/ZSALES_SRV/Moved",
    ]);

    seen.length = 0;
    const read = await transport.send({ method: "GET", path: "Moved" });
    expect(read.body).toEqual({ d: { results: [] } });
    expect(seen.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET /sap/opu/odata/sap/ZSALES_SRV/Moved",
      "GET /login",
    ]);
  });

  it("reports a refused connection as a network error", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));

    const transport = createTransport({
      baseUrl: `http://127.0.0.1:${port}/x`,
      version: "v2",
      dialect: SAP,
    });
    const error = await transport
      .send({ method: "GET", path: "Orders" })
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ODataError);
    expect((error as ODataError).kind).toBe("network");
    expect((error as ODataError).message).toContain("ECONNREFUSED");
  });
});
