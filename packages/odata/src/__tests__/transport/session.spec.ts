import { describe, expect, it } from "vite-plus/test";

import type { ODataRequest } from "../../protocol";
import { createSession, createTransport } from "../../transport";
import { empty, json, ROOT, SAP, scriptedFetch, tokenReply, tokenRequired, v2 } from "./helpers";

const READ: ODataRequest = { method: "GET", path: "Orders" };
const DELETE: ODataRequest = { method: "DELETE", path: "Orders('1')" };

function setCookies(...cookies: string[]): [string, string][] {
  return cookies.map((cookie) => ["set-cookie", cookie]);
}

describe("session cookies", () => {
  it("createSession returns an empty, independent, plain object", () => {
    const a = createSession();
    const b = createSession();
    expect(a).toEqual({ cookies: {}, csrf: {} });
    expect(a).not.toBe(b);
    expect(a.cookies).not.toBe(b.cookies);
  });

  it("captures the cookies of the token fetch and sends them with the write", async () => {
    const session = createSession();
    const net = scriptedFetch(
      tokenReply(
        "TOKEN-1",
        setCookies(
          "SAP_SESSIONID_GWD_100=abc123%3d; path=/; secure; HttpOnly",
          "sap-usercontext=sap-client=100; path=/",
        ),
      ),
      empty(204),
    );
    await v2(net.fetch, { session }).send(DELETE);

    expect(net.calls[0]!.headers.cookie).toBeUndefined();
    expect(net.calls[1]!.rawHeaders.Cookie).toBe(
      "SAP_SESSIONID_GWD_100=abc123%3d; sap-usercontext=sap-client=100",
    );
    expect(net.calls[1]!.headers["x-csrf-token"]).toBe("TOKEN-1");
    expect(session.cookies).toEqual({
      "": { SAP_SESSIONID_GWD_100: "abc123%3d", "sap-usercontext": "sap-client=100" },
    });
  });

  it("captures cookies from reads and from error responses, and replaces changed values", async () => {
    const session = createSession();
    const net = scriptedFetch(
      json({ d: {} }, { headers: setCookies("sid=1; Path=/") }),
      new Response("gone", { status: 404, headers: setCookies("sid=2; Path=/", "lb=node7") }),
      json({ d: {} }),
    );
    const transport = v2(net.fetch, { session });
    await transport.send(READ);
    await transport.send(READ).catch(() => undefined);
    await transport.send(READ);
    expect(net.calls.map((call) => call.headers.cookie)).toEqual([
      undefined,
      "sid=1",
      "sid=2; lb=node7",
    ]);
  });

  it("sends the cookies set by a rejected write with its retry", async () => {
    const net = scriptedFetch(
      tokenReply("STALE", setCookies("sid=old")),
      (() => {
        const response = tokenRequired();
        response.headers.append("set-cookie", "sid=new; Path=/");
        return response;
      })(),
      tokenReply("FRESH"),
      empty(204),
    );
    await v2(net.fetch, { session: createSession() }).send(DELETE);
    expect(net.calls.map((call) => call.headers.cookie)).toEqual([
      undefined,
      "sid=old",
      "sid=new",
      "sid=new",
    ]);
  });

  it("removes a cookie the service expires", async () => {
    const session = createSession();
    const net = scriptedFetch(
      json({}, { headers: setCookies("a=1", "b=2", "c=3") }),
      json(
        {},
        {
          headers: setCookies(
            "a=; Max-Age=0",
            "b=deleted; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/",
            "c=4; Expires=Fri, 01 Jan 2100 00:00:00 GMT",
          ),
        },
      ),
      json({}),
      json({}, { headers: setCookies("c=; Max-Age=-1") }),
    );
    const transport = v2(net.fetch, { session });
    await transport.send(READ);
    await transport.send(READ);
    await transport.send(READ);
    expect(net.calls[2]!.headers.cookie).toBe("c=4");
    await transport.send(READ);
    expect(session.cookies).toEqual({});
  });

  it("keeps two sessions apart on one transport", async () => {
    const alice = createSession();
    const bob = createSession();
    const net = scriptedFetch(
      tokenReply("TOKEN-A", setCookies("SAP_SESSIONID_GWD_100=alice")),
      empty(204),
      tokenReply("TOKEN-B", setCookies("SAP_SESSIONID_GWD_100=bob")),
      empty(204),
      empty(204),
      json({ d: {} }),
    );
    const transport = v2(net.fetch);
    await transport.send(DELETE, { session: alice });
    await transport.send(DELETE, { session: bob });
    await transport.send(DELETE, { session: alice });
    await transport.send(READ, { session: bob });

    expect(
      net.calls.map((call) => [call.method, call.headers.cookie, call.headers["x-csrf-token"]]),
    ).toEqual([
      ["HEAD", undefined, "fetch"],
      ["DELETE", "SAP_SESSIONID_GWD_100=alice", "TOKEN-A"],
      ["HEAD", undefined, "fetch"],
      ["DELETE", "SAP_SESSIONID_GWD_100=bob", "TOKEN-B"],
      ["DELETE", "SAP_SESSIONID_GWD_100=alice", "TOKEN-A"],
      ["GET", "SAP_SESSIONID_GWD_100=bob", undefined],
    ]);
    expect(alice.cookies[""]).toEqual({ SAP_SESSIONID_GWD_100: "alice" });
    expect(bob.cookies[""]).toEqual({ SAP_SESSIONID_GWD_100: "bob" });
    expect(alice.csrf[ROOT]!.token).toBe("TOKEN-A");
    expect(bob.csrf[ROOT]!.token).toBe("TOKEN-B");
  });

  it("keeps the sessions of two transports apart", async () => {
    const first = scriptedFetch(json({}, { headers: setCookies("sid=first") }), json({}));
    const second = scriptedFetch(json({}), json({}));
    const a = v2(first.fetch, { session: createSession() });
    const b = v2(second.fetch, { session: createSession() });
    await a.send(READ);
    await b.send(READ);
    await a.send(READ);
    await b.send(READ);
    expect(first.calls[1]!.headers.cookie).toBe("sid=first");
    expect(second.calls.map((call) => call.headers.cookie)).toEqual([undefined, undefined]);
  });

  describe("without a supplied session", () => {
    const sessionCookie = setCookies("SAP_SESSIONID_GWD_100=alice; path=/; HttpOnly");

    it("never sends a Cookie header, whatever responses set", async () => {
      const net = scriptedFetch(
        json({ d: {} }, { headers: sessionCookie }),
        json({ d: {} }),
        tokenReply("T1", sessionCookie),
        empty(204, sessionCookie),
        empty(204),
        json({ d: {} }),
      );
      const transport = v2(net.fetch, { headers: { Authorization: "Basic dGVjaDpwdw==" } });
      await transport.send(READ);
      await transport.send(READ);
      await transport.send(DELETE);
      await transport.send(DELETE);
      await transport.send(READ);
      expect(net.calls.map((call) => call.method)).toEqual([
        "GET",
        "GET",
        "HEAD",
        "DELETE",
        "DELETE",
        "GET",
      ]);
      expect(net.calls.every((call) => !("cookie" in call.headers))).toBe(true);
    });

    it("never sends one with a headers hook either, and still passes the caller's own", async () => {
      const users = ["alice", "bob", "bob"];
      const net = scriptedFetch(
        json({ d: {} }, { headers: sessionCookie }),
        tokenReply("T-BOB", sessionCookie),
        empty(204),
      );
      const transport = v2(net.fetch, {
        headers: () => ({ Authorization: `Bearer ${users.shift()}` }),
      });
      await transport.send(READ);
      await transport.send(DELETE, { headers: { Cookie: "own=1" } });
      expect(net.calls.map((call) => [call.headers.authorization, call.headers.cookie])).toEqual([
        ["Bearer alice", undefined],
        ["Bearer bob", "own=1"],
        ["Bearer bob", "own=1"],
      ]);
    });

    it("a session of the transport options turns cookies on", async () => {
      const session = createSession();
      const net = scriptedFetch(
        json({ d: {} }, { headers: sessionCookie }),
        json({ d: {} }),
        tokenReply("T1"),
        empty(204),
      );
      const transport = v2(net.fetch, { session });
      await transport.send(READ);
      await transport.send(READ);
      await transport.send(DELETE);
      expect(net.calls.map((call) => call.headers.cookie)).toEqual([
        undefined,
        "SAP_SESSIONID_GWD_100=alice",
        "SAP_SESSIONID_GWD_100=alice",
        "SAP_SESSIONID_GWD_100=alice",
      ]);
      expect(session.cookies).toEqual({ "": { SAP_SESSIONID_GWD_100: "alice" } });
    });

    it("a session of the call turns cookies on for that call only", async () => {
      const session = createSession();
      const net = scriptedFetch(
        json({ d: {} }, { headers: sessionCookie }),
        json({ d: {} }),
        json({ d: {} }),
      );
      const transport = v2(net.fetch);
      await transport.send(READ, { session });
      await transport.send(READ);
      await transport.send(READ, { session });
      expect(net.calls.map((call) => call.headers.cookie)).toEqual([
        undefined,
        undefined,
        "SAP_SESSIONID_GWD_100=alice",
      ]);
    });
  });

  it("a session shared by two services keeps cookies per origin and tokens per service", async () => {
    const session = createSession();
    const net = scriptedFetch(
      tokenReply("TOKEN-SALES", setCookies("sid=gw")),
      empty(204),
      tokenReply("TOKEN-HR"),
      empty(204),
      tokenReply("TOKEN-OTHER", setCookies("sid=other")),
      empty(204),
    );
    const base = { version: "v2" as const, dialect: SAP, fetch: net.fetch, session };
    const sales = createTransport({ ...base, baseUrl: "https://gw.example.com/odata/SALES" });
    const hr = createTransport({ ...base, baseUrl: "https://GW.example.com/odata/HR/" });
    const other = createTransport({ ...base, baseUrl: "https://other.example.com/odata/X" });
    await sales.send(DELETE);
    await hr.send(DELETE);
    await other.send(DELETE);

    expect(net.calls.map((call) => [call.headers.cookie, call.headers["x-csrf-token"]])).toEqual([
      [undefined, "fetch"],
      ["sid=gw", "TOKEN-SALES"],
      ["sid=gw", "fetch"],
      ["sid=gw", "TOKEN-HR"],
      [undefined, "fetch"],
      ["sid=other", "TOKEN-OTHER"],
    ]);
    expect(session.cookies).toEqual({
      "https://gw.example.com": { sid: "gw" },
      "https://other.example.com": { sid: "other" },
    });
    expect(Object.keys(session.csrf)).toEqual([
      "https://gw.example.com/odata/SALES",
      "https://GW.example.com/odata/HR",
      "https://other.example.com/odata/X",
    ]);
  });

  it("adds stored cookies to the caller's own, the caller's winning by name", async () => {
    const net = scriptedFetch(
      json({}, { headers: setCookies("sid=stored", "lb=node7") }),
      json({}),
      json({}),
    );
    const transport = v2(net.fetch, {
      session: createSession(),
      headers: { cookie: "sid=forwarded; theme=dark" },
    });
    await transport.send(READ);
    await transport.send(READ);
    await transport.send(READ, { headers: { Cookie: "lb=mine;" } });
    expect(net.calls[0]!.rawHeaders.cookie).toBe("sid=forwarded; theme=dark");
    expect(net.calls[1]!.rawHeaders).toMatchObject({
      Cookie: "sid=forwarded; theme=dark; lb=node7",
    });
    expect("cookie" in net.calls[1]!.rawHeaders).toBe(false);
    expect(net.calls[2]!.headers.cookie).toBe("lb=mine; sid=stored");
  });

  it("splits a combined set-cookie header where fetch offers no list", async () => {
    const session = createSession();
    const headers = {
      get: (name: string) =>
        name.toLowerCase() === "set-cookie"
          ? "a=1; Expires=Fri, 01 Jan 2100 00:00:00 GMT; Path=/, b=2; HttpOnly,c=3"
          : null,
      forEach: () => undefined,
    } as unknown as Headers;
    const response = { status: 200, statusText: "OK", headers, text: async () => "" } as Response;
    const net = scriptedFetch(response, json({}));
    const transport = v2(net.fetch, { session });
    await transport.send(READ);
    await transport.send(READ);
    expect(net.calls[1]!.headers.cookie).toBe("a=1; b=2; c=3");
  });

  it("ignores a set-cookie line without a name", async () => {
    const session = createSession();
    const net = scriptedFetch(json({}, { headers: setCookies("=x", "novalue", "ok=1") }));
    await v2(net.fetch, { session }).send(READ);
    expect(session.cookies).toEqual({ "": { ok: "1" } });
  });

  it("has no side effects while the store stays empty (a browser)", async () => {
    const session = createSession();
    const net = scriptedFetch(json({}), tokenReply("T"), empty(204), json({}));
    const transport = v2(net.fetch, { session });
    await transport.send(READ);
    await transport.send(DELETE);
    await transport.send(READ, { headers: { cookie: "own=1" } });

    expect(session.cookies).toEqual({});
    expect(net.calls.slice(0, 3).every((call) => !("cookie" in call.headers))).toBe(true);
    expect(net.calls[3]!.rawHeaders.cookie).toBe("own=1");
  });
});
