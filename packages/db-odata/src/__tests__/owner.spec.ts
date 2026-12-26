import type { BaseDbAdapter } from "@atscript/db";
import {
  buildServiceTypes,
  metadataDigest,
  parseMetadata,
  pruneModel,
  type ODataOperationRef,
} from "@atscript/odata";
import { describe, expect, it } from "vite-plus/test";

import { SALES_V2 } from "../../../odata/src/__tests__/operations/fixtures";
import { createODataSpace, type ODataAdapter } from "../index";
import { json, rejection, scriptedFetch, text, type Reply } from "./helpers";

/** What a table with an owner (`@db.table.ownedBy`) passes on of this adapter, and what not. */

const ROOT = "https://sap.example.com/sap/opu/odata/sap/ZSALES_SRV";
const XML = SALES_V2.replace(
  '<Property Name="Note"',
  '<Property Name="Tenant" Type="Edm.String" Nullable="false" MaxLength="10"/>$&',
);
const RELEASE = {
  service: "sales",
  operation: "ReleaseOrder",
  paramsType: "ReleaseOrderParams",
  entitySet: "OrderSet",
} as ODataOperationRef<any, unknown, any>;

/** A connected live space whose orders belong to a tenant, compared exactly or not. */
async function space(exact: boolean, ...script: Reply[]) {
  const model = {
    ...pruneModel(parseMetadata(XML)),
    build: { service: "sales", metadata: metadataDigest(XML), valueHelps: {} },
  };
  const types = buildServiceTypes(model, { service: "sales" }).types as Record<string, any>;
  types.Order.metadata.set("db.table.ownedBy", ["Tenant"]);
  if (exact) types.Order.type.props.get("Tenant").metadata.set("db.column.collate", "binary");
  const xml = text(XML, { headers: { "content-type": "application/xml" } });
  const net = scriptedFetch(ROOT, xml, ...script);
  const created = createODataSpace({ baseUrl: ROOT, fetch: net.fetch, model, types });
  await created.connect();
  return { space: created, net, orders: created.getTable(types.Order) as any };
}

/**
 * Every public member this adapter adds to atscript-db's, and whether a table with an owner tells
 * it: exhaustive by its type, so a new member asks for the decision here. Whatever reaches a row,
 * or gives the credentials or the engine that do, is refused.
 */
const MEMBERS: Record<Exclude<keyof ODataAdapter, keyof BaseDbAdapter>, "told" | "refused"> = {
  allowedWrites: "told",
  entitySet: "told",
  gone: "told",
  refusalOf: "told",
  callOperation: "refused",
  callOperationByName: "refused",
  options: "refused",
  service: "refused",
};

describe("the adapter of a table with an owner", () => {
  const names = (answer: string) =>
    Object.entries(MEMBERS).flatMap(([name, value]) => (value === answer ? [name] : []));

  it("tells about the set, and refuses what reaches the rows of every owner", async () => {
    const { orders, net } = await space(true);
    for (const table of [orders, orders.of("acme")]) {
      const adapter = table.getAdapter();
      for (const name of names("told")) expect(adapter[name]).toBeDefined();
      for (const name of names("refused")) {
        expect(() => adapter[name]).toThrow(expect.objectContaining({ code: "OWNER_MISSING" }));
      }
      expect(adapter.refusalOf(RELEASE)).toBeUndefined();
    }
    const { membersWithoutRows } = orders.ofAll().getAdapter();
    expect(new Set(membersWithoutRows())).toEqual(new Set(names("told")));
    expect(net.calls).toHaveLength(1); // the `$metadata`
  });

  it("takes a text for an owner only when the type says it is compared exactly", async () => {
    const { orders, net } = await space(false);
    const read = () => orders.of("acme").findMany({ filter: {}, controls: {} });
    expect(((await rejection(async () => read())) as Error).message).toContain('"Tenant"');
    expect(net.calls).toHaveLength(1);
  });
});

describe("an operation on the rows of a set with an owner", () => {
  const rows = [{ OrderId: "3" }];
  const missing = {
    code: "OWNER_MISSING",
    message: expect.stringContaining(
      "space.getTable(Order).ofAll().dbAdapter.callOperation({ operation, rows })",
    ),
  };

  it("is refused as a call of the space, which does not know whose rows they are", async () => {
    const { space: live, net } = await space(true);

    expect(
      await rejection(() => live.callOperation({ operation: RELEASE, rows, params: {} })),
    ).toMatchObject(missing);
    const byName = { operation: "ReleaseOrder", entitySet: "OrderSet", rows };
    expect(await rejection(() => live.callOperationByName(byName))).toMatchObject(missing);
    expect(net.calls).toHaveLength(1);
  });

  it("runs through the adapter of ofAll()", async () => {
    const { orders, net } = await space(
      true,
      json({ d: { __metadata: { etag: 'W/"1"' }, OrderId: "3" } }),
      text("", { headers: { "x-csrf-token": "T" } }),
      json({ d: { OrderId: "3" } }),
    );
    const adapter = orders.ofAll().dbAdapter as ODataAdapter;
    const answer = await adapter.callOperation({ operation: RELEASE, rows, params: {} });
    expect(answer!.value).toEqual([{ OrderId: "3" }]);
    expect(net.urls().at(-1)).toBe("ReleaseOrder?OrderId='3'");
  });

  it("is not in the way of an operation without rows", async () => {
    const { space: live } = await space(true, json({ d: { Price: "1.00", Currency: "EUR" } }));
    const byName = { operation: "GetPrice", params: { Material: "M" } };
    expect((await live.callOperationByName(byName))!.value).toMatchObject({ Price: "1.00" });
  });
});
