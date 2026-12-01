import { describe, expect, it } from "vite-plus/test";

import type { ODataRequest } from "../../protocol";
import { isODataError, ODataError, parseSapMessages, type ODataFetch } from "../../transport";
import { empty, json, ROOT, scriptedFetch, STANDARD, text, unversioned, v2, v4 } from "./helpers";

const READ: ODataRequest = { method: "GET", path: "Orders" };

async function failure(promise: Promise<unknown>): Promise<ODataError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ODataError);
  return error as ODataError;
}

describe("responses", () => {
  it("parses JSON and does not interpret it", async () => {
    const payload = { d: { results: [{ OrderID: "1", Total: "10.50" }], __count: "1" } };
    const net = scriptedFetch(json(payload));
    const response = await v2(net.fetch).send(READ);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(payload);
    expect("messages" in response).toBe(false);
  });

  it("recognises every JSON content type", async () => {
    for (const type of [
      "application/json",
      "application/json;charset=utf-8",
      "application/json;odata=verbose",
      "Application/JSON; odata.metadata=minimal; IEEE754Compatible=true",
      "application/problem+json",
      "text/json",
    ]) {
      const net = scriptedFetch(json({ ok: true }, { type }));
      expect((await v2(net.fetch).send(READ)).body).toEqual({ ok: true });
    }
  });

  it("returns text for other content types", async () => {
    const net = scriptedFetch(text("42"), text("<feed/>", "application/atom+xml"));
    const transport = v2(net.fetch);
    expect((await transport.send({ method: "GET", path: "Orders/$count" })).body).toBe("42");
    expect((await transport.send(READ)).body).toBe("<feed/>");
  });

  it("returns undefined for 204 and for an empty body", async () => {
    const net = scriptedFetch(
      empty(204),
      new Response("", { status: 200, headers: { "content-type": "application/json" } }),
      empty(200),
    );
    const transport = v2(net.fetch, { csrf: false });
    expect((await transport.send({ method: "DELETE", path: "Orders('1')" })).body).toBeUndefined();
    expect((await transport.send(READ)).body).toBeUndefined();
    expect((await transport.send({ method: "HEAD", path: "Orders" })).body).toBeUndefined();
  });

  it("lower-cases header names and exposes the etag", async () => {
    const net = scriptedFetch(
      json(
        { d: { OrderID: "1" } },
        { headers: { ETag: 'W/"20240612101523"', "SAP-Processing-Info": "ID-STREAM=NONTRANS" } },
      ),
    );
    const response = await v2(net.fetch).send({ method: "GET", path: "Orders('1')" });
    expect(response.headers).toEqual({
      "content-type": "application/json",
      etag: 'W/"20240612101523"',
      "sap-processing-info": "ID-STREAM=NONTRANS",
    });
  });

  it("reads a header named like a member of Object.prototype as its own", async () => {
    const net = scriptedFetch(
      json(
        { d: {} },
        {
          headers: [
            ["Constructor", "a"],
            ["__proto__", "b"],
            ["X-Next", "c"],
          ],
        },
      ),
    );
    const { headers } = await v2(net.fetch).send(READ);
    expect(headers.constructor).toBe("a");
    expect(headers["x-next"]).toBe("c");
    expect(Object.getPrototypeOf(headers)).toBe(Object.prototype);
    expect(Object.keys(headers).toSorted()).toEqual(["constructor", "content-type", "x-next"]);
  });

  it("resolves for every 2xx status", async () => {
    const net = scriptedFetch(json({ d: {} }, { status: 201 }), empty(202));
    const transport = v2(net.fetch, { csrf: false });
    expect((await transport.send({ method: "POST", path: "Orders", body: {} })).status).toBe(201);
    expect((await transport.send({ method: "POST", path: "Run" })).status).toBe(202);
  });
});

describe("sap-message headers", () => {
  it("v2: the message of a successful write and its details", async () => {
    const header = JSON.stringify({
      code: "ZSD/015",
      message: "Order 4711 saved with warnings",
      severity: "warning",
      target: "",
      details: [
        {
          code: "ZSD/016",
          message: "Delivery date moved to next working day",
          target: "DeliveryDate",
          severity: "info",
        },
        {
          code: "ZSD/017",
          message: "Credit limit almost reached",
          target: "",
          severity: "WARNING",
        },
      ],
    });
    const net = scriptedFetch(empty(204, { "sap-message": header }));
    const response = await v2(net.fetch, { csrf: false }).send({
      method: "MERGE",
      path: "Orders('4711')",
      body: { Note: "x" },
    });
    expect(response.messages).toEqual([
      { code: "ZSD/015", message: "Order 4711 saved with warnings", severity: "warning" },
      {
        code: "ZSD/016",
        message: "Delivery date moved to next working day",
        target: "DeliveryDate",
        severity: "info",
      },
      { code: "ZSD/017", message: "Credit limit almost reached", severity: "warning" },
    ]);
    expect(response.headers["sap-message"]).toBe(header);
    expect(response.body).toBeUndefined();
  });

  it("v2: the XML form Gateway uses when the response is not JSON", () => {
    const header =
      '<notification xmlns:sap="http://www.sap.com/Protocols/SAPData"><code>ZSD/015</code>' +
      "<message>Order 4711 saved &amp; released</message><severity>success</severity><target></target>" +
      "<details><detail><code>ZSD/016</code><message>Output triggered</message>" +
      "<severity>info</severity><target>Output</target></detail></details></notification>";
    expect(parseSapMessages({ "sap-message": header })).toEqual([
      { code: "ZSD/015", message: "Order 4711 saved & released", severity: "success" },
      { code: "ZSD/016", message: "Output triggered", severity: "info", target: "Output" },
    ]);
  });

  it("v4: the sap-messages array with numeric severities", async () => {
    const header = JSON.stringify([
      {
        code: "ZCM_ORDER/021",
        message: "Order saved",
        numericSeverity: 1,
        target: "",
        transition: true,
      },
      {
        code: "ZCM_ORDER/022",
        message: "Net amount recalculated",
        numericSeverity: 3,
        target: "NetAmount",
        additionalTargets: ["Currency"],
        longtextUrl: "../T100Longtexts(MSGID='ZCM_ORDER',MSGNO='022')/Documentation",
      },
    ]);
    const net = scriptedFetch(json({ OrderID: "1" }, { headers: { "sap-messages": header } }));
    const response = await v4(net.fetch).send(READ);
    expect(response.messages).toEqual([
      { code: "ZCM_ORDER/021", message: "Order saved", severity: "success" },
      {
        code: "ZCM_ORDER/022",
        message: "Net amount recalculated",
        severity: "warning",
        target: "NetAmount",
        additionalTargets: ["Currency"],
        longtextUrl: "../T100Longtexts(MSGID='ZCM_ORDER',MSGNO='022')/Documentation",
      },
    ]);
  });

  it("ignores a header it cannot read", async () => {
    const net = scriptedFetch(json({ d: {} }, { headers: { "sap-message": "{not json" } }));
    const response = await v2(net.fetch).send(READ);
    expect(response.messages).toBeUndefined();
    expect(response.body).toEqual({ d: {} });
  });
});

describe("unexpected content on a 2xx answer", () => {
  const LOGIN_PAGE =
    '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">' +
    "<title>Sign in to your account</title></head><body>" +
    '<form method="post" action="https://login.example.com/saml2/sso"><input name="user"></form>' +
    "</body></html>";

  it("rejects the HTML of a login page instead of resolving", async () => {
    const net = scriptedFetch(text(LOGIN_PAGE, "text/html; charset=utf-8"));
    const error = await failure(v2(net.fetch).send(READ));
    expect(error.kind).toBe("unexpected-content");
    expect(error.status).toBe(200);
    expect(error.message).toBe(
      'Expected application/json but received an HTML page ("Sign in to your account"); ' +
        "the service may require a login",
    );
    expect(error.body).toBe(LOGIN_PAGE);
    expect(error.request).toEqual({ method: "GET", url: `${ROOT}/Orders` });
    expect(error.details).toEqual([]);
  });

  it("recognises HTML by its content when the content type lies", async () => {
    for (const type of ["application/json", "text/plain", "application/xml", ""]) {
      const body = type === "application/json" ? LOGIN_PAGE : `﻿ \n<html><body>SSO</body></html>`;
      const reply = new Response(body, {
        status: 200,
        headers: type ? { "content-type": type } : {},
      });
      if (!type) reply.headers.delete("content-type");
      const error = await failure(v2(scriptedFetch(reply).fetch).send(READ));
      expect(error.kind).toBe("unexpected-content");
    }
  });

  it("rejects a login page answering a write", async () => {
    const net = scriptedFetch(empty(200), text(LOGIN_PAGE, "text/html"));
    const error = await failure(v2(net.fetch).send({ method: "POST", path: "Orders", body: {} }));
    expect(error.kind).toBe("unexpected-content");
    expect(error.request.method).toBe("POST");
  });

  it("rejects JSON that cannot be parsed", async () => {
    const net = scriptedFetch(text('{"d":{"results":[', "application/json"));
    const error = await failure(v2(net.fetch).send(READ));
    expect(error.kind).toBe("unexpected-content");
    expect(error.body).toBe('{"d":{"results":[');
    expect(error.cause).toBeInstanceOf(SyntaxError);
  });

  it("hands HTML to a caller that asked for it", async () => {
    const net = scriptedFetch(
      text("<html><body>note</body></html>", "text/html"),
      text("<html/>", "text/html"),
    );
    const transport = v2(net.fetch);
    const request: ODataRequest = { method: "GET", path: "Notes('1')/$value" };
    expect((await transport.send({ ...request, headers: { Accept: "text/html" } })).body).toBe(
      "<html><body>note</body></html>",
    );
    expect((await transport.send(request, { headers: { accept: "*/*" } })).body).toBe("<html/>");
  });
});

describe("the request an error names", () => {
  it("carries the If-Match the call was sent with, and none for a call without", async () => {
    const refused = () =>
      json({ error: { code: "", message: "Precondition failed" } }, { status: 412 });
    const net = scriptedFetch(refused(), refused());
    const transport = v4(net.fetch, { csrf: false });
    const request: ODataRequest = { method: "PATCH", path: "Orders('1')", body: {} };
    const star = await failure(transport.send({ ...request, headers: { "If-Match": "*" } }));
    expect(star.request).toEqual({ method: "PATCH", url: star.request.url, ifMatch: "*" });
    const none = await failure(transport.send(request));
    expect(none.request).not.toHaveProperty("ifMatch");
  });
});

describe("redirects", () => {
  const moved = (location = "https://login.example.com/sso"): Response =>
    text("<html><head><title>Object moved</title></head></html>", "text/html", {
      status: 302,
      headers: { location },
    });

  it("are never followed for an unsafe request: the write fails instead of reading the target", async () => {
    for (const method of ["POST", "PUT", "PATCH", "MERGE", "DELETE"] as const) {
      const net = scriptedFetch(moved());
      const request: ODataRequest = { method, path: "Orders('1')", body: { Note: "x" } };
      const error = await failure(v2(net.fetch, { csrf: false }).send(request));
      expect(net.calls[0]!.redirect).toBe("manual");
      expect(error.kind).toBe("unexpected-content");
      expect(error.hint).toBe("redirected");
      expect(error.status).toBe(302);
      expect(error.request).toEqual({ method, url: `${ROOT}/Orders('1')` });
      expect(error.message).toBe(
        `The service answered the ${method} with a redirect to https://login.example.com/sso, ` +
          "which is not followed for an unsafe request or a $batch: nothing it carried is known " +
          "to have been applied; the service may require a login",
      );
      expect(error.headers.location).toBe("https://login.example.com/sso");
      net.done();
    }
  });

  it("fail alike when a browser hides the redirect (opaqueredirect, status 0)", async () => {
    const opaque = {
      type: "opaqueredirect",
      status: 0,
      statusText: "",
      headers: new Headers(),
      text: async () => "",
    } as unknown as Response;
    const net = scriptedFetch(opaque);
    const error = await failure(
      v4(net.fetch, { csrf: false }).send({ method: "POST", path: "$batch" }),
    );
    expect(error.kind).toBe("unexpected-content");
    expect(error.hint).toBe("redirected");
    expect(error.status).toBe(0);
    expect(error.message).toMatch(/^The service answered the POST with a redirect, which is not/);
  });

  it("are left to fetch for GET and HEAD, which follows them", async () => {
    const net = scriptedFetch(json({ d: { results: [] } }), empty(200));
    const transport = v2(net.fetch);
    await transport.send(READ);
    await transport.send({ method: "HEAD", path: "Orders" });
    expect(net.calls.map((call) => call.redirect)).toEqual([undefined, undefined]);
  });

  it("the token fetch follows one too: only the write is held", async () => {
    const net = scriptedFetch(empty(200, { "x-csrf-token": "T" }), moved());
    const error = await failure(v2(net.fetch).send({ method: "DELETE", path: "Orders('1')" }));
    expect(net.calls.map((call) => [call.method, call.redirect])).toEqual([
      ["HEAD", undefined],
      ["DELETE", "manual"],
    ]);
    expect(error.status).toBe(302);
  });
});

describe("failures without a response", () => {
  it("wraps a network error and keeps the cause", async () => {
    const cause = new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
    const net = scriptedFetch(cause);
    const error = await failure(v2(net.fetch).send(READ));
    expect(error.kind).toBe("network");
    expect(error.status).toBe(0);
    expect(error.message).toBe("Network error: fetch failed (ECONNREFUSED)");
    expect(error.cause).toBe(cause);
    expect(error.request).toEqual({ method: "GET", url: `${ROOT}/Orders` });
    expect(error.body).toBeUndefined();
    expect(error.headers).toEqual({});
    expect(isODataError(error)).toBe(true);
  });

  it("wraps a failure while reading the body", async () => {
    const broken = {
      status: 200,
      statusText: "OK",
      headers: new Headers({ "content-type": "application/json" }),
      text: () => Promise.reject(new TypeError("terminated")),
    } as unknown as Response;
    const error = await failure(v2(scriptedFetch(broken).fetch).send(READ));
    expect(error.kind).toBe("network");
    expect(error.message).toBe("Network error: terminated");
  });

  it("reports an abort as aborted and passes the signal to fetch", async () => {
    const controller = new AbortController();
    const net = scriptedFetch(
      (call) =>
        new Promise<Response>((_, reject) => {
          call.signal!.addEventListener("abort", () => reject(call.signal!.reason));
        }),
    );
    const pending = v2(net.fetch).send(READ, { signal: controller.signal });
    await Promise.resolve();
    controller.abort();
    const error = await failure(pending);
    expect(net.calls[0]!.signal).toBe(controller.signal);
    expect(error.kind).toBe("aborted");
    expect(error.status).toBe(0);
    expect(error.message).toBe("The request was aborted");
    expect((error.cause as Error).name).toBe("AbortError");
  });

  it("reports a timeout signal as aborted", async () => {
    const timeout = new DOMException("The operation timed out", "TimeoutError");
    const error = await failure(v2(scriptedFetch(timeout).fetch).send(READ));
    expect(error.kind).toBe("aborted");
    expect(error.message).toBe("The request timed out");
    expect(error.cause).toBe(timeout);
  });

  it("does not start a write whose signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const net = scriptedFetch();
    const error = await failure(
      v2(net.fetch).send({ method: "DELETE", path: "Orders('1')" }, { signal: controller.signal }),
    );
    expect(error.kind).toBe("aborted");
    expect(net.calls).toHaveLength(0);
  });

  it("an abort while waiting for a shared token fetch stops only that caller", async () => {
    let release!: (response: Response) => void;
    const net = scriptedFetch(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
      empty(204),
    );
    const transport = v2(net.fetch);
    const controller = new AbortController();
    const aborted = transport.send(
      { method: "DELETE", path: "Orders('1')" },
      { signal: controller.signal },
    );
    const other = transport.send({ method: "DELETE", path: "Orders('2')" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(net.calls).toHaveLength(1);
    expect(net.calls[0]!.signal).toBeUndefined();

    controller.abort();
    const error = await failure(aborted);
    expect(error.kind).toBe("aborted");
    expect(error.request).toEqual({ method: "HEAD", url: `${ROOT}/` });

    release(new Response(null, { status: 200, headers: { "x-csrf-token": "T" } }));
    expect((await other).status).toBe(204);
    expect(net.log()).toEqual([`HEAD ${ROOT}/`, `DELETE ${ROOT}/Orders('2')`]);
  });

  it("uses globalThis.fetch when none is injected", async () => {
    const net = scriptedFetch(json({ d: {} }));
    const original = globalThis.fetch;
    globalThis.fetch = net.fetch as typeof fetch;
    try {
      const { createTransport } = await import("../../transport");
      const { SAP } = await import("./helpers");
      const transport = createTransport({ baseUrl: ROOT, version: "v2", dialect: SAP });
      expect((await transport.send(READ)).body).toEqual({ d: {} });
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("fetchMetadata", () => {
  const EDMX =
    '<?xml version="1.0" encoding="utf-8"?><edmx:Edmx Version="1.0" ' +
    'xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"><edmx:DataServices/></edmx:Edmx>';

  it("reads $metadata as XML text", async () => {
    const net = scriptedFetch(text(EDMX, "application/xml"));
    const transport = v2(net.fetch, {
      query: { "sap-client": "100" },
      headers: { Authorization: "Basic dGVjaDpwdw==" },
    });
    expect(await transport.fetchMetadata()).toBe(EDMX);
    expect(net.log()).toEqual([`GET ${ROOT}/$metadata?sap-client=100`]);
    expect(net.calls[0]!.rawHeaders).toEqual({
      Accept: "application/xml",
      Authorization: "Basic dGVjaDpwdw==",
    });
  });

  it("sends no version headers, whatever the transport was created for", async () => {
    const versions = [v2, v4, (fetch: ODataFetch) => v4(fetch, { dialect: STANDARD }), unversioned];
    for (const create of versions) {
      const net = scriptedFetch(text(EDMX, "application/xml"));
      await create(net.fetch).fetchMetadata();
      expect(net.calls[0]!.rawHeaders).toEqual({ Accept: "application/xml" });
    }
  });

  it("lets the caller override Accept", async () => {
    const net = scriptedFetch(text(EDMX, "application/xml"));
    await v2(net.fetch).fetchMetadata({ headers: { accept: "application/xml,*/*;q=0.1" } });
    expect(net.calls[0]!.rawHeaders).toEqual({ accept: "application/xml,*/*;q=0.1" });
  });

  it("passes session, signal and headers on", async () => {
    const controller = new AbortController();
    const net = scriptedFetch(text(EDMX, "application/xml;charset=utf-8"));
    const session = { cookies: { "": { sid: "1" } }, csrf: {} };
    await v4(net.fetch).fetchMetadata({
      session,
      signal: controller.signal,
      headers: { "Accept-Language": "de" },
    });
    expect(net.calls[0]!.signal).toBe(controller.signal);
    expect(net.calls[0]!.headers).toEqual({
      accept: "application/xml",
      "accept-language": "de",
      cookie: "sid=1",
    });
  });

  it("rejects a login page", async () => {
    const net = scriptedFetch(text("<html><head><title>Logon</title></head></html>", "text/html"));
    const error = await failure(v2(net.fetch).fetchMetadata());
    expect(error.kind).toBe("unexpected-content");
    expect(error.message).toContain('received an HTML page ("Logon")');
  });

  it("rejects an answer that is not XML", async () => {
    for (const reply of [json({ "@odata.context": "$metadata" }), empty(204), text("OK")]) {
      const error = await failure(v2(scriptedFetch(reply).fetch).fetchMetadata());
      expect(error.kind).toBe("unexpected-content");
      expect(error.message).toBe("Expected an XML $metadata document");
      expect(error.request).toEqual({ method: "GET", url: `${ROOT}/$metadata` });
    }
  });

  it("reports an HTTP error like any other call", async () => {
    const net = scriptedFetch(text("Service not found", "text/plain", { status: 404 }));
    const error = await failure(v2(net.fetch).fetchMetadata());
    expect(error.kind).toBe("http");
    expect(error.status).toBe(404);
    expect(error.message).toBe("Service not found");
  });
});
