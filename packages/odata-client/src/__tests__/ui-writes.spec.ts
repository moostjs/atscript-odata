import { ClientError, VersionMismatchError } from "@atscript/db-client";
import {
  buildFormDiff,
  createFormDef,
  createTableDef,
  deserializeServedType,
  emptiedValue,
  getFieldMeta,
  getFormValidator,
  hasFieldMeta,
  resolveOptionalMode,
  type FormDef,
  UI_FORM_OPTIONAL_MODE,
} from "@atscript/ui";
import type { TAtscriptTypeObject } from "@atscript/typescript/utils";
import { describe, expect, it } from "vite-plus/test";

import { ODataClient } from "../index";
import {
  empty,
  fixture,
  gateway,
  GATEWAY_ROOT,
  gatewayModel,
  json,
  northwindV2,
  NORTHWIND_V2,
  odataError,
  token,
  v2Rows,
  type Fixture,
  type Reply,
} from "./helpers";

const ETAG = 'W/"1"';

const orderWire = (id: string): Record<string, unknown> => ({
  __metadata: {
    uri: `${GATEWAY_ROOT}/OrderSet('${id}')`,
    type: "ZDEMO_ORDERS_SRV.Order",
    etag: ETAG,
  },
  OrderId: id,
  CustomerId: "C1",
  CustomerName: "Acme Corp",
  Country: "DE",
  Status: "",
  ChangedAt: "/Date(1706696430123)/",
});

function orders(script: Reply[] = []): Fixture & { client: ODataClient } {
  const fixture = gateway(script);
  const client = new ODataClient({
    service: fixture.service,
    entitySet: "OrderSet",
    type: fixture.types.Order!,
  });
  return { ...fixture, client };
}

const fieldsOf = (def: FormDef, pick: (field: FormDef["fields"][number]) => boolean): string[] =>
  def.fields.filter(pick).map((field) => field.path);

/** What `<AsField>` makes read-only (vue-form `as-field.vue`): a derived field or `@meta.readonly`. */
const readOnly = (field: FormDef["fields"][number]): boolean =>
  field.derived === true || getFieldMeta(field.prop, "meta.readonly" as never) !== undefined;

describe("atscript-ui tables over the client", () => {
  it("offers the row delete exactly where the service allows it", async () => {
    const customers = northwindV2();
    const meta = await new ODataClient({
      service: customers.service,
      entitySet: "Customers",
      type: customers.types.Customer!,
    }).meta();
    expect(createTableDef(meta).canRemove).toBe(true);
    // OrderSet is sap:deletable="false", CustomerSet allows no write at all.
    const { client, service, types } = orders();
    expect(createTableDef(await client.meta()).canRemove).toBe(false);
    const customerSet = new ODataClient({
      service,
      entitySet: "CustomerSet",
      type: types.Customer!,
    });
    expect(createTableDef(await customerSet.meta()).canRemove).toBe(false);
  });

  it("serves the remove of create-actions: client.remove(pk) with the row's preferred id", async () => {
    const fixture = northwindV2([
      v2Rows([{ CustomerID: "ALFKI", CompanyName: "Alfreds Futterkiste" }], 1),
      empty(200),
      empty(204),
    ]);
    const client = new ODataClient({
      service: fixture.service,
      entitySet: "Customers",
      type: fixture.types.Customer!,
    });
    const def = createTableDef(await client.meta());
    const page = await client.pages({}, 1, 10);
    const row = page.data[0] as Record<string, unknown>;
    // vue-table: extractIdentifier(row, preferredId), then `client.remove(pk)`.
    const pk = Object.fromEntries(def.preferredId.map((field) => [field, row[field]]));
    expect(await client.remove(pk as never)).toEqual({ deletedCount: 1 });
    expect(fixture.net.urls().at(-1)).toBe(`${NORTHWIND_V2}/Customers(CustomerID='ALFKI')`);
    expect(fixture.net.calls.at(-1)!.method).toBe("DELETE");
  });
});

describe("atscript-ui forms over the client", () => {
  it("shows what the service computes read-only, and what the form's write may not set", async () => {
    const { client } = orders();
    const type = deserializeServedType((await client.meta()).type);
    const create = createFormDef(type);
    // `@meta.readonly` (computed), and on a create form a property set on update only
    // (sap:creatable="false": `@db.writable.update`), which the form never sends.
    expect(fieldsOf(create, readOnly)).toEqual(["OrderId", "CustomerName", "Status", "ChangedAt"]);
    expect(fieldsOf(create, (field) => field.derived === true)).toEqual(["Status"]);
    // On an edit form, one set on create only (sap:updatable="false": `@db.writable.create`).
    const edit = createFormDef(type, { mode: "edit" });
    expect(fieldsOf(edit, readOnly)).toEqual([
      "OrderId",
      "CustomerId",
      "CustomerName",
      "ChangedAt",
    ]);
    expect(fieldsOf(edit, (field) => field.derived === true)).toEqual(["CustomerId"]);
  });

  it("builds business forms: an optional field emptied on an edit form clears it", async () => {
    const { client } = orders();
    const edit = createFormDef(deserializeServedType((await client.meta()).type), { mode: "edit" });
    // The generator writes no @ui.form.optionalMode: Atscript UI's default mode applies.
    expect(edit.fields.filter((field) => hasFieldMeta(field.prop, UI_FORM_OPTIONAL_MODE))).toEqual(
      [],
    );
    const country = edit.fields.find((field) => field.path === "Country")!;
    expect(resolveOptionalMode(country)).toBe("business");
    expect(emptiedValue(country, { edit: true })).toBe("");
  });

  it("lets a create form submit without the key the service assigns, and inserts it", async () => {
    const { client, types, net } = orders([
      token("T"),
      json({ d: orderWire("4500000007") }, { status: 201 }),
    ]);
    const def = createFormDef(deserializeServedType((await client.meta()).type));
    const data = { CustomerId: "C1", Country: "DE" };
    expect(getFormValidator(def)({ data })).toEqual({});
    // The generated type itself carries it: `@db.default.store`, a value the store fills.
    const { props } = types.Order!.type as TAtscriptTypeObject;
    expect(props.get("OrderId")!.metadata.get("db.default.store")).toBe(true);
    expect(getFormValidator(createFormDef(types.Order!))({ data })).toEqual({});
    expect(await client.insert(data)).toEqual({ insertedId: "4500000007" });
    expect(JSON.parse(net.calls[1]!.body!)).toEqual({ CustomerId: "C1", Country: "DE" });
  });

  it('does the same for a key no create sets (a lone sap:creatable="false"): the service assigns it', async () => {
    const model = gatewayModel();
    const key = model.entityTypes["ZDEMO_ORDERS_SRV.Order"]!.properties.OrderId!;
    Object.assign(key, { computed: false, updateOnly: true });
    const service = fixture(model, GATEWAY_ROOT, [
      token("T"),
      json({ d: orderWire("4500000007") }, { status: 201 }),
    ]);
    const client = new ODataClient({
      service: service.service,
      entitySet: "OrderSet",
      type: service.types.Order!,
    });
    const def = createFormDef(deserializeServedType((await client.meta()).type));
    const data = { CustomerId: "C1", Country: "DE" };
    expect(getFormValidator(def)({ data })).toEqual({});
    expect(fieldsOf(def, readOnly)).toContain("OrderId");
    expect(await client.insert({ ...data, OrderId: "mine" })).toEqual({ insertedId: "4500000007" });
    expect(JSON.parse(service.net.calls[1]!.body!)).toEqual(data);
  });

  it("shows an SAP number set on update only read-only on a create form, never sends it, and lets a replace leave it out", async () => {
    const model = gatewayModel();
    const quantity = model.entityTypes["ZDEMO_ORDERS_SRV.Order"]!.properties.Quantity!;
    Object.assign(quantity, { nullable: false, updateOnly: true });
    const service = fixture(model, GATEWAY_ROOT, [
      token("T"),
      json({ d: orderWire("4500000007") }, { status: 201 }),
      json({ d: orderWire("4500000007") }),
      empty(204),
    ]);
    const client = new ODataClient({
      service: service.service,
      entitySet: "OrderSet",
      type: service.types.Order!,
    });
    const meta = await client.meta();
    const served = (meta.type as any).type.props.Quantity.metadata;
    expect(served).toMatchObject({ "db.writable.update": true, "db.default.store": true });
    const def = createFormDef(deserializeServedType(meta.type));
    expect(fieldsOf(def, (field) => field.derived === true)).toEqual(["Status", "Quantity"]);
    const data = { CustomerId: "C1", Country: "DE" };
    expect(getFormValidator(def)({ data })).toEqual({});
    await client.insert({ ...data, Quantity: "5" });
    // As any other SAP number the service fills, a replace may leave it out.
    await client.replace({ OrderId: "4500000007", Country: "FR" });
    const bodies = service.net.calls
      .filter((call) => call.body)
      .map((call) => JSON.parse(call.body!));
    expect(bodies).toEqual([data, { Country: "FR" }]);
  });

  it("sends an edit form's patch as the canonical form does: one → getPatch → update", async () => {
    const { client, net } = orders([json({ d: orderWire("4500000001") }), token("T"), empty(204)]);
    const def = createFormDef(deserializeServedType((await client.meta()).type), { mode: "edit" });
    const row = (await client.one("4500000001")) as Record<string, unknown>;
    const edited = { ...row, Country: "FR" };
    const { patch } = buildFormDiff(def, { value: row }, { value: edited });
    // The form carries the row's version token (atscript-ui 0.1.190 lifts a string token too).
    expect(patch).toEqual({ Country: "FR", $cas: { __etag: ETAG } });
    // A computed value sent anyway (the form shows it read-only) is dropped by the engine.
    const typed = { ...patch, CustomerName: "typed into a read-only field" };
    expect(await client.update({ OrderId: row.OrderId, ...typed } as never)).toEqual({
      matchedCount: 1,
      modifiedCount: 1,
    });
    // The token is the If-Match: no ETag pre-read.
    expect(net.calls.map((call) => call.method)).toEqual(["GET", "HEAD", "MERGE"]);
    expect(JSON.parse(net.calls[2]!.body!)).toEqual({ Country: "FR" });
    expect(net.calls[2]!.headers["if-match"]).toBe(ETAG);
  });

  it("gives the canonical form's error branches what they expect", async () => {
    const { client } = orders([
      json({ d: orderWire("4500000001") }),
      token("T"),
      odataError(400, "Invalid order", {
        details: [
          { code: "Z1", message: "Country is blocked", target: "Country", severity: "error" },
        ],
      }),
      // The form's save carries the row's token (atscript-ui lifts it into `$cas`): a 412, then
      // the entity read as moost-db reads it, with someone else's change.
      odataError(412, "Precondition failed"),
      json({ d: { ...orderWire("4500000001"), __metadata: { etag: 'W/"theirs"' } } }),
    ]);
    // canonical-form.vue `onSubmitFailed`
    const submit = async (patch: Record<string, unknown>) => {
      try {
        await client.update({ OrderId: "4500000001", ...patch });
        return "saved";
      } catch (e) {
        if (e instanceof VersionMismatchError) return "reload and rebase";
        if (e instanceof ClientError) {
          const mapped: Record<string, string> = {};
          for (const err of e.errors) mapped[err.path || "__form"] = err.message;
          return mapped;
        }
        throw e;
      }
    };
    expect(await submit({ Country: "XX" })).toEqual({ Country: "Country is blocked" });
    expect(await submit({ Country: "FR", $cas: { __etag: ETAG } })).toBe("reload and rebase");
  });
});
