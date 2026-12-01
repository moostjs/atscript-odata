import { describe, expect, it } from "vite-plus/test";

import { createODataService, DEFAULT_MAX_PAGES, ODataServiceError } from "../../service";
import { pagingLinkPath } from "../../service/paging";
import { createSession } from "../../transport";
import {
  gatewayV2,
  GATEWAY_ROOT,
  HOST,
  json,
  northwindV2,
  northwindV4,
  NORTHWIND_V2,
  NORTHWIND_V4,
  rejection,
  scriptedFetch,
  serviceOf,
  urls,
} from "./helpers";

const customers = (...ids: string[]): Record<string, unknown>[] =>
  ids.map((CustomerID) => ({ CustomerID }));
const ids = (rows: Record<string, unknown>[]): unknown[] => rows.map((row) => row.CustomerID);
const item = (ItemNo: string) => ({ OrderId: "1", ItemNo });

const v2Page = (rows: unknown[], next?: string, count?: string): Response =>
  json({ d: { results: rows, ...(count && { __count: count }), ...(next && { __next: next }) } });
const v4Page = (rows: unknown[], next?: string, count?: number): Response =>
  json({
    ...(count !== undefined && { "@odata.count": count }),
    value: rows,
    ...(next && { "@odata.nextLink": next }),
  });

describe("server-driven paging", () => {
  it("follows absolute v2 links to the end and keeps the count of the first page", async () => {
    const net = scriptedFetch(
      v2Page(
        customers("ALFKI", "ANATR"),
        `${NORTHWIND_V2}/Customers?$inlinecount=allpages&$skiptoken='ANATR'`,
        "5",
      ),
      v2Page(
        customers("ANTON", "AROUT"),
        `${NORTHWIND_V2}/Customers?$inlinecount=allpages&$skiptoken='AROUT'`,
        "6",
      ),
      v2Page(customers("BERGS"), undefined, "6"),
    );
    const service = serviceOf(northwindV2(), NORTHWIND_V2, net);
    const result = await service.read({ entitySet: "Customers", count: true });
    expect(net.log()).toEqual([
      `GET ${NORTHWIND_V2}/Customers?$inlinecount=allpages`,
      `GET ${NORTHWIND_V2}/Customers?$inlinecount=allpages&$skiptoken='ANATR'`,
      `GET ${NORTHWIND_V2}/Customers?$inlinecount=allpages&$skiptoken='AROUT'`,
    ]);
    expect(ids(result.rows)).toEqual(["ALFKI", "ANATR", "ANTON", "AROUT", "BERGS"]);
    expect(result.count).toBe(5);
  });

  it("follows links relative to the service root, with the static options of the service", async () => {
    const net = scriptedFetch(
      v4Page(customers("ALFKI"), "Customers?$count=true&$skiptoken='ALFKI'", 2),
      v4Page(customers("ANATR"), undefined, 2),
    );
    const service = serviceOf(northwindV4(), "/odata/v4/northwind/", net, {
      query: { "sap-client": "100" },
    });
    const result = await service.read({ entitySet: "Customers", count: true });
    expect(net.log()).toEqual([
      "GET /odata/v4/northwind/Customers?$count=true&sap-client=100",
      "GET /odata/v4/northwind/Customers?$count=true&$skiptoken='ALFKI'&sap-client=100",
    ]);
    expect(result).toEqual({ rows: customers("ALFKI", "ANATR"), count: 2 });
  });

  it("follows root-relative links and keeps the link's query as sent", async () => {
    const net = scriptedFetch(
      v2Page(
        [{ CustomerId: "C0001" }],
        `${GATEWAY_ROOT}/CustomerSet?$skiptoken=A%20B%2F1&sap-client=200`,
      ),
      v2Page([{ CustomerId: "C0002" }]),
    );
    const service = serviceOf(gatewayV2(), `${HOST}${GATEWAY_ROOT}`, net, {
      query: { "sap-client": "100", "sap-language": "EN" },
    });
    const result = await service.read({ entitySet: "CustomerSet" });
    expect(net.log()).toEqual([
      `GET ${HOST}${GATEWAY_ROOT}/CustomerSet?sap-client=100&sap-language=EN`,
      `GET ${HOST}${GATEWAY_ROOT}/CustomerSet?$skiptoken=A%20B%2F1&sap-client=200&sap-language=EN`,
    ]);
    expect(result.rows).toEqual([{ CustomerId: "C0001" }, { CustomerId: "C0002" }]);
  });

  it("re-roots an absolute link when the service root is root-relative", async () => {
    // Behind a proxy the service names its own host; the call still goes to the configured root.
    const net = scriptedFetch(
      v2Page(
        [{ CustomerId: "C0001" }],
        `https://backend.internal:44300/sap/opu/odata/SAP/ZDEMO_ORDERS_SRV/CustomerSet?$skiptoken=1`,
      ),
      v2Page([{ CustomerId: "C0002" }]),
    );
    const service = serviceOf(gatewayV2(), GATEWAY_ROOT, net);
    await service.read({ entitySet: "CustomerSet" });
    expect(net.log()).toEqual([
      `GET ${GATEWAY_ROOT}/CustomerSet`,
      `GET ${GATEWAY_ROOT}/CustomerSet?$skiptoken=1`,
    ]);
  });

  it("stops at `top`, on a page boundary or inside a page", async () => {
    const boundary = scriptedFetch(
      v4Page(customers("A", "B"), "Customers?$top=4&$skiptoken=2"),
      v4Page(customers("C", "D"), "Customers?$top=4&$skiptoken=4"),
    );
    const service = serviceOf(northwindV4(), NORTHWIND_V4, boundary);
    const exact = await service.read({ entitySet: "Customers", top: 4 });
    expect(ids(exact.rows)).toEqual(["A", "B", "C", "D"]);
    expect(urls(boundary)).toEqual([
      `${NORTHWIND_V4}/Customers?$top=4`,
      `${NORTHWIND_V4}/Customers?$top=4&$skiptoken=2`,
    ]);

    // A service that pages by its own size and ignores $top on the way.
    const inside = scriptedFetch(
      v4Page(
        [
          { "@odata.etag": 'W/"1"', CustomerID: "A" },
          { "@odata.etag": 'W/"2"', CustomerID: "B" },
        ],
        "Customers?$skiptoken=2",
        9,
      ),
      v4Page(
        [
          { "@odata.etag": 'W/"3"', CustomerID: "C" },
          { "@odata.etag": 'W/"4"', CustomerID: "D" },
        ],
        "Customers?$skiptoken=4",
        9,
      ),
    );
    const cut = await serviceOf(northwindV4(), NORTHWIND_V4, inside).read({
      entitySet: "Customers",
      top: 3,
      count: true,
    });
    expect(cut).toEqual({
      rows: customers("A", "B", "C"),
      count: 9,
      etags: ['W/"1"', 'W/"2"', 'W/"3"'],
    });
    inside.done();
  });

  /** OrderItemSet of the Gateway fixture is marked not pageable; made addressable to be read. */
  const unpageable = () => {
    const model = structuredClone(gatewayV2());
    const items = model.entitySets.OrderItemSet!.capabilities;
    expect(items.topSupported).toBe(false);
    items.addressable = true;
    return model;
  };
  const itemNos = (count: number) =>
    Array.from({ length: count }, (_, i) => item(String((i + 1) * 10)));

  it("sends $top and $skip to a set marked not pageable and pages itself when the service does not", async () => {
    // Gateway and SADL ignore $top and $skip together on such a set: the whole set comes back.
    const net = scriptedFetch(v2Page(itemNos(7)));
    const result = await serviceOf(unpageable(), GATEWAY_ROOT, net).read({
      entitySet: "OrderItemSet",
      top: 2,
      skip: 4,
    });
    expect(urls(net)).toEqual([`${GATEWAY_ROOT}/OrderItemSet?$top=2&$skip=4`]);
    expect(result.rows).toEqual([item("50"), item("60")]);
  });

  it("gives pages 1, 2 and 3 of 12 rows from a service that ignores $top and $skip", async () => {
    const all = itemNos(12);
    const net = scriptedFetch(
      v2Page(all, undefined, "12"),
      v2Page(all, undefined, "12"),
      v2Page(all, undefined, "12"),
    );
    const service = serviceOf(unpageable(), GATEWAY_ROOT, net);
    const page = (n: number) =>
      service.read({ entitySet: "OrderItemSet", top: 5, skip: (n - 1) * 5, count: true });
    expect(await page(1)).toEqual({ rows: all.slice(0, 5), count: 12 });
    expect(await page(2)).toEqual({ rows: all.slice(5, 10), count: 12 });
    expect(await page(3)).toEqual({ rows: all.slice(10), count: 12 });
    net.done();
  });

  it("does not follow a link once `top` rows came with the first page", async () => {
    const net = scriptedFetch(
      v2Page(customers("A", "B"), `${NORTHWIND_V2}/Customers?$skiptoken=B`),
    );
    const service = serviceOf(northwindV2(), NORTHWIND_V2, net);
    expect((await service.read({ entitySet: "Customers", top: 2 })).rows).toHaveLength(2);
    net.done();
  });

  it("sends every page with the session, headers and signal of the call", async () => {
    const cookie = { headers: { "set-cookie": "sid=1; path=/" } };
    const net = scriptedFetch(
      json(
        { d: { results: customers("A"), __next: `${NORTHWIND_V2}/Customers?$skiptoken=A` } },
        cookie,
      ),
      v2Page(customers("B")),
    );
    const service = serviceOf(northwindV2(), NORTHWIND_V2, net);
    const session = createSession();
    const { signal } = new AbortController();
    await service.read(
      { entitySet: "Customers" },
      { session, signal, headers: { Authorization: "Bearer t" } },
    );
    expect(net.calls.map((call) => call.headers.authorization)).toEqual(["Bearer t", "Bearer t"]);
    expect(net.calls.map((call) => call.signal)).toEqual([signal, signal]);
    expect(net.calls.map((call) => call.headers.cookie)).toEqual([undefined, "sid=1"]);
  });
});

describe("the page limit", () => {
  const endless = (pages: number): Response[] =>
    Array.from({ length: pages }, (_, page) =>
      v4Page(customers(`C${page}`), `Customers?$skiptoken=${page + 1}`),
    );

  it("fails a read that needs more pages than `maxPages`", async () => {
    const net = scriptedFetch(...endless(3));
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net, { maxPages: 3 });
    const error = await rejection(() => service.read({ entitySet: "Customers", top: 500 }));
    expect(error).toBeInstanceOf(ODataServiceError);
    expect(error).toMatchObject({
      name: "ODataServiceError",
      code: "PAGE_LIMIT",
      link: "Customers?$skiptoken=3",
      message:
        'Reading "Customers" took 3 pages (3 rows) and the service has more. Ask for fewer rows with "top", or raise "maxPages".',
    });
    net.done();
  });

  it("allows exactly `maxPages` pages", async () => {
    const pages = endless(2);
    const net = scriptedFetch(...pages, v4Page(customers("last")));
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net, { maxPages: 3 });
    expect((await service.read({ entitySet: "Customers" })).rows).toHaveLength(3);
  });

  it("stops a service that never ends, at the default limit", async () => {
    let calls = 0;
    const service = createODataService({
      model: northwindV2(),
      baseUrl: NORTHWIND_V2,
      fetch: async () => {
        calls++;
        return v2Page(customers("A"), `${NORTHWIND_V2}/Customers?$skiptoken=${calls}`);
      },
    });
    const error = await rejection(() => service.read({ entitySet: "Customers" }));
    expect(error).toMatchObject({ code: "PAGE_LIMIT" });
    expect(calls).toBe(DEFAULT_MAX_PAGES);
    expect(DEFAULT_MAX_PAGES).toBe(100);
  });

  it("takes the limit of a call over the limit of the service", async () => {
    const net = scriptedFetch(...endless(2), ...endless(4));
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net, { maxPages: 4 });
    const spec = { entitySet: "Customers" };
    expect(await rejection(() => service.read(spec, { maxPages: 2 }))).toMatchObject({
      code: "PAGE_LIMIT",
    });
    expect(net.calls).toHaveLength(2);
    expect(await rejection(() => service.read(spec))).toMatchObject({ code: "PAGE_LIMIT" });
    net.done();
  });

  it("stops at once when a link leads back to the page it came with", async () => {
    const same = `${NORTHWIND_V2}/Customers?$skiptoken=A`;
    const net = scriptedFetch(
      v2Page(customers("A"), same),
      v2Page(customers("A"), same),
      v2Page(customers("A"), `${NORTHWIND_V2}/Customers`),
    );
    const service = serviceOf(northwindV2(), NORTHWIND_V2, net);
    const error = await rejection(() => service.read({ entitySet: "Customers" }));
    expect(error).toMatchObject({
      name: "ODataServiceError",
      code: "PAGING_LINK",
      link: same,
      message: `The paging link "${same}" leads back to the page it came with`,
    });
    expect(net.calls).toHaveLength(2);
    // The first request can be the loop too.
    expect(await rejection(() => service.read({ entitySet: "Customers" }))).toMatchObject({
      code: "PAGING_LINK",
    });
    net.done();
  });
});

describe("a paging link that leaves the service", () => {
  it.each([
    ["another service", `${HOST}/sap/opu/odata/sap/ZOTHER_SRV/CustomerSet?$skiptoken=1`],
    ["a root-relative path outside the root", "/sap/opu/odata/sap/ZOTHER_SRV/CustomerSet"],
    ["a service whose name only starts alike", `${GATEWAY_ROOT}_2/CustomerSet`],
    ["a relative path climbing out", "../ZOTHER_SRV/CustomerSet?$skiptoken=1"],
    [
      "an absolute path climbing out",
      `${HOST}${GATEWAY_ROOT}/CustomerSet/%2E%2E/../../ZOTHER_SRV/X`,
    ],
    [
      "a protocol-relative link",
      "//evil.example.com/sap/opu/odata/sap/ZDEMO_ORDERS_SRV/CustomerSet",
    ],
    ["the service root itself", `${HOST}${GATEWAY_ROOT}/?$skiptoken=1`],
  ])("is refused: %s", async (_, link) => {
    const net = scriptedFetch(v2Page([{ CustomerId: "C0001" }], link));
    const service = serviceOf(gatewayV2(), `${HOST}${GATEWAY_ROOT}`, net);
    const error = await rejection(() => service.read({ entitySet: "CustomerSet" }));
    expect(error).toBeInstanceOf(ODataServiceError);
    expect(error).toMatchObject({ code: "PAGING_LINK", link });
    net.done();
  });

  it("says where the link points", () => {
    const root = `${HOST}${GATEWAY_ROOT}`;
    expect(() => pagingLinkPath("/other/Set", root)).toThrow(
      'The paging link "/other/Set" points outside the service root (/sap/opu/odata/sap/ZDEMO_ORDERS_SRV)',
    );
  });
});

describe("pagingLinkPath", () => {
  const ABSOLUTE = `${HOST}${GATEWAY_ROOT}`;

  it("returns the path and query below the service root, as sent", () => {
    const tail = "OrderSet('A%2F1')/Items?$skiptoken='X%20Y'&$filter=Product%20eq%20'P1'";
    expect(pagingLinkPath(`${ABSOLUTE}/${tail}`, ABSOLUTE)).toBe(tail);
    expect(pagingLinkPath(`${GATEWAY_ROOT}/${tail}`, ABSOLUTE)).toBe(tail);
    expect(pagingLinkPath(tail, ABSOLUTE)).toBe(tail);
    expect(pagingLinkPath(`${ABSOLUTE}/${tail}`, GATEWAY_ROOT)).toBe(tail);
    expect(pagingLinkPath(`${GATEWAY_ROOT}/${tail}`, GATEWAY_ROOT)).toBe(tail);
    expect(pagingLinkPath(tail, GATEWAY_ROOT)).toBe(tail);
  });

  it("takes the path of an absolute link whatever origin it names", () => {
    expect(pagingLinkPath(`HTTPS://SAP.Example.com:443${GATEWAY_ROOT}/A?b=1`, ABSOLUTE)).toBe(
      "A?b=1",
    );
    expect(
      pagingLinkPath("http://localhost:4004/odata/Books?$skip=5", "http://localhost:4004/odata"),
    ).toBe("Books?$skip=5");
    expect(pagingLinkPath("http://localhost:4005/odata/Books", "http://localhost:4004/odata")).toBe(
      "Books",
    );
  });

  it("compares the service root without regard to case", () => {
    expect(
      pagingLinkPath("/SAP/opu/odata/sap/zdemo_orders_srv/OrderSet?$skiptoken=1", GATEWAY_ROOT),
    ).toBe("OrderSet?$skiptoken=1");
  });

  it("works for a service at the root of its host", () => {
    expect(
      pagingLinkPath("https://api.example.com/Books?$skiptoken=1", "https://api.example.com"),
    ).toBe("Books?$skiptoken=1");
    expect(pagingLinkPath("/Books?$skiptoken=1", "")).toBe("Books?$skiptoken=1");
  });

  it("drops a fragment and keeps dots that are not path segments", () => {
    expect(pagingLinkPath("Files('a..b')/Versions?$skiptoken=../x#top", ABSOLUTE)).toBe(
      "Files('a..b')/Versions?$skiptoken=../x",
    );
  });

  it.each(["Set/../../X", "./Set", "Set/%2e%2e/X", "Set\\..\\X", "Se\tt", "?$skiptoken=1", ""])(
    "refuses %j",
    (link) => {
      expect(() => pagingLinkPath(link, ABSOLUTE)).toThrow(ODataServiceError);
    },
  );
});
