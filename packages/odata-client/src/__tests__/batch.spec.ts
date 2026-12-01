import { ClientError, VersionMismatchError, type PageResult } from "@atscript/db-client";
import { buildServiceTypes, createODataService, type ServiceModel } from "@atscript/odata";
import { describe, expect, it } from "vite-plus/test";

import {
  server,
  type Handler,
  type Received,
  type Server,
} from "../../../odata/src/__tests__/batch-server";
import { viewOf } from "../../../odata/src/__tests__/view-type";
import { createODataClientFactory, type ODataClient } from "../index";
import {
  empty,
  fixtureXml,
  gatewayModel,
  GATEWAY_ROOT,
  json,
  ORDERS_ROOT,
  rejection,
  text,
  valueHelpModel,
  vhKey,
} from "./helpers";

const ETAG = "W/\"datetime'2024-01-31T10%3A20%3A30.1230000'\"";
const STALE = 'W/"stale"';
const CURRENT = 'W/"current"';

/** A Gateway v2 order as the service sends it. */
const orderWire = (id: string, etag = ETAG): Record<string, unknown> => ({
  __metadata: { uri: `${GATEWAY_ROOT}/OrderSet('${id}')`, type: "ZDEMO_ORDERS_SRV.Order", etag },
  OrderId: id,
  CustomerId: "C1",
  CustomerName: "Acme Corp",
  Country: "DE",
  Status: "",
  NetAmount: "1234.50",
  Currency: "EUR",
  ChangedAt: "/Date(1706696430123)/",
});

const v2Error = (status: number, message: string, headers: Record<string, string> = {}): Response =>
  json({ error: { code: "E", message: { lang: "en", value: message } } }, { status, headers });

/** Orders the service has: `3` is changed by someone else whenever it is written. */
const ORDERS = new Set(["1", "2", "3"]);

/**
 * The Gateway service: its `$metadata` (`edit`ed), orders `1` to `3` (`404` for any other),
 * customers, and order updates and deletes: a stale `If-Match` is a `412`, and so is every write
 * of order `3`; a country `XX` a `400`; a missing order a `404`.
 */
const serviceWith =
  (edit: (xml: string) => string = (xml) => xml): Handler =>
  (request: Received) => {
    const { method, resource } = request;
    if (method === "GET" && resource === "$metadata") {
      return text(edit(fixtureXml("gateway-v2-synthetic.xml")), "application/xml");
    }
    return gatewayService(request);
  };

const gatewayService: Handler = (request: Received) => {
  const { method, resource } = request;
  if (method === "GET" && resource === "$metadata") {
    return text(fixtureXml("gateway-v2-synthetic.xml"), "application/xml");
  }
  const single = /^OrderSet\(OrderId='([^']+)'\)/.exec(resource);
  if (single && !ORDERS.has(single[1]!)) return v2Error(404, "Resource not found");
  if (method === "GET" && single) {
    return json({ d: orderWire(single[1]!, request.headers["x-current"] ?? CURRENT) });
  }
  if (method === "GET" && resource.startsWith("OrderSet/$count")) return text("2");
  if (method === "GET" && resource.startsWith("OrderSet")) {
    return json({ d: { __count: "2", results: [orderWire("1"), orderWire("2")] } });
  }
  if (method === "GET" && resource.startsWith("CustomerSet")) {
    return json({ d: { results: [{ CustomerId: "C1", CustomerName: "Acme Corp" }] } });
  }
  if ((method === "MERGE" || method === "DELETE") && single) {
    if (request.headers["if-match"] === STALE || single[1] === "3") {
      return v2Error(412, "Precondition failed", { etag: CURRENT });
    }
    if (request.body?.includes('"XX"')) return v2Error(400, "No such country");
    return empty(204, { etag: 'W/"new"' });
  }
  return v2Error(599, `Unscripted: ${method} ${resource}`);
};

/** The Gateway service without optimistic concurrency, its orders deletable. */
const withoutETags = (xml: string): string =>
  xml
    .replace(' ConcurrencyMode="Fixed"', "")
    .replace(/(sap:label="Orders")\s+sap:deletable="false"/, "$1");

/** A factory over a live registration of the Gateway service, read from `net`. */
async function liveFactory(
  options: { batch?: false } = {},
  serverOptions?: { batch?: false },
  edit?: (xml: string) => string,
) {
  const net = server(GATEWAY_ROOT, serviceWith(edit), serverOptions);
  const factory = createODataClientFactory({
    services: [{ name: "orders", baseUrl: GATEWAY_ROOT, fetch: net.fetch, ...options }],
  });
  await factory.connect();
  net.log.length = 0;
  net.headers.length = 0;
  const client = (entitySet: string) => factory(`/odata/orders/${entitySet}`) as ODataClient;
  return { net, factory, orders: client("OrderSet"), customers: client("CustomerSet") };
}

/** What an app shows on a table page with its value-help dropdowns, in one pass. */
const tablePass = (orders: ODataClient, customers: ODataClient, opts?: object) => [
  orders.pages({ filter: { CustomerId: "C1" } }, 1, 2, opts),
  customers.query({ controls: { $select: ["CustomerId", "CustomerName"] } }, opts),
  customers.query({ filter: { CustomerName: "Acme Corp" } }, opts),
];

const withoutToken = (log: string[]) => log.filter((line) => line !== "HEAD ");

describe("auto-batching of the browser client factory", () => {
  it("sends a table page and its value-help dropdowns, read in one pass, as one $batch", async () => {
    const { net, orders, customers } = await liveFactory();
    const [page, all, acme] = (await Promise.all(tablePass(orders, customers))) as [
      PageResult<Record<string, unknown>>,
      unknown[],
      unknown[],
    ];

    expect(page.count).toBe(2);
    expect(page.data.map((row) => row.OrderId)).toEqual(["1", "2"]);
    expect(all).toEqual([{ CustomerId: "C1", CustomerName: "Acme Corp" }]);
    expect(acme).toHaveLength(1);
    expect(net.log).toEqual(["HEAD ", "POST $batch"]);
    expect(net.batches).toHaveLength(1);
    expect(net.batches[0]!.map((part) => (part as string).split("?")[0])).toEqual([
      "GET OrderSet",
      "GET CustomerSet",
      "GET CustomerSet",
    ]);
  });

  it("answers the same as the calls sent alone", async () => {
    const batched = await liveFactory();
    const alone = await liveFactory({ batch: false });
    const read = (f: typeof batched) => Promise.all(tablePass(f.orders, f.customers));
    expect(await read(batched)).toEqual(await read(alone));
    expect(alone.net.batches).toEqual([]);
    expect(alone.net.log).toHaveLength(3);
  });

  it("sends a pass of one call alone", async () => {
    const { net, orders } = await liveFactory();
    expect(await orders.one("404")).toBeNull();
    expect(net.log).toEqual(["GET OrderSet(OrderId='404')"]);
  });

  it("gives each write of a pass a changeset of its own: one failing leaves the other applied", async () => {
    const { net, orders } = await liveFactory();
    // Loaded once by an app's first write: a write still loading it joins a later pass.
    await orders.getValidator();
    const results = await Promise.allSettled([
      orders.update({ OrderId: "1", Country: "FR", __etag: ETAG } as never),
      orders.update({ OrderId: "2", Country: "XX", __etag: ETAG } as never),
      orders.count({ filter: { CustomerId: "C1" } }),
    ]);
    expect(results[0]).toEqual({
      status: "fulfilled",
      value: { matchedCount: 1, modifiedCount: 1 },
    });
    expect(results[1]).toMatchObject({ status: "rejected", reason: { status: 400 } });
    expect((results[1] as PromiseRejectedResult).reason).toBeInstanceOf(ClientError);
    expect(withoutToken(net.log)).toEqual(["POST $batch"]);
    // In the order the calls queued their requests: a write validates its payload first.
    expect(
      net.batches[0]!.map((part) => (typeof part === "string" ? "read" : part.changeset)),
    ).toEqual(["read", ["MERGE OrderSet(OrderId='1')"], ["MERGE OrderSet(OrderId='2')"]]);
  });

  it("sends a call with { batch: false } alone, and so does a registration with batch: false", async () => {
    const { net, orders, customers } = await liveFactory();
    await Promise.all([
      orders.one("1", undefined, { batch: false }),
      customers.query({}),
      customers.query({}),
    ]);
    expect(net.log).toEqual(["GET OrderSet(OrderId='1')", "HEAD ", "POST $batch"]);

    const off = await liveFactory({ batch: false });
    await Promise.all(tablePass(off.orders, off.customers));
    expect(off.net.log).toHaveLength(3);
    expect(off.net.log.every((line) => line.startsWith("GET "))).toBe(true);
  });

  it("collects nothing for a service whose $metadata says Capabilities.BatchSupported is false", async () => {
    const xml = fixtureXml("gateway-v2-synthetic.xml").replace(
      "</Schema>",
      `<Annotations Target="ZDEMO_ORDERS_SRV.ZDEMO_ORDERS_SRV_Entities" xmlns="http://docs.oasis-open.org/odata/ns/edm"><Annotation Term="Org.OData.Capabilities.V1.BatchSupported" Bool="false"/></Annotations></Schema>`,
    );
    const handler: Handler = (request) =>
      request.resource === "$metadata" ? text(xml, "application/xml") : gatewayService(request);
    const net = server(GATEWAY_ROOT, handler);
    const factory = createODataClientFactory({
      services: [{ name: "orders", baseUrl: GATEWAY_ROOT, fetch: net.fetch }],
    });
    const { orders: connection } = await factory.connect();
    expect(connection!.service.model.annotations).toMatchObject({
      "@Org.OData.Capabilities.V1.BatchSupported": false,
    });
    net.log.length = 0;
    const client = (set: string) => factory(`/odata/orders/${set}`) as ODataClient;
    await Promise.all(tablePass(client("OrderSet"), client("CustomerSet")));
    expect(net.batches).toEqual([]);
    expect(net.log).toHaveLength(3);
  });

  it("sends the calls again alone when the service answers $batch 404, and collects nothing after", async () => {
    const { net, orders, customers } = await liveFactory({}, { batch: false });
    const [page, , , missing] = await Promise.all([
      ...tablePass(orders, customers),
      orders.one("404"),
    ]);
    expect((page as { count: number }).count).toBe(2);
    // A missing order is still `null`: the `$batch` 404 is no answer of its own.
    expect(missing).toBeNull();
    expect(net.log.slice(0, 2)).toEqual(["HEAD ", "POST $batch"]);
    expect(net.log.slice(2)).toHaveLength(4);

    net.log.length = 0;
    await Promise.all(tablePass(orders, customers));
    expect(net.log).toHaveLength(3);
    expect(net.log.every((line) => line.startsWith("GET "))).toBe(true);
  });

  it("batches the sets of each value-help service at its own root, apart from the service's", async () => {
    const serviceModel = valueHelpModel();
    const servers: Server[] = [];
    const roots: string[] = [];
    const answer: Handler = (request) =>
      request.resource.includes("/$count") ? text("0") : json({ value: [], "@odata.count": 0 });
    const fetch = (url: string, init: RequestInit) => {
      const index = roots.findIndex((root) => url.startsWith(`${root}/`));
      return servers[index]!.fetch(url, init);
    };
    const service = createODataService({
      model: serviceModel,
      baseUrl: ORDERS_ROOT,
      fetch,
      batch: { auto: true },
    });
    const country = vhKey("zdemo_country_vh");
    const customer = vhKey("zdemo_customer_vh");
    for (const root of [
      service.transport.root,
      service.valueHelpService(country)!.transport.root,
      service.valueHelpService(customer)!.transport.root,
    ]) {
      roots.push(root);
      servers.push(server(root, answer));
    }
    const { types } = buildServiceTypes(serviceModel, { service: "orders" });
    const factory = createODataClientFactory({ services: [{ name: "orders", service, types }] });
    const client = (set: string, key?: string) =>
      factory(factory.urlOf("orders", set, key)!) as ODataClient;
    const countries = client("ZDEMO_COUNTRY_VH", country);
    const customers = client("ZDEMO_CUSTOMER_VH", customer);
    await Promise.all([
      client("Orders").pages({}, 1, 10),
      client("Orders").count({}),
      countries.query({}),
      countries.query({ filter: { Country: "DE" } }),
      customers.query({}),
      customers.query({ filter: { Customer: "C1" } }),
    ]);
    expect(servers.map((one) => withoutToken(one.log))).toEqual([
      ["POST $batch"],
      ["POST $batch"],
      ["POST $batch"],
    ]);
    expect(servers.map((one) => one.batches[0]!.length)).toEqual([2, 2, 2]);
  });
});

describe("factory.createBatch(): calls grouped on purpose", () => {
  it("sends the calls given { batch } as one $batch; each settles as alone, send answers them in call order", async () => {
    const { net, factory, orders, customers } = await liveFactory({ batch: false });
    const batch = factory.createBatch();
    const page = orders.pages({ filter: { CustomerId: "C1" } }, 1, 2, { batch });
    const one = orders.one("1", undefined, { batch });
    const missing = orders.one("404", undefined, { batch });
    const all = customers.query({}, { batch });
    const settled = await batch.send();

    expect(withoutToken(net.log)).toEqual(["POST $batch"]);
    expect(net.batches[0]).toHaveLength(4);
    expect(await missing).toBeNull();
    expect(settled).toEqual([
      { status: "fulfilled", value: await page },
      { status: "fulfilled", value: await one },
      { status: "fulfilled", value: null },
      { status: "fulfilled", value: await all },
    ]);
    expect((await page).count).toBe(2);
  });

  it("reads a view in the batch; its computation reads another set after the batch is answered", async () => {
    const { net, factory } = await liveFactory();
    const { types } = (await factory.connect()).orders!;
    const OrderRow = viewOf(types.Order!, "OrderRow", {
      name: "OrderRows",
      hosts: { customerName: ["CustomerId"] },
    });
    const customers = factory("/odata/orders/CustomerSet") as ODataClient;
    factory.computeHost(OrderRow, async (rows, ctx) => {
      if (!ctx.fields.has("customerName")) return;
      const [customer] = (await customers.query({})) as Record<string, unknown>[];
      for (const row of rows) row.customerName = customer!.CustomerName;
    });
    const batch = factory.createBatch();
    const page = factory
      .client(OrderRow)
      .pages({ controls: { $select: ["OrderId", "customerName"] } } as never, 1, 2, { batch });
    const settled = await batch.send();

    expect(settled.map((result) => result.status)).toEqual(["fulfilled"]);
    const { data } = (await page) as PageResult<Record<string, unknown>>;
    expect(data).toEqual([
      expect.objectContaining({ OrderId: "1", customerName: "Acme Corp" }),
      expect.objectContaining({ OrderId: "2", customerName: "Acme Corp" }),
    ]);
    // The input read only for the computation is taken out again (the key stays).
    expect(data[0]).not.toHaveProperty("CustomerId");
    expect(withoutToken(net.log)).toEqual(["POST $batch", "GET CustomerSet?$top=1000"]);
  });

  it("applies the writes of a changeset all or none: a refused one rejects both with its error", async () => {
    const { net, factory, orders } = await liveFactory();
    const batch = factory.createBatch("orders");
    const cs = batch.changeset();
    const first = orders.update({ OrderId: "1", Country: "FR", __etag: ETAG } as never, {
      batch: cs,
    });
    const second = orders.update({ OrderId: "2", Country: "XX", __etag: ETAG } as never, {
      batch: cs,
    });
    const read = orders.count({ filter: { CustomerId: "C1" } }, { batch });
    const settled = await batch.send();

    expect(settled.map((result) => result.status)).toEqual(["rejected", "rejected", "fulfilled"]);
    const [a, b] = [await rejection(() => first), await rejection(() => second)] as ClientError[];
    expect(a).toBeInstanceOf(ClientError);
    expect(a.status).toBe(400);
    expect(a.body.message).toBe(b.body.message);
    expect(await read).toBe(2);
    // In the order the calls queued their requests: the writes validated their payloads first.
    expect(net.batches).toEqual([
      [
        "GET OrderSet/$count?$filter=CustomerId eq 'C1'",
        { changeset: ["MERGE OrderSet(OrderId='1')", "MERGE OrderSet(OrderId='2')"] },
      ],
    ]);
  });

  it("answers a stale token in a part with the VersionMismatchError the call alone would", async () => {
    const { net, factory, orders } = await liveFactory();
    const batch = factory.createBatch();
    const stale = orders.update({ OrderId: "1", Country: "FR", __etag: STALE } as never, { batch });
    const fresh = orders.update({ OrderId: "2", Country: "FR", __etag: ETAG } as never, { batch });
    await batch.send();

    const error = (await rejection(() => stale)) as VersionMismatchError;
    expect(error).toBeInstanceOf(VersionMismatchError);
    expect(error.currentVersion).toBe(CURRENT);
    expect(await fresh).toEqual({ matchedCount: 1, modifiedCount: 1 });
    // The read after the 412 goes out alone, after the batch.
    expect(withoutToken(net.log)).toEqual(["POST $batch", "GET OrderSet(OrderId='1')"]);
  });

  it("reads a write's ETag first, alone, and sends the write in the batch", async () => {
    const { net, factory, orders } = await liveFactory();
    const batch = factory.createBatch();
    const write = orders.update({ OrderId: "1", Country: "FR" } as never, { batch });
    const read = orders.one("2", undefined, { batch });
    await batch.send();
    expect(await write).toEqual({ matchedCount: 1, modifiedCount: 1 });
    expect((await read)?.OrderId).toBe("2");
    expect(withoutToken(net.log)).toEqual(["GET OrderSet(OrderId='1')", "POST $batch"]);
    expect(net.batches[0]).toEqual([
      "GET OrderSet(OrderId='2')",
      { changeset: ["MERGE OrderSet(OrderId='1')"] },
    ]);
  });

  it("rejects every write of a changeset the service refused with a 404 as one CONFLICT: none reads it as its own row missing", async () => {
    const { net, factory, orders } = await liveFactory({}, undefined, withoutETags);
    const meta = await orders.meta();
    expect(meta.versionColumn).toBeUndefined();
    expect(Object.keys(meta.crud ?? {})).toContain("remove");
    const batch = factory.createBatch();
    const cs = batch.changeset();
    const calls = [
      orders.update({ OrderId: "1", Country: "FR" } as never, { batch: cs }),
      orders.update({ OrderId: "404", Country: "FR" } as never, { batch: cs }),
      orders.remove("2", { batch: cs }),
    ];
    const settled = await batch.send();

    // Alone, the missing row would answer { 0, 0 }: in the changeset nothing was applied.
    expect(settled.map((result) => result.status)).toEqual(["rejected", "rejected", "rejected"]);
    const errors = (await Promise.all(calls.map((call) => rejection(() => call)))) as ClientError[];
    for (const error of errors) {
      expect(error).toBeInstanceOf(ClientError);
      expect(error.status).toBe(409);
      expect(error.body).toMatchObject({ code: "CONFLICT", message: "Resource not found" });
      expect((error as Error & { cause?: { changeset?: unknown } }).cause?.changeset).toEqual({
        size: 3,
      });
    }
    expect(withoutToken(net.log)).toEqual(["POST $batch"]);
  });

  it("rejects every write of a changeset the service refused with a 412 as one SERIALIZATION_FAILURE: nothing is sent again alone", async () => {
    const { net, factory, orders } = await liveFactory();
    const batch = factory.createBatch();
    const cs = batch.changeset();
    // Without a token: each write reads its ETag first; order 3 changes before the batch runs.
    const lastWriteWins = [
      orders.update({ OrderId: "1", Country: "FR" } as never, { batch: cs }),
      orders.update({ OrderId: "3", Country: "FR" } as never, { batch: cs }),
    ];
    const settled = await batch.send();
    expect(settled.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    for (const call of lastWriteWins) {
      const error = (await rejection(() => call)) as ClientError;
      expect(error).toBeInstanceOf(ClientError);
      expect(error.status).toBe(503);
      expect(error.body.code).toBe("SERIALIZATION_FAILURE");
      expect(error.body.message).toMatch(/nothing in the changeset was applied/);
    }
    // The pre-reads, then the changeset: no write of order 1 or 3 went out again on its own.
    expect(withoutToken(net.log)).toEqual(["POST $batch", "POST $batch"]);
    expect(net.batches[0]!.map(String).toSorted((a, b) => a.localeCompare(b))).toEqual([
      "GET OrderSet(OrderId='1')",
      "GET OrderSet(OrderId='3')",
    ]);
    expect(net.batches[1]).toEqual([
      { changeset: ["MERGE OrderSet(OrderId='1')", "MERGE OrderSet(OrderId='3')"] },
    ]);

    // With the caller's tokens: no version mismatch of its own either, and no read after it.
    net.log.length = 0;
    const versioned = factory.createBatch();
    const both = versioned.changeset();
    const fresh = orders.update({ OrderId: "1", Country: "FR", __etag: ETAG } as never, {
      batch: both,
    });
    const stale = orders.update({ OrderId: "2", Country: "FR", __etag: STALE } as never, {
      batch: both,
    });
    await versioned.send();
    for (const call of [fresh, stale]) {
      const error = (await rejection(() => call)) as ClientError;
      expect(error).not.toBeInstanceOf(VersionMismatchError);
      expect(error.body.code).toBe("SERIALIZATION_FAILURE");
    }
    expect(withoutToken(net.log)).toEqual(["POST $batch"]);
  });

  it("rejects the calls of an explicit batch to a service without $batch NOT_SUPPORTED: never a missing row", async () => {
    const { net, factory, orders } = await liveFactory({}, { batch: false }, withoutETags);
    const batch = factory.createBatch();
    const calls = [
      orders.one("1", undefined, { batch }),
      orders.update({ OrderId: "1", Country: "FR" } as never, { batch }),
      orders.remove("2", { batch }),
    ];
    await batch.send();
    for (const call of calls) {
      const error = (await rejection(() => call)) as ClientError;
      expect(error).toBeInstanceOf(ClientError);
      expect(error.status).toBe(400);
      expect(error.body).toMatchObject({
        code: "NOT_SUPPORTED",
        message: "The service has no $batch endpoint: send the calls one by one",
      });
    }
    // An explicit batch is not sent again call by call.
    expect(withoutToken(net.log)).toEqual(["POST $batch"]);
  });

  it("refuses what cannot join it, before any call", async () => {
    const { factory, orders, customers } = await liveFactory();
    const batch = factory.createBatch();
    const cs = batch.changeset();
    await expect(
      orders.update([{ OrderId: "1", Country: "FR" }] as never, { batch }),
    ).rejects.toThrow(TypeError);
    await expect(customers.query({}, { batch: cs })).rejects.toThrow(/changeset holds writes only/);
    await expect(orders.one("1", undefined, { batch: {} as never })).rejects.toThrow(TypeError);
    await batch.send();
    expect(() => batch.send()).toThrow(/sent already/);
    await expect(orders.one("1", undefined, { batch })).rejects.toThrow(/has been sent/);
    expect(() => batch.changeset()).toThrow(/has been sent/);
  });

  it("refuses a client of another service root, and needs a name with several services", async () => {
    const serviceModel: ServiceModel = valueHelpModel();
    const service = createODataService({
      model: serviceModel,
      baseUrl: ORDERS_ROOT,
      fetch: () => Promise.reject(new Error("no call expected")),
    });
    const { types } = buildServiceTypes(serviceModel, { service: "orders" });
    const factory = createODataClientFactory({ services: [{ name: "orders", service, types }] });
    const country = vhKey("zdemo_country_vh");
    const countries = factory(factory.urlOf("orders", "ZDEMO_COUNTRY_VH", country)!) as ODataClient;
    const batch = factory.createBatch();
    await expect(countries.query({}, { batch })).rejects.toThrow(/another service root/);
    expect(await batch.send()).toHaveLength(1);

    const gateway = createODataService({
      model: gatewayModel(),
      baseUrl: GATEWAY_ROOT,
      fetch: () => Promise.reject(new Error("no call expected")),
    });
    const two = createODataClientFactory({
      services: [
        { name: "orders", service, types },
        {
          name: "gw",
          service: gateway,
          types: buildServiceTypes(gatewayModel(), { service: "gw" }).types,
        },
      ],
    });
    expect(() => two.createBatch()).toThrow(/2 services are registered/);
    expect(() => two.createBatch("nope")).toThrow(/No service "nope"/);
    expect(two.createBatch("gw")).toBeDefined();
  });

  it("refuses a call whose session or headers differ from the first one's: one $batch is one request", async () => {
    const { factory } = await liveFactory();
    const batch = factory.createBatch();
    const german = factory("/odata/orders/OrderSet", { locale: "de" }) as ODataClient;
    const english = factory("/odata/orders/OrderSet", { locale: "en" }) as ODataClient;
    const first = german.one("1", undefined, { batch });
    await expect(english.one("2", undefined, { batch })).rejects.toThrow(/one set of headers/);
    await batch.send();
    expect((await first)?.OrderId).toBe("1");
  });
});
