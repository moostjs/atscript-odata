import { defineAnnotatedType, type TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { Inherit } from "moost";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { propsOf } from "../../../odata/src/__tests__/view-type";
import { ODataTableController } from "../index";
import {
  HOST,
  json,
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

/** A person whose address holds two members no answer may show. */
const person = (UserName: string) => ({
  UserName,
  AddressInfo: [
    {
      Address: "SECRET-1",
      City: { Name: "Boise", CountryRegion: "SECRET-2", Region: "ID" },
    },
  ],
});

describe("a member inside a collection of complex values", () => {
  const TRIPPIN = `${HOST}/trippin`;
  /** The routes over People, with the street and the country of an address annotated. */
  async function people(annotation: string) {
    const row = () => ({ ...person("r"), Friends: [person("f")] });
    const service = served("TripPinRESTierService.xml", TRIPPIN, ({ path }) =>
      path.startsWith("People(") ? json(row()) : json({ value: [row()], "@odata.count": 1 }),
    );
    const { type } = propsOf(service.types.Person!).get("AddressInfo")!;
    const address = propsOf((type as { of: TAtscriptAnnotatedType }).of);
    const country = propsOf(address.get("City")!).get("CountryRegion")!;
    for (const node of [address.get("Address")!, country]) {
      (node.metadata as Map<string, unknown>).set(annotation, true);
    }
    const server = await serve((app) =>
      app.registerControllers(readableController(service.table("Person"), "p")),
    );
    return { server, service };
  }

  // A write-only member seals the whole collection over HTTP, as in every readable of Atscript DB.
  it.each([
    ["db.writeOnly", undefined],
    ["db.ignore", [{ City: { Name: "Boise", Region: "ID" } }]],
  ])("marked @%s reaches no answer", async (annotation, AddressInfo) => {
    const { server, service } = await people(annotation);

    for (const query of [
      "",
      "$select=AddressInfo",
      "$select=UserName",
      "$select=UserName,AddressInfo",
      "$select=-FirstName",
      "$with=Friends",
      "$with=Friends($select=AddressInfo)",
      "$select=UserName&$with=Friends($select=-FirstName)",
    ]) {
      for (const route of ["query", "pages", "one/r"]) {
        const { status, body } = await server.get(`/p/${route}?${query}`);
        expect([route, query, status]).toEqual([route, query, 200]);
        expect(JSON.stringify(body)).not.toContain("SECRET");
        const row = route === "query" ? body[0] : route === "pages" ? body.data[0] : body;
        expect(row.AddressInfo).toEqual(
          query.startsWith("$select=UserName") && !query.includes("AddressInfo")
            ? undefined
            : AddressInfo,
        );
        if (query.includes("$with")) expect(row.Friends[0].AddressInfo).toEqual(AddressInfo);
      }
    }
    // The service sends a collection as a whole only: no path into it is asked for.
    for (const path of service.net.paths()) expect(path).not.toContain("AddressInfo/");
  });
});
