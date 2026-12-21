import { defineAnnotatedType, type TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { Inherit } from "moost";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { propsOf } from "../../../odata/src/__tests__/view-type";
import { ODataTableController } from "../index";
import {
  NORTHWIND,
  readableController,
  serve,
  served,
  stopServers,
  tableController,
  v2,
  v2One,
  type ODataRoute,
} from "./helpers";

afterEach(stopServers);

const SHIPPER = { ShipperID: 1, CompanyName: "Speedy", Phone: "555-0100", Undeclared: "x" };

const route: ODataRoute = ({ method, path }) => {
  if (method === "POST") return v2One(SHIPPER);
  if (path.startsWith("Shippers(")) return v2One(SHIPPER);
  if (path.startsWith("Shippers")) return v2([SHIPPER], { __count: "1" });
  return v2([{ OrderID: 1, ShipVia: 1, Shipper: SHIPPER, Undeclared: "x" }]);
};

const ignore = (type: TAtscriptAnnotatedType, field: string) =>
  (propsOf(type).get(field)!.metadata as Map<string, unknown>).set("db.ignore", true);

describe("a row a Moost server answers holds what its type declares", () => {
  it("through an external view with fewer fields, on /query, /pages and /one", async () => {
    const service = served("northwind-v2.xml", NORTHWIND, route);
    const props = propsOf(service.types.Shipper!);
    const names = defineAnnotatedType("object")
      .annotate("db.view" as never, "Shippers" as never)
      .prop("ShipperID", props.get("ShipperID")!)
      .prop("CompanyName", props.get("CompanyName")!)
      .id("ShipperNames").$type;
    const server = await serve((app) =>
      app.registerControllers(readableController(service.space.getView(names), "sap/Names")),
    );
    const row = { ShipperID: 1, CompanyName: "Speedy" };

    expect((await server.get("/sap/Names/query")).body).toEqual([row]);
    expect((await server.get("/sap/Names/pages")).body.data).toEqual([row]);
    expect((await server.get("/sap/Names/one/1")).body).toEqual(row);
    for (const path of service.net.paths()) {
      expect(path).toContain("$select=ShipperID,CompanyName");
    }
  });

  it("without an @db.ignore field: read, related, and returned by an insert", async () => {
    const service = served("northwind-v2.xml", NORTHWIND, route);
    ignore(service.types.Shipper!, "Phone");
    class Returning extends ODataTableController<any> {
      protected override returnRepresentation() {
        return true;
      }
    }
    Inherit()(Returning);
    const server = await serve((app) =>
      app.registerControllers(
        tableController(service.table("Shipper"), "sap/Shippers", Returning),
        readableController(service.table("Order"), "sap/Orders"),
      ),
    );
    const row = { ShipperID: 1, CompanyName: "Speedy" };

    expect((await server.get("/sap/Shippers/query")).body).toEqual([row]);
    expect((await server.get("/sap/Orders/query?$with=Shipper")).body).toEqual([
      { OrderID: 1, ShipVia: 1, Shipper: row },
    ]);
    const shippers = server.client("/sap/Shippers");
    const inserted = await shippers.insert({ CompanyName: "Speedy" } as never, {
      returning: true,
    });
    expect(inserted).toEqual({ insertedId: 1, row });
  });
});
