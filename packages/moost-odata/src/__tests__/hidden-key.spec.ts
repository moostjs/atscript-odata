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
