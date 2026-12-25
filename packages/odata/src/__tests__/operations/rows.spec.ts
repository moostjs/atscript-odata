import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { ServiceModel } from "../../edm/model";
import { parseMetadata } from "../../edm/parse";
import { buildServiceTypes } from "../../emit/build-types";
import { runOperation, type ODataOperationConnection } from "../../operations";
import { createODataService, dbFailureOf } from "../../service";
import { isODataError, type ODataError } from "../../transport";
import { isODataWriteError, writeFailureOf } from "../../write";
import { server, type Handler, type Received } from "../batch-server";
import { SALES_V2, SALES_V4 } from "./fixtures";

const ROOT = "https://sap.example.com/sales";

const json = (body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) =>
  new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...init.headers },
  });

/** A connection over `xml`, its service behind the fake `$batch` server of `handler`. */
function connect(xml: string | ServiceModel, handler: Handler, options?: { batch?: false }) {
  const model = typeof xml === "string" ? parseMetadata(xml) : xml;
  const net = server(ROOT, handler, options);
  const service = createODataService({ model, baseUrl: ROOT, fetch: net.fetch });
  const { types, plan } = buildServiceTypes(model, { service: "sales" });
  const connection: ODataOperationConnection = { service, types, plan };
  return { connection, net, model };
}

/** A connection over the v2 sales service with auto-batching, behind a server with no `$batch`. */
function autoConnect() {
  const model = parseMetadata(SALES_V2);
  const net = server(ROOT, gateway, { batch: false });
  const service = createODataService({
    model,
    baseUrl: ROOT,
    fetch: net.fetch,
    batch: { auto: true },
  });
  const { types, plan } = buildServiceTypes(model, { service: "sales" });
  const connection: ODataOperationConnection = { service, types, plan };
  return { connection, net, service };
}

/** The HTTP calls but the token fetch. */
const sent = (net: { log: string[] }) => net.log.filter((line) => !line.startsWith("HEAD"));

async function rejection(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

const ROWS = ["1", "2", "3"].map((OrderId) => ({ OrderId, __etag: `W/"${OrderId}"` }));

afterEach(() => {
  vi.useRealTimers();
});

/** v2 Gateway: a release is refused for order 2, with a message that names its entity. */
const gateway: Handler = (request) => {
  const id = /OrderId='(\d+)'/.exec(request.resource)?.[1];
  if (request.resource.startsWith("OrderSet(")) {
    return json({ d: { __metadata: { etag: `W/"read-${id}"` }, OrderId: id } });
  }
  if (id === "2") {
    return json(
      {
        error: {
          code: "ZSALES/017",
          message: { lang: "en", value: "Order 2 is blocked" },
          innererror: {
            errordetails: [
              { code: "ZSALES/017", message: "Order 2 is blocked", target: "/OrderSet('2')" },
              { code: "ZSALES/018", message: "Ask the sales office", target: "" },
            ],
          },
        },
      },
      { status: 400 },
    );
  }
  return json(
    { d: { __metadata: { etag: `W/"new-${id}"` }, OrderId: id, Note: "ok" } },
    { headers: { "sap-message": JSON.stringify({ code: "Z/1", message: `Released ${id}` }) } },
  );
};

/** v4 RAP: a release is refused for order 2, the error naming its request by Content-ID. */
const rap: Handler = (request: Received) => {
  const id = /OrderId='(\d+)'/.exec(request.resource)?.[1];
  if (request.method === "GET" && request.resource.includes("preview")) {
    return json({ value: `preview ${id}` });
  }
  if (id === "2") {
    return json(
      {
        error: {
          code: "BLOCKED",
          message: "Order 2 is blocked",
          ...(request.contentId === undefined ? {} : { "@Core.ContentID": request.contentId }),
        },
      },
      { status: 400 },
    );
  }
  return json({ OrderId: id, Note: "ok" }, { headers: { etag: `W/"new-${id}"` } });
};

/** A run of the v2 `ReleaseOrder` on `rows`. */
const releaseOrder = (rows: object[], extra: object = {}) => ({
  operation: "ReleaseOrder",
  entitySet: "OrderSet",
  rows: rows as Record<string, unknown>[],
  ...extra,
});

/** A run of the v4 `release` on `rows`. */
const release4 = (rows: object[], extra: object = {}) => ({
  operation: "release",
  entitySet: "Orders",
  rows: rows as Record<string, unknown>[],
  ...extra,
});

describe("runOperation on several rows, OData v2", () => {
  const release = releaseOrder;

  it("sends one $batch, each row in a changeset of its own (isolated, the default), and answers each row", async () => {
    const { connection, net } = connect(SALES_V2, gateway);

    const answer = await runOperation(connection, release(ROWS));

    expect(net.batches).toEqual([
      [
        { changeset: ["POST ReleaseOrder?OrderId='1'"] },
        { changeset: ["POST ReleaseOrder?OrderId='2'"] },
        { changeset: ["POST ReleaseOrder?OrderId='3'"] },
      ],
    ]);
    expect(sent(net)).toEqual(["POST $batch"]);
    expect(answer.value).toEqual([
      { OrderId: "1", Note: "ok", __etag: 'W/"new-1"' },
      null,
      { OrderId: "3", Note: "ok", __etag: 'W/"new-3"' },
    ]);
    expect(answer.failed).toHaveLength(1);
    expect(answer.failed![0]!.index).toBe(1);
    const error = answer.failed![0]!.error as ODataError;
    // As the call alone would have failed: its own changeset of one.
    expect([error.status, error.code, error.changeset]).toEqual([400, "ZSALES/017", { size: 1 }]);
    expect(answer.messages).toEqual(["Released 1", "Released 3"]);
    expect(answer.details).toEqual([
      { code: "Z/1", message: "Released 1", id: { OrderId: "1" } },
      { code: "Z/1", message: "Released 3", id: { OrderId: "3" } },
    ]);
  });

  it("sends every row's token as If-Match in its part", async () => {
    const ifMatch: (string | undefined)[] = [];
    const { connection } = connect(SALES_V2, (request) => {
      ifMatch.push(request.headers["if-match"]);
      return gateway(request);
    });

    await runOperation(connection, release(ROWS));

    expect(ifMatch).toEqual(['W/"1"', 'W/"2"', 'W/"3"']);
  });

  it("refuses the run as a whole under changeSet: one error, the message that names a row's key path at that row", async () => {
    const { connection, net } = connect(SALES_V2, gateway);

    const error = await rejection(
      runOperation(connection, release(ROWS, { grouping: "changeSet" })),
    );

    expect(net.batches).toEqual([
      [
        {
          changeset: [
            "POST ReleaseOrder?OrderId='1'",
            "POST ReleaseOrder?OrderId='2'",
            "POST ReleaseOrder?OrderId='3'",
          ],
        },
      ],
    ]);
    expect(isODataError(error)).toBe(true);
    expect(error.changeset).toEqual({ size: 3 });
    // v2 has no Content-ID: a message is a row's only by a target that is its key path.
    expect(error.details.map((d: { row?: number; message: string }) => [d.row, d.message])).toEqual(
      [
        [1, "Order 2 is blocked"],
        [undefined, "Ask the sales office"],
      ],
    );
    const failure = dbFailureOf(error, { model: connection.service.model, entitySet: "OrderSet" });
    expect(failure).toMatchObject({ code: "INVALID_QUERY", status: 400 });
    expect(failure!.entries).toEqual([
      {
        path: "[1]",
        message: "Order 2 is blocked",
        code: "ZSALES/017",
        params: { id: { OrderId: "2" } },
      },
      { path: "", message: "Ask the sales office", code: "ZSALES/018" },
    ]);
  });

  it("answers an applied changeSet run as isolated: each message with its row's key", async () => {
    const { connection, net } = connect(SALES_V2, gateway);
    const rows = ROWS.filter((row) => row.OrderId !== "2");

    const answer = await runOperation(connection, release(rows, { grouping: "changeSet" }));

    expect(net.batches).toEqual([
      [{ changeset: ["POST ReleaseOrder?OrderId='1'", "POST ReleaseOrder?OrderId='3'"] }],
    ]);
    expect(answer.failed).toBeUndefined();
    expect(answer.details).toEqual([
      { code: "Z/1", message: "Released 1", id: { OrderId: "1" } },
      { code: "Z/1", message: "Released 3", id: { OrderId: "3" } },
    ]);
  });

  it("gives a message of an applied changeSet run the key of the row its target names, and none where that is no row of the run", async () => {
    const { connection } = connect(SALES_V2, (request) => {
      if (!request.resource.includes("OrderId='1'")) return json({ d: { OrderId: "3" } });
      // The first call's answer carries messages about the whole changeset.
      const message = {
        code: "Z/1",
        message: "Released 1",
        target: "/OrderSet('1')/Note",
        details: [
          { code: "Z/2", message: "Order 3 waits for stock", target: "/OrderSet(OrderId='3')" },
          { code: "Z/3", message: "Order 7 is linked", target: "/OrderSet('7')" },
          { code: "Z/4", message: "Note set", target: "Note" },
        ],
      };
      const headers = { "sap-message": JSON.stringify(message) };
      return json({ d: { OrderId: "1" } }, { headers });
    });
    const rows = ROWS.filter((row) => row.OrderId !== "2");

    const answer = await runOperation(connection, release(rows, { grouping: "changeSet" }));

    expect(answer.details!.map(({ message, id }) => [message, id])).toEqual([
      ["Released 1", { OrderId: "1" }],
      ["Order 3 waits for stock", { OrderId: "3" }],
      ["Order 7 is linked", undefined],
      ["Note set", { OrderId: "1" }],
    ]);
  });

  it("goes one call after the other with batch: false, on past a failed row, and answers alike", async () => {
    const { connection, net } = connect(SALES_V2, gateway);

    const answer = await runOperation(connection, release(ROWS, { batch: false }));

    expect(net.batches).toEqual([]);
    expect(sent(net)).toEqual([
      "POST ReleaseOrder?OrderId='1'",
      "POST ReleaseOrder?OrderId='2'",
      "POST ReleaseOrder?OrderId='3'",
    ]);
    expect(answer.value).toEqual([
      { OrderId: "1", Note: "ok", __etag: 'W/"new-1"' },
      null,
      { OrderId: "3", Note: "ok", __etag: 'W/"new-3"' },
    ]);
    expect(answer.failed!.map((f) => f.index)).toEqual([1]);
    expect((answer.failed![0]!.error as ODataError).code).toBe("ZSALES/017");
  });

  it("refuses a changeSet run that cannot go out as one $batch, before any call", async () => {
    const { connection, net } = connect(SALES_V2, gateway);

    const error = await rejection(
      runOperation(connection, release(ROWS, { grouping: "changeSet", batch: false })),
    );

    expect(isODataWriteError(error)).toBe(true);
    expect(error.code).toBe("CHANGESET_WITHOUT_BATCH");
    expect(dbFailureOf(error)).toMatchObject({
      code: "NOT_SUPPORTED",
      status: 400,
      entries: [{ path: "", code: "NOT_SUPPORTED" }],
    });
    expect(net.log).toEqual([]);
  });

  it("goes one by one on a service whose $metadata says it has no $batch", async () => {
    const model = parseMetadata(SALES_V2);
    model.annotations["@Org.OData.Capabilities.V1.BatchSupported"] = false;
    const { connection, net } = connect(model, gateway);

    await runOperation(connection, release(ROWS.slice(0, 2)));

    expect(net.batches).toEqual([]);
    expect(sent(net)).toEqual(["POST ReleaseOrder?OrderId='1'", "POST ReleaseOrder?OrderId='2'"]);
  });

  it("sends the rows again one by one when the service has no $batch endpoint, and no $batch after", async () => {
    const { connection, net } = connect(SALES_V2, gateway, { batch: false });

    const first = await runOperation(connection, release(ROWS.slice(0, 2)));
    const second = await runOperation(connection, release(ROWS.slice(0, 2)));

    expect(sent(net)).toEqual([
      "POST $batch",
      "POST ReleaseOrder?OrderId='1'",
      "POST ReleaseOrder?OrderId='2'",
      "POST ReleaseOrder?OrderId='1'",
      "POST ReleaseOrder?OrderId='2'",
    ]);
    expect(first.failed!.map((f) => f.index)).toEqual([1]);
    expect(second.value).toEqual(first.value);
  });

  it("tries $batch again ten minutes after the service answered it has no $batch endpoint", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { connection, net } = connect(SALES_V2, gateway, { batch: false });

    await runOperation(connection, release(ROWS.slice(0, 2)));
    vi.setSystemTime(Date.now() + 10 * 60 * 1000 - 1);
    await runOperation(connection, release(ROWS.slice(0, 2)));
    expect(sent(net).filter((line) => line === "POST $batch")).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1);
    await runOperation(connection, release(ROWS.slice(0, 2)));

    expect(sent(net).filter((line) => line === "POST $batch")).toHaveLength(2);
  });

  it("throws the failure of a $batch refused as a whole: nothing known to have run", async () => {
    const { connection } = connect(SALES_V2, gateway);
    const net = server(ROOT, gateway);
    const service = createODataService({
      model: connection.service.model,
      baseUrl: ROOT,
      fetch: async (url, init) =>
        url.includes("$batch")
          ? new Response("Unauthorized", { status: 401 })
          : net.fetch(url, init),
    });

    const error = await rejection(runOperation({ ...connection, service }, release(ROWS)));

    expect(isODataError(error)).toBe(true);
    expect(error.status).toBe(401);
    expect(error.changeset).toBeUndefined();
  });

  it("reads the ETags of rows without a token first, in a $batch of their own", async () => {
    const { connection, net } = connect(SALES_V2, gateway);

    const answer = await runOperation(connection, release([{ OrderId: "1" }, { OrderId: "3" }]));

    expect(net.batches).toEqual([
      ["GET OrderSet(OrderId='1')", "GET OrderSet(OrderId='3')"],
      [
        { changeset: ["POST ReleaseOrder?OrderId='1'"] },
        { changeset: ["POST ReleaseOrder?OrderId='3'"] },
      ],
    ]);
    expect(answer.failed).toBeUndefined();
  });

  it("sends If-Match: * for a row whose ETag read finds the entity without one", async () => {
    const ifMatch: Record<string, string | undefined> = {};
    const { connection } = connect(SALES_V2, (request) => {
      const id = /OrderId='(\d+)'/.exec(request.resource)?.[1];
      if (request.resource.startsWith("OrderSet(")) {
        // Order 3 comes without an ETag.
        return json({
          d: { ...(id === "3" ? {} : { __metadata: { etag: `W/"read-${id}"` } }), OrderId: id },
        });
      }
      ifMatch[id!] = request.headers["if-match"];
      return json({ d: { OrderId: id } });
    });

    const answer = await runOperation(connection, release([{ OrderId: "1" }, { OrderId: "3" }]));

    expect(answer.failed).toBeUndefined();
    expect(ifMatch).toEqual({ "1": 'W/"read-1"', "3": "*" });
  });

  it("refuses a changeSet run whose ETag reads find no $batch endpoint: never row by row", async () => {
    const { connection, net } = connect(SALES_V2, gateway, { batch: false });

    const error = await rejection(
      runOperation(
        connection,
        release([{ OrderId: "1" }, { OrderId: "3" }], { grouping: "changeSet" }),
      ),
    );

    // Refused as a run without $batch is: its calls cannot go one by one.
    expect(isODataWriteError(error)).toBe(true);
    expect(error.code).toBe("CHANGESET_WITHOUT_BATCH");
    expect(error.message).toMatch(/all or none \(grouping changeSet\), which needs \$batch/);
    expect(dbFailureOf(error)).toMatchObject({ code: "NOT_SUPPORTED", status: 400 });
    expect(sent(net)).toEqual(["POST $batch"]);
  });

  it("knows what auto-batching learned, no $batch endpoint: a changeSet run is refused before any call", async () => {
    const { connection, net, service } = autoConnect();

    await Promise.all(
      ["1", "3"].map((OrderId) => service.readOne({ entitySet: "OrderSet", key: { OrderId } })),
    );
    const error = await rejection(
      runOperation(connection, release(ROWS, { grouping: "changeSet" })),
    );

    expect(isODataWriteError(error)).toBe(true);
    expect(error.code).toBe("CHANGESET_WITHOUT_BATCH");
    expect(sent(net).filter((line) => line === "POST $batch")).toHaveLength(1);
    expect(sent(net).filter((line) => line.includes("ReleaseOrder"))).toEqual([]);
  });

  it("tells auto-batching what a run learned, no $batch endpoint: the calls of a pass go alone", async () => {
    const { connection, net, service } = autoConnect();

    await runOperation(connection, release(ROWS.slice(0, 2)));
    net.log.length = 0;
    await Promise.all(
      ["1", "3"].map((OrderId) => service.readOne({ entitySet: "OrderSet", key: { OrderId } })),
    );

    expect(sent(net).toSorted()).toEqual([
      "GET OrderSet(OrderId='1')",
      "GET OrderSet(OrderId='3')",
    ]);
  });

  it("refuses a changeSet run whose ETag read of a row failed before its changeset goes out: nothing applied", async () => {
    const missing: Handler = (request) =>
      request.method === "GET" && request.resource === "OrderSet(OrderId='2')"
        ? json(
            { error: { code: "ZSALES/404", message: { lang: "en", value: "Order 2 is gone" } } },
            { status: 410 },
          )
        : gateway(request);
    const { connection, net } = connect(SALES_V2, missing);

    const error = await rejection(
      runOperation(
        connection,
        release([{ OrderId: "1" }, { OrderId: "2" }, { OrderId: "3" }], { grouping: "changeSet" }),
      ),
    );

    expect(net.batches).toEqual([
      ["GET OrderSet(OrderId='1')", "GET OrderSet(OrderId='2')", "GET OrderSet(OrderId='3')"],
    ]);
    expect(isODataError(error)).toBe(true);
    expect(error.changeset).toEqual({ size: 3 });
    const failure = dbFailureOf(error, { model: connection.service.model, entitySet: "OrderSet" });
    expect(failure).toMatchObject({ code: "CONFLICT", status: 409 });
    expect(failure!.entries).toEqual([
      {
        path: "[1]",
        message: "Order 2 is gone",
        code: "ZSALES/404",
        params: { id: { OrderId: "2" } },
      },
    ]);
  });

  it.each(["isolated", "changeSet"] as const)(
    "fails a row whose ETag read finds no entity as not found, never sending it without If-Match (%s)",
    async (grouping) => {
      // Order 2 is gone; a call of it without If-Match would be answered 428.
      const missing: Handler = (request) => {
        const id = /OrderId='(\d+)'/.exec(request.resource)?.[1];
        if (request.method === "GET" && id === "2") {
          return json(
            { error: { code: "/IWBEP/CM_MGW_RT/020", message: { value: "Not found" } } },
            { status: 404 },
          );
        }
        if (id === "2" && !request.headers["if-match"]) {
          return json({ error: { code: "428", message: { value: "Required" } } }, { status: 428 });
        }
        return gateway(request);
      };
      const { connection, net } = connect(SALES_V2, missing);
      const rows = ["1", "2", "3"].map((OrderId) => ({ OrderId }));

      const outcome = await runOperation(connection, release(rows, { grouping })).catch(
        (error: unknown) => error,
      );

      const calls = net.batches.slice(1).flat();
      if (grouping === "isolated") {
        // Order 2's call is never sent; it fails as not found, the others run.
        expect(calls).toEqual([
          { changeset: ["POST ReleaseOrder?OrderId='1'"] },
          { changeset: ["POST ReleaseOrder?OrderId='3'"] },
        ]);
        const { failed } = outcome as { failed: { index: number; error: unknown }[] };
        expect(failed.map((f) => [f.index, writeFailureOf(f.error)])).toEqual([[1, "not-found"]]);
        return;
      }
      // The changeset is never sent: refused as a whole, as a failed read refuses it.
      expect(calls).toEqual([]);
      expect(isODataError(outcome)).toBe(true);
      const failure = dbFailureOf(outcome, {
        model: connection.service.model,
        entitySet: "OrderSet",
      });
      expect(failure).toMatchObject({ code: "CONFLICT", status: 409 });
      expect(failure!.entries.map((entry) => entry.path)).toEqual(["[1]"]);
    },
  );

  it("sends each row with the ETag its read gave when the reads went one by one: no second read", async () => {
    const { connection, net } = connect(SALES_V2, gateway, { batch: false });

    await runOperation(connection, release([{ OrderId: "1" }, { OrderId: "3" }]));

    expect(sent(net)).toEqual([
      "POST $batch",
      "GET OrderSet(OrderId='1')",
      "GET OrderSet(OrderId='3')",
      "POST ReleaseOrder?OrderId='1'",
      "POST ReleaseOrder?OrderId='3'",
    ]);
    const posts = net.log.flatMap((line, index) =>
      line.startsWith("POST ReleaseOrder") ? [net.headers[index]!["if-match"]] : [],
    );
    expect(posts).toEqual(['W/"read-1"', 'W/"read-3"']);
  });

  it("remembers a changeSet run's $batch the service has no endpoint for: the next run is refused before any call", async () => {
    const { connection, net } = connect(SALES_V2, gateway, { batch: false });

    const first = await rejection(
      runOperation(connection, release(ROWS, { grouping: "changeSet" })),
    );
    const second = await rejection(
      runOperation(connection, release(ROWS, { grouping: "changeSet" })),
    );

    // The first run learned it, and is refused as the second is, in the same words.
    expect(isODataWriteError(first)).toBe(true);
    expect(first.code).toBe("CHANGESET_WITHOUT_BATCH");
    expect(first.message).toBe(second.message);
    expect(isODataWriteError(second)).toBe(true);
    expect(second.code).toBe("CHANGESET_WITHOUT_BATCH");
    expect(sent(net)).toEqual(["POST $batch"]);
  });

  it("splits a run past the transport's maxParts into consecutive $batch requests", async () => {
    const model = parseMetadata(SALES_V2);
    const net = server(ROOT, gateway);
    const service = createODataService({
      model,
      baseUrl: ROOT,
      fetch: net.fetch,
      batch: { maxParts: 2 },
    });
    const { types, plan } = buildServiceTypes(model, { service: "sales" });

    const answer = await runOperation({ service, types, plan }, release(ROWS));

    expect(net.batches.map((batch) => batch.length)).toEqual([2, 1]);
    expect(answer.value).toHaveLength(3);
  });
});

describe("runOperation on several rows, OData v4", () => {
  const release = release4;

  it("sends one changeset for the operation's own grouping (changeSet), Content-ID 1..n, and answers each row", async () => {
    const { connection, net } = connect(SALES_V4, rap);
    const rows = ROWS.filter((row) => row.OrderId !== "2");

    const answer = await runOperation(connection, release(rows));

    expect(net.batches).toEqual([
      [
        {
          changeset: [
            "POST Orders(OrderId='1')/demo.sales.release",
            "POST Orders(OrderId='3')/demo.sales.release",
          ],
        },
      ],
    ]);
    expect(answer.value).toEqual([
      { OrderId: "1", Note: "ok", __etag: 'W/"new-1"' },
      { OrderId: "3", Note: "ok", __etag: 'W/"new-3"' },
    ]);
    expect(answer.failed).toBeUndefined();
  });

  it("answers the messages of an applied changeSet run with their rows' keys", async () => {
    const messages = (...list: object[]) => ({
      headers: { "sap-messages": JSON.stringify(list) },
    });
    const { connection } = connect(SALES_V4, (request) =>
      request.resource.includes("OrderId='1'")
        ? json(
            { OrderId: "1" },
            messages(
              { code: "Z/1", message: "Released 1" },
              { code: "Z/2", message: "Check order 3", target: "/Orders(OrderId='3')/Note" },
              { code: "Z/3", message: "Of a request", "@Core.ContentID": "2" },
            ),
          )
        : json({ OrderId: "3" }, messages({ code: "Z/1", message: "Released 3" })),
    );
    const rows = ROWS.filter((row) => row.OrderId !== "2");

    const answer = await runOperation(connection, release(rows));

    expect(answer.details!.map(({ message, id }) => [message, id])).toEqual([
      ["Released 1", { OrderId: "1" }],
      ["Check order 3", { OrderId: "3" }],
      ["Of a request", undefined],
      ["Released 3", { OrderId: "3" }],
    ]);
  });

  it("refuses a changeSet run as a whole: the error names the failed row by its request's Content-ID", async () => {
    const { connection } = connect(SALES_V4, rap);

    const error = await rejection(runOperation(connection, release(ROWS)));

    expect(error.changeset).toEqual({ size: 3 });
    const failure = dbFailureOf(error, { model: connection.service.model, entitySet: "Orders" });
    expect(failure).toMatchObject({
      code: "INVALID_QUERY",
      status: 400,
      message: "Order 2 is blocked",
    });
    expect(failure!.entries).toEqual([
      {
        path: "[1]",
        message: "Order 2 is blocked",
        code: "BLOCKED",
        params: { id: { OrderId: "2" } },
      },
    ]);
  });

  it("sends each row in a changeset of one with continue-on-error under isolated, the failed one answered alone", async () => {
    const { connection, net } = connect(SALES_V4, rap);

    const answer = await runOperation(connection, release(ROWS, { grouping: "isolated" }));

    expect(net.batches).toEqual([
      [
        { changeset: ["POST Orders(OrderId='1')/demo.sales.release"] },
        { changeset: ["POST Orders(OrderId='2')/demo.sales.release"] },
        { changeset: ["POST Orders(OrderId='3')/demo.sales.release"] },
      ],
    ]);
    expect(
      net.headers.find((headers) => headers["content-type"]?.startsWith("multipart")),
    ).toMatchObject({
      prefer: "odata.continue-on-error",
    });
    expect(answer.value).toEqual([
      { OrderId: "1", Note: "ok", __etag: 'W/"new-1"' },
      null,
      { OrderId: "3", Note: "ok", __etag: 'W/"new-3"' },
    ]);
    const error = answer.failed![0]!.error as ODataError;
    expect([error.status, error.changeset]).toEqual([400, { size: 1, contentId: "2" }]);
    expect(dbFailureOf(error)!.entries).toEqual([
      { path: "", message: "Order 2 is blocked", code: "BLOCKED" },
    ]);
  });

  it("sends a function on several rows a part per row with If-Match: *, whatever the grouping", async () => {
    const ifMatch: (string | undefined)[] = [];
    const { connection, net } = connect(SALES_V4, (request) => {
      ifMatch.push(request.headers["if-match"]);
      return rap(request);
    });

    const answer = await runOperation(connection, {
      operation: "preview",
      entitySet: "Orders",
      rows: [{ OrderId: "1" }, { OrderId: "3" }],
      grouping: "changeSet",
    });

    expect(net.batches).toEqual([
      [
        "GET Orders(OrderId='1')/demo.sales.preview()",
        "GET Orders(OrderId='3')/demo.sales.preview()",
      ],
    ]);
    expect(answer.value).toEqual(["preview 1", "preview 3"]);
    // A function writes nothing: no row's token, no ETag read; `*` for a service demanding one.
    expect(ifMatch).toEqual(["*", "*"]);
  });

  it("never goes row by row when another run learns there is no $batch while its ETag reads are out: refused, nothing applied", async () => {
    const applied: string[] = [];
    const net = server(ROOT, (request) => {
      const id = /OrderId='(\d+)'/.exec(request.resource)?.[1];
      if (request.method === "GET")
        return json({ OrderId: id }, { headers: { etag: `W/"${id}"` } });
      if (id !== "2") applied.push(request.resource);
      return rap(request);
    });
    let batches = 0;
    let releaseReads!: () => void;
    const held = new Promise<void>((resolve) => (releaseReads = resolve));
    const model = parseMetadata(SALES_V4);
    const service = createODataService({
      model,
      baseUrl: ROOT,
      fetch: async (url, init) => {
        if (!url.endsWith("$batch")) return net.fetch(url, init);
        batches++;
        // The changeSet run's ETag reads, answered once the other run learned "no $batch".
        if (batches === 1) {
          const answer = await net.fetch(url, init);
          await held;
          return answer;
        }
        return batches === 2 ? new Response("Not Found", { status: 404 }) : net.fetch(url, init);
      },
    });
    const { types, plan } = buildServiceTypes(model, { service: "sales" });
    const connection: ODataOperationConnection = { service, types, plan };

    // `release` is ChangeSet by the build; rows without a token: their ETags are read first.
    const together = rejection(
      runOperation(connection, release(["1", "2", "3"].map((OrderId) => ({ OrderId })))),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    // A run of its own on the same service, whose $batch is answered 404.
    await runOperation(connection, release([ROWS[0]!, ROWS[2]!], { grouping: "isolated" }));
    applied.length = 0;
    releaseReads();
    const error = await together;

    expect(isODataWriteError(error)).toBe(true);
    expect(error.code).toBe("CHANGESET_WITHOUT_BATCH");
    expect(applied).toEqual([]);
  });

  it("answers no row without a call, one row as a plain call", async () => {
    const { connection, net } = connect(SALES_V4, rap);

    expect(await runOperation(connection, release([]))).toEqual({ value: [] });
    const one = await runOperation(connection, release([ROWS[0]!]));

    expect(net.batches).toEqual([]);
    expect(sent(net)).toEqual(["POST Orders(OrderId='1')/demo.sales.release"]);
    expect(one).toEqual({ value: [{ OrderId: "1", Note: "ok", __etag: 'W/"new-1"' }] });
  });
});
