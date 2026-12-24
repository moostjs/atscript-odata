import type { AtscriptDbReadable } from "@atscript/db";
import type { TDbControlsType } from "@atscript/moost-db";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import type { UniqueryControls, WithRelation } from "@uniqu/core";
import { Inherit } from "moost";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { propsOf } from "../../../odata/src/__tests__/view-type";
import { ODataReadableController } from "../index";
import {
  HOST,
  json,
  readableController,
  serve,
  served,
  stopServers,
  withoutInheritance,
  model,
} from "./helpers";

afterEach(stopServers);

const SHIPPER = { ShipperID: 77, CompanyName: "Speedy", Phone: "1" };
const ORDER = { OrderID: 10248, ShipVia: 77, ShipCity: "Reims" };

/**
 * The controller of `type` over a service that sends every row whole, the related ones too. The
 * fields of `hidden` are hidden by `hasField`, those of `sealed` are `@db.writeOnly`.
 */
async function hiding(version: "v2" | "v4", type: string, hidden: string[], sealed: string[]) {
  const v2 = version === "v2";
  const source = withoutInheritance(model(`northwind-${version}.xml`));
  const service = served(source, HOST, ({ path }) => {
    const row =
      type === "Order"
        ? { ...ORDER, Shipper: SHIPPER }
        : { ...SHIPPER, Orders: v2 ? { results: [ORDER] } : [ORDER] };
    if (/^\w+\(/.test(path)) return json(v2 ? { d: row } : row);
    return json(v2 ? { d: { results: [row], __count: "1" } } : { value: [row], "@odata.count": 1 });
  });
  for (const path of sealed) {
    const [related, field] = path.split(".") as [string, string];
    const { metadata } = propsOf(service.types[related]!).get(field)!;
    (metadata as Map<string, unknown>).set("db.writeOnly", true);
  }
  @Inherit()
  class Hiding extends ODataReadableController {
    protected override hasField(path: string): boolean {
      return !hidden.includes(path) && super.hasField(path);
    }
  }
  return serve((app) =>
    app.registerControllers(readableController(service.table(type), "rows", Hiding)),
  );
}

type Case = [entry: string, by: { hasField?: string[]; writeOnly?: string[] }, related: object];

const oneKey = { writeOnly: ["Shipper.ShipperID"] };
const manyKey = { writeOnly: ["Order.OrderID"] };
const foreignKey = { writeOnly: ["Order.ShipVia"] };
const { CompanyName, Phone } = SHIPPER;
const { OrderID, ShipVia, ShipCity } = ORDER;

const TO_ONE: Case[] = [
  ["Shipper($select=CompanyName)", { hasField: ["Shipper.ShipperID"] }, { CompanyName }],
  ["Shipper($select=CompanyName)", oneKey, { CompanyName }],
  ["Shipper($select=CompanyName,ShipperID)", oneKey, { CompanyName }],
  ["Shipper($select=-CompanyName)", oneKey, { Phone }],
  ["Shipper", oneKey, { CompanyName, Phone }],
];
const TO_MANY: Case[] = [
  ["Orders($select=ShipCity)", { hasField: ["Orders.OrderID", "Orders.ShipVia"] }, { ShipCity }],
  ["Orders($select=ShipCity)", manyKey, { ShipCity }],
  ["Orders($select=-ShipCity)", manyKey, { ShipVia }],
  ["Orders", manyKey, { ShipVia, ShipCity }],
  ["Orders($select=ShipCity)", foreignKey, { ShipCity }],
  ["Orders($select=-ShipCity)", foreignKey, { OrderID }],
  ["Orders", foreignKey, { OrderID, ShipCity }],
];

describe.each(["v4", "v2"] as const)("a key of a related row that is hidden (%s)", (version) => {
  it.each([...TO_ONE, ...TO_MANY])(
    "is not answered: %s, hidden by %j",
    async (entry, by, related) => {
      const many = entry.startsWith("Orders");
      const type = many ? "Shipper" : "Order";
      const [id, nav] = many ? [77, "Orders"] : [10248, "Shipper"];
      const server = await hiding(version, type, by.hasField ?? [], by.writeOnly ?? []);
      for (const read of ["query", "pages", `one/${id}`]) {
        const { status, body } = await server.get(`/rows/${read}?$with=${entry}`);
        const [row] = [body.data ?? body].flat();
        expect([read, status, row[nav]]).toEqual([read, 200, many ? [related] : related]);
      }
    },
  );
});

type Select = UniqueryControls["$select"];

/** What the caller may not see, by field name: `Order` has the second, `Shipper` the first. */
const hiddenFields = (): string[] => ["ShipperID", "ShipVia"];

/** The class of the server guide, "Hide a field from some users". */
@Inherit()
class SalesReads<T extends TAtscriptAnnotatedType> extends ODataReadableController<T> {
  protected override hasField(path: string): boolean {
    return super.hasField(path) && !hiddenFields().includes(path.split(".").at(-1)!);
  }

  protected override transformProjection(select?: Select): Select {
    return this.withoutHidden(select, this.readable);
  }

  protected override validateControls(controls: Record<string, unknown>, type: TDbControlsType) {
    const error = super.validateControls(controls, type);
    if (error) return error;
    this.hideInRelations(controls.$with, this.readable);
    return undefined;
  }

  private withoutHidden(select: Select, table: AtscriptDbReadable, at = ""): Select {
    if (Array.isArray(select) && select.length > 0) return select;
    const fields = table.fieldDescriptors.filter((field) => !field.ignored);
    const hidden = fields.filter((field) => !this.hasField(at + field.path));
    return { ...select, ...Object.fromEntries(hidden.map((field) => [field.path, 0])) } as Select;
  }

  private hideInRelations(relations: unknown, table: AtscriptDbReadable, at = ""): void {
    for (const relation of (relations ?? []) as WithRelation[]) {
      const target = table.relatedTable(relation.name) as AtscriptDbReadable | undefined;
      if (!target) continue;
      const path = `${at}${relation.name}.`;
      relation.controls ??= {};
      relation.controls.$select = this.withoutHidden(relation.controls.$select, target, path);
      this.hideInRelations(relation.controls.$with, target, path);
    }
  }
}

const seen = { OrderID, ShipCity };
const shipper = { CompanyName, Phone };
const READS: [type: "Order" | "Shipper", query: string, row: object][] = [
  ["Order", "", seen],
  ["Order", "$select=-ShipCity", { OrderID }],
  ["Order", "$with=Shipper", { ...seen, Shipper: shipper }],
  ["Order", "$with=Shipper($select=)", { ...seen, Shipper: shipper }],
  ["Order", "$with=Shipper($select=-Phone)", { ...seen, Shipper: { CompanyName } }],
  ["Order", "$with=Shipper($select=Phone)", { ...seen, Shipper: { Phone } }],
  ["Shipper", "$with=Orders", { ...SHIPPER, Orders: [seen] }],
  ["Shipper", "$with=Orders($select=-ShipCity)", { ...SHIPPER, Orders: [{ OrderID }] }],
  [
    "Shipper",
    "$with=Orders($with=Shipper)",
    { ...SHIPPER, Orders: [{ ...seen, Shipper: shipper }] },
  ],
  ["Shipper", "$with=Orders.Shipper", { ...SHIPPER, Orders: [{ ...seen, Shipper: shipper }] }],
];

describe.each(["v4", "v2"] as const)("a field the hooks hide in every row (%s)", (version) => {
  const v2 = version === "v2";
  const order = { ...ORDER, Shipper: SHIPPER };
  const rows = {
    Order: order,
    Shipper: { ...SHIPPER, Orders: v2 ? { results: [order] } : [order] },
  };

  it.each(READS)("is left out: %s?%s", async (type, query, row) => {
    const source = withoutInheritance(model(`northwind-${version}.xml`));
    const service = served(source, HOST, ({ path }) => {
      if (/^\w+\(/.test(path)) return json(v2 ? { d: rows[type] } : rows[type]);
      const value = [rows[type]];
      return json(v2 ? { d: { results: value, __count: "1" } } : { value, "@odata.count": 1 });
    });
    const controller = readableController(service.table(type), "rows", SalesReads);
    const server = await serve((app) => app.registerControllers(controller));
    const [id, named] =
      type === "Order"
        ? [ORDER.OrderID, "Shipper($select=ShipperID)"]
        : [SHIPPER.ShipperID, "Orders($select=ShipVia)"];
    for (const read of ["query?", "pages?", `one/${id}?`, `one?${type}ID=${id}&`]) {
      const { status, body } = await server.get(`/rows/${read}${query}`);
      expect([read, status, [body.data ?? body].flat()]).toEqual([read, 200, [row]]);
      const refused = await server.get(`/rows/${read}$with=${named}`);
      expect([read, refused.status]).toEqual([read, 400]);
    }
  });
});
