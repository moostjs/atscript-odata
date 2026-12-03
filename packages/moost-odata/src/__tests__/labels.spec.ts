import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  HOST,
  json,
  readableController,
  serve,
  served,
  stopServers,
  type ODataCall,
  type ODataRoute,
} from "./helpers";

afterEach(stopServers);

const ROOT = `${HOST}/odata/v4/catalog`;

const uuid = (i: number): string => `6f1c2a52-0e4b-4f43-9d0c-${String(i).padStart(12, "0")}`;
/** As many codes as atscript-ui asks for in one lookup (since 0.1.208). */
const CODES = Array.from({ length: 50 }, (_, i) => uuid(i));
/** Twice as many: a filter of them is too long for a GET. */
const MANY = Array.from({ length: 100 }, (_, i) => uuid(i));

/**
 * The read atscript-ui's dictionary labels send (0.1.208): scope AND codes, key and label,
 * `$limit` twice the codes.
 */
const lookup = (codes: string[]) =>
  ({
    filter: { $and: [{ region_code: "EU" }, { ID: { $in: codes } }] },
    controls: { $select: ["ID", "name"], $limit: codes.length * 2 },
  }) as never;

/**
 * The suppliers of the codes a request's filter names, `size` rows a page (`$skiptoken`: the rows
 * already sent), the next link repeating the query.
 */
function suppliers(size: number): ODataRoute {
  return (call: ODataCall) => {
    const codes = [...call.path.matchAll(/[0-9a-f]{8}-[0-9a-f-]{27}/g)].map(([code]) => code);
    const skip = Number(/\$skiptoken=(\d+)/.exec(call.path)?.[1] ?? 0);
    const value = codes
      .slice(skip, skip + size)
      .map((ID) => ({ ID, name: `Supplier ${ID.slice(-3)}` }));
    if (skip + size >= codes.length) return json({ value });
    const query = encodeURI(call.path.replace(/&\$skiptoken=\d+$/, ""));
    return json({ value, "@odata.nextLink": `${query}&$skiptoken=${skip + size}` });
  };
}

async function catalog(size = 100) {
  const service = served("texts-v4-synthetic.xml", ROOT, suppliers(size));
  const server = await serve((app) =>
    app.registerControllers(readableController(service.table("Supplier"), "api/Suppliers")),
  );
  return { ...service, client: server.client("/api/Suppliers") };
}

describe("the lookup of Atscript UI's dictionary labels, through a Moost server", () => {
  it("reaches OData as the codes $in under the binding's scope, the key and the label", async () => {
    const { client, net } = await catalog();
    const rows = await client.query(lookup(CODES.slice(0, 3)));
    expect(rows).toEqual(CODES.slice(0, 3).map((ID) => ({ ID, name: `Supplier ${ID.slice(-3)}` })));
    expect(net.paths()).toEqual([
      `Suppliers?$top=6&$filter=(region_code eq 'EU' and (ID eq ${CODES[0]} or ID eq ${CODES[1]} or ID eq ${CODES[2]}))&$select=ID,name`,
    ]);
  });

  it("answers a lookup of 50 codes with one GET, $top=100", async () => {
    const { client, net } = await catalog();
    const rows = await client.query(lookup(CODES));
    expect(rows.map((row: { ID: string }) => row.ID)).toEqual(CODES);
    expect(net.batches).toHaveLength(0);
    expect(net.paths()).toEqual([
      `Suppliers?$top=100&$filter=(region_code eq 'EU' and (${CODES.map((c) => `ID eq ${c}`).join(" or ")}))&$select=ID,name`,
    ]);
  });

  it("answers 100 codes, read as a $batch of one GET: too long a URL for a GET", async () => {
    const { client, net } = await catalog();
    const rows = await client.query(lookup(MANY));
    expect(rows.map((row: { ID: string }) => row.ID)).toEqual(MANY);
    expect(net.batches).toHaveLength(1);
    expect(net.batches[0]).toEqual([expect.stringMatching(/^GET Suppliers\?\$top=200&\$filter=/)]);
  });

  it("follows the service's paging below 100 rows to the last code", async () => {
    const { client, net } = await catalog(40);
    const rows = await client.query(lookup(MANY));
    expect(rows.map((row: { ID: string }) => row.ID)).toEqual(MANY);
    expect(net.batches).toHaveLength(3);
  });
});
