import { ClientError, ClientValidationError, TransportError } from "@atscript/db-client";
import {
  ODataError,
  ODataPayloadError,
  ODataQueryError,
  ODataServiceError,
  ODataValueError,
} from "@atscript/odata";
import { describe, expect, it } from "vite-plus/test";

import {
  createODataClientFactory,
  messagePath,
  ODataClient,
  toClientError,
  unsupportedOperation,
} from "../index";
import {
  features,
  fixture,
  fixtureXml,
  gateway,
  GATEWAY_ROOT,
  json,
  model,
  rejection,
  scriptedFetch,
  text,
  TRIPPIN,
  tripPin,
  v2Rows,
  type Fixture,
  type Reply,
} from "./helpers";

const request = { method: "GET", url: `${GATEWAY_ROOT}/OrderSet` };

function orders(script: Reply[]): Fixture & { client: ODataClient } {
  const fixture = gateway(script);
  const client = new ODataClient({
    service: fixture.service,
    entitySet: "OrderSet",
    type: fixture.types.Order!,
  });
  return { ...fixture, client };
}

const byCustomer = { filter: { CustomerId: "C1" } };

describe("toClientError: what the query layer refuses", () => {
  it("becomes the 400 a Moost server answers: INVALID_QUERY, moost-db's code on the one entry", () => {
    const error = toClientError(
      new ODataQueryError("NOT_FILTERABLE", '"CustomerName" cannot be used in a filter', {
        path: "CustomerName",
      }),
    ) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(400);
    expect(error.message).toBe('"CustomerName" cannot be used in a filter');
    expect(error.body).toEqual({
      message: '"CustomerName" cannot be used in a filter',
      statusCode: 400,
      code: "INVALID_QUERY",
      errors: [
        {
          path: "CustomerName",
          message: '"CustomerName" cannot be used in a filter',
          code: "FIELD_NOT_PERMITTED",
          params: { field: "CustomerName", op: "filter" },
        },
      ],
    });
    expect(error.errors).toHaveLength(1);
  });

  it("uses an empty path for a refusal about the read as a whole", () => {
    const error = toClientError(
      new ODataQueryError("NOT_COUNTABLE", "CustomerSet does not support counting"),
    ) as ClientError;
    expect(error.body.errors).toEqual([
      { path: "", message: "CustomerSet does not support counting", code: "NOT_COUNTABLE" },
    ]);
  });

  const refusals: [string, Record<string, unknown>, string, string, Record<string, unknown>?][] = [
    [
      "a filter on a non-filterable field",
      { filter: { CustomerName: "x" } },
      "FIELD_NOT_PERMITTED",
      "CustomerName",
      { field: "CustomerName", op: "filter" },
    ],
    [
      "a sort by a non-sortable field",
      { ...byCustomer, controls: { $sort: { CustomerName: 1 } } },
      "FIELD_NOT_PERMITTED",
      "CustomerName",
      { field: "CustomerName", op: "sort" },
    ],
    [
      "an unknown field",
      { filter: { CustomerId: "C1", Nope: 1 } },
      "UNKNOWN_FIELD",
      "Nope",
      { field: "Nope" },
    ],
    [
      "an unknown relation",
      { ...byCustomer, controls: { $with: [{ name: "Nope" }] } },
      "UNKNOWN_RELATION",
      "$with",
      { relation: "Nope" },
    ],
    [
      "an operator OData has no equivalent for",
      { filter: { CustomerId: "C1", Status: { $size: 2 } } },
      "UNSUPPORTED_FILTER",
      "Status",
    ],
    [
      "a pattern on a number",
      { filter: { CustomerId: "C1", NetAmount: { $regex: "/^1/" } } },
      "UNSUPPORTED_REGEX",
      "NetAmount",
    ],
    [
      "a value that is none of the field's type",
      { filter: { CustomerId: "C1", NetAmount: "plenty" } },
      "INVALID_VALUE",
      "NetAmount",
    ],
    [
      "an aggregation control",
      { ...byCustomer, controls: { $groupBy: ["Country"] } },
      "UNSUPPORTED_CONTROL",
      "$groupBy",
    ],
    [
      "a vector search control",
      { ...byCustomer, controls: { $vector: "embedding" } },
      "UNSUPPORTED_CONTROL",
      "$vector",
    ],
  ];

  it.each(refusals)(
    "%s: 400 INVALID_QUERY, the entry's code, field path, no call",
    async (_, query, code, path, params) => {
      const { client, net } = orders([]);
      const error = (await rejection(() => client.query(query as never))) as ClientError;
      expect(error).toBeInstanceOf(ClientError);
      expect(error.status).toBe(400);
      expect(error.body.statusCode).toBe(400);
      expect(error.body.code).toBe("INVALID_QUERY");
      expect(error.errors).toEqual([
        { path, message: error.message, code, ...(params ? { params } : {}) },
      ]);
      expect(net.calls).toEqual([]);
    },
  );

  // OData has no length comparison: `$size` is no `/$count` filter, on a collection property
  // either (the table above has it on a plain property).
  it("refuses $size on a collection property, without a call", async () => {
    const fixture = tripPin([]);
    const client = new ODataClient({
      service: fixture.service,
      entitySet: "People",
      type: fixture.types.Person!,
    });
    const error = (await rejection(() =>
      client.query({ filter: { Emails: { $size: 0 } } } as never),
    )) as ClientError;
    expect(error.status).toBe(400);
    expect(error.body.code).toBe("INVALID_QUERY");
    expect(error.errors).toEqual([
      { path: "Emails", message: error.message, code: "UNSUPPORTED_FILTER" },
    ]);
    expect(fixture.net.calls).toEqual([]);
  });

  it("refuses free-text search on a set that has none", async () => {
    const fixture = features([]);
    const client = new ODataClient({
      service: fixture.service,
      entitySet: "Orders",
      type: fixture.types.Order!,
    });
    const error = (await rejection(() =>
      client.query({ filter: { status: "open" }, controls: { $search: "x" } } as never),
    )) as ClientError;
    expect(error.status).toBe(400);
    expect(error.body.code).toBe("INVALID_QUERY");
    expect(error.errors).toEqual([{ path: "", message: error.message, code: "NOT_SEARCHABLE" }]);
  });
});

describe("toClientError: what the service answers", () => {
  it("keeps the HTTP status and the service's code and message", async () => {
    const { client } = orders([
      json(
        { error: { code: "SY/530", message: { lang: "en", value: "No authorization" } } },
        { status: 403 },
      ),
    ]);
    const error = (await rejection(() => client.query(byCustomer))) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(403);
    expect(error.body).toEqual({
      message: "No authorization",
      statusCode: 403,
      code: "SY/530",
      errors: [],
    });
  });

  it("maps the targets of a Gateway v2 error to field paths", async () => {
    const { client } = orders([
      json(
        {
          error: {
            code: "ZORDERS/012",
            message: { lang: "en", value: "The order cannot be read" },
            innererror: {
              errordetails: [
                {
                  code: "ZORDERS/012",
                  message: "The order cannot be read",
                  propertyref: "",
                  severity: "error",
                },
                {
                  code: "ZORDERS/030",
                  message: "Customer C1 is blocked",
                  propertyref: "CustomerId",
                  severity: "error",
                },
                {
                  code: "ZORDERS/031",
                  message: "Quantity exceeds the limit",
                  target: "OrderSet('1')/Items(OrderId='1',ItemNo='10')/Product",
                  severity: "error",
                },
                {
                  code: "ZORDERS/090",
                  message: "The period is about to close",
                  target: "PostingPeriod",
                  severity: "warning",
                },
              ],
            },
          },
        },
        { status: 400 },
      ),
    ]);
    const error = (await rejection(() => client.query(byCustomer))) as ClientError;
    // A 400 of the service is what a Moost server answers with INVALID_QUERY; the service's codes
    // stay on the entries.
    expect(error.status).toBe(400);
    expect(error.body.code).toBe("INVALID_QUERY");
    // The warning is no error of a field. The first detail repeats the leading message without a
    // target: that message is the body's `message`, listed once at "" with the service's code.
    expect(error.message).toBe("The order cannot be read");
    expect(error.errors).toEqual([
      { path: "", message: "The order cannot be read", code: "ZORDERS/012" },
      { path: "CustomerId", message: "Customer C1 is blocked", code: "ZORDERS/030" },
      { path: "Items.Product", message: "Quantity exceeds the limit", code: "ZORDERS/031" },
    ]);
  });

  it("maps the target of a v4 error and of its details, additional targets included", () => {
    const { model } = features();
    const error = toClientError(
      new ODataError({
        kind: "http",
        status: 422,
        message: "The ship-to city is unknown",
        code: "ZV4/001",
        target: "shipTo/city",
        request,
        details: [
          {
            code: "ZV4/002",
            message: "Quantity needs a unit",
            target: "quantity",
            additionalTargets: ["uom"],
          },
          { message: "Not about a field", target: "$filter" },
        ],
      }),
      { model, entitySet: "Orders" },
    ) as ClientError;
    expect(error.status).toBe(422);
    expect(error.errors).toEqual([
      { path: "shipTo.city", message: "The ship-to city is unknown", code: "ZV4/001" },
      { path: "quantity", message: "Quantity needs a unit", code: "ZV4/002" },
      { path: "uom", message: "Quantity needs a unit", code: "ZV4/002" },
      { path: "", message: "Not about a field" },
    ]);
  });

  it("reads a redirect of a write as 401, an unreadable $batch part (status 0 as well) as a TransportError", () => {
    const lineOf = { method: "POST", url: `${GATEWAY_ROOT}/OrderSet` };
    const redirect = toClientError(
      new ODataError({
        kind: "unexpected-content",
        status: 0,
        message: "The service answered the POST with a redirect, which is not followed",
        request: lineOf,
        hint: "redirected",
      }),
    ) as ClientError;
    expect(redirect).toBeInstanceOf(ClientError);
    expect([redirect.status, redirect.body.code]).toEqual([401, "UNEXPECTED_CONTENT"]);
    // What the transport makes of a part of a $batch answer it cannot read.
    const unreadable = toClientError(
      new ODataError({
        kind: "unexpected-content",
        status: 0,
        message: "The $batch answer for this request cannot be read",
        request: { method: "GET", url: `${GATEWAY_ROOT}/OrderSet('1')` },
      }),
    );
    expect(unreadable).toBeInstanceOf(TransportError);
    expect(unreadable).not.toBeInstanceOf(ClientError);
  });

  it("reads a login page as 401", async () => {
    const { client } = orders([
      text(
        "<!DOCTYPE html><html><head><title>Logon</title></head><body></body></html>",
        "text/html",
      ),
    ]);
    const error = (await rejection(() => client.query(byCustomer))) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(401);
    expect(error.body).toEqual({
      message: expect.stringContaining('received an HTML page ("Logon")'),
      statusCode: 401,
      code: "UNEXPECTED_CONTENT",
      errors: [],
    });
  });

  it("gives no verdict for a 2xx answer that is unreadable but no page", async () => {
    const { client } = orders([text("{ not json", "application/json")]);
    const error = (await rejection(() => client.query(byCustomer))) as TransportError;
    expect(error).toBeInstanceOf(TransportError);
    expect(error.message).toContain("declared as JSON but cannot be parsed");
    expect(error.aborted).toBe(false);
  });

  it("keeps a real 401 a 401", async () => {
    const { client } = orders([text("Unauthorized", "text/plain", { status: 401 })]);
    const error = (await rejection(() => client.pages(byCustomer))) as ClientError;
    expect(error.status).toBe(401);
    expect(error.body.message).toBe("Unauthorized");
    expect(error.body).not.toHaveProperty("code");
  });

  it("answers a 404 of a collection read as a ClientError, not as an empty list", async () => {
    const { client } = orders([text("Not found", "text/plain", { status: 404 })]);
    const error = (await rejection(() => client.query(byCustomer))) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(404);
  });

  it("treats a still-refused CSRF token like the 403 it is", () => {
    const error = toClientError(
      new ODataError({
        kind: "csrf",
        status: 403,
        message: "CSRF token validation failed",
        request: { method: "POST", url: `${GATEWAY_ROOT}/OrderSet` },
      }),
    ) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(403);
    expect(error.body).toEqual({
      message: "CSRF token validation failed",
      statusCode: 403,
      errors: [],
    });
  });
});

describe("toClientError: no verdict", () => {
  it("turns a network failure into a TransportError with the cause", async () => {
    const cause = new TypeError("fetch failed");
    const { client } = orders([cause]);
    const error = (await rejection(() => client.query(byCustomer))) as TransportError;
    expect(error).toBeInstanceOf(TransportError);
    expect(error).not.toBeInstanceOf(ClientError);
    expect(error.method).toBe("GET");
    expect(error.url).toContain(`${GATEWAY_ROOT}/OrderSet?`);
    expect(error.message).toContain("Network error: fetch failed");
    expect(error.cause).toBe(cause);
    expect(error.aborted).toBe(false);
  });

  it("turns an aborted call into a TransportError that says so", async () => {
    const controller = new AbortController();
    const { client } = orders([
      () => {
        controller.abort();
        throw new DOMException("The operation was aborted", "AbortError");
      },
    ]);
    const error = (await rejection(() =>
      client.query(byCustomer, { signal: controller.signal }),
    )) as TransportError;
    expect(error).toBeInstanceOf(TransportError);
    expect(error.aborted).toBe(true);
  });

  it("answers a call aborted while the service still connects at once, and leaves the others", async () => {
    let answer!: (response: Response) => void;
    const metadata = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const net = scriptedFetch(() => metadata, v2Rows([]));
    const odata = createODataClientFactory({
      services: [{ name: "orders", baseUrl: GATEWAY_ROOT, fetch: net.fetch }],
    });
    const customers = () => odata("/odata/orders/CustomerSet");
    const controller = new AbortController();
    const { signal } = controller;
    const left = customers().query({}, { signal });
    const operation = odata.callByName("GetOpenOrderCount", {}, { signal });
    const other = customers().query();
    controller.abort();
    for (const call of [left, operation, customers().query({}, { signal })]) {
      const error = (await rejection(() => call)) as TransportError;
      expect(error).toBeInstanceOf(TransportError);
      expect(error.aborted).toBe(true);
    }
    answer(text(fixtureXml("gateway-v2-synthetic.xml"), "application/xml"));
    expect(await other).toEqual([]);
    expect(net.calls).toHaveLength(2);
  });

  it("reports a timeout and an abort without a recognizable cause as aborted too", () => {
    const timedOut = toClientError(
      new ODataError({ kind: "aborted", status: 0, message: "The request timed out", request }),
    ) as TransportError;
    expect(timedOut.aborted).toBe(true);
    expect((timedOut.cause as Error).name).toBe("TimeoutError");

    const aborted = toClientError(
      new ODataError({
        kind: "aborted",
        status: 0,
        message: "The request was aborted",
        request,
        cause: "navigated away",
      }),
    ) as TransportError;
    expect(aborted.aborted).toBe(true);
    expect((aborted.cause as Error).name).toBe("AbortError");
  });

  it("turns an answer that is no OData payload into a TransportError", async () => {
    const { client } = orders([json({ unexpected: true })]);
    const error = (await rejection(() => client.query(byCustomer))) as TransportError;
    expect(error).toBeInstanceOf(TransportError);
    expect(error.cause).toBeInstanceOf(ODataPayloadError);
    expect(error.aborted).toBe(false);
  });

  it("answers a value that cannot be written as a literal 400 INVALID_QUERY, as a Moost server does", () => {
    const value = toClientError(
      new ODataValueError("INVALID_VALUE", "bad value", { property: "OrderId" }),
    ) as ClientError;
    expect(value).toBeInstanceOf(ClientError);
    expect(value.body).toEqual({
      message: "bad value",
      statusCode: 400,
      code: "INVALID_QUERY",
      errors: [{ path: "OrderId", message: "bad value", code: "INVALID_QUERY" }],
    });
  });
});

describe("toClientError: paging", () => {
  it("refuses a read that needs more pages than allowed with a 400", async () => {
    const fixture = gateway([
      json({ d: { results: [{ OrderId: "1" }], __next: "OrderSet?$skiptoken=1" } }),
    ]);
    const client = new ODataClient({
      service: fixture.service,
      entitySet: "OrderSet",
      type: fixture.types.Order!,
      call: { maxPages: 1 },
    });
    const error = (await rejection(() => client.query(byCustomer))) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(400);
    expect(error.body.code).toBe("INVALID_QUERY");
    expect(error.errors).toEqual([
      { path: "$limit", message: error.message, code: "INVALID_QUERY" },
    ]);
  });

  it("gives no verdict for a paging link that leads out of the service", async () => {
    const { client } = orders([
      json({
        d: {
          results: [{ OrderId: "1" }],
          __next: "https://elsewhere.example.com/OrderSet?$skiptoken=1",
        },
      }),
    ]);
    const error = (await rejection(() => client.query(byCustomer))) as TransportError;
    expect(error).toBeInstanceOf(TransportError);
    expect(error.cause).toBeInstanceOf(ODataServiceError);
    expect(error.url).toBe("https://elsewhere.example.com/OrderSet?$skiptoken=1");
  });
});

describe("toClientError: everything else", () => {
  it("returns db-client's own errors and unknown errors as they are", () => {
    const client = new ClientError(409, { message: "Conflict", statusCode: 409 });
    const transport = new TransportError("GET", "/x", "down");
    const validation = new ClientValidationError([{ path: "a", message: "bad" }]);
    const other = new RangeError("out of range");
    expect(toClientError(client)).toBe(client);
    expect(toClientError(transport)).toBe(transport);
    expect(toClientError(validation)).toBe(validation);
    expect(toClientError(other)).toBe(other);
    expect(toClientError("text")).toBe("text");
  });

  it("builds the error of an unsupported operation", () => {
    const error = unsupportedOperation("remove", "OrderSet");
    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(400);
    expect(error.body.code).toBe("NOT_SUPPORTED");
  });
});

describe("messagePath", () => {
  const context = () => ({ model: gateway().model, entitySet: "OrderSet" });

  it("maps a property name, a resource path and a path through a navigation", () => {
    expect(messagePath("CustomerId", context())).toBe("CustomerId");
    expect(messagePath("/OrderSet('4500000001')/NetAmount", context())).toBe("NetAmount");
    expect(messagePath("Items(OrderId='1',ItemNo='10')/Product", context())).toBe("Items.Product");
    expect(messagePath("Items", context())).toBe("Items");
  });

  it("drops a binding parameter and follows complex properties", () => {
    const { model } = features();
    const orders = { model, entitySet: "Orders" };
    expect(messagePath("_it/shipTo/city", orders)).toBe("shipTo.city");
    expect(messagePath("in/price/amount", orders)).toBe("price.amount");
    expect(messagePath("customer/name", orders)).toBe("customer.name");
  });

  it("answers the empty path for a target that names no property", () => {
    expect(messagePath(undefined, context())).toBe("");
    expect(messagePath("", context())).toBe("");
    expect(messagePath("$filter", context())).toBe("");
    expect(messagePath("OrderSet('1')", context())).toBe("");
    expect(messagePath("CustomerId/Nope", context())).toBe("");
  });

  it("joins the segments as they are when there is no model to check them against", () => {
    expect(messagePath("/OrderSet('1')/NetAmount")).toBe("OrderSet.NetAmount");
    expect(messagePath("NetAmount", { entitySet: "OrderSet" })).toBe("NetAmount");
  });
});

describe("a failed read leaves the client usable", () => {
  it("answers the next call normally", async () => {
    const { client } = orders([
      text("Service unavailable", "text/plain", { status: 503 }),
      v2Rows([]),
    ]);
    const error = (await rejection(() => client.query(byCustomer))) as ClientError;
    expect(error.status).toBe(502);
    expect(await client.query(byCustomer)).toEqual([]);
  });
});

// atscript-db 0.1.197: the browser answers a failing service as a Moost server does (moost-db's
// STORE_* answers: dbFailureOf); the service's own status, code and message before.
describe("toClientError: a service that fails, times out or throttles", () => {
  const FAILED = "The data service failed to answer the request";

  it.each([
    [500, 502, "STORE_FAILED", FAILED],
    [502, 502, "STORE_FAILED", FAILED],
    [503, 502, "STORE_FAILED", FAILED],
    [504, 504, "STORE_TIMEOUT", "The data service did not answer in time"],
    [429, 429, "STORE_THROTTLED", "The data service is busy; try again later"],
  ])(
    "answers the service's %i with %i %s, moost-db's body, nothing the service said",
    (status, answered, code, message) => {
      const original = new ODataError({
        kind: "http",
        status,
        message: "ABAP dump",
        code: "SY/530",
        request,
      });
      const error = toClientError(original) as ClientError;
      expect(error).toBeInstanceOf(ClientError);
      expect(error.status).toBe(answered);
      expect(error.body).toEqual({
        message,
        statusCode: answered,
        code,
        errors: [{ path: "", message, code }],
      });
      // The engine's error rides along, out of the body and of its JSON.
      expect(error.cause).toBe(original);
      expect(Object.keys(error)).not.toContain("cause");
      expect(JSON.stringify(error)).not.toContain("ABAP dump");
    },
  );

  it.each([405, 501])("answers a %i 400 NOT_SUPPORTED, as a Moost server does", (status) => {
    const original = new ODataError({
      kind: "http",
      status,
      message: "Method 'ORDERSET_GET_ENTITYSET' not implemented in data provider class",
      code: "/IWBEP/CM_MGW_RT/021",
      request,
    });
    const error = toClientError(original) as ClientError;
    expect(error.status).toBe(400);
    expect(error.body).toEqual({
      message: original.message,
      statusCode: 400,
      code: "NOT_SUPPORTED",
      errors: [{ path: "", message: original.message, code: "/IWBEP/CM_MGW_RT/021" }],
    });
    expect(error.cause).toBe(original);
  });

  it("names the service's wait on the entry of a 429, as moost-db does for its Retry-After", () => {
    const error = toClientError(
      new ODataError({
        kind: "http",
        status: 429,
        message: "busy",
        request,
        headers: { "retry-after": "12" },
      }),
    ) as ClientError;
    expect(error.errors).toEqual([
      {
        path: "",
        message: "The data service is busy; try again later",
        code: "STORE_THROTTLED",
        params: { retryAfter: 12 },
      },
    ]);
  });

  describe.each(["v2", "v4"] as const)(
    "a service that names a wait and a request too large, on OData %s",
    (version) => {
      /** The errors of a read, of two reads of one pass and of a write, all answered like this. */
      const all = async (status: number, headers: Record<string, string> = {}) => {
        const page = () => text("<html>nginx on host-7</html>", "text/html", { status, headers });
        const script = [page(), page(), page(), page()];
        const { service, types } =
          version === "v2"
            ? gateway(script)
            : fixture(model("TripPinRESTierService.xml"), TRIPPIN, script, { csrf: false });
        const [entitySet, type, row] =
          version === "v2"
            ? ["OrderSet", types.Order!, { CustomerId: "1" }]
            : ["Airlines", types.Airline!, { AirlineCode: "1", Name: "A" }];
        const client = new ODataClient({ service, entitySet, type });
        const errors = [];
        for (const run of [
          () => client.query({}),
          () => client.count({}),
          () => client.insert(row),
        ]) {
          errors.push((await rejection(run)) as ClientError);
        }
        return errors;
      };

      it("names the wait of a 503 on its 502 STORE_FAILED, as a Moost server does", async () => {
        for (const error of await all(503, { "retry-after": "30" })) {
          expect(error).toBeInstanceOf(ClientError);
          expect(error.status).toBe(502);
          expect(error.body).toEqual({
            message: FAILED,
            statusCode: 502,
            code: "STORE_FAILED",
            errors: [
              { path: "", message: FAILED, code: "STORE_FAILED", params: { retryAfter: 30 } },
            ],
          });
          expect(error.cause).toMatchObject({ status: 503 });
        }
        for (const error of await all(503)) {
          expect([error.status, error.body.code]).toEqual([502, "STORE_FAILED"]);
          expect(error.errors[0]).not.toHaveProperty("params");
        }
      });

      it.each([413, 414, 431])(
        "answers a %i 400 NOT_SUPPORTED, as a Moost server does",
        async (status) => {
          const message = "The request is too large for the data service; send a smaller one";
          for (const error of await all(status)) {
            expect(error).toBeInstanceOf(ClientError);
            expect(error.status).toBe(400);
            expect(error.body).toEqual({
              message,
              statusCode: 400,
              code: "NOT_SUPPORTED",
              errors: [{ path: "", message, code: "NOT_SUPPORTED" }],
            });
            expect(error.cause).toMatchObject({ status });
          }
        },
      );
    },
  );

  it("answers a 412 that reaches it as moost-db answers SERIALIZATION_FAILURE: 503", () => {
    const error = toClientError(
      new ODataError({
        kind: "http",
        status: 412,
        message: "Precondition failed",
        request: { ...request, ifMatch: 'W/"1"' },
      }),
      { entitySet: "OrderSet" },
    ) as ClientError;
    const message =
      'The entity of "OrderSet" changed after its ETag was read; nothing was written, try again';
    expect(error.status).toBe(503);
    expect(error.body).toEqual({
      message,
      statusCode: 503,
      code: "SERIALIZATION_FAILURE",
      errors: [{ path: "", message }],
    });
  });

  // The browser calls with the user's own session: these are the user's, not a fault of a server.
  it("keeps the user's 401 and 403, a 404 and the service's other 4xx as the service answered", () => {
    // 412 without If-Match: a precondition the service demands, no change of an ETag.
    for (const status of [401, 403, 404, 428, 412]) {
      const error = toClientError(
        new ODataError({ kind: "http", status, message: "No", code: "X/1", request }),
      ) as ClientError;
      expect(error.status, String(status)).toBe(status);
      expect(error.body.code, String(status)).toBe("X/1");
    }
  });
});
