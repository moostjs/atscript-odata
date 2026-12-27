import { describe, expect, it } from "vite-plus/test";

import { ODataValueError } from "../../codec";
import { ODataQueryError } from "../../query";
import { dbFailureOf, ODataServiceError, rowsFailure, storeFailure } from "../../service";
import { ODataError, type ODataErrorInit } from "../../transport";
import { ODataWriteError, retryWhileChanged, writeFailureOf } from "../../write";
import { gatewayV2 } from "./helpers";

const orders = { model: gatewayV2(), entitySet: "OrderSet" };

const http = (status: number, init: Partial<ODataErrorInit> = {}): ODataError =>
  new ODataError({
    kind: "http",
    status,
    message: "Refused",
    request: { method: "POST", url: "/OrderSet" },
    ...init,
  });

/** The request of a write sent with an ETag, whose `412` says the entity changed. */
const STALE: Partial<ODataErrorInit> = {
  request: { method: "PATCH", url: "/OrderSet('1')", ifMatch: 'W/"1"' },
};

describe("dbFailureOf", () => {
  it("answers what OData or the entity set cannot do NOT_SUPPORTED, coded on every entry", () => {
    const v2 = new ODataQueryError("UNSUPPORTED_ON_V2", "No filter in a v2 expansion", {
      path: "Items",
    });
    expect(dbFailureOf(v2)).toEqual({
      code: "NOT_SUPPORTED",
      status: 400,
      message: "No filter in a v2 expansion",
      entries: [{ path: "Items", message: "No filter in a v2 expansion", code: "NOT_SUPPORTED" }],
    });
    expect(dbFailureOf(new ODataQueryError("UNSUPPORTED_AGGREGATE", "No $apply"))?.code).toBe(
      "NOT_SUPPORTED",
    );
    // Atscript DB's code where it has one for the reason; its entries carry none.
    for (const [reason, code] of [
      ["function", "AGG_FN_NOT_SUPPORTED"],
      ["condition", "AGG_WHERE_NOT_SUPPORTED"],
      ["fieldList", "AGG_FIELD_LIST_NOT_SUPPORTED"],
      ["expression", "AGG_EXPR_NOT_SUPPORTED"],
      ["twoLevels", "AGG_NESTED_NOT_SUPPORTED"],
      ["search", "AGG_SEARCH_NOT_SUPPORTED"],
    ] as const) {
      const error = new ODataQueryError("UNSUPPORTED_AGGREGATE", "No", { path: "$select", reason });
      expect(dbFailureOf(error)).toEqual({
        code,
        status: 400,
        message: "No",
        entries: [{ path: "$select", message: "No" }],
      });
    }
    for (const code of [
      "NOT_INSERTABLE",
      "NOT_UPDATABLE",
      "NOT_DELETABLE",
      "NOT_ADDRESSABLE",
      "DRAFT_NOT_SUPPORTED",
    ] as const) {
      expect(
        dbFailureOf(new ODataWriteError(code, "Not allowed", { path: "OrderSet" })),
        code,
      ).toEqual({
        code: "NOT_SUPPORTED",
        status: 400,
        message: "Not allowed",
        entries: [{ path: "", message: "Not allowed", code: "NOT_SUPPORTED" }],
      });
    }
  });

  it("codes a refused read as moost-db codes its own refusals", () => {
    const entry = (code: ConstructorParameters<typeof ODataQueryError>[0], path?: string) =>
      dbFailureOf(new ODataQueryError(code, "No", path === undefined ? {} : { path }))!;
    expect(entry("UNKNOWN_PROPERTY", "Nope")).toEqual({
      code: "INVALID_QUERY",
      status: 400,
      message: "No",
      entries: [{ path: "Nope", message: "No", code: "UNKNOWN_FIELD", params: { field: "Nope" } }],
    });
    // An unknown relation at `$with`, as moost-db names it, the dotted name in `params`.
    expect(entry("UNKNOWN_NAVIGATION", "to_X.to_Y").entries).toEqual([
      { path: "$with", message: "No", code: "UNKNOWN_RELATION", params: { relation: "to_X.to_Y" } },
    ]);
    expect(entry("NOT_FILTERABLE", "Note").entries).toEqual([
      {
        path: "Note",
        message: "No",
        code: "FIELD_NOT_PERMITTED",
        params: { field: "Note", op: "filter" },
      },
    ]);
    expect(entry("NOT_SORTABLE", "Note").entries[0]!.params).toEqual({ field: "Note", op: "sort" });
    // Without a path, and for any other code, the entry keeps the engine's code.
    expect(entry("NOT_FILTERABLE").entries).toEqual([
      { path: "", message: "No", code: "NOT_FILTERABLE" },
    ]);
    for (const code of [
      "UNSUPPORTED_REGEX",
      "INVALID_VALUE",
      "INVALID_KEY",
      "NOT_SEARCHABLE",
      "NOT_COUNTABLE",
      "UNSUPPORTED_CONTROL",
    ] as const) {
      expect(entry(code, "Note"), code).toEqual({
        code: "INVALID_QUERY",
        status: 400,
        message: "No",
        entries: [{ path: "Note", message: "No", code }],
      });
    }
  });

  it("keeps the engine's code on the entry of a refused write, at the payload path", () => {
    expect(
      dbFailureOf(new ODataWriteError("INVALID_VALUE", "Bad", { path: "Items.0.Quantity" })),
    ).toEqual({
      code: "INVALID_QUERY",
      status: 400,
      message: "Bad",
      entries: [{ path: "Items.0.Quantity", message: "Bad", code: "INVALID_VALUE" }],
    });
    // A path that names an entity set or an operation is no field.
    expect(
      dbFailureOf(new ODataWriteError("UNKNOWN_OPERATION", "No such", { path: "Release" }))!
        .entries,
    ).toEqual([{ path: "", message: "No such", code: "UNKNOWN_OPERATION" }]);
  });

  it("maps a bad value, the page limit and the service's 400 and 409", () => {
    expect(
      dbFailureOf(new ODataValueError("MISSING_KEY", "No key", { property: "OrderId" }))!.entries,
    ).toEqual([{ path: "OrderId", message: "No key", code: "INVALID_QUERY" }]);
    expect(dbFailureOf(new ODataServiceError("PAGE_LIMIT", "Too many pages"))!.entries).toEqual([
      { path: "$limit", message: "Too many pages", code: "INVALID_QUERY" },
    ]);
    const refused = http(400, {
      message: "Check the order",
      details: [{ message: "Unknown customer", target: "CustomerId", code: "ZSD/001" }],
    });
    expect(dbFailureOf(refused, orders)).toEqual({
      code: "INVALID_QUERY",
      status: 400,
      message: "Check the order",
      entries: [{ path: "CustomerId", message: "Unknown customer", code: "ZSD/001" }],
    });
    expect(dbFailureOf(http(409, { message: "Locked" }), orders)).toEqual({
      code: "CONFLICT",
      status: 409,
      message: "Locked",
      entries: [],
    });
    // The leading message names no field: its code (an SAP message id) is kept, at "".
    const coded = http(400, {
      message: "Specify a customer",
      code: "ZORDERS/001",
      target: "/#TRANSIENT#",
      details: [{ message: "Specify a customer", code: "ZORDERS/001" }],
    });
    expect(dbFailureOf(coded, orders)!.entries).toEqual([
      { path: "", message: "Specify a customer", code: "ZORDERS/001" },
    ]);
    expect(dbFailureOf(http(409, { message: "Locked", code: "ZLOCK/1" }))!.entries).toEqual([
      { path: "", message: "Locked", code: "ZLOCK/1" },
    ]);
    // A detail that repeats it at a field keeps its code there: no entry at "".
    const repeated = http(400, {
      message: "Customer C9 does not exist",
      code: "ZSD/012",
      details: [{ message: "Customer C9 does not exist", code: "ZSD/012", target: "CustomerId" }],
    });
    expect(dbFailureOf(repeated, orders)!.entries).toEqual([
      { path: "CustomerId", message: "Customer C9 does not exist", code: "ZSD/012" },
    ]);
    // A leading message that names a field is its entry already.
    expect(
      dbFailureOf(http(400, { message: "Bad", code: "ZSD/9", target: "CustomerId" }), orders)!
        .entries,
    ).toEqual([{ path: "CustomerId", message: "Bad", code: "ZSD/9" }]);
  });

  // Since atscript-db 0.1.197 (moost-db's own version mismatch for a caller's token; 409 CONFLICT
  // with an entry VERSION_MISMATCH before): a 412 that reaches the mapping is the last attempt of
  // a write that read the ETag itself.
  it("answers a 412 as moost-db answers SERIALIZATION_FAILURE: 503, one entry without a code", () => {
    const changed = dbFailureOf(http(412, STALE), orders)!;
    expect(changed).toEqual({
      code: "SERIALIZATION_FAILURE",
      status: 503,
      message: changed.message,
      entries: [{ path: "", message: changed.message }],
    });
    expect(changed.message).toBe(
      'The entity of "OrderSet" changed after its ETag was read; nothing was written, try again',
    );
  });

  // atscript-db 0.1.197's store-failure codes (moost-odata's UPSTREAM_* answers before).
  it("answers the service's 429, 504 and other 5xx with the STORE_* codes, generic messages, the code on the entry", () => {
    const secret = { message: "ABAP dump in ZCL_ORDERS", code: "SY/530" };
    const answers = [500, 502, 503, 504, 429].map((status) =>
      dbFailureOf(http(status, secret), orders),
    );
    expect(answers.map((answer) => [answer!.status, answer!.code])).toEqual([
      [502, "STORE_FAILED"],
      [502, "STORE_FAILED"],
      [502, "STORE_FAILED"],
      [504, "STORE_TIMEOUT"],
      [429, "STORE_THROTTLED"],
    ]);
    expect(answers[0]).toEqual({
      code: "STORE_FAILED",
      status: 502,
      message: "The data service failed to answer the request",
      entries: [
        {
          path: "",
          message: "The data service failed to answer the request",
          code: "STORE_FAILED",
        },
      ],
    });
    expect(JSON.stringify(answers)).not.toMatch(/ABAP|SY\/530/);
    expect(storeFailure("STORE_TIMEOUT").message).toBe("The data service did not answer in time");
  });

  // A definite answer to the request, as the engine's own refusals: retrying never helps, and
  // the caller learns what the service does not implement.
  it.each([405, 501])("answers a %i NOT_SUPPORTED (400) with the service's message", (status) => {
    const unimplemented = http(status, {
      message: "Method 'ORDERSET_GET_ENTITYSET' not implemented in data provider class",
      code: "/IWBEP/CM_MGW_RT/021",
    });
    expect(dbFailureOf(unimplemented, orders)).toEqual({
      code: "NOT_SUPPORTED",
      status: 400,
      message: "Method 'ORDERSET_GET_ENTITYSET' not implemented in data provider class",
      entries: [
        {
          path: "",
          message: "Method 'ORDERSET_GET_ENTITYSET' not implemented in data provider class",
          code: "/IWBEP/CM_MGW_RT/021",
        },
      ],
    });
    // A message with a target is at its field; one without a code is coded NOT_SUPPORTED.
    const targeted = http(status, {
      message: "Not implemented",
      details: [{ message: "substringof is not supported", target: "CustomerId" }],
    });
    expect(dbFailureOf(targeted, orders)!.entries).toEqual([
      { path: "CustomerId", message: "substringof is not supported", code: "NOT_SUPPORTED" },
    ]);
    // The one answer of a changeset refused as a whole is no other.
    const shared = http(status, { message: "No", changeset: { size: 2 } });
    expect(dbFailureOf(shared, orders)).toMatchObject({ code: "NOT_SUPPORTED", message: "No" });
  });

  it("names the service's wait on a 429 in params.retryAfter, in seconds", () => {
    const throttled = (value?: string) =>
      dbFailureOf(http(429, value === undefined ? {} : { headers: { "retry-after": value } }))!
        .entries[0]!;
    expect(throttled("30")).toEqual({
      path: "",
      message: "The data service is busy; try again later",
      code: "STORE_THROTTLED",
      params: { retryAfter: 30 },
    });
    const inAMinute = new Date(Date.now() + 60_000).toUTCString();
    const seconds = throttled(inAMinute).params!.retryAfter as number;
    expect(seconds).toBeGreaterThan(55);
    expect(seconds).toBeLessThanOrEqual(60);
    // None in the past, none it cannot read, none at all, none of 0.
    for (const value of ["Wed, 21 Oct 2015 07:28:00 GMT", "soon; x=1", undefined, "0"]) {
      expect(throttled(value), value).not.toHaveProperty("params");
    }
  });

  it.each([
    [500, 502, "STORE_FAILED"],
    [503, 502, "STORE_FAILED"],
    [504, 504, "STORE_TIMEOUT"],
  ])("answers a %i with a wait as one without, %i %s, and names it", (status, answer, failed) => {
    const answered = (value?: string) => {
      const {
        code,
        status: sent,
        entries,
      } = dbFailureOf(
        http(status, value === undefined ? {} : { headers: { "retry-after": value } }),
      )!;
      return [code, sent, entries[0]!.params];
    };
    expect(answered("30")).toEqual([failed, answer, { retryAfter: 30 }]);
    // No wait it can name: what the entry of a 429 leaves out too.
    for (const value of [undefined, "0", "soon", "Wed, 21 Oct 2015 07:28:00 GMT"]) {
      expect(answered(value), value).toEqual([failed, answer, undefined]);
    }
  });

  it.each([413, 414, 431])(
    "answers a %i NOT_SUPPORTED (400): a smaller request may pass",
    (status) => {
      const message = "The request is too large for the data service; send a smaller one";
      const refused = {
        message: "nginx/1.2 internal-host",
        code: "X",
        headers: { "retry-after": "9" },
      };
      const expected = {
        code: "NOT_SUPPORTED",
        status: 400,
        message,
        entries: [{ path: "", message, code: "NOT_SUPPORTED" }],
      };
      expect(dbFailureOf(http(status, refused), orders)).toEqual(expected);
      // The one answer of a changeset, too large as a whole.
      expect(dbFailureOf(http(status, { ...refused, changeset: { size: 2 } }))).toEqual(expected);
    },
  );

  it("answers a $batch the service has no endpoint for NOT_SUPPORTED, whatever its status: never a missing row", () => {
    for (const status of [404, 405, 501]) {
      expect(dbFailureOf(http(status, { hint: "batch-unsupported" })), String(status)).toEqual({
        code: "NOT_SUPPORTED",
        status: 400,
        message: "The service has no $batch endpoint: send the calls one by one",
        entries: [
          {
            path: "",
            message: "The service has no $batch endpoint: send the calls one by one",
            code: "NOT_SUPPORTED",
          },
        ],
      });
    }
  });

  it("answers a changeset of several requests refused as a whole as the changeset's, never one call's", () => {
    const shared = (status: number) => http(status, { ...STALE, changeset: { size: 2 } });
    // A row changed (a 412 to an ETag): nothing in the changeset was applied, send it again.
    expect(dbFailureOf(shared(412), orders)).toEqual({
      code: "SERIALIZATION_FAILURE",
      status: 503,
      message:
        "A row of the changeset changed since it was read: nothing in the changeset was applied. Read the rows again and send the batch again",
      entries: [
        {
          path: "",
          message:
            "A row of the changeset changed since it was read: nothing in the changeset was applied. Read the rows again and send the batch again",
        },
      ],
    });
    // A row is missing: the changeset conflicts with the store, the service's message kept.
    for (const status of [404, 410]) {
      expect(dbFailureOf(shared(status), orders), String(status)).toMatchObject({
        code: "CONFLICT",
        status: 409,
        message: "Refused",
      });
    }
    expect(dbFailureOf(shared(400), orders)?.code).toBe("INVALID_QUERY");
    // A changeset of one is the call's own: answered as the call alone.
    expect(dbFailureOf(http(404, { changeset: { size: 1 } }), orders)).toBeUndefined();
    expect(dbFailureOf(http(412, { ...STALE, changeset: { size: 1 } }), orders)?.code).toBe(
      "SERIALIZATION_FAILURE",
    );
  });

  it("reads a changeset's 412 to no If-Match or to * as alone: never a change to send again", () => {
    const line = { method: "POST", url: "/OrderSet('1')/Release" };
    // No If-Match (a set without a version token): a precondition the service demands, left to
    // the host as a 428 is, never SERIALIZATION_FAILURE.
    const demanded = http(412, { request: line, changeset: { size: 3 } });
    expect(writeFailureOf(demanded)).toBe("etag-required");
    expect(dbFailureOf(demanded, orders)).toBeUndefined();
    // `*`: a row is gone, as the changeset's 404.
    const gone = http(412, { request: { ...line, ifMatch: "*" }, changeset: { size: 3 } });
    expect(writeFailureOf(gone)).toBe("not-found");
    expect(dbFailureOf(gone, orders)).toMatchObject({ code: "CONFLICT", status: 409 });
    // To an ETag it is the changeset's, which may be another request's: none of the three.
    expect(writeFailureOf(http(412, { ...STALE, changeset: { size: 3 } }))).toBeUndefined();
  });

  it("keeps the row a changeset refused with 412 names (runOperation's row): at that row, with its key", () => {
    const refused = http(412, {
      ...STALE,
      changeset: { size: 3 },
      details: [
        { message: "Precondition failed", code: "412", row: 1, id: { OrderId: "2" } },
        { message: "Read the order again" },
      ],
    });

    const failure = dbFailureOf(refused, orders)!;

    expect(failure.code).toBe("SERIALIZATION_FAILURE");
    expect(failure.entries).toEqual([
      { path: "", message: failure.message },
      {
        path: "[1]",
        message: "Precondition failed",
        code: "412",
        params: { id: { OrderId: "2" } },
      },
    ]);
  });

  it("leaves what no DbError code stands for to the host", () => {
    for (const error of [
      http(401),
      http(403),
      http(404),
      // A precondition the metadata does not declare: no `If-Match` was sent.
      http(428),
      http(412),
      http(302),
      new ODataError({
        kind: "network",
        status: 0,
        message: "Down",
        request: { method: "GET", url: "/OrderSet" },
      }),
      new ODataServiceError("PAGING_LINK", "Loop"),
      new Error("bug"),
      "text",
    ]) {
      expect(dbFailureOf(error)).toBeUndefined();
    }
  });
});

describe("retryWhileChanged", () => {
  it("sends a write again while the service answers 412, three times in all; the last 412 is thrown", async () => {
    let calls = 0;
    const always = retryWhileChanged(() => {
      calls++;
      return Promise.reject(http(412, STALE));
    });
    await expect(always).rejects.toMatchObject({ status: 412 });
    expect(calls).toBe(3);

    calls = 0;
    const once = await retryWhileChanged(() =>
      ++calls === 1 ? Promise.reject(http(412, STALE)) : Promise.resolve("written"),
    );
    expect(once).toBe("written");
    expect(calls).toBe(2);
  });

  it("never sends a write of a changeset of several requests again alone: its 412 is the changeset's", async () => {
    let calls = 0;
    await expect(
      retryWhileChanged(() => {
        calls++;
        return Promise.reject(http(412, { ...STALE, changeset: { size: 2, contentId: "1" } }));
      }),
    ).rejects.toMatchObject({ status: 412 });
    expect(calls).toBe(1);
    expect(writeFailureOf(http(412, { ...STALE, changeset: { size: 2 } }))).toBeUndefined();
    expect(writeFailureOf(http(404, { changeset: { size: 3 } }))).toBeUndefined();
    expect(writeFailureOf(http(404, { changeset: { size: 1 } }))).toBe("not-found");
  });

  it("never sends a write again after a 412 to If-Match: *: the entity is gone (not-found)", async () => {
    const gone = http(412, { request: { method: "PATCH", url: "/OrderSet('1')", ifMatch: "*" } });
    expect(writeFailureOf(gone)).toBe("not-found");
    const changed = http(412, {
      request: { method: "PATCH", url: "/OrderSet('1')", ifMatch: 'W/"1"' },
    });
    expect(writeFailureOf(changed)).toBe("changed");
    let calls = 0;
    await expect(
      retryWhileChanged(() => {
        calls++;
        return Promise.reject(gone);
      }),
    ).rejects.toBe(gone);
    expect(calls).toBe(1);
    expect(dbFailureOf(gone)?.code).not.toBe("SERIALIZATION_FAILURE");
  });

  it("throws any other failure at once", async () => {
    let calls = 0;
    await expect(
      retryWhileChanged(() => {
        calls++;
        return Promise.reject(http(409));
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(calls).toBe(1);
  });
});

/** A failed row of `rowsFailure`, answered `INVALID_QUERY`. */
const failure = (
  index: number,
  message: string,
  entries: { path: string; message: string; code?: string }[] = [],
) => ({
  index,
  message,
  code: "INVALID_QUERY",
  entries,
});

describe("rowsFailure", () => {
  it("puts each failed row's entries at the row and an INSERTED entry for each created row, in row order", () => {
    expect(
      rowsFailure(
        3,
        [failure(1, "Name taken", [{ path: "Name", message: "Name taken", code: "DUP" }])],
        [
          { index: 0, insertedId: "A" },
          { index: 2, insertedId: { id: 3 } },
        ],
      ),
    ).toEqual({
      message: "2 of 3 rows were created; the row at [1] failed",
      entries: [
        {
          path: "[0]",
          message: "The row at [0] was created",
          code: "INSERTED",
          params: { insertedId: "A" },
        },
        { path: "[1].Name", message: "Name taken", code: "DUP" },
        {
          path: "[2]",
          message: "The row at [2] was created",
          code: "INSERTED",
          params: { insertedId: { id: 3 } },
        },
      ],
    });
  });

  it("answers every row failed with the first row's message; a row without entries at the row with its own", () => {
    expect(
      rowsFailure(2, [failure(0, "Locked"), failure(1, "Taken", [{ path: "", message: "Taken" }])]),
    ).toEqual({
      message: "Locked",
      entries: [
        { path: "[0]", message: "Locked", code: "INVALID_QUERY" },
        { path: "[1]", message: "Taken" },
      ],
    });
    expect(
      rowsFailure(3, [failure(0, "A"), failure(2, "C")], [{ index: 1, insertedId: 1 }]).message,
    ).toBe("1 of 3 rows were created; the rows at [0], [2] failed");
  });
});
