import { ClientError } from "@atscript/db-client";
import { ReadableController, type TDbControlsType } from "@atscript/moost-db";
import type { WithRelation } from "@uniqu/core";
import { Inherit } from "moost";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { ODataReadableController } from "../index";
import {
  FEATURES,
  GATEWAY,
  HOST,
  NORTHWIND,
  gatewayModel,
  json,
  model,
  readableController,
  rejection,
  serve,
  served,
  stopServers,
  tableController,
  text,
  v2,
  v2Error,
  v2One,
  withoutInheritance,
  type ODataRoute,
  type Server,
} from "./helpers";

afterEach(stopServers);

const ORDER = { OrderID: 10248, CustomerID: "VINET", EmployeeID: 5, ShipCountry: "France" };
const CUSTOMER = { CustomerID: "VINET", CompanyName: "Vins et alcools Chevalier" };
const DETAIL = { OrderID: 10248, ProductID: 11, UnitPrice: "14.0000", Quantity: 12 };

const northwindRoute: ODataRoute = (call) => {
  const { path } = call;
  if (path.startsWith("Orders/$count")) return text("830");
  if (path === "Orders(OrderID=10248)") return v2One(ORDER);
  if (path.startsWith("Orders(")) return v2Error(404, "", "Resource not found for segment 'Order'");
  if (path.startsWith("Orders")) {
    return v2([ORDER], path.includes("$inlinecount=allpages") ? { __count: "830" } : {});
  }
  if (path === "Order_Details(OrderID=10248,ProductID=11)") return v2One(DETAIL);
  if (path.startsWith("Order_Details")) return v2([DETAIL]);
  if (path.startsWith("Customers")) return v2([CUSTOMER]);
  return v2([]);
};

/** Northwind v2 with the controllers an application declares for the sets these tests read. */
async function northwind(route: ODataRoute = northwindRoute) {
  const service = served("northwind-v2.xml", NORTHWIND, route);
  const server: Server = await serve((app) =>
    app.registerControllers(
      tableController(service.table("Order"), "sap/Orders"),
      readableController(service.table("Customer"), "sap/Customers"),
      readableController(service.table("Order_Detail"), "sap/Order_Details"),
      readableController(service.table("Invoice"), "sap/Invoices"),
    ),
  );
  return { ...service, server };
}

describe("reads through the REST controllers", () => {
  it("serves each declared controller at its path, and nothing else", async () => {
    const { server } = await northwind();

    for (const set of ["Orders", "Customers", "Order_Details", "Invoices"]) {
      expect((await server.get(`/sap/${set}/meta`)).status, set).toBe(200);
    }
    expect((await server.get("/sap/Shippers/meta")).status).toBe(404);
    expect((await server.get("/sap/Nothing/meta")).status).toBe(404);
  });

  // A /query without $limit is read with moost-db's default limit of 1000 rows.
  it("answers /query with the rows the service returns for the translated request", async () => {
    const { server, net } = await northwind();

    const rows = await server.client("/sap/Orders").query({
      filter: { ShipCountry: "France", EmployeeID: { $gte: 5 } },
      controls: { $sort: { OrderID: -1 }, $select: ["OrderID", "CustomerID"], $limit: 20 },
    } as never);

    expect(rows).toEqual([{ OrderID: 10248, CustomerID: "VINET" }]);
    expect(net.paths()).toEqual([
      "Orders?$top=20&$filter=(ShipCountry eq 'France' and EmployeeID ge 5)" +
        "&$select=OrderID,CustomerID&$orderby=OrderID desc",
    ]);
  });

  it("takes the URL query syntax of moost-db from a plain request", async () => {
    const { server, net } = await northwind();

    const answer = await server.get(
      "/sap/Orders/query?ShipCountry=France&EmployeeID>=5&$sort=-OrderID&$limit=2&$skip=4",
    );

    expect(answer.status).toBe(200);
    expect(answer.body).toEqual([ORDER]);
    expect(net.paths()).toEqual([
      "Orders?$top=2&$skip=4&$filter=(ShipCountry eq 'France' and EmployeeID ge 5)" +
        "&$orderby=OrderID desc",
    ]);
  });

  it("translates the filter operators OData has", async () => {
    const { server, net } = await northwind();
    const orders = server.client("/sap/Orders");

    await orders.query({ filter: { CustomerID: { $in: ["VINET", "TOMSP"] } } } as never);
    await orders.query({ filter: { ShipName: { $regex: "^Vins" } } } as never);
    await orders.query({
      filter: { $or: [{ ShipCountry: "France" }, { EmployeeID: { $ne: 5 } }] },
    } as never);

    expect(net.paths()).toEqual([
      "Orders?$top=1000&$filter=(CustomerID eq 'VINET' or CustomerID eq 'TOMSP')",
      "Orders?$top=1000&$filter=startswith(ShipName,'Vins')",
      "Orders?$top=1000&$filter=(ShipCountry eq 'France' or EmployeeID ne 5)",
    ]);
  });

  it("answers /pages from one request with the inline count", async () => {
    const { server, net } = await northwind();

    const page = await server
      .client("/sap/Orders")
      .pages(
        { filter: { ShipCountry: "France" }, controls: { $sort: { OrderID: 1 } } } as never,
        3,
        10,
      );

    expect(page).toEqual({ data: [ORDER], page: 3, itemsPerPage: 10, pages: 83, count: 830 });
    expect(net.paths()).toEqual([
      "Orders?$top=10&$skip=20&$filter=ShipCountry eq 'France'&$orderby=OrderID asc" +
        "&$inlinecount=allpages",
    ]);
  });

  it("orders /pages by the key when the request names no order", async () => {
    const { server, net } = await northwind();

    const answer = await server.get("/sap/Orders/pages?$page=1&$size=5");

    expect(answer.body).toMatchObject({ page: 1, itemsPerPage: 5, count: 830, pages: 166 });
    expect(net.paths()).toEqual(["Orders?$top=5&$orderby=OrderID asc&$inlinecount=allpages"]);
  });

  it("counts through /$count", async () => {
    const { server, net } = await northwind();

    expect(await server.client("/sap/Orders").count({ filter: { ShipCountry: "France" } })).toBe(
      830,
    );
    expect(net.paths()).toEqual(["Orders/$count?$filter=ShipCountry eq 'France'"]);
  });

  it("reads /one/:id by key, and answers 404 for an entity the service does not have", async () => {
    const { server, net } = await northwind();
    const orders = server.client("/sap/Orders");

    expect(await orders.one(10248 as never)).toEqual(ORDER);
    expect(await orders.one(1 as never)).toBeNull();
    const missing = await server.get("/sap/Orders/one/1");

    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
    expect(net.paths()).toEqual([
      "Orders(OrderID=10248)",
      "Orders(OrderID=1)",
      "Orders(OrderID=1)",
    ]);
  });

  it("reads an entity with a composite key by /one?key=value", async () => {
    const { server, net } = await northwind();

    const row = await server
      .client("/sap/Order_Details")
      .one({ OrderID: 10248, ProductID: 11 } as never);
    const plain = await server.get("/sap/Order_Details/one?OrderID=10248&ProductID=11");

    expect(row).toEqual(DETAIL);
    expect(plain.body).toEqual(DETAIL);
    expect(net.paths()).toEqual([
      "Order_Details(OrderID=10248,ProductID=11)",
      "Order_Details(OrderID=10248,ProductID=11)",
    ]);
  });

  it("reads the relations of $with in the request of the rows, as $expand", async () => {
    const { server, net } = await northwind(() =>
      v2([{ ...ORDER, Customer: CUSTOMER, Order_Details: { results: [DETAIL] } }]),
    );

    const rows = await server.client("/sap/Orders").query({
      filter: { ShipCountry: "France" },
      controls: { $with: [{ name: "Customer" }, { name: "Order_Details" }] },
    } as never);

    expect(rows).toEqual([{ ...ORDER, Customer: CUSTOMER, Order_Details: [DETAIL] }]);
    expect(net.paths()).toEqual([
      "Orders?$top=1000&$filter=ShipCountry eq 'France'&$expand=Customer,Order_Details",
    ]);
  });

  it("reads a relation of a single entity in its key read", async () => {
    const { server, net } = await northwind(() => v2One({ ...ORDER, Customer: CUSTOMER }));

    const answer = await server.get("/sap/Orders/one/10248?$with=Customer");

    expect(answer.body).toEqual({ ...ORDER, Customer: CUSTOMER });
    expect(net.paths()).toEqual(["Orders(OrderID=10248)?$expand=Customer"]);
  });

  it("answers a filter of a relation, which OData v2 cannot expand, with 400 NOT_SUPPORTED", async () => {
    const { server, net } = await northwind();

    const answer = await server.get("/sap/Orders/query?$with=Order_Details(Quantity=12)");

    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject({
      statusCode: 400,
      code: "NOT_SUPPORTED",
      errors: [{ path: "Order_Details", code: "NOT_SUPPORTED" }],
    });
    expect(net.paths()).toEqual([]);
  });

  it("asks the related set for the scope a controller conjoins into a to-one $with entry", async () => {
    // A controller that lets a caller see only some customers scopes the relation in
    // `validateControls`, as moost-db documents for relations loaded through `$with`.
    const ID = "11111111-1111-1111-1111-111111111111";
    const service = served(
      withoutInheritance(model("v4-features-synthetic.xml")),
      FEATURES,
      (call) =>
        json(
          call.path.startsWith("Customers")
            ? { value: [{ id: ID }] }
            : { id: ID, number: "1", customer: { id: ID, name: "Acme" } },
        ),
    );
    @ReadableController(service.table("Order"), "sap/Orders")
    class ScopedOrders extends ODataReadableController {
      protected override validateControls(controls: Record<string, unknown>, type: never) {
        const error = super.validateControls(controls, type);
        if (error) return error;
        for (const entry of (controls.$with ?? []) as WithRelation[]) {
          if (entry.name !== "customer") continue;
          entry.filter = entry.filter
            ? { $and: [{ name: "Acme" }, entry.filter] }
            : { name: "Acme" };
          entry.controls = { ...entry.controls, $select: ["name"] };
        }
        return undefined;
      }
    }
    const server = await serve((app) => app.registerControllers(ScopedOrders));

    const answer = await server.get(`/sap/Orders/one/${ID}?$with=customer`);

    expect(answer.body).toMatchObject({ number: "1", customer: { name: "Acme" } });
    expect(service.net.paths()).toEqual([
      `Orders(id=${ID})?$expand=customer($select=name,id)`,
      `Customers?$filter=(name eq 'Acme' and id eq ${ID})&$select=id`,
    ]);
  });

  it("sends the scope of the documented base class with every relation, nested and dotted ones too", async () => {
    // "Your own base class" of docs/guide/server.md.
    const currentOrder = 10248;
    function scopeRelations(relations: unknown): void {
      for (const relation of (relations ?? []) as WithRelation[]) {
        const scope = { OrderID: currentOrder };
        relation.filter = relation.filter ? { $and: [scope, relation.filter] } : scope;
        scopeRelations(relation.controls?.$with);
      }
    }
    @Inherit()
    class SalesTable extends ODataReadableController<any> {
      protected override validateControls(
        controls: Record<string, unknown>,
        type: TDbControlsType,
      ) {
        const error = super.validateControls(controls, type);
        if (error) return error;
        scopeRelations(controls.$with);
        return undefined;
      }
    }
    const service = served("northwind-v4.xml", HOST, (call) =>
      json(call.path.startsWith("Orders(") ? { OrderID: 10248 } : { value: [], "@odata.count": 0 }),
    );
    const server = await serve((app) =>
      app.registerControllers(
        readableController(service.table("Order"), "sap/Orders", SalesTable),
        readableController(service.table("Order_Detail"), "sap/Details", SalesTable),
      ),
    );

    await server.get("/sap/Details/query?$with=Order($with=Order_Details(Quantity>5))");
    await server.get("/sap/Details/pages?$with=Order.Order_Details");
    await server.get("/sap/Orders/one/10248?$with=Order_Details.Order.Order_Details");

    const scope = "$filter=OrderID eq 10248";
    expect(service.net.paths().map((path) => /\$expand=(.*)$/.exec(path)?.[1])).toEqual([
      // The scope of a to-one relation is asked of its set, once there are related rows.
      `Order($expand=Order_Details($filter=(OrderID eq 10248 and Quantity gt 5)))`,
      `Order($expand=Order_Details(${scope}))`,
      `Order_Details(${scope};$expand=Order($expand=Order_Details(${scope})))`,
    ]);
  });

  it("sends a list of values in the filter of a $with entry with the expansion", async () => {
    const service = served("northwind-v4.xml", HOST, () => json({ value: [] }));
    const server = await serve((app) =>
      app.registerControllers(readableController(service.table("Order"), "sap/Orders")),
    );
    const { status } = await server.get("/sap/Orders/query?$with=Order_Details(Quantity{12,15})");
    expect(status).toBe(200);
    expect(service.net.paths()[0]).toContain(
      "$expand=Order_Details($filter=(Quantity eq 12 or Quantity eq 15))",
    );
  });

  it("takes a $with of at most four levels from a request; the browser client has no such limit", async () => {
    const service = served("northwind-v4.xml", HOST, () => json({ value: [] }));
    const server = await serve((app) =>
      app.registerControllers(readableController(service.table("Order_Detail"), "sap/Details")),
    );

    const four = "Order.Order_Details.Order.Order_Details";
    expect((await server.get(`/sap/Details/query?$with=${four}`)).status).toBe(200);
    expect(service.net.paths()).toHaveLength(1);

    const five = await server.get(`/sap/Details/query?$with=${four}.Order`);
    expect(five.status).toBe(400);
    expect(five.body).toMatchObject({ code: "INVALID_QUERY", errors: [{ path: "$with" }] });
    expect(service.net.paths()).toHaveLength(1);
  });

  it("refuses a scoped relation OData v2 cannot filter instead of reading it unscoped", async () => {
    const service = served("northwind-v2.xml", NORTHWIND, northwindRoute);
    @ReadableController(service.table("Order"), "sap/Orders")
    class ScopedOrders extends ODataReadableController {
      protected override validateControls(controls: Record<string, unknown>, type: never) {
        for (const entry of (controls.$with ?? []) as WithRelation[]) {
          entry.filter = { Discount: 0 };
        }
        return super.validateControls(controls, type);
      }
    }
    const server = await serve((app) => app.registerControllers(ScopedOrders));

    const answer = await server.get("/sap/Orders/query?$with=Order_Details");

    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject({ code: "NOT_SUPPORTED" });
    expect(service.net.paths()).toEqual([]);
  });

  it("serves a navigation without a foreign key (@db.rel.store) through $with and /meta", async () => {
    // Northwind v4 declares no referential constraint: Customers/Orders is correlated by the
    // service, and a controller's scope of the relation goes with the expansion.
    const NORTHWIND_V4 = `${HOST}/V4/Northwind.svc`;
    const service = served("northwind-v4.xml", NORTHWIND_V4, () =>
      json({
        value: [{ CustomerID: "ALFKI", Orders: [{ OrderID: 10643, ShipCountry: "Germany" }] }],
      }),
    );
    @ReadableController(service.table("Customer"), "sap/Customers")
    class ScopedCustomers extends ODataReadableController {
      protected override validateControls(controls: Record<string, unknown>, type: never) {
        for (const entry of (controls.$with ?? []) as WithRelation[]) {
          if (entry.name === "Orders") entry.filter = { ShipCountry: "Germany" };
        }
        return super.validateControls(controls, type);
      }
    }
    const server = await serve((app) =>
      app.registerControllers(
        ScopedCustomers,
        readableController(service.table("Order"), "sap/Orders"),
      ),
    );

    const answer = await server.get(
      "/sap/Customers/query?$select=CustomerID&$with=Orders($select=ShipCountry)",
    );
    const meta = await server.client("/sap/Customers").meta();

    // The related rows are cut back to their selection.
    expect(answer.body).toEqual([{ CustomerID: "ALFKI", Orders: [{ ShipCountry: "Germany" }] }]);
    expect(service.net.paths()).toEqual([
      "Customers?$top=1000&$select=CustomerID&$expand=Orders($filter=ShipCountry eq 'Germany';$select=ShipCountry,OrderID)",
    ]);
    expect(meta.relations).toEqual([
      { name: "Orders", direction: "store", isArray: true },
      { name: "CustomerDemographics", direction: "store", isArray: true },
    ]);
  });

  it("answers a relation a controller scopes to no values as empty, not as a failed read", async () => {
    // A caller allowed no employees: the scope of the relation is an empty `$in`, which can never
    // match. The rows come back with the relation empty; the service is not asked for it.
    const NORTHWIND_V4 = `${HOST}/V4/Northwind.svc`;
    const service = served("northwind-v4.xml", NORTHWIND_V4, () =>
      json({ value: [{ CustomerID: "ALFKI" }, { CustomerID: "ANATR" }] }),
    );
    @ReadableController(service.table("Customer"), "sap/Customers")
    class ScopedCustomers extends ODataReadableController {
      protected override validateControls(controls: Record<string, unknown>, type: never) {
        for (const entry of (controls.$with ?? []) as WithRelation[]) {
          if (entry.name === "Orders") entry.filter = { EmployeeID: { $in: [] } };
        }
        return super.validateControls(controls, type);
      }
    }
    const server = await serve((app) =>
      app.registerControllers(
        ScopedCustomers,
        readableController(service.table("Order"), "sap/Orders"),
      ),
    );

    const answer = await server.get("/sap/Customers/query?$select=CustomerID&$with=Orders");

    expect(answer.status).toBe(200);
    expect(answer.body).toEqual([
      { CustomerID: "ALFKI", Orders: [] },
      { CustomerID: "ANATR", Orders: [] },
    ]);
    expect(service.net.paths()).toEqual(["Customers?$top=1000&$select=CustomerID"]);
  });

  it("searches an entity set that has free-text search, as a value help does", async () => {
    const service = served(gatewayModel(), GATEWAY, () =>
      v2([{ CustomerId: "C1", CustomerName: "Acme" }]),
    );
    const server = await serve((app) =>
      app.registerControllers(readableController(service.table("Customer"), "sap/CustomerSet")),
    );

    const rows = await server.client("/sap/CustomerSet").query({
      controls: {
        $search: "ac",
        $limit: 20,
        $select: ["CustomerId", "CustomerName"],
        $sort: { CustomerId: 1 },
      },
    } as never);

    expect(rows).toEqual([{ CustomerId: "C1", CustomerName: "Acme" }]);
    expect(service.net.paths()).toEqual([
      "CustomerSet?$top=20&$select=CustomerId,CustomerName&search=ac&$orderby=CustomerId asc",
    ]);
  });

  it("pages an entity set that cannot count by the rows known, and refuses its $count", async () => {
    const rows = ["C1", "C2", "C3"].map((CustomerId) => ({ CustomerId }));
    const service = served(gatewayModel(), GATEWAY, (call) =>
      v2(decodeURIComponent(call.url).includes("$skip=2") ? rows.slice(2) : rows),
    );
    const server = await serve((app) =>
      app.registerControllers(readableController(service.table("Customer"), "sap/CustomerSet")),
    );
    const get = (query: string) => server.get(`/sap/CustomerSet/${query}`);

    expect((await get("pages?$size=2")).body).toEqual({
      data: rows.slice(0, 2),
      page: 1,
      itemsPerPage: 2,
      pages: 2,
      count: 3,
    });
    expect((await get("pages?$page=2&$size=2")).body).toMatchObject({ pages: 2, count: 3 });
    expect((await get("pages?$size=2&$search=ac")).body).toMatchObject({ pages: 2, count: 3 });
    expect(service.net.paths()).toHaveLength(3);
    for (const query of ["query?$count", "query?$search=ac&$count"]) {
      expect((await get(query)).body).toMatchObject({
        statusCode: 400,
        errors: [{ code: "NOT_COUNTABLE" }],
      });
    }
    expect(service.net.paths()).toHaveLength(3);
  });

  it("refuses a search on an entity set without one, instead of answering unsearched rows", async () => {
    const { server, net } = await northwind();

    const error = await rejection(() =>
      server.client("/sap/Orders").query({ controls: { $search: "vin" } } as never),
    );
    const page = await server.get("/sap/Orders/pages?$search=vin");
    const count = await server.get("/sap/Orders/query?$search=vin&$count");

    expect(error).toBeInstanceOf(ClientError);
    expect((error as ClientError).status).toBe(400);
    expect((error as ClientError).body).toMatchObject({
      statusCode: 400,
      code: "INVALID_QUERY",
      message: '"Orders" has no free-text search',
      errors: [{ path: "$search", code: "INVALID_QUERY" }],
    });
    expect(page.status).toBe(400);
    expect(count.status).toBe(400);
    expect(net.calls).toHaveLength(0);
  });

  it("refuses what the service metadata forbids with moost-db's 400 envelope", async () => {
    const service = served(gatewayModel(), GATEWAY, () => v2([]));
    const server = await serve((app) =>
      app.registerControllers(
        tableController(service.table("Order"), "sap/OrderSet"),
        readableController(service.table("Customer"), "sap/CustomerSet"),
      ),
    );

    const sorted = await server.get("/sap/OrderSet/query?CustomerId=C1&$sort=CustomerName");

    expect(sorted.status).toBe(400);
    expect(sorted.body).toMatchObject({
      statusCode: 400,
      code: "FIELD_NOT_PERMITTED",
      errors: [{ path: "CustomerName", code: "FIELD_NOT_PERMITTED" }],
    });
    expect(service.net.calls).toHaveLength(0);
  });

  it("sends a read without the filter the service declares mandatory", async () => {
    // OrderSet declares sap:requires-filter: advisory, the service decides (a 400 is below).
    const service = served(gatewayModel(), GATEWAY, () => v2([]));
    const server = await serve((app) =>
      app.registerControllers(tableController(service.table("Order"), "sap/OrderSet")),
    );

    const unfiltered = await server.get("/sap/OrderSet/query");

    expect(unfiltered.status).toBe(200);
    expect(unfiltered.body).toEqual([]);
    expect(service.net.calls).toHaveLength(1);
  });

  it("answers a request the service calls malformed with 400 and its message", async () => {
    const { server } = await northwind(() =>
      v2Error(400, "/IWBEP/CM_MGW_RT/017", "Property 'ShipCountry' is invalid"),
    );

    const answer = await server.get("/sap/Orders/query?ShipCountry=France");

    expect(answer.status).toBe(400);
    // The message names no field: it is the answer's message, and an entry at "" for the
    // service's code (an SAP message id), the rule both hosts follow.
    expect(answer.body).toMatchObject({
      statusCode: 400,
      code: "INVALID_QUERY",
      message: "Property 'ShipCountry' is invalid",
      errors: [
        {
          path: "",
          message: "Property 'ShipCountry' is invalid",
          code: "/IWBEP/CM_MGW_RT/017",
        },
      ],
    });
  });
});
