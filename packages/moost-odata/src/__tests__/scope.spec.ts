import type { FilterExpr, TDbWriteAction } from "@atscript/db";
import { createODataSpace } from "@atscript/db-odata";
import {
  clearDbSpaces,
  notFoundError,
  provideDbSpace,
  TableController,
  type TDbControlsType,
  type TDbWriteGuardContext,
} from "@atscript/moost-db";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import type { WithRelation } from "@uniqu/core";
import { Inherit } from "moost";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { ODataTableController } from "../index";
import { generateService, removeCompiled, type GeneratedService } from "./compile";
import { matches } from "./filter";
import {
  batchingOData,
  HOST,
  json,
  serve,
  stopServers,
  text,
  type ODataCall,
  type ODataReply,
} from "./helpers";

/**
 * A synthetic service of two sales organizations: `Orders` with ETags, `Memos` without; each
 * with an action bound to a row that has neither a gate nor parameters.
 */
const SALES = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:Reference Uri="https://example.test/vocabularies/Core.xml">
    <edmx:Include Namespace="Org.OData.Core.V1" Alias="Core"/>
  </edmx:Reference>
  <edmx:DataServices>
    <Schema Namespace="demo.sales" Alias="self" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="Order">
        <Key><PropertyRef Name="OrderId"/></Key>
        <Property Name="OrderId" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="SalesOrg" Type="Edm.String" MaxLength="4"/>
        <Property Name="Note" Type="Edm.String" MaxLength="40"/>
        <NavigationProperty Name="Items" Type="Collection(self.Item)" Partner="Order"/>
      </EntityType>
      <EntityType Name="Item">
        <Key><PropertyRef Name="ItemId"/></Key>
        <Property Name="ItemId" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="OrderId" Type="Edm.String" MaxLength="10"/>
        <Property Name="SalesOrg" Type="Edm.String" MaxLength="4"/>
        <NavigationProperty Name="Order" Type="self.Order" Partner="Items">
          <ReferentialConstraint Property="OrderId" ReferencedProperty="OrderId"/>
        </NavigationProperty>
      </EntityType>
      <EntityType Name="Memo">
        <Key><PropertyRef Name="OrderId"/></Key>
        <Property Name="OrderId" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="SalesOrg" Type="Edm.String" MaxLength="4"/>
        <Property Name="Note" Type="Edm.String" MaxLength="40"/>
      </EntityType>
      <Action Name="release" IsBound="true">
        <Parameter Name="_it" Type="self.Order" Nullable="false"/>
      </Action>
      <Action Name="stamp" IsBound="true">
        <Parameter Name="_it" Type="self.Memo" Nullable="false"/>
      </Action>
      <EntityContainer Name="Container">
        <EntitySet Name="Orders" EntityType="self.Order">
          <NavigationPropertyBinding Path="Items" Target="Items"/>
        </EntitySet>
        <EntitySet Name="Items" EntityType="self.Item">
          <NavigationPropertyBinding Path="Order" Target="Orders"/>
        </EntitySet>
        <EntitySet Name="Memos" EntityType="self.Memo"/>
      </EntityContainer>
      <Annotations Target="self.Container/Orders">
        <Annotation Term="Core.OptimisticConcurrency">
          <Collection><PropertyPath>Note</PropertyPath></Collection>
        </Annotation>
      </Annotations>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;
const ROOT = `${HOST}/sales`;

const currentSalesOrg = () => "1000";

// The recipe of the guide (docs/guide/server.md, "Your own base class"), line by line.
@Inherit()
class SalesTable<T extends TAtscriptAnnotatedType> extends ODataTableController<T> {
  // Scope the controller's own rows: reads, deletes and actions.
  protected override transformFilter(filter: FilterExpr): FilterExpr {
    return { $and: [filter, { SalesOrg: currentSalesOrg() }] };
  }

  // Stamp every write: no row is created in, or moved to, another sales organization.
  protected override onWrite(_action: TDbWriteAction, data: unknown): unknown {
    const stamp = (row: object) => ({ ...row, SalesOrg: currentSalesOrg() });
    return Array.isArray(data) ? data.map(stamp) : stamp(data as object);
  }

  // Scope the rows an update or a replace changes: transformFilter does not reach them.
  protected override async guardWrite(ctx: TDbWriteGuardContext<any>) {
    if (ctx.action === "insert" || ctx.action === "insertMany") return;
    // A row without its key has no filter: the table refuses it.
    const rows = ctx.rows.map((_, i) => ctx.filterFor(i)).filter((filter) => filter !== null);
    if (rows.length === 0) return;
    const filter = this.transformFilter({ $or: rows });
    const inScope = await this.table.findMany({ filter, controls: {} } as never);
    if (inScope.length < rows.length) throw notFoundError();
  }

  // Scope the related rows $with reads: transformFilter does not reach them.
  protected override validateControls(controls: Record<string, unknown>, type: TDbControlsType) {
    const error = super.validateControls(controls, type);
    if (error) return error;
    scopeRelations(controls.$with);
    return undefined;
  }
}

/** Adds the scope to every relation of $with, and to the relations inside it. */
function scopeRelations(relations: unknown): void {
  for (const relation of (relations ?? []) as WithRelation[]) {
    const scope = { SalesOrg: currentSalesOrg() };
    relation.filter = relation.filter ? { $and: [scope, relation.filter] } : scope;
    scopeRelations(relation.controls?.$with);
  }
}

interface Row {
  OrderId: string;
  SalesOrg: string;
  Note: string;
  version: number;
}

let generated: GeneratedService;
beforeAll(async () => {
  const controllers = { writable: ["Orders", "Memos"] };
  generated = await generateService(SALES, { name: "sales", controllers });
}, 60_000);
afterEach(async () => {
  await stopServers();
  clearDbSpaces();
});
afterAll(removeCompiled);

/** The service: orders 1 and 2 of the caller's sales organization, 3 of another one. */
function sales() {
  const rows = new Map<string, Row>(
    [
      ["1", "1000"],
      ["2", "1000"],
      ["3", "2000"],
    ].map(([OrderId, SalesOrg]) => [
      OrderId!,
      { OrderId: OrderId!, SalesOrg: SalesOrg!, Note: "old", version: 1 },
    ]),
  );
  const acted: string[] = [];
  let before: ((call: ODataCall) => void) | undefined;
  const route = (call: ODataCall): ODataReply => {
    before?.(call);
    const url = new URL(call.path, `${ROOT}/`);
    const withTokens = call.path.startsWith("Orders");
    const wire = ({ version, ...row }: Row) => ({
      ...(withTokens ? { "@odata.etag": `W/"${version}"` } : {}),
      ...row,
    });
    if (call.path.startsWith("$metadata")) {
      return text(SALES, { headers: { "content-type": "application/xml" } });
    }
    if (call.method === "HEAD") return text("", { headers: { "x-csrf-token": "T1" } });
    if (call.path.startsWith("Items")) {
      // A service that ignores what an expansion asks for beside the navigation.
      const items = ["1", "3"].map((OrderId) => {
        const Order = wire(rows.get(OrderId)!);
        return { ItemId: `i${OrderId}`, OrderId, SalesOrg: "1000", Order };
      });
      return json({ value: items });
    }
    const id = /^\w+\((?:OrderId=)?'(\w+)'\)/.exec(call.path)?.[1];
    if (id === undefined) {
      if (call.method === "POST") {
        const row = { ...(call.body as Row), version: 1 };
        rows.set(row.OrderId, row);
        return json(wire(row), { status: 201 });
      }
      const filter = url.searchParams.get("$filter");
      const found = [...rows.values()].filter(
        (row) => !filter || matches(filter, (name) => row[name as keyof Row]),
      );
      return json({ value: found.map(wire), "@odata.count": found.length });
    }
    const row = rows.get(id);
    if (!row) return json({ error: { code: "404", message: "Not found" } }, { status: 404 });
    if (call.method === "GET") return json(wire(row));
    const ifMatch = call.headers["if-match"];
    if (withTokens && ifMatch !== `W/"${row.version}"`) {
      return json({ error: { code: "412", message: "Changed" } }, { status: ifMatch ? 412 : 428 });
    }
    if (call.method === "DELETE") rows.delete(id);
    else if (call.method === "POST") acted.push(id);
    else rows.set(id, { ...row, ...(call.body as object), version: row.version + 1 });
    return new Response(null, { status: 204 });
  };
  return {
    rows,
    acted,
    route,
    /** Runs before the service handles a call. */
    onCall: (hook: (call: ODataCall) => void) => {
      before = hook;
    },
  };
}

/** A Moost server over the service, its controllers those of `declare`. */
async function start(declare: () => Function[]) {
  const store = sales();
  const net = batchingOData(ROOT, store.route);
  const { model } = generated.module;
  const space = createODataSpace({
    baseUrl: ROOT,
    fetch: net.fetch,
    model,
    types: generated.types,
  });
  provideDbSpace(space, "sales");
  await space.connect();
  const app = await serve((moost) => moost.registerControllers(...declare()));
  net.calls.length = 0;
  /** The calls that change data, with their `If-Match`. */
  const changes = () =>
    net.calls
      .filter((call) => !["GET", "HEAD"].includes(call.method))
      .map((call) => [call.method, call.path, call.headers["if-match"]].filter(Boolean).join(" "));
  return {
    ...store,
    net,
    changes,
    send: (method: string, path: string, body?: unknown) =>
      app.send(path, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
  };
}

const ids = (rows: { OrderId: string }[]) => rows.map((row) => row.OrderId);

describe("the SalesTable recipe of the guide", () => {
  const recipe = () =>
    start(() => {
      @TableController(generated.types.Order as never, "orders")
      class OrdersController extends SalesTable<any> {}
      return [OrdersController];
    });

  it("reads the rows of the scope only, related ones too", async () => {
    const s = await recipe();
    expect(ids((await s.send("GET", "/orders/query")).body)).toEqual(["1", "2"]);
    expect(ids((await s.send("GET", "/orders/pages")).body.data)).toEqual(["1", "2"]);
    expect((await s.send("GET", "/orders/one/1")).body).toMatchObject({ OrderId: "1" });
    expect((await s.send("GET", "/orders/one/3")).status).toBe(404);
    s.net.calls.length = 0;
    await s.send("GET", "/orders/query?$with=Items");
    expect(s.net.paths()[0]).toContain("$expand=Items($filter=SalesOrg eq '1000')");
  });

  it("shows no related row outside the scope, whatever the service does with the expansion", async () => {
    const s = await start(() => {
      @TableController(generated.types.Item as never, "items")
      class ItemsController extends SalesTable<any> {}
      return [ItemsController];
    });
    const { status, body } = await s.send("GET", "/items/query?$with=Order");
    expect(status).toBe(200);
    expect(body).toMatchObject([
      { ItemId: "i1", Order: { OrderId: "1", SalesOrg: "1000" } },
      { ItemId: "i3", Order: null },
    ]);
    expect(s.net.paths()).toEqual([
      "Items?$top=1000&$filter=SalesOrg eq '1000'&$expand=Order",
      "Orders?$filter=(SalesOrg eq '1000' and (OrderId eq '1' or OrderId eq '3'))&$select=OrderId",
    ]);
  });

  it("keeps the caller's own filter by the scoped field: no foreign row, and none they did not ask for", async () => {
    const s = await recipe();
    const get = async (path: string) => (await s.send("GET", path)).body;
    // Another organization: neither its rows nor those of the scope as if they matched.
    expect(await get("/orders/query?SalesOrg=2000")).toEqual([]);
    expect(await get("/orders/pages?SalesOrg=2000")).toMatchObject({ data: [], count: 0 });
    expect(ids(await get("/orders/query?SalesOrg=1000"))).toEqual(["1", "2"]);
    expect(ids(await get("/orders/query?SalesOrg!=1000"))).toEqual([]);
    expect(ids(await get("/orders/query?OrderId=2&SalesOrg=1000"))).toEqual(["2"]);
  });

  it("creates rows in the scope, one or several", async () => {
    const s = await recipe();
    const row = { OrderId: "7", SalesOrg: "2000", Note: "n" };
    expect((await s.send("POST", "/orders", row)).status).toBe(201);
    const many = await s.send("POST", "/orders", [
      { OrderId: "8" },
      { OrderId: "9", SalesOrg: "2000" },
    ]);
    expect(many.body).toMatchObject({ insertedCount: 2 });
    for (const id of ["7", "8", "9"]) expect(s.rows.get(id)!.SalesOrg).toBe("1000");
  });

  it("deletes a row of the scope with the ETag it was read with, and no other", async () => {
    const s = await recipe();
    const gone = await s.send("DELETE", "/orders/1");
    expect([gone.status, gone.body]).toEqual([200, { deletedCount: 1 }]);
    expect(s.changes()).toEqual([`DELETE Orders(OrderId='1') W/"1"`]);

    for (const id of ["3", "9"]) {
      const answer = await s.send("DELETE", `/orders/${id}`);
      expect([answer.status, answer.body.code]).toEqual([404, "NOT_FOUND"]);
    }
    expect(s.changes()).toHaveLength(1);
    expect([...s.rows.keys()]).toEqual(["2", "3"]);
  });

  it("deletes no row that leaves the scope right before its delete", async () => {
    const s = await recipe();
    s.onCall((call) => {
      const row = s.rows.get("1")!;
      if (call.method === "DELETE" && row.SalesOrg === "1000") {
        s.rows.set("1", { ...row, SalesOrg: "2000", version: 2 });
      }
    });
    expect((await s.send("DELETE", "/orders/1")).status).toBe(404);
    expect(s.rows.has("1")).toBe(true);
  });

  it.each(["PATCH", "PUT"])("changes a row of the scope and no other (%s)", async (method) => {
    const s = await recipe();
    const change = (OrderId: string, more: object = {}) =>
      s.send(method, "/orders", { OrderId, Note: "new", ...more });

    expect((await change("1")).body).toEqual({ matchedCount: 1, modifiedCount: 1 });
    expect(s.rows.get("1")).toMatchObject({ Note: "new", SalesOrg: "1000" });
    // A change that would move the row out of the scope leaves it in.
    expect((await change("2", { SalesOrg: "2000" })).status).toBe(200);
    expect(s.rows.get("2")).toMatchObject({ Note: "new", SalesOrg: "1000" });
    const sent = s.changes().length;
    for (const id of ["3", "9"]) {
      const answer = await change(id);
      expect([answer.status, answer.body.code]).toEqual([404, "NOT_FOUND"]);
      expect((await change(id, { __etag: 'W/"1"' })).status).toBe(404);
    }
    expect(s.changes()).toHaveLength(sent);
    expect(s.rows.get("3")).toMatchObject({ Note: "old", SalesOrg: "2000" });
  });

  it.each(["PATCH", "PUT"])(
    "changes several rows, or none with one out of the scope (%s)",
    async (method) => {
      const s = await recipe();
      const change = (...list: string[]) =>
        s.send(
          method,
          "/orders",
          list.map((OrderId) => ({ OrderId, Note: "new" })),
        );

      expect((await change("1", "2")).body).toMatchObject({ matchedCount: 2 });
      const sent = s.changes().length;
      expect((await change("1", "3")).status).toBe(404);
      expect(s.changes()).toHaveLength(sent);
      expect(s.rows.get("3")!.Note).toBe("old");
    },
  );
});

describe("a row without its key", () => {
  it("is refused as without the recipe's hooks, and nothing is sent", async () => {
    const s = await start(() => {
      @TableController(generated.types.Order as never, "orders")
      class OrdersController extends SalesTable<any> {}
      @TableController(generated.types.Order as never, "plain")
      class PlainController extends ODataTableController<any> {}
      return [OrdersController, PlainController];
    });
    for (const method of ["PATCH", "PUT"]) {
      for (const body of [{ Note: "x" }, [{ OrderId: "1", Note: "x" }, { Note: "x" }]]) {
        const answer = await s.send(method, "/orders", body);
        const plain = await s.send(method, "/plain", body);
        expect(answer.status).toBe(400);
        expect([answer.status, answer.body]).toEqual([plain.status, plain.body]);
      }
    }
    expect(s.changes()).toEqual([]);
  });
});

describe("actions of a controller with a row scope", () => {
  /** Orders have a version token (the rows are loaded), memos none (the ids go through). */
  const actions = () =>
    start(() => {
      const { OrdersBase, MemosBase } = generated.controllers;
      @TableController(generated.types.Order as never, "orders")
      class OrdersController extends OrdersBase {
        transformFilter(filter: FilterExpr): FilterExpr {
          return { $and: [filter, { SalesOrg: currentSalesOrg() }] };
        }
      }
      @TableController(generated.types.Memo as never, "memos")
      class MemosController extends MemosBase {
        transformFilter(filter: FilterExpr): FilterExpr {
          return { $and: [filter, { SalesOrg: currentSalesOrg() }] };
        }
      }
      return [OrdersController, MemosController];
    });

  it.each([
    ["orders", "release"],
    ["memos", "stamp"],
  ])("run on ids of the scope only (%s)", async (path, action) => {
    const s = await actions();
    const run = (...list: string[]) =>
      s.send("POST", `/${path}/actions/${action}`, { ids: list.map((OrderId) => ({ OrderId })) });

    expect((await run("1", "2")).body).toMatchObject({ processed: 2 });
    expect(s.acted).toEqual(["1", "2"]);
    // One id that is no row of the scope refuses the run, as an id of no row does.
    for (const other of ["3", "9"]) {
      for (const list of [[other], ["1", other]]) {
        const answer = await run(...list);
        expect(answer.status).toBe(409);
        expect(answer.body.ids).toEqual([{ OrderId: other }]);
      }
    }
    expect(s.acted).toEqual(["1", "2"]);
  });

  it.each([
    ["orders", "release"],
    ["memos", "stamp"],
  ])("run on all matching rows of the scope (%s)", async (path, action) => {
    const s = await actions();
    const run = (q: string) => s.send("POST", `/${path}/actions/${action}`, { query: { q } });

    expect((await run("")).body).toMatchObject({ matched: 2, processed: 2 });
    expect(s.acted).toEqual(["1", "2"]);
    await run("OrderId=3");
    expect(s.acted).toEqual(["1", "2"]);
  });
});
