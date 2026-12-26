import { existsSync, readFileSync } from "node:fs";

import { createODataSpace } from "@atscript/db-odata";
import { TableController } from "@atscript/moost-db";
import {
  buildServiceTypes,
  mergeValueHelps,
  metadataDigest,
  parseMetadata,
  pruneModel,
  valueHelpReferences,
  type ServiceModel,
} from "@atscript/odata";
import {
  $alias,
  defineAnnotatedType,
  type TAtscriptAnnotatedType,
} from "@atscript/typescript/utils";
import { HttpError } from "@moostjs/event-http";
import { defineInterceptor, getMoostMate, Inherit, Intercept, useControllerContext } from "moost";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { viewOf } from "../../../odata/src/__tests__/view-type";
import {
  ODataReadableController,
  ODataTableController,
  basicAuth,
  valueHelpControllers,
  type ODataAuth,
} from "../index";
import {
  GATEWAY,
  HOST,
  ORDERS,
  fakeOData,
  json,
  readableController,
  serve,
  served,
  stopServers,
  text,
  v2,
  type ODataCall,
} from "./helpers";

afterEach(stopServers);

const HTTP_PATH = "db.http.path" as never;

const VALUE_HELPS = new URL("../../../odata/src/__tests__/fixtures/value-helps/", import.meta.url);
const readValueHelp = (file: string) => readFileSync(new URL(file, VALUE_HELPS), "utf8");
const ORDERS_XML = readValueHelp("orders.xml");
const GATEWAY_XML = readFileSync(
  new URL(
    "../../../odata/src/__tests__/fixtures/metadata/gateway-v2-synthetic.xml",
    import.meta.url,
  ),
  "utf8",
);

/** The property a value-help reference is for: the end of its `va` parameter. */
const propertyOf = (reference: string) => /\.(\w+)'\/\$metadata/.exec(reference)?.[1];
/** The value-help document of a property, when the fixtures have one. */
const documentOf = (property: string | undefined) =>
  property && existsSync(new URL(`${property}.xml`, VALUE_HELPS))
    ? readValueHelp(`${property}.xml`)
    : undefined;

/** The value-help service of `Country` and `ShipCountry`, as its routes name it. */
const COUNTRY = "srvd_f4/sap/zdemo_country_vh/0001/ZDEMO_COUNTRY_VH";
const COUNTRY_ROOT = `${HOST}/sap/opu/odata4/sap/zdemo_vh_orders/srvd_f4/sap/zdemo_country_vh/0001;ps='srvd-zdemo_vh_orders-0001';va='com.sap.gateway.srvd.zdemo_vh_orders.v0001.et-zdemo_order.country'`;
/** The five value-help sets the synthetic RAP service binds (Carrier's document is missing). */
const VALUE_HELP_SETS = [
  "srvd_f4/sap/zdemo_customer_vh/0001/ZDEMO_CUSTOMER_VH",
  COUNTRY,
  "srvd_f4/sap/zdemo_region_vh/0001/ZDEMO_REGION_VH",
  "srvd_f4/sap/zdemo_status_vh/0001/ZDEMO_STATUS_VH",
  "srvd_f4/sap/zdemo_plant_vh/0001/ZDEMO_PLANT_VH",
];

const quiet = () => ({
  warn: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  log: vi.fn(),
  debug: vi.fn(),
});

interface OrdersOptions {
  /** The service name: `@db.space` and the route segment. Default `orders`. */
  name?: string;
  /** The properties whose value-help documents were saved at build time. Default: every one. */
  saved?: string[];
  /** The properties whose value-help documents the live service answers. Default: `saved`. */
  live?: string[];
  /** The live `$metadata`; default the saved one. */
  xml?: string;
  init?: ODataAuth;
}

/**
 * A live space over the synthetic RAP service whose value helps are value-help services: the
 * model module and the types as the generator writes them from the saved documents, the live
 * service answering `$metadata`, the documents named by `live`, and every data read with `rows`.
 */
function orders(options: OrdersOptions = {}, rows: Record<string, unknown>[] = []) {
  const name = options.name ?? "orders";
  const saved = options.saved ?? [
    "customerid",
    "country",
    "shipcountry",
    "region",
    "status",
    "plant",
  ];
  const live = options.live ?? saved;
  const xml = options.xml ?? ORDERS_XML;
  const parsed = parseMetadata(ORDERS_XML);
  const documents: Record<string, string> = {};
  const digests: Record<string, string | null> = {};
  for (const reference of valueHelpReferences(parsed)) {
    const property = propertyOf(reference)!;
    const document = saved.includes(property) ? documentOf(property) : undefined;
    if (document) documents[reference] = document;
    digests[reference] = document ? metadataDigest(document) : null;
  }
  const model: ServiceModel = {
    ...pruneModel(mergeValueHelps(parsed, documents)),
    build: { service: name, metadata: metadataDigest(ORDERS_XML), valueHelps: digests },
  };
  const types = buildServiceTypes(model, { service: name }).types;
  const net = fakeOData(ORDERS, (call: ODataCall) => {
    const url = decodeURIComponent(call.url).split("?", 1)[0]!;
    if (url === `${ORDERS}/$metadata`) {
      return text(xml, { headers: { "content-type": "application/xml" } });
    }
    if (url.endsWith("/$metadata")) {
      const property = propertyOf(url);
      const document = property && live.includes(property) ? documentOf(property) : undefined;
      return document
        ? text(document, { headers: { "content-type": "application/xml" } })
        : text("Not found", { status: 404 });
    }
    return json({ value: rows, "@odata.count": rows.length });
  });
  const logger = quiet();
  const space = createODataSpace({
    baseUrl: ORDERS,
    fetch: net.fetch,
    model,
    types,
    logger: logger as never,
    ...(options.init ? { init: options.init } : {}),
  });
  return { space, types: types as Record<string, TAtscriptAnnotatedType>, net, logger };
}

/** A live space over the synthetic Gateway v2 service: `Order/CustomerId` lists `CustomerSet`. */
function gateway() {
  const model: ServiceModel = {
    ...pruneModel(parseMetadata(GATEWAY_XML)),
    build: { service: "sales", metadata: metadataDigest(GATEWAY_XML), valueHelps: {} },
  };
  const types = buildServiceTypes(model, { service: "sales" }).types as Record<
    string,
    TAtscriptAnnotatedType
  >;
  const net = fakeOData(GATEWAY, (call) =>
    call.path.startsWith("$metadata")
      ? text(GATEWAY_XML, { headers: { "content-type": "application/xml" } })
      : v2([{ CustomerId: "C1", CustomerName: "Acme" }]),
  );
  const space = createODataSpace({ baseUrl: GATEWAY, fetch: net.fetch, model, types });
  return { space, types, net };
}

/** The routes of the controllers, below `prefix`. */
const routesOf = (controllers: Function[], prefix = "vh") =>
  controllers.map((controller) => {
    const route = getMoostMate().read(controller)?.controller?.prefix as string;
    return route.slice(prefix.length + 1);
  });

/** The value-help URLs of the properties of an entity set's served type, by property. */
async function helpUrls(
  server: Awaited<ReturnType<typeof serve>>,
  path: string,
): Promise<Record<string, string | undefined>> {
  const props = (await server.get(`${path}/meta`)).body.type.type.props;
  const out: Record<string, string | undefined> = {};
  for (const [name, prop] of Object.entries<any>(props)) {
    const help = prop.metadata["ui.valueHelp"];
    if (help) out[name] = help.target.metadata[HTTP_PATH];
  }
  return out;
}

describe("valueHelpControllers: what it refuses", () => {
  it("a space not yet connected, and a space over an engine at hand", () => {
    const { space } = orders();
    expect(() => valueHelpControllers(space, { prefix: "vh" })).toThrow(
      /not connected: call `await space.connect\(\)` first/,
    );
    const fixed = served("northwind-v2.xml", `${HOST}/V2/Northwind.svc`, () => v2([]));
    expect(() => valueHelpControllers(fixed.space as never, { prefix: "vh" })).toThrow(
      /engine at hand/,
    );
  });

  it("a write base, and a base between whose classes one has no @Inherit()", async () => {
    const { space } = orders();
    await space.connect();
    expect(() =>
      valueHelpControllers(space, { prefix: "vh", base: ODataTableController as never }),
    ).toThrow(/ODataTableController is no ODataReadableController/);

    class Unmarked extends ODataReadableController {}
    expect(() => valueHelpControllers(space, { prefix: "vh", base: Unmarked })).toThrow(
      /Unmarked carries no @Inherit\(\)/,
    );

    @Inherit()
    class Marked extends Unmarked {}
    expect(() => valueHelpControllers(space, { prefix: "vh", base: Marked })).toThrow(
      /Unmarked carries no @Inherit\(\)/,
    );

    @Inherit()
    class Good extends ODataReadableController {}
    @Inherit()
    class Better extends Good {}
    expect(valueHelpControllers(space, { prefix: "vh", base: Better })).toHaveLength(5);
  });

  it("skips a set whose route would have a segment with route syntax, with a warning", async () => {
    const xml = ORDERS_XML.replace("srvd_f4/sap/zdemo_status_vh/", "srvd_f4/sap/zdemo:status_vh/");
    expect(xml).not.toBe(ORDERS_XML);
    const { space } = orders({ xml });
    await space.connect();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const routes = routesOf(valueHelpControllers(space, { prefix: "vh" }));
      expect(routes).toHaveLength(4);
      expect(routes.some((route) => route.includes("STATUS"))).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toMatch(
        /no route for the entity set "ZDEMO_STATUS_VH": "zdemo:status_vh" is no plain route segment/,
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("a route already made for the space: a second call with the same prefix and another base, two references that differ by a dot segment", async () => {
    const { space } = orders();
    await space.connect();
    expect(valueHelpControllers(space, { prefix: "vh" })).toHaveLength(5);
    // Moost would take the twin silently, and answer with it what the first one's guard refuses.
    expect(() => valueHelpControllers(space, { prefix: "/vh/", base: MarkedBase })).toThrow(
      /the route "vh\/orders\/srvd_f4\/sap\/[a-z_]+\/0001\/[A-Z_]+" is made twice for this space, with the bases ODataReadableController and MarkedBase/,
    );
    // Nothing of the refused call was kept: another prefix makes other routes.
    expect(valueHelpControllers(space, { prefix: "lookup" })).toHaveLength(5);

    const shipCountry =
      "srvd_f4/sap/zdemo_country_vh/0001;ps='srvd-zdemo_vh_orders-0001';va='com.sap.gateway.srvd.zdemo_vh_orders.v0001.et-zdemo_order.shipcountry'";
    const xml = ORDERS_XML.replace(shipCountry, shipCountry.replace("sap/", "sap/./"));
    expect(xml).not.toBe(ORDERS_XML);
    const dotted = orders({ xml });
    await dotted.space.connect();
    expect(() => valueHelpControllers(dotted.space, { prefix: "vh" })).toThrow(
      `the route "vh/orders/${COUNTRY}" is made twice for this space`,
    );
  });
});

/** A base marked `@Inherit()`, for the calls that take one. */
@Inherit()
class MarkedBase extends ODataReadableController {}

describe("valueHelpControllers on a dev server's reload", () => {
  it("makes the routes again over the space the reload kept, with the base made anew", async () => {
    // @moostjs/vite runs the entry again when a controller module changes: that module makes its
    // classes anew (the own controllers, the base), the space's unchanged module is kept.
    const { space, types } = orders({}, [{ Country: "DE", CountryName: "Germany" }]);
    await space.connect();
    const start = async (refused: boolean) => {
      @Inherit()
      @Intercept(
        defineInterceptor({
          before(reply) {
            if (refused) reply(new HttpError(403, "Refused"));
          },
        }),
      )
      class SalesValueHelp extends ODataReadableController {}
      const parent = readableController(space.getTable(types.OrderType!), "orders/Orders");
      const own = [parent];
      const controllers = valueHelpControllers(space, { prefix: "vh", base: SalesValueHelp, own });
      const server = await serve((app) => app.registerControllers(...own, ...controllers));
      return { controllers, server };
    };
    const url = `/vh/orders/${COUNTRY}/query`;

    const before = await start(false);
    expect((await before.server.get(url)).status).toBe(200);
    // The developer edits the base's guard; the reload runs the entry again.
    const after = await start(true);

    expect(routesOf(after.controllers)).toEqual(routesOf(before.controllers));
    expect(after.controllers[0]).not.toBe(before.controllers[0]);
    expect((await after.server.get(url)).status).toBe(403);
    // Another base on those routes is still a mistake.
    expect(() => valueHelpControllers(space, { prefix: "vh", base: MarkedBase })).toThrow(
      /made twice for this space, with the bases SalesValueHelp and MarkedBase/,
    );
  });

  it("takes a base without a name as itself only: another one on the same routes throws", async () => {
    // What `Inherit()(class extends ODataReadableController {})` gives: a class with no name.
    const nameless = () => {
      const base = class extends ODataReadableController {};
      Object.defineProperty(base, "name", { value: "" });
      Inherit()(base);
      return base;
    };
    const { space } = orders();
    await space.connect();
    const first = nameless();
    expect(valueHelpControllers(space, { prefix: "vh", base: first })).toHaveLength(5);
    // The same class again (a reload that kept its module): made again.
    expect(valueHelpControllers(space, { prefix: "vh", base: first })).toHaveLength(5);

    expect(() => valueHelpControllers(space, { prefix: "vh", base: nameless() })).toThrow(
      /made twice for this space, with the bases \(a class without a name\) and \(a class without a name\)/,
    );
  });
});

describe("valueHelpControllers without own", () => {
  it("serves every set of the value-help services, and no set of the service", async () => {
    const { space } = orders();
    await space.connect();

    const controllers = valueHelpControllers(space, { prefix: "/vh/" });

    expect(routesOf(controllers).toSorted()).toEqual(
      VALUE_HELP_SETS.map((set) => `orders/${set}`).toSorted(),
    );
    expect(controllers.map((controller) => controller.name)).toContain(
      "ZDEMO_COUNTRY_VHValueHelpController",
    );
    for (const controller of controllers) {
      expect(controller.prototype).toBeInstanceOf(ODataReadableController);
    }
  });

  it("gives two spaces their own routes, each read through its own space", async () => {
    const a = orders({ name: "ordersa" }, [{ Country: "DE", CountryName: "Germany" }]);
    const b = orders({ name: "ordersb" }, [{ Country: "FR", CountryName: "France" }]);
    const parents = [
      readableController(a.space.getTable(a.types.OrderType!), "a/Orders"),
      readableController(b.space.getTable(b.types.OrderType!), "b/Orders"),
    ];
    await a.space.connect();
    await b.space.connect();
    const server = await serve((app) =>
      app.registerControllers(
        ...parents,
        ...valueHelpControllers(a.space, { prefix: "vh" }),
        ...valueHelpControllers(b.space, { prefix: "vh" }),
      ),
    );

    const urls = [
      (await helpUrls(server, "/a/Orders")).Country,
      (await helpUrls(server, "/b/Orders")).Country,
    ];

    expect(urls).toEqual([`/vh/ordersa/${COUNTRY}`, `/vh/ordersb/${COUNTRY}`]);
    expect(await server.client(urls[0]!).query({ controls: { $limit: 5 } } as never)).toEqual([
      { Country: "DE", CountryName: "Germany" },
    ]);
    expect(await server.client(urls[1]!).query({ controls: { $limit: 5 } } as never)).toEqual([
      { Country: "FR", CountryName: "France" },
    ]);
    expect(server.logs).toEqual([]);
  });
});

describe("valueHelpControllers with own", () => {
  it("serves the value-help targets of the own types, but no set an own class serves", async () => {
    const { space, types } = orders();
    const parent = readableController(space.getTable(types.OrderType!), "orders/Orders");
    const countries = readableController(
      space.getTable(types.ZDEMO_COUNTRY_VHType!),
      "orders/vh/countries",
    );
    await space.connect();
    const own = [parent, countries];

    const controllers = valueHelpControllers(space, { prefix: "vh", own });
    const server = await serve((app) => app.registerControllers(...own, ...controllers));

    expect(routesOf(controllers).toSorted()).toEqual(
      VALUE_HELP_SETS.filter((set) => set !== COUNTRY)
        .map((set) => `orders/${set}`)
        .toSorted(),
    );
    const urls = await helpUrls(server, "/orders/Orders");
    expect(urls.Country).toBe("/orders/vh/countries");
    expect(urls.ShipCountry).toBe("/orders/vh/countries");
    expect(urls.Plant).toBe("/vh/orders/srvd_f4/sap/zdemo_plant_vh/0001/ZDEMO_PLANT_VH");
    // No set has two routes: moost-db would warn and publish no path.
    expect(server.logs).toEqual([]);
  });

  it("counts an `annotate … as` copy an own class serves as its set", async () => {
    const { space, types } = orders();
    const target = types.ZDEMO_COUNTRY_VHType!;
    const copy = $alias(defineAnnotatedType().id("CountryList").$type, target);
    copy.metadata.set("meta.label" as never, "Countries" as never);
    expect(copy.metadata.get("db.table" as never)).toBe("ZDEMO_COUNTRY_VH");
    const own = [
      readableController(space.getTable(types.OrderType!), "orders/Orders"),
      readableController(space.getTable(copy as never), "orders/vh/countries"),
    ];
    await space.connect();

    const routes = routesOf(valueHelpControllers(space, { prefix: "vh", own }));

    expect(routes).toHaveLength(4);
    expect(routes).not.toContain(`orders/${COUNTRY}`);
  });

  it("serves no target that is no live type of the space: an `annotate … as` copy, a type of another space", async () => {
    const { space, types } = orders();
    const other = orders({ name: "other" });
    const parent = readableController(space.getTable(types.OrderType!), "orders/Orders");
    await space.connect();
    await other.space.connect();
    const props = (types.OrderType!.type as any).props as Map<string, TAtscriptAnnotatedType>;
    const repoint = (name: string, target: TAtscriptAnnotatedType) => {
      const metadata = props.get(name)!.metadata as unknown as Map<string, object>;
      metadata.set("ui.valueHelp", { ...metadata.get("ui.valueHelp"), target: () => target });
    };
    repoint(
      "Plant",
      $alias(defineAnnotatedType().id("PlantList").$type, types.ZDEMO_PLANT_VHType!),
    );
    repoint("Status", other.types.ZDEMO_STATUS_VHType!);

    const routes = routesOf(valueHelpControllers(space, { prefix: "vh", own: [parent] }));

    expect(routes.toSorted()).toEqual(
      VALUE_HELP_SETS.filter((set) => !/PLANT|STATUS/.test(set))
        .map((set) => `orders/${set}`)
        .toSorted(),
    );
  });

  it("serves an in-service target of an own type, and leaves out what no own type binds", async () => {
    const { space, types, net } = gateway();
    // The lazy form: the binding names its model only once resolved.
    @TableController(() => space.getTable(types.Order!) as never, "sales/OrderSet")
    class OrderSetController extends ODataTableController {}
    const orderSet = OrderSetController;
    const items = readableController(space.getTable(types.OrderItem!), "sales/OrderItemSet");
    await space.connect();

    // OrderItem binds no value help; its foreign key to Order is not followed.
    expect(valueHelpControllers(space, { prefix: "vh", own: [items] })).toEqual([]);
    // Without own: the service has no value-help service.
    expect(valueHelpControllers(space, { prefix: "vh" })).toEqual([]);

    const controllers = valueHelpControllers(space, { prefix: "vh", own: [orderSet, items] });
    const server = await serve((app) => app.registerControllers(orderSet, items, ...controllers));

    expect(routesOf(controllers)).toEqual(["sales/CustomerSet"]);
    expect(controllers[0]!.name).toBe("CustomerSetValueHelpController");
    const url = (await helpUrls(server, "/sales/OrderSet")).CustomerId;
    expect(url).toBe("/vh/sales/CustomerSet");
    const rows = await server.client(url!).query({ controls: { $limit: 20 } } as never);
    expect(rows).toEqual([{ CustomerId: "C1", CustomerName: "Acme" }]);
    expect(net.paths().at(-1)).toBe("CustomerSet?$top=20");
  });
});

describe("valueHelpControllers with a combined controller among own", () => {
  it("counts a writable view an own class serves as its entry's set", async () => {
    const { space, types } = gateway();
    const Customer = types.Customer!;
    const CustomerRow = viewOf(Customer, "CustomerRow", { name: "CustomerRows", writable: true });
    @TableController(() => space.getView(CustomerRow) as never, "sales/CustomerRows")
    class CustomerRowsController extends ODataTableController {}
    @TableController(() => space.getTable(types.Order!) as never, "sales/OrderSet")
    class OrderSetController extends ODataTableController {}
    await space.connect();

    // Order/CustomerId lists CustomerSet, which the view's controller serves (moost-db publishes
    // its route as the set's).
    const own = [OrderSetController, CustomerRowsController];
    expect(valueHelpControllers(space, { prefix: "vh", own })).toEqual([]);
    const without = valueHelpControllers(space, { prefix: "vh", own: [OrderSetController] });
    expect(routesOf(without)).toEqual(["sales/CustomerSet"]);
  });
});

describe("value-help routes", () => {
  async function ordersServer(globalPrefix?: string) {
    const service = orders({ init: basicAuth({ user: "SVC", password: "pw" }) }, [
      { Country: "DE", CountryName: "Germany" },
    ]);
    const parent = readableController(
      service.space.getTable(service.types.OrderType!),
      "orders/Orders",
    );
    await service.space.connect();
    const controllers = valueHelpControllers(service.space, { prefix: "vh", own: [parent] });
    const server = await serve(
      (app) => app.registerControllers(parent, ...controllers),
      globalPrefix ? { globalPrefix } : {},
    );
    return { ...service, server };
  }

  it("are in the parent's /meta, the global prefix included, and read at the set's root with the space's init", async () => {
    const { server, net } = await ordersServer("api");

    const url = (await helpUrls(server, "/api/orders/Orders")).Country!;
    expect(url).toBe(`/api/vh/orders/${COUNTRY}`);

    net.calls.length = 0;
    const rows = await server.client(url).query({ controls: { $limit: 20 } } as never);
    const page = await server.client(url).pages({} as never, 1, 10);

    expect(rows).toEqual([{ Country: "DE", CountryName: "Germany" }]);
    expect(page).toMatchObject({ data: [{ Country: "DE", CountryName: "Germany" }], count: 1 });
    expect(net.calls.map((call) => decodeURIComponent(call.url))).toEqual([
      `${COUNTRY_ROOT}/ZDEMO_COUNTRY_VH?$top=20`,
      expect.stringMatching(
        new RegExp(
          `^${COUNTRY_ROOT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/ZDEMO_COUNTRY_VH\\?\\$top=10`,
        ),
      ),
    ]);
    for (const call of net.calls) expect(call.headers.authorization).toBe("Basic U1ZDOnB3");
  });

  it("answer a read by POST as the GET, their refusals too", async () => {
    const { server } = await ordersServer();
    const url = `/vh/orders/${COUNTRY}`;
    for (const path of [`${url}/query`, `${url}/pages`]) {
      for (const [q, status] of [
        ["Country=DE", 200],
        ["$with=Orders", 400],
        ["Orders=$some(OrderId=1)", 400],
      ] as const) {
        const get = await server.get(`${path}?${q}`);
        const byPost = await server.send(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ q }),
        });
        expect([q, get.status]).toEqual([q, status]);
        expect([q, byPost.status, byPost.body]).toEqual([q, get.status, get.body]);
      }
    }
    expect((await server.get(`${url}/meta`)).body.readsByPost).toBe(true);
  });

  it("refuse $with and relational filters with 400, and have no write routes", async () => {
    const { server, net } = await ordersServer();
    const url = `/vh/orders/${COUNTRY}`;
    net.calls.length = 0;

    const withRelation = await server.get(`${url}/query?$with=Orders`);
    expect(withRelation.status).toBe(400);
    expect(withRelation.body).toMatchObject({
      code: "INVALID_QUERY",
      errors: [{ path: "$with", message: "A value-help route reads no relations" }],
    });
    const related = await server.get(`${url}/pages?Orders=$some(OrderId=1)`);
    expect(related.status).toBe(400);
    expect(related.body).toMatchObject({
      code: "INVALID_QUERY",
      message: "A value-help route takes no relational filter",
    });

    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const answer = await server.send(`${url}${method === "DELETE" ? "/DE" : ""}`, {
        method,
        headers: { "content-type": "application/json" },
        body: method === "DELETE" ? undefined : JSON.stringify({ Country: "XX" }),
      });
      expect(answer.status, method).toBe(404);
    }
    expect(net.calls).toEqual([]);
  });
});

describe("value-help routes and the application's guards", () => {
  /** What an authorization layer such as aooth's ARBAC reads: the class's resource, else its name. */
  const resourceOf = () => {
    const { getControllerMeta, getController } = useControllerContext();
    const meta = getControllerMeta() as { arbacResourceId?: string } | undefined;
    return meta?.arbacResourceId ?? getController()?.constructor.name;
  };
  const granted = (grant: () => string | undefined) =>
    defineInterceptor({
      before(reply) {
        if (resourceOf() !== grant()) reply(new HttpError(403, `No grant for ${resourceOf()}`));
      },
    });

  it("go through the base's interceptors, and name the base's resource", async () => {
    let grant: string | undefined;
    @Inherit()
    @Intercept(granted(() => grant))
    class Guarded extends ODataReadableController {}
    getMoostMate().decorate("arbacResourceId" as never, "orders.valueHelp" as never)(Guarded);

    const { space } = orders({}, [{ Country: "DE", CountryName: "Germany" }]);
    await space.connect();
    const server = await serve((app) =>
      app.registerControllers(...valueHelpControllers(space, { prefix: "vh", base: Guarded })),
    );
    const url = `/vh/orders/${COUNTRY}/query`;

    expect((await server.get(url)).status).toBe(403);
    grant = "orders.valueHelp";
    expect((await server.get(url)).status).toBe(200);
  });

  it("go through the application's global interceptors", async () => {
    const { space } = orders();
    await space.connect();
    const server = await serve((app) => {
      app.applyGlobalInterceptors(granted(() => "ZDEMO_STATUS_VHValueHelpController"));
      app.registerControllers(...valueHelpControllers(space, { prefix: "vh" }));
    });

    expect((await server.get(`/vh/orders/${COUNTRY}/query`)).status).toBe(403);
    expect(
      (await server.get("/vh/orders/srvd_f4/sap/zdemo_status_vh/0001/ZDEMO_STATUS_VH/query"))
        .status,
    ).toBe(200);
  });
});

describe("a value-help set only the live service has", () => {
  it("gets a route, and the parent's binding points at it", async () => {
    // Saved without the plant's document (as a $metadata saved from a browser has none): the
    // generated types have no plant set; the live service answers its document.
    const { space, types, logger, net } = orders(
      {
        saved: ["customerid", "country", "shipcountry", "region", "status"],
        live: ["customerid", "country", "shipcountry", "region", "status", "plant"],
      },
      [{ Plant: "1000", PlantName: "Hamburg" }],
    );
    expect(Object.keys(types)).not.toContain("ZDEMO_PLANT_VHType");
    expect((types.OrderType!.type as any).props.get("Plant").metadata.has("ui.valueHelp")).toBe(
      false,
    );
    const parent = readableController(space.getTable(types.OrderType!), "orders/Orders");

    const connection = await space.connect();
    expect(connection.fast).toBe(false);
    expect(logger.warn.mock.calls[0]![0]).toMatch(/ZDEMO_PLANT_VH/);
    const controllers = valueHelpControllers(space, { prefix: "vh", own: [parent] });
    const server = await serve((app) => app.registerControllers(parent, ...controllers));

    const plant = "/vh/orders/srvd_f4/sap/zdemo_plant_vh/0001/ZDEMO_PLANT_VH";
    expect(routesOf(controllers)).toContain(plant.slice("/vh/".length));
    expect((await helpUrls(server, "/orders/Orders")).Plant).toBe(plant);
    net.calls.length = 0;
    expect(await server.client(plant).query({ controls: { $limit: 5 } } as never)).toEqual([
      { Plant: "1000", PlantName: "Hamburg" },
    ]);
    expect(decodeURIComponent(net.calls[0]!.url)).toMatch(
      /\/srvd_f4\/sap\/zdemo_plant_vh\/0001;ps='[^']+';va='[^']+\.plant'\/ZDEMO_PLANT_VH\?\$top=5$/,
    );
  });
});
