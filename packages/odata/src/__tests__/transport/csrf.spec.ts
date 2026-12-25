import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ODataRequest } from "../../protocol";
import { createSession, DEFAULT_CSRF_TTL, ODataError } from "../../transport";
import {
  empty,
  json,
  ROOT,
  scriptedFetch,
  STANDARD,
  text,
  tokenReply,
  tokenRequired,
  v2,
  v4,
} from "./helpers";

const DELETE: ODataRequest = { method: "DELETE", path: "Orders('1')" };
const CREATE: ODataRequest = { method: "POST", path: "Orders", body: { Customer: "ACME" } };

async function failure(promise: Promise<unknown>): Promise<ODataError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ODataError);
  return error as ODataError;
}

describe("CSRF token", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is on unless switched off, and the transport says so with its session", () => {
    const session = createSession();
    const fetch = scriptedFetch().fetch;
    expect(v2(fetch)).toMatchObject({ csrf: true });
    expect(v2(fetch)).not.toHaveProperty("session");
    expect(v2(fetch, { csrf: false, session })).toMatchObject({ csrf: false, session });
  });

  it("is fetched with HEAD on the service root and attached to the write", async () => {
    const net = scriptedFetch(
      tokenReply("TOKEN-1"),
      json({ d: { OrderID: "1" } }, { status: 201 }),
    );
    const transport = v2(net.fetch, { query: { "sap-client": "100" } });
    const response = await transport.send(CREATE);

    expect(net.log()).toEqual([
      `HEAD ${ROOT}/?sap-client=100`,
      `POST ${ROOT}/Orders?sap-client=100`,
    ]);
    expect(net.calls[0]!.rawHeaders).toEqual({ "X-CSRF-Token": "fetch" });
    expect(net.calls[0]!.body).toBeUndefined();
    expect(net.calls[1]!.rawHeaders).toEqual({
      Accept: "application/json",
      DataServiceVersion: "2.0",
      MaxDataServiceVersion: "2.0",
      "X-CSRF-Token": "TOKEN-1",
      "Content-Type": "application/json",
    });
    expect(response.status).toBe(201);
    net.done();
  });

  it("is not fetched for GET and HEAD", async () => {
    const net = scriptedFetch(json({ d: {} }), empty(200));
    const transport = v2(net.fetch);
    await transport.send({ method: "GET", path: "Orders" });
    await transport.send({ method: "HEAD", path: "Orders" });
    expect(net.log()).toEqual([`GET ${ROOT}/Orders`, `HEAD ${ROOT}/Orders`]);
    expect(net.calls[0]!.headers["x-csrf-token"]).toBeUndefined();
  });

  it("is required for every unsafe method", async () => {
    for (const method of ["POST", "PUT", "PATCH", "MERGE", "DELETE"] as const) {
      const net = scriptedFetch(tokenReply("T"), empty(204));
      await v2(net.fetch).send({ method, path: "Orders('1')" });
      expect(net.calls.map((call) => call.method)).toEqual(["HEAD", method]);
      expect(net.calls[1]!.headers["x-csrf-token"]).toBe("T");
    }
  });

  it("is reused while it is younger than the TTL", async () => {
    const net = scriptedFetch(tokenReply("TOKEN-1"), empty(204), empty(204), empty(204));
    const transport = v2(net.fetch);
    await transport.send(DELETE);
    vi.advanceTimersByTime(DEFAULT_CSRF_TTL - 1);
    await transport.send(DELETE);
    await transport.send(CREATE);
    expect(net.calls.map((call) => call.method)).toEqual(["HEAD", "DELETE", "DELETE", "POST"]);
    expect(net.calls.slice(1).map((call) => call.headers["x-csrf-token"])).toEqual([
      "TOKEN-1",
      "TOKEN-1",
      "TOKEN-1",
    ]);
    net.done();
  });

  it("is fetched again once the TTL has passed (15 minutes by default)", async () => {
    expect(DEFAULT_CSRF_TTL).toBe(900_000);
    const net = scriptedFetch(tokenReply("TOKEN-1"), empty(204), tokenReply("TOKEN-2"), empty(204));
    const transport = v2(net.fetch);
    await transport.send(DELETE);
    vi.advanceTimersByTime(DEFAULT_CSRF_TTL);
    await transport.send(DELETE);
    expect(net.calls.map((call) => call.method)).toEqual(["HEAD", "DELETE", "HEAD", "DELETE"]);
    expect(net.calls[3]!.headers["x-csrf-token"]).toBe("TOKEN-2");
  });

  it("honours a configured TTL", async () => {
    const net = scriptedFetch(tokenReply("A"), empty(204), empty(204), tokenReply("B"), empty(204));
    const transport = v2(net.fetch, { csrf: { ttl: 1000 } });
    await transport.send(DELETE);
    vi.advanceTimersByTime(999);
    await transport.send(DELETE);
    vi.advanceTimersByTime(1);
    await transport.send(DELETE);
    expect(net.calls.map((call) => call.method)).toEqual([
      "HEAD",
      "DELETE",
      "DELETE",
      "HEAD",
      "DELETE",
    ]);
  });

  it("keeps the token and its fetch time in the session", async () => {
    const session = createSession();
    const net = scriptedFetch(tokenReply("TOKEN-1"), empty(204));
    await v2(net.fetch, { session }).send(DELETE);
    expect(session.csrf).toEqual({
      [ROOT]: { token: "TOKEN-1", fetchedAt: Date.parse("2026-01-01T00:00:00Z") },
    });
    expect(JSON.parse(JSON.stringify(session))).toEqual(session);
  });

  it("can be switched off", async () => {
    const net = scriptedFetch(empty(204));
    await v2(net.fetch, { csrf: false }).send(DELETE);
    expect(net.log()).toEqual([`DELETE ${ROOT}/Orders('1')`]);
    expect(net.calls[0]!.headers["x-csrf-token"]).toBeUndefined();
  });

  describe("when the service rejects the token", () => {
    it("fetches a fresh one and retries the request once", async () => {
      const net = scriptedFetch(
        tokenReply("STALE"),
        tokenRequired(),
        tokenReply("FRESH"),
        json({ d: { OrderID: "1" } }, { status: 201 }),
      );
      const session = createSession();
      const response = await v2(net.fetch, { session }).send(CREATE, {
        headers: { "X-Trace": "t1" },
      });

      expect(net.calls.map((call) => call.method)).toEqual(["HEAD", "POST", "HEAD", "POST"]);
      expect(net.calls[1]!.headers["x-csrf-token"]).toBe("STALE");
      expect(net.calls[3]!.headers["x-csrf-token"]).toBe("FRESH");
      expect(net.calls[3]!.body).toBe('{"Customer":"ACME"}');
      expect(net.calls[3]!.headers["x-trace"]).toBe("t1");
      expect(response.status).toBe(201);
      expect(session.csrf[ROOT]!.token).toBe("FRESH");
      net.done();
    });

    it("recognises the demand in any letter case", async () => {
      for (const value of ["Required", "required", "REQUIRED"]) {
        const net = scriptedFetch(
          tokenReply("STALE"),
          empty(403, { "X-CSRF-Token": value }),
          tokenReply("FRESH"),
          empty(204),
        );
        await v2(net.fetch).send(DELETE);
        expect(net.calls).toHaveLength(4);
      }
    });

    it("drops a cached token that expired on the server before its TTL", async () => {
      const net = scriptedFetch(
        tokenReply("T1"),
        empty(204),
        tokenRequired(),
        tokenReply("T2"),
        empty(204),
        empty(204),
      );
      const transport = v2(net.fetch);
      await transport.send(DELETE);
      await transport.send(DELETE);
      await transport.send(DELETE);
      expect(net.calls.map((call) => `${call.method} ${call.headers["x-csrf-token"]}`)).toEqual([
        "HEAD fetch",
        "DELETE T1",
        "DELETE T1",
        "HEAD fetch",
        "DELETE T2",
        "DELETE T2",
      ]);
    });

    it("gives up after one retry with a csrf error", async () => {
      const net = scriptedFetch(
        tokenReply("STALE"),
        tokenRequired(),
        tokenReply("FRESH"),
        tokenRequired(),
      );
      const error = await failure(v2(net.fetch).send(DELETE));
      expect(error.kind).toBe("csrf");
      expect(error.status).toBe(403);
      expect(error.message).toBe("CSRF token validation failed");
      expect(error.request).toEqual({ method: "DELETE", url: `${ROOT}/Orders('1')` });
      expect(net.calls).toHaveLength(4);
      net.done();
    });

    it("does not retry a 403 that is not about the token", async () => {
      const net = scriptedFetch(
        tokenReply("T1"),
        json(
          {
            error: {
              code: "/IWBEP/CM_MGW_RT/037",
              message: { lang: "en", value: "No authorization" },
            },
          },
          { status: 403 },
        ),
      );
      const error = await failure(v2(net.fetch).send(DELETE));
      expect(error.kind).toBe("http");
      expect(error.message).toBe("No authorization");
      expect(net.calls).toHaveLength(2);
    });

    it("does not retry a read", async () => {
      const net = scriptedFetch(tokenRequired());
      const error = await failure(v2(net.fetch).send({ method: "GET", path: "Orders" }));
      expect(error.kind).toBe("http");
      expect(net.calls).toHaveLength(1);
    });

    it("does not retry when token handling is switched off", async () => {
      const net = scriptedFetch(tokenRequired());
      const error = await failure(v2(net.fetch, { csrf: false }).send(DELETE));
      expect(error.kind).toBe("http");
      expect(error.status).toBe(403);
      expect(net.calls).toHaveLength(1);
    });
  });

  describe("concurrent writes", () => {
    it("on one session share a single token fetch", async () => {
      let release!: (response: Response) => void;
      const pendingToken = new Promise<Response>((resolve) => {
        release = resolve;
      });
      const net = scriptedFetch(() => pendingToken, empty(204), empty(204), empty(204));
      const transport = v2(net.fetch);
      const writes = Promise.all([
        transport.send(DELETE),
        transport.send(CREATE),
        transport.send({ method: "MERGE", path: "Orders('2')", body: { Note: "x" } }),
      ]);
      await vi.advanceTimersByTimeAsync(0);
      expect(net.log()).toEqual([`HEAD ${ROOT}/`]);

      release(tokenReply("SHARED"));
      await writes;
      expect(net.calls.map((call) => call.method)).toEqual(["HEAD", "DELETE", "POST", "MERGE"]);
      expect(net.calls.slice(1).map((call) => call.headers["x-csrf-token"])).toEqual([
        "SHARED",
        "SHARED",
        "SHARED",
      ]);
      net.done();
    });

    it("rejected together share a single refresh", async () => {
      const net = scriptedFetch(
        tokenReply("STALE"),
        tokenRequired(),
        tokenRequired(),
        tokenReply("FRESH"),
        empty(204),
        empty(204),
      );
      const transport = v2(net.fetch);
      await Promise.all([transport.send(DELETE), transport.send(CREATE)]);
      expect(net.calls.map((call) => `${call.method} ${call.headers["x-csrf-token"]}`)).toEqual([
        "HEAD fetch",
        "DELETE STALE",
        "POST STALE",
        "HEAD fetch",
        "DELETE FRESH",
        "POST FRESH",
      ]);
      net.done();
    });

    it("on different sessions fetch a token each", async () => {
      const net = scriptedFetch(tokenReply("A"), tokenReply("B"), empty(204), empty(204));
      const transport = v2(net.fetch);
      const alice = createSession();
      const bob = createSession();
      await Promise.all([
        transport.send(DELETE, { session: alice }),
        transport.send(DELETE, { session: bob }),
      ]);
      expect(net.calls.map((call) => call.method)).toEqual(["HEAD", "HEAD", "DELETE", "DELETE"]);
      expect(alice.csrf[ROOT]!.token).toBe("A");
      expect(bob.csrf[ROOT]!.token).toBe("B");
      expect(net.calls.slice(2).map((call) => call.headers["x-csrf-token"])).toEqual(["A", "B"]);
    });

    it("a token fetch that hangs holds up no write after the one that gave up on it", async () => {
      let answer!: (response: Response) => void;
      const hung = new Promise<Response>((resolve) => {
        answer = resolve;
      });
      const net = scriptedFetch(() => hung, tokenReply("T2"), empty(204), empty(204));
      const transport = v2(net.fetch);
      const impatient = new AbortController();
      const waiting = transport.send(DELETE, { signal: impatient.signal });
      const patient = transport.send(CREATE);
      impatient.abort();
      await expect(waiting).rejects.toMatchObject({ kind: "aborted" });

      await transport.send(DELETE);
      expect(net.log().slice(0, 2)).toEqual([`HEAD ${ROOT}/`, `HEAD ${ROOT}/`]);
      expect(net.calls[2]!.headers["x-csrf-token"]).toBe("T2");
      // The write that kept waiting gets the first fetch's answer.
      answer(tokenReply("T1"));
      await patient;
      expect(net.calls[3]!.headers["x-csrf-token"]).toBe("T1");
      net.done();
    });

    it("a failed token fetch fails every waiting write and is tried again later", async () => {
      const net = scriptedFetch(new TypeError("fetch failed"), tokenReply("T"), empty(204));
      const transport = v2(net.fetch);
      const results = await Promise.allSettled([transport.send(DELETE), transport.send(CREATE)]);
      expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
      const error = (results[0] as PromiseRejectedResult).reason as ODataError;
      expect(error.kind).toBe("network");
      expect(error.request).toEqual({ method: "HEAD", url: `${ROOT}/` });
      expect(net.calls).toHaveLength(1);

      await transport.send(DELETE);
      expect(net.calls.map((call) => call.method)).toEqual(["HEAD", "HEAD", "DELETE"]);
    });
  });

  it("is fetched with the credentials of the call", async () => {
    const session = createSession();
    const alice = { Authorization: "Bearer alice", "X-Tenant": "t1" };
    const net = scriptedFetch(tokenReply("T-ALICE"), empty(204));
    await v2(net.fetch).send(DELETE, { session, headers: alice });
    expect(net.calls[0]!.rawHeaders).toEqual({
      Authorization: "Bearer alice",
      "X-Tenant": "t1",
      "X-CSRF-Token": "fetch",
    });
    expect(net.calls[1]!.headers).toMatchObject({
      authorization: "Bearer alice",
      "x-tenant": "t1",
      "x-csrf-token": "T-ALICE",
    });
    net.done();
  });

  describe("a failed retry without a session", () => {
    const cookie: [string, string][] = [["set-cookie", "SAP_SESSIONID_GWD_100=abc; path=/"]];
    const HINT =
      "CSRF token validation failed. The service binds its CSRF token to a session cookie, and " +
      "the cookie it sent was not kept because the call ran without a session. With " +
      "createODataSpace: leave its `sessions` option on and give the credentials in `init` or " +
      "`headers`, a session is then kept for each of them. With the engine alone: pass a session " +
      "in the transport options or with the call (createSession(); one per credential on a server).";

    function refusedWithCookie(): Response {
      const response = tokenRequired();
      response.headers.append("set-cookie", "SAP_SESSIONID_GWD_100=new; path=/");
      return response;
    }

    it("names the missing session when the service offered a cookie with its token", async () => {
      const net = scriptedFetch(
        tokenReply("T1", cookie),
        tokenRequired(),
        tokenReply("T2", cookie),
        tokenRequired(),
      );
      const error = await failure(v2(net.fetch).send(DELETE));
      expect(error.kind).toBe("csrf");
      expect(error.status).toBe(403);
      expect(error.hint).toBe("session-required");
      expect(error.message).toBe(HINT);
      expect(error.body).toBe("CSRF token validation failed");
      expect(net.calls.every((call) => !("cookie" in call.headers))).toBe(true);
      net.done();
    });

    it("also when the cookie came only with the refused write", async () => {
      const net = scriptedFetch(
        tokenReply("T1"),
        refusedWithCookie(),
        tokenReply("T2"),
        tokenRequired(),
      );
      const error = await failure(v2(net.fetch).send(DELETE));
      expect(error.hint).toBe("session-required");
      expect(error.message).toBe(HINT);
    });

    it("appends the hint to the service's own message", async () => {
      const refusal = (): Response =>
        json(
          { error: { code: "CSRF", message: { lang: "en", value: "Token invalid." } } },
          { status: 403, headers: [["x-csrf-token", "Required"], ...cookie] },
        );
      const net = scriptedFetch(tokenReply("T1"), refusal(), tokenReply("T2"), refusal());
      const error = await failure(v2(net.fetch).send(DELETE));
      expect(error.code).toBe("CSRF");
      expect(error.message).toBe(HINT.replace("CSRF token validation failed", "Token invalid"));
    });

    it("says nothing when no cookie was offered (a browser)", async () => {
      const net = scriptedFetch(
        tokenReply("T1"),
        tokenRequired(),
        tokenReply("T2"),
        tokenRequired(),
      );
      const error = await failure(v2(net.fetch).send(DELETE));
      expect(error.kind).toBe("csrf");
      expect(error.hint).toBeUndefined();
      expect(error.message).toBe("CSRF token validation failed");
    });

    it("says nothing when a session was supplied, in the options or with the call", async () => {
      const script = (): Response[] => [
        tokenReply("T1", cookie),
        refusedWithCookie(),
        tokenReply("T2", cookie),
        refusedWithCookie(),
      ];
      const ofOptions = v2(scriptedFetch(...script()).fetch, { session: createSession() });
      const first = await failure(ofOptions.send(DELETE));
      expect(first.kind).toBe("csrf");
      expect(first.hint).toBeUndefined();
      expect(first.message).toBe("CSRF token validation failed");

      const ofCall = v2(scriptedFetch(...script()).fetch);
      const second = await failure(ofCall.send(DELETE, { session: createSession() }));
      expect(second.hint).toBeUndefined();
      expect(second.message).toBe("CSRF token validation failed");
    });

    it("says nothing on other errors and on a retry that succeeds", async () => {
      const denied = scriptedFetch(
        tokenReply("T1", cookie),
        text("No authorization", "text/plain", { status: 403, headers: cookie }),
      );
      const error = await failure(v2(denied.fetch).send(DELETE));
      expect(error.kind).toBe("http");
      expect(error.hint).toBeUndefined();
      expect(error.message).toBe("No authorization");

      const recovered = scriptedFetch(
        tokenReply("T1", cookie),
        tokenRequired(),
        tokenReply("T2", cookie),
        empty(204),
      );
      expect((await v2(recovered.fetch).send(DELETE)).status).toBe(204);
    });
  });

  describe("a service without tokens", () => {
    it("works: the write is sent without a token", async () => {
      const net = scriptedFetch(empty(200), json({ ID: 1 }, { status: 201 }));
      const response = await v4(net.fetch, { dialect: STANDARD }).send(CREATE);
      expect(net.calls.map((call) => call.method)).toEqual(["HEAD", "POST"]);
      expect("x-csrf-token" in net.calls[1]!.headers).toBe(false);
      expect(response.body).toEqual({ ID: 1 });
    });

    it("is not asked again before the TTL has passed", async () => {
      const session = createSession();
      const net = scriptedFetch(empty(200), empty(204), empty(204), empty(200), empty(204));
      const transport = v2(net.fetch, { session });
      await transport.send(DELETE);
      await transport.send(DELETE);
      expect(session.csrf[ROOT]).toEqual({ fetchedAt: Date.now() });
      vi.advanceTimersByTime(DEFAULT_CSRF_TTL);
      await transport.send(DELETE);
      expect(net.calls.map((call) => call.method)).toEqual([
        "HEAD",
        "DELETE",
        "DELETE",
        "HEAD",
        "DELETE",
      ]);
    });

    it("that has no token endpoint (405, 501, 404) still gets the write, and is not asked for ten minutes", async () => {
      for (const status of [405, 501, 404]) {
        const refused = () => text("Method Not Allowed", "text/plain", { status });
        const net = scriptedFetch(
          refused(),
          empty(204),
          empty(204),
          empty(204),
          refused(),
          empty(204),
        );
        const transport = v2(net.fetch);
        await transport.send(DELETE);
        await transport.send(DELETE);
        // Per transport, not per session: another session asks nothing either.
        await transport.send(DELETE, { session: createSession() });
        expect(net.calls.map((call) => call.method)).toEqual([
          "HEAD",
          "DELETE",
          "DELETE",
          "DELETE",
        ]);
        expect(
          net.calls.some((call) => "x-csrf-token" in call.headers && call.method !== "HEAD"),
        ).toBe(false);
        vi.advanceTimersByTime(10 * 60 * 1000);
        await transport.send(DELETE);
        expect(net.calls.map((call) => call.method).slice(4)).toEqual(["HEAD", "DELETE"]);
        net.done();
      }
    });

    it("that has no token endpoint, demanding one all the same: fetched once, then the write again", async () => {
      const net = scriptedFetch(
        text("Not Implemented", "text/plain", { status: 501 }),
        empty(204),
        tokenRequired(),
        tokenReply("T"),
        empty(204),
        empty(204),
      );
      const transport = v2(net.fetch);
      await transport.send(DELETE);
      // The demand clears the memory: one token fetch, the write sent again with it.
      await transport.send(DELETE);
      // The token is the session's now.
      await transport.send(DELETE);
      expect(net.calls.map((call) => [call.method, call.headers["x-csrf-token"]])).toEqual([
        ["HEAD", "fetch"],
        ["DELETE", undefined],
        ["DELETE", undefined],
        ["HEAD", "fetch"],
        ["DELETE", "T"],
        ["DELETE", "T"],
      ]);
      net.done();
    });

    it("that refuses the token fetch otherwise (401, 500) is asked again next time", async () => {
      for (const status of [401, 500]) {
        const refused = () => text("No", "text/plain", { status });
        const net = scriptedFetch(refused(), empty(204), refused(), empty(204));
        const transport = v2(net.fetch);
        await transport.send(DELETE);
        await transport.send(DELETE);
        expect(net.calls.map((call) => call.method)).toEqual(["HEAD", "DELETE", "HEAD", "DELETE"]);
      }
    });

    it("uses a token that comes with an error status", async () => {
      const net = scriptedFetch(empty(405, { "x-csrf-token": "T405" }), empty(204));
      await v2(net.fetch).send(DELETE);
      expect(net.calls[1]!.headers["x-csrf-token"]).toBe("T405");
    });
  });
});
