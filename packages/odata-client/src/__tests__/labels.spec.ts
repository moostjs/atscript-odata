import { buildServiceTypes, createODataService } from "@atscript/odata";
import { describe, expect, it } from "vite-plus/test";

import { server, type Handler, type Received } from "../../../odata/src/__tests__/batch-server";
import { MAX_GET_URL } from "../../../odata/src/service/batch";
import { ODataClient } from "../index";
import { json, model } from "./helpers";

const V4_ROOT = "/odata/v4/catalog";
const V2_ROOT = "/sap/opu/odata/sap/ZDEMO_PRODUCTS_SRV";

const uuid = (i: number): string => `6f1c2a52-0e4b-4f43-9d0c-${String(i).padStart(12, "0")}`;
/** As many codes as atscript-ui asks for in one lookup (since 0.1.208). */
const CODES = Array.from({ length: 50 }, (_, i) => uuid(i));
/** Twice as many: a filter of them is too long for a GET. */
const MANY = Array.from({ length: 100 }, (_, i) => uuid(i));

/**
 * The read atscript-ui's dictionary labels send for a page's codes (0.1.208): the binding's scope
 * AND the codes, the key and the label field, and `$limit` twice the codes.
 */
const lookup = (key: string, label: string, scope: Record<string, unknown>, codes: string[]) => ({
  filter: { $and: [scope, { [key]: { $in: codes } }] },
  controls: { $select: [key, label], $limit: codes.length * 2 },
});

/** A client over a service as the browser client factory makes it: auto-batching on. */
function clientOf(file: string, root: string, entitySet: string, type: string, handler: Handler) {
  const serviceModel = model(file);
  const net = server(root, handler);
  const service = createODataService({
    model: serviceModel,
    baseUrl: root,
    fetch: net.fetch,
    batch: { auto: true },
  });
  const { types } = buildServiceTypes(serviceModel, { service: "svc" });
  return { net, service, client: new ODataClient({ service, entitySet, type: types[type]! }) };
}

/** The value of a query option of a request, as sent. */
const option = (request: Received, name: string): string | undefined =>
  new URLSearchParams(request.resource.split("?")[1]?.replaceAll("+", "%2B")).get(name) ??
  undefined;

/**
 * A service that pages its answers by `size` rows (`$skiptoken`: the rows already sent), its next
 * link repeating the query as SAP Gateway's does: the rows of the codes the filter names.
 */
function paging(size: number, page: (rows: Row[], next?: string) => Response): Handler {
  return (request) => {
    const codes = [...request.resource.matchAll(/[0-9a-f]{8}-[0-9a-f-]{27}/g)].map(([c]) => c);
    const skip = Number(option(request, "$skiptoken") ?? 0);
    const rows = codes.slice(skip, skip + size).map((code) => ({ code, text: `Supplier ${code}` }));
    if (skip + size >= codes.length) return page(rows);
    const query = encodeURI(request.resource.replace(/&\$skiptoken=\d+$/, ""));
    return page(rows, `${query}&$skiptoken=${skip + size}`);
  };
}

interface Row {
  code: string;
  text: string;
}

const v4Page = (rows: Row[], next?: string): Response =>
  json({
    value: rows.map(({ code, text }) => ({ ID: code, name: text })),
    ...(next ? { "@odata.nextLink": next } : {}),
  });

const v2Page = (rows: Row[], next?: string): Response =>
  json({
    d: {
      results: rows.map(({ code, text }) => ({ SupplierId: code, SupplierName: text })),
      ...(next ? { __next: next } : {}),
    },
  });

const suppliersV4 = (handler: Handler) =>
  clientOf("texts-v4-synthetic.xml", V4_ROOT, "Suppliers", "Supplier", handler);
const suppliersV2 = (handler: Handler) =>
  clientOf("texts-v2-synthetic.xml", V2_ROOT, "SupplierSet", "Supplier", handler);

describe("the lookup of Atscript UI's dictionary labels", () => {
  it("v4: the codes $in under the binding's scope, the key and the label", async () => {
    const { client, net } = suppliersV4(paging(100, v4Page));
    const rows = await client.query(lookup("ID", "name", { region_code: "EU" }, CODES.slice(0, 3)));
    expect(rows).toEqual(CODES.slice(0, 3).map((ID) => ({ ID, name: `Supplier ${ID}` })));
    expect(net.log).toEqual([
      `GET Suppliers?$top=6&$filter=(region_code eq 'EU' and (ID eq ${CODES[0]} or ID eq ${CODES[1]} or ID eq ${CODES[2]}))&$select=ID,name`,
    ]);
  });

  it("v2: the same, GUIDs written as guid'…'", async () => {
    const { client, net } = suppliersV2(paging(100, v2Page));
    const read = lookup("SupplierId", "SupplierName", { PlantId: "P100" }, CODES.slice(0, 2));
    expect(await client.query(read)).toHaveLength(2);
    expect(net.log).toEqual([
      `GET SupplierSet?$top=4&$filter=(PlantId eq 'P100' and (SupplierId eq guid'${CODES[0]}' or SupplierId eq guid'${CODES[1]}'))&$select=SupplierId,SupplierName`,
    ]);
  });

  it("sends a lookup of 50 UUID codes, $top=100, as one GET: short enough on v2 and v4", async () => {
    const v4 = suppliersV4(paging(100, v4Page));
    const v4Read = lookup("ID", "name", { region_code: "EU" }, CODES);
    expect(v4Read.controls.$limit).toBe(100);
    const v4Url = v4.service.url({ entitySet: "Suppliers", ...specOf(v4Read) });
    expect(v4Url.length).toBeLessThan(MAX_GET_URL);
    expect(await v4.client.query(v4Read)).toHaveLength(50);
    expect(v4.net.log).toEqual([
      `GET Suppliers?$top=100&$filter=(region_code eq 'EU' and (${CODES.map((c) => `ID eq ${c}`).join(" or ")}))&$select=ID,name`,
    ]);

    const v2 = suppliersV2(paging(100, v2Page));
    const v2Read = lookup("SupplierId", "SupplierName", { PlantId: "P100" }, CODES);
    const v2Url = v2.service.url({ entitySet: "SupplierSet", ...specOf(v2Read) });
    expect(v2Url.length).toBeGreaterThan(v4Url.length);
    expect(v2Url.length).toBeLessThan(MAX_GET_URL);
    expect(await v2.client.query(v2Read)).toHaveLength(50);
    expect(v2.net.log).toEqual([
      expect.stringMatching(
        /^GET SupplierSet\?\$top=100&\$filter=\(PlantId eq 'P100' and \(SupplierId eq guid'[^)]*\)\)&\$select=SupplierId,SupplierName$/,
      ),
    ]);
  });

  it("sends 100 UUID codes, too long for a GET, as a $batch of the one read", async () => {
    const v4 = suppliersV4(paging(100, v4Page));
    const v4Read = lookup("ID", "name", { region_code: "EU" }, MANY);
    const v4Url = v4.service.url({ entitySet: "Suppliers", ...specOf(v4Read) });
    expect(v4Url.length).toBeGreaterThan(MAX_GET_URL);
    expect(await v4.client.query(v4Read)).toHaveLength(100);
    expect(v4.net.log).toEqual(["HEAD ", "POST $batch"]);

    const v2 = suppliersV2(paging(100, v2Page));
    const v2Read = lookup("SupplierId", "SupplierName", { PlantId: "P100" }, MANY);
    const v2Url = v2.service.url({ entitySet: "SupplierSet", ...specOf(v2Read) });
    expect(v2Url.length).toBeGreaterThan(v4Url.length);
    expect(await v2.client.query(v2Read)).toHaveLength(100);
    expect(v2.net.log).toEqual(["HEAD ", "POST $batch"]);
    expect(v2.net.batches[0]).toEqual([
      expect.stringMatching(/^GET SupplierSet\?\$top=200&\$filter=\(PlantId eq 'P100' and /),
    ]);
  });

  it("v2: follows __next until every row of the codes is read, each long page as a $batch", async () => {
    const { client, net } = suppliersV2(paging(40, v2Page));
    const read = lookup("SupplierId", "SupplierName", { PlantId: "P100" }, MANY);
    const rows = await client.query(read);
    expect(rows.map((row) => (row as { SupplierId: string }).SupplierId)).toEqual(MANY);
    // Gateway's __next repeats the filter: too long for a GET as well.
    expect(net.log).toEqual(["HEAD ", "POST $batch", "POST $batch", "POST $batch"]);
  });

  it("v4: follows @odata.nextLink until every row of the codes is read", async () => {
    const { client, net } = suppliersV4(paging(30, v4Page));
    const rows = await client.query(lookup("ID", "name", { region_code: "EU" }, CODES));
    expect(rows.map((row) => (row as { ID: string }).ID)).toEqual(CODES);
    expect(net.log.map((line) => line.split("?")[0])).toEqual(["GET Suppliers", "GET Suppliers"]);
  });
});

/** The engine's read spec of a lookup. */
function specOf(read: ReturnType<typeof lookup>) {
  return { filter: read.filter, select: read.controls.$select, top: read.controls.$limit };
}
