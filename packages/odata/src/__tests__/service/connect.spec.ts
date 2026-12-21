import { describe, expect, it } from "vite-plus/test";

import type { ServiceModel } from "../../edm/model";
import type { ParseWarning } from "../../edm/parse";
import { mergeValueHelps, valueHelpReferences } from "../../edm/value-help";
import { connectODataService, ODataServiceError } from "../../service";
import { createSession, ODataError } from "../../transport";
import { ORDERS_NS, valueHelpFixture } from "../edm/helpers";
import { SAP, STANDARD, type RecordedCall } from "../transport/helpers";
import {
  gatewayV2,
  GATEWAY_ROOT,
  HOST,
  json,
  northwindV4,
  NORTHWIND_V4,
  readFixture,
  rejection,
  scriptedFetch,
  text,
} from "./helpers";

const xml = (fixture: string, init?: ResponseInit): Response =>
  text(readFixture(fixture), "application/xml", init);

const VERSION_HEADERS = [
  "odata-version",
  "odata-maxversion",
  "dataserviceversion",
  "maxdataserviceversion",
];

describe("connectODataService", () => {
  it("reads $metadata of a v2 service and speaks v2 from then on", async () => {
    const net = scriptedFetch(
      xml("gateway-v2-synthetic.xml"),
      json({ d: { results: [{ CustomerId: "C0001", CustomerName: "Acme Corp" }] } }),
    );
    const service = await connectODataService({
      baseUrl: `${HOST}${GATEWAY_ROOT}/`,
      fetch: net.fetch,
      headers: { Authorization: "Basic dTpw" },
      query: { "sap-client": "100" },
    });

    expect(service.model).toEqual(gatewayV2());
    expect(service.context).toEqual({ version: "v2", dialect: SAP });
    const result = await service.read({ entitySet: "CustomerSet", top: 1 });
    expect(result.rows).toEqual([{ CustomerId: "C0001", CustomerName: "Acme Corp" }]);

    expect(net.log()).toEqual([
      `GET ${HOST}${GATEWAY_ROOT}/$metadata?sap-client=100`,
      `GET ${HOST}${GATEWAY_ROOT}/CustomerSet?$top=1&sap-client=100`,
    ]);
    const [metadata, read] = net.calls;
    expect(metadata!.headers).toMatchObject({
      accept: "application/xml",
      authorization: "Basic dTpw",
    });
    // The version is not known yet, so none is claimed.
    for (const name of VERSION_HEADERS) expect(metadata!.headers).not.toHaveProperty(name);
    expect(read!.headers).toMatchObject({
      accept: "application/json",
      authorization: "Basic dTpw",
      dataserviceversion: "2.0",
      maxdataserviceversion: "2.0",
    });
    expect(read!.headers).not.toHaveProperty("odata-version");
  });

  it("reads $metadata of a v4 service and speaks v4 from then on", async () => {
    const net = scriptedFetch(
      xml("northwind-v4.xml"),
      json({
        value: [{ OrderID: 10248, Freight: "32.3800" }],
        "@odata.nextLink": "Orders?$skiptoken=1",
      }),
    );
    const service = await connectODataService({
      baseUrl: NORTHWIND_V4,
      fetch: net.fetch,
      dialect: "standard",
      maxPages: 1,
    });

    expect(service.model).toEqual(northwindV4());
    expect(service.context).toEqual({ version: "v4", dialect: STANDARD });
    // The settings reach the service: one page is all a read may take.
    const error = await rejection(() => service.read({ entitySet: "Orders" }));
    expect(error).toBeInstanceOf(ODataServiceError);
    expect(error).toMatchObject({ code: "PAGE_LIMIT" });

    expect(net.log()).toEqual([`GET ${NORTHWIND_V4}/$metadata`, `GET ${NORTHWIND_V4}/Orders`]);
    for (const name of VERSION_HEADERS) expect(net.calls[0]!.headers).not.toHaveProperty(name);
    expect(net.calls[1]!.headers).toMatchObject({
      accept: "application/json;IEEE754Compatible=true",
      "odata-version": "4.0",
      "odata-maxversion": "4.0",
    });
  });

  it("reports what the parser tolerated", async () => {
    const net = scriptedFetch(xml("v4-features-synthetic.xml"), xml("northwind-v4.xml"));
    const warnings: ParseWarning[] = [];
    const service = await connectODataService({
      baseUrl: "/odata/v4/shop",
      fetch: net.fetch,
      onWarning: (warning) => warnings.push(warning),
    });
    expect(Object.keys(service.model.entitySets)).toEqual(["Orders", "Customers"]);
    expect(warnings).toEqual([
      {
        code: "unresolved-annotation-target",
        message:
          'Annotation target "demo.shop.v1.Order/shipTo/city" names no element of this document',
      },
    ]);

    await connectODataService({
      baseUrl: NORTHWIND_V4,
      fetch: net.fetch,
      onWarning: (warning) => warnings.push(warning),
    });
    expect(warnings).toHaveLength(1);
  });

  it("makes the $metadata call with the session and headers given", async () => {
    const net = scriptedFetch(
      xml("gateway-v2-synthetic.xml", { headers: { "set-cookie": "SAP_SESSIONID=abc; path=/" } }),
      json({ d: { results: [] } }),
    );
    const session = createSession();
    const { signal } = new AbortController();
    const service = await connectODataService(
      { baseUrl: `${HOST}${GATEWAY_ROOT}`, fetch: net.fetch },
      { session, signal, headers: { "sap-language": "DE" } },
    );
    expect(net.calls[0]!.headers["sap-language"]).toBe("DE");
    expect(net.calls[0]!.signal).toBe(signal);
    expect(session.cookies).toEqual({ [HOST]: { SAP_SESSIONID: "abc" } });

    await service.read({ entitySet: "CustomerSet" }, { session });
    expect(net.calls[1]!.headers.cookie).toBe("SAP_SESSIONID=abc");
  });

  it("fails with the transport's error when $metadata cannot be read", async () => {
    const net = scriptedFetch(
      text("Unauthorized", "text/plain", { status: 401 }),
      text("<html><head><title>Logon</title></head><body></body></html>", "text/html"),
      new TypeError("fetch failed"),
    );
    const connect = (): Promise<unknown> =>
      connectODataService({ baseUrl: GATEWAY_ROOT, fetch: net.fetch });
    const unauthorized = await rejection(connect);
    expect(unauthorized).toBeInstanceOf(ODataError);
    expect(unauthorized).toMatchObject({ kind: "http", status: 401, message: "Unauthorized" });
    expect(await rejection(connect)).toMatchObject({ kind: "unexpected-content" });
    expect(await rejection(connect)).toMatchObject({ kind: "network" });
  });

  it("fails with the parser's error when the answer is not a metadata document", async () => {
    const net = scriptedFetch(
      text('<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"/>', "application/xml"),
    );
    const error = await rejection(() =>
      connectODataService({ baseUrl: GATEWAY_ROOT, fetch: net.fetch }),
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ODataError);
  });
});

/** The key of a value-help service of the RAP fixture. */
const KEY = (service: string) => `../../../../srvd_f4/sap/${service}/0001`;

describe("connectODataService with value-help references", () => {
  // The RAP layout: value-help services under `srvd_f4`, four levels up from the service root.
  const BASE = `${HOST}/sap/opu/odata4/sap/zdemo_vh_orders`;
  const ROOT = `${BASE}/srvd/sap/zdemo_vh_orders/0001`;
  const { xml: orders, documents } = valueHelpFixture();
  /** The URL of a reference's document, as the transport calls it. */
  const urlOf = (reference: string) =>
    `${reference.replace("../../../../", `${BASE}/`)}?sap-client=100`;

  /** Answers the service's $metadata and every value-help document the fixture has. */
  const route = (call: RecordedCall): Response => {
    if (call.url === `${ROOT}/$metadata?sap-client=100`) return text(orders, "application/xml");
    const reference = Object.keys(documents).find((ref) => urlOf(ref) === call.url);
    return reference
      ? text(documents[reference]!, "application/xml")
      : text("Not Found", "text/plain", { status: 404 });
  };
  const routed = (count: number) => scriptedFetch(...Array.from({ length: count }, () => route));

  it("reads the document of each property's first reference with the same options and merges it", async () => {
    const net = routed(9);
    const service = await connectODataService(
      {
        baseUrl: ROOT,
        fetch: net.fetch,
        headers: { Authorization: "Basic dTpw" },
        query: { "sap-client": "100" },
      },
      { headers: { "x-user": "anna" } },
    );

    const [main, ...references] = net.calls;
    expect(main!.url).toBe(`${ROOT}/$metadata?sap-client=100`);
    const model = valueHelpFixture().model;
    expect(references.map((call) => call.url)).toEqual(
      valueHelpReferences(model).map((reference) => urlOf(reference)),
    );
    for (const call of references) {
      expect(call.headers).toMatchObject({
        accept: "application/xml",
        authorization: "Basic dTpw",
        "x-user": "anna",
      });
    }
    expect(service.model).toEqual(
      mergeValueHelps(model, {
        ...documents,
        // The message of the service's 404.
        [valueHelpReferencesOf(model, "Carrier")]: { error: "Not Found" },
      }),
    );
    expect(Object.keys(service.model.valueHelpServices!)).toHaveLength(5);

    // A value-help service reads at its own root, with the options of the service.
    const country = service.valueHelpService(KEY("zdemo_country_vh"))!;
    expect(service.valueHelpService(KEY("zdemo_country_vh"))).toBe(country);
    expect(service.valueHelpService("../elsewhere")).toBeUndefined();
    expect(country.context.dialect).toEqual(SAP);
    expect(country.url({ entitySet: "ZDEMO_COUNTRY_VH", top: 1 })).toBe(
      `${BASE}/srvd_f4/sap/zdemo_country_vh/0001;ps='srvd-zdemo_vh_orders-0001';va='${ORDERS_NS}.et-zdemo_order.country'/ZDEMO_COUNTRY_VH?$top=1&sap-client=100`,
    );
  });

  it("says why a property got no value help when its document could not be read", async () => {
    const service = await connectODataService({
      baseUrl: ROOT,
      fetch: routed(9).fetch,
      query: { "sap-client": "100" },
    });
    const carrier = service.model.entityTypes[`${ORDERS_NS}.OrderType`]!.properties.Carrier!;
    expect(carrier.valueListReferenceProblem).toMatch(
      /^the value-help document .*zdemo_carrier_vh.* could not be read: /,
    );
  });

  it("reads the documents that failed in passing once more, after the others", async () => {
    const counts = new Map<string, number>();
    const net = scriptedFetch(
      ...Array.from({ length: 11 }, () => (call: RecordedCall) => {
        const n = (counts.get(call.url) ?? 0) + 1;
        counts.set(call.url, n);
        if (n === 1 && call.url.includes(".country'")) {
          return text("Slow down", "text/plain", { status: 429 });
        }
        if (call.url.includes("zdemo_status_vh")) throw new TypeError("fetch failed");
        return route(call);
      }),
    );
    const { model } = await connectODataService({
      baseUrl: ROOT,
      fetch: net.fetch,
      query: { "sap-client": "100" },
    });
    // The two failures again, last; the 404 of Carrier's document is not asked for twice.
    expect(net.calls.slice(-2).map((call) => counts.get(call.url))).toEqual([2, 2]);
    expect([...counts.values()].filter((n) => n > 1)).toEqual([2, 2]);
    const { Country, Status } = model.entityTypes[`${ORDERS_NS}.OrderType`]!.properties;
    expect(Country!.valueLists).toHaveLength(1);
    expect(Status!.valueListReferenceProblem).toMatch(/could not be read: Network error/);
  });

  it("fails when the caller aborts while the documents are read", async () => {
    const controller = new AbortController();
    const net = scriptedFetch(
      (call) => {
        controller.abort();
        return route(call);
      },
      ...Array.from({ length: 8 }, () => () => {
        throw new DOMException("The operation was aborted.", "AbortError");
      }),
    );
    const error = await rejection(() =>
      connectODataService(
        { baseUrl: ROOT, fetch: net.fetch, query: { "sap-client": "100" } },
        { signal: controller.signal },
      ),
    );
    expect(error).toBeInstanceOf(ODataError);
  });
});

function valueHelpReferencesOf(model: ServiceModel, name: string): string {
  return model.entityTypes[`${ORDERS_NS}.OrderType`]!.properties[name]!.valueListReferences![0]!;
}
