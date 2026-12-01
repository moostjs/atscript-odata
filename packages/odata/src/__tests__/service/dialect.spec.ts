import { describe, expect, it } from "vite-plus/test";

import { dialectFor, resolveDialect } from "../../dialect";
import type { ServiceModel } from "../../edm/model";
import type { ODataDialectName } from "../../protocol";
import { connectODataService, createODataService } from "../../service";
import { SAP, STANDARD } from "../transport/helpers";
import {
  featuresV4,
  gatewayV2,
  GATEWAY_ROOT,
  json,
  northwindV2,
  northwindV4,
  NORTHWIND_V2,
  RAP_ROOT,
  readFixture,
  sapV4,
  scriptedFetch,
  serviceOf,
  text,
  urls,
} from "./helpers";

const SHOP = "/odata/v4/shop";
const GUID = "01234567-89ab-cdef-0123-456789abcdef";
/** v4 writes a GUID key bare under both presets. */
const BARE = `${SHOP}/Orders(id=${GUID})`;
const order = { entitySet: "Orders", key: { id: GUID } };

/** The shop service as a document of an SAP RAP service would describe it. */
const SAP_SHOP_XML = readFixture("v4-features-synthetic.xml").replaceAll(
  "demo.shop.v1",
  "com.sap.gateway.srvd.shop.v0001",
);
const sapShop = (): ServiceModel => ({ ...featuresV4(), vendor: "sap" });

const xml = (document: string): Response => text(document, "application/xml");

/** The URL of a GUID key read, and the dialect, of a service created from a model. */
async function created(
  model: ServiceModel,
  dialect?: ODataDialectName,
): Promise<{ url: string; accept: string; dialect: unknown }> {
  const net = scriptedFetch(json({ id: GUID, number: "1" }));
  const service = serviceOf(model, SHOP, net, { dialect });
  expect(await service.readOne(order)).toEqual({ row: { id: GUID, number: "1" } });
  return {
    url: urls(net)[0]!,
    accept: net.calls[0]!.headers.accept!,
    dialect: service.context.dialect,
  };
}

/** The same for a service connected through its `$metadata` document. */
async function connected(
  document: string,
  dialect?: ODataDialectName,
): Promise<{ url: string; accept: string; dialect: unknown; vendor: unknown }> {
  const net = scriptedFetch(xml(document), json({ id: GUID, number: "1" }));
  const service = await connectODataService({ baseUrl: SHOP, fetch: net.fetch, dialect });
  await service.readOne(order);
  return {
    url: urls(net)[1]!,
    accept: net.calls[1]!.headers.accept!,
    dialect: service.context.dialect,
    vendor: service.model.vendor,
  };
}

describe("the default dialect", () => {
  it("is `standard` for a model that is not marked as SAP's", async () => {
    expect(featuresV4().vendor).toBeUndefined();
    expect(await created(featuresV4())).toEqual({
      url: BARE,
      accept: "application/json;IEEE754Compatible=true",
      dialect: STANDARD,
    });
  });

  it("is `sap` for a model marked as SAP's", async () => {
    expect(await created(sapShop())).toEqual({
      url: BARE,
      accept: "application/json;IEEE754Compatible=true",
      dialect: SAP,
    });
  });

  it("follows the marker of the real fixtures, on v2 and v4", async () => {
    const dialectOf = (model: ServiceModel): unknown =>
      createODataService({ model, baseUrl: "/x", fetch: scriptedFetch().fetch }).context.dialect;
    expect(dialectOf(sapV4())).toEqual(SAP);
    expect(dialectOf(gatewayV2())).toEqual(SAP);
    expect(dialectOf(northwindV4())).toEqual(STANDARD);
    expect(dialectOf(northwindV2())).toEqual(STANDARD);

    const spec = { filter: { Freight: { $gt: 10 }, ShipRegion: { $exists: false } } };
    const northwind = serviceOf(northwindV2(), NORTHWIND_V2, scriptedFetch());
    expect(decodeURIComponent(northwind.url({ entitySet: "Orders", ...spec }))).toBe(
      `${NORTHWIND_V2}/Orders?$filter=(Freight gt 10M and ShipRegion eq null)`,
    );
    const gateway = serviceOf(gatewayV2(), GATEWAY_ROOT, scriptedFetch());
    expect(
      decodeURIComponent(
        gateway.url({
          entitySet: "CustomerSet",
          filter: { City: { $exists: false }, CustomerName: { $regex: "/^acme/i" } },
        }),
      ),
    ).toBe(
      `${GATEWAY_ROOT}/CustomerSet?$filter=((City eq '' or City eq null) and startswith(CustomerName,'acme'))`,
    );
  });

  it("comes from the document on the connect path", async () => {
    expect(await connected(readFixture("v4-features-synthetic.xml"))).toEqual({
      url: BARE,
      accept: "application/json;IEEE754Compatible=true",
      dialect: STANDARD,
      vendor: undefined,
    });
    expect(await connected(SAP_SHOP_XML)).toEqual({
      url: BARE,
      accept: "application/json;IEEE754Compatible=true",
      dialect: SAP,
      vendor: "sap",
    });
  });

  it("is found for a real RAP document and a real Gateway document", async () => {
    // The document references 17 value-help documents, which connecting reads too.
    const notFound = Array.from({ length: 17 }, () =>
      text("Not Found", "text/plain", { status: 404 }),
    );
    const rap = scriptedFetch(xml(readFixture("sap-v4.xml")), ...notFound, json({ value: [] }));
    const v4 = await connectODataService({ baseUrl: RAP_ROOT, fetch: rap.fetch });
    expect(v4.context).toEqual({ version: "v4", dialect: SAP });
    await v4.read({ entitySet: "order_items", filter: { Partner: { $exists: false } } });
    expect(urls(rap)[18]).toBe(
      `${RAP_ROOT}/order_items?$filter=(Partner eq '' or Partner eq null)`,
    );
    expect(rap.calls[18]!.headers.accept).toBe("application/json;IEEE754Compatible=true");
    rap.done();

    const gateway = scriptedFetch(xml(readFixture("gateway-v2-synthetic.xml")));
    const v2 = await connectODataService({ baseUrl: GATEWAY_ROOT, fetch: gateway.fetch });
    expect(v2.context).toEqual({ version: "v2", dialect: SAP });

    const northwind = scriptedFetch(xml(readFixture("northwind-v2.xml")));
    const other = await connectODataService({ baseUrl: NORTHWIND_V2, fetch: northwind.fetch });
    expect(other.context).toEqual({ version: "v2", dialect: STANDARD });
  });
});

describe("an explicit dialect", () => {
  it("wins over the model, both ways", async () => {
    expect(await created(featuresV4(), "sap")).toMatchObject({ url: BARE, dialect: SAP });
    expect(await created(sapShop(), "standard")).toMatchObject({ url: BARE, dialect: STANDARD });
    expect(await connected(readFixture("v4-features-synthetic.xml"), "sap")).toMatchObject({
      url: BARE,
      accept: "application/json;IEEE754Compatible=true",
      dialect: SAP,
    });
    expect(await connected(SAP_SHOP_XML, "standard")).toMatchObject({
      url: BARE,
      accept: "application/json;IEEE754Compatible=true",
      dialect: STANDARD,
      vendor: "sap",
    });
  });
});

describe("the presets", () => {
  it("set every switch", () => {
    expect(resolveDialect("sap")).toEqual({
      caseInsensitive: "ignore",
      emptyStringIsNull: true,
      v2NumericSuffixes: false,
      v4SearchTerm: "raw",
      v2OperationContentType: false,
    });
    expect(resolveDialect("standard")).toEqual({
      caseInsensitive: "tolower",
      emptyStringIsNull: false,
      v2NumericSuffixes: true,
      v4SearchTerm: "phrase",
      v2OperationContentType: true,
    });
  });

  it("are `standard` when none is named, as for a model that is no SAP document, and a fresh copy each time", () => {
    expect(resolveDialect()).toEqual(STANDARD);
    expect(resolveDialect()).toEqual(dialectFor({}));
    expect(resolveDialect("sap")).not.toBe(resolveDialect("sap"));
  });

  it("follow the model unless one is named", () => {
    expect(dialectFor({ vendor: "sap" })).toEqual(SAP);
    expect(dialectFor({})).toEqual(STANDARD);
    expect(dialectFor({ vendor: "sap" }, "standard")).toEqual(STANDARD);
    expect(dialectFor({}, "sap")).toEqual(SAP);
  });
});
