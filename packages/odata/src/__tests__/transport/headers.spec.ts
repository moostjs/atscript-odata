import { describe, expect, it } from "vite-plus/test";

import type { ODataRequest } from "../../protocol";
import { createTransport, credentialHeaders } from "../../transport";
import {
  empty,
  json,
  ROOT,
  SAP,
  scriptedFetch,
  STANDARD,
  tokenReply,
  unversioned,
  v2,
  v4,
} from "./helpers";

const READ: ODataRequest = { method: "GET", path: "Orders" };

describe("protocol headers", () => {
  it("v2 read: JSON and the 2.0 version pair, nothing else", async () => {
    const net = scriptedFetch(json({ d: { results: [] } }));
    await v2(net.fetch).send(READ);
    expect(net.calls[0]!.rawHeaders).toEqual({
      Accept: "application/json",
      DataServiceVersion: "2.0",
      MaxDataServiceVersion: "2.0",
    });
    expect(net.calls[0]!.body).toBeUndefined();
  });

  it("v4, both presets: IEEE754Compatible asked for in Accept and declared in Content-Type", async () => {
    // RAP honours it: Int64 and Decimal come as strings, with their full precision and scale.
    for (const dialect of [SAP, STANDARD]) {
      const net = scriptedFetch(
        json({ value: [] }),
        tokenReply("T1"),
        json({ ID: 1 }, { status: 201 }),
      );
      const transport = v4(net.fetch, { dialect });
      await transport.send(READ);
      await transport.send({ method: "POST", path: "Orders", body: { Total: "10.50" } });
      expect(net.calls[0]!.rawHeaders).toEqual({
        Accept: "application/json;IEEE754Compatible=true",
        "OData-Version": "4.0",
        "OData-MaxVersion": "4.0",
      });
      expect(net.calls[2]!.rawHeaders).toEqual({
        Accept: "application/json;IEEE754Compatible=true",
        "OData-Version": "4.0",
        "OData-MaxVersion": "4.0",
        "X-CSRF-Token": "T1",
        "Content-Type": "application/json;IEEE754Compatible=true",
      });
    }
  });

  it("never sends IEEE754Compatible on v2, whatever the preset", async () => {
    const net = scriptedFetch(json({ d: {} }));
    await v2(net.fetch, { dialect: STANDARD }).send(READ);
    expect(net.calls[0]!.headers.accept).toBe("application/json");
  });

  it("serializes a JSON body and declares it", async () => {
    const net = scriptedFetch(tokenReply("T1"), json({ d: { OrderID: "1" } }, { status: 201 }));
    await v2(net.fetch).send({ method: "POST", path: "Orders", body: { Customer: "ACME" } });
    expect(net.calls[1]!.body).toBe('{"Customer":"ACME"}');
    expect(net.calls[1]!.headers["content-type"]).toBe("application/json");
  });

  it("sends a string body as it is and leaves its content type to the caller", async () => {
    const net = scriptedFetch(tokenReply("T1"), empty(204));
    await v2(net.fetch).send({
      method: "PUT",
      path: "Orders('1')/$links/Customer",
      headers: { "Content-Type": "application/xml" },
      body: "<uri>Customers('ACME')</uri>",
    });
    expect(net.calls[1]!.body).toBe("<uri>Customers('ACME')</uri>");
    expect(net.calls[1]!.headers["content-type"]).toBe("application/xml");

    const bare = scriptedFetch(tokenReply("T1"), empty(204));
    await v2(bare.fetch).send({ method: "PUT", path: "Orders('1')/Note/$value", body: "hello" });
    expect(bare.calls[1]!.headers["content-type"]).toBeUndefined();
  });

  it("sends no body and no content type for a bodiless write", async () => {
    const net = scriptedFetch(tokenReply("T1"), empty(204));
    await v2(net.fetch).send({ method: "DELETE", path: "Orders('1')" });
    expect(net.calls[1]!.body).toBeUndefined();
    expect(net.calls[1]!.headers["content-type"]).toBeUndefined();
  });

  it("passes credentials to fetch only when configured", async () => {
    const plain = scriptedFetch(json({}));
    await v2(plain.fetch).send(READ);
    expect(plain.calls[0]!.credentials).toBeUndefined();

    const withCredentials = scriptedFetch(tokenReply("T1"), empty(204));
    await v2(withCredentials.fetch, { credentials: "include" }).send({
      method: "DELETE",
      path: "Orders('1')",
    });
    expect(withCredentials.calls.map((call) => call.credentials)).toEqual(["include", "include"]);
  });
});

describe("a transport without a version", () => {
  it("sends plain JSON Accept and no version headers", async () => {
    const net = scriptedFetch(json({ d: { EntitySets: [] } }));
    const transport = unversioned(net.fetch);
    const response = await transport.send({ method: "GET", path: "" });
    expect(net.log()).toEqual([`GET ${ROOT}/`]);
    expect(net.calls[0]!.rawHeaders).toEqual({ Accept: "application/json" });
    expect(response.body).toEqual({ d: { EntitySets: [] } });
  });

  it("ignores IEEE754Compatible of the dialect: that is a v4 matter", async () => {
    const net = scriptedFetch(json({}), tokenReply("T"), json({}, { status: 201 }));
    const transport = unversioned(net.fetch, { dialect: STANDARD });
    await transport.send(READ);
    await transport.send({ method: "POST", path: "Orders", body: { a: 1 } });
    expect(net.calls[0]!.rawHeaders).toEqual({ Accept: "application/json" });
    expect(net.calls[2]!.rawHeaders).toEqual({
      Accept: "application/json",
      "X-CSRF-Token": "T",
      "Content-Type": "application/json",
    });
  });

  it("still takes headers from the host, the request and the call", async () => {
    const net = scriptedFetch(json({}));
    await unversioned(net.fetch, { headers: { Authorization: "Bearer x" } }).send(
      { method: "GET", path: "Orders", headers: { "OData-MaxVersion": "4.0" } },
      { headers: { "X-Call": "c" } },
    );
    expect(net.calls[0]!.rawHeaders).toEqual({
      Accept: "application/json",
      Authorization: "Bearer x",
      "OData-MaxVersion": "4.0",
      "X-Call": "c",
    });
  });
});

describe("transport facts", () => {
  const neverFetch = scriptedFetch().fetch;

  it("exposes the normalized root, the version and the dialect", () => {
    const transport = createTransport({
      baseUrl: "https://gw.example.com/sap/opu/odata/sap/ZSALES_SRV//",
      version: "v4",
      dialect: STANDARD,
      fetch: neverFetch,
      query: { "sap-client": "100" },
    });
    expect(transport.root).toBe("https://gw.example.com/sap/opu/odata/sap/ZSALES_SRV");
    expect(transport.version).toBe("v4");
    expect(transport.dialect).toBe(STANDARD);
    expect(transport.url({ method: "GET", path: "" })).toBe(`${transport.root}/?sap-client=100`);
  });

  it("has no version when created without one", () => {
    const transport = unversioned(neverFetch, { baseUrl: `${ROOT}/` });
    expect(transport.root).toBe(ROOT);
    expect(transport.version).toBeUndefined();
    expect(transport.dialect).toBe(SAP);
    expect(v2(neverFetch).version).toBe("v2");
  });
});

describe("MERGE", () => {
  const MERGE: ODataRequest = { method: "MERGE", path: "Orders('1')", body: { Note: "x" } };

  it("is sent as the MERGE verb by default", async () => {
    const net = scriptedFetch(tokenReply("T1"), empty(204));
    await v2(net.fetch).send(MERGE);
    expect(net.calls[1]!.method).toBe("MERGE");
    expect(net.calls[1]!.headers["x-http-method"]).toBeUndefined();
    expect(net.calls[1]!.headers["x-csrf-token"]).toBe("T1");
  });

  it("is tunnelled through POST when configured", async () => {
    const net = scriptedFetch(tokenReply("T1"), empty(204));
    const transport = v2(net.fetch, { merge: "tunnel" });
    await transport.send(MERGE);
    expect(net.calls[1]!.method).toBe("POST");
    expect(net.calls[1]!.rawHeaders["X-HTTP-Method"]).toBe("MERGE");
    expect(net.calls[1]!.url).toBe(`${ROOT}/Orders('1')`);
    expect(net.calls[1]!.body).toBe('{"Note":"x"}');
  });

  it("tunnelling leaves other methods alone", async () => {
    const net = scriptedFetch(tokenReply("T1"), empty(204), empty(204));
    const transport = v2(net.fetch, { merge: "tunnel" });
    await transport.send({ method: "PUT", path: "Orders('1')", body: {} });
    await transport.send({ method: "DELETE", path: "Orders('1')" });
    expect(net.calls.map((call) => call.method)).toEqual(["HEAD", "PUT", "DELETE"]);
    expect(net.calls[1]!.headers["x-http-method"]).toBeUndefined();
  });
});

describe("header precedence", () => {
  it("defaults < headers option < request headers < call headers", async () => {
    const net = scriptedFetch(json({}));
    const transport = v2(net.fetch, {
      headers: { "X-Level": "option", "X-Option": "o", Accept: "application/xml" },
    });
    await transport.send(
      { method: "GET", path: "Orders", headers: { "X-Level": "request", "X-Request": "r" } },
      { headers: { "X-Level": "call", "X-Call": "c" } },
    );
    expect(net.calls[0]!.headers).toEqual({
      accept: "application/xml",
      dataserviceversion: "2.0",
      maxdataserviceversion: "2.0",
      "x-level": "call",
      "x-option": "o",
      "x-request": "r",
      "x-call": "c",
    });
  });

  it("merges names case-insensitively and sends each header once", async () => {
    const net = scriptedFetch(tokenReply("T1"), empty(204));
    await v2(net.fetch, {
      headers: { accept: "text/plain", "content-TYPE": "application/json;odata=verbose" },
    }).send(
      {
        method: "POST",
        path: "Orders",
        headers: { ACCEPT: "application/json;odata=verbose", "x-csrf-token": "own" },
        body: { a: 1 },
      },
      { headers: { dataserviceversion: "1.0" } },
    );
    expect(net.calls[1]!.rawHeaders).toEqual({
      ACCEPT: "application/json;odata=verbose",
      dataserviceversion: "1.0",
      MaxDataServiceVersion: "2.0",
      "x-csrf-token": "own",
      "content-TYPE": "application/json;odata=verbose",
    });
  });

  it("ignores undefined header values instead of sending them", async () => {
    const net = scriptedFetch(json({}));
    await v2(net.fetch).send(READ, {
      headers: { "If-Match": undefined as unknown as string, "X-Set": "1" },
    });
    expect(net.calls[0]!.headers).toEqual({
      accept: "application/json",
      dataserviceversion: "2.0",
      maxdataserviceversion: "2.0",
      "x-set": "1",
    });
  });
});

describe("the headers hook", () => {
  it("is called with the request for every call, the token fetch included", async () => {
    const seen: string[] = [];
    const net = scriptedFetch(json({}), tokenReply("T1"), empty(204));
    const transport = v2(net.fetch, {
      headers: (request) => {
        seen.push(`${request.method} ${request.path}`);
        return { Authorization: `Bearer for-${request.method}` };
      },
    });
    await transport.send(READ);
    await transport.send({ method: "DELETE", path: "Orders('1')" });
    expect(seen).toEqual(["GET Orders", "HEAD ", "DELETE Orders('1')"]);
    expect(net.calls.map((call) => call.headers.authorization)).toEqual([
      "Bearer for-GET",
      "Bearer for-HEAD",
      "Bearer for-DELETE",
    ]);
  });

  it("may be asynchronous", async () => {
    let user = "alice";
    const net = scriptedFetch(tokenReply("T1"), empty(204), tokenReply("T2"), empty(204));
    const transport = v2(net.fetch, {
      headers: async () => {
        await Promise.resolve();
        return { Authorization: `Basic ${user}` };
      },
    });
    await transport.send({ method: "DELETE", path: "Orders('1')" });
    user = "bob";
    await transport.send({ method: "DELETE", path: "Orders('2')" });
    expect(net.calls.map((call) => [call.method, call.headers.authorization])).toEqual([
      ["HEAD", "Basic alice"],
      ["DELETE", "Basic alice"],
      ["HEAD", "Basic bob"],
      ["DELETE", "Basic bob"],
    ]);
  });

  it("static headers go to the token fetch too, request and conditional headers do not", async () => {
    const net = scriptedFetch(tokenReply("T1"), empty(204));
    await v2(net.fetch, { headers: { Authorization: "Basic dGVjaDpwdw==" } }).send(
      { method: "DELETE", path: "Orders('1')", headers: { "X-Request": "r" } },
      { headers: { "If-Match": 'W/"1"' } },
    );
    expect(net.calls[0]!.rawHeaders).toEqual({
      "X-CSRF-Token": "fetch",
      Authorization: "Basic dGVjaDpwdw==",
    });
    expect(net.calls[1]!.headers["if-match"]).toBe('W/"1"');
  });

  it("lets an error of the hook reach the caller unchanged", async () => {
    const denied = new Error("not logged in");
    const net = scriptedFetch();
    const transport = v2(net.fetch, {
      headers: () => {
        throw denied;
      },
    });
    await expect(transport.send(READ)).rejects.toBe(denied);
    expect(net.calls).toHaveLength(0);
  });
});

it("credentialHeaders leaves out the language and what traces a request, in any case", () => {
  expect(
    credentialHeaders({
      "accept-language": "de",
      TraceParent: "00-1",
      tracestate: "a=b",
      "X-Request-ID": "1",
      "x-correlation-id": "2",
      "SAP-PASSPORT": "3",
      Authorization: "Bearer a",
      "X-User": "alice",
    }),
  ).toEqual({ Authorization: "Bearer a", "X-User": "alice" });
  expect(credentialHeaders(undefined)).toEqual({});
});
