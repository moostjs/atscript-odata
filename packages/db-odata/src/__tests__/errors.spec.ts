import { DbError } from "@atscript/db";
import {
  ODataError,
  ODataQueryError,
  ODataWriteError,
  type ODataQueryErrorCode,
  type ODataWriteErrorCode,
} from "@atscript/odata";
import { describe, expect, it } from "vite-plus/test";

import { ODataNotSupportedError, toDbError } from "../index";
import { FEATURES, GATEWAY, NORTHWIND, json, rejection, stack, text, v2, v2Error } from "./helpers";

const q = (filter: object = {}, controls: object = {}) => ({ filter, controls }) as never;

describe("reads the query layer refuses", () => {
  it("names the property of a filter the service does not allow", async () => {
    // The table layer refuses it first (`filterOps`); the adapter itself answers the same way.
    const { table, net } = stack("gateway-v2-synthetic.xml", GATEWAY, []);

    const error = await rejection(() =>
      table("Order")
        .getAdapter()
        .findMany(q({ CustomerId: "C1", CustomerName: { $exists: true } })),
    );

    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({
      code: "INVALID_QUERY",
      message: '"CustomerName" cannot be used in a filter on OrderSet',
      errors: [
        {
          path: "CustomerName",
          message: '"CustomerName" cannot be used in a filter on OrderSet',
          code: "FIELD_NOT_PERMITTED",
          params: { field: "CustomerName", op: "filter" },
        },
      ],
    });
    expect((error as DbError).cause).toBeInstanceOf(ODataQueryError);
    expect((error as DbError).cause).toMatchObject({ code: "NOT_FILTERABLE" });
    expect(net.calls).toHaveLength(0);
  });

  it("sends a read without the filter the entity set declares mandatory; a 400 stays readable", async () => {
    // OrderSet declares sap:requires-filter and CustomerId sap:required-in-filter: advisory.
    const message = "Specify a customer";
    const { table, net } = stack("gateway-v2-synthetic.xml", GATEWAY, [
      v2([]),
      v2Error(400, "ZORDERS/001", message),
    ]);

    expect(await table("Order").findMany(q())).toEqual([]);
    expect(await rejection(() => table("Order").count(q({ Country: "DE" })))).toMatchObject({
      code: "INVALID_QUERY",
      // The service's message leads; untargeted, it is an entry at "" only for its code.
      message,
      errors: [{ path: "", message, code: "ZORDERS/001" }],
    });
    expect(net.urls()).toEqual(["OrderSet", "OrderSet/$count?$filter=Country eq 'DE'"]);
  });

  it("answers what an entity set cannot do: count, be addressed, page", async () => {
    const { table, net } = stack("gateway-v2-synthetic.xml", GATEWAY, []);

    expect(
      await rejection(() => table("Customer").findManyWithCount(q({}, { $limit: 10 }))),
    ).toMatchObject({
      code: "INVALID_QUERY",
      message: "CustomerSet does not support counting",
      cause: { code: "NOT_COUNTABLE" },
    });
    expect(await rejection(() => table("Customer").count())).toMatchObject({
      code: "INVALID_QUERY",
      cause: { code: "NOT_COUNTABLE" },
    });
    expect(await rejection(() => table("OrderItem").findMany(q()))).toMatchObject({
      code: "INVALID_QUERY",
      message: "OrderItemSet cannot be read directly, only through a navigation",
      cause: { code: "NOT_ADDRESSABLE" },
    });
    expect(net.calls).toHaveLength(0);
  });

  it("answers a pattern OData cannot express with the property", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, []);

    const error = await rejection(() =>
      table("Order").findMany(q({ ShipName: { $regex: "a.*b" } })),
    );

    expect(error).toMatchObject({
      code: "INVALID_QUERY",
      errors: [{ path: "ShipName" }],
      cause: { code: "UNSUPPORTED_REGEX" },
    });
    expect(net.calls).toHaveLength(0);
  });

  it("answers a key value that is no literal of the key type", async () => {
    const { table, net } = stack("v4-features-synthetic.xml", FEATURES, []);

    const error = await rejection(() => table("Customer").findById("not-a-guid" as never));

    expect(error).toMatchObject({
      code: "INVALID_QUERY",
      errors: [{ path: "id" }],
      cause: { code: "INVALID_KEY" },
    });
    expect((error as DbError).message).toMatch(/is not a valid Edm\.Guid value/);
    expect(net.calls).toHaveLength(0);
  });

  it("codes a property and a navigation the service does not have like the table layer does", async () => {
    const { table } = stack("northwind-v2.xml", NORTHWIND, []);
    const adapter = table("Order").getAdapter();

    expect(
      await rejection(() => adapter.findMany({ filter: { Nope: 1 }, controls: {} })),
    ).toMatchObject({
      code: "INVALID_QUERY",
      errors: [{ path: "Nope", code: "UNKNOWN_FIELD", params: { field: "Nope" } }],
      cause: { code: "UNKNOWN_PROPERTY" },
    });
    expect(
      toDbError(new ODataQueryError("UNKNOWN_NAVIGATION", "no", { path: "Nav" }), "Orders"),
    ).toMatchObject({
      code: "INVALID_QUERY",
      // At `$with`, as moost-db names an unknown relation.
      errors: [{ path: "$with", code: "UNKNOWN_RELATION", params: { relation: "Nav" } }],
    });
  });

  const codes: ODataQueryErrorCode[] = [
    "UNKNOWN_ENTITY_SET",
    "UNKNOWN_PROPERTY",
    "UNKNOWN_NAVIGATION",
    "UNSUPPORTED_FILTER",
    "UNSUPPORTED_REGEX",
    "UNSUPPORTED_EXPAND",
    "UNSUPPORTED_SELECT",
    "UNSUPPORTED_CONTROL",
    "INVALID_VALUE",
    "INVALID_KEY",
    "NOT_ADDRESSABLE",
    "NOT_FILTERABLE",
    "NOT_SORTABLE",
    "NOT_SEARCHABLE",
    "NOT_COUNTABLE",
    "NOT_EXPANDABLE",
    "MATCHES_NOTHING",
  ];

  it.each(codes)("%s is an INVALID_QUERY with the path and the original as cause", (code) => {
    const original = new ODataQueryError(code, `about ${code}`, { path: "Some.Path" });

    const error = toDbError(original, "Orders");

    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({
      code: "INVALID_QUERY",
      message: `about ${code}`,
      // An unknown relation at `$with`, as moost-db names it; every other at its path.
      errors: [
        { path: code === "UNKNOWN_NAVIGATION" ? "$with" : "Some.Path", message: `about ${code}` },
      ],
    });
    expect((error as DbError).cause).toBe(original);
  });

  it("UNSUPPORTED_ON_V2 is NOT_SUPPORTED: OData v2 cannot express what the read asks", () => {
    const original = new ODataQueryError("UNSUPPORTED_ON_V2", "no v2 form", { path: "Orders" });

    const error = toDbError(original, "Customers");

    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({
      code: "NOT_SUPPORTED",
      message: "no v2 form",
      errors: [{ path: "Orders", message: "no v2 form" }],
    });
    expect((error as DbError).cause).toBe(original);
  });
});

describe("failures of the service", () => {
  const read = (reply: Response | Error) => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [reply]);
    return { net, error: rejection(() => table("Order").findMany(q({ EmployeeID: 5 }))) };
  };

  it("answers a request the service calls malformed as an invalid query, with its message", async () => {
    const error = await read(
      json(
        {
          error: {
            code: "/IWBEP/CM_MGW_RT/017",
            message: { lang: "en", value: "Property 'EmployeeID' is invalid" },
            innererror: {
              errordetails: [
                {
                  code: "ZMSG/001",
                  message: "Employee 5 is locked",
                  propertyref: "",
                  severity: "error",
                  target: "EmployeeID",
                },
              ],
            },
          },
        },
        { status: 400 },
      ),
    ).error;

    expect(error).toBeInstanceOf(DbError);
    // The leading message, which names no field, is the error's message, and an entry at "" for
    // its code (an SAP message id), the rule of @atscript/odata that both hosts follow.
    expect(error).toMatchObject({
      code: "INVALID_QUERY",
      message: "Property 'EmployeeID' is invalid",
      errors: [
        { path: "", message: "Property 'EmployeeID' is invalid", code: "/IWBEP/CM_MGW_RT/017" },
        { path: "EmployeeID", message: "Employee 5 is locked", code: "ZMSG/001" },
      ],
    });
    expect((error as DbError).errors).toHaveLength(2);
    expect((error as DbError).cause).toBeInstanceOf(ODataError);
    expect((error as DbError).cause).toMatchObject({ status: 400, code: "/IWBEP/CM_MGW_RT/017" });
  });

  /** The `DbError` of a call the service did not serve, the engine's error as its cause. */
  const storeFailure = (error: unknown, code: string, message: string) => {
    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({ code, message, errors: [{ path: "", message, code }] });
    expect((error as DbError).errors).toHaveLength(1);
    expect((error as DbError).retryable).toBe(false);
  };
  const FAILED = "The data service failed to answer the request";
  const TIMEOUT = "The data service did not answer in time";

  // atscript-db 0.1.197's store-failure codes, answered by moost-db (an `ODataUpstreamError` that
  // moost-odata's interceptor answered with UPSTREAM_* codes before).
  const statuses: [status: number, code: string, message: string, answer: string][] = [
    [401, "", "Anmeldung fehlgeschlagen", "STORE_FAILED"],
    [403, "/IWFND/CM_MGW/030", "No authorization to access service", "STORE_FAILED"],
    [429, "", "Too many requests", "STORE_THROTTLED"],
    [500, "SY/530", "An exception was raised", "STORE_FAILED"],
    [503, "", "Service unavailable", "STORE_FAILED"],
    [504, "", "Gateway timeout", "STORE_TIMEOUT"],
  ];

  it.each(statuses)(
    "answers a %i of the service with a generic message, the service's in the cause",
    async (status, code, message, answer) => {
      const error = await read(v2Error(status, code, message)).error;

      expect(error).toMatchObject({ name: "DbError", code: answer });
      expect((error as DbError).message).not.toContain(message);
      expect((error as DbError).cause).toBeInstanceOf(ODataError);
      expect((error as DbError).cause).toMatchObject({ status, message, code: code || undefined });
    },
  );

  it("names the wait of a throttled call in params.retryAfter, for moost-db's Retry-After", async () => {
    const busy = { error: { code: "", message: { lang: "en", value: "busy" } } };
    const error = await read(json(busy, { status: 429, headers: { "retry-after": "30" } })).error;

    expect((error as DbError).errors).toEqual([
      {
        path: "",
        message: "The data service is busy; try again later",
        code: "STORE_THROTTLED",
        params: { retryAfter: 30 },
      },
    ]);
  });

  it("answers a 404 on a collection STORE_FAILED: the service is not where it was configured", async () => {
    const notFound = (): Response =>
      v2Error(404, "/IWFND/CM_MGW/004", "Resource not found for segment 'Orders'");
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      notFound(),
      notFound(),
      notFound(),
      notFound(),
    ]);
    const orders = table("Order");

    for (const run of [
      () => orders.findMany(q({ EmployeeID: 5 })),
      () => orders.findOne(q({ EmployeeID: 5 })),
      () => orders.count(),
      () => orders.findManyWithCount(q({}, { $limit: 10 })),
    ]) {
      const error = await rejection(run);
      storeFailure(error, "STORE_FAILED", FAILED);
      expect((error as DbError).cause).toMatchObject({
        status: 404,
        code: "/IWFND/CM_MGW/004",
        message: "Resource not found for segment 'Orders'",
      });
    }
    expect(net.calls).toHaveLength(4);
  });

  it("fails a key read the service fails, instead of answering null", async () => {
    const { table } = stack("northwind-v2.xml", NORTHWIND, [v2Error(500, "SY/530", "Dump")]);

    const error = await rejection(() => table("Order").findById(1 as never));
    storeFailure(error, "STORE_FAILED", FAILED);
    expect((error as DbError).cause).toMatchObject({ status: 500, code: "SY/530" });
  });

  it("is STORE_FAILED when the service cannot be reached", async () => {
    const error = await read(new TypeError("fetch failed")).error;

    storeFailure(error, "STORE_FAILED", FAILED);
    expect((error as DbError).cause).toMatchObject({ name: "ODataError", kind: "network" });
  });

  it("is STORE_TIMEOUT when the call is aborted or times out", async () => {
    const error = await read(new DOMException("The operation timed out", "TimeoutError")).error;

    storeFailure(error, "STORE_TIMEOUT", TIMEOUT);
    expect((error as DbError).cause).toMatchObject({
      kind: "aborted",
      message: "The request timed out",
    });
  });

  it("is STORE_FAILED for a login page in place of data", async () => {
    const page = "<!DOCTYPE html><html><head><title>Logon</title></head><body></body></html>";
    const error = await read(text(page, { headers: { "content-type": "text/html" } })).error;

    storeFailure(error, "STORE_FAILED", FAILED);
    expect(((error as DbError).cause as Error).message).toMatch(
      /received an HTML page \("Logon"\)/,
    );
  });

  it("is STORE_FAILED for an answer without the OData envelope", async () => {
    const error = await read(json({ rows: [] })).error;

    storeFailure(error, "STORE_FAILED", FAILED);
    expect((error as DbError).cause).toMatchObject({ name: "ODataPayloadError" });
  });

  it("is STORE_FAILED for a paging link that leaves the service root", async () => {
    const error = await read(
      v2([{ OrderID: 1 }], { __next: "https://elsewhere.example.com/Orders?$skiptoken=1" }),
    ).error;

    storeFailure(error, "STORE_FAILED", FAILED);
    expect((error as DbError).cause).toMatchObject({
      name: "ODataServiceError",
      code: "PAGING_LINK",
    });
  });

  it("is STORE_FAILED for a CSRF refusal and a redirect", () => {
    const request = { method: "POST", url: `${NORTHWIND}/Orders` };
    const csrf = new ODataError({
      kind: "csrf",
      status: 403,
      message: "CSRF token required",
      request,
    });
    const redirect = new ODataError({ kind: "http", status: 302, message: "Found", request });

    for (const original of [csrf, redirect]) {
      const error = toDbError(original, "Orders");
      storeFailure(error, "STORE_FAILED", FAILED);
      expect((error as DbError).cause).toBe(original);
    }
  });

  it.each([
    ["401", { kind: "http", status: 401 }, "STORE_FAILED"],
    ["403", { kind: "http", status: 403 }, "STORE_FAILED"],
    ["404 on a collection", { kind: "http", status: 404 }, "STORE_FAILED"],
    ["410", { kind: "http", status: 410 }, "STORE_FAILED"],
    ["428", { kind: "http", status: 428 }, "STORE_FAILED"],
    ["429", { kind: "http", status: 429 }, "STORE_THROTTLED"],
    ["500", { kind: "http", status: 500 }, "STORE_FAILED"],
    ["503", { kind: "http", status: 503 }, "STORE_FAILED"],
    ["504 of a proxy", { kind: "http", status: 504 }, "STORE_TIMEOUT"],
    ["a redirect", { kind: "http", status: 302 }, "STORE_FAILED"],
    ["no answer", { kind: "network", status: 0 }, "STORE_FAILED"],
    ["timeout", { kind: "aborted", status: 0 }, "STORE_TIMEOUT"],
    ["other content", { kind: "unexpected-content", status: 200 }, "STORE_FAILED"],
    ["a refused CSRF token", { kind: "csrf", status: 403 }, "STORE_FAILED"],
  ] as const)("answers %s as %s", (_name, init, code) => {
    const original = new ODataError({
      ...init,
      message: "said the service",
      request: { method: "GET", url: `${NORTHWIND}/Orders` },
    });

    const error = toDbError(original, "Orders") as DbError;

    expect(error).toBeInstanceOf(DbError);
    expect(error.code).toBe(code);
    expect(error.cause).toBe(original);
    expect(JSON.stringify(error.errors)).not.toContain("said the service");
  });

  it("leaves every other error as it is", () => {
    const own = new DbError("CONFLICT", [{ path: "", message: "taken" }]);
    const bug = new TypeError("undefined is not a function");

    expect(toDbError(own, "Orders")).toBe(own);
    expect(toDbError(bug, "Orders")).toBe(bug);
    expect(toDbError("text", "Orders")).toBe("text");
  });
});

function refusal(operation: string, table: string): object {
  const message = `${operation} is not supported by the OData adapter ("${table}")`;
  return {
    name: "ODataNotSupportedError",
    code: "NOT_SUPPORTED",
    operation,
    message,
    errors: [{ path: "", message, code: "NOT_SUPPORTED" }],
  };
}

describe("failures of a write", () => {
  const request = { method: "PATCH", url: `${NORTHWIND}/Orders(1)` };
  const http = (status: number, extra: Partial<ConstructorParameters<typeof ODataError>[0]> = {}) =>
    new ODataError({ kind: "http", status, message: `HTTP ${status}`, request, ...extra });

  const bySet: ODataWriteErrorCode[] = [
    "NOT_INSERTABLE",
    "NOT_UPDATABLE",
    "NOT_DELETABLE",
    "NOT_ADDRESSABLE",
    "DRAFT_NOT_SUPPORTED",
  ];

  // The adapter refuses these itself before it calls the engine (ODataNotSupportedError); one that
  // reaches the mapping all the same is answered alike, NOT_SUPPORTED (`dbFailureOf`, the browser's).
  it.each(bySet)("%s of the engine is NOT_SUPPORTED, as the adapter's own refusal", (code) => {
    const original = new ODataWriteError(code, "Orders does not allow it", { path: "Orders" });

    const mapped = toDbError(original, "Orders");

    expect(mapped).not.toBeInstanceOf(ODataNotSupportedError);
    expect(mapped).toMatchObject({
      code: "NOT_SUPPORTED",
      errors: [{ path: "", code: "NOT_SUPPORTED", message: "Orders does not allow it" }],
      cause: original,
    });
  });

  it("keeps the code and the payload path of a refused payload", () => {
    const original = new ODataWriteError("INVALID_VALUE", "Items.0.Qty is not a number", {
      path: "Items.0.Qty",
    });

    expect(toDbError(original, "Orders")).toMatchObject({
      code: "INVALID_QUERY",
      errors: [{ path: "Items.0.Qty", code: "INVALID_VALUE" }],
      cause: original,
    });
  });

  // A 412 reaches the mapping only from the last attempt of a write that read the ETag itself
  // (409 CONFLICT with an entry VERSION_MISMATCH before atscript-db 0.1.197).
  it("answers a 412 SERIALIZATION_FAILURE (503, retryable) and a 409 of the service CONFLICT", () => {
    const stale = { ...request, ifMatch: 'W/"1"' };
    const changed = toDbError(http(412, { request: stale }), "Orders") as DbError;
    expect(changed).toMatchObject({
      code: "SERIALIZATION_FAILURE",
      errors: [{ path: "", message: changed.message }],
    });
    expect(changed.errors[0]).not.toHaveProperty("code");
    expect(changed.retryable).toBe(true);
    expect(
      toDbError(http(409, { message: "Locked by BEN", target: "Status" }), "Orders"),
    ).toMatchObject({ code: "CONFLICT", errors: [{ path: "Status", message: "Locked by BEN" }] });
  });

  it("answers a 428, and a 412 to no If-Match, STORE_FAILED: the service wants a precondition its metadata does not announce", () => {
    const message =
      'The data service accepts this request only with a precondition (If-Match) that its metadata does not declare for "Orders": nothing was applied';
    for (const status of [428, 412]) {
      expect(toDbError(http(status), "Orders")).toMatchObject({
        code: "STORE_FAILED",
        message,
        errors: [{ path: "", message, code: "PRECONDITION_REQUIRED" }],
        cause: { status },
      });
    }
  });

  it("answers a write refused for want of a session STORE_FAILED, the hint in the cause", () => {
    const original = new ODataError({
      kind: "csrf",
      status: 403,
      message:
        "CSRF token validation failed. The service binds its CSRF token to a session cookie…",
      request,
      hint: "session-required",
    });

    const error = toDbError(original, "Orders");

    expect(error).toMatchObject({
      name: "DbError",
      code: "STORE_FAILED",
      message: "The data service failed to answer the request",
      cause: original,
    });
    expect(((error as DbError).cause as ODataError).hint).toBe("session-required");
    expect(toDbError(http(403), "Orders")).toMatchObject({ code: "STORE_FAILED" });
  });
});

describe("schema and aggregation", () => {
  it("has no schema to create, and no aggregation on OData v2", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, []);
    const orders = table("Order");

    await expect(orders.ensureTable()).resolves.toBeUndefined();
    const message =
      'Orders cannot be aggregated: OData v2 has no $apply. An analytical entity set (sap:semantics="aggregate") ' +
      "aggregates by the dimensions and measures of its $select, which Atscript OData does not support";
    expect(
      await rejection(() => orders.getAdapter().aggregate({ filter: {}, controls: {} } as never)),
    ).toMatchObject({
      ...refusal("aggregate", "Orders"),
      message,
      errors: [{ path: "", message, code: "NOT_SUPPORTED" }],
    });
    expect(
      await rejection(() =>
        orders.aggregate({
          filter: {},
          controls: {
            $groupBy: ["ShipCountry"],
            $select: ["ShipCountry", { $fn: "count", $field: "*" }],
          },
        } as never),
      ),
    ).toMatchObject({ code: "AGG_FN_NOT_SUPPORTED" });
    expect(net.calls).toHaveLength(0);
  });
});
