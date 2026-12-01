import { describe, expect, it } from "vite-plus/test";

import type { ODataRequest, ODataResponse } from "../../protocol";
import {
  createSession,
  DEFAULT_BATCH_PARTS,
  ODataError,
  type ODataBatchOutcome,
} from "../../transport";
import {
  json,
  ROOT,
  scriptedFetch,
  text,
  tokenReply,
  tokenRequired,
  v2,
  v4,
  type RecordedCall,
} from "./helpers";

const CRLF = "\r\n";
const V4_ROOT = "/sap/opu/odata4/sap/zui_order_o4/srvd_a2x/sap/zui_order/0001";
const V4_JSON = "application/json;IEEE754Compatible=true";
const encoder = new TextEncoder();

function lines(...parts: string[]): string {
  return parts.join(CRLF);
}

function bytes(value: string): number {
  return encoder.encode(value).length;
}

/**
 * The body a call sent, its boundaries replaced by fixed names (`batch_B`, then `changeset_C1`,
 * `changeset_C2`, … in order), after checking that each is random hex as the transport makes it.
 */
function sentBody(call: RecordedCall): string {
  const type = call.headers["content-type"]!;
  const outer = /^multipart\/mixed; boundary=(batch_[0-9a-f]{32})$/.exec(type)?.[1];
  expect(outer, type).toBeDefined();
  let body = String(call.body).split(outer!).join("batch_B");
  const changesets = [...new Set(body.match(/changeset_[0-9a-f]{32}/g) ?? [])];
  changesets.forEach((name, index) => {
    body = body.split(name).join(`changeset_C${index + 1}`);
  });
  return body;
}

// ---------------------------------------------------------------------------------------------
// Answers, written the way SAP Gateway and RAP write them (synthetic copies of recorded shapes)

/** A part holding an HTTP response, with the part headers SAP writes. */
function httpPart(status: string, headers: string[], body = "", mime: string[] = []): string {
  const inner = lines(`HTTP/1.1 ${status}`, ...headers, "", body);
  return lines(
    "Content-Type: application/http",
    `Content-Length: ${bytes(inner)}`,
    "content-transfer-encoding: binary",
    ...mime,
    "",
    inner,
  );
}

/** A multipart body: each part, then the close delimiter. */
function multipart(boundary: string, parts: string[]): string {
  return (
    parts.map((part) => `--${boundary}${CRLF}${part}${CRLF}`).join("") + `--${boundary}--${CRLF}`
  );
}

/** A changeset's answer: a nested multipart, `Content-Length` padded as RAP pads it. */
function changesetPart(boundary: string, parts: string[]): string {
  const inner = multipart(boundary, parts);
  const length = String(bytes(inner)).padStart(12, " ");
  return lines(
    `Content-Type: multipart/mixed; boundary=${boundary}`,
    `Content-Length:${length}`,
    "",
    inner,
  );
}

function batchReply(body: string, boundary: string, status = 202): Response {
  return new Response(body, {
    status,
    headers: { "content-type": `multipart/mixed; boundary=${boundary}`, dataserviceversion: "2.0" },
  });
}

const V2_JSON = ["Content-Type: application/json", "dataserviceversion: 2.0"];
const V2_ERROR = ["Content-Type: application/json;charset=utf-8", "dataserviceversion: 1.0"];
const V4_PART = [
  "Content-Type: application/json;odata.metadata=minimal;charset=utf-8",
  "odata-version: 4.0",
];

function v2Error(code: string, message: string, details: object[] = []): string {
  return JSON.stringify({
    error: {
      code,
      message: { lang: "en", value: message },
      innererror: { transactionid: "T1", errordetails: details },
    },
  });
}

function ok(outcome: ODataBatchOutcome | undefined): ODataResponse {
  if (!outcome?.ok)
    throw new Error(outcome ? `Expected a response: ${outcome.error.message}` : "No outcome");
  return outcome.response;
}

function failed(outcome: ODataBatchOutcome | undefined): ODataError {
  if (!outcome || outcome.ok) throw new Error("Expected an error outcome");
  expect(outcome.error).toBeInstanceOf(ODataError);
  return outcome.error;
}

async function rejection(promise: Promise<unknown>): Promise<ODataError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ODataError);
  return error as ODataError;
}

const READ: ODataRequest = { method: "GET", path: "Orders", query: [["$top", "2"]] };
const COUNT: ODataRequest = {
  method: "GET",
  path: "Orders/$count",
  query: [["$filter", "Status eq 'O'"]],
  headers: { Accept: "text/plain" },
};
const BY_KEY: ODataRequest = { method: "GET", path: "Orders('1')" };
const MISSING: ODataRequest = { method: "GET", path: "Orders('ZZ')" };

function setType(key: string, type: string): ODataRequest {
  return { method: "POST", path: `Orders(${key})/Ns.SetType`, body: { Type: type } };
}

function put(key: string): ODataRequest {
  return { method: "PUT", path: `Orders('${key}')`, body: { Status: "R" } };
}

function remove(key: number): ODataRequest {
  return { method: "DELETE", path: `Orders('${key}')` };
}

// ---------------------------------------------------------------------------------------------

describe("$batch request", () => {
  it("v2: one GET, relative to the service root, with the static query, a CSRF token on the POST", async () => {
    const boundary = "05A2";
    const net = scriptedFetch(
      tokenReply("TOKEN-1"),
      batchReply(
        multipart(boundary, [httpPart("200 OK", V2_JSON, '{"d":{"results":[]}}')]),
        boundary,
      ),
    );
    const transport = v2(net.fetch, { query: { "sap-client": "100" } });
    await transport.sendBatch([{ request: READ }]);

    expect(net.log()).toEqual([
      `HEAD ${ROOT}/?sap-client=100`,
      `POST ${ROOT}/$batch?sap-client=100`,
    ]);
    const call = net.calls[1]!;
    expect(call.headers).toMatchObject({
      accept: "multipart/mixed",
      "x-csrf-token": "TOKEN-1",
      dataserviceversion: "2.0",
      maxdataserviceversion: "2.0",
    });
    expect(call.headers).not.toHaveProperty("prefer");
    expect(sentBody(call)).toBe(
      lines(
        "--batch_B",
        "Content-Type: application/http",
        "Content-Transfer-Encoding: binary",
        "",
        "GET Orders?$top=2&sap-client=100 HTTP/1.1",
        "Accept: application/json",
        "",
        "",
        "--batch_B--",
        "",
      ),
    );
  });

  it("v2: GET, a changeset of MERGE and a body-less import, a count; no Content-ID, MERGE kept under tunnelling", async () => {
    const boundary = "B";
    const net = scriptedFetch(
      batchReply(
        multipart(boundary, [
          httpPart("200 OK", V2_JSON, "{}"),
          changesetPart("C", [
            httpPart("204 No Content", ["dataserviceversion: 2.0"]),
            httpPart("200 OK", V2_JSON, "{}"),
          ]),
          httpPart("200 OK", ["Content-Type: text/plain", "dataserviceversion: 2.0"], "41"),
        ]),
        boundary,
      ),
    );
    const transport = v2(net.fetch, { csrf: false, merge: "tunnel" });
    await transport.sendBatch([
      { request: BY_KEY },
      {
        changeset: [
          { method: "MERGE", path: "Orders('1')", body: { Status: "R" } },
          { method: "POST", path: "ConfirmOrder", query: [["OrderID", "'1'"]] },
        ],
      },
      { request: COUNT },
    ]);

    expect(net.calls[0]!.method).toBe("POST");
    expect(sentBody(net.calls[0]!)).toBe(
      lines(
        "--batch_B",
        "Content-Type: application/http",
        "Content-Transfer-Encoding: binary",
        "",
        "GET Orders('1') HTTP/1.1",
        "Accept: application/json",
        "",
        "",
        "--batch_B",
        "Content-Type: multipart/mixed; boundary=changeset_C1",
        "",
        "--changeset_C1",
        "Content-Type: application/http",
        "Content-Transfer-Encoding: binary",
        "",
        "MERGE Orders('1') HTTP/1.1",
        "Accept: application/json",
        "Content-Type: application/json",
        "Content-Length: 14",
        "",
        '{"Status":"R"}',
        "--changeset_C1",
        "Content-Type: application/http",
        "Content-Transfer-Encoding: binary",
        "",
        "POST ConfirmOrder?OrderID='1' HTTP/1.1",
        "Accept: application/json",
        "",
        "",
        "--changeset_C1--",
        "",
        "--batch_B",
        "Content-Type: application/http",
        "Content-Transfer-Encoding: binary",
        "",
        "GET Orders/$count?$filter=Status%20eq%20'O' HTTP/1.1",
        "Accept: text/plain",
        "",
        "",
        "--batch_B--",
        "",
      ),
    );
  });

  it("v4: Content-ID on every changeset part, numbered across the batch, none on a GET; continue-on-error", async () => {
    const boundary = "R0";
    const net = scriptedFetch(
      batchReply(
        multipart(boundary, [
          httpPart("200 OK", V4_PART, "{}"),
          changesetPart("R1", [
            httpPart("204 No Content", ["odata-version: 4.0"], "", ["content-id: 1"]),
            httpPart("204 No Content", ["odata-version: 4.0"], "", ["content-id: 2"]),
          ]),
          changesetPart("R2", [
            httpPart("204 No Content", ["odata-version: 4.0"], "", ["content-id: 3"]),
          ]),
        ]),
        boundary,
        200,
      ),
    );
    const transport = v4(net.fetch, { csrf: false });
    await transport.sendBatch([
      { request: { method: "GET", path: "Orders(1)" } },
      { changeset: [setType("1", "A"), setType("2", "B")] },
      { changeset: [{ ...setType("3", "C"), headers: { "If-Match": 'W/"3"' } }] },
    ]);

    const call = net.calls[0]!;
    expect(call.url).toBe(`${V4_ROOT}/$batch`);
    expect(call.headers).toMatchObject({
      accept: "multipart/mixed",
      prefer: "odata.continue-on-error",
      "odata-version": "4.0",
    });
    const part = (key: string, type: string, id: string, extra: string[] = []): string[] => [
      `--changeset_C${id === "3" ? 2 : 1}`,
      "Content-Type: application/http",
      "Content-Transfer-Encoding: binary",
      `Content-ID: ${id}`,
      "",
      `POST Orders(${key})/Ns.SetType HTTP/1.1`,
      `Accept: ${V4_JSON}`,
      `Content-Type: ${V4_JSON}`,
      ...extra,
      "Content-Length: 12",
      "",
      `{"Type":"${type}"}`,
    ];
    expect(sentBody(call)).toBe(
      lines(
        "--batch_B",
        "Content-Type: application/http",
        "Content-Transfer-Encoding: binary",
        "",
        "GET Orders(1) HTTP/1.1",
        `Accept: ${V4_JSON}`,
        "",
        "",
        "--batch_B",
        "Content-Type: multipart/mixed; boundary=changeset_C1",
        "",
        ...part("1", "A", "1"),
        ...part("2", "B", "2"),
        "--changeset_C1--",
        "",
        "--batch_B",
        "Content-Type: multipart/mixed; boundary=changeset_C2",
        "",
        ...part("3", "C", "3", ['If-Match: W/"3"']),
        "--changeset_C2--",
        "",
        "--batch_B--",
        "",
      ),
    );
  });

  it("counts Content-Length in UTF-8 bytes", async () => {
    const net = scriptedFetch(
      batchReply(
        multipart("B", [changesetPart("C", [httpPart("201 Created", V2_JSON, "{}")])]),
        "B",
      ),
    );
    const name = "Müller € 😀";
    await v2(net.fetch, { csrf: false }).sendBatch([
      { changeset: [{ method: "POST", path: "Customers", body: { Name: name } }] },
    ]);
    const payload = JSON.stringify({ Name: name });
    expect(payload.length).toBe(22);
    expect(bytes(payload)).toBe(27);
    expect(sentBody(net.calls[0]!)).toContain(`Content-Length: 27${CRLF}${CRLF}${payload}${CRLF}`);
  });

  it("keeps credentials, cookies and the token on the $batch request; repeats only Accept-Language on parts", async () => {
    const session = createSession();
    const net = scriptedFetch(
      tokenReply("T", [["set-cookie", "SAP_SESSIONID=abc; path=/"]]),
      batchReply(multipart("B", [httpPart("200 OK", V2_JSON, "{}")]), "B"),
    );
    await v2(net.fetch, { session, headers: { "sap-trace": "1" } }).sendBatch(
      [
        {
          request: {
            method: "GET",
            path: "Orders('1')",
            headers: {
              Authorization: "Basic eA==",
              Cookie: "x=1",
              "X-CSRF-Token": "own",
              Prefer: "x",
            },
          },
        },
      ],
      { headers: { Authorization: "Basic dXNlcg==", "Accept-Language": "de" } },
    );
    const call = net.calls[1]!;
    expect(call.headers).toMatchObject({
      authorization: "Basic dXNlcg==",
      "accept-language": "de",
      cookie: "SAP_SESSIONID=abc",
      "x-csrf-token": "T",
      "sap-trace": "1",
    });
    expect(sentBody(call)).toBe(
      lines(
        "--batch_B",
        "Content-Type: application/http",
        "Content-Transfer-Encoding: binary",
        "",
        "GET Orders('1') HTTP/1.1",
        "Accept: application/json",
        "Accept-Language: de",
        "Prefer: x",
        "",
        "",
        "--batch_B--",
        "",
      ),
    );
  });

  it("sends nothing for no items, and answers an empty changeset with no outcome", async () => {
    const net = scriptedFetch();
    const transport = v2(net.fetch);
    await expect(transport.sendBatch([])).resolves.toEqual([]);
    await expect(transport.sendBatch([{ changeset: [] }])).resolves.toEqual([[]]);
    net.done();
  });

  it("refuses a maxParts that is no positive integer", () => {
    const fetch = scriptedFetch().fetch;
    for (const maxParts of [0, -1, 1.5, Number.NaN]) {
      expect(() => v2(fetch, { batch: { maxParts } })).toThrow(RangeError);
    }
    expect(DEFAULT_BATCH_PARTS).toBe(100);
  });
});

describe("$batch answer", () => {
  it("v2 202: reads parts by position: JSON with an inline count, a text/plain count, a 404 by key", async () => {
    const boundary = "05A2499828C8E7DBB270288D1AE85BB60";
    const page = '{"d":{"__count":"41","results":[{"OrderID":"1"}]}}';
    const notFound = v2Error("/IWBEP/CM_MGW_RT/020", "Resource not found for segment 'OrderType'");
    const net = scriptedFetch(
      batchReply(
        multipart(boundary, [
          httpPart("200 OK", [...V2_JSON, "cache-control: no-store, no-cache"], page),
          httpPart("200 OK", ["Content-Type: text/plain", "dataserviceversion: 2.0"], "41"),
          httpPart("200 OK", V2_JSON, '{"d":{"results":[]}}'),
          httpPart("404 Not Found", [...V2_ERROR, "sap-cache-control: -u"], notFound),
        ]),
        boundary,
      ),
    );
    const outcomes = await v2(net.fetch, { csrf: false, query: { "sap-client": "100" } }).sendBatch(
      [
        { request: READ },
        { request: COUNT },
        { request: { method: "GET", path: "StatusCodes" } },
        { request: MISSING },
      ],
    );

    expect(outcomes.map((outcome) => outcome.length)).toEqual([1, 1, 1, 1]);
    expect(ok(outcomes[0]![0])).toMatchObject({ status: 200, body: JSON.parse(page) });
    expect(ok(outcomes[1]![0])).toMatchObject({ status: 200, body: "41" });
    expect(ok(outcomes[2]![0]).body).toEqual({ d: { results: [] } });
    const error = failed(outcomes[3]![0]);
    expect(error).toMatchObject({
      kind: "http",
      status: 404,
      code: "/IWBEP/CM_MGW_RT/020",
      message: "Resource not found for segment 'OrderType'",
      request: { method: "GET", url: `${ROOT}/Orders('ZZ')?sap-client=100` },
    });
    expect(error.changeset).toBeUndefined();
  });

  it("v2: a failed changeset is one part, its error given to every request of it by position", async () => {
    const boundary = "72460F";
    const details = [
      {
        ContentID: "",
        code: "ZORDER/308",
        message: "Not authorized to release",
        target: "",
        severity: "error",
      },
      {
        // SAP CAP's v2 adapter names its own Content-IDs here; v2 matches by position, never by them.
        ContentID: "cov2ap_2",
        code: "ZORDER/309",
        message: "Not authorized to confirm",
        target: "",
        severity: "error",
      },
    ];
    const net = scriptedFetch(
      batchReply(
        multipart(boundary, [
          httpPart("200 OK", V2_JSON, '{"d":{"OrderID":"1"}}'),
          httpPart(
            "400 Bad Request",
            V2_ERROR,
            v2Error("ZORDER/308", "Not authorized to release", details),
          ),
          httpPart("200 OK", V2_JSON, '{"d":{"OrderID":"1"}}'),
        ]),
        boundary,
      ),
    );
    const outcomes = await v2(net.fetch, { csrf: false }).sendBatch([
      { request: BY_KEY },
      {
        changeset: [
          { method: "MERGE", path: "Orders('1')", body: { Status: "R" } },
          { method: "POST", path: "ConfirmOrder", query: [["OrderID", "'1'"]] },
        ],
      },
      { request: BY_KEY },
    ]);

    ok(outcomes[0]![0]);
    ok(outcomes[2]![0]);
    const [merge, confirm] = outcomes[1]!.map((outcome) => failed(outcome));
    for (const error of [merge!, confirm!]) {
      expect(error).toMatchObject({
        kind: "http",
        status: 400,
        code: "ZORDER/308",
        message: "Not authorized to release",
        changeset: { size: 2 },
      });
      expect(error.changeset).not.toHaveProperty("contentId");
      expect(error.details.map((detail) => detail.code)).toEqual(["ZORDER/308", "ZORDER/309"]);
      expect(error.details.every((detail) => detail.contentId === undefined)).toBe(true);
    }
    expect(merge!.request).toEqual({ method: "MERGE", url: `${ROOT}/Orders('1')` });
    expect(confirm!.request).toEqual({ method: "POST", url: `${ROOT}/ConfirmOrder?OrderID='1'` });
  });

  it("v2: every changeset of the batch is answered, a failed one included, then the reads after it", async () => {
    const boundary = "981D";
    const net = scriptedFetch(
      batchReply(
        multipart(boundary, [
          changesetPart("981D1", [httpPart("204 No Content", ["dataserviceversion: 2.0"])]),
          httpPart("400 Bad Request", V2_ERROR, v2Error("ZORDER/308", "Not authorized")),
          httpPart("200 OK", ["Content-Type: text/plain"], "7"),
        ]),
        boundary,
      ),
    );
    const outcomes = await v2(net.fetch, { csrf: false }).sendBatch([
      { changeset: [put("1")] },
      { changeset: [put("2")] },
      { request: COUNT },
    ]);
    expect(ok(outcomes[0]![0]).status).toBe(204);
    expect(failed(outcomes[1]![0])).toMatchObject({ status: 400, changeset: { size: 1 } });
    expect(ok(outcomes[2]![0]).body).toBe("7");
  });

  it("v4 200: a nested changeset with padded Content-Length and echoed content-id; messages and ETags per part", async () => {
    const boundary = "2EF2B9760798F9042C24F8A956B7FE7C0";
    const warning = '[{"code":"ORDER/014","message":"Plane type unknown.","numericSeverity":2}]';
    const created = '{"@odata.context":"$metadata#Orders/$entity","ID":"9","Status":"N"}';
    const net = scriptedFetch(
      batchReply(
        multipart(boundary, [
          changesetPart("2EF2B9760798F9042C24F8A956B7FE7C1", [
            httpPart(
              "201 Created",
              [...V4_PART, "location: Orders(ID='9')", 'etag: W/"20260101"'],
              created,
              ["content-id: 1"],
            ),
            httpPart(
              "204 No Content",
              [
                "Content-Length: 0",
                "cache-control: no-cache, no-store, must-revalidate",
                `sap-messages: ${warning}`,
                "odata-version: 4.0",
              ],
              "",
              ["content-id: 2"],
            ),
          ]),
          httpPart("200 OK", V4_PART, '{"ID":"9","Status":"R"}'),
        ]),
        boundary,
        200,
      ),
    );
    const outcomes = await v4(net.fetch, { csrf: false }).sendBatch([
      {
        changeset: [
          { method: "POST", path: "Orders", body: { Status: "N" } },
          { method: "POST", path: "Orders('8')/Ns.Release", body: {} },
        ],
      },
      { request: { method: "GET", path: "Orders('9')" } },
    ]);
    const createdAnswer = ok(outcomes[0]![0]);
    expect(createdAnswer).toMatchObject({ status: 201, body: JSON.parse(created) });
    expect(createdAnswer.headers).toMatchObject({
      etag: 'W/"20260101"',
      location: "Orders(ID='9')",
    });
    const released = ok(outcomes[0]![1]);
    expect(released.status).toBe(204);
    expect(released.body).toBeUndefined();
    expect(released.messages).toEqual([
      { code: "ORDER/014", message: "Plane type unknown.", severity: "info" },
    ]);
    expect(ok(outcomes[1]![0]).body).toEqual({ ID: "9", Status: "R" });
  });

  it("v4: matches a changeset's parts by Content-ID when the service answers out of order", async () => {
    const net = scriptedFetch(
      batchReply(
        multipart("O", [
          changesetPart("O1", [
            httpPart("200 OK", V4_PART, '{"n":2}', ["content-id: 2"]),
            httpPart("200 OK", V4_PART, '{"n":1}', ["content-id: 1"]),
          ]),
        ]),
        "O",
        200,
      ),
    );
    const outcomes = await v4(net.fetch, { csrf: false }).sendBatch([
      {
        changeset: [
          { method: "PATCH", path: "Orders(1)", body: { n: 1 } },
          { method: "PATCH", path: "Orders(2)", body: { n: 2 } },
        ],
      },
    ]);
    expect(outcomes[0]!.map((outcome) => ok(outcome).body)).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it("v4: a failed changeset per the specification: one error part, each request keeping the messages of its Content-ID", async () => {
    const body = JSON.stringify({
      error: {
        code: "ORDER/100",
        message: "The changeset was not applied",
        details: [
          { code: "ORDER/101", message: "Order 1 is locked", "@Core.ContentID": "1" },
          {
            code: "ORDER/102",
            message: "Order 2 is closed",
            "@Core.ContentID": "2",
            target: "Status",
          },
          { code: "ORDER/103", message: "Try again later" },
        ],
      },
    });
    const net = scriptedFetch(
      batchReply(multipart("F", [httpPart("400 Bad Request", V4_PART, body)]), "F", 200),
    );
    const outcomes = await v4(net.fetch, { csrf: false }).sendBatch([
      {
        changeset: [
          { method: "POST", path: "Orders(1)/Ns.Release", body: {} },
          { method: "POST", path: "Orders(2)/Ns.Release", body: {} },
        ],
      },
    ]);
    const [first, second] = outcomes[0]!.map((outcome) => failed(outcome));
    expect(first).toMatchObject({
      status: 400,
      code: "ORDER/100",
      message: "The changeset was not applied",
      changeset: { size: 2, contentId: "1" },
      request: { method: "POST", url: `${V4_ROOT}/Orders(1)/Ns.Release` },
    });
    expect(first!.details.map((detail) => detail.code)).toEqual(["ORDER/101", "ORDER/103"]);
    expect(first!.details[0]!.contentId).toBe("1");
    expect(second).toMatchObject({ changeset: { size: 2, contentId: "2" } });
    expect(second!.details.map((detail) => detail.code)).toEqual(["ORDER/102", "ORDER/103"]);
  });

  it("tolerates LF-only line ends", async () => {
    const body = multipart("L", [
      httpPart("200 OK", V2_JSON, '{"d":{"OrderID":"1"}}'),
      changesetPart("L1", [httpPart("204 No Content", [])]),
    ]).replace(/\r\n/g, "\n");
    expect(body).not.toContain("\r");
    const net = scriptedFetch(batchReply(body, "L"));
    const outcomes = await v2(net.fetch, { csrf: false }).sendBatch([
      { request: BY_KEY },
      { changeset: [{ method: "DELETE", path: "Orders('2')" }] },
    ]);
    expect(ok(outcomes[0]![0]).body).toEqual({ d: { OrderID: "1" } });
    expect(ok(outcomes[1]![0]).status).toBe(204);
  });

  it("keeps a body that holds empty lines, splitting at the first one only", async () => {
    const note = lines("first line", "", "", "after two empty lines");
    const net = scriptedFetch(
      batchReply(multipart("E", [httpPart("200 OK", ["Content-Type: text/plain"], note)]), "E"),
    );
    const outcomes = await v2(net.fetch, { csrf: false }).sendBatch([
      { request: { method: "GET", path: "Notes('1')/$value", headers: { Accept: "text/plain" } } },
    ]);
    expect(ok(outcomes[0]![0]).body).toBe(note);
  });

  it("rejects an HTML login page as unexpected content", async () => {
    const net = scriptedFetch(
      text(
        "<!DOCTYPE html><html><head><title>Logon</title></head><body></body></html>",
        "text/html",
        { status: 200 },
      ),
    );
    const error = await rejection(v2(net.fetch, { csrf: false }).sendBatch([{ request: READ }]));
    expect(error).toMatchObject({ kind: "unexpected-content", status: 200 });
    expect(error.message).toContain("Logon");
  });

  it("rejects a 2xx answer that is no multipart", async () => {
    const net = scriptedFetch(json({ d: {} }, { status: 200 }));
    const error = await rejection(v2(net.fetch, { csrf: false }).sendBatch([{ request: READ }]));
    expect(error).toMatchObject({
      kind: "unexpected-content",
      request: { method: "POST", url: `${ROOT}/$batch` },
    });
  });

  it("rejects a batch refused as a whole: 400 with an XML error and no content type", async () => {
    const xml =
      '<?xml version="1.0" encoding="utf-8"?><error xmlns="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">' +
      '<code>0050569240</code><message xml:lang="en">Batch request payload is invalid</message></error>';
    const net = scriptedFetch(
      new Response(xml, { status: 400, headers: { dataserviceversion: "1.0" } }),
    );
    const error = await rejection(v2(net.fetch, { csrf: false }).sendBatch([{ request: READ }]));
    expect(error).toMatchObject({
      kind: "http",
      status: 400,
      code: "0050569240",
      message: "Batch request payload is invalid",
    });
    expect(error.hint).toBeUndefined();
  });

  it("rejects a batch refused as a whole: v4 400 JSON and 415", async () => {
    const refusal = (status: number, message: string): Response =>
      json(
        { error: { code: "/IWCOR/CX_OD", message } },
        { status, type: "application/json;odata.metadata=minimal;charset=utf-8" },
      );
    const net = scriptedFetch(
      refusal(400, "Missing Content-ID header in request within a change set"),
      refusal(
        415,
        "The server is refusing to process the request because the entity has an unsupported format",
      ),
    );
    const transport = v4(net.fetch, { csrf: false });
    const items = [{ changeset: [{ method: "POST", path: "Orders", body: {} } as ODataRequest] }];
    expect(await rejection(transport.sendBatch(items))).toMatchObject({
      status: 400,
      message: "Missing Content-ID header in request within a change set",
    });
    expect(await rejection(transport.sendBatch(items))).toMatchObject({ status: 415 });
  });

  it("names a service without a $batch endpoint: 404, 405, 501", async () => {
    for (const status of [404, 405, 501]) {
      const net = scriptedFetch(text("no batch here", "text/plain", { status }));
      const error = await rejection(v2(net.fetch, { csrf: false }).sendBatch([{ request: READ }]));
      expect(error).toMatchObject({
        kind: "http",
        status,
        hint: "batch-unsupported",
        message: "no batch here",
      });
    }
  });
});

describe("$batch delivery", () => {
  it("fetches the token again and sends the batch once more on 403 Required, with the same body", async () => {
    const answer = multipart("B", [httpPart("200 OK", V2_JSON, "{}")]);
    const net = scriptedFetch(
      tokenReply("OLD"),
      tokenRequired(),
      tokenReply("NEW"),
      batchReply(answer, "B"),
    );
    const outcomes = await v2(net.fetch).sendBatch([{ request: READ }]);
    expect(ok(outcomes[0]![0]).status).toBe(200);
    expect(net.log()).toEqual([
      `HEAD ${ROOT}/`,
      `POST ${ROOT}/$batch`,
      `HEAD ${ROOT}/`,
      `POST ${ROOT}/$batch`,
    ]);
    expect(net.calls[1]!.headers["x-csrf-token"]).toBe("OLD");
    expect(net.calls[3]!.headers["x-csrf-token"]).toBe("NEW");
    expect(net.calls[3]!.body).toBe(net.calls[1]!.body);
  });

  it("fails with the csrf kind when the second token is refused too", async () => {
    const net = scriptedFetch(tokenReply("A"), tokenRequired(), tokenReply("B"), tokenRequired());
    const error = await rejection(v2(net.fetch).sendBatch([{ request: READ }]));
    expect(error.kind).toBe("csrf");
    net.done();
  });

  it("v4: sends again only what a service left unanswered when it stopped at a failure", async () => {
    const failure = JSON.stringify({ error: { code: "E", message: "Order 2 is broken" } });
    const net = scriptedFetch(
      batchReply(
        multipart("S", [
          httpPart("200 OK", V4_PART, '{"n":1}'),
          httpPart("500 Internal Server Error", V4_PART, failure),
        ]),
        "S",
        200,
      ),
      batchReply(
        multipart("T", [
          changesetPart("T1", [httpPart("204 No Content", [], "", ["content-id: 1"])]),
          httpPart("200 OK", V4_PART, '{"n":4}'),
        ]),
        "T",
        200,
      ),
    );
    const outcomes = await v4(net.fetch, { csrf: false }).sendBatch([
      { request: { method: "GET", path: "Orders(1)" } },
      { request: { method: "GET", path: "Orders(2)" } },
      { changeset: [{ method: "DELETE", path: "Orders(3)" }] },
      { request: { method: "GET", path: "Orders(4)" } },
    ]);
    net.done();
    const resent = sentBody(net.calls[1]!);
    expect(resent).not.toContain("Orders(1)");
    expect(resent).not.toContain("Orders(2)");
    expect(resent).toContain(lines("Content-ID: 1", "", "DELETE Orders(3) HTTP/1.1"));
    expect(resent).toContain("GET Orders(4) HTTP/1.1");
    expect(ok(outcomes[0]![0]).body).toEqual({ n: 1 });
    expect(failed(outcomes[1]![0])).toMatchObject({ status: 500, message: "Order 2 is broken" });
    expect(ok(outcomes[2]![0]).status).toBe(204);
    expect(ok(outcomes[3]![0]).body).toEqual({ n: 4 });
  });

  it("splits at maxParts into consecutive batches and never splits a changeset", async () => {
    const one = (boundary: string, count: number): Response =>
      batchReply(
        multipart(
          boundary,
          Array.from({ length: count }, () => httpPart("200 OK", V2_JSON, "{}")),
        ),
        boundary,
      );
    const net = scriptedFetch(
      one("A", 2),
      batchReply(
        multipart("B", [
          changesetPart(
            "B1",
            [1, 2, 3].map(() => httpPart("204 No Content", [])),
          ),
        ]),
        "B",
      ),
      one("C", 1),
    );
    const outcomes = await v2(net.fetch, { csrf: false, batch: { maxParts: 2 } }).sendBatch([
      { request: READ },
      { request: BY_KEY },
      { changeset: [remove(1), remove(2), remove(3)] },
      { request: MISSING },
    ]);
    net.done();
    const sent = net.calls.map((call) => (sentBody(call).match(/ HTTP\/1\.1\r\n/g) ?? []).length);
    expect(sent).toEqual([2, 3, 1]);
    expect(outcomes.map((outcome) => outcome.map((each) => ok(each).status))).toEqual([
      [200],
      [200],
      [204, 204, 204],
      [200],
    ]);
  });

  it("gives the failure of a later batch to the items still without an answer, keeping the answered ones", async () => {
    const net = scriptedFetch(
      batchReply(multipart("A", [httpPart("200 OK", V2_JSON, "{}")]), "A"),
      new TypeError("fetch failed"),
    );
    const outcomes = await v2(net.fetch, { csrf: false, batch: { maxParts: 1 } }).sendBatch([
      { request: READ },
      {
        changeset: [
          { method: "DELETE", path: "Orders('1')" },
          { method: "DELETE", path: "Orders('2')" },
        ],
      },
    ]);
    expect(ok(outcomes[0]![0]).status).toBe(200);
    const errors = outcomes[1]!.map((outcome) => failed(outcome));
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatchObject({ kind: "network" });
    expect(errors[1]).toBe(errors[0]);
  });

  it("rejects when the first batch fails as a whole", async () => {
    const net = scriptedFetch(new TypeError("fetch failed"));
    const error = await rejection(
      v2(net.fetch, { csrf: false, batch: { maxParts: 1 } }).sendBatch([
        { request: READ },
        { request: BY_KEY },
      ]),
    );
    expect(error.kind).toBe("network");
    net.done();
  });
});

/** A multipart body cut off before its close delimiter. */
function cutOff(boundary: string, parts: string[]): string {
  return parts.map((part) => `--${boundary}${CRLF}${part}${CRLF}`).join("");
}

const CREATE = (n: number): ODataRequest => ({ method: "POST", path: "Orders", body: { n } });

describe("$batch answers that end early", () => {
  it("v2: sends nothing again; a request without a part fails as one that may have run", async () => {
    const created = httpPart("201 Created", V2_JSON, "{}");
    const net = scriptedFetch(batchReply(multipart("A", [changesetPart("A1", [created])]), "A"));
    const outcomes = await v2(net.fetch, { csrf: false }).sendBatch([
      { changeset: [CREATE(1)] },
      { changeset: [CREATE(2)] },
      { request: READ },
    ]);
    net.done();
    expect(ok(outcomes[0]![0]).status).toBe(201);
    for (const outcome of [outcomes[1]![0], outcomes[2]![0]]) {
      const error = failed(outcome);
      expect(error.kind).toBe("unexpected-content");
      expect(error.message).toContain("may have run");
    }
    expect(failed(outcomes[1]![0]).request).toEqual({ method: "POST", url: `${ROOT}/Orders` });
  });

  it("v4: an answer cut off before its close delimiter sends nothing again", async () => {
    const created = httpPart("201 Created", V4_PART, "{}", ["content-id: 1"]);
    const net = scriptedFetch(batchReply(cutOff("A", [changesetPart("A1", [created])]), "A", 200));
    const outcomes = await v4(net.fetch, { csrf: false }).sendBatch([
      { changeset: [CREATE(1)] },
      { changeset: [CREATE(2)] },
    ]);
    net.done();
    expect(ok(outcomes[0]![0]).status).toBe(201);
    expect(failed(outcomes[1]![0])).toMatchObject({ kind: "unexpected-content" });
    expect(failed(outcomes[1]![0]).message).toContain("may have run");
  });

  it("wraps a failure that is no ODataError in a later batch, keeping the answers so far", async () => {
    let calls = 0;
    const hookError = new Error("token service down");
    const net = scriptedFetch(batchReply(multipart("A", [httpPart("200 OK", V2_JSON, "{}")]), "A"));
    const transport = v2(net.fetch, {
      csrf: false,
      batch: { maxParts: 1 },
      headers: () => {
        calls += 1;
        if (calls > 1) throw hookError;
        return {};
      },
    });
    const outcomes = await transport.sendBatch([
      { request: READ },
      { changeset: [CREATE(1), CREATE(2)] },
      { request: BY_KEY },
    ]);
    expect(ok(outcomes[0]![0]).status).toBe(200);
    const errors = [...outcomes[1]!, ...outcomes[2]!].map((outcome) => failed(outcome));
    expect(errors).toHaveLength(3);
    expect(errors[0]).toMatchObject({
      kind: "network",
      status: 0,
      request: { method: "POST", url: `${ROOT}/$batch` },
    });
    expect(errors[0]!.message).toContain("token service down");
    expect(errors[0]!.cause).toBe(hookError);
    expect(errors.every((error) => error === errors[0])).toBe(true);
  });
});

describe("$batch request headers", () => {
  it("keeps the caller's Accept, Content-Type and Prefer off the $batch request", async () => {
    const answer = (boundary: string): Response =>
      batchReply(multipart(boundary, [httpPart("200 OK", V2_JSON, "{}")]), boundary, 200);
    const net = scriptedFetch(answer("A"), answer("B"));
    const headers = {
      Accept: "application/json",
      "content-type": "text/plain",
      PREFER: "return=minimal",
    };
    await v4(net.fetch, { csrf: false }).sendBatch([{ request: READ }], { headers });
    await v2(net.fetch, { csrf: false }).sendBatch([{ request: READ }], { headers });
    const [first, second] = net.calls;
    expect(first!.headers).toMatchObject({
      accept: "multipart/mixed",
      prefer: "odata.continue-on-error",
    });
    expect(first!.headers["content-type"]).toMatch(/^multipart\/mixed; boundary=batch_/);
    expect(second!.headers.accept).toBe("multipart/mixed");
    expect(second!.headers["content-type"]).toMatch(/^multipart\/mixed; boundary=batch_/);
    expect(second!.headers).not.toHaveProperty("prefer");
  });
});

describe("$batch answer edge cases", () => {
  it("reads a nested boundary that extends the outer one (A-1 inside A)", async () => {
    const net = scriptedFetch(
      batchReply(
        multipart("A", [
          changesetPart("A-1", [httpPart("204 No Content", []), httpPart("204 No Content", [])]),
        ]),
        "A",
      ),
    );
    const outcomes = await v2(net.fetch, { csrf: false }).sendBatch([
      { changeset: [remove(1), remove(2)] },
    ]);
    expect(outcomes[0]!.map((outcome) => ok(outcome).status)).toEqual([204, 204]);
  });

  it("keeps a body that names the boundary in the middle of a line", async () => {
    const note = '{"note":"text with --B in it","next":"--B--"}';
    const net = scriptedFetch(
      batchReply(
        multipart("B", [
          httpPart("200 OK", ["Content-Type: application/json"], note),
          httpPart("200 OK", V2_JSON, "{}"),
        ]),
        "B",
      ),
    );
    const outcomes = await v2(net.fetch, { csrf: false }).sendBatch([
      { request: BY_KEY },
      { request: READ },
    ]);
    expect(ok(outcomes[0]![0]).body).toEqual(JSON.parse(note));
    expect(ok(outcomes[1]![0]).body).toEqual({});
  });

  it("reads a part header named like a member of Object.prototype as its own", async () => {
    const net = scriptedFetch(
      batchReply(
        multipart("P", [
          httpPart("200 OK", [...V2_JSON, "Constructor: a", "__proto__: b", "X-Next: c"], "{}"),
        ]),
        "P",
      ),
    );
    const outcomes = await v2(net.fetch, { csrf: false }).sendBatch([{ request: READ }]);
    const { headers } = ok(outcomes[0]![0]);
    expect(headers.constructor).toBe("a");
    expect(headers["x-next"]).toBe("c");
    expect(Object.getPrototypeOf(headers)).toBe(Object.prototype);
    expect(Object.keys(headers)).toEqual([
      "content-type",
      "dataserviceversion",
      "constructor",
      "x-next",
    ]);
  });

  it("fails a part it cannot read as unexpected content of that request alone", async () => {
    const garbage = lines("Content-Type: application/http", "", "not an HTTP response", "", "{}");
    const net = scriptedFetch(
      batchReply(multipart("U", [garbage, httpPart("200 OK", V2_JSON, "{}")]), "U"),
    );
    const outcomes = await v2(net.fetch, { csrf: false }).sendBatch([
      { request: BY_KEY },
      { request: READ },
    ]);
    expect(failed(outcomes[0]![0])).toMatchObject({
      kind: "unexpected-content",
      status: 0,
      request: { method: "GET", url: `${ROOT}/Orders('1')` },
    });
    // No redirect: an answer that cannot be read, nothing more.
    expect(failed(outcomes[0]![0]).hint).toBeUndefined();
    expect(ok(outcomes[1]![0]).status).toBe(200);
  });

  it("fails a request whose part is missing from its changeset's answer", async () => {
    const net = scriptedFetch(
      batchReply(multipart("M", [changesetPart("M1", [httpPart("204 No Content", [])])]), "M"),
    );
    const outcomes = await v2(net.fetch, { csrf: false }).sendBatch([
      { changeset: [remove(1), remove(2)] },
    ]);
    net.done();
    expect(ok(outcomes[0]![0]).status).toBe(204);
    expect(failed(outcomes[0]![1])).toMatchObject({
      kind: "unexpected-content",
      request: { method: "DELETE", url: `${ROOT}/Orders('2')` },
    });
  });

  it("v4: matches by position when any part of a changeset lacks a Content-ID", async () => {
    const net = scriptedFetch(
      batchReply(
        multipart("P", [
          changesetPart("P1", [
            httpPart("200 OK", V4_PART, '{"n":1}', ["content-id: 2"]),
            httpPart("200 OK", V4_PART, '{"n":2}'),
          ]),
        ]),
        "P",
        200,
      ),
    );
    const outcomes = await v4(net.fetch, { csrf: false }).sendBatch([
      {
        changeset: [
          { method: "PATCH", path: "Orders(1)", body: { n: 1 } },
          { method: "PATCH", path: "Orders(2)", body: { n: 2 } },
        ],
      },
    ]);
    expect(outcomes[0]!.map((outcome) => ok(outcome).body)).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it("takes a single 2xx part as the answer of a changeset of one", async () => {
    const net = scriptedFetch(
      batchReply(multipart("S", [httpPart("201 Created", V4_PART, '{"ID":"7"}')]), "S", 200),
    );
    const outcomes = await v4(net.fetch, { csrf: false }).sendBatch([{ changeset: [CREATE(7)] }]);
    expect(ok(outcomes[0]![0])).toMatchObject({ status: 201, body: { ID: "7" } });
  });

  it("gives a 412 part as the single call's error, with the part's ETag", async () => {
    const stale = JSON.stringify({
      error: { code: "PRECONDITION", message: "The entity was changed" },
    });
    const net = scriptedFetch(
      batchReply(
        multipart("E", [
          changesetPart("E1", [
            httpPart("412 Precondition Failed", [...V4_PART, 'etag: W/"5"'], stale, [
              "content-id: 1",
            ]),
          ]),
        ]),
        "E",
        200,
      ),
    );
    const outcomes = await v4(net.fetch, { csrf: false }).sendBatch([
      {
        changeset: [
          { method: "PATCH", path: "Orders(1)", body: { n: 1 }, headers: { "If-Match": 'W/"4"' } },
        ],
      },
    ]);
    const error = failed(outcomes[0]![0]);
    expect(error).toMatchObject({ kind: "http", status: 412, message: "The entity was changed" });
    expect(error.headers.etag).toBe('W/"5"');
    expect(error.changeset).toBeUndefined();
  });
});
