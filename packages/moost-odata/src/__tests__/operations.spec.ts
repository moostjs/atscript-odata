import { readFileSync } from "node:fs";

import { Client, ClientError, TransportError } from "@atscript/db-client";
import { createODataSpace, type ODataSpace } from "@atscript/db-odata";
import {
  DbAction,
  DbActionID,
  DbActionRow,
  DbActionRows,
  DbActionsFrom,
  InputForm,
  ReadableController,
  TableController,
  clearDbSpaces,
  provideDbSpace,
  versionMismatchError,
  type TDbRequestContext,
} from "@atscript/moost-db";
import type { ODataOperationRef } from "@atscript/odata";
import { defineAnnotatedType, type TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { Authenticate, HttpError, Post, defineAuthGuard } from "@moostjs/event-http";
import { Controller, Inherit } from "moost";
import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";

import { SALES_V2, SALES_V4 } from "../../../odata/src/__tests__/operations/fixtures";
import { propsOf } from "../../../odata/src/__tests__/view-type";
import { operationsClient } from "../client";
import { basicAuth, ODataOperation, ODataReadableController } from "../index";
import { generateService, removeCompiled, typeErrors, type GeneratedService } from "./compile";
import {
  batchingOData,
  json,
  rejection,
  serve,
  stopServers,
  text,
  v2Error,
  type ODataCall,
  type ODataReply,
} from "./helpers";

afterEach(stopServers);
afterEach(clearDbSpaces);
afterAll(removeCompiled);

const ROOT = "https://sap.example.com/sap/opu/odata/sap/ZSALES_SRV";
const ROOT4 = "https://sap.example.com/sap/opu/odata4/sap/zsales/srvd/sap/zsales/0001";

/** An order of the v2 service as the gate reads it: key, availability and ETag. */
const order = (id: string, release: boolean | null = true, etag = `W/"${id}"`) => ({
  __metadata: { etag },
  OrderId: id,
  Release_ac: release,
});

/** The calls the server sent to the service but the `$metadata` read and the CSRF token's. */
const calls = (net: { calls: ODataCall[] }) =>
  net.calls
    .filter((call) => !call.path.startsWith("$metadata") && call.method !== "HEAD")
    .map(
      (call) =>
        `${call.method} ${call.path}${call.headers["if-match"] ? ` If-Match ${call.headers["if-match"]}` : ""}`,
    );

const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

interface Setup {
  /** The live `$metadata`; default the saved one. */
  live?: string;
  /** Answers the calls but the `$metadata` read and the CSRF token. */
  route?: (call: ODataCall) => ODataReply | Promise<ODataReply>;
  /** The application's controllers over the generated module; default the two leaves. */
  declare?: (generated: GeneratedService) => Function[];
  generated?: Promise<GeneratedService>;
  root?: string;
  /** The space's `batch: false`: no `$batch` at all. */
  batch?: false;
}

/** A Moost server over a live space of the generated service, as an application declares it. */
async function server(setup: Setup = {}) {
  // A generated module holds one live state per process: each server gets its own.
  const generated = await (setup.generated ?? generateService(SALES_V2, { name: "sales" }));
  const root = setup.root ?? ROOT;
  const saved = generated.module.model;
  const live = setup.live ?? (saved.version === "v2" ? SALES_V2 : SALES_V4);
  const net = batchingOData(root, (call) => {
    if (call.path.startsWith("$metadata")) {
      return text(live, { headers: { "content-type": "application/xml" } });
    }
    if (call.method === "HEAD") return text("", { headers: { "x-csrf-token": "T1" } });
    return setup.route?.(call) ?? json({ d: {} });
  });
  const warn = vi.fn();
  const space = createODataSpace({
    baseUrl: root,
    fetch: net.fetch,
    model: saved,
    types: generated.types,
    init: basicAuth({ user: "SVC", password: "pw" }),
    logger: { warn, error: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() } as never,
    ...(setup.batch === false ? { batch: false as const } : {}),
  });
  provideDbSpace(space, "sales");
  const controllers = setup.declare?.(generated) ?? leaves(generated);
  await space.connect();
  const app = await serve((moost) => moost.registerControllers(...controllers));
  return { app, net, warn, space, generated };
}

/** The application's leaves: the set's controller and the operations controller. */
function leaves(generated: GeneratedService): Function[] {
  const { OrderSetBase, SalesOperationsBase } = generated.controllers;
  @TableController(generated.types.Order as never, "sales/OrderSet")
  class OrderSetController extends OrderSetBase {}
  @Inherit()
  @Controller("sales/ops")
  class SalesOperations extends SalesOperationsBase {}
  return [OrderSetController, SalesOperations];
}

/** A v2 import's answer. */
const v2Answer = (body: unknown, headers: Record<string, string> = {}) =>
  json({ d: body }, { headers });

describe("generated set bases over a live space", () => {
  it("list the bound operations as db actions with their build facts, and serve their forms", async () => {
    const { app } = await server();

    const meta = (await app.get("/sales/OrderSet/meta")).body;
    const form = (await app.get("/sales/OrderSet/meta/form/ReleaseOrderParams")).body;

    expect(meta.actions).toEqual([
      {
        name: "ReleaseOrder",
        label: "Release",
        level: "rows",
        processor: "backend",
        value: "/sales/OrderSet/actions/ReleaseOrder",
        inputForm: "ReleaseOrderParams",
        disabled: "(rows) => rows.map((row) => row.Release_ac === false)",
        queryTarget: { maxRows: 50 },
      },
      {
        name: "CopyOrder",
        label: "CopyOrder",
        level: "table",
        processor: "backend",
        value: "/sales/OrderSet/actions/CopyOrder",
        inputForm: "CopyOrderParams",
      },
      {
        name: "CheckOrder",
        label: "CheckOrder",
        level: "rows",
        processor: "backend",
        value: "/sales/OrderSet/actions/CheckOrder",
        queryTarget: { maxRows: 50 },
      },
    ]);
    expect(Object.keys(form.type.props)).toEqual(["Note"]);
    expect(form.metadata["meta.label"]).toBe("Release");
    expect(app.logs).toEqual([]);
  });

  it("run an operation on one row: the gate's read of the key, availability and token, then the call with If-Match", async () => {
    const { app, net } = await server({
      route: (call) => {
        if (call.path.startsWith("OrderSet?")) return json({ d: { results: [order("1")] } });
        return v2Answer(
          { __metadata: { etag: 'W/"2"' }, OrderId: "1", Note: "ok" },
          {
            "sap-message": JSON.stringify({
              code: "Z/1",
              message: "Released",
              severity: "success",
            }),
          },
        );
      },
    });

    const answer = await app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ ids: [{ OrderId: "1" }], input: { Note: "ok" } }),
    );

    // moost-db's action target summary, with the operation's answer.
    expect(answer.body).toEqual({
      matched: 1,
      processed: 1,
      skipped: [],
      failed: [],
      value: [{ OrderId: "1", Note: "ok", __etag: 'W/"2"' }],
      message: "Released",
      messages: ["Released"],
      details: [expect.objectContaining({ code: "Z/1", message: "Released" })],
    });
    expect(calls(net)).toEqual([
      "GET OrderSet?$filter=OrderId eq '1'&$select=OrderId,Release_ac",
      `POST ReleaseOrder?OrderId='1'&Note='ok' If-Match W/"1"`,
    ]);
    // The server's credentials, its session.
    expect(net.calls.at(-1)!.headers.authorization).toMatch(/^Basic /);
    expect(net.calls.at(-1)!.headers["x-csrf-token"]).toBe("T1");
  });

  it("skip the rows the availability path says no to, and answer 409 when none is left", async () => {
    const { app, net } = await server({
      route: (call) => {
        if (call.path.startsWith("OrderSet?")) {
          return json({ d: { results: [order("1", false), order("2", null)] } });
        }
        return v2Answer({ OrderId: "2" });
      },
    });

    // `null` is unknown: the service decides.
    const two = await app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ ids: [{ OrderId: "1" }, { OrderId: "2" }] }),
    );
    const one = await app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ ids: [{ OrderId: "1" }] }),
    );

    expect(two.body.value).toEqual([{ OrderId: "2" }]);
    expect(one.status).toBe(409);
    expect(calls(net).filter((call) => call.startsWith("POST"))).toEqual([
      `POST ReleaseOrder?OrderId='2' If-Match W/"2"`,
    ]);
  });

  it("answer an id the row load does not find 404 before any call; the gate counts it unavailable (409)", async () => {
    const { app, net } = await server({ route: () => json({ d: { results: [] } }) });

    // CheckOrder has no gate: moost-db's row load leaves a gap for the id it did not find.
    const ungated = await app.send(
      "/sales/OrderSet/actions/CheckOrder",
      post({ ids: [{ OrderId: "9" }] }),
    );
    const gated = await app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ ids: [{ OrderId: "9" }] }),
    );

    expect(ungated.status).toBe(404);
    expect(ungated.body).toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
    expect(gated.status).toBe(409);
    expect(calls(net).filter((call) => call.startsWith("POST"))).toEqual([]);
  });

  it("refuse more than 50 ids before any read", async () => {
    const { app, net } = await server({
      route: () => json({ d: { results: [order("1"), order("2")] } }),
    });
    const ids = Array.from({ length: 51 }, (_, i) => ({ OrderId: String(i) }));

    const many = await app.send("/sales/OrderSet/actions/ReleaseOrder", post({ ids }));
    expect(many.status).toBe(400);
    expect(calls(net)).toEqual([]);
  });

  it("validate the form against the operation type", async () => {
    const { app, net } = await server({ route: () => json({ d: { results: [order("1")] } }) });

    const answer = await app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ ids: [{ OrderId: "1" }], input: { Note: "x".repeat(41) } }),
    );

    expect(answer.status).toBe(400);
    expect(answer.body.errors).toEqual([expect.objectContaining({ path: "Note" })]);
    expect(calls(net).filter((call) => call.startsWith("POST"))).toEqual([]);
  });

  it("answer a 412 on the row's token as moost-db's version mismatch, with the current token", async () => {
    const { app, net } = await server({
      route: (call) => {
        if (call.path.startsWith("OrderSet?")) return json({ d: { results: [order("1")] } });
        if (call.path.startsWith("OrderSet(")) return json({ d: order("1", true, 'W/"9"') });
        return v2Error(412, "/IWBEP/CM_MGW_RT/022", "Precondition failed");
      },
    });

    const answer = await app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ ids: [{ OrderId: "1" }] }),
    );

    expect(answer.status).toBe(409);
    expect(answer.body).toEqual(versionMismatchError('W/"9"').body);
    expect(answer.body).toMatchObject({ code: "VERSION_MISMATCH", currentVersion: 'W/"9"' });
    // One call: a token of the caller is not retried.
    expect(calls(net).filter((call) => call.startsWith("POST"))).toHaveLength(1);
  });

  it("call an operation on the collection with its form, and answer the service's failures as moost-db does", async () => {
    let status = 200;
    const { app } = await server({
      route: () =>
        status === 200
          ? v2Answer({ OrderId: "7" })
          : v2Error(status, "ZSALES/001", "Source order is locked"),
    });
    const copy = () =>
      app.send("/sales/OrderSet/actions/CopyOrder", post({ input: { SourceOrder: "1" } }));

    expect((await copy()).body).toEqual({ value: { OrderId: "7" } });
    status = 400;
    const refused = await copy();
    expect(refused.status).toBe(400);
    expect(refused.body.errors).toEqual([
      expect.objectContaining({ code: "ZSALES/001", message: "Source order is locked" }),
    ]);
    status = 409;
    expect((await copy()).status).toBe(409);
    status = 500;
    expect((await copy()).body.code).toBe("STORE_FAILED");
  });
});

describe("an operation on several rows", () => {
  /** The gate reads orders 1 to 3; the release of the orders in `refused` fails. */
  const releasing =
    (refused: string[], options: { target?: boolean } = {}) =>
    (call: ODataCall): ODataReply => {
      if (call.path.startsWith("OrderSet?")) {
        return json({ d: { results: [order("1"), order("2"), order("3")] } });
      }
      const id = /OrderId='(\d+)'/.exec(call.path)?.[1] ?? "";
      if (call.path.startsWith("OrderSet(")) return json({ d: order(id, true, `W/"now-${id}"`) });
      if (refused.includes(id)) {
        return json(
          {
            error: {
              code: "ZSALES/017",
              message: { lang: "en", value: `Order ${id} is blocked` },
              ...(options.target ? { target: `/OrderSet('${id}')` } : {}),
            },
          },
          { status: 400 },
        );
      }
      return v2Answer({ OrderId: id, Note: "ok" });
    };
  const ids = [{ OrderId: "1" }, { OrderId: "2" }, { OrderId: "3" }];
  /** The leaf with the grouping of the application's own override. */
  const regrouped = (grouping: "isolated" | "changeSet") => (generated: GeneratedService) => {
    const { ops } = generated.module;
    @TableController(generated.types.Order as never, "sales/OrderSet")
    class OrderSetController extends generated.controllers.OrderSetBase {
      @ODataOperation(ops.OrderSet.ReleaseOrder, { grouping })
      op_ReleaseOrder(rows: object[], params: object) {
        return super.op_ReleaseOrder(rows, params);
      }
    }
    return [OrderSetController];
  };

  it("go out as one $batch, each row in a changeset of its own (the build's isolated): the summary lists the failed row, the others applied", async () => {
    const { app, net } = await server({ route: releasing(["2"]) });

    const answer = await app.send("/sales/OrderSet/actions/ReleaseOrder", post({ ids }));

    expect(answer.status).toBe(201);
    expect(answer.body).toEqual({
      matched: 3,
      processed: 2,
      skipped: [],
      failed: [
        { id: { OrderId: "2" }, reason: "Order 2 is blocked", status: 400, code: "INVALID_QUERY" },
      ],
      value: [{ OrderId: "1", Note: "ok" }, null, { OrderId: "3", Note: "ok" }],
    });
    expect(net.batches).toEqual([
      [
        { changeset: ["POST ReleaseOrder?OrderId='1'"] },
        { changeset: ["POST ReleaseOrder?OrderId='2'"] },
        { changeset: ["POST ReleaseOrder?OrderId='3'"] },
      ],
    ]);
    // Each part with its row's token from the gate's one read.
    expect(calls(net)).toEqual([
      "GET OrderSet?$filter=(OrderId eq '1' or OrderId eq '2' or OrderId eq '3')&$select=OrderId,Release_ac",
      `POST ReleaseOrder?OrderId='1' If-Match W/"1"`,
      `POST ReleaseOrder?OrderId='2' If-Match W/"2"`,
      `POST ReleaseOrder?OrderId='3' If-Match W/"3"`,
    ]);
  });

  it("answer an error when every row failed: the first row's answer, the entries of every row at [i]", async () => {
    const { app } = await server({ route: releasing(["1", "2", "3"]) });

    const answer = await app.send("/sales/OrderSet/actions/ReleaseOrder", post({ ids }));

    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject({ code: "INVALID_QUERY", message: "Order 1 is blocked" });
    expect(answer.body.errors).toEqual(
      ["1", "2", "3"].map((id, i) => ({
        path: `[${i}]`,
        message: `Order ${id} is blocked`,
        code: "ZSALES/017",
      })),
    );
  });

  it("answer a row whose token met a change as its version mismatch, the others applied", async () => {
    const { app } = await server({
      route: (call) =>
        call.path.startsWith("ReleaseOrder?OrderId='2'")
          ? v2Error(412, "/IWBEP/CM_MGW_RT/022", "Precondition failed")
          : releasing([])(call),
    });

    const answer = await app.send("/sales/OrderSet/actions/ReleaseOrder", post({ ids }));

    expect(answer.body.failed).toEqual([
      { id: { OrderId: "2" }, reason: "version_mismatch", status: 409, code: "VERSION_MISMATCH" },
    ]);
    expect(answer.body.processed).toBe(2);
  });

  it("go out as one changeset under an override's changeSet: refused as a whole, one error, nothing applied", async () => {
    const { app, net } = await server({ route: releasing(["2"]), declare: regrouped("changeSet") });

    const answer = await app.send("/sales/OrderSet/actions/ReleaseOrder", post({ ids }));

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
    expect(answer.status).toBe(400);
    // v2 names no request by Content-ID: the message is the whole run's.
    expect(answer.body).toMatchObject({ code: "INVALID_QUERY", message: "Order 2 is blocked" });
    expect(answer.body.errors).toEqual([
      { path: "", message: "Order 2 is blocked", code: "ZSALES/017" },
    ]);
  });

  it("put a message of a refused changeset at the row whose key path its target is", async () => {
    const { app } = await server({
      route: releasing(["2"], { target: true }),
      declare: regrouped("changeSet"),
    });

    const answer = await app.send("/sales/OrderSet/actions/ReleaseOrder", post({ ids }));

    expect(answer.body.errors).toEqual([
      {
        path: "[1]",
        message: "Order 2 is blocked",
        code: "ZSALES/017",
        params: { id: { OrderId: "2" } },
      },
    ]);
  });

  /** The gate reads order 1 as unavailable (skipped), orders 2 and 3 as available. */
  const skipping1 = (route: (call: ODataCall) => ODataReply) => (call: ODataCall) =>
    call.path.startsWith("OrderSet?")
      ? json({ d: { results: [order("1", false), order("2"), order("3")] } })
      : route(call);

  it("answer the summary when every row the gate left failed: processed 0, the skipped row kept", async () => {
    const { app } = await server({ route: skipping1(releasing(["2", "3"])) });

    const answer = await app.send("/sales/OrderSet/actions/ReleaseOrder", post({ ids }));

    expect(answer.status).toBe(201);
    expect(answer.body).toEqual({
      matched: 3,
      processed: 0,
      skipped: [{ id: { OrderId: "1" } }],
      failed: ["2", "3"].map((id) => ({
        id: { OrderId: id },
        reason: `Order ${id} is blocked`,
        status: 400,
        code: "INVALID_QUERY",
      })),
      value: [null, null],
    });
  });

  it("put a message of a refused changeset at the row's index in the request's ids, past a skipped row", async () => {
    const { app } = await server({
      route: skipping1(releasing(["3"], { target: true })),
      declare: regrouped("changeSet"),
    });

    const answer = await app.send("/sales/OrderSet/actions/ReleaseOrder", post({ ids }));

    expect(answer.status).toBe(400);
    expect(answer.body.errors).toEqual([
      {
        path: "[2]",
        message: "Order 3 is blocked",
        code: "ZSALES/017",
        params: { id: { OrderId: "3" } },
      },
    ]);
  });

  it('answer the summary when every row of a query target failed, and a refused changeset\'s row at "" by its id', async () => {
    const isolated = await server({ route: releasing(["1", "2", "3"]) });
    const every = await isolated.app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ query: { q: "", expectCount: 3 } }),
    );
    await stopServers();
    clearDbSpaces();
    const together = await server({
      route: releasing(["2"], { target: true }),
      declare: regrouped("changeSet"),
    });
    const refused = await together.app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ query: { q: "", expectCount: 3 } }),
    );

    expect(every.status).toBe(201);
    expect(every.body).toMatchObject({ matched: 3, processed: 0, skipped: [] });
    expect(every.body.failed.map((row: { id: unknown }) => row.id)).toEqual(ids);
    expect(refused.status).toBe(400);
    expect(refused.body.errors).toEqual([
      {
        path: "",
        message: "Order 2 is blocked",
        code: "ZSALES/017",
        params: { id: { OrderId: "2" } },
      },
    ]);
  });

  it("list the rows the availability gate skipped, and run the others", async () => {
    const { app, net } = await server({
      route: (call) =>
        call.path.startsWith("OrderSet?")
          ? json({ d: { results: [order("1", false), order("2"), order("3")] } })
          : releasing([])(call),
    });

    const answer = await app.send("/sales/OrderSet/actions/ReleaseOrder", post({ ids }));

    expect(answer.body).toMatchObject({
      matched: 3,
      processed: 2,
      skipped: [{ id: { OrderId: "1" } }],
      failed: [],
      value: [{ OrderId: "2" }, { OrderId: "3" }],
    });
    expect(net.batches).toHaveLength(1);
  });

  it("go one call per row with the space's batch: false, with the same answer; a changeSet run is refused", async () => {
    const isolated = await server({ route: releasing(["2"]), batch: false });
    const answer = await isolated.app.send("/sales/OrderSet/actions/ReleaseOrder", post({ ids }));
    await stopServers();
    clearDbSpaces();
    const changeSet = await server({
      route: releasing(["2"]),
      batch: false,
      declare: regrouped("changeSet"),
    });
    const refused = await changeSet.app.send("/sales/OrderSet/actions/ReleaseOrder", post({ ids }));

    expect(isolated.net.batches).toEqual([]);
    expect(answer.body).toMatchObject({
      matched: 3,
      processed: 2,
      failed: [{ id: { OrderId: "2" }, status: 400, code: "INVALID_QUERY" }],
      value: [{ OrderId: "1" }, null, { OrderId: "3" }],
    });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: "NOT_SUPPORTED" });
    expect(calls(changeSet.net).filter((call) => call.startsWith("POST"))).toEqual([]);
  });

  it("run on all matching rows (moost-db's query target), within one $batch", async () => {
    const { app, net } = await server({ route: releasing([]) });

    const count = await app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ query: { q: "", dryRun: true } }),
    );
    const answer = await app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ query: { q: "", expectCount: 3 } }),
    );

    expect(count.body).toEqual({ matched: 3 });
    expect(answer.body).toMatchObject({ matched: 3, processed: 3, failed: [] });
    expect(answer.body.value).toHaveLength(3);
    expect(net.batches).toHaveLength(1);
  });
});

describe("a set whose reads must filter on a property outside the key", () => {
  // Every read of OrderSet must filter on Note: the gate's read by key would be refused.
  const DEMANDING = SALES_V2.replace(
    '<Property Name="Note" Type="Edm.String" MaxLength="40"/>',
    '<Property Name="Note" Type="Edm.String" MaxLength="40" sap:required-in-filter="true"/>',
  );

  it("takes the ids without a row load, reads the ETag right before the call and again after a 412, then answers 503", async () => {
    const { app, net, generated } = await server({
      generated: generateService(DEMANDING, { name: "sales" }),
      live: DEMANDING,
      route: (call) =>
        call.method === "GET"
          ? json({ d: order("1", true, `W/"${net.calls.length}"`) })
          : v2Error(412, "/IWBEP/CM_MGW_RT/022", "Precondition failed"),
    });

    const answer = await app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ ids: [{ OrderId: "1" }], input: { Note: "n" } }),
    );

    expect(readFileSync(generated.result.controllers!.output, "utf8")).toContain(
      '@DbActionIDs() ids: Pick<T.Order, "OrderId">[],',
    );
    expect(answer.status).toBe(503);
    expect(answer.body.code).toBe("SERIALIZATION_FAILURE");
    // Each call with the ETag read right before it.
    expect(calls(net)).toEqual([
      "GET OrderSet(OrderId='1')",
      `POST ReleaseOrder?OrderId='1'&Note='n' If-Match W/"2"`,
      "GET OrderSet(OrderId='1')",
      `POST ReleaseOrder?OrderId='1'&Note='n' If-Match W/"5"`,
      "GET OrderSet(OrderId='1')",
      `POST ReleaseOrder?OrderId='1'&Note='n' If-Match W/"7"`,
    ]);
  });
});

describe("several ids without a row load", () => {
  const DEMANDING = SALES_V2.replace(
    '<Property Name="Note" Type="Edm.String" MaxLength="40"/>',
    '<Property Name="Note" Type="Edm.String" MaxLength="40" sap:required-in-filter="true"/>',
  );

  it("read their ETags in one $batch, then send each row's call with its own, the summary answered", async () => {
    const { app, net } = await server({
      generated: generateService(DEMANDING, { name: "sales" }),
      live: DEMANDING,
      route: (call) => {
        const id = /OrderId='(\d+)'/.exec(call.path)?.[1] ?? "";
        if (call.method === "GET") return json({ d: order(id, true, `W/"read-${id}"`) });
        return id === "2"
          ? v2Error(400, "ZSALES/017", "Order 2 is blocked")
          : v2Answer({ OrderId: id });
      },
    });

    const answer = await app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ ids: [{ OrderId: "1" }, { OrderId: "2" }, { OrderId: "3" }], input: { Note: "n" } }),
    );

    expect(answer.status).toBe(201);
    expect(answer.body).toMatchObject({
      matched: 3,
      processed: 2,
      failed: [{ id: { OrderId: "2" }, reason: "Order 2 is blocked", status: 400 }],
      value: [{ OrderId: "1" }, null, { OrderId: "3" }],
    });
    expect(net.batches).toEqual([
      ["GET OrderSet(OrderId='1')", "GET OrderSet(OrderId='2')", "GET OrderSet(OrderId='3')"],
      ["1", "2", "3"].map((id) => ({ changeset: [`POST ReleaseOrder?OrderId='${id}'&Note='n'`] })),
    ]);
    expect(calls(net).filter((call) => call.startsWith("POST"))).toEqual(
      ["1", "2", "3"].map(
        (id) => `POST ReleaseOrder?OrderId='${id}'&Note='n' If-Match W/"read-${id}"`,
      ),
    );
  });
});

describe("a row the service has no entity for", () => {
  const DEMANDING = SALES_V2.replace(
    '<Property Name="Note" Type="Edm.String" MaxLength="40"/>',
    '<Property Name="Note" Type="Edm.String" MaxLength="40" sap:required-in-filter="true"/>',
  );
  /** Order 2 is gone; a call of it without If-Match would be answered 428. */
  const missing2 = (call: ODataCall): ODataReply => {
    const id = /OrderId='(\d+)'/.exec(call.path)?.[1] ?? "";
    if (id === "2" && call.method === "GET") {
      return v2Error(404, "/IWBEP/CM_MGW_RT/020", "Resource not found for segment 'Order'");
    }
    if (id === "2" && !call.headers["if-match"]) {
      return v2Error(428, "/IWBEP/CM_MGW_RT/025", "Precondition required");
    }
    if (call.method === "GET") return json({ d: order(id) });
    return v2Answer({ OrderId: id });
  };
  const demanding = (route: (call: ODataCall) => ODataReply) =>
    server({ generated: generateService(DEMANDING, { name: "sales" }), live: DEMANDING, route });

  it("answers one id whose ETag read finds no entity 404 NOT_FOUND, without its call", async () => {
    const { app, net } = await demanding(missing2);

    const answer = await app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ ids: [{ OrderId: "2" }], input: { Note: "n" } }),
    );

    expect(answer.status).toBe(404);
    expect(answer.body).toMatchObject({ statusCode: 404, code: "NOT_FOUND", message: "Not found" });
    expect(calls(net)).toEqual(["GET OrderSet(OrderId='2')"]);
  });

  it("fails the id of several whose ETag read finds no entity as not found in the summary, never sending its call", async () => {
    const { app, net } = await demanding(missing2);

    const answer = await app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ ids: [{ OrderId: "1" }, { OrderId: "2" }, { OrderId: "3" }], input: { Note: "n" } }),
    );

    expect(answer.status).toBe(201);
    expect(answer.body).toMatchObject({
      matched: 3,
      processed: 2,
      skipped: [],
      failed: [{ id: { OrderId: "2" }, reason: "Not found", status: 404, code: "NOT_FOUND" }],
      value: [{ OrderId: "1" }, null, { OrderId: "3" }],
    });
    expect(net.batches).toEqual([
      ["GET OrderSet(OrderId='1')", "GET OrderSet(OrderId='2')", "GET OrderSet(OrderId='3')"],
      [
        { changeset: ["POST ReleaseOrder?OrderId='1'&Note='n'"] },
        { changeset: ["POST ReleaseOrder?OrderId='3'&Note='n'"] },
      ],
    ]);
  });

  it("answers the call of one row the service answers 404 as moost-db's missing row", async () => {
    const { app } = await server({
      route: (call) =>
        call.path.startsWith("OrderSet?")
          ? json({ d: { results: [order("1")] } })
          : v2Error(404, "/IWBEP/CM_MGW_RT/020", "Resource not found for segment 'Order'"),
    });

    const answer = await app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ ids: [{ OrderId: "1" }] }),
    );

    expect(answer.status).toBe(404);
    expect(answer.body).toMatchObject({ statusCode: 404, code: "NOT_FOUND", message: "Not found" });
  });
});

describe("the operations base", () => {
  it("serves each unbound operation as a POST route of a plain Moost controller, the body validated", async () => {
    const { app, net } = await server({
      route: (call) =>
        call.path.startsWith("GetPrice")
          ? v2Answer({ Price: "12.50", Currency: "EUR" })
          : v2Answer(null),
    });

    const price = await app.send(
      "/sales/ops/GetPrice",
      post({ Material: "M-1", On: "2026-11-28" }),
    );
    const missing = await app.send("/sales/ops/GetPrice", post({ Quantity: "2.5" }));
    const extra = await app.send("/sales/ops/GetPrice", post({ Material: "M-1", Context: "SD" }));
    const none = await app.send("/sales/ops/RecalcPrices", post({}));
    // A request without a body gives no parameters.
    const bare = await app.send("/sales/ops/RecalcPrices", { method: "POST" });

    expect(price.body).toEqual({ value: { Price: "12.50", Currency: "EUR" } });
    expect(missing.status).toBe(400);
    expect(missing.body.errors).toEqual([expect.objectContaining({ path: "Material" })]);
    // A name the operation does not declare is no parameter of the body.
    expect(extra.status).toBe(400);
    expect(none.status).toBe(201);
    expect(bare.status).toBe(201);
    expect(calls(net)).toEqual([
      "GET GetPrice?Material='M-1'&On=datetime'2026-11-28T00:00:00'",
      "POST RecalcPrices",
      "POST RecalcPrices",
    ]);
  });

  it("is called from a page by operationsClient(), typed by the handle, failures as db-client's", async () => {
    const { app } = await server({
      route: (call) =>
        call.path.startsWith("GetPrice")
          ? v2Answer({ Price: "12.50", Currency: "EUR" })
          : v2Answer(null),
    });
    const getPrice = {
      service: "sales",
      operation: "GetPrice",
      paramsType: "GetPriceParams",
    } as ODataOperationRef<{ Material: string }, { Price: string; Currency: string }>;
    const recalc = {
      service: "sales",
      operation: "RecalcPrices",
      paramsType: "RecalcPricesParams",
    };
    const headers = vi.fn(async () => ({ Authorization: "Bearer page" }));
    const salesOps = operationsClient(`${app.baseUrl}/sales/ops/`, { headers });

    expect(await salesOps.call(getPrice, { Material: "M-1" })).toEqual({
      value: { Price: "12.50", Currency: "EUR" },
    });
    // An operation that returns nothing: no value.
    expect(await salesOps.call(recalc)).toEqual({ value: undefined });
    expect(headers).toHaveBeenCalledTimes(2);
    const invalid = (await rejection(() =>
      salesOps.call(getPrice, {} as { Material: string }),
    )) as ClientError;
    expect(invalid).toBeInstanceOf(ClientError);
    expect(invalid.status).toBe(400);
    expect(invalid.errors).toEqual([expect.objectContaining({ path: "Material" })]);
    const gone = (await rejection(() =>
      salesOps.call({ ...recalc, operation: "Nowhere" }),
    )) as ClientError;
    expect(gone.status).toBe(404);
    // A bound operation is a db action of its table's controller.
    const bound = { ...getPrice, entitySet: "OrderSet" };
    expect(String(await rejection(() => salesOps.call(bound, { Material: "M" })))).toMatch(
      /is bound to "OrderSet"/,
    );
  });

  it("answers a page's caller a status text for a body that is no JSON, and a TransportError when unreachable", async () => {
    const recalc = {
      service: "sales",
      operation: "RecalcPrices",
      paramsType: "RecalcPricesParams",
    };
    const failing = operationsClient("/api/ops", {
      fetch: async () => new Response("<html>", { status: 502, statusText: "Bad Gateway" }),
    });
    const error = (await rejection(() => failing.call(recalc))) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.body).toEqual({ message: "Bad Gateway", statusCode: 502 });
    const down = operationsClient("/api/ops", {
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    const unreachable = await rejection(() => down.call(recalc));
    expect(unreachable).toBeInstanceOf(TransportError);
    expect(unreachable).toMatchObject({ method: "POST", url: "/api/ops/RecalcPrices" });
  });

  it("gives the wait of a Retry-After as db-client's Client does", async () => {
    const recalc = {
      service: "sales",
      operation: "RecalcPrices",
      paramsType: "RecalcPricesParams",
    };
    const inAMinute = new Date(Date.now() + 60_000).toUTCString();
    const own = { path: "", message: "Slow down", code: "LIMIT" };
    const bodies = [
      { message: "Slow down", statusCode: 429 },
      { message: "Slow down", statusCode: 429, errors: [own, own] },
      { message: "Slow down", statusCode: 429, errors: [{ ...own, params: { retryAfter: 3 } }] },
      "text",
      null,
      undefined,
    ];
    for (const status of [429, 503, 500]) {
      for (const wait of [
        "7",
        "0",
        inAMinute,
        "Wed, 21 Oct 2015 07:28:00 GMT",
        "soon",
        undefined,
      ]) {
        for (const said of bodies) {
          const fetch = async () =>
            new Response(said === undefined ? "<html>" : JSON.stringify(said), {
              status,
              statusText: "Busy",
              headers: wait === undefined ? {} : { "retry-after": wait },
            });
          const ours = (await rejection(() =>
            operationsClient("/api/ops", { fetch }).call(recalc),
          )) as ClientError;
          const theirs = (await rejection(() =>
            new Client("/api/orders", { fetch }).query({} as never),
          )) as ClientError;
          const at = JSON.stringify([status, wait, said]);
          expect(ours, at).toBeInstanceOf(ClientError);
          expect([ours.status, ours.body], at).toEqual([theirs.status, theirs.body]);
        }
      }
    }
    const busy = operationsClient("/api/ops", {
      fetch: async () =>
        new Response(JSON.stringify(bodies[0]), { status: 429, headers: { "retry-after": "7" } }),
    });
    expect(((await rejection(() => busy.call(recalc))) as ClientError).errors).toEqual([
      { path: "", message: "Slow down", params: { retryAfter: 7 } },
    ]);
  });

  it("sends the parameters an override sets in `extra`, never the body's", async () => {
    const { app, net } = await server({
      declare: (generated) => {
        @Inherit()
        @Controller("sales/ops")
        class SalesOperations extends generated.controllers.SalesOperationsBase {
          op_GetPrice(params: Record<string, unknown>) {
            return this.runOperation({ params, extra: { Context: "SD" } });
          }
        }
        return [SalesOperations];
      },
      route: () => v2Answer({ Price: "1", Currency: "EUR" }),
    });

    await app.send("/sales/ops/GetPrice", post({ Material: "M-1" }));

    expect(calls(net)).toEqual(["GET GetPrice?Material='M-1'&Context='SD'"]);
  });
});

/**
 * The live service changed against the build: ReleaseOrder's `Note` retyped (incompatible),
 * CheckOrder gone, GetPrice's `Material` retyped (incompatible), RecalcPrices gone, a new import
 * `Archive` (live only).
 */
const CHANGED = SALES_V2.replace(
  `<Parameter Name="Note" Type="Edm.String" Mode="In" MaxLength="40" Nullable="true"
              sap:label="Note"/>`,
  '<Parameter Name="Note" Type="Edm.Int32" Mode="In" Nullable="true"/>',
)
  .replace(/<FunctionImport Name="CheckOrder"[\s\S]*?<\/FunctionImport>/, "")
  .replace(
    '<Parameter Name="Material" Type="Edm.String" Mode="In" MaxLength="40" Nullable="false"/>',
    '<Parameter Name="Material" Type="Edm.Int32" Mode="In" Nullable="false"/>',
  )
  .replace(
    '<FunctionImport Name="RecalcPrices" m:HttpMethod="POST"/>',
    '<FunctionImport Name="Archive" m:HttpMethod="POST"/>',
  );

const staff = defineAuthGuard({ bearer: {} }, ({ bearer }) => {
  if (bearer !== "staff") throw new HttpError(403);
});

/** The leaves, guarded: the guard covers the inherited routes. */
function guarded(generated: GeneratedService): Function[] {
  @TableController(generated.types.Order as never, "sales/OrderSet")
  @Authenticate(staff)
  class OrderSetController extends generated.controllers.OrderSetBase {}
  @Inherit()
  @Controller("sales/ops")
  @Authenticate(staff)
  class SalesOperations extends generated.controllers.SalesOperationsBase {}
  return [OrderSetController, SalesOperations];
}

const STAFF = { authorization: "Bearer staff" };

/** What is left of an order whose `Note` and `ChangedAt` are sealed. */
const cut = (id: string) => ({ OrderId: id, Release_ac: true, __etag: 'W/"1"' });

describe("what an operation's answer holds of the entities it returns", () => {
  const annotate = (type: unknown, field: string, key: string) =>
    (propsOf(type as TAtscriptAnnotatedType).get(field)!.metadata as Map<string, unknown>).set(
      key,
      true,
    );
  const ORDER = { ...order("1"), Note: "sealed", ChangedAt: null, Undeclared: "x" };

  it("is what a read serves: no @db.writeOnly, @db.ignore or undeclared field, for one row and for several", async () => {
    const { app, space, generated } = await server({
      route: (call) => {
        if (call.path.startsWith("OrderSet?")) {
          return json({ d: { results: [order("1"), order("2")] } });
        }
        return v2Answer({ ...ORDER, OrderId: /OrderId='(\d)'/.exec(call.path)?.[1] ?? "9" });
      },
    });
    annotate(generated.types.Order, "Note", "db.writeOnly");
    annotate(generated.types.Order, "ChangedAt", "db.ignore");
    const run = (name: string, body: object) =>
      app.send(`/sales/OrderSet/actions/${name}`, post(body));

    const one = await run("ReleaseOrder", { ids: [{ OrderId: "1" }] });
    const two = await run("ReleaseOrder", { ids: [{ OrderId: "1" }, { OrderId: "2" }] });
    const table = await run("CopyOrder", { input: { SourceOrder: "1" } });

    expect(one.body.value).toEqual([cut("1")]);
    expect(two.body.value).toEqual([cut("1"), cut("2")]);
    expect(table.body.value).toEqual(cut("9"));
    // The server's own code gets what the service returned.
    const own = await (space as ODataSpace).callOperation({
      operation: generated.module.ops.OrderSet.CopyOrder,
      params: { SourceOrder: "1" },
    } as never);
    expect(own!.value).toMatchObject({ Note: "sealed", Undeclared: "x" });
  });

  it("goes by the controller's own type for the entities of its set", async () => {
    const { app } = await server({
      route: () => v2Answer(ORDER),
      declare: (generated) => {
        const props = propsOf(generated.types.Order as never);
        const own = defineAnnotatedType("object")
          .annotate("db.table" as never, "OrderSet" as never)
          .annotate("db.space" as never, "sales" as never)
          .prop("OrderId", props.get("OrderId")!)
          .id("OrderIds").$type;
        @ReadableController(own as never, "sales/OrderIds")
        class OrderIds extends ODataReadableController {
          @Post("actions/copy")
          @DbAction("copy", { label: "Copy" })
          @ODataOperation(generated.module.ops.OrderSet.CopyOrder)
          copy() {
            return this.runOperation({ params: { SourceOrder: "1" } });
          }
        }
        return [OrderIds];
      },
    });
    const answer = await app.send("/sales/OrderIds/actions/copy", post({}));
    expect(answer.body).toEqual({ value: { OrderId: "1", __etag: 'W/"1"' } });
  });

  it("holds for the operations base, entities and complex values, and leaves the long text's link out", async () => {
    const message = JSON.stringify({
      code: "Z/1",
      message: "Listed",
      severity: "info",
      longtext_url: "/sap/opu/odata/iwbep/T100_LONGTEXTS('x')",
      details: [],
    });
    const { app, generated } = await server({
      route: (call) =>
        call.path.startsWith("ListProducts")
          ? json(
              { d: { results: [{ ProductId: "P1", Cost: "1" }, { ProductId: "P2" }] } },
              { headers: { "sap-message": message } },
            )
          : v2Answer({ Price: "12.50", Currency: "EUR" }),
    });
    annotate(generated.types.PriceResult, "Currency", "db.writeOnly");

    const products = await app.send("/sales/ops/ListProducts", post({}));
    const price = await app.send("/sales/ops/GetPrice", post({ Material: "M-1" }));

    expect(products.body).toEqual({
      value: [{ ProductId: "P1" }, { ProductId: "P2" }],
      message: "Listed",
      messages: ["Listed"],
      details: [{ code: "Z/1", message: "Listed", severity: "info" }],
    });
    expect(price.body).toEqual({ value: { Price: "12.50" } });
  });
});

describe("operations the live service no longer fits (verdicts)", () => {
  it("refuses them after the guards: 401 / 403 first, then 404 for a gone one and 500 for a changed one, with no call", async () => {
    const { app, net } = await server({ live: CHANGED, declare: guarded });
    const run = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      app.send(path, post(body, headers));

    expect(
      (await run("/sales/OrderSet/actions/CheckOrder", { ids: [{ OrderId: "1" }] })).status,
    ).toBe(401);
    expect(
      (
        await run(
          "/sales/OrderSet/actions/CheckOrder",
          { ids: [{ OrderId: "1" }] },
          {
            authorization: "Bearer other",
          },
        )
      ).status,
    ).toBe(403);
    const gone = await run(
      "/sales/OrderSet/actions/CheckOrder",
      { ids: [{ OrderId: "1" }] },
      STAFF,
    );
    const changed = await run(
      "/sales/OrderSet/actions/ReleaseOrder",
      { ids: [{ OrderId: "1" }], input: { Note: "x" } },
      STAFF,
    );
    const goneOp = await run("/sales/ops/RecalcPrices", {}, STAFF);
    const changedOp = await run("/sales/ops/GetPrice", { Material: "M-1" }, STAFF);
    expect((await run("/sales/ops/RecalcPrices", {})).status).toBe(401);

    expect(gone.status).toBe(404);
    expect(gone.body.code).toBe("NOT_FOUND");
    expect(changed.status).toBe(500);
    expect(goneOp.status).toBe(404);
    expect(changedOp.status).toBe(500);
    // Nothing was read or called: the check runs before the gate.
    expect(calls(net)).toEqual([]);
    // The incompatible ones are logged as faults of the server's build.
    const logged = app.logs.flatMap((log) => log.args.map((arg) => String((arg as Error).message)));
    expect(logged).toContain(
      "The operation ReleaseOrder changed on the data service (parameter Note Edm.String → Edm.Int32); the build no longer fits it: rebuild it",
    );
    expect(logged.some((text) => text.startsWith("The operation GetPrice changed"))).toBe(true);
  });

  it("hides them from /meta, $actions and /meta/actions, with a stable /meta ETag", async () => {
    // Only ReleaseOrder changed: CheckOrder stays.
    const live = CHANGED.replace(
      "</EntityContainer>",
      `<FunctionImport Name="CheckOrder" m:HttpMethod="POST" sap:action-for="ZSALES_SRV.Order"
            sap:applicable-path="Note">
          <Parameter Name="OrderId" Type="Edm.String" Mode="In" MaxLength="10" Nullable="false"/>
        </FunctionImport></EntityContainer>`,
    );
    const { app } = await server({
      live,
      route: (call) =>
        call.path.startsWith("OrderSet(")
          ? json({ d: order("1") })
          : json({ d: { results: [order("1")] } }),
    });

    const meta = await app.get("/sales/OrderSet/meta");
    const again = await app.get("/sales/OrderSet/meta", { "if-none-match": meta.headers.etag! });
    const rows = (await app.get("/sales/OrderSet/query?$actions=true")).body;
    const available = (await app.get("/sales/OrderSet/meta/actions/1")).body;

    expect(meta.body.actions.map((action: { name: string }) => action.name)).toEqual([
      "CopyOrder",
      "CheckOrder",
    ]);
    expect(again.status).toBe(304);
    expect(rows[0].$actions).toEqual(["CheckOrder"]);
    expect(available.actions).toEqual(["CheckOrder"]);
  });

  it("lists them in the drift report, the live-only one as added", async () => {
    const { warn } = await server({ live: CHANGED });

    const message = warn.mock.calls.map((call) => String(call[0])).join("\n");
    expect(message).toContain("ReleaseOrder: parameter Note Edm.String → Edm.Int32");
    expect(message).toContain("CheckOrder");
    expect(message).toContain("Archive");
  });

  it("refuses an availability path gone live before the gate would read it", async () => {
    const live = SALES_V2.replace('<Property Name="Release_ac" Type="Edm.Boolean"/>', "");
    const { app, net } = await server({ live });

    const answer = await app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ ids: [{ OrderId: "1" }] }),
    );

    expect(answer.status).toBe(500);
    expect(calls(net)).toEqual([]);
  });

  it("keeps the check in an override of prepareRequest that calls super, and backstops one that forgets it", async () => {
    const prepared: string[] = [];
    const declare = (forget: boolean) => (generated: GeneratedService) => {
      @TableController(generated.types.Order as never, "sales/OrderSet")
      class OrderSetController extends generated.controllers.OrderSetBase {
        protected async prepareRequest(ctx: TDbRequestContext) {
          prepared.push(ctx.endpoint);
          if (!forget) await super.prepareRequest(ctx);
        }
      }
      return [OrderSetController];
    };
    const route = () => json({ d: { results: [order("1")] } });

    const kept = await server({ live: CHANGED, route, declare: declare(false) });
    const answer = await kept.app.send(
      "/sales/OrderSet/actions/CheckOrder",
      post({ ids: [{ OrderId: "1" }] }),
    );
    expect(answer.status).toBe(404);
    expect(calls(kept.net)).toEqual([]);
    await stopServers();
    clearDbSpaces();

    const forgot = await server({ live: CHANGED, route, declare: declare(true) });
    const backstop = await forgot.app.send(
      "/sales/OrderSet/actions/CheckOrder",
      post({ ids: [{ OrderId: "1" }] }),
    );
    // The gate read the rows; the runner refused before the call.
    expect(backstop.status).toBe(404);
    expect(calls(forgot.net)).toEqual(["GET OrderSet?$filter=OrderId eq '1'&$select=OrderId"]);
    expect(prepared).toEqual(["action", "action"]);
  });

  it("refuses them as the source of a view's delegated actions, before any source handler runs", async () => {
    const handled = vi.fn();
    const route = (call: ODataCall) =>
      call.method === "POST"
        ? v2Answer(null)
        : call.path.startsWith("OrderSet(")
          ? json({ d: order("1") })
          : json({ d: { results: [order("1")] } });
    const view = (live?: string) =>
      server({
        ...(live ? { live } : {}),
        route,
        declare: (generated) => {
          const { ops } = generated.module;
          @TableController(generated.types.Order as never, "sales/OrderSet")
          class OrderSetController extends ODataReadableController {
            @Post("actions/CheckOrder")
            @DbAction("CheckOrder", { label: "Check", queryTarget: { maxRows: 50 }, maxIds: 50 })
            @ODataOperation(ops.OrderSet.CheckOrder)
            check(@DbActionRows() rows: object[]) {
              handled();
              return this.runOperation({ rows });
            }
          }
          @ReadableController(generated.types.Order as never, "sales/Board")
          @DbActionsFrom(() => OrderSetController, { idMap: { OrderId: "OrderId" } })
          class BoardController extends ODataReadableController {}
          return [OrderSetController, BoardController];
        },
      });

    // As the live service has it: the view runs the source's route on the matching rows.
    const fits = await view();
    const ran = await fits.app.send(
      "/sales/Board/delegated-actions/CheckOrder",
      post({ query: { q: "" } }),
    );
    expect(ran.body).toEqual(expect.objectContaining({ matched: 1, processed: 1 }));
    expect(handled).toHaveBeenCalledTimes(1);
    expect((await fits.app.get("/sales/Board/meta")).body.actions).toEqual([
      expect.objectContaining({ name: "CheckOrder", owner: "/sales/OrderSet" }),
    ]);
    await stopServers();
    clearDbSpaces();

    // Gone live: the source no longer lists it, so the view neither lists nor runs it (moost-db
    // answers 403 for an action the source does not list).
    const { app, net } = await view(CHANGED);
    const meta = (await app.get("/sales/Board/meta")).body;
    const answer = await app.send(
      "/sales/Board/delegated-actions/CheckOrder",
      post({ query: { q: "" } }),
    );
    expect(meta.actions).toEqual([]);
    expect(answer.status).toBe(403);
    expect(handled).toHaveBeenCalledTimes(1);
    expect(calls(net).filter((call) => call.startsWith("POST"))).toEqual([]);
  });
});

describe("overrides in the application's subclass", () => {
  it("relabel and regroup with their own decorators, drop a route with @Inherit(false), merge a guard", async () => {
    const { app } = await server({
      route: (call) =>
        call.path.startsWith("OrderSet?")
          ? json({ d: { results: [order("1")] } })
          : v2Answer({ OrderId: "1" }),
      declare: (generated) => {
        const { ops } = generated.module;
        @TableController(generated.types.Order as never, "sales/OrderSet")
        class OrderSetController extends generated.controllers.OrderSetBase {
          @DbAction("ReleaseOrder", {
            label: "Release orders",
            maxIds: 50,
            requiredFields: ["Release_ac", "__etag"],
            disabled: (rows) => rows.map((row) => row.Release_ac === false),
            onDisabledRows: "skip",
          })
          @ODataOperation(ops.OrderSet.ReleaseOrder, { grouping: "changeSet" })
          @Authenticate(staff)
          op_ReleaseOrder(rows: object[], params: object) {
            return super.op_ReleaseOrder(rows, params);
          }

          @Inherit(false)
          op_CopyOrder(): never {
            throw new Error("not served");
          }
        }
        return [OrderSetController];
      },
    });

    const meta = (await app.get("/sales/OrderSet/meta")).body;
    const anonymous = await app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ ids: [{ OrderId: "1" }] }),
    );
    const allowed = await app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ ids: [{ OrderId: "1" }], input: { Note: "n" } }, STAFF),
    );
    const copy = await app.send("/sales/OrderSet/actions/CopyOrder", post({}));

    expect(meta.actions.map((a: { name: string; label: string }) => [a.name, a.label])).toEqual([
      ["ReleaseOrder", "Release orders"],
      ["CheckOrder", "CheckOrder"],
    ]);
    expect(anonymous.status).toBe(401);
    expect(allowed.body).toMatchObject({ processed: 1, value: [{ OrderId: "1" }] });
    expect(copy.status).toBe(404);
  });

  /**
   * Orders 1 to 3 behind an override of ReleaseOrder: 1 is not available, 2 is "locked" by its note.
   * The override takes `...args`, as the guide writes it, with the decorator given or with none.
   */
  const overriding = (decorated?: MethodDecorator, seen: (...args: any[]) => void = () => {}) =>
    server({
      route: (call) => {
        if (!call.path.startsWith("OrderSet?")) {
          return v2Answer({ OrderId: /OrderId='(\d)'/.exec(call.path)![1] });
        }
        const rows = [
          { ...order("1", false), Note: "free" },
          { ...order("2"), Note: "locked" },
          { ...order("3"), Note: "free" },
        ];
        return json({
          d: { results: rows.filter((row) => call.path.includes(`'${row.OrderId}'`)) },
        });
      },
      declare: (generated) => {
        const { OrderSetBase } = generated.controllers;
        if (!decorated) {
          @TableController(generated.types.Order as never, "sales/OrderSet")
          class OrderSetController extends OrderSetBase {
            op_ReleaseOrder(...args: any[]) {
              seen(...args);
              return super.op_ReleaseOrder(...args);
            }
          }
          return [OrderSetController];
        }
        const own: MethodDecorator = decorated;
        @TableController(generated.types.Order as never, "sales/OrderSet")
        class OrderSetController extends OrderSetBase {
          @own
          op_ReleaseOrder(...args: any[]) {
            seen(...args);
            return super.op_ReleaseOrder(...args);
          }
        }
        return [OrderSetController];
      },
    });
  type Overridden = Awaited<ReturnType<typeof overriding>>;
  const release = ({ app }: Overridden, ids: string[], input?: object) =>
    app.send(
      "/sales/OrderSet/actions/ReleaseOrder",
      post({ ids: ids.map((OrderId) => ({ OrderId })), ...(input ? { input } : {}) }, STAFF),
    );
  const released = ({ net }: Overridden) =>
    calls(net).filter((call) => call.startsWith("POST ReleaseOrder"));

  it("keep the base's check, form and limit under a label of their own", async () => {
    const s = await overriding(DbAction("ReleaseOrder", { label: "Release orders" }));

    const [action] = (await s.app.get("/sales/OrderSet/meta")).body.actions;
    const refused = await release(s, ["1"]);
    const some = await release(s, ["1", "2"], { Note: "n" });
    const many = await release(
      s,
      Array.from({ length: 51 }, (_, i) => String(i)),
    );

    expect(action).toMatchObject({
      name: "ReleaseOrder",
      label: "Release orders",
      level: "rows",
      inputForm: "ReleaseOrderParams",
      disabled: "(rows) => rows.map((row) => row.Release_ac === false)",
      queryTarget: { maxRows: 50 },
    });
    expect(refused.status).toBe(409);
    expect(some.body).toMatchObject({ processed: 1, skipped: [{ id: { OrderId: "1" } }] });
    expect(many.status).toBe(400);
    expect(released(s)).toEqual([`POST ReleaseOrder?OrderId='2'&Note='n' If-Match W/"2"`]);
  });

  it("are checked by a `disabled` of their own, which replaces the base's, over the fields of both", async () => {
    const s = await overriding(
      DbAction<any, any>("ReleaseOrder", {
        requiredFields: ["Note"],
        disabled: (rows: any[]) => rows.map((row) => row.Note === "locked"),
      }),
    );

    const [action] = (await s.app.get("/sales/OrderSet/meta")).body.actions;
    const locked = await release(s, ["2"]);
    const some = await release(s, ["1", "2"]);

    // What /meta shows is what a call is checked by.
    expect(action.disabled).toContain('row.Note === "locked"');
    expect(locked.status).toBe(409);
    expect(some.body).toMatchObject({ processed: 1, skipped: [{ id: { OrderId: "2" } }] });
    // The base's `__etag` is still read: the row's token goes with its call.
    expect(released(s)).toEqual([`POST ReleaseOrder?OrderId='1' If-Match W/"1"`]);
  });

  it("add `requiredFields` of their own to the base's, whose check stays", async () => {
    const seen = vi.fn();
    const s = await overriding(
      DbAction<any, any>("ReleaseOrder", { requiredFields: ["Note"] }),
      seen,
    );

    expect((await release(s, ["1"])).status).toBe(409);
    expect((await release(s, ["3"])).body).toMatchObject({ processed: 1 });

    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen.mock.calls[0]![0]).toEqual([expect.objectContaining({ Note: "free" })]);
    expect(released(s)).toEqual([`POST ReleaseOrder?OrderId='3' If-Match W/"3"`]);
  });

  it.each<[string, MethodDecorator | undefined]>([
    ["no decorator", undefined],
    ["a guard", Authenticate(staff)],
    ["a label", DbAction("ReleaseOrder", { label: "Release orders" })],
  ])("are entered with a checked form only, with %s of their own", async (_name, decorator) => {
    const seen = vi.fn();
    const s = await overriding(decorator, seen);

    const wrong = await release(s, ["3"], { Note: "x".repeat(41) });

    expect(wrong.status).toBe(400);
    expect(wrong.body.errors).toEqual([expect.objectContaining({ path: "Note" })]);
    expect(seen).not.toHaveBeenCalled();
    expect(released(s)).toEqual([]);

    expect((await release(s, ["3"], { Note: "n" })).body).toMatchObject({ processed: 1 });
    expect(seen.mock.calls[0]![1]).toEqual({ Note: "n" });
    expect(released(s)).toEqual([`POST ReleaseOrder?OrderId='3'&Note='n' If-Match W/"3"`]);
  });

  it.each([
    ["no decorator", false],
    ["a guard", true],
  ])("of an unbound operation send no wrong body, with %s of their own", async (_name, own) => {
    const seen = vi.fn();
    const { app, net } = await server({
      route: () => v2Answer({ Price: "1", Currency: "EUR" }),
      declare: (generated) => {
        const { SalesOperationsBase } = generated.controllers;
        @Inherit()
        @Controller("sales/ops")
        class Plain extends SalesOperationsBase {
          op_GetPrice(...args: any[]) {
            seen(...args);
            return super.op_GetPrice(...args);
          }
        }
        @Inherit()
        @Controller("sales/ops")
        class Guarded extends SalesOperationsBase {
          @Authenticate(staff)
          op_GetPrice(...args: any[]) {
            seen(...args);
            return super.op_GetPrice(...args);
          }
        }
        return [own ? Guarded : Plain];
      },
    });

    for (const body of [{ Material: 5 }, { Material: "M-1", Extra: "x" }, {}]) {
      const wrong = await app.send("/sales/ops/GetPrice", post(body, STAFF));
      expect(wrong.status, JSON.stringify(body)).toBe(400);
    }
    // `runOperation` checks the body, against the live type.
    expect(calls(net)).toEqual([]);

    const right = await app.send("/sales/ops/GetPrice", post({ Material: "M-1" }, STAFF));
    expect(right.body).toEqual({ value: { Price: "1", Currency: "EUR" } });
    expect(seen).toHaveBeenLastCalledWith({ Material: "M-1" });
    expect(calls(net)).toEqual(["GET GetPrice?Material='M-1'"]);
  });

  it("put an unbound operation behind a row button of the app's own table controller (the recipe)", async () => {
    const { app, net } = await server({
      route: (call) =>
        call.path.startsWith("OrderSet(")
          ? json({ d: order("1") })
          : v2Answer({ Price: "3", Currency: "EUR" }),
      declare: (generated) => {
        const { ops } = generated.module;
        const { GetPriceParams } = generated.types as Record<string, any>;
        @TableController(generated.types.Order as never, "sales/OrderSet")
        class OrderSetController extends generated.controllers.OrderSetBase {
          @Post("actions/price")
          @DbAction("price", { label: "Price" })
          @ODataOperation(ops.GetPrice)
          price(@DbActionRow() row: { OrderId: string }, @InputForm(GetPriceParams) form: object) {
            return this.runOperation({ params: { ...form, Material: row.OrderId } });
          }
        }
        return [OrderSetController];
      },
    });

    const answer = await app.send(
      "/sales/OrderSet/actions/price",
      post({ ids: { OrderId: "1" }, input: { Material: "ignored" } }),
    );

    expect(answer.body).toEqual({ value: { Price: "3", Currency: "EUR" } });
    expect(calls(net).at(-1)).toBe("GET GetPrice?Material='1'");
  });
});

describe("an operation on rows from an action of the app's own", () => {
  /** A leaf with an action on one row, by row and by id, one on the table and one on rows. */
  const own = (generated: GeneratedService) => {
    const { ops } = generated.module;
    const release = ops.OrderSet.ReleaseOrder;
    @TableController(generated.types.Order as never, "sales/OrderSet")
    class OrderSetController extends generated.controllers.OrderSetBase {
      @Post("actions/byRow")
      @DbAction("byRow", { label: "Release", requiredFields: ["__etag"] })
      @ODataOperation(release)
      byRow(@DbActionRow() row: object) {
        return this.runOperation({ rows: [row] });
      }

      @Post("actions/byId")
      @DbAction("byId", { label: "Release" })
      @ODataOperation(release)
      byId(@DbActionID() id: object) {
        return this.runOperation({ ids: [id] });
      }

      @Post("actions/first")
      @DbAction("first", { label: "Release the first" })
      @ODataOperation(release)
      first() {
        return this.runOperation({ ids: [{ OrderId: "1" }] });
      }

      @Post("actions/twice")
      @DbAction("twice", { label: "Release two" })
      @ODataOperation(release)
      twice(@DbActionRow() row: object) {
        return this.runOperation({ rows: [row, { OrderId: "2" }] });
      }
    }
    return [OrderSetController];
  };
  const answering = (release: () => ODataReply) => (call: ODataCall) => {
    if (call.path.startsWith("OrderSet?")) return json({ d: { results: [order("1")] } });
    if (call.path.startsWith("OrderSet(")) return json({ d: order("1", true, 'W/"9"') });
    return release();
  };
  const one = { ids: { OrderId: "1" } };
  const releases = (net: { calls: ODataCall[] }) =>
    calls(net).filter((call) => call.startsWith("POST"));

  it("runs once on the one row, and answers as an action on rows does", async () => {
    const { app, net } = await server({
      declare: own,
      route: answering(() => v2Answer({ OrderId: "1", Note: "ok" })),
    });
    const ran = {
      matched: 1,
      processed: 1,
      skipped: [],
      failed: [],
      value: [{ OrderId: "1", Note: "ok" }],
    };

    expect((await app.send("/sales/OrderSet/actions/byRow", post(one))).body).toEqual(ran);
    expect((await app.send("/sales/OrderSet/actions/byId", post(one))).body).toEqual(ran);
    expect((await app.send("/sales/OrderSet/actions/first", post({}))).body).toEqual(ran);
    const once = `POST ReleaseOrder?OrderId='1' If-Match W/"9"`;
    expect(releases(net)).toEqual([once, once, once]);
  });

  it("answers the row's own error: refused, changed since it was read", async () => {
    let status = 400;
    const { app } = await server({
      declare: own,
      route: answering(() => v2Error(status, "ZSALES/017", "Order 1 is blocked")),
    });

    const refused = await app.send("/sales/OrderSet/actions/byRow", post(one));
    expect(refused.body).toMatchObject({ statusCode: 400, message: "Order 1 is blocked" });
    status = 412;
    const stale = await app.send("/sales/OrderSet/actions/byRow", post(one));
    expect(stale.body).toEqual(versionMismatchError('W/"9"').body);
  });

  it("refuses several rows before any call: only an action on rows can report each", async () => {
    const { app, net } = await server({ declare: own, route: answering(() => v2Answer({})) });

    const answer = await app.send("/sales/OrderSet/actions/twice", post(one));

    expect(answer.status).toBe(500);
    const [logged] = app.logs.flatMap((log) => log.args as Error[]);
    expect(logged!.message).toContain("@DbActionRows() or @DbActionIDs() in twice");
    expect(releases(net)).toEqual([]);
  });
});

describe("the generated module in an application", () => {
  it("type-checks with the leaves, overrides and typed answers an application writes", async () => {
    const generated = await generateService(SALES_V2, { name: "sales" });

    const errors = typeErrors(
      generated,
      `
      import { TableController } from "@atscript/moost-db";
      import { Authenticate } from "@moostjs/event-http";
      import { Controller, Inherit } from "moost";
      import * as sales from "./sales.as.js";
      import { OrderSetBase, SalesOperationsBase } from "./sales.controllers.gen";

      declare const staff: Parameters<typeof Authenticate>[0];

      @TableController(sales.Order, "api/sales/OrderSet")
      @Authenticate(staff)
      export class OrderSetController extends OrderSetBase {
        override op_ReleaseOrder(...args: Parameters<OrderSetBase["op_ReleaseOrder"]>) {
          return super.op_ReleaseOrder(...args);
        }
      }

      @Inherit()
      @Controller("api/sales/ops")
      export class SalesOperations extends SalesOperationsBase {
        override op_GetPrice(params: sales.GetPriceParams) {
          return this.runOperation<sales.PriceResult>({ params, extra: { Context: "SD" } });
        }
      }

      export async function use(orders: OrderSetController, ops: SalesOperations) {
        const released = await orders.op_ReleaseOrder([{ OrderId: "1", __etag: 'W/"1"' }], {});
        const id: string = released.value[0]!.OrderId;
        const price = await ops.op_GetPrice({ Material: "M-1" });
        const currency: string | undefined = price.value.Currency;
        // The one error: a number is no material.
        await ops.op_GetPrice({ Material: 1 });
        return [id, currency];
      }
      `,
      { allowImportingTsExtensions: true },
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^check\.ts:\d+: Type 'number' is not assignable to type 'string'/);
  });
});

describe("generated bases on OData v4", () => {
  it("refuse what the live service no longer fits on a writable set too (ODataTableController)", async () => {
    // release's note retyped, preview gone.
    const live = SALES_V4.replace(
      '<Parameter Name="note" Type="Edm.String" MaxLength="40"/>',
      '<Parameter Name="note" Type="Edm.Int32"/>',
    ).replace(/<Function Name="preview"[\s\S]*?<\/Function>/, "");
    const { app, net } = await server({
      generated: generateService(SALES_V4, {
        name: "sales",
        controllers: { writable: ["Orders"] },
      }),
      root: ROOT4,
      live,
      declare: (generated) => {
        @TableController(generated.types.Order as never, "sales/Orders")
        class OrdersController extends generated.controllers.OrdersBase {}
        return [OrdersController];
      },
    });

    const changed = await app.send(
      "/sales/Orders/actions/release",
      post({ ids: [{ OrderId: "1" }], input: { note: "n" } }),
    );
    const gone = await app.send("/sales/Orders/actions/preview", post({ ids: [{ OrderId: "1" }] }));
    const meta = (await app.get("/sales/Orders/meta")).body;

    expect(changed.status).toBe(500);
    expect(gone.status).toBe(404);
    expect(calls(net)).toEqual([]);
    expect(meta.actions.map((action: { name: string }) => action.name)).toEqual(["closeAll"]);
  });

  it("answer a changeset refused with 412 as 503, the row the service names by Content-ID at its index in the request's ids", async () => {
    const { app } = await server({
      generated: generateService(SALES_V4, { name: "sales" }),
      root: ROOT4,
      route: (call) => {
        if (call.path.startsWith("Orders?")) {
          return json({
            value: ["1", "2", "3"].map((OrderId) => ({
              "@odata.etag": `W/"${OrderId}"`,
              OrderId,
              __OperationControl: { release: OrderId !== "1" },
            })),
          });
        }
        if (call.path.startsWith("Orders(OrderId='3')")) {
          return json(
            {
              error: {
                code: "412",
                message: "Precondition failed",
                "@Core.ContentID": call.contentId,
              },
            },
            { status: 412 },
          );
        }
        return json({ OrderId: "2" }, { headers: { etag: 'W/"c"' } });
      },
      declare: (generated) => {
        @TableController(generated.types.Order as never, "sales/Orders")
        class OrdersController extends generated.controllers.OrdersBase {}
        return [OrdersController];
      },
    });

    // `release` is ChangeSet by the build; order 1 is skipped by the gate.
    const answer = await app.send(
      "/sales/Orders/actions/release",
      post({ ids: [{ OrderId: "1" }, { OrderId: "2" }, { OrderId: "3" }], input: { note: "n" } }),
    );

    expect(answer.status).toBe(503);
    expect(answer.body.code).toBe("SERIALIZATION_FAILURE");
    expect(answer.body.errors).toEqual([
      { path: "", message: answer.body.message },
      {
        path: "[2]",
        message: "Precondition failed",
        code: "412",
        params: { id: { OrderId: "3" } },
      },
    ]);
  });

  it("send the row's token on an action, gate by the complex availability path, and extend ODataTableController for a writable set", async () => {
    const { app, net } = await server({
      generated: generateService(SALES_V4, {
        name: "sales",
        controllers: { writable: ["Orders"] },
      }),
      root: ROOT4,
      route: (call) => {
        if (call.path.startsWith("Orders?")) {
          return json({
            value: [
              { "@odata.etag": 'W/"a"', OrderId: "1", __OperationControl: { release: true } },
              { "@odata.etag": 'W/"b"', OrderId: "2", __OperationControl: { release: false } },
            ],
          });
        }
        // The function returns a string: in its v4 envelope.
        if (call.path.includes("preview")) return json({ value: "1: ok" });
        return json({ OrderId: "1", Note: "n" }, { headers: { etag: 'W/"c"' } });
      },
      declare: (generated) => {
        @TableController(generated.types.Order as never, "sales/Orders")
        class OrdersController extends generated.controllers.OrdersBase {}
        return [OrdersController];
      },
    });

    const answer = await app.send(
      "/sales/Orders/actions/release",
      post({ ids: [{ OrderId: "1" }, { OrderId: "2" }], input: { note: "n" } }),
    );
    const meta = (await app.get("/sales/Orders/meta")).body;
    // A bound function sends If-Match: *: its ids go to the call with no row read first.
    const preview = await app.send(
      "/sales/Orders/actions/preview",
      post({ ids: [{ OrderId: "1" }] }),
    );
    // So does an action on the collection: it has no row whose token it could send.
    const closeAll = await app.send(
      "/sales/Orders/actions/closeAll",
      post({ input: { reason: "eod" } }),
    );

    expect(preview.status).toBe(201);
    expect(closeAll.status).toBe(201);
    // Order 2 is not available: the gate skipped it.
    expect(answer.body).toEqual({
      matched: 2,
      processed: 1,
      skipped: [{ id: { OrderId: "2" } }],
      failed: [],
      value: [{ OrderId: "1", Note: "n", __etag: 'W/"c"' }],
    });
    expect(calls(net)).toEqual([
      "GET Orders?$filter=(OrderId eq '1' or OrderId eq '2')&$select=OrderId,__OperationControl/release",
      `POST Orders(OrderId='1')/demo.sales.release If-Match W/"a"`,
      "GET Orders(OrderId='1')/demo.sales.preview() If-Match *",
      "POST Orders/demo.sales.closeAll If-Match *",
    ]);
    expect(meta.crud).toHaveProperty("insert");
    expect(meta.actions.map((action: { name: string }) => action.name)).toEqual([
      "release",
      "closeAll",
      "preview",
    ]);
  });

  // `release` is available by `__OperationControl/release`: a required field inside a complex
  // property, which the generated rule reads as `row.__OperationControl?.release`.
  describe.each([
    ["ODataReadableController", ReadableController, []],
    ["ODataTableController", TableController as typeof ReadableController, ["Orders"]],
  ] as const)("gate by a nested availability field (%s)", (_base, Decorate, writable) => {
    /** Orders by id, each with its `__OperationControl`; the actions the service runs. */
    async function gated(controls: Record<string, { release: boolean | null } | null>) {
      const { app, net } = await server({
        generated: generateService(SALES_V4, {
          name: "sales",
          controllers: { writable: [...writable] },
        }),
        root: ROOT4,
        route: (call) => {
          const id = /^Orders\(OrderId='(\d)'\)\/demo\.sales\.release$/.exec(call.path)?.[1];
          if (id !== undefined) return json({ OrderId: id }, { headers: { etag: 'W/"n"' } });
          if (!call.path.startsWith("Orders?")) return text("no such call", { status: 404 });
          const value = Object.entries(controls).map(([OrderId, __OperationControl]) => ({
            "@odata.etag": `W/"${OrderId}"`,
            OrderId,
            __OperationControl,
          }));
          return json({ value });
        },
        declare: (generated) => {
          @Decorate(generated.types.Order as never, "sales/Orders")
          class OrdersController extends generated.controllers.OrdersBase {}
          return [OrdersController];
        },
      });
      return {
        app,
        release: (body: object) =>
          app.send("/sales/Orders/actions/release", post({ input: { note: "n" }, ...body })),
        /** The ids of the orders the service was asked to release. */
        released: () =>
          calls(net).flatMap((call) => /'(\d)'\)\/demo.*release/.exec(call)?.[1] ?? []),
      };
    }

    it("refuses an action on a row that is not available, before any call", async () => {
      const { release, released } = await gated({ "1": { release: false } });

      const answer = await release({ ids: [{ OrderId: "1" }] });

      expect(answer.status).toBe(409);
      expect(answer.body).toMatchObject({ name: "ActionDisabledError", action: "release" });
      expect(released()).toEqual([]);
    });

    it("runs an action on an available row", async () => {
      const { release, released } = await gated({ "1": { release: true } });

      const answer = await release({ ids: [{ OrderId: "1" }] });

      expect(answer.status).toBe(201);
      expect(answer.body).toMatchObject({ processed: 1, skipped: [], failed: [] });
      expect(released()).toEqual(["1"]);
    });

    it("skips only the unavailable of several rows, by their ids or by a query", async () => {
      // No answer (`null`, the member or the whole value) is no refusal: the service decides.
      const { app, release, released } = await gated({
        "1": { release: true },
        "2": { release: false },
        "3": { release: null },
        "4": null,
        "5": { release: false },
      });
      const summary = {
        matched: 5,
        processed: 3,
        skipped: [{ id: { OrderId: "2" } }, { id: { OrderId: "5" } }],
        failed: [],
      };

      const byIds = await release({
        ids: ["1", "2", "3", "4", "5"].map((OrderId) => ({ OrderId })),
      });
      expect(byIds.body).toMatchObject(summary);
      expect(released()).toEqual(["1", "3", "4"]);

      const byQuery = await release({ query: { q: "", expectCount: 5 } });
      expect(byQuery.body).toMatchObject(summary);
      expect(released()).toEqual(["1", "3", "4", "1", "3", "4"]);

      // A read lists the action on the rows it is available on, by the same rule.
      const rows = (await app.get("/sales/Orders/query?$actions=true")).body;
      expect(rows.map((row: { $actions: string[] }) => row.$actions.includes("release"))).toEqual([
        true,
        false,
        true,
        true,
        false,
      ]);
    });
  });
});
