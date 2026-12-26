import { ClientError } from "@atscript/db-client";
import {
  AsDbController,
  AsDbReadableController,
  ReadableController,
  TableController,
} from "@atscript/moost-db";
import { HttpError } from "@moostjs/event-http";
import { defineInterceptor, Inherit, Intercept, Moost } from "moost";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { propsOf } from "../../../odata/src/__tests__/view-type";
import {
  ODataReadableController,
  ODataTableController,
  bearerAuth,
  callTimeout,
  combineAuth,
  type ODataAuth,
} from "../index";
import {
  GATEWAY,
  HOST,
  NORTHWIND,
  ORDERS,
  gatewayModel,
  json,
  readableController,
  rejection,
  serve,
  served,
  stopServers,
  tableController,
  v2,
  v2Error,
  valueHelpModel,
  type ODataRoute,
} from "./helpers";

afterEach(stopServers);

const HTTP_PATH = "db.http.path" as never;

/** The synthetic Gateway service: OrderSet takes creates and updates, the others no write. */
function gateway(route: ODataRoute = () => v2([])) {
  return served(gatewayModel(), GATEWAY, route);
}

/** The Gateway service under `sap/`, each set by the controller an application declares for it. */
async function gatewayServer(
  setup?: (app: Moost, service: ReturnType<typeof gateway>) => void,
  options: { omit?: string[]; globalPrefix?: string } = {},
) {
  const service = gateway();
  const declared = [
    tableController(service.tableOf("OrderSet"), "sap/OrderSet"),
    readableController(service.tableOf("OrderItemSet"), "sap/OrderItemSet"),
    readableController(service.tableOf("CustomerSet"), "sap/CustomerSet"),
  ];
  const sets = ["OrderSet", "OrderItemSet", "CustomerSet"];
  const server = await serve(
    (app) => {
      setup?.(app, service);
      app.registerControllers(
        ...declared.filter((_, index) => !options.omit?.includes(sets[index]!)),
      );
    },
    options.globalPrefix ? { globalPrefix: options.globalPrefix } : {},
  );
  return { ...service, server };
}

describe("controller base classes", () => {
  // One base class for the entity sets of a service, as the README shows it: Moost hands the
  // routes and the injection down only through classes marked `@Inherit()`.
  @Inherit()
  class Audited extends ODataReadableController {
    protected override transformFilter(filter: any): any {
      return { ...filter, Country: "DE" };
    }
  }

  it("serves an entity set with the hooks of a per-service base class", async () => {
    const service = gateway();
    const server = await serve((app) =>
      app.registerControllers(
        readableController(service.tableOf("CustomerSet"), "sap/CustomerSet", Audited),
      ),
    );

    await server.get("/sap/CustomerSet/query?$limit=5");

    expect(service.net.paths()).toEqual(["CustomerSet?$top=5&$filter=Country eq 'DE'"]);
  });

  it("keeps the routes and the injection through several marked classes", async () => {
    @Inherit()
    class Regional extends Audited {
      protected override transformFilter(filter: any): any {
        return { ...super.transformFilter(filter), City: "Berlin" };
      }
    }
    const service = gateway();
    const server = await serve((app) =>
      app.registerControllers(
        readableController(service.tableOf("CustomerSet"), "sap/CustomerSet", Regional),
      ),
    );

    const answer = await server.get("/sap/CustomerSet/query?$limit=5");

    expect(answer.status).toBe(200);
    expect(service.net.paths()).toEqual([
      "CustomerSet?$top=5&$filter=(Country eq 'DE' and City eq 'Berlin')",
    ]);
  });

  it("takes a controller with a constructor of its own", async () => {
    const service = gateway();
    const table = service.tableOf("CustomerSet");

    const created: Moost[] = [];

    @ReadableController(table, "sap/CustomerSet")
    class Customers extends ODataReadableController {
      constructor(app: Moost) {
        super(app);
        created.push(app);
      }
    }
    const server = await serve((app) => app.registerControllers(Customers));

    expect((await server.get("/sap/CustomerSet/query?$limit=1")).status).toBe(200);
    expect(created).toEqual([server.app]);
  });

  it("drops a search term on moost-db's own readable controller, as moost-db does", async () => {
    const service = served("northwind-v2.xml", NORTHWIND, () => v2([{ OrderID: 1 }]));

    @ReadableController(service.table("Order"), "Orders")
    class Orders extends AsDbReadableController {}
    const server = await serve((app) => app.registerControllers(Orders));

    const answer = await server.get("/Orders/query?$search=vin&$limit=5");

    expect(answer.status).toBe(200);
    expect(service.net.paths()).toEqual(["Orders?$top=5"]);
  });
});

describe("failures of the service under the OData controllers", () => {
  const failing = () => gateway(() => v2Error(503, "", "Maintenance"));

  // moost-db answers the adapter's STORE_FAILED itself (moost-odata's interceptor before 0.1.197).
  it("are moost-db's own answers: an interceptor of the application that answers first wins", async () => {
    const plain = failing();
    const own = failing();
    const teapot = defineInterceptor({
      error(_error, reply) {
        reply(new HttpError(418, "I'm a teapot"));
      },
    });
    const server = await serve((app) => {
      const controller = readableController(own.tableOf("CustomerSet"), "b/CustomerSet");
      Intercept(teapot)(controller);
      app.registerControllers(
        readableController(plain.tableOf("CustomerSet"), "a/CustomerSet"),
        controller,
      );
    });

    const mapped = await server.get("/a/CustomerSet/query");

    expect(mapped.status).toBe(502);
    expect(mapped.body).toMatchObject({ code: "STORE_FAILED" });
    expect((await server.get("/b/CustomerSet/query")).status).toBe(418);
  });

  it("answers a refusal of the server's credentials with 502, whatever its init", async () => {
    const refusing = (init: ODataAuth) =>
      served("northwind-v2.xml", NORTHWIND, () => v2Error(401, "", "Logon failed"), { init });
    const combined = refusing(combineAuth(bearerAuth("tok"), callTimeout(5000)));
    const own = refusing(() => ({ headers: { Authorization: "Bearer mine" } }));
    const server = await serve((app) =>
      app.registerControllers(
        readableController(combined.table("Order"), "combined/Orders"),
        readableController(own.table("Order"), "own/Orders"),
      ),
    );

    const first = await server.get("/combined/Orders/query", { authorization: "Bearer anna" });
    const second = await server.get("/own/Orders/query");

    expect(first).toMatchObject({ status: 502, body: { code: "STORE_FAILED" } });
    expect(second).toMatchObject({ status: 502, body: { code: "STORE_FAILED" } });
  });
});

describe("value help from a value-help service (Common.ValueListReferences)", () => {
  const COUNTRY_ROOT = `${HOST}/sap/opu/odata4/sap/zdemo_vh_orders/srvd_f4/sap/zdemo_country_vh/0001;ps='srvd-zdemo_vh_orders-0001';va='com.sap.gateway.srvd.zdemo_vh_orders.v0001.et-zdemo_order.country'`;

  it("is served by a declared controller of its set, which reads it at the service's root", async () => {
    const service = served(valueHelpModel(), ORDERS, () =>
      json({ value: [{ Country: "DE", CountryName: "Germany" }] }),
    );
    const server = await serve((app) =>
      app.registerControllers(
        readableController(service.table("OrderType"), "orders/Orders"),
        readableController(service.table("ZDEMO_COUNTRY_VHType"), "orders/vh/countries"),
      ),
    );

    const props = (await server.get("/orders/Orders/meta")).body.type.type.props;
    // Both properties that reference the value-help service bind its one set.
    for (const name of ["Country", "ShipCountry"]) {
      expect(props[name].metadata["ui.valueHelp"].target.metadata[HTTP_PATH], name).toBe(
        "/orders/vh/countries",
      );
    }
    // A value-help set no controller serves gets no URL.
    expect(props.CustomerId.metadata["ui.valueHelp"].target.metadata[HTTP_PATH]).toBeUndefined();

    const rows = await server
      .client("/orders/vh/countries")
      .query({ controls: { $limit: 20 } } as never);
    expect(rows).toEqual([{ Country: "DE", CountryName: "Germany" }]);
    expect(service.net.calls.map((call) => decodeURIComponent(call.url))).toEqual([
      `${COUNTRY_ROOT}/ZDEMO_COUNTRY_VH?$top=20`,
    ]);
    expect(server.logs).toEqual([]);
  });
});

describe("value help over the declared controllers", () => {
  it("stamps the controller URL of every served entity set on its type", async () => {
    const { types, server } = await gatewayServer();

    expect(types.Order!.metadata.get(HTTP_PATH)).toBe("/sap/OrderSet");
    expect(types.OrderItem!.metadata.get(HTTP_PATH)).toBe("/sap/OrderItemSet");
    expect(types.Customer!.metadata.get(HTTP_PATH)).toBe("/sap/CustomerSet");
    expect(server.logs).toEqual([]);
  });

  it("serves the target URL of a foreign key and of a @ui.valueHelp binding in /meta", async () => {
    const { server } = await gatewayServer();

    const orders = (await server.get("/sap/OrderSet/meta")).body;
    const items = (await server.get("/sap/OrderItemSet/meta")).body;

    // What atscript-ui reads: the binding's shallow target, and the type a foreign key refers to.
    expect(orders.type.metadata[HTTP_PATH]).toBe("/sap/OrderSet");
    expect(orders.type.type.props.CustomerId.metadata["ui.valueHelp"]).toEqual({
      target: {
        id: "Customer",
        metadata: {
          "meta.label": "Customer",
          "db.http.path": "/sap/CustomerSet",
        },
      },
      field: "CustomerId",
    });
    const orderId = items.type.type.props.OrderId;
    expect(orderId.metadata["db.rel.FK"]).toBe(true);
    expect(orderId.ref.field).toBe("OrderId");
    expect(orderId.ref.type.metadata[HTTP_PATH]).toBe("/sap/OrderSet");
  });

  it("answers the reads a value help makes at the stamped URL", async () => {
    const service = gateway(() => v2([{ CustomerId: "C1", CustomerName: "Acme" }]));
    const server = await serve((app) =>
      app.registerControllers(
        tableController(service.tableOf("OrderSet"), "sap/OrderSet"),
        readableController(service.tableOf("CustomerSet"), "sap/CustomerSet"),
      ),
    );
    const url = (await server.get("/sap/OrderSet/meta")).body.type.type.props.CustomerId.metadata[
      "ui.valueHelp"
    ].target.metadata["db.http.path"];

    const target = server.client(url);
    const meta = await target.meta();
    const rows = await target.query({
      filter: { CustomerId: { $regex: "^C" } },
      controls: { $limit: 20, $sort: { CustomerId: 1 } },
    } as never);

    expect(meta.primaryKeys).toEqual(["CustomerId"]);
    expect(meta.searchable).toBe(true);
    expect(rows).toEqual([{ CustomerId: "C1", CustomerName: "Acme" }]);
    expect(service.net.paths()).toEqual([
      "CustomerSet?$top=20&$filter=startswith(CustomerId,'C')&$orderby=CustomerId asc",
    ]);
  });

  it("includes the global prefix of the application in the URL", async () => {
    const { types, server } = await gatewayServer(undefined, { globalPrefix: "api/v1" });

    const meta = (await server.get("/api/v1/sap/OrderSet/meta")).body;

    expect(types.Customer!.metadata.get(HTTP_PATH)).toBe("/api/v1/sap/CustomerSet");
    expect(meta.type.metadata[HTTP_PATH]).toBe("/api/v1/sap/OrderSet");
    expect(
      meta.type.type.props.CustomerId.metadata["ui.valueHelp"].target.metadata[HTTP_PATH],
    ).toBe("/api/v1/sap/CustomerSet");
  });

  it("publishes no URL for a value help whose entity set no controller serves", async () => {
    const { server } = await gatewayServer(undefined, { omit: ["CustomerSet"] });

    const meta = (await server.get("/sap/OrderSet/meta")).body;

    expect(
      meta.type.type.props.CustomerId.metadata["ui.valueHelp"].target.metadata[HTTP_PATH],
    ).toBeUndefined();
  });

  it("counts a controller of moost-db's own classes as serving the target", async () => {
    const { server, types } = await gatewayServer(
      (app, service) => {
        @ReadableController(() => service.tableOf("CustomerSet"), "lookup/customers")
        class CustomersController extends AsDbReadableController {}
        app.registerControllers(CustomersController);
      },
      { omit: ["CustomerSet"] },
    );

    const meta = (await server.get("/sap/OrderSet/meta")).body;

    expect(types.Customer!.metadata.get(HTTP_PATH)).toBe("/lookup/customers");
    expect(
      meta.type.type.props.CustomerId.metadata["ui.valueHelp"].target.metadata[HTTP_PATH],
    ).toBe("/lookup/customers");
    expect(server.logs).toEqual([]);
  });

  it("leaves a target served twice to moost-db's own warning", async () => {
    const { server, types } = await gatewayServer((app, service) => {
      @ReadableController(() => service.tableOf("CustomerSet"), "lookup/customers")
      class CustomersController extends AsDbReadableController {}
      app.registerControllers(CustomersController);
    });

    expect(types.Customer!.metadata.get(HTTP_PATH)).toBeUndefined();
    expect(server.logs.map((entry) => entry.message)).toEqual([
      expect.stringMatching(/^\[moost-db\] Model "Customer" is served by several controllers/),
    ]);
  });
});

describe("controllers of moost-db's own classes over an OData table", () => {
  // atscript-db 0.1.197: moost-db answers the adapter's store failures itself (they needed
  // moost-odata's `@UseODataErrors` before, and answered 500 without it).
  it("answer the failures of the service by themselves", async () => {
    const service = served(
      "northwind-v2.xml",
      NORTHWIND,
      (call) =>
        call.headers.authorization === "Bearer tech-anna"
          ? v2([{ OrderID: 1, CustomerID: "VINET" }])
          : v2Error(401, "", "Logon failed"),
      // A token the server obtained per user of its own, never the caller's.
      { init: bearerAuth((request) => `tech-${request.header("x-user") ?? "nobody"}`) },
    );

    @ReadableController(() => service.table("Order"), "orders")
    class OrdersController extends AsDbReadableController {
      protected override transformFilter(filter: any): any {
        return { ...filter, ShipCountry: "France" };
      }
    }
    const server = await serve((app) => app.registerControllers(OrdersController));

    const rows = await server
      .client("/orders", { headers: { "x-user": "anna" } })
      .query({ controls: { $limit: 3 } } as never);
    const refused = await server.get("/orders/query", { "x-user": "nobody" });

    expect(rows).toEqual([{ OrderID: 1, CustomerID: "VINET" }]);
    expect(service.net.paths()[0]).toBe("Orders?$top=3&$filter=ShipCountry eq 'France'");
    expect(refused.status).toBe(502);
    expect(refused.body).toMatchObject({
      code: "STORE_FAILED",
      errors: [{ path: "", code: "STORE_FAILED" }],
    });
    expect(JSON.stringify(refused.body)).not.toContain("Logon failed");
    expect(service.types.Order!.metadata.get(HTTP_PATH)).toBe("/orders");
  });

  // moost-db's write controller over an entity set the service does not let you write to: the
  // application chose the class, so it starts, its /meta lists every write, and the adapter
  // refuses each with an `ODataNotSupportedError` before any request.
  const writes = async () => {
    const service = gateway();

    @TableController(service.tableOf("CustomerSet") as never, "customers")
    class CustomersController extends AsDbController {}
    const server = await serve((app) => app.registerControllers(CustomersController));
    const customers = server.client("/customers");
    const row = { CustomerId: "C9", CustomerName: "Speedy" };
    const errors = {
      insert: await rejection(() => customers.insert(row as never)),
      update: await rejection(() => customers.update({ CustomerId: "C9", City: "X" } as never)),
      replace: await rejection(() => customers.replace(row as never)),
      remove: await rejection(() => customers.remove("C9" as never)),
    } as Record<string, ClientError>;
    return { errors, service, server };
  };

  const insertMessage = "CustomerSet does not allow creating entities";

  it("answer moost-db's 400 NOT_SUPPORTED for every write the set refuses", async () => {
    const { errors, service, server } = await writes();

    for (const error of Object.values(errors)) {
      expect(error).toBeInstanceOf(ClientError);
      expect(error.status).toBe(400);
      expect(error.body).toMatchObject({ statusCode: 400, code: "NOT_SUPPORTED" });
    }
    expect(errors.insert!.body).toMatchObject({
      statusCode: 400,
      code: "NOT_SUPPORTED",
      message: insertMessage,
      errors: [{ path: "", message: insertMessage, code: "NOT_SUPPORTED" }],
    });
    // No params, as moost-db's NOT_SUPPORTED, and as the browser client answers the same write.
    expect(Object.values(errors).map((error) => error.errors[0]!.params)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(errors.remove!.message).toBe("CustomerSet does not allow deleting entities");
    expect(service.net.calls).toHaveLength(0);
    expect(server.logs).toEqual([]);
  });
});

describe("a refusal /meta cannot show", () => {
  /** Patches Quantity, which has a limit, with `$inc` through a controller of `Base`. */
  async function increment(Base?: Parameters<typeof tableController>[2]) {
    const service = served("northwind-v2.xml", NORTHWIND, () => json({}), {
      init: bearerAuth("anna"),
    });
    const { metadata } = propsOf(service.types.Order_Detail!).get("Quantity")!;
    (metadata as Map<string, unknown>).set("expect.max", { maxValue: 100 });
    const server = await serve((app) =>
      app.registerControllers(
        tableController(service.table("Order_Detail"), "sap/Order_Details", Base),
      ),
    );
    const answer = await server.send("/sap/Order_Details", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ OrderID: 1, ProductID: 2, Quantity: { $inc: 1 } }),
    });
    expect(service.net.calls).toHaveLength(0);
    return answer;
  }

  it("answers moost-db's 400 as well: a field operator, on a field with a limit too", async () => {
    const answer = await increment();
    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject({
      statusCode: 400,
      code: "NOT_SUPPORTED",
      // At the field, coded as the browser client codes the same refusal.
      errors: [{ path: "Quantity", code: "UNSUPPORTED_FIELD_OPERATOR" }],
    });
  });

  it("leaves the operator on a hidden field with a limit to moost-db, which refuses it first", async () => {
    @Inherit()
    class Hiding extends ODataTableController {
      protected override hasField(path: string): boolean {
        return path !== "Quantity" && super.hasField(path);
      }
    }
    const answer = await increment(Hiding);
    expect(answer.status).toBe(400);
    expect(answer.body.errors).toEqual([
      expect.objectContaining({ path: "Quantity", code: "FIELD_OP_UNREADABLE" }),
    ]);
  });
});

describe("ODataTableController and ODataReadableController", () => {
  it("are what the application extends; neither serves anything by itself", () => {
    expect(ODataTableController.prototype).toBeInstanceOf(AsDbController);
    expect(ODataReadableController.prototype).toBeInstanceOf(AsDbReadableController);
    expect(ODataReadableController.prototype).not.toBeInstanceOf(AsDbController);
  });
});
