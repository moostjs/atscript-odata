import { readFileSync } from "node:fs";

import type { FilterExpr } from "@atscript/db";
import { createODataSpace, type ODataSpace } from "@atscript/db-odata";
import {
  clearDbSpaces,
  notFoundError,
  provideDbSpace,
  TableController,
  type TDbWriteGuardContext,
} from "@atscript/moost-db";
import { Inherit } from "moost";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { generateService, removeCompiled, type GeneratedService } from "./compile";
import { matches } from "./filter";
import {
  batchingOData,
  HOST,
  json,
  serve,
  stopServers,
  text,
  v2,
  type ODataCall,
  type ODataReply,
} from "./helpers";

/** The items of an order, its region: `Items` with ETags, `Lines` without. */
const V4 = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:Reference Uri="https://example.test/vocabularies/Core.xml">
    <edmx:Include Namespace="Org.OData.Core.V1" Alias="Core"/>
  </edmx:Reference>
  <edmx:DataServices>
    <Schema Namespace="demo.sales" Alias="self" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="Region">
        <Key><PropertyRef Name="Code"/></Key>
        <Property Name="Code" Type="Edm.String" Nullable="false" MaxLength="4"/>
        <Property Name="Country" Type="Edm.String" MaxLength="40"/>
      </EntityType>
      <EntityType Name="Order">
        <Key><PropertyRef Name="OrderId"/></Key>
        <Property Name="OrderId" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="RegionCode" Type="Edm.String" MaxLength="4"/>
        <NavigationProperty Name="Region" Type="self.Region">
          <ReferentialConstraint Property="RegionCode" ReferencedProperty="Code"/>
        </NavigationProperty>
      </EntityType>
      ${["Item", "Line"]
        .map(
          (name) => `<EntityType Name="${name}">
        <Key><PropertyRef Name="ItemId"/></Key>
        <Property Name="ItemId" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="OrderId" Type="Edm.String" MaxLength="10"/>
        <Property Name="Note" Type="Edm.String" MaxLength="40"/>
        <NavigationProperty Name="Order" Type="self.Order">
          <ReferentialConstraint Property="OrderId" ReferencedProperty="OrderId"/>
        </NavigationProperty>
      </EntityType>
      <Action Name="pack${name}" IsBound="true">
        <Parameter Name="_it" Type="self.${name}" Nullable="false"/>
      </Action>`,
        )
        .join("")}
      <EntityContainer Name="Container">
        <EntitySet Name="Regions" EntityType="self.Region"/>
        <EntitySet Name="Orders" EntityType="self.Order">
          <NavigationPropertyBinding Path="Region" Target="Regions"/>
        </EntitySet>
        <EntitySet Name="Items" EntityType="self.Item">
          <NavigationPropertyBinding Path="Order" Target="Orders"/>
        </EntitySet>
        <EntitySet Name="Lines" EntityType="self.Line">
          <NavigationPropertyBinding Path="Order" Target="Orders"/>
        </EntitySet>
      </EntityContainer>
      <Annotations Target="self.Container/Items">
        <Annotation Term="Core.OptimisticConcurrency">
          <Collection><PropertyPath>Note</PropertyPath></Collection>
        </Annotation>
      </Annotations>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

/** The same items on OData v2. */
const V2 = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"
    xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"
    xmlns:sap="http://www.sap.com/Protocols/SAPData">
  <edmx:DataServices m:DataServiceVersion="2.0">
    <Schema Namespace="ZITEMS_SRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
      <EntityType Name="Order">
        <Key><PropertyRef Name="OrderId"/></Key>
        <Property Name="OrderId" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="RegionCode" Type="Edm.String" MaxLength="4"/>
      </EntityType>
      <EntityType Name="Item">
        <Key><PropertyRef Name="ItemId"/></Key>
        <Property Name="ItemId" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="OrderId" Type="Edm.String" MaxLength="10"/>
        <Property Name="Note" Type="Edm.String" MaxLength="40"/>
        <NavigationProperty Name="Order" Relationship="ZITEMS_SRV.OrderItems"
            FromRole="Item" ToRole="Order"/>
      </EntityType>
      <Association Name="OrderItems">
        <End Type="ZITEMS_SRV.Order" Multiplicity="0..1" Role="Order"/>
        <End Type="ZITEMS_SRV.Item" Multiplicity="*" Role="Item"/>
        <ReferentialConstraint>
          <Principal Role="Order"><PropertyRef Name="OrderId"/></Principal>
          <Dependent Role="Item"><PropertyRef Name="OrderId"/></Dependent>
        </ReferentialConstraint>
      </Association>
      <EntityContainer Name="ZITEMS_SRV_Entities" m:IsDefaultEntityContainer="true">
        <EntitySet Name="Orders" EntityType="ZITEMS_SRV.Order"/>
        <EntitySet Name="Items" EntityType="ZITEMS_SRV.Item"/>
        <AssociationSet Name="OrderItemsSet" Association="ZITEMS_SRV.OrderItems">
          <End EntitySet="Orders" Role="Order"/>
          <End EntitySet="Items" Role="Item"/>
        </AssociationSet>
        <FunctionImport Name="packItem" m:HttpMethod="POST" sap:action-for="ZITEMS_SRV.Item">
          <Parameter Name="ItemId" Type="Edm.String" Mode="In" MaxLength="10" Nullable="false"/>
        </FunctionImport>
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

/** Boards and their cards, a draft root and its node; an action on a card added. */
const DRAFTS = readFileSync(
  new URL(
    "../../../odata/src/__tests__/fixtures/metadata/drafts-cap-v4-synthetic.xml",
    import.meta.url,
  ),
  "utf8",
).replace(
  '<Action Name="pin"',
  `<Action Name="flag" IsBound="true" EntitySetPath="in">
        <Parameter Name="in" Type="BoardService.Cards"/>
      </Action>
      <Action Name="pin"`,
);

const ROOT = `${HOST}/sales`;
type Row = Record<string, unknown>;

const REGIONS: Record<string, Row> = {
  DE: { Code: "DE", Country: "Germany" },
  NO: { Code: "NO", Country: "Norway" },
};
const ORDERS: Record<string, Row> = {
  "10": { OrderId: "10", RegionCode: "DE" },
  "30": { OrderId: "30", RegionCode: "NO" },
};
const uuid = (digit: string) => `${digit.repeat(8)}-1111-4111-8111-111111111111`;
const BOARDS: Record<string, Row> = {
  [uuid("a")]: { ID: uuid("a"), title: "Mine", IsActiveEntity: true },
  [uuid("b")]: { ID: uuid("b"), title: "Theirs", IsActiveEntity: true },
};

/** The value at a path of a row, through its to-one navigations. */
function valueAt(row: Row, path: string): unknown {
  let at: Row | undefined = row;
  for (const name of path.split("/")) {
    if (!at) return undefined;
    if (name === "Order") at = ORDERS[at.OrderId as string];
    else if (name === "Region") at = REGIONS[at.RegionCode as string];
    else if (name === "board") at = BOARDS[at.board_ID as string];
    else return at[name];
  }
  return at;
}

const noContent = () => new Response(null, { status: 204 });

/** The fake service of `metadata`: `rows` in every set, addressed by the first value of a key. */
function fake(metadata: string, keyName: string, rows: Row[]) {
  const isV2 = metadata === V2;
  const etag = 'W/"1"';
  return (call: ODataCall): ODataReply => {
    if (call.path.startsWith("$metadata")) {
      return text(metadata, { headers: { "content-type": "application/xml" } });
    }
    if (call.method === "HEAD") return text("", { headers: { "x-csrf-token": "T1" } });
    const wire = (row: Row) =>
      isV2 || call.path.startsWith("Lines") ? row : { "@odata.etag": etag, ...row };
    if (call.method !== "GET") {
      if (call.path.startsWith("Items(") && !isV2 && call.headers["if-match"] !== etag) {
        return json({ error: { code: "428", message: "No ETag" } }, { status: 428 });
      }
      const board = /^Boards\(ID=([\w-]+)/.exec(call.path)?.[1];
      return board
        ? json({ ...BOARDS[board], IsActiveEntity: call.path.endsWith("draftActivate") })
        : noContent();
    }
    const key = /^\w+\((?:\w+=)?'?([\w-]+)/.exec(call.path)?.[1];
    if (key !== undefined) {
      const own = rows.find((candidate) => candidate[keyName] === key);
      const row = call.path.includes(")/board") ? BOARDS[own!.board_ID as string] : own;
      if (!row) return json({ error: { code: "404", message: "Not found" } }, { status: 404 });
      return isV2 ? json({ d: row }) : json(wire(row));
    }
    const filter = new URL(call.path, `${ROOT}/`).searchParams.get("$filter");
    const set = call.path.startsWith("Orders") ? Object.values(ORDERS) : rows;
    const found = set.filter((row) => !filter || matches(filter, (path) => valueAt(row, path)));
    return isV2 ? v2(found) : json({ value: found.map(wire) });
  };
}

/** A generated base whose rows are those of `scope`, updates and replaces included. */
function scopedBy(Base: any, scope: FilterExpr): any {
  @Inherit()
  class Scoped extends Base {
    transformFilter(filter: FilterExpr): FilterExpr {
      return { $and: [filter, scope] };
    }
    // The guard of the guide's recipe.
    async guardWrite(ctx: TDbWriteGuardContext<any>) {
      if (ctx.action === "insert" || ctx.action === "insertMany") return;
      // A row without its key has no filter: the table refuses it.
      const rows = ctx.rows.map((_, i) => ctx.filterFor(i)).filter((filter) => filter !== null);
      if (rows.length === 0) return;
      const filter = this.transformFilter({ $or: rows });
      const inScope = await (this as any).table.findMany({ filter, controls: {} });
      if (inScope.length < rows.length) throw notFoundError();
    }
  }
  return Scoped;
}

interface Service {
  metadata: string;
  /** The key property of the served rows. */
  key: string;
  rows: Row[];
  generated: GeneratedService;
}

const items = ["1", "2", "3", "4"].map((ItemId) => ({
  ItemId,
  OrderId: { "1": "10", "2": "10", "3": "30" }[ItemId] ?? null,
  Note: "old",
}));
const cards = ["1", "3"].map((digit) => ({
  ID: uuid(digit),
  board_ID: uuid(digit === "1" ? "a" : "b"),
  text: "old",
  IsActiveEntity: true,
  HasActiveEntity: false,
  HasDraftEntity: false,
}));

let v4Items: Service;
let v2Items: Service;
let drafts: Service;
beforeAll(async () => {
  const generate = (metadata: string, writable: string[]) =>
    generateService(metadata, { name: "sales", controllers: { writable } });
  v4Items = {
    metadata: V4,
    key: "ItemId",
    rows: items,
    generated: await generate(V4, ["Items", "Lines"]),
  };
  v2Items = { metadata: V2, key: "ItemId", rows: items, generated: await generate(V2, ["Items"]) };
  drafts = {
    metadata: DRAFTS,
    key: "ID",
    rows: cards,
    generated: await generate(DRAFTS, ["Cards"]),
  };
}, 90_000);
afterEach(async () => {
  await stopServers();
  clearDbSpaces();
});
afterAll(removeCompiled);

/** A Moost server over a set of the service, its rows scoped by `scope`. */
async function start(
  service: Service,
  type: string,
  set: string,
  scope: FilterExpr,
  extend: (Base: any, space: ODataSpace) => any = (Base) => Base,
) {
  const { generated, metadata, key, rows } = service;
  const net = batchingOData(ROOT, fake(metadata, key, rows));
  const { model } = generated.module;
  const space = createODataSpace({
    baseUrl: ROOT,
    fetch: net.fetch,
    model,
    types: generated.types,
  });
  provideDbSpace(space, "sales");
  await space.connect();
  const Base = extend(scopedBy(generated.controllers[`${set}Base`], scope), space);
  @TableController(generated.types[type] as never, "rows")
  class RowsController extends Base {}
  const app = await serve((moost) => moost.registerControllers(RowsController));
  const send = async (method: string, path: string, body?: unknown) => {
    net.calls.length = 0;
    const answer = await app.send(path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const changes = net.calls
      .filter((call) => !["GET", "HEAD"].includes(call.method))
      .map((call) => [call.method, call.path, call.headers["if-match"]].filter(Boolean).join(" "));
    return { status: answer.status, body: answer.body, changes };
  };
  return { send, net };
}

const SCOPES: [name: string, scope: FilterExpr, outside: string[]][] = [
  ["$some", { Order: { $some: { RegionCode: "DE" } } }, ["3", "4"]],
  ["$none", { Order: { $none: { RegionCode: "NO" } } }, ["3"]],
  [
    "a nested $some",
    { Order: { $some: { Region: { $some: { Country: "Germany" } } } } },
    ["3", "4"],
  ],
];

describe.each([
  ["with ETags", "Item", "Items", ' W/"1"'],
  ["without ETags", "Line", "Lines", ""],
])("rows scoped by a to-one relation on OData v4, %s", (_etags, type, set, ifMatch) => {
  describe.each(SCOPES)("%s", (_name, scope, outside) => {
    const path = (id: string) => `${set}(ItemId='${id}')`;

    it("reads, changes, deletes and acts on a row of the scope", async () => {
      const { send } = await start(v4Items, type, set, scope);
      expect((await send("GET", "/rows/one/1")).body).toMatchObject({ ItemId: "1" });
      const change = { ItemId: "1", OrderId: "10", Note: "new" };
      for (const method of ["PATCH", "PUT"]) {
        const answer = await send(method, "/rows", change);
        expect([method, answer.status]).toEqual([method, 200]);
        expect(answer.changes).toEqual([`${method} ${path("1")}${ifMatch}`]);
      }
      const removed = await send("DELETE", "/rows/1");
      expect([removed.status, removed.body]).toEqual([200, { deletedCount: 1 }]);
      expect(removed.changes).toEqual([`DELETE ${path("1")}${ifMatch}`]);
      const acted = await send("POST", `/rows/actions/pack${type}`, { ids: [{ ItemId: "1" }] });
      expect(acted.body).toMatchObject({ processed: 1 });
      expect(acted.changes).toHaveLength(1);
    });

    it("sends nothing that changes data for a row outside", async () => {
      const { send } = await start(v4Items, type, set, scope);
      for (const ItemId of outside) {
        const answers = {
          one: await send("GET", `/rows/one/${ItemId}`),
          remove: await send("DELETE", `/rows/${ItemId}`),
          update: await send("PATCH", "/rows", { ItemId, Note: "new" }),
          replace: await send("PUT", "/rows", { ItemId, OrderId: "10", Note: "new" }),
          several: await send("PATCH", "/rows", [
            { ItemId: "1", Note: "new" },
            { ItemId, Note: "new" },
          ]),
          act: await send("POST", `/rows/actions/pack${type}`, { ids: [{ ItemId }] }),
        };
        const { act, ...rest } = answers;
        for (const [name, answer] of Object.entries(rest)) {
          expect([name, answer.status, answer.body.code]).toEqual([name, 404, "NOT_FOUND"]);
        }
        expect(act.status).toBe(409);
        expect(Object.values(answers).flatMap((answer) => answer.changes)).toEqual([]);
      }
    });
  });
});

describe("a child row written under a parent it names", () => {
  /** The guide's check of the parents, beside the guard of the rows. */
  const parentsInScope = (Scoped: any, space: ODataSpace) => {
    @Inherit()
    class Items extends Scoped {
      async guardWrite(ctx: TDbWriteGuardContext<any>) {
        await super.guardWrite(ctx);
        const named = ctx.rows.map((row) => row.OrderId).filter((id) => id !== undefined);
        const parents = [...new Set(named)];
        if (parents.length === 0) return;
        const filter = { OrderId: { $in: parents }, RegionCode: "DE" };
        const orders = space.getTable(v4Items.generated.types.Order as never);
        const found = await orders.findMany({ filter, controls: {} } as never);
        if (found.length < parents.length) throw notFoundError();
      }
    }
    return Items;
  };

  it("is created under, and moved to, a parent of the scope only", async () => {
    const scope = SCOPES[0]![1];
    const { send } = await start(v4Items, "Item", "Items", scope, parentsInScope);
    const own = { ItemId: "7", OrderId: "10" };
    expect((await send("POST", "/rows", own)).status).toBe(201);
    expect((await send("PATCH", "/rows", { ItemId: "1", OrderId: "10" })).status).toBe(200);
    expect((await send("PATCH", "/rows", { ItemId: "1", Note: "n" })).status).toBe(200);
    for (const answer of [
      await send("POST", "/rows", { ItemId: "7", OrderId: "30" }),
      await send("POST", "/rows", [own, { ItemId: "8", OrderId: "30" }]),
      await send("PATCH", "/rows", { ItemId: "1", OrderId: "30" }),
    ]) {
      expect(answer.status).toBe(404);
      expect(answer.changes).toEqual([]);
    }
  });
});

/** Every request on one row, as `send` takes it. */
const everyRequest = (id: string, row: Row, action: string): [string, string, unknown?][] => [
  ["GET", `/rows/one/${id}`],
  ["DELETE", `/rows/${id}`],
  ["PATCH", "/rows", row],
  ["PUT", "/rows", row],
  ["POST", `/rows/actions/${action}`, { ids: [Object.fromEntries([Object.entries(row)[0]!])] }],
];

describe("a scope by a relation that is no filter", () => {
  it("refuses every request on OData v2", async () => {
    const scope: FilterExpr = { Order: { $some: { RegionCode: "DE" } } };
    const { send } = await start(v2Items, "Item", "Items", scope);
    for (const [method, path, body] of everyRequest("1", { ItemId: "1", Note: "n" }, "packItem")) {
      const answer = await send(method, path, body);
      expect([method, path, answer.status]).toEqual([method, path, 400]);
      expect(answer.body.code).toBe("REL_FILTER_NOT_SUPPORTED");
      expect(answer.changes).toEqual([]);
    }
  });

  it("changes no row outside when it is written as a dotted path", async () => {
    const { send } = await start(v4Items, "Item", "Items", { "Order.RegionCode": "DE" } as never);
    for (const [method, path, body] of everyRequest("3", { ItemId: "3", Note: "n" }, "packItem")) {
      const answer = await send(method, path, body);
      // Atscript DB takes the path for no field; a delete asks the service with it.
      expect([method, answer.status]).toEqual([method, method === "DELETE" ? 404 : 400]);
      expect(answer.changes).toEqual([]);
    }
  });
});

describe("the rows of a draft node scoped by their root", () => {
  const scope: FilterExpr = { board: { $some: { title: "Mine" } } };
  const row = (digit: string) => ({ ID: uuid(digit), text: "new" });

  it("changes, deletes and acts on a row of the scope through the draft of its root", async () => {
    const { send } = await start(drafts, "Cards", "Cards", scope);
    const [one, ...writes] = everyRequest(uuid("1"), row("1"), "flag");
    expect((await send(...one!)).body).toMatchObject({ ID: uuid("1") });
    const board = `Boards(ID=${uuid("a")},IsActiveEntity=`;
    for (const [method, path, body] of writes) {
      const { status, changes } = await send(method, path, body);
      expect([path, status < 300]).toEqual([path, true]);
      if (method === "POST") expect(changes).toHaveLength(1);
      else {
        expect(changes[0]).toContain(`POST ${board}true)/BoardService.draftEdit`);
        expect(changes[1]).toContain(`${method} Cards(ID=${uuid("1")},IsActiveEntity=false)`);
        expect(changes.at(-1)).toContain(`POST ${board}false)/BoardService.draftActivate`);
      }
    }
  });

  it("makes no draft for a row outside", async () => {
    const { send } = await start(drafts, "Cards", "Cards", scope);
    for (const [method, path, body] of everyRequest(uuid("3"), row("3"), "flag")) {
      const answer = await send(method, path, body);
      expect([method, path, answer.status]).toEqual([method, path, method === "POST" ? 409 : 404]);
      expect(answer.changes).toEqual([]);
    }
  });
});
