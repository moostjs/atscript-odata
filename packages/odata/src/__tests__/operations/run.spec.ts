import { ValidatorError, type TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { describe, expect, it } from "vite-plus/test";

import type { ServiceModel } from "../../edm/model";
import { parseMetadata } from "../../edm/parse";
import { buildServiceTypes } from "../../emit/build-types";
import { planService } from "../../emit/plan";
import { pruneModel } from "../../emit/prune-model";
import {
  operationVerdicts,
  runOperation,
  runParameters,
  type ODataOperationConnection,
  type ODataOperationVerdict,
} from "../../operations";
import { createODataService } from "../../service";
import { isODataError, type ODataFetch } from "../../transport";
import { isODataWriteError, writeFailureOf } from "../../write";
import { SALES_V2, SALES_V4 } from "./fixtures";

const ROOT = "https://sap.example.com/sales";

interface Call {
  method: string;
  /** Relative to the root, decoded. */
  url: string;
  headers: Record<string, string>;
  body?: unknown;
}

type Answer = (call: Call) => Response;

/** A call as `METHOD url If-Match` (`-` without one). */
const shown = (c: Call) => `${c.method} ${c.url} ${c.headers["if-match"] ?? "-"}`;

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });

/** A `412 Precondition Failed` answer. */
const precondition = () =>
  new Response(JSON.stringify({ error: { code: "412", message: "Precondition failed" } }), {
    status: 412,
    headers: { "content-type": "application/json" },
  });

/**
 * A connection over the model of `xml`, with the types its plan builds and a `fetch` that hands
 * the CSRF token out and answers every other request with `answer`. `calls` leaves the token fetch
 * out.
 */
function connect(xml: string, answer: Answer = () => new Response(null, { status: 204 })) {
  const model = parseMetadata(xml);
  const calls: Call[] = [];
  const fetch: ODataFetch = async (url, init) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries((init.headers ?? {}) as Record<string, string>)) {
      headers[name.toLowerCase()] = value;
    }
    if (init.method === "HEAD") {
      return new Response(null, { status: 200, headers: { "x-csrf-token": "token-1" } });
    }
    const call: Call = {
      method: init.method ?? "GET",
      url: decodeURIComponent(url.slice(ROOT.length + 1)),
      headers,
      ...(typeof init.body === "string" ? { body: JSON.parse(init.body) as unknown } : {}),
    };
    calls.push(call);
    return answer(call);
  };
  const service = createODataService({ model, baseUrl: ROOT, fetch });
  const { types, plan } = buildServiceTypes(model, { service: "sales" });
  const connection: ODataOperationConnection = { service, types, plan };
  return { connection, calls, model };
}

async function rejection(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

/** A refusal before any request: an `ODataWriteError` with the code. */
async function refused(
  promise: Promise<unknown>,
  calls: Call[],
  code: string,
): Promise<{ message: string; path?: string }> {
  const error = await rejection(promise);
  expect(isODataWriteError(error), String(error)).toBe(true);
  expect(error.code).toBe(code);
  expect(calls).toEqual([]);
  return error;
}

const ORDER = { __metadata: { etag: 'W/"2"' }, OrderId: "1", Note: "ok", Release_ac: true };

/** The answer of a write whose ETag no longer matches. */
const stale = () =>
  new Response(JSON.stringify({ error: { code: "X", message: { value: "Changed" } } }), {
    status: 412,
    headers: { "content-type": "application/json" },
  });

describe("runOperation on OData v2", () => {
  it("calls an unbound function at the root with typed parameters and shapes its answer", async () => {
    const { connection, calls } = connect(SALES_V2, (call) =>
      call.url.startsWith("RecalcPrices")
        ? new Response(null, { status: 204 })
        : json(
            { d: { GetPrice: { Price: "12.50", Currency: "EUR" } } },
            {
              "sap-message": JSON.stringify({
                code: "W/1",
                message: "Price is an estimate",
                severity: "warning",
                details: [{ code: "W/2", message: "Price is an estimate", severity: "info" }],
              }),
            },
          ),
    );
    const answer = await runOperation(connection, {
      operation: "GetPrice",
      params: { Material: "M-1", Quantity: "2.5", On: "2026-11-28" },
    });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET GetPrice?Material='M-1'&Quantity=2.5&On=datetime'2026-11-28T00:00:00'",
    ]);
    expect(answer).toEqual({
      value: { Price: "12.50", Currency: "EUR" },
      message: "Price is an estimate",
      messages: ["Price is an estimate"],
      details: [
        { code: "W/1", message: "Price is an estimate", severity: "warning" },
        { code: "W/2", message: "Price is an estimate", severity: "info" },
      ],
    });
    // Without messages, the value alone.
    expect(await runOperation(connection, { operation: "RecalcPrices" })).toEqual({
      value: undefined,
    });
  });

  it("drops the unknown parameters where the type says 'strip', out of a copy of the caller's", async () => {
    const { connection, calls } = connect(SALES_V2, () =>
      json({ d: { GetPrice: { Price: "1.00", Currency: "EUR" } } }),
    );
    connection.types.GetPriceParams!.metadata.set("expect.unknownProps" as never, "strip" as never);
    const params = Object.freeze({ Material: "M", Extra: 1 });
    await runOperation(connection, { operation: "GetPrice", params });
    expect(calls.map((c) => c.url)).toEqual(["GetPrice?Material='M'"]);
    expect(params).toEqual({ Material: "M", Extra: 1 });
  });

  it("validates the parameters against the live operation type before any request", async () => {
    const { connection, calls } = connect(SALES_V2);
    for (const params of [
      { Material: 1 },
      {},
      { Material: "M", Extra: 1 },
      { Material: "x".repeat(41) },
    ]) {
      const error = await rejection(runOperation(connection, { operation: "GetPrice", params }));
      expect(error, JSON.stringify(params)).toBeInstanceOf(ValidatorError);
    }
    expect(calls).toEqual([]);
    // A changed type is what validates: an app's or the live metadata's change counts.
    const material = (
      connection.types.GetPriceParams!.type as { props: Map<string, TAtscriptAnnotatedType> }
    ).props.get("Material")!;
    material.metadata.set("expect.maxLength", { length: 3 } as never);
    expect(
      await rejection(
        runOperation(connection, { operation: "GetPrice", params: { Material: "M-12" } }),
      ),
    ).toBeInstanceOf(ValidatorError);
  });

  it("sends extra parameters untyped, and refuses one the operation declares", async () => {
    const { connection, calls } = connect(SALES_V2, () =>
      json({ d: { Price: "1", Currency: "EUR" } }),
    );
    await runOperation(connection, {
      operation: "GetPrice",
      params: { Material: "M-1" },
      extra: { Context: "SD", Level: 2, Draft: false, None: null, Quote: "O'Brien" },
    });
    expect(calls[0]!.url).toBe(
      "GetPrice?Material='M-1'&Context='SD'&Level=2&Draft=false&None=null&Quote='O''Brien'",
    );
    calls.length = 0;
    const error = await refused(
      runOperation(connection, {
        operation: "GetPrice",
        params: { Material: "M" },
        extra: { Quantity: 1 },
      }),
      calls,
      "DECLARED_PARAMETER",
    );
    expect(error.path).toBe("Quantity");
    // The key of a rows operation is declared too: it comes from the row.
    await refused(
      runOperation(connection, {
        operation: "ReleaseOrder",
        entitySet: "OrderSet",
        rows: [{ OrderId: "1", __etag: "W/1" }],
        extra: { OrderId: "2" },
      }),
      calls,
      "DECLARED_PARAMETER",
    );
  });

  it("sends If-Match: * with an action on a row without a token where its ETag cannot be read: a set read only through a navigation", async () => {
    const nested = SALES_V2.replace(
      '<EntitySet Name="OrderSet" EntityType="ZSALES_SRV.Order"/>',
      '<EntitySet Name="OrderSet" EntityType="ZSALES_SRV.Order" sap:addressable="false"/>',
    );
    const { connection, calls } = connect(nested, () => json({ d: ORDER }));

    await runOperation(connection, {
      operation: "ReleaseOrder",
      entitySet: "OrderSet",
      rows: [{ OrderId: "1" }],
    });

    // The ETag read would be refused (NOT_ADDRESSABLE): `*` instead, for a service that wants one.
    expect(calls.map(shown)).toEqual(["POST ReleaseOrder?OrderId='1' *"]);
  });

  it("calls a bound GET import at the root with the key as parameters and If-Match: *, never the row's token", async () => {
    const summary = SALES_V2.replace(
      '<FunctionImport Name="GetPrice"',
      `<FunctionImport Name="OrderSummary" ReturnType="Edm.String" m:HttpMethod="GET"
            sap:action-for="ZSALES_SRV.Order">
          <Parameter Name="OrderId" Type="Edm.String" Mode="In" MaxLength="10" Nullable="false"/>
        </FunctionImport>
        <FunctionImport Name="GetPrice"`,
    );
    const { connection, calls } = connect(summary, () => json({ d: { OrderSummary: "open" } }));

    const answer = await runOperation(connection, {
      operation: "OrderSummary",
      entitySet: "OrderSet",
      rows: [{ OrderId: "1", __etag: "W/1" }],
    });

    expect(answer.value).toEqual(["open"]);
    expect(calls.map(shown)).toEqual(["GET OrderSummary?OrderId='1' *"]);
  });

  it("calls a rows operation on one row: the key fills the parameters, the row's token is If-Match", async () => {
    const { connection, calls } = connect(SALES_V2, () => json({ d: ORDER }));
    const answer = await runOperation(connection, {
      operation: "ReleaseOrder",
      entitySet: "OrderSet",
      rows: [{ OrderId: "1", __etag: 'W/"1"' }],
      params: { Note: "ok" },
    });
    expect(calls).toEqual([
      {
        method: "POST",
        url: "ReleaseOrder?OrderId='1'&Note='ok'",
        headers: expect.objectContaining({ "if-match": 'W/"1"', "x-csrf-token": "token-1" }),
      },
    ]);
    // One value per row.
    expect(answer).toEqual({
      value: [{ OrderId: "1", Note: "ok", Release_ac: true, __etag: 'W/"2"' }],
    });
  });

  it("reads the entity's ETag first for a row without a token on a set that has one", async () => {
    const { connection, calls } = connect(SALES_V2, (call) =>
      call.method === "GET" ? json({ d: ORDER }) : json({ d: ORDER }),
    );
    await runOperation(connection, {
      operation: "ReleaseOrder",
      entitySet: "OrderSet",
      rows: [{ OrderId: "1" }],
    });
    expect(calls.map(shown)).toEqual([
      // The whole entity: the ETag a service sends under $select is not confirmed.
      "GET OrderSet(OrderId='1') -",
      `POST ReleaseOrder?OrderId='1' W/"2"`,
    ]);
  });

  it("fails a row whose ETag read finds no entity as not found, without its call", async () => {
    const { connection, calls } = connect(SALES_V2, (call) =>
      call.method === "GET"
        ? new Response(
            JSON.stringify({ error: { code: "/IWBEP/CM_MGW_RT/020", message: { value: "No" } } }),
            { status: 404, headers: { "content-type": "application/json" } },
          )
        : json({ d: ORDER }),
    );

    const error = await rejection(
      runOperation(connection, {
        operation: "ReleaseOrder",
        entitySet: "OrderSet",
        rows: [{ OrderId: "9" }],
      }),
    );

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(["GET OrderSet(OrderId='9')"]);
    expect(isODataError(error)).toBe(true);
    expect(writeFailureOf(error)).toBe("not-found");
  });

  it("reads the ETag again after a 412 on one it read, three attempts in all; a 412 on the row's own token at once", async () => {
    let reads = 0;
    const read = connect(SALES_V2, (call) =>
      call.method === "GET"
        ? json({ d: { ...ORDER, __metadata: { etag: `W/"r${++reads}"` } } })
        : reads < 2
          ? stale()
          : json({ d: ORDER }),
    );
    await runOperation(read.connection, {
      operation: "ReleaseOrder",
      entitySet: "OrderSet",
      rows: [{ OrderId: "1" }],
    });
    expect(read.calls.map((c) => `${c.method} ${c.headers["if-match"] ?? "-"}`)).toEqual([
      "GET -",
      `POST W/"r1"`,
      "GET -",
      `POST W/"r2"`,
    ]);

    const always = connect(SALES_V2, (call) =>
      call.method === "GET" ? json({ d: ORDER }) : stale(),
    );
    const error = await rejection(
      runOperation(always.connection, {
        operation: "ReleaseOrder",
        entitySet: "OrderSet",
        rows: [{ OrderId: "1" }],
      }),
    );
    expect(error.status).toBe(412);
    expect(always.calls.map((c) => c.method)).toEqual([
      "GET",
      "POST",
      "GET",
      "POST",
      "GET",
      "POST",
    ]);

    const own = connect(SALES_V2, stale);
    const mismatch = await rejection(
      runOperation(own.connection, {
        operation: "ReleaseOrder",
        entitySet: "OrderSet",
        rows: [{ OrderId: "1", __etag: 'W/"1"' }],
      }),
    );
    expect(mismatch.status).toBe(412);
    expect(own.calls.map((c) => c.method)).toEqual(["POST"]);
  });

  it("calls a table operation on the entity set without a row with If-Match: * on a set with a version token, none without", async () => {
    const { connection, calls } = connect(SALES_V2, () => json({ d: ORDER }));
    await runOperation(connection, {
      operation: "CopyOrder",
      entitySet: "OrderSet",
      params: { SourceOrder: "7" },
    });
    const free = connect(SALES_V2.replace(' ConcurrencyMode="Fixed"', ""), () =>
      json({ d: ORDER }),
    );
    await runOperation(free.connection, {
      operation: "CopyOrder",
      entitySet: "OrderSet",
      params: { SourceOrder: "7" },
    });
    // No row to read a token of: `*` for a service that demands If-Match on a bound call.
    expect(calls.map(shown)).toEqual(["POST CopyOrder?SourceOrder='7' *"]);
    expect(free.calls.map(shown)).toEqual(["POST CopyOrder?SourceOrder='7' -"]);
  });

  it("refuses what does not fit the operation before any request", async () => {
    const { connection, calls } = connect(SALES_V2);
    await refused(runOperation(connection, { operation: "Nope" }), calls, "UNKNOWN_OPERATION");
    // The engine knows a draft import and one the plan skipped, the selection does not.
    await refused(
      runOperation(connection, { operation: "C_MemoEdit" }),
      calls,
      "UNKNOWN_OPERATION",
    );
    await refused(runOperation(connection, { operation: "SumValues" }), calls, "UNKNOWN_OPERATION");
    await refused(
      runOperation(connection, { operation: "ReleaseOrder", rows: [{ OrderId: "1" }] }),
      calls,
      "INVALID_BINDING",
    );
    await refused(
      runOperation(connection, { operation: "ReleaseOrder", entitySet: "OrderSet" }),
      calls,
      "INVALID_BINDING",
    );
    await refused(
      runOperation(connection, {
        operation: "CopyOrder",
        entitySet: "OrderSet",
        rows: [{ OrderId: "1" }],
      }),
      calls,
      "INVALID_BINDING",
    );
    await refused(
      runOperation(connection, {
        operation: "GetPrice",
        entitySet: "OrderSet",
        params: { Material: "M" },
      }),
      calls,
      "INVALID_BINDING",
    );
    await refused(
      runOperation(connection, {
        operation: "ReleaseOrder",
        entitySet: "OrderSet",
        rows: [{ Note: "x" }],
      }),
      calls,
      "INVALID_KEY",
    );
  });

  it("refuses a row that is not there (a row load's gap) instead of calling without its key", async () => {
    const { connection, calls } = connect(SALES_V2);
    for (const row of [undefined, null]) {
      await refused(
        runOperation(connection, {
          operation: "CheckOrder",
          entitySet: "OrderSet",
          rows: [row as never],
        }),
        calls,
        "INVALID_KEY",
      );
    }
  });

  it("answers no row without a call", async () => {
    const { connection, calls } = connect(SALES_V2);
    expect(
      await runOperation(connection, {
        operation: "ReleaseOrder",
        entitySet: "OrderSet",
        rows: [],
      }),
    ).toEqual({ value: [] });
    expect(calls).toEqual([]);
  });

  it("takes a handle of the model module: its name, its entity set, its form", async () => {
    const { connection, calls } = connect(SALES_V2, () => json({ d: ORDER }));
    await runOperation(connection, {
      operation: { service: "sales", operation: "RecalcPrices", paramsType: "RecalcPricesParams" },
    });
    await runOperation(connection, {
      operation: {
        service: "sales",
        operation: "CopyOrder",
        entitySet: "OrderSet",
        paramsType: "CopyOrderParams",
      },
      params: { SourceOrder: "7" },
    });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST RecalcPrices",
      "POST CopyOrder?SourceOrder='7'",
    ]);
    // A handle of an operation the live service no longer offers.
    calls.length = 0;
    await refused(
      runOperation(connection, {
        operation: { service: "sales", operation: "Gone", paramsType: "GoneParams" },
      }),
      calls,
      "UNKNOWN_OPERATION",
    );
  });

  it("plans the model of a connection without a plan once, by its build record (the fast path)", async () => {
    const parsed = parseMetadata(SALES_V2);
    const model: ServiceModel = {
      ...pruneModel(parsed, { operations: { exclude: ["GetPrice"] } }),
      build: {
        service: "sales",
        operations: { exclude: ["GetPrice"] },
        metadata: "0",
        valueHelps: {},
      },
    };
    const { types } = buildServiceTypes(model, {
      service: "sales",
      operations: { exclude: ["GetPrice"] },
    });
    const calls: string[] = [];
    const fetch: ODataFetch = async (url, init) => {
      if (init.method !== "HEAD")
        calls.push(`${init.method} ${decodeURIComponent(url.slice(ROOT.length + 1))}`);
      return new Response(null, { status: 204, headers: { "x-csrf-token": "t" } });
    };
    const connection = { service: createODataService({ model, baseUrl: ROOT, fetch }), types };
    await runOperation(connection, { operation: "RecalcPrices" });
    expect(calls).toEqual(["POST RecalcPrices"]);
    expect(await rejection(runOperation(connection, { operation: "GetPrice" }))).toMatchObject({
      code: "UNKNOWN_OPERATION",
    });
  });
});

describe("runOperation on OData v4", () => {
  it("calls a bound action behind its entity with its row's token, and on the collection with If-Match: *", async () => {
    const { connection, calls } = connect(SALES_V4, () =>
      json({ "@odata.etag": 'W/"3"', OrderId: "1", Note: "ok" }),
    );
    const answer = await runOperation(connection, {
      operation: "demo.sales.release",
      entitySet: "Orders",
      rows: [{ OrderId: "1", __etag: 'W/"2"' }],
      params: { note: "ok" },
    });
    expect(answer.value).toEqual([{ OrderId: "1", Note: "ok", __etag: 'W/"3"' }]);
    await runOperation(connection, {
      operation: "closeAll",
      entitySet: "Orders",
      params: { reason: "eod" },
    });
    expect(calls).toEqual([
      {
        method: "POST",
        url: "Orders(OrderId='1')/demo.sales.release",
        headers: expect.objectContaining({ "if-match": 'W/"2"' }),
        body: { note: "ok" },
      },
      {
        method: "POST",
        url: "Orders/demo.sales.closeAll",
        headers: expect.objectContaining({ "if-match": "*" }),
        body: { reason: "eod" },
      },
    ]);
  });

  it("sends If-Match: * with an action on a row without a token when the ETag read finds the entity without one", async () => {
    const { connection, calls } = connect(SALES_V4, (call) =>
      call.method === "GET"
        ? json({ OrderId: "1", Note: "n" })
        : json({ OrderId: "1", Note: "ok" }),
    );

    await runOperation(connection, {
      operation: "demo.sales.release",
      entitySet: "Orders",
      rows: [{ OrderId: "1" }],
      params: { note: "ok" },
    });

    expect(calls.map(shown)).toEqual([
      "GET Orders(OrderId='1') -",
      "POST Orders(OrderId='1')/demo.sales.release *",
    ]);
  });

  it("calls a function bound to the collection with If-Match: *; on a set without a version token, the collection's operations send none", async () => {
    const counted = SALES_V4.replace(
      '<Action Name="ping"/>',
      `<Function Name="openCount" IsBound="true">
        <Parameter Name="_it" Type="Collection(self.Order)" Nullable="false"/>
        <ReturnType Type="Edm.Int32" Nullable="false"/>
      </Function>
      <Action Name="ping"/>`,
    );
    const answer = (call: { url: string }) =>
      call.url.includes("openCount") ? json({ value: 3 }) : new Response(null, { status: 204 });
    const { connection, calls } = connect(counted, answer);
    const free = connect(
      counted.replace(
        '<Annotation Term="Core.OptimisticConcurrency"><Collection/></Annotation>',
        "",
      ),
      answer,
    );

    for (const { connection: on } of [{ connection }, free]) {
      expect((await runOperation(on, { operation: "openCount", entitySet: "Orders" })).value).toBe(
        3,
      );
      await runOperation(on, {
        operation: "closeAll",
        entitySet: "Orders",
        params: { reason: "eod" },
      });
    }

    expect(calls.map(shown)).toEqual([
      "GET Orders/demo.sales.openCount() *",
      "POST Orders/demo.sales.closeAll *",
    ]);
    expect(free.calls.map(shown)).toEqual([
      "GET Orders/demo.sales.openCount() -",
      "POST Orders/demo.sales.closeAll -",
    ]);
  });

  it("calls a bound function on one row with If-Match: * on a set with a version token (never the row's token, nothing read first), and an unbound one by its import without", async () => {
    const { connection, calls } = connect(SALES_V4, (call) =>
      json({ value: call.url.startsWith("Count") ? 4 : "draft" }),
    );
    expect(
      (
        await runOperation(connection, {
          operation: "preview",
          entitySet: "Orders",
          rows: [{ OrderId: "1", __etag: "W/1" }],
        })
      ).value,
    ).toEqual(["draft"]);
    expect(
      (await runOperation(connection, { operation: "CountOpen", params: { since: "2026-01-01" } }))
        .value,
    ).toBe(4);
    // A function writes nothing: `*` says only that the entity is there, for a service that
    // demands If-Match on a bound call (SAP CAP answers 428 without), with or without a token.
    expect(
      await runOperation(connection, {
        operation: "preview",
        entitySet: "Orders",
        rows: [{ OrderId: "2" }],
      }),
    ).toEqual({ value: ["draft"] });
    expect(calls.map(shown)).toEqual([
      "GET Orders(OrderId='1')/demo.sales.preview() *",
      "GET CountOpen(since=2026-01-01) -",
      "GET Orders(OrderId='2')/demo.sales.preview() *",
    ]);
  });

  it("reads a 412 to If-Match: * as the entity gone (not-found), never as a change: nothing is sent again", async () => {
    // A function on a row, and an action whose ETag read found the entity without one.
    const { connection, calls } = connect(SALES_V4, (call) =>
      call.method === "GET" && !call.url.includes("preview")
        ? json({ OrderId: "1", Note: "n" })
        : precondition(),
    );

    const fn = await rejection(
      runOperation(connection, {
        operation: "preview",
        entitySet: "Orders",
        rows: [{ OrderId: "1" }],
      }),
    );
    const action = await rejection(
      runOperation(connection, {
        operation: "demo.sales.release",
        entitySet: "Orders",
        rows: [{ OrderId: "1" }],
        params: { note: "ok" },
      }),
    );

    expect(writeFailureOf(fn)).toBe("not-found");
    expect(writeFailureOf(action)).toBe("not-found");
    expect(calls.map(shown)).toEqual([
      "GET Orders(OrderId='1')/demo.sales.preview() *",
      "GET Orders(OrderId='1') -",
      "POST Orders(OrderId='1')/demo.sales.release *",
    ]);
  });

  it("sends no If-Match with a bound function on a set without a version token", async () => {
    const free = SALES_V4.replace(
      '<Annotation Term="Core.OptimisticConcurrency"><Collection/></Annotation>',
      "",
    );
    const { connection, calls } = connect(free, () => json({ value: "draft" }));

    await runOperation(connection, {
      operation: "preview",
      entitySet: "Orders",
      rows: [{ OrderId: "1" }],
    });

    expect(calls.map(shown)).toEqual(["GET Orders(OrderId='1')/demo.sales.preview() -"]);
  });

  it("refuses extra parameters, which OData v4 does not take", async () => {
    const { connection, calls } = connect(SALES_V4);
    await refused(
      runOperation(connection, { operation: "CountOpen", extra: { Context: "SD" } }),
      calls,
      "UNKNOWN_PARAMETER",
    );
  });
});

describe("runOperation with the verdicts of a Moost server's connection", () => {
  /** The verdicts of the build of SALES_V4 against a live service that changed. */
  function refusals(): Record<string, ODataOperationVerdict> {
    const saved = parseMetadata(SALES_V4);
    const live = parseMetadata(
      SALES_V4.replace(
        '<Parameter Name="reason" Type="Edm.String" Nullable="false"/>',
        '<Parameter Name="reason" Type="Edm.Int32" Nullable="false"/>',
      ).replace('<FunctionImport Name="CountOpen" Function="self.countOpen"/>', ""),
    );
    const options = { service: "sales" };
    const verdicts = operationVerdicts(
      { model: saved, plan: planService(saved, options) },
      { model: live, plan: planService(live, options) },
    );
    return Object.fromEntries(
      Object.entries(verdicts).filter(([, v]) => v.verdict !== "compatible"),
    );
  }

  it("refuses an operation gone or incompatible before any request, by name or by type", async () => {
    const { connection, calls } = connect(SALES_V4);
    const judged = { ...connection, refusals: refusals() };
    expect(Object.keys(judged.refusals)).toEqual(["OrderCloseAllParams", "CountOpenParams"]);
    const gone = await refused(
      runOperation(judged, { operation: "CountOpen" }),
      calls,
      "OPERATION_GONE",
    );
    expect(gone.message).toBe(
      "The data service no longer has the operation CountOpen (the service no longer has it)",
    );
    // An incompatible one is a fault of the server's build, no refusal a request can avoid: a
    // plain Error, which moost-db answers 500 (OPERATION_INCOMPATIBLE before atscript-db 0.1.197).
    const incompatible = async (promise: Promise<unknown>): Promise<Error> => {
      const error = await rejection(promise);
      expect(error).toBeInstanceOf(Error);
      expect(isODataWriteError(error), String(error)).toBe(false);
      expect(calls).toEqual([]);
      return error;
    };
    const changed = await incompatible(
      runOperation(judged, { operation: "closeAll", entitySet: "Orders", params: { reason: "x" } }),
    );
    expect(changed.message).toContain("parameter reason Edm.String → Edm.Int32");
    expect(changed.message).toContain("rebuild it");
    await incompatible(
      runOperation(judged, {
        operation: {
          service: "sales",
          operation: "demo.sales.closeAll",
          entitySet: "Orders",
          paramsType: "OrderCloseAllParams",
        },
      }),
    );
    // What still fits goes out; and without refusals, so does everything.
    await runOperation(judged, {
      operation: "preview",
      entitySet: "Orders",
      rows: [{ OrderId: "1", __etag: "W/1" }],
    });
    await runOperation(connection, { operation: "CountOpen" });
    expect(calls.map((c) => c.url)).toEqual([
      "Orders(OrderId='1')/demo.sales.preview()",
      "CountOpen(since=null)",
    ]);
  });
});

describe("runParameters", () => {
  it("names the parameters of the operation a run finds: no v4 binding parameter, a v2 key parameter", () => {
    const v4 = connect(SALES_V4).connection;
    expect(runParameters(v4, { operation: "closeAll", entitySet: "Orders" })).toEqual(["reason"]);
    expect(
      runParameters(v4, { operation: "demo.sales.release", entitySet: "Orders", rows: [{}] }),
    ).toEqual(["note"]);
    const v2 = connect(SALES_V2).connection;
    expect(
      runParameters(v2, { operation: "ReleaseOrder", entitySet: "OrderSet", rows: [{}] }),
    ).toEqual(["OrderId", "Note"]);
    expect(runParameters(v2, { operation: "GetPrice" })).toEqual(["Material", "Quantity", "On"]);
    expect(runParameters(v2, { operation: "Nope" })).toEqual([]);
  });
});
