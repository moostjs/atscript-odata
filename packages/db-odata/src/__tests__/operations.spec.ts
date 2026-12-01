import { DbError } from "@atscript/db";
import {
  buildServiceTypes,
  metadataDigest,
  parseMetadata,
  pruneModel,
  type ODataOperationRef,
  type ServiceModel,
} from "@atscript/odata";
import { ValidatorError } from "@atscript/typescript/utils";
import { describe, expect, it, vi } from "vite-plus/test";

import { server as batchServer } from "../../../odata/src/__tests__/batch-server";
import { SALES_V2 } from "../../../odata/src/__tests__/operations/fixtures";
import { createODataSpace, type ODataAdapter, type ODataSpace } from "../index";
import { json, rejection, scriptedFetch, text, v2Error, type Reply } from "./helpers";

const ROOT = "https://sap.example.com/sap/opu/odata/sap/ZSALES_SRV";

/** What the generator writes into the model module, and the types it compiles. */
function saved(xml = SALES_V2): { model: ServiceModel; types: Record<string, any> } {
  const model: ServiceModel = {
    ...pruneModel(parseMetadata(xml)),
    build: { service: "sales", metadata: metadataDigest(xml), valueHelps: {} },
  };
  return { model, types: buildServiceTypes(model, { service: "sales" }).types };
}

const xml = (body: string) => text(body, { headers: { "content-type": "application/xml" } });
const csrf = () => text("", { headers: { "x-csrf-token": "T1" } });

/** A connected live space whose `$metadata` is `live`, answering the rest from `script`. */
async function space(live: string, ...script: Reply[]) {
  return spaceOver(SALES_V2, live, ...script);
}

/** {@link space} over the models generated from `built`. */
async function spaceOver(built: string, live: string, ...script: Reply[]) {
  const { model, types } = saved(built);
  const net = scriptedFetch(ROOT, xml(live), ...script);
  const created = createODataSpace({
    baseUrl: ROOT,
    fetch: net.fetch,
    model,
    types,
    init: () => ({ headers: { Authorization: "Basic dGVjaDpw" } }),
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() } as never,
  });
  const orders = created.getTable(types.Order);
  await created.connect();
  return { space: created as ODataSpace, net, types, orders };
}

const handle = (operation: string, paramsType: string, entitySet?: string) =>
  ({
    service: "sales",
    operation,
    paramsType,
    ...(entitySet ? { entitySet } : {}),
  }) as ODataOperationRef<any, unknown, unknown>;

const GET_PRICE = handle("GetPrice", "GetPriceParams");
const RELEASE = handle("ReleaseOrder", "ReleaseOrderParams", "OrderSet");

describe("operations of an OData space", () => {
  it("calls an unbound operation with the space's credentials and session, and maps its failures as the tables' calls", async () => {
    const { space: live, net } = await space(
      SALES_V2,
      json({ d: { Price: "1.00", Currency: "EUR" } }),
      v2Error(400, "ZSALES/001", "Unknown material"),
      v2Error(503, "X", "down"),
    );

    expect(await live.callOperation({ operation: GET_PRICE, params: { Material: "M-1" } })).toEqual(
      { value: { Price: "1.00", Currency: "EUR" } },
    );
    const refused = await rejection(() =>
      live.callOperation({ operation: GET_PRICE, params: { Material: "M-2" } }),
    );
    const failed = await rejection(() =>
      live.callOperation({ operation: GET_PRICE, params: { Material: "M-3" } }),
    );
    const invalid = await rejection(() => live.callOperation({ operation: GET_PRICE, params: {} }));

    expect(net.calls[1]!.headers.authorization).toBe("Basic dGVjaDpw");
    expect(refused).toBeInstanceOf(DbError);
    expect((refused as DbError).code).toBe("INVALID_QUERY");
    expect((failed as DbError).code).toBe("STORE_FAILED");
    expect(invalid).toBeInstanceOf(ValidatorError);
    expect(net.calls).toHaveLength(4);
  });

  it("holds the live service to the build: verdicts for the operations it no longer fits", async () => {
    const live = SALES_V2.replace(
      '<Parameter Name="Material" Type="Edm.String" Mode="In" MaxLength="40" Nullable="false"/>',
      '<Parameter Name="Material" Type="Edm.Int32" Mode="In" Nullable="false"/>',
    ).replace('<FunctionImport Name="RecalcPrices" m:HttpMethod="POST"/>', "");
    const { space: connected, orders } = await space(live);
    const adapter = orders.getAdapter() as unknown as {
      refusalOf: ODataSpace["refusalOf"];
    };

    expect(connected.refusalOf(GET_PRICE)).toMatchObject({
      verdict: "incompatible",
      reason: "parameter Material Edm.String → Edm.Int32",
    });
    expect(connected.refusalOf(handle("RecalcPrices", "RecalcPricesParams"))).toMatchObject({
      verdict: "gone",
    });
    expect(connected.refusalOf(RELEASE)).toBeUndefined();
    expect(adapter.refusalOf(GET_PRICE)).toMatchObject({ verdict: "incompatible" });
    // The runner's own check: what a direct caller gets.
    await expect(
      connected.callOperation({ operation: GET_PRICE, params: { Material: "M-1" } }),
    ).rejects.toThrow(/the build no longer fits it: rebuild it/);
  });

  it("calls a bound operation through the table's adapter on a row, and resolves null for a 412 on the row's token", async () => {
    const { orders, net } = await space(
      SALES_V2,
      csrf(),
      json({ d: { OrderId: "1" } }),
      v2Error(412, "X", "changed"),
    );
    const adapter = orders.getAdapter() as unknown as {
      callOperation(input: object): Promise<unknown>;
    };
    const row = { OrderId: "1", __etag: 'W/"1"' };

    expect(await adapter.callOperation({ operation: RELEASE, rows: [row] })).toEqual({
      value: [{ OrderId: "1" }],
    });
    expect(await adapter.callOperation({ operation: RELEASE, rows: [row] })).toBeNull();
    expect(net.urls().slice(2)).toEqual(["ReleaseOrder?OrderId='1'", "ReleaseOrder?OrderId='1'"]);
    expect(net.calls[2]!.headers["if-match"]).toBe('W/"1"');
  });

  it("resolves the space's own call on a row null for a 412 on the row's token, and answers a row the service has no entity for NOT_FOUND, as the adapter does", async () => {
    const { space: live, net } = await space(
      SALES_V2,
      csrf(),
      v2Error(412, "X", "changed"),
      v2Error(404, "X", "no such order"),
    );
    const row = { OrderId: "1", __etag: 'W/"1"' };

    const stale = await live.callOperation({ operation: RELEASE, rows: [row] });
    const gone = await rejection(() => live.callOperation({ operation: RELEASE, rows: [row] }));

    expect(stale).toBeNull();
    expect(net.calls[2]!.headers["if-match"]).toBe('W/"1"');
    expect(gone).toBeInstanceOf(DbError);
    expect(gone).toMatchObject({ code: "NOT_FOUND" });
  });

  it("answers a 412 to a function's If-Match: * on a row NOT_FOUND, not null: the call sent no token, the entity is gone", async () => {
    const summary = SALES_V2.replace(
      '<FunctionImport Name="GetPrice"',
      `<FunctionImport Name="OrderSummary" ReturnType="Edm.String" m:HttpMethod="GET"
            sap:action-for="ZSALES_SRV.Order">
          <Parameter Name="OrderId" Type="Edm.String" Mode="In" MaxLength="10" Nullable="false"/>
        </FunctionImport>
        <FunctionImport Name="GetPrice"`,
    );
    const {
      space: live,
      net,
      orders,
    } = await spaceOver(summary, summary, v2Error(412, "X", "failed"), v2Error(412, "X", "failed"));
    const row = { OrderId: "1", __etag: 'W/"1"' };
    const adapter = orders.getAdapter() as unknown as ODataAdapter;
    const call = { operation: "OrderSummary", entitySet: "OrderSet", rows: [row] };

    // The space's own call, and the table's adapter, by name.
    const error = await rejection(() => live.callOperationByName(call));
    const viaTable = await rejection(() => adapter.callOperationByName(call));

    expect(net.calls[1]!.headers["if-match"]).toBe("*");
    for (const failed of [error, viaTable]) {
      expect(failed).toBeInstanceOf(DbError);
      expect(failed).toMatchObject({
        code: "NOT_FOUND",
        errors: [{ path: "", message: "Not found" }],
      });
    }
    // Nothing sent again: `*` met no entity, no change.
    expect(net.calls).toHaveLength(3);
  });

  it("reports a message about a parameter of a bound operation at that parameter, as of an unbound one", async () => {
    const refused = () =>
      json(
        { error: { code: "ZSALES/7", message: { value: "No such order" }, target: "SourceOrder" } },
        { status: 400 },
      );
    const { space: live, orders } = await space(SALES_V2, csrf(), refused(), refused());
    const adapter = orders.getAdapter() as unknown as {
      callOperation(input: object): Promise<unknown>;
    };
    const copy = handle("CopyOrder", "CopyOrderParams", "OrderSet");
    const call = { operation: copy, params: { SourceOrder: "9" } };

    for (const failed of [
      await rejection(() => live.callOperation(call)),
      await rejection(() => adapter.callOperation(call)),
    ]) {
      expect(failed).toBeInstanceOf(DbError);
      expect(failed).toMatchObject({
        code: "INVALID_QUERY",
        errors: [{ path: "SourceOrder", message: "No such order", code: "ZSALES/7" }],
      });
    }
  });

  it("calls the handle of an unbound operation unbound, a button of the table over it", async () => {
    const { orders, net } = await space(SALES_V2, json({ d: { Price: "1", Currency: "EUR" } }));
    const adapter = orders.getAdapter() as unknown as {
      callOperation(input: object): Promise<unknown>;
    };

    await adapter.callOperation({ operation: GET_PRICE, params: { Material: "M-1" } });

    expect(net.urls().at(-1)).toBe("GetPrice?Material='M-1'");
  });
});

describe("an operation on several rows through the table's adapter", () => {
  /** A space whose service serves `$batch`; release 2 meets a change (412), release 3 is refused. */
  /** Order 2 changed, order 3 refused; `refuse` answers the refusal of order 3 instead. */
  async function batching(options: { batch?: false; refuse?: () => Response } = {}) {
    const { model, types } = saved();
    const { refuse, ...space } = options;
    const net = batchServer(ROOT, (request) => {
      if (request.resource.startsWith("$metadata")) return xml(SALES_V2);
      const id = /OrderId='(\d+)'/.exec(request.resource)?.[1];
      if (id === "2") return v2Error(412, "X", "changed");
      if (id === "3") return refuse?.() ?? v2Error(400, "ZSALES/017", "Order 3 is blocked");
      return json({ d: { OrderId: id } });
    });
    const created = createODataSpace({
      baseUrl: ROOT,
      fetch: net.fetch,
      model,
      types,
      ...space,
      logger: {
        warn: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        log: vi.fn(),
        debug: vi.fn(),
      } as never,
    });
    const orders = created.getTable(types.Order);
    await created.connect();
    const adapter = orders.getAdapter() as unknown as {
      callOperation(input: object): Promise<any>;
    };
    return { adapter, net, space: created };
  }
  const rows = ["1", "2", "3"].map((OrderId) => ({ OrderId, __etag: `W/"${OrderId}"` }));

  it("sends one $batch and maps each failed row as a call on it alone: null for a 412 on its token, else a DbError", async () => {
    const { adapter, net } = await batching();

    const answer = await adapter.callOperation({ operation: RELEASE, rows });

    expect(net.batches).toHaveLength(1);
    expect(answer.value).toEqual([{ OrderId: "1" }, null, null]);
    expect(answer.failed.map((f: { index: number }) => f.index)).toEqual([1, 2]);
    expect(answer.failed[0].error).toBeNull();
    expect(answer.failed[1].error).toBeInstanceOf(DbError);
    expect(answer.failed[1].error).toMatchObject({
      code: "INVALID_QUERY",
      errors: [{ path: "", message: "Order 3 is blocked", code: "ZSALES/017" }],
    });
  });

  it("maps each failed row of the space's own call as the adapter does: null for a 412 on its token, else a DbError", async () => {
    const { space: own, net } = await batching();

    const answer = (await own.callOperation({ operation: RELEASE, rows }))!;

    expect(net.batches).toHaveLength(1);
    expect(answer.value).toEqual([{ OrderId: "1" }, null, null]);
    expect(answer.failed!.map((f) => f.index)).toEqual([1, 2]);
    // The row's own token met a change: its version mismatch, for the caller to answer.
    expect(answer.failed![0]!.error).toBeNull();
    expect(answer.failed![1]!.error).toBeInstanceOf(DbError);
    expect(answer.failed![1]!.error).toMatchObject({
      code: "INVALID_QUERY",
      errors: [{ path: "", message: "Order 3 is blocked", code: "ZSALES/017" }],
    });
  });

  it("maps the message targets of the space's own call of a handle by the handle's entity set, as the adapter does", async () => {
    const refuse = () =>
      json(
        {
          error: {
            code: "ZSALES/019",
            message: { lang: "en", value: "Note is too long" },
            innererror: {
              errordetails: [
                { code: "ZSALES/019", message: "Note is too long", target: "/OrderSet('3')/Note" },
              ],
            },
          },
        },
        { status: 400 },
      );
    const { space: own } = await batching({ refuse });
    const note = [{ path: "Note", message: "Note is too long", code: "ZSALES/019" }];

    const answer = (await own.callOperation({ operation: RELEASE, rows: [rows[0]!, rows[2]!] }))!;
    const alone = await rejection(() =>
      own.callOperation({ operation: RELEASE, rows: [rows[2]!] }),
    );

    expect((answer.failed![0]!.error as DbError).errors).toEqual(note);
    expect((alone as DbError).errors).toEqual(note);
  });

  it("sends no $batch for the space's own call with its batch: false: one call per row, a changeSet run refused", async () => {
    const { space: own, net } = await batching({ batch: false });

    const answer = (await own.callOperation({ operation: RELEASE, rows }))!;
    const unbatched = await rejection(() =>
      own.callOperation({ operation: RELEASE, rows, grouping: "changeSet" }),
    );

    expect(net.batches).toEqual([]);
    expect(answer.value).toEqual([{ OrderId: "1" }, null, null]);
    expect(answer.failed!.map((f) => f.index)).toEqual([1, 2]);
    expect(answer.failed![1]!.error).toBeInstanceOf(DbError);
    expect(unbatched).toMatchObject({ code: "NOT_SUPPORTED" });
  });

  it("answers a changeSet run refused 412 on a set without a version token STORE_FAILED (PRECONDITION_REQUIRED), not a change to retry", async () => {
    // No version token: the calls send no If-Match, so the 412 names no ETag that changed.
    const free = SALES_V2.replace(' ConcurrencyMode="Fixed"', "");
    const { model, types } = saved(free);
    const net = batchServer(ROOT, (request) => {
      if (request.resource.startsWith("$metadata")) return xml(free);
      return /OrderId='2'/.test(request.resource)
        ? v2Error(412, "X", "Precondition required")
        : json({ d: { OrderId: "1" } });
    });
    const own = createODataSpace({ baseUrl: ROOT, fetch: net.fetch, model, types });
    await own.connect();
    const plain = [{ OrderId: "1" }, { OrderId: "2" }];

    const refused = await rejection(() =>
      own.callOperation({ operation: RELEASE, rows: plain, grouping: "changeSet" }),
    );

    expect(refused).toBeInstanceOf(DbError);
    expect(refused).toMatchObject({
      code: "STORE_FAILED",
      errors: [{ path: "", code: "PRECONDITION_REQUIRED" }],
    });
    expect(net.batches).toHaveLength(1);
  });

  it("throws a refused changeSet run as one DbError, and goes one call per row with the space's batch: false", async () => {
    const together = await batching();
    const refused = await rejection(() =>
      together.adapter.callOperation({ operation: RELEASE, rows, grouping: "changeSet" }),
    );
    const apart = await batching({ batch: false });
    const answer = await apart.adapter.callOperation({ operation: RELEASE, rows });
    const unbatched = await rejection(() =>
      apart.adapter.callOperation({ operation: RELEASE, rows, grouping: "changeSet" }),
    );

    // The changeset's 412 is another row's change: nothing was applied, read and send again.
    expect(refused).toBeInstanceOf(DbError);
    expect(refused).toMatchObject({ code: "SERIALIZATION_FAILURE" });
    expect(apart.net.batches).toEqual([]);
    expect(answer.failed.map((f: { index: number }) => f.index)).toEqual([1, 2]);
    expect(unbatched).toMatchObject({ code: "NOT_SUPPORTED" });
  });
});
