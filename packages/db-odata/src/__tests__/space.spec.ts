import { readFileSync } from "node:fs";

import {
  buildServiceTypes,
  createSession,
  metadataDigest,
  parseMetadata,
  pruneModel,
  type ServiceModel,
} from "@atscript/odata";
import { DbError } from "@atscript/db";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createODataSpace } from "../index";
import { sessionKeeper } from "../sessions";
import { propsOf, viewOf } from "../../../odata/src/__tests__/view-type";
import { GATEWAY, json, rejection, scriptedFetch, text, v2 } from "./helpers";

const XML = readFileSync(
  new URL(
    "../../../odata/src/__tests__/fixtures/metadata/gateway-v2-synthetic.xml",
    import.meta.url,
  ),
  "utf8",
);

/** What the generator writes into the model module, and the types it compiles. */
function saved(language?: string): { model: ServiceModel; types: Record<string, unknown> } {
  const model: ServiceModel = {
    ...pruneModel(parseMetadata(XML)),
    build: {
      service: "test",
      ...(language ? { language } : {}),
      metadata: metadataDigest(XML),
      valueHelps: {},
    },
  };
  return { model, types: buildServiceTypes(model, { service: "test" }).types };
}

const xml = (body: string) => text(body, { headers: { "content-type": "application/xml" } });

describe("a live space", () => {
  afterEach(() => vi.restoreAllMocks());

  it("never auto-batches, whatever its options say: concurrent reads go out one by one", async () => {
    const { model, types } = saved();
    const net = scriptedFetch(
      GATEWAY,
      xml(XML),
      v2([{ CustomerId: "C1" }]),
      v2([{ CustomerId: "C2" }]),
    );
    const space = createODataSpace({
      baseUrl: GATEWAY,
      fetch: net.fetch,
      model,
      types,
      batch: { auto: true } as never,
    });
    await space.connect();
    const customers = space.getTable(types.Customer as never);
    const query = { filter: {}, controls: { $limit: 1 } } as never;
    await Promise.all([customers.findMany(query), customers.findMany(query)]);
    expect(net.calls.map((call) => call.method)).toEqual(["GET", "GET", "GET"]);
  });

  it("gives an owned view that follows the live entry, by getView(), get() and of()", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { model, types } = saved();
    const city = '<Property Name="City"';
    const live = XML.replace(city, `<Property Name="LiveOnly" Type="Edm.String" />${city}`);
    const net = scriptedFetch(GATEWAY, xml(live), v2([{}]), v2([{}]), v2([{}]));
    const space = createODataSpace({ baseUrl: GATEWAY, fetch: net.fetch, model, types });
    expect((await space.connect()).fast).toBe(false);
    const readers = {
      ByGetView: (view: TAtscriptAnnotatedType) => space.getView(view),
      ByGet: (view: TAtscriptAnnotatedType) => space.get(view),
      ByOwner: (view: TAtscriptAnnotatedType) => space.of({ tenant: "acme" }).getView(view),
    };
    for (const [id, viewIn] of Object.entries(readers)) {
      const type = viewOf(types.Customer as never, id, { fields: ["CustomerId", "City"] });
      const view = viewIn(type);
      expect(propsOf(type).has("LiveOnly")).toBe(true);
      await view.findMany({ filter: {}, controls: { $select: ["LiveOnly"] } } as never);
      expect(decodeURIComponent(net.calls.at(-1)!.url)).toContain("$select=LiveOnly");
    }
  });

  it("creates its tables before it is connected, and reads once connected", async () => {
    const { model, types } = saved("EN");
    const net = scriptedFetch(GATEWAY, xml(XML), v2([{ CustomerId: "C1" }]));
    const space = createODataSpace({
      baseUrl: GATEWAY,
      fetch: net.fetch,
      model,
      types,
      init: () => ({ headers: { Authorization: "Basic dGVjaDpw" } }),
    });
    // At import: a controller's decorator creates the table.
    const customers = space.getTable(types.Customer as never);
    expect(space.connection).toBeUndefined();
    expect(() => space.service).toThrow(/not connected/);
    await expect(customers.findMany({ filter: {}, controls: {} } as never)).rejects.toThrow(
      /space is not connected/,
    );

    const connection = await space.connect();
    expect(connection.fast).toBe(true);
    expect(await space.connect()).toBe(connection);
    expect(await customers.findMany({ filter: {}, controls: { $limit: 1 } } as never)).toEqual([
      { CustomerId: "C1" },
    ]);
    const [metadata, read] = net.calls;
    // The start read in the saved language, with the space's own credentials.
    expect(decodeURIComponent(metadata!.url)).toBe(`${GATEWAY}/$metadata?sap-language=EN`);
    expect(metadata!.headers).toMatchObject({
      authorization: "Basic dGVjaDpw",
      "accept-language": "EN",
    });
    // Data calls in the same language: labels and data texts in one.
    expect(read!.headers).toMatchObject({
      authorization: "Basic dGVjaDpw",
      "accept-language": "EN",
    });
  });

  it("reads the $metadata with the credentials connect() is given", async () => {
    const { model, types } = saved();
    const net = scriptedFetch(GATEWAY, xml(XML));
    const space = createODataSpace({ baseUrl: GATEWAY, fetch: net.fetch, model, types });
    await space.connect(() => ({ headers: { Authorization: "Bearer start" } }));
    expect(net.calls[0]!.headers.authorization).toBe("Bearer start");
    expect(net.calls[0]!.headers).not.toHaveProperty("accept-language");
  });

  it("keeps the credentials of a `headers` function apart: called once per operation, a session each", async () => {
    const { model, types } = saved("EN");
    let tenant = "start";
    let asked = 0;
    const net = scriptedFetch(
      GATEWAY,
      xml(XML),
      ...["A", "B", "A"].map(
        () => (sent: { headers: Record<string, string> }) =>
          json(
            { d: { results: [] } },
            { headers: { "set-cookie": `SID=${sent.headers.authorization}; path=/` } },
          ),
      ),
    );
    const space = createODataSpace({
      baseUrl: GATEWAY,
      fetch: net.fetch,
      model,
      types,
      headers: async () => {
        asked++;
        return { Authorization: tenant, "X-Api-Key": "of headers" };
      },
      init: () => ({ headers: { "X-Api-Key": "of init" } }),
    });
    await space.connect();
    const customers = space.getTable(types.Customer as never);
    for (tenant of ["A", "B", "A"]) await customers.findMany({ filter: {}, controls: {} } as never);

    expect(asked).toBe(4);
    expect(
      net.calls.map(({ headers }) => [
        headers.authorization,
        headers["x-api-key"],
        headers["accept-language"],
        headers.cookie,
      ]),
    ).toEqual([
      ["start", "of init", "EN", undefined],
      ["A", "of init", "EN", undefined],
      ["B", "of init", "EN", undefined],
      ["A", "of init", "EN", "SID=A"],
    ]);
  });

  it("asks the related set of a filtered $with as the read itself: one call of init, its session and language", async () => {
    const { model, types } = saved("EN");
    const item = { OrderId: "1", ItemNo: "10", Order: { OrderId: "1", Country: "NL" } };
    const net = scriptedFetch(
      GATEWAY,
      xml(XML),
      json(
        { d: { results: [{ OrderId: "1", Items: { results: [item] } }] } },
        { headers: { "set-cookie": "SID=1; path=/" } },
      ),
      v2([]),
    );
    let asked = 0;
    const space = createODataSpace({
      baseUrl: GATEWAY,
      fetch: net.fetch,
      model,
      types,
      init: () => ({ headers: { Authorization: `Bearer ${asked++}` } }),
    });
    await space.connect();
    const inner = { $with: [{ name: "Order", filter: { Country: "DE" } }] };
    const $with = [{ name: "Items", controls: inner }];
    const orders = space.getTable(types.Order as never);
    expect(await orders.findMany({ filter: {}, controls: { $with } } as never)).toEqual([
      { OrderId: "1", Items: [{ ...item, Order: null }] },
    ]);
    expect(asked).toBe(2);
    expect(decodeURIComponent(net.calls[2]!.url)).toBe(
      `${GATEWAY}/OrderSet?$filter=(Country eq 'DE' and OrderId eq '1')&$select=OrderId`,
    );
    expect(net.calls[2]!.headers).toMatchObject({
      authorization: "Bearer 1",
      "accept-language": "EN",
      cookie: "SID=1",
    });
  });

  it.each(["before", "after"])(
    "keeps the table of an entity set gone live, refuses its calls, and warns once naming it: got %s connect()",
    async (got) => {
      const { model, types } = saved();
      const live = XML.replace(/<EntitySet Name="CustomerSet"[^>]*\/>/, "");
      expect(live).not.toBe(XML);
      const net = scriptedFetch(GATEWAY, xml(live));
      const warn = vi.fn();
      const space = createODataSpace({
        baseUrl: GATEWAY,
        fetch: net.fetch,
        model,
        types,
        logger: { warn, error: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() } as never,
      });
      // Controllers bound by type get their tables after `connect()`, at `app.init()`.
      const early = got === "before" ? space.getTable(types.Customer as never) : undefined;
      await space.connect();
      const customers = early ?? space.getTable(types.Customer as never);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toMatch(/entity set\(s\) gone: CustomerSet/);

      const adapter = customers.getAdapter() as unknown as { gone: boolean };
      expect(adapter.gone).toBe(true);
      // Its fields are described as saved, so the controller can be created.
      expect(customers.fieldDescriptors.length).toBeGreaterThan(0);
      const error = await rejection(() =>
        customers.findMany({ filter: {}, controls: {} } as never),
      );
      // A fault of the server's build (moost-db 500); moost-odata's bases answer 404 first.
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(DbError);
      expect((error as Error).message).toBe(
        'The OData service no longer has the entity set "CustomerSet"',
      );
      expect(net.calls).toHaveLength(1);
    },
  );

  it("takes search: false: a v4 set the metadata does not declare searchable has no search", async () => {
    const root = "https://services.example.com/V4/Northwind.svc";
    const v4 = readFileSync(
      new URL("../../../odata/src/__tests__/fixtures/metadata/northwind-v4.xml", import.meta.url),
      "utf8",
    );
    const model: ServiceModel = {
      ...pruneModel(parseMetadata(v4)),
      build: { service: "nw", metadata: metadataDigest(v4), valueHelps: {} },
    };
    const { types } = buildServiceTypes(model, { service: "nw" });
    const searchable = async (search?: false) => {
      const net = scriptedFetch(root, xml(v4));
      const space = createODataSpace({
        baseUrl: root,
        fetch: net.fetch,
        model,
        types,
        ...(search === false ? { search } : {}),
      });
      const connection = await space.connect();
      expect(connection.fast).toBe(true);
      return space.getTable(types.Order as never).isSearchable();
    };
    expect(await searchable()).toBe(true);
    expect(await searchable(false)).toBe(false);
  });

  it("fails connect() when the $metadata cannot be read, and reads again next time", async () => {
    const { model, types } = saved();
    const net = scriptedFetch(GATEWAY, text("down", { status: 503 }), xml(XML));
    const space = createODataSpace({ baseUrl: GATEWAY, fetch: net.fetch, model, types });
    await expect(space.connect()).rejects.toMatchObject({ kind: "http", status: 503 });
    expect(space.connection).toBeUndefined();
    expect((await space.connect()).fast).toBe(true);
  });
});

const call = (headers?: Record<string, string>) => (headers ? { headers } : {});

/** The headers that trace one request. */
const traced = (id: string) => ({
  Traceparent: `00-${id}`,
  tracestate: id,
  "X-Request-ID": id,
  "x-correlation-id": id,
  "SAP-PASSPORT": id,
});

describe("the sessions a space keeps", () => {
  it("gives the same credentials the same session and other credentials another", () => {
    const keep = sessionKeeper({}, false);
    const anna = keep(call({ Authorization: "Bearer anna", "Accept-Language": "en" })).session;
    expect(anna).toBeDefined();
    expect(keep(call({ authorization: "Bearer anna", "accept-language": "de" })).session).toBe(
      anna,
    );
    expect(keep(call({ Authorization: "Bearer bert" })).session).not.toBe(anna);
    // The exact values: one character apart is another credential.
    expect(keep(call({ Authorization: "Bearer anna " })).session).not.toBe(anna);
    expect(keep(call({ Authorization: "Bearer anna", Cookie: "MYSAPSSO2=x" })).session).not.toBe(
      anna,
    );
  });

  it("leaves calls without credentials stateless, unless the space has static credentials", () => {
    expect(sessionKeeper({}, false)(call()).session).toBeUndefined();
    expect(sessionKeeper({}, false)(call({ "Accept-Language": "en" })).session).toBeUndefined();
    const shared = sessionKeeper({}, true);
    expect(shared(call()).session).toBeDefined();
    expect(shared(call()).session).toBe(shared(call()).session);
  });

  it("tells no session apart by the headers that trace a request", () => {
    const keep = sessionKeeper({}, false);
    const anna = keep(call({ Authorization: "Bearer anna", ...traced("1") })).session;
    expect(anna).toBeDefined();
    expect(keep(call({ Authorization: "Bearer anna", ...traced("2") })).session).toBe(anna);
    expect(keep(call({ Authorization: "Bearer bert", ...traced("2") })).session).not.toBe(anna);
    expect(keep(call(traced("3"))).session).toBeUndefined();
  });

  it("keeps a session the call brings", () => {
    const own = createSession();
    expect(
      sessionKeeper({}, false)({ headers: { Authorization: "x" }, session: own }).session,
    ).toBe(own);
  });

  it("drops a session unused for ttl, and the longest unused beyond max", () => {
    vi.useFakeTimers();
    try {
      const keep = sessionKeeper({ ttl: 1000, max: 2 }, false);
      const a = keep(call({ Authorization: "a" })).session;
      vi.advanceTimersByTime(1500);
      expect(keep(call({ Authorization: "a" })).session).not.toBe(a);
      const b = keep(call({ Authorization: "b" })).session;
      keep(call({ Authorization: "c" }));
      keep(call({ Authorization: "d" }));
      expect(keep(call({ Authorization: "b" })).session).not.toBe(b);
    } finally {
      vi.useRealTimers();
    }
    expect(() => sessionKeeper({ ttl: 0 }, false)).toThrow(/sessions.ttl/);
  });
});
