import { createODataSpace } from "@atscript/db-odata";
import {
  TableController,
  clearDbSpaces,
  provideDbSpace,
  type TDbComputeHostContext,
} from "@atscript/moost-db";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";

import { SALES_V2 } from "../../../odata/src/__tests__/operations/fixtures";
import { viewOf } from "../../../odata/src/__tests__/view-type";
import { basicAuth } from "../index";
import { generateService, removeCompiled, type GeneratedService } from "./compile";
import { batchingOData, json, serve, stopServers, text, type ODataCall } from "./helpers";

afterEach(stopServers);
afterEach(clearDbSpaces);
afterAll(removeCompiled);

const ROOT = "https://sap.example.com/sap/opu/odata/sap/ZSALES_SRV";

/** A row of the view: every field of Order, and `noteLength`, which the controller computes. */
interface OrderRow {
  OrderId: string;
  Note?: string | null;
  Release_ac?: boolean | null;
  ChangedAt?: string | null;
  __etag: string;
  noteLength?: number;
}

/**
 * What the compiler builds for an application's view over the generated Order:
 *
 * ```atscript
 * @db.view 'OrderRows'
 * @db.view.for Order
 * @db.view.writable
 * @db.space 'sales'
 * export interface OrderRow extends Order {
 *     @db.compute.host 'Note'
 *     noteLength?: number
 * }
 * ```
 */
const orderRowView = (Order: TAtscriptAnnotatedType) =>
  viewOf(Order, "OrderRow", {
    name: "OrderRows",
    writable: true,
    hosts: { noteLength: ["Note"] },
    annotate: (handle) => handle.annotate("db.space" as never, "sales" as never),
  });

const ORDER = { __metadata: { etag: 'W/"1"' }, OrderId: "1", Note: "Rush", Release_ac: true };

/** The calls the server sent to the service but the `$metadata` read and the CSRF token's. */
const calls = (net: { calls: ODataCall[] }) =>
  net.calls
    .filter((call) => !call.path.startsWith("$metadata") && call.method !== "HEAD")
    .map((call) => `${call.method} ${call.path}`);

/**
 * A Moost server with the combined controller of the view over the generated OrderSet base
 * (`@TableController(OrderRow)`): it reads through the view and writes to OrderSet.
 */
async function server(live = SALES_V2) {
  // A generated module holds one live state per process: each server gets its own.
  const generated: GeneratedService = await generateService(SALES_V2, {
    name: "sales",
    controllers: { writable: ["OrderSet"] },
  });
  const view = orderRowView(generated.types.Order as TAtscriptAnnotatedType);
  const bodies: unknown[] = [];
  const net = batchingOData(ROOT, (call) => {
    if (call.path.startsWith("$metadata")) {
      return text(live, { headers: { "content-type": "application/xml" } });
    }
    if (call.method === "HEAD") return text("", { headers: { "x-csrf-token": "T1" } });
    if (call.method === "MERGE" || call.method === "PATCH") {
      bodies.push(call.body);
      return new Response(null, { status: 204 });
    }
    if (call.path.startsWith("ReleaseOrder")) return json({ d: { ...ORDER, Note: "ok" } });
    if (call.path.startsWith("OrderSet(OrderId='1')")) {
      return json({ d: ORDER }, { headers: { etag: 'W/"1"' } });
    }
    return json({ d: { results: [ORDER] } });
  });
  const space = createODataSpace({
    baseUrl: ROOT,
    fetch: net.fetch,
    model: generated.module.model,
    types: generated.types,
    init: basicAuth({ user: "SVC", password: "pw" }),
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() } as never,
  });
  provideDbSpace(space, "sales");
  const computed = vi.fn();

  @TableController(view as never, "sales/OrderRows")
  class OrderRowsController extends generated.controllers.OrderSetBase {
    protected computeHost(rows: Partial<OrderRow>[], ctx: TDbComputeHostContext<OrderRow>) {
      computed([...ctx.fields]);
      if (!ctx.fields.has("noteLength")) return;
      for (const row of rows) row.noteLength = row.Note?.length ?? 0;
    }
  }

  // The entry's table may be made at import, before the space is connected.
  space.getTable(generated.types.Order as TAtscriptAnnotatedType);
  await space.connect();
  const app = await serve((moost) => moost.registerControllers(OrderRowsController));
  return { app, net, bodies, computed, view, generated };
}

describe("a combined controller of a writable view over an OData entity set", () => {
  it("serves the view's /meta: the inherited fields writable, the host field read-only and computed", async () => {
    const { app } = await server();
    const meta = (await app.get("/sales/OrderRows/meta")).body;
    expect(meta.fields.noteLength).toEqual({
      sortable: false,
      filterable: false,
      hostComputed: true,
      readOnly: true,
    });
    expect(Object.keys(meta.fields).filter((path) => meta.fields[path].readOnly === true)).toEqual([
      "noteLength",
    ]);
    // `fields` says it; the type carries no injected `@meta.readonly` (Atscript DB 0.1.209).
    expect(meta.type.type.props.noteLength.metadata["meta.readonly"]).toBeUndefined();
    expect(meta.type.type.props.Note.metadata["meta.readonly"]).toBeUndefined();
    expect(meta.primaryKeys).toEqual(["OrderId"]);
    expect(Object.keys(meta.crud).toSorted()).toEqual(
      ["insert", "one", "pages", "query", "remove", "replace", "update"].toSorted(),
    );
  });

  it("reads through the entity set and computes the host field from its input", async () => {
    const { app, net, computed } = await server();
    const rows = (await app.get("/sales/OrderRows/query?$select=OrderId,noteLength")).body;
    expect(rows).toEqual([{ OrderId: "1", noteLength: 4, __etag: 'W/"1"' }]);
    expect(computed).toHaveBeenCalledWith(["noteLength"]);
    // The input is read for the hook and stripped again; the host field is never selected.
    expect(calls(net)).toEqual(["GET OrderSet?$top=1000&$select=OrderId,Note"]);
  });

  it("writes to the entity set without the host field", async () => {
    const { app, bodies } = await server();
    const answer = await app.send("/sales/OrderRows", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ OrderId: "1", Note: "Later", noteLength: 99 }),
    });
    expect(answer.status).toBe(200);
    expect(bodies).toEqual([{ Note: "Later" }]);
  });

  it("refuses a host field in a filter or a sort with moost-db's 400 FIELD_HOST_COMPUTED", async () => {
    const { app, net } = await server();
    const filtered = await app.get("/sales/OrderRows/query?noteLength=4");
    expect(filtered.status).toBe(400);
    expect(filtered.body).toMatchObject({
      code: "FIELD_HOST_COMPUTED",
      params: { field: "noteLength", op: "filter" },
      errors: [{ path: "noteLength", code: "FIELD_HOST_COMPUTED" }],
    });
    const sorted = await app.get("/sales/OrderRows/query?$sort=noteLength");
    expect(sorted.body).toMatchObject({ params: { field: "noteLength", op: "sort" } });
    expect(calls(net)).toEqual([]);
  });

  it("runs a generated db action on the view's rows, as on the entity set's", async () => {
    const { app, net } = await server();
    const answer = await app.send("/sales/OrderRows/actions/ReleaseOrder", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [{ OrderId: "1" }], input: { Note: "ok" } }),
    });
    expect(answer.body).toMatchObject({ matched: 1, processed: 1, failed: [] });
    expect(calls(net).at(-1)).toMatch(/^POST ReleaseOrder\?/);
  });

  it("offers only the writes the live entity set allows, the view following the live Order", async () => {
    const live = SALES_V2.replace(
      '<EntitySet Name="OrderSet" EntityType="ZSALES_SRV.Order"/>',
      '<EntitySet Name="OrderSet" EntityType="ZSALES_SRV.Order" sap:deletable="false"/>',
    );
    const { app } = await server(live);
    const meta = (await app.get("/sales/OrderRows/meta")).body;
    expect(meta.crud.remove).toBeUndefined();
    expect(meta.crud.update).toBeDefined();
    // The live Order's fields are the view's own again: writable, as compiled.
    expect(meta.fields.Note.readOnly).toBeUndefined();
    expect(meta.fields.noteLength.readOnly).toBe(true);
    const removed = await app.send("/sales/OrderRows/1", { method: "DELETE" });
    expect(removed.status).toBe(400);
  });

  it("answers 404 on every endpoint when the live service no longer has the entity set", async () => {
    const live = SALES_V2.replace(
      '<EntitySet Name="OrderSet" EntityType="ZSALES_SRV.Order"/>',
      "",
    ).replace(
      /<FunctionImport Name="(ReleaseOrder|CopyOrder|CheckOrder)"[\s\S]*?<\/FunctionImport>/g,
      "",
    );
    const { app, net } = await server(live);
    for (const path of ["/sales/OrderRows/meta", "/sales/OrderRows/query"]) {
      const answer = await app.get(path);
      expect(answer.status, path).toBe(404);
      expect(answer.body.code).toBe("NOT_FOUND");
    }
    expect(calls(net)).toEqual([]);
  });
});
