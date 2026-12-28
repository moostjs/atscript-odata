import { readFileSync } from "node:fs";

import { Client, ClientError, MetaStore, TransportError } from "@atscript/db-client";
import { buildServiceTypes } from "@atscript/odata";
import type { TAtscriptAnnotatedType, TAtscriptTypeObject } from "@atscript/typescript/utils";
import {
  createFormDef,
  createTableDef,
  deserializeServedType,
  extractValueHelp,
  getMetaEntry,
  getMetaTableDef,
  resetDefaultClientFactory,
  resetMetaCache,
  resolveValueHelp,
  setDefaultClientFactory,
  ValueHelpClient,
  type ClientFactory,
} from "@atscript/ui";
import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createODataClientFactory,
  DEFAULT_ODATA_PREFIX,
  ODataClient,
  type ODataClientFactory,
} from "../index";
import { compileService, generateService, removeCompiled } from "./compile";
import {
  empty,
  fixture,
  fixtureXml,
  gateway,
  gatewayModel,
  GATEWAY_ROOT,
  json,
  model,
  northwindV2,
  NORTHWIND_V2,
  ORDERS_ROOT,
  rejection,
  scriptedFetch,
  text,
  v2Rows,
  v4Rows,
  valueHelpModel,
  vhKey,
  type Reply,
} from "./helpers";

const HTTP_PATH = "db.http.path" as never;

function ordersFactory(script: Reply[] = [], options: { prefix?: string } = {}) {
  const fixture = gateway(script, "orders");
  const factory = createODataClientFactory({
    services: [{ name: "orders", service: fixture.service, types: fixture.types }],
    ...options,
  });
  return { ...fixture, factory };
}

function propOf(type: TAtscriptAnnotatedType | undefined, name: string): TAtscriptAnnotatedType {
  return (type as TAtscriptAnnotatedType<TAtscriptTypeObject>).type.props.get(name)!;
}

const texts = (locale: string | undefined) => ({ locale: () => locale, merge: () => {} });

afterEach(() => {
  vi.unstubAllGlobals();
  resetMetaCache();
  resetDefaultClientFactory();
});

afterAll(removeCompiled);

describe("createODataClientFactory: a $metadata read that hangs", () => {
  /** A live service whose first `hanging` reads of the `$metadata` never answer. */
  function hangingFactory(hanging: number) {
    const reads: { signal: AbortSignal; headers: Record<string, string> }[] = [];
    const factory = createODataClientFactory({
      services: [
        {
          name: "orders",
          baseUrl: GATEWAY_ROOT,
          fetch: (url, init) => {
            if (!url.endsWith("$metadata")) return Promise.resolve(v2Rows([]));
            reads.push({ signal: init.signal!, headers: init.headers as Record<string, string> });
            return reads.length > hanging
              ? Promise.resolve(text(fixtureXml("gateway-v2-synthetic.xml"), "application/xml"))
              : new Promise(() => undefined);
          },
          batch: false,
        },
      ],
      call: { headers: { Authorization: "Bearer caller" } },
    });
    const query = (signal?: AbortSignal) =>
      factory("/odata/orders/CustomerSet").query({}, { signal });
    return { factory, reads, query };
  }

  it("is cancelled once every call waiting for it gave up, and the next call reads again", async () => {
    const { reads, query } = hangingFactory(1);
    const view = new AbortController();
    const one = rejection(() => query(AbortSignal.timeout(20)));
    const two = rejection(() => query(view.signal));
    expect(await one).toMatchObject({ name: "TransportError", aborted: true });
    // The other call still waits: one read serves both.
    expect(reads.map(({ signal }) => signal.aborted)).toEqual([false]);
    view.abort();
    expect(await two).toMatchObject({ name: "TransportError", aborted: true });
    expect(reads.map(({ signal }) => signal.aborted)).toEqual([true]);

    expect(await query(AbortSignal.timeout(5000))).toEqual([]);
    expect(await query()).toEqual([]);
    expect(reads).toHaveLength(2);
    // The read is shared: no call's credentials go with it.
    for (const { headers } of reads) expect(headers).not.toHaveProperty("Authorization");
  });

  it("is given up by an operation call alike", async () => {
    const { factory, reads, query } = hangingFactory(1);
    const signal = AbortSignal.timeout(20);
    await rejection(() => factory.callByName("GetPrice", {}, { signal }));
    expect(reads.map((read) => read.signal.aborted)).toEqual([true]);
    expect(await query()).toEqual([]);
  });

  it("goes on for a call without a signal", async () => {
    const { reads, query } = hangingFactory(1);
    void query();
    await rejection(() => query(AbortSignal.timeout(20)));
    expect(reads.map(({ signal }) => signal.aborted)).toEqual([false]);
  });
});

describe("createODataClientFactory: routing", () => {
  it("resolves <prefix>/<service>/<EntitySet> to an ODataClient of that entity set", () => {
    const { factory, service, types } = ordersFactory();
    const client = factory("/odata/orders/OrderSet");
    expect(client).toBeInstanceOf(ODataClient);
    // A ClientLike, not a subclass of db-client's Client.
    expect(client).not.toBeInstanceOf(Client);
    const sap = client as ODataClient;
    expect(sap.service).toBe(service);
    expect(sap.entitySet).toBe("OrderSet");
    expect(sap.type).toBe(types.Order);
    expect(sap.url).toBe("/odata/orders/OrderSet");
    // A trailing slash addresses the same entity set, as it does for db-client.
    expect((factory("/odata/orders/CustomerSet/") as ODataClient).entitySet).toBe("CustomerSet");
    expect(DEFAULT_ODATA_PREFIX).toBe("/odata");
  });

  it("creates a client per call and is a ClientFactory for atscript-ui", () => {
    const { factory } = ordersFactory();
    expect(factory("/odata/orders/OrderSet")).not.toBe(factory("/odata/orders/OrderSet"));
    // Type-level: assignable where atscript-ui takes a factory.
    const forUi: ClientFactory = factory;
    setDefaultClientFactory(forUi);
  });

  it("builds the metadata and the validator of a set once for all its clients", async () => {
    const { factory } = ordersFactory([empty(200)]);
    const client = (set: string) => factory(`/odata/orders/${set}`);
    const meta = await client("OrderSet").meta();
    const validator = await client("OrderSet").getValidator();
    expect(await client("OrderSet").meta()).toBe(meta);
    expect(await client("OrderSet").getValidator()).toBe(validator);
    expect(await client("CustomerSet").meta()).not.toBe(meta);
    // `invalidateMeta()` has it built again, for every client of the set, once the service answers.
    const other = client("OrderSet");
    client("OrderSet").invalidateMeta();
    expect(other.metaEtag()).toBeUndefined();
    expect(await other.meta()).not.toBe(meta);
    expect(await other.meta()).toEqual(meta);
    expect(await other.getValidator()).not.toBe(validator);
  });

  it("sends every other URL to the fallback: by default a plain db-client Client", () => {
    const { factory } = ordersFactory();
    for (const url of [
      "/api/db/products",
      "/odata",
      "/odata/orders",
      "/odata/orders/Nowhere",
      "/odata/unknown/OrderSet",
      "/odata/orders/OrderSet/extra",
      "/odatax/orders/OrderSet",
      "/odata/orders/%E0%A4%A",
    ]) {
      const client = factory(url);
      expect(client, url).toBeInstanceOf(Client);
      expect(client, url).not.toBeInstanceOf(ODataClient);
    }
  });

  it("hands the fallback the URL and the options as they came", () => {
    const fixture = gateway([], "orders");
    const fallback = vi.fn<ClientFactory>((url, options) => new Client(url, options));
    const factory = createODataClientFactory({
      services: [{ name: "orders", service: fixture.service, types: fixture.types }],
      fallback,
    });
    const options = { metaKey: "/api/:tenant/todos", locale: "de" };
    factory("/api/acme/todos", options);
    factory("/api/acme/todos");
    factory("/odata/orders/OrderSet", options);
    expect(fallback.mock.calls).toEqual([["/api/acme/todos", options], ["/api/acme/todos"]]);
  });

  it("takes another prefix, with or without a trailing slash, and an empty one", () => {
    const sap = ordersFactory([], { prefix: "/sap/" });
    expect(sap.factory("/sap/orders/OrderSet")).toBeInstanceOf(ODataClient);
    expect(sap.factory("/odata/orders/OrderSet")).not.toBeInstanceOf(ODataClient);
    expect(sap.types.Order!.metadata.get(HTTP_PATH)).toBe("/sap/orders/OrderSet");

    const bare = ordersFactory([], { prefix: "" });
    expect(bare.factory("/orders/OrderSet")).toBeInstanceOf(ODataClient);
    expect(bare.factory.urlOf("orders", "OrderSet")).toBe("/orders/OrderSet");
  });

  it("tells the URL of an entity set and what a URL addresses", () => {
    const { factory } = ordersFactory();
    expect(factory.urlOf("orders", "OrderSet")).toBe("/odata/orders/OrderSet");
    expect(factory.urlOf("orders", "Nowhere")).toBeUndefined();
    expect(factory.urlOf("unknown", "OrderSet")).toBeUndefined();
    expect(factory.resolve("/odata/orders/OrderItemSet")).toEqual({
      service: "orders",
      entitySet: "OrderItemSet",
    });
    expect(factory.resolve("/api/db/products")).toBeUndefined();
  });

  it("gives the client and the URL of a generated type, read from its @db.space and @db.table", () => {
    const { factory, service, types } = ordersFactory();
    const orders = factory.client(types.Order!);
    expect(orders).toBeInstanceOf(ODataClient);
    expect(orders.service).toBe(service);
    expect(orders.entitySet).toBe("OrderSet");
    expect(orders.type).toBe(types.Order);
    expect(factory.urlOf(types.Order!)).toBe("/odata/orders/OrderSet");
    expect(factory.client(types.Order!, { locale: "de" }).url).toBe("/odata/orders/OrderSet");
  });

  it("serves a type under the name of the registration that holds it, whatever its @db.space", () => {
    const fixture = gateway([], "orders");
    const factory = createODataClientFactory({
      services: [{ name: "sales", service: fixture.service, types: fixture.types }],
    });
    expect(fixture.types.Order!.metadata.get("db.space" as never)).toBe("orders");
    expect(factory.urlOf(fixture.types.Order!)).toBe("/odata/sales/OrderSet");
    expect(factory.resolve(factory.urlOf(fixture.types.Order!))).toEqual({
      service: "sales",
      entitySet: "OrderSet",
    });
    expect(factory.client(fixture.types.Order!).service).toBe(fixture.service);
  });

  it("refuses a type that is no entity set of a registered service, saying why", () => {
    const { factory, types } = ordersFactory();
    const other = gateway([], "elsewhere").types;
    expect(() => factory.urlOf(types.ReleaseOrderParams!)).toThrow(
      "urlOf(ReleaseOrderParams): not the type of an entity set (no @db.table); pass an entity set type of the generated .as module",
    );
    expect(() => factory.client(other.Order!)).toThrow(
      'urlOf(Order): the type is of service "elsewhere", which this factory does not register (registered: "orders")',
    );
    expect(() => factory.urlOf({} as never)).toThrow(
      /urlOf\(type\): not the type of an entity set/,
    );
  });

  it("serves two services side by side, each through its own engine", async () => {
    const orders = gateway([v2Rows([])], "orders");
    const northwind = northwindV2([v2Rows([])], "northwind");
    const factory = createODataClientFactory({
      services: [
        { name: "orders", service: orders.service, types: orders.types },
        { name: "northwind", service: northwind.service, types: northwind.types },
      ],
    });
    // Both services have an entity type named Customer and one named Order.
    const sapCustomers = factory("/odata/orders/CustomerSet") as ODataClient;
    const northwindCustomers = factory("/odata/northwind/Customers") as ODataClient;
    expect(sapCustomers.type).toBe(orders.types.Customer);
    expect(northwindCustomers.type).toBe(northwind.types.Customer);

    await sapCustomers.query({ controls: { $limit: 5 } } as never);
    await northwindCustomers.query({ controls: { $limit: 5 } } as never);
    expect(orders.net.urls()).toEqual([`${GATEWAY_ROOT}/CustomerSet?$top=5`]);
    expect(northwind.net.urls()).toEqual([`${NORTHWIND_V2}/Customers?$top=5`]);
    expect((await sapCustomers.meta()).primaryKeys).toEqual(["CustomerId"]);
    expect((await northwindCustomers.meta()).primaryKeys).toEqual(["CustomerID"]);
  });
});

describe("createODataClientFactory: registration", () => {
  it("stamps db.http.path onto every entity set type, once", () => {
    const fixture = gateway([], "orders");
    const set = vi.spyOn(fixture.types.Order!.metadata, "set");
    const services = [{ name: "orders", service: fixture.service, types: fixture.types }];
    createODataClientFactory({ services });
    expect(fixture.types.Order!.metadata.get(HTTP_PATH)).toBe("/odata/orders/OrderSet");
    expect(fixture.types.OrderItem!.metadata.get(HTTP_PATH)).toBe("/odata/orders/OrderItemSet");
    expect(fixture.types.Customer!.metadata.get(HTTP_PATH)).toBe("/odata/orders/CustomerSet");
    expect(set).toHaveBeenCalledTimes(1);

    // The same registration again (a second factory, a hot reload) writes nothing.
    createODataClientFactory({ services });
    expect(set).toHaveBeenCalledTimes(1);
    // Under another prefix the type is re-pointed: a type carries one URL.
    createODataClientFactory({ services, prefix: "/sap" });
    expect(fixture.types.Order!.metadata.get(HTTP_PATH)).toBe("/sap/orders/OrderSet");
  });

  it("takes the whole result of buildServiceTypes and ignores what is no entity set type", () => {
    const fixture = gateway([], "orders");
    const whole = createODataClientFactory({
      services: [
        {
          name: "orders",
          service: fixture.service,
          types: { types: fixture.types, plan: { skipped: [] } },
        },
      ],
    });
    expect(whole("/odata/orders/OrderSet")).toBeInstanceOf(ODataClient);

    const module = { ...fixture.types, default: undefined, VERSION: "1", helper: () => 1 };
    const mixed = createODataClientFactory({
      services: [{ name: "orders", service: fixture.service, types: module }],
    });
    expect(mixed("/odata/orders/CustomerSet")).toBeInstanceOf(ODataClient);
  });

  it("refuses a service registered twice and types of another service", () => {
    const orders = gateway([], "orders");
    const northwind = northwindV2([], "northwind");
    const registration = { name: "orders", service: orders.service, types: orders.types };
    expect(() => createODataClientFactory({ services: [registration, registration] })).toThrow(
      'Service "orders" is registered twice',
    );
    expect(() =>
      createODataClientFactory({
        services: [{ name: "orders", service: orders.service, types: northwind.types }],
      }),
    ).toThrow(/is for entity set "Categories", which the service model does not have/);
  });

  it("serves the compiled .as module exactly like the types built at runtime", async () => {
    const runtime = gateway([], "orders");
    const compiled = await compileService(gatewayModel(), "orders");
    const factory = createODataClientFactory({
      services: [{ name: "orders", service: runtime.service, types: compiled }],
    });
    const fromRuntime = createODataClientFactory({
      services: [{ name: "orders", service: runtime.service, types: runtime.types }],
    });
    for (const entitySet of ["OrderSet", "OrderItemSet", "CustomerSet"]) {
      const url = `/odata/orders/${entitySet}`;
      const meta = await factory(url).meta();
      expect(meta, entitySet).toEqual(await fromRuntime(url).meta());
    }
    // A form built from the compiled type finds its value help through the stamped URL.
    const Order = compiled.Order as TAtscriptAnnotatedType;
    const OrderItem = compiled.OrderItem as TAtscriptAnnotatedType;
    expect(Order.metadata.get(HTTP_PATH)).toBe("/odata/orders/OrderSet");
    expect(extractValueHelp(propOf(OrderItem, "OrderId"))).toEqual({
      url: "/odata/orders/OrderSet",
      targetField: "OrderId",
    });
    expect(extractValueHelp(propOf(Order, "CustomerId"))).toEqual({
      url: "/odata/orders/CustomerSet",
      targetField: "CustomerId",
      columns: ["CustomerId", "City"],
    });
  });
});

describe("createODataClientFactory: the options atscript-ui passes", () => {
  it("sends the locale as Accept-Language, unless told to ignore it", async () => {
    const sent = ordersFactory([v2Rows([]), v2Rows([])]);
    await sent.factory("/odata/orders/CustomerSet", { locale: "de" }).query();
    await sent.factory("/odata/orders/CustomerSet").query();
    expect(sent.net.calls[0]!.headers["accept-language"]).toBe("de");
    expect(sent.net.calls[1]!.headers).not.toHaveProperty("accept-language");

    const fixture = gateway([v2Rows([])], "orders");
    const ignoring = createODataClientFactory({
      services: [{ name: "orders", service: fixture.service, types: fixture.types }],
      locale: "ignore",
    });
    await ignoring("/odata/orders/CustomerSet", { locale: "de" }).query();
    expect(fixture.net.calls[0]!.headers).not.toHaveProperty("accept-language");
  });

  it("accepts metaStore and metaKey and needs neither: the metadata is not fetched", async () => {
    const { factory, net } = ordersFactory();
    const store = new MetaStore();
    const client = factory("/odata/orders/OrderSet", { metaStore: store, metaKey: "orders" });
    await client.meta();
    expect(client.metaStore).toBeUndefined();
    expect(store.size).toBe(0);
    expect(factory("/odata/orders/OrderSet", { metaStore: false }).metaStore).toBeUndefined();
    expect(net.calls).toEqual([]);
  });

  it("applies queryLimit and call defaults to every client", async () => {
    const fixture = gateway([v2Rows([])], "orders");
    const factory = createODataClientFactory({
      services: [{ name: "orders", service: fixture.service, types: fixture.types }],
      queryLimit: 50,
      call: { headers: { "x-app": "demo" } },
    });
    const client = factory("/odata/orders/CustomerSet");
    await client.query();
    expect(fixture.net.urls()).toEqual([`${GATEWAY_ROOT}/CustomerSet?$top=50`]);
    expect(fixture.net.calls[0]!.headers["x-app"]).toBe("demo");
  });
});

describe("value help through atscript-ui", () => {
  it("finds the target of a foreign key in the served metadata", async () => {
    const { factory } = ordersFactory();
    const def = createTableDef(await factory("/odata/orders/OrderItemSet").meta());
    const orderId = def.columns.find((c) => c.path === "OrderId")!;
    expect(orderId.type).toBe("ref");
    expect(orderId.valueHelpInfo).toEqual({
      url: "/odata/orders/OrderSet",
      targetField: "OrderId",
    });
  });

  it("serves a whole value list as atscript-ui reads it: host filter, fills, columns, dropdown, text", async () => {
    // The Gateway value list of Order/CustomerId as the service declares it, with a customer
    // name the client may write (so the pick fills it) and fixed values.
    const full = model("gateway-v2-synthetic.xml");
    const order = full.entityTypes["ZDEMO_ORDERS_SRV.Order"]!;
    order.properties.CustomerName!.computed = false;
    order.properties.CustomerId!.valueListFixed = true;
    const { service, types } = fixture(full, GATEWAY_ROOT, [], {}, "orders");
    const factory = createODataClientFactory({ services: [{ name: "orders", service, types }] });
    const meta = await factory("/odata/orders/OrderSet").meta();

    const column = createTableDef(meta).columns.find((c) => c.path === "CustomerId")!;
    expect(column.valueHelpInfo).toEqual({
      url: "/odata/orders/CustomerSet",
      targetField: "CustomerId",
      // In Country: the form's Country narrows the picker; the filter bar lists every customer.
      hostFilter: [{ target: "Country", local: "Country" }],
      fill: [{ local: "CustomerName", target: "CustomerName" }],
      columns: ["CustomerId", "CustomerName", "Country", "City"],
    });
    // sap:text with UI.TextArrangement TextFirst.
    expect(column.valueLabel).toEqual({ path: "CustomerName", arrangement: "textKey" });
    // sap:value-list="fixed-values": a dropdown in forms.
    const form = createFormDef(deserializeServedType(meta.type));
    expect(form.fields.find((f) => f.path === "CustomerId")!.type).toBe("select");
  });

  it("finds the target of a @ui.valueHelp binding and resolves its key and label", async () => {
    const { factory } = ordersFactory();
    const def = createTableDef(await factory("/odata/orders/OrderSet").meta());
    const customerId = def.columns.find((c) => c.path === "CustomerId")!;
    expect(customerId.valueHelpInfo).toEqual({
      url: "/odata/orders/CustomerSet",
      targetField: "CustomerId",
      columns: ["CustomerId", "City"],
    });

    const resolved = await resolveValueHelp(customerId.valueHelpInfo!.url, {
      clientFactory: factory,
    });
    expect(resolved).toMatchObject({
      url: "/odata/orders/CustomerSet",
      primaryKeys: ["CustomerId"],
      // No @ui.dict.label yet: atscript-ui takes the first text field that is no key.
      labelField: "CustomerName",
      descrField: undefined,
      attrFields: [],
      filterableFields: ["CustomerId", "CustomerName", "Country", "City"],
      sortableFields: ["CustomerId", "CustomerName", "Country", "City"],
      searchable: true,
    });
  });

  it("searches a searchable target with the service's free-text search", async () => {
    const { factory, net } = ordersFactory([v2Rows([{ CustomerId: "C1", CustomerName: "Acme" }])]);
    const url = "/odata/orders/CustomerSet";
    const resolved = await resolveValueHelp(url, { clientFactory: factory });
    const help = new ValueHelpClient(factory(url));
    const result = await help.search(resolved, { text: "ac", valueField: "CustomerId" });
    expect(result.items).toEqual([{ CustomerId: "C1", CustomerName: "Acme" }]);
    expect(net.urls()).toEqual([
      `${GATEWAY_ROOT}/CustomerSet?$top=20&$select=CustomerId,CustomerName&search=ac`,
    ]);
  });

  // What atscript-ui sends for a target without free-text search: `$or` of `/^text/i` on the
  // fields and the text as the exact key. Each dialect writes the prefix match its own way.
  const prefixSearches: [string, (field: string, term: string) => string][] = [
    ["sap", (field, term) => `startswith(${field},'${term}')`],
    ["standard", (field, term) => `startswith(tolower(${field}),tolower('${term}'))`],
  ];

  it.each(prefixSearches)(
    'searches a target without free-text search in the "%s" dialect: prefix on the texts, a numeric key exactly',
    async (dialect, startsWith) => {
      const northwind = northwindV2(
        [v2Rows([]), v2Rows([]), v2Rows([])],
        "northwind",
        dialect as "sap" | "standard",
      );
      const factory = createODataClientFactory({
        services: [{ name: "northwind", service: northwind.service, types: northwind.types }],
      });
      const customers = "/odata/northwind/Customers";
      const resolved = await resolveValueHelp(customers, { clientFactory: factory });
      expect(resolved).toMatchObject({
        primaryKeys: ["CustomerID"],
        labelField: "CompanyName",
        searchable: false,
      });
      const help = new ValueHelpClient(factory(customers));
      await help.search(resolved, { text: "Al (x)" });
      // The initial list of a picker: no text, the first 20.
      await help.search(resolved);

      // A numeric key: digits are matched exactly as a number.
      const orders = "/odata/northwind/Orders";
      const orderHelp = await resolveValueHelp(orders, { clientFactory: factory });
      await new ValueHelpClient(factory(orders)).search(orderHelp, { text: "10248" });
      expect(northwind.net.urls()).toEqual([
        `${NORTHWIND_V2}/Customers?$top=20` +
          `&$filter=(${startsWith("CompanyName", "Al (x)")} or ${startsWith("CustomerID", "Al (x)")})` +
          "&$select=CustomerID,CompanyName",
        `${NORTHWIND_V2}/Customers?$top=20&$select=CustomerID,CompanyName`,
        `${NORTHWIND_V2}/Orders?$top=20` +
          // The label atscript-ui falls back to is the first text field: here the customer key.
          `&$filter=(${startsWith("CustomerID", "10248")} or OrderID eq 10248)` +
          "&$select=OrderID,CustomerID",
      ]);
    },
  );

  it("leaves a numeric key out of the search when the text typed cannot be a value of it", async () => {
    // atscript-ui 0.1.205 compares the key with the text only when the text is a value of it.
    const northwind = northwindV2([v2Rows([])], "northwind");
    const factory = createODataClientFactory({
      services: [{ name: "northwind", service: northwind.service, types: northwind.types }],
    });
    const orders = "/odata/northwind/Orders";
    const resolved = await resolveValueHelp(orders, { clientFactory: factory });
    await new ValueHelpClient(factory(orders)).search(resolved, { text: "Vins" });
    expect(northwind.net.urls()).toEqual([
      `${NORTHWIND_V2}/Orders?$top=20` +
        "&$filter=startswith(tolower(CustomerID),tolower('Vins'))" +
        "&$select=OrderID,CustomerID",
    ]);
    // The comparison itself stays a 400, as an atscript-db backend answers it.
    const error = (await rejection(() =>
      factory(orders).query({ filter: { OrderID: "Vins" } } as never),
    )) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(400);
    expect(error.body.code).toBe("INVALID_QUERY");
    expect(error.errors[0]!.path).toBe("OrderID");
    expect(northwind.net.urls()).toHaveLength(1);
  });
});

/** The root of a value-help service of the fixture, as the transport calls it. */
const rootOf = (service: string, property: string) =>
  `/sap/opu/odata4/sap/zdemo_vh_orders/srvd_f4/sap/${service}/0001;ps='srvd-zdemo_vh_orders-0001';va='com.sap.gateway.srvd.zdemo_vh_orders.v0001.et-zdemo_order.${property}'`;

describe("value helps of value-help services (Common.ValueListReferences)", () => {
  /** The service over `serviceModel`, and the types generated with the value-help documents. */
  const ordersVh = (script: Reply[] = [], serviceModel = valueHelpModel()) => {
    const { service, net } = fixture(serviceModel, ORDERS_ROOT, script, {}, "orders");
    const { types } = buildServiceTypes(valueHelpModel(), { service: "orders" });
    return { service, net, types };
  };
  const country = vhKey("zdemo_country_vh");
  const countryUrl = `/odata/orders/${encodeURIComponent(country)}/ZDEMO_COUNTRY_VH`;

  it("registers the sets of the service's value-help services, each read at its own root", () => {
    const { service, types } = ordersVh();
    const factory = createODataClientFactory({ services: [{ name: "orders", service, types }] });

    expect(types.ZDEMO_COUNTRY_VHType!.metadata.get(HTTP_PATH)).toBe(countryUrl);
    expect(factory.urlOf("orders", "ZDEMO_COUNTRY_VH", country)).toBe(countryUrl);
    expect(factory.urlOf("orders", "ZDEMO_COUNTRY_VH")).toBeUndefined();
    expect(factory.resolve(countryUrl)).toEqual({
      service: "orders",
      entitySet: "ZDEMO_COUNTRY_VH",
      valueHelpService: country,
    });
    expect(factory.urlOf(types.ZDEMO_COUNTRY_VHType!)).toBe(countryUrl);
    expect(factory.client(types.ZDEMO_COUNTRY_VHType!).service).toBe(
      service.valueHelpService(country),
    );
    const client = factory(countryUrl) as ODataClient;
    expect(client).toBeInstanceOf(ODataClient);
    expect(client.service).toBe(service.valueHelpService(country));
    expect(client.service.transport.root).toBe(rootOf("zdemo_country_vh", "country"));
    expect(client.type).toBe(types.ZDEMO_COUNTRY_VHType);
  });

  it("points every binding of the service to the set's URL, and reads the set there", async () => {
    const { service, types, net } = ordersVh([
      v4Rows([{ Customer: "C1", Name: "Acme", City: "Berlin" }]),
    ]);
    const factory = createODataClientFactory({ services: [{ name: "orders", service, types }] });
    const meta = await factory("/odata/orders/Orders").meta();
    const columns = createTableDef(meta).columns;
    const info = (path: string) => columns.find((c) => c.path === path)!.valueHelpInfo;

    expect(info("Country")).toEqual({
      url: countryUrl,
      targetField: "Country",
      columns: ["Country", "CountryName"],
    });
    // Another property's reference to the same value-help service: the same set and URL.
    expect(info("ShipCountry")).toEqual({ url: countryUrl, targetField: "Country" });
    expect(info("CustomerId")).toEqual({
      url: `/odata/orders/${encodeURIComponent(vhKey("zdemo_customer_vh"))}/ZDEMO_CUSTOMER_VH`,
      targetField: "Customer",
      fill: [{ local: "CustomerName", target: "Name" }],
      columns: ["Customer", "Name", "City"],
    });
    const form = createFormDef(deserializeServedType(meta.type));
    expect(form.fields.find((f) => f.path === "Status")!.type).toBe("select");

    const url = info("CustomerId")!.url;
    const resolved = await resolveValueHelp(url, { clientFactory: factory });
    expect(resolved).toMatchObject({ primaryKeys: ["Customer"], searchable: true });
    const result = await new ValueHelpClient(factory(url)).search(resolved, { text: "ac" });
    // The service sent the city unasked.
    expect(result.items).toEqual([{ Customer: "C1", Name: "Acme" }]);
    expect(net.urls()).toEqual([
      `${rootOf("zdemo_customer_vh", "customerid")}/ZDEMO_CUSTOMER_VH?$top=20&$select=Customer,Name&$search=ac`,
    ]);
  });

  it("refuses the types of a value-help service the service's model does not hold", () => {
    // The service created from the $metadata alone, not from the generated model module.
    const { service, types } = ordersVh([], valueHelpModel(false));
    expect(() =>
      createODataClientFactory({ services: [{ name: "orders", service, types }] }),
    ).toThrow(
      /is of value-help service "\.\.\/.*zdemo_customer_vh\/0001", which the service model does not have/,
    );
  });
});

describe("atscript-ui's meta cache", () => {
  function inBrowser(factory: ODataClientFactory) {
    // The cache only exists in a browser.
    vi.stubGlobal("window", {});
    const spy = vi.fn<ClientFactory>((url, options) => factory(url, options));
    setDefaultClientFactory(spy);
    return spy;
  }

  it("keeps one client and one metadata per URL", async () => {
    const { factory } = ordersFactory();
    const created = inBrowser(factory);
    const url = "/odata/orders/OrderSet";
    const entry = getMetaEntry(url);
    expect(getMetaEntry(url)).toBe(entry);
    expect(created).toHaveBeenCalledTimes(1);
    expect(entry.client).toBeInstanceOf(ODataClient);
    const def = await getMetaTableDef(entry);
    expect(def.columns.length).toBeGreaterThan(10);
    expect(await getMetaTableDef(getMetaEntry(url))).toBe(def);
  });

  it("shares the deserialized type between the locales of one URL through the ETag", async () => {
    const { factory } = ordersFactory();
    const created = inBrowser(factory);
    const url = "/odata/orders/OrderSet";
    const german = getMetaEntry(url, undefined, { texts: texts("de") });
    const english = getMetaEntry(url, undefined, { texts: texts("en") });
    expect(english).not.toBe(german);
    expect(created.mock.calls).toEqual([
      [url, { locale: "de" }],
      [url, { locale: "en" }],
    ]);
    expect(german.client.metaEtag()).toBe(english.client.metaEtag());
    expect(await english.type).toBe(await german.type);
    // Another entity set has other metadata and its own type.
    const customers = getMetaEntry("/odata/orders/CustomerSet", undefined, { texts: texts("de") });
    expect(await customers.type).not.toBe(await german.type);
  });

  it("creates a new client after the cache is reset", async () => {
    const { factory } = ordersFactory([empty(200)]);
    const created = inBrowser(factory);
    const url = "/odata/orders/OrderSet";
    const entry = getMetaEntry(url);
    await entry.meta;
    const etag = entry.client.metaEtag();
    resetMetaCache();
    // The reset invalidated the client's own copy too.
    expect(entry.client.metaEtag()).toBeUndefined();
    const next = getMetaEntry(url);
    expect(next).not.toBe(entry);
    expect(created).toHaveBeenCalledTimes(2);
    await next.meta;
    expect(next.client.metaEtag()).toBe(etag);
  });

  it("routes a value-help target through the same factory and cache", async () => {
    const { factory } = ordersFactory();
    const created = inBrowser(factory);
    const def = await getMetaTableDef(getMetaEntry("/odata/orders/OrderSet"));
    const info = def.columns.find((c) => c.path === "CustomerId")!.valueHelpInfo!;
    const resolved = await resolveValueHelp(info.url);
    expect(await resolveValueHelp(info.url)).toBe(resolved);
    expect(created.mock.calls.map(([url]) => url)).toEqual([
      "/odata/orders/OrderSet",
      "/odata/orders/CustomerSet",
    ]);
  });

  it("asks for no meta store outside a browser, and gets a working client", async () => {
    const { factory } = ordersFactory();
    const created = vi.fn<ClientFactory>((url, options) => factory(url, options));
    const entry = getMetaEntry("/odata/orders/OrderSet", created);
    expect(created.mock.calls).toEqual([["/odata/orders/OrderSet", { metaStore: false }]]);
    expect((await entry.meta).primaryKeys).toEqual(["OrderId"]);
    expect(getMetaEntry("/odata/orders/OrderSet", created)).not.toBe(entry);
  });
});

describe("live registrations", () => {
  const ROOT = "https://sap.example.com/sap/opu/odata/sap/ZDEMO_ORDERS_SRV";
  const XML = fixtureXml("gateway-v2-synthetic.xml");

  it("read $metadata on the first call, build the types without a model and serve them", async () => {
    const net = scriptedFetch(text(XML, "application/xml"), v2Rows([{ CustomerId: "C1" }]));
    const factory = createODataClientFactory({
      services: [{ name: "orders", baseUrl: ROOT, fetch: net.fetch }],
    });
    // Nothing is read before a client is used.
    const client = factory("/odata/orders/CustomerSet");
    expect(client).toBeInstanceOf(ODataClient);
    expect(net.urls()).toEqual([]);
    expect(await client.query({ controls: { $limit: 1 } } as never)).toEqual([
      { CustomerId: "C1" },
    ]);
    expect(net.urls()).toEqual([`${ROOT}/$metadata`, `${ROOT}/CustomerSet?$top=1`]);

    const { orders } = await factory.connect();
    expect(orders!.service.model.version).toBe("v2");
    // The operation types (`<Name>Params`) after the others.
    expect(Object.keys(orders!.types)).toEqual([
      "Order",
      "OrderItem",
      "Customer",
      "ReleaseOrderParams",
      "GetOpenOrderCountParams",
    ]);
    expect(orders!.types.Order!.metadata.get("db.space" as never)).toBe("orders");
    expect(orders!.types.Order!.metadata.get(HTTP_PATH)).toBe("/odata/orders/OrderSet");
    expect(orders!.plan!.skipped.length).toBeGreaterThan(0);
    expect(net.urls()).toHaveLength(2);
  });

  it("take search: false: a v4 set the metadata does not declare searchable serves no search", async () => {
    const root = "https://services.example.com/V4/Northwind.svc";
    const v4 = fixtureXml("northwind-v4.xml");
    const meta = async (search?: false) => {
      const net = scriptedFetch(text(v4, "application/xml"));
      const factory = createODataClientFactory({
        services: [
          { name: "nw", baseUrl: root, fetch: net.fetch, ...(search === false ? { search } : {}) },
        ],
      });
      return factory("/odata/nw/Orders").meta();
    };
    expect((await meta()).searchable).toBe(true);
    expect(await meta(false)).toMatchObject({ searchable: false, searchIndexes: [] });
  });

  it("read the value-help documents the $metadata references, and serve their sets", async () => {
    const dir = new URL("../../../odata/src/__tests__/fixtures/value-helps/", import.meta.url);
    const read = (file: string) => readFileSync(new URL(file, dir), "utf8");
    const base = "https://sap.example.com/sap/opu/odata4/sap/zdemo_vh_orders";
    const root = `${base}/srvd/sap/zdemo_vh_orders/0001`;
    // Each document is answered by the property in its URL's `va` parameter.
    const route = (call: { url: string }): Response => {
      if (call.url === `${root}/$metadata`) return text(read("orders.xml"), "application/xml");
      const property = /\.(\w+)'\/\$metadata$/.exec(call.url)?.[1];
      return property && property !== "carrier" && property !== "regionalt"
        ? text(read(`${property}.xml`), "application/xml")
        : v4Rows([{ Country: "DE", CountryName: "Germany" }]);
    };
    const net = scriptedFetch(...Array.from({ length: 9 }, () => route));
    const factory = createODataClientFactory({
      services: [{ name: "orders", baseUrl: root, fetch: net.fetch }],
    });
    const url = factory.urlOf("orders", "ZDEMO_COUNTRY_VH", vhKey("zdemo_country_vh"))!;
    const rows = await factory(url).query({ controls: { $limit: 1 } } as never);
    expect(rows).toEqual([{ Country: "DE", CountryName: "Germany" }]);
    expect(net.urls().at(-1)).toBe(
      `${base}/srvd_f4/sap/zdemo_country_vh/0001;ps='srvd-zdemo_vh_orders-0001';va='com.sap.gateway.srvd.zdemo_vh_orders.v0001.et-zdemo_order.country'/ZDEMO_COUNTRY_VH?$top=1`,
    );
    expect(Object.keys((await factory.connect()).orders!.types)).toContain("ZDEMO_COUNTRY_VHType");
  });

  it("limit the types to the entity sets asked for; once read, another set is not theirs", async () => {
    const net = scriptedFetch(text(XML, "application/xml"));
    const factory = createODataClientFactory({
      services: [{ name: "orders", baseUrl: ROOT, fetch: net.fetch, entitySets: ["CustomerSet"] }],
    });
    const before = factory("/odata/orders/OrderSet");
    const { orders } = await factory.connect();
    // An unbound operation is selected with any entity set: its types are in the closure.
    expect(Object.keys(orders!.types)).toEqual(["Customer", "GetOpenOrderCountParams"]);
    expect(factory("/odata/orders/CustomerSet")).toBeInstanceOf(ODataClient);
    // Once read, a type of a set the service does not serve has no URL.
    const order = {
      __is_atscript_annotated_type: true,
      metadata: new Map([
        ["db.table", "OrderSet"],
        ["db.space", "orders"],
      ]),
    };
    expect(() => factory.urlOf(order as never)).toThrow(
      'urlOf(OrderSet): service "orders" has no entity set "OrderSet"; the live service may have dropped it',
    );
    // A client of the set answers 404, made before the service was read or after.
    for (const client of [before, factory("/odata/orders/OrderSet")]) {
      const missing = (await rejection(() => client.count())) as ClientError;
      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({ message: "Not found", statusCode: 404, code: "NOT_FOUND" });
    }
  });

  it("answer every URL of theirs: a set the live service dropped is 404 after connect() too, never the fallback's", async () => {
    // The live service has no CustomerSet; the application still names it.
    const live = XML.replace(/<EntitySet Name="CustomerSet"[^>]*\/>/, "");
    expect(live).not.toBe(XML);
    const net = scriptedFetch(text(live, "application/xml"));
    const fallback = vi.fn<ClientFactory>((url, options) => new Client(url, options));
    const factory = createODataClientFactory({
      services: [{ name: "orders", baseUrl: ROOT, fetch: net.fetch }],
      fallback,
    });
    await factory.connect();

    const url = "/odata/orders/CustomerSet";
    const client = factory(url);
    expect(client).toBeInstanceOf(ODataClient);
    expect(factory.resolve(url)).toEqual({ service: "orders", entitySet: "CustomerSet" });
    for (const call of [
      () => client.query(),
      () => client.meta(),
      () => client.insert({ CustomerId: "C1" } as never),
    ]) {
      const error = (await rejection(call)) as ClientError;
      expect(error).toBeInstanceOf(ClientError);
      // moost-db's body, as a Moost server answers a set gone live.
      expect(error.body).toEqual({ message: "Not found", statusCode: 404, code: "NOT_FOUND" });
    }
    expect(fallback).not.toHaveBeenCalled();
    expect(net.urls()).toEqual([`${ROOT}/$metadata`]);
  });

  it("report a login page as 401 and a refused read with its status, and read again next time", async () => {
    const net = scriptedFetch(
      text("<html><head><title>Sign in</title></head></html>", "text/html"),
      json({ error: { message: "Forbidden" } }, { status: 403 }),
      text(XML, "application/xml"),
      v2Rows([]),
    );
    const factory = createODataClientFactory({
      services: [{ name: "orders", baseUrl: ROOT, fetch: net.fetch }],
    });
    const unauthenticated = (await rejection(() => factory.connect())) as ClientError;
    expect(unauthenticated).toBeInstanceOf(ClientError);
    expect(unauthenticated.status).toBe(401);
    const client = factory("/odata/orders/CustomerSet");
    const forbidden = (await rejection(() => client.query())) as ClientError;
    expect(forbidden.status).toBe(403);
    expect(await client.query()).toEqual([]);
  });

  it("answer an answer that is no $metadata document with a TransportError", async () => {
    const net = scriptedFetch(text("<nope/>", "application/xml"));
    const factory = createODataClientFactory({
      services: [{ name: "orders", baseUrl: ROOT, fetch: net.fetch }],
    });
    expect(await rejection(() => factory.connect())).toBeInstanceOf(TransportError);
  });

  it("make the generated module's types live: as compiled on matching documents, rebuilt otherwise", async () => {
    // As saved: the fast path, the classes untouched.
    const saved = await generateService(XML, "orders", "EN");
    const net = scriptedFetch(text(XML, "application/xml"), v2Rows([{ CustomerId: "C1" }]));
    const factory = createODataClientFactory({
      services: [{ baseUrl: ROOT, fetch: net.fetch, model: saved.model, types: saved.types }],
    });
    const { orders } = await factory.connect();
    expect(orders!.fast).toBe(true);
    expect(orders!.types.Customer).toBe(saved.types.Customer);
    expect(net.calls[0]!.headers["accept-language"]).toBe("EN");
    expect(net.urls()[0]).toBe(`${ROOT}/$metadata?sap-language=EN`);
    expect((saved.types.Customer as TAtscriptAnnotatedType).metadata.get(HTTP_PATH)).toBe(
      "/odata/orders/CustomerSet",
    );

    // Changed live: the same classes, rebuilt; the client's meta serves them.
    const live = XML.replace(
      '<Property Name="CustomerName" Type="Edm.String" MaxLength="40" sap:label="Name" />',
      '<Property Name="CustomerName" Type="Edm.String" MaxLength="99" sap:label="Name" />',
    );
    expect(live).not.toBe(XML);
    const changed = await generateService(XML, "orders", "EN");
    const factory2 = createODataClientFactory({
      services: [
        {
          baseUrl: ROOT,
          fetch: scriptedFetch(text(live, "application/xml")).fetch,
          model: changed.model,
          types: changed.types,
        },
      ],
    });
    const meta = await factory2("/odata/orders/CustomerSet").meta();
    const customer = changed.types.Customer as TAtscriptAnnotatedType<TAtscriptTypeObject>;
    expect(
      customer.type.props.get("CustomerName")!.metadata.get("expect.maxLength" as never),
    ).toEqual({
      length: 99,
    });
    const served = deserializeServedType(meta.type) as TAtscriptAnnotatedType<TAtscriptTypeObject>;
    expect(
      served.type.props.get("CustomerName")!.metadata.get("expect.maxLength" as never),
    ).toEqual({
      length: 99,
    });
  });

  it("run on a changed $metadata as it is: no drift report, nothing logged, the live types built", async () => {
    // A property longer and one gone live: the browser does not compare, it builds the live types.
    const live = XML.replace(
      '<Property Name="CustomerName" Type="Edm.String" MaxLength="40" sap:label="Name" />',
      '<Property Name="CustomerName" Type="Edm.String" MaxLength="99" sap:label="Name" />',
    ).replace(/<Property Name="City"[^>]*\/>/, "");
    expect(live).not.toBe(XML);
    const saved = await generateService(XML, "orders", "EN");
    const onDrift = vi.fn();
    const logged = (["warn", "log", "info", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    try {
      const factory = createODataClientFactory({
        services: [
          // `onDrift` is no option of a browser registration; one passed anyway is not called.
          {
            baseUrl: ROOT,
            fetch: scriptedFetch(text(live, "application/xml")).fetch,
            model: saved.model,
            types: saved.types,
            onDrift,
          } as never,
        ],
      });
      const { orders } = await factory.connect();
      expect(orders!.fast).toBe(false);
      expect(orders).not.toHaveProperty("drift");
      expect(onDrift).not.toHaveBeenCalled();
      for (const spy of logged) expect(spy).not.toHaveBeenCalled();
      const customer = saved.types.Customer as TAtscriptAnnotatedType<TAtscriptTypeObject>;
      expect(orders!.types.Customer).toBe(customer);
      expect(
        customer.type.props.get("CustomerName")!.metadata.get("expect.maxLength" as never),
      ).toEqual({ length: 99 });
      expect(customer.type.props.has("City")).toBe(false);
    } finally {
      for (const spy of logged) spy.mockRestore();
    }
  });
});
