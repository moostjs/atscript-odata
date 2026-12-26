import { readFileSync } from "node:fs";

import type { THostComputeFn } from "@atscript/db/meta";
import { ClientError } from "@atscript/db-client";
import { parseMetadata } from "@atscript/odata";
import {
  $alias,
  $blk,
  $sh,
  defineAnnotatedType,
  type TAtscriptAnnotatedType,
} from "@atscript/typescript/utils";
import { afterAll, describe, expect, it, vi } from "vite-plus/test";

import {
  propsOf,
  viewOf as compiledView,
  type ViewOptions,
} from "../../../odata/src/__tests__/view-type";
import { createODataClientFactory, type ODataClient } from "../index";
import { generateService, removeCompiled } from "./compile";
import {
  empty,
  fixture,
  json,
  rejection,
  text,
  token,
  v2Rows,
  v4Rows,
  type Reply,
} from "./helpers";

afterAll(removeCompiled);

const ROOT = "https://odata.example.com/odata/v4/roastery";
const XML = readFileSync(new URL("fixtures/roastery/roastery.xml", import.meta.url), "utf8");

type Node = TAtscriptAnnotatedType;

/** A view of `entry` named `<id>s`: writable, with the host field soldKg (input ID), by default. */
const viewOf = (entry: Node, id: string, options: ViewOptions = {}) =>
  compiledView(entry, id, {
    name: `${id}s`,
    writable: true,
    hosts: { soldKg: ["ID"] },
    ...options,
  });

/**
 * `<annotations> export annotate <source> as <id> { @meta.label '…' <field> … }`, as the compiler
 * builds the copy: an alias of `source` with annotations of its own, the block's fields its own
 * nodes.
 */
function copyOf(
  source: Node,
  id: string,
  labels: Record<string, string> = {},
  annotations: Record<string, unknown> = {},
): Node {
  const metadata = new Map(Object.entries(annotations));
  const copy = { __is_atscript_annotated_type: true, type: null, metadata, id };
  $alias(copy as unknown as Node, source);
  const fields = Object.keys(labels);
  if (fields.length > 0) {
    $sh(
      copy,
      fields.map((field) => [[field, 2]]),
    );
    $blk(
      null,
      0,
      copy,
      fields.map((field) => [[["meta.label", labels[field]]], [[field, 2]]]),
    );
  }
  return copy as unknown as Node;
}

const label = (type: Node, field: string) => propsOf(type).get(field)!.metadata.get("meta.label");

const COFFEE = {
  ID: 1,
  name: "Yirgacheffe",
  origin_code: "ET",
  process_code: "W",
  price: 18.5,
  costPrice: 9,
  currency_code: "EUR",
  stockKg: 120,
  "@odata.etag": 'W/"1"',
};

/** The roastery as a fixed registration over a scripted `fetch`, and a writable view of Coffee. */
function roastery(script: Reply[] = []) {
  const f = fixture(parseMetadata(XML), ROOT, script, {}, "roastery");
  const odata = createODataClientFactory({
    services: [{ name: "roastery", service: f.service, types: f.types }],
  });
  const Coffee = f.types.Coffee!;
  const CoffeeRow = viewOf(Coffee, "CoffeeRow");
  const compute = vi.fn<THostComputeFn>(async (rows, ctx) => {
    if (!ctx.fields.has("soldKg")) return;
    for (const row of rows) row.soldKg = (row.ID as number) * 10;
  });
  return { ...f, odata, Coffee, CoffeeRow, compute };
}

/** The URLs called, below the service root. */
const paths = (net: { urls(): string[] }) => net.urls().map((url) => url.replace(`${ROOT}/`, ""));

describe("a view's URL and client", () => {
  it("is <prefix>/<service>/<view name>, written into the view, and resolves to its entity set", () => {
    const { odata, CoffeeRow } = roastery();
    expect(odata.urlOf(CoffeeRow)).toBe("/odata/roastery/CoffeeRows");
    expect(CoffeeRow.metadata.get("db.http.path" as never)).toBe("/odata/roastery/CoffeeRows");
    expect(odata.resolve("/odata/roastery/CoffeeRows")).toEqual({
      service: "roastery",
      entitySet: "Coffees",
      view: "CoffeeRows",
    });
    // The entity set keeps its own URL and client.
    expect(odata.resolve("/odata/roastery/Coffees")).toEqual({
      service: "roastery",
      entitySet: "Coffees",
    });
    const client = odata("/odata/roastery/CoffeeRows") as ODataClient;
    expect(client.url).toBe("/odata/roastery/CoffeeRows");
    expect(client.entitySet).toBe("Coffees");
    expect((odata.client(CoffeeRow) as ODataClient).url).toBe("/odata/roastery/CoffeeRows");
  });

  it("refuses a view named as an entity set of its service, and two views of one name", () => {
    const { odata, Coffee } = roastery();
    expect(() => odata.urlOf(viewOf(Coffee, "Coffee", { name: "Cafes" }))).toThrow(
      'urlOf(Coffee): service "roastery" has an entity set "Cafes"; give the view another name (@db.view)',
    );
    odata.urlOf(viewOf(Coffee, "CoffeeRow"));
    expect(() => odata.urlOf(viewOf(Coffee, "CoffeeRow"))).toThrow(
      'urlOf(CoffeeRow): service "roastery" serves another view named "CoffeeRows"',
    );
  });

  it("refuses a view that is no thin view of its entity set, naming why", () => {
    const { odata, Coffee, types } = roastery();
    const refused = (type: Node, why: string) =>
      expect(() => odata.urlOf(type)).toThrow(
        `View "${(type.metadata as Map<string, unknown>).get("db.view") as string}" cannot be read in the browser: ${why}. The browser reads a view that extends its entity set's type and adds @db.compute.host fields; serve other views from a Moost server.`,
      );
    refused(
      viewOf(Coffee, "Joined", {
        annotate: (h) =>
          h.annotate("db.view.joins" as never, { target: () => types.OrderItem } as never, true),
      }),
      'it joins "OrderItem"',
    );
    refused(
      viewOf(Coffee, "Filtered", {
        annotate: (h) => h.annotate("db.view.filter" as never, {} as never),
      }),
      "it has a @db.view.filter",
    );
    refused(
      viewOf(Coffee, "Extra", {
        extra: (h) => h.prop("note", defineAnnotatedType().designType("string").$type),
      }),
      '"note" is no field of Coffee and no @db.compute.host field',
    );
    refused(
      viewOf(Coffee, "Renamed", {
        extra: (h) => h.prop("name", defineAnnotatedType().designType("string").$type),
      }),
      'it declares "name" again',
    );
  });
});

describe("an `annotate … as` copy of a view", () => {
  it("is served as its view, as a copy of an entity set's type is served as its set", async () => {
    const { odata, Coffee, CoffeeRow, compute, net } = roastery([v4Rows([COFFEE])]);
    // A label on an inherited field: the copy's own node, no field of Coffee's for `isSameProp`.
    const Form = copyOf(CoffeeRow, "CoffeeRowForm", { name: "Coffee name" });
    const CoffeeForm = copyOf(Coffee, "CoffeeForm", { name: "Coffee name" });
    expect(odata.urlOf(CoffeeForm)).toBe("/odata/roastery/Coffees");
    expect((odata.client(CoffeeForm) as ODataClient).type).toBe(Coffee);

    expect(odata.urlOf(Form)).toBe("/odata/roastery/CoffeeRows");
    expect(odata.urlOf(CoffeeRow)).toBe("/odata/roastery/CoffeeRows");
    expect(Form.metadata.get("db.http.path" as never)).toBe("/odata/roastery/CoffeeRows");
    // One computation: registered through the copy, it is the view's.
    odata.computeHost(Form, compute);
    expect(() => odata.computeHost(CoffeeRow, compute)).toThrow(/registered already/);
    const client = odata.client(Form) as ODataClient;
    expect(client.url).toBe("/odata/roastery/CoffeeRows");
    expect(await client.query({ controls: { $select: ["name", "soldKg"] } } as never)).toEqual([
      expect.objectContaining({ name: "Yirgacheffe", soldKg: 10 }),
    ]);
    expect(paths(net)).toEqual(["Coffees?$top=1000&$select=name,ID"]);
    // The client reads and describes the view, as the client of CoffeeForm is Coffee's.
    expect(client.type).toBe(CoffeeRow);
    const meta = await client.meta();
    const props = (
      meta.type.type as { props: Record<string, { metadata: Record<string, unknown> }> }
    ).props;
    expect(props.name!.metadata["meta.label"]).toBe(label(CoffeeRow, "name"));
    expect(label(Form, "name")).toBe("Coffee name");
  });

  it("is a view of its own when it declares one: refused with a filter, served at its own URL with a name", async () => {
    const { odata, CoffeeRow, compute, net } = roastery([v4Rows([COFFEE])]);
    const Active = copyOf(
      CoffeeRow,
      "ActiveCoffeeRow",
      {},
      { "db.view": "ActiveCoffeeRows", "db.view.filter": {} },
    );
    expect(() => odata.urlOf(Active)).toThrow(
      'View "ActiveCoffeeRows" cannot be read in the browser: it has a @db.view.filter.',
    );
    const Cards = copyOf(
      CoffeeRow,
      "CoffeeCard",
      { name: "Coffee name" },
      { "db.view": "CoffeeCards" },
    );
    expect(odata.urlOf(Cards)).toBe("/odata/roastery/CoffeeCards");
    expect(odata.urlOf(CoffeeRow)).toBe("/odata/roastery/CoffeeRows");
    expect(Cards.metadata.get("db.http.path" as never)).toBe("/odata/roastery/CoffeeCards");
    expect(odata.resolve("/odata/roastery/CoffeeCards")).toEqual({
      service: "roastery",
      entitySet: "Coffees",
      view: "CoffeeCards",
    });
    // Its own computation, client and description: the copy's labels.
    odata.computeHost(Cards, compute);
    const client = odata.client(Cards) as ODataClient;
    expect(await client.query({ controls: { $select: ["name", "soldKg"] } } as never)).toEqual([
      expect.objectContaining({ name: "Yirgacheffe", soldKg: 10 }),
    ]);
    expect(paths(net)).toEqual(["Coffees?$top=1000&$select=name,ID"]);
    expect(client.type).toBe(Cards);
    const meta = await client.meta();
    const props = (
      meta.type.type as { props: Record<string, { metadata: Record<string, unknown> }> }
    ).props;
    expect(props.name!.metadata["meta.label"]).toBe("Coffee name");
  });

  it("is served next to its view, a copy that labels nothing or the view's own field included", () => {
    const { odata, CoffeeRow } = roastery();
    const Plain = copyOf(CoffeeRow, "CoffeeRowPlain");
    const Card = copyOf(CoffeeRow, "CoffeeRowCard", { soldKg: "Sold (kg)" });
    expect(odata.urlOf(CoffeeRow)).toBe("/odata/roastery/CoffeeRows");
    expect(odata.urlOf(Plain)).toBe("/odata/roastery/CoffeeRows");
    expect(odata.urlOf(Card)).toBe("/odata/roastery/CoffeeRows");
    expect(odata.urlOf(copyOf(Card, "CoffeeRowTile"))).toBe("/odata/roastery/CoffeeRows");
    expect(odata.resolve("/odata/roastery/CoffeeRows")).toEqual({
      service: "roastery",
      entitySet: "Coffees",
      view: "CoffeeRows",
    });
  });
});

describe("reading a view", () => {
  it("selects the host field's inputs instead of it, computes it, and takes them out again", async () => {
    const { odata, CoffeeRow, compute, net } = roastery([v4Rows([COFFEE])]);
    odata.computeHost(CoffeeRow, compute);
    const rows = await odata.client(CoffeeRow).query({
      controls: { $select: ["name", "soldKg"] },
    } as never);
    // ID, the computation's input, is the key: the row keeps it, as every read carries the key.
    expect(rows).toEqual([expect.objectContaining({ name: "Yirgacheffe", soldKg: 10 })]);
    expect(rows[0]).toHaveProperty("ID", 1);
    expect(compute).toHaveBeenCalledWith(expect.any(Array), { fields: new Set(["soldKg"]) });
    expect(paths(net)).toEqual(["Coffees?$top=1000&$select=name,ID"]);
  });

  it("computes every host field without $select, and none the $select leaves out", async () => {
    const { odata, CoffeeRow, compute, net } = roastery([v4Rows([COFFEE]), v4Rows([COFFEE])]);
    odata.computeHost(CoffeeRow, compute);
    const client = odata.client(CoffeeRow);
    const [row] = (await client.query()) as Record<string, unknown>[];
    expect(row).toMatchObject({ ID: 1, name: "Yirgacheffe", soldKg: 10 });
    await client.query({ controls: { $select: ["name"] } } as never);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(paths(net)).toEqual(["Coffees?$top=1000", "Coffees?$top=1000&$select=name,ID"]);
  });

  it("computes every host field for an empty $select, and refuses one that includes and excludes", async () => {
    const { odata, CoffeeRow, compute, net } = roastery([v4Rows([COFFEE])]);
    odata.computeHost(CoffeeRow, compute);
    const client = odata.client(CoffeeRow);
    const [row] = (await client.query({ controls: { $select: [] } } as never)) as object[];
    expect(row).toMatchObject({ ID: 1, name: "Yirgacheffe", soldKg: 10 });
    const $select = { soldKg: 1, name: 0 };
    expect(await rejection(() => client.query({ controls: { $select } } as never))).toMatchObject({
      status: 400,
      body: { code: "INVALID_QUERY", errors: [{ path: "$select", code: "INVALID_QUERY" }] },
    });
    expect(paths(net)).toEqual(["Coffees?$top=1000"]);
  });

  it("computes the host field on one(), pages() and the row insert() returns", async () => {
    const { odata, CoffeeRow, compute, net } = roastery([
      json(COFFEE),
      v4Rows([COFFEE], 1),
      token("T1"),
      json(COFFEE, { status: 201 }),
    ]);
    odata.computeHost(CoffeeRow, compute);
    const client = odata.client(CoffeeRow);
    const one = await client.one(1, { controls: { $select: ["soldKg"] } } as never);
    // The key, read as the stand-in for a selection of host fields only, stays.
    expect(one).toMatchObject({ ID: 1, soldKg: 10 });
    const page = await client.pages({ controls: { $select: ["name", "soldKg"] } } as never, 1, 10);
    expect(page.data).toEqual([expect.objectContaining({ name: "Yirgacheffe", soldKg: 10 })]);
    const draft = {
      name: "Sidamo",
      origin_code: "ET",
      process_code: "N",
      price: "20",
      costPrice: "9",
    };
    const created = await client.insert({ ...draft, soldKg: 3 } as never, { returning: true });
    expect(created.row).toMatchObject({ ID: 1, soldKg: 10 });
    expect(paths(net).slice(0, 2)).toEqual([
      "Coffees(ID=1)?$select=ID",
      "Coffees?$top=10&$select=name,ID&$orderby=ID asc&$count=true",
    ]);
    // The view's own field is not sent.
    expect(net.calls.at(-1)).toMatchObject({ method: "POST" });
    expect(JSON.parse(net.calls.at(-1)!.body!)).not.toHaveProperty("soldKg");
  });

  it("rejects every call while the host fields have no computation, and reads once they have", async () => {
    const { odata, CoffeeRow, compute } = roastery([v4Rows([COFFEE])]);
    const client = odata.client(CoffeeRow);
    const error = await rejection(() => client.query());
    expect(error).not.toBeInstanceOf(ClientError);
    expect((error as Error).message).toBe(
      '"CoffeeRows" declares @db.compute.host fields (soldKg): register their computation with odata.computeHost(CoffeeRow, fn)',
    );
    await expect(client.meta()).rejects.toThrow(/declares @db.compute.host fields/);
    odata.computeHost(CoffeeRow, compute);
    expect(await client.query({ controls: { $select: ["soldKg"] } } as never)).toEqual([
      expect.objectContaining({ soldKg: 10 }),
    ]);
  });

  it("refuses a registration twice, of a view without host fields, and of a type that is no view", () => {
    const { odata, Coffee, CoffeeRow, compute } = roastery();
    odata.computeHost(CoffeeRow, compute);
    expect(() => odata.computeHost(CoffeeRow, compute)).toThrow(
      "computeHost(CoffeeRow): the view's computation is registered already",
    );
    expect(() => odata.computeHost(viewOf(Coffee, "Plain", { hosts: {} }), compute)).toThrow(
      'computeHost(Plain): "Plains" declares no @db.compute.host field',
    );
    expect(() => odata.computeHost(Coffee, compute)).toThrow(
      "computeHost(Coffee): not a view (no @db.view.for); pass a view of an entity set's type",
    );
  });

  it("reads a view without host fields as the entity set, unregistered", async () => {
    const { odata, Coffee, net } = roastery([v4Rows([COFFEE])]);
    const plain = viewOf(Coffee, "CoffeeCard", { hosts: {} });
    await odata.client(plain).query({ controls: { $select: ["name"] } } as never);
    expect(paths(net)).toEqual(["Coffees?$top=1000&$select=name,ID"]);
  });

  /** An `aggregate()` with these controls. */
  const grouped = (controls: object) => (c: ODataClient) => c.aggregate({ controls } as never);
  it.each([
    [
      "a filter",
      (c: ODataClient) => c.query({ filter: { soldKg: { $gt: 1 } } } as never),
      "filter",
    ],
    [
      "a filter under $or",
      (c: ODataClient) => c.query({ filter: { $or: [{ name: "x" }, { soldKg: 1 }] } } as never),
      "filter",
    ],
    [
      "$sort",
      (c: ODataClient) => c.query({ controls: { $sort: { soldKg: -1 } } } as never),
      "sort",
    ],
    ["count", (c: ODataClient) => c.count({ filter: { soldKg: 1 } } as never), "filter"],
    [
      "$groupBy",
      grouped({ $groupBy: ["soldKg"], $select: [{ $fn: "count", $field: "*", $as: "n" }] }),
      "groupBy",
    ],
    [
      "an aggregate",
      grouped({
        $groupBy: ["origin_code"],
        $select: ["origin_code", { $fn: "sum", $field: "soldKg", $as: "kg" }],
      }),
      "aggregate",
    ],
    [
      "$having",
      grouped({
        $groupBy: ["origin_code"],
        $select: ["origin_code"],
        $having: { soldKg: { $gt: 1 } },
      }),
      "having",
    ],
    [
      "a grouped $select",
      grouped({ $groupBy: ["origin_code"], $select: ["origin_code", "soldKg"] }),
      "groupedSelect",
    ],
    [
      "an aggregate's $where",
      grouped({
        $groupBy: ["origin_code"],
        $select: [
          "origin_code",
          { $fn: "count", $field: "*", $as: "n", $where: { $or: [{ soldKg: { $gt: 1 } }] } },
        ],
      }),
      "filter",
    ],
    [
      "a calendar bucket",
      grouped({
        $groupBy: ["month"],
        $select: [{ $bucket: "month", $field: "soldKg", $as: "month" }],
      }),
      "bucket",
    ],
  ])(
    "refuses the host field in %s with moost-db's 400 FIELD_HOST_COMPUTED",
    async (_, call, op) => {
      const { odata, CoffeeRow, compute, net } = roastery();
      odata.computeHost(CoffeeRow, compute);
      const error = (await rejection(() =>
        call(odata.client(CoffeeRow) as ODataClient),
      )) as ClientError;
      expect(error).toBeInstanceOf(ClientError);
      expect(error.status).toBe(400);
      expect(error.body).toMatchObject({
        code: "FIELD_HOST_COMPUTED",
        params: { field: "soldKg", op },
        errors: [{ path: "soldKg", code: "FIELD_HOST_COMPUTED", params: { field: "soldKg", op } }],
      });
      expect(net.calls).toEqual([]);
    },
  );

  it("takes an aggregate's alias named like a host field in $sort and $having: it names no field", async () => {
    const { odata, CoffeeRow, compute, net } = roastery([
      v4Rows([{ origin_code: "ET", soldKg: 120 }]),
    ]);
    odata.computeHost(CoffeeRow, compute);
    const rows = await odata.client(CoffeeRow).aggregate({
      controls: {
        $groupBy: ["origin_code"],
        $select: ["origin_code", { $fn: "sum", $field: "stockKg", $as: "soldKg" }],
        $sort: { soldKg: -1 },
        $having: { soldKg: { $gt: 1 } },
      },
    } as never);
    expect(rows).toEqual([{ origin_code: "ET", soldKg: 120 }]);
    expect(paths(net)).toEqual([
      "Coffees?$apply=groupby((origin_code),aggregate(stockKg with sum as soldKg))/filter(soldKg gt 1)&$orderby=soldKg desc",
    ]);
    expect(compute).not.toHaveBeenCalled();
  });

  it("takes out every host field the read does not serve, even one the computation fills", async () => {
    const { odata, Coffee } = roastery([v4Rows([COFFEE]), v4Rows([COFFEE])]);
    const Badged = viewOf(Coffee, "BadgedCoffee", { hosts: { soldKg: ["ID"], badge: ["name"] } });
    const compute = vi.fn<THostComputeFn>(async (rows) => {
      for (const row of rows) Object.assign(row, { soldKg: 1, badge: "x" });
    });
    odata.computeHost(Badged, compute);
    const client = odata.client(Badged);
    const [row] = (await client.query({
      controls: { $select: ["ID", "soldKg"] },
    } as never)) as Record<string, unknown>[];
    expect(compute.mock.calls[0]![1].fields).toEqual(new Set(["soldKg"]));
    expect(row).toMatchObject({ ID: 1, soldKg: 1 });
    expect(row).not.toHaveProperty("badge");
    // An exclusion serves every host field but the excluded ones.
    const [other] = (await client.query({
      controls: { $select: { badge: 0 } },
    } as never)) as Record<string, unknown>[];
    expect(other).toMatchObject({ ID: 1, name: "Yirgacheffe", soldKg: 1 });
    expect(other).not.toHaveProperty("badge");
  });

  it("keeps an insert whose returned row fails to compute: no row, one POST, a warning", async () => {
    const { odata, CoffeeRow, net } = roastery([token("T1"), json(COFFEE, { status: 201 })]);
    odata.computeHost(CoffeeRow, async () => {
      throw new Error("OrderItems: 403");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const created = await odata.client(CoffeeRow).insert(
        {
          name: "Sidamo",
          origin_code: "ET",
          process_code: "N",
          price: "20",
          costPrice: "9",
        } as never,
        { returning: true },
      );
      expect(created).toEqual({ insertedId: 1 });
      expect(net.calls.filter((call) => call.method === "POST")).toHaveLength(1);
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]![0]).toContain("the read-back failed: Error: OrderItems: 403");
    } finally {
      warn.mockRestore();
    }
  });

  it("carries the version token and $actions on the view's rows; an update sends the row's token", async () => {
    const answer: Reply = (call) =>
      call.method === "PATCH"
        ? empty()
        : call.url.includes("Coffees?")
          ? v4Rows([{ ...COFFEE, active: true }])
          : token("T1");
    const { odata, CoffeeRow, net } = roastery([answer, answer, answer]);
    odata.computeHost(CoffeeRow, async (rows, ctx) => {
      for (const row of rows) if (ctx.fields.has("soldKg")) row.soldKg = 5;
    });
    const client = odata.client(CoffeeRow) as ODataClient;
    expect((await client.meta()).actions.map((action) => action.name)).toContain("retire");
    const [row] = (await client.query({
      controls: { $select: ["name", "soldKg"], $actions: true },
    } as never)) as Record<string, unknown>[];
    expect(paths(net)[0]).toBe("Coffees?$top=1000&$select=name,ID,active");
    expect(row).toMatchObject({ ID: 1, name: "Yirgacheffe", soldKg: 5, __etag: 'W/"1"' });
    expect(row!.$actions).toContain("retire");
    expect(row).not.toHaveProperty("active");
    await client.update({ ID: 1, name: "Sidamo", soldKg: 3, __etag: row!.__etag } as never);
    expect(net.calls.at(-1)).toMatchObject({
      method: "PATCH",
      headers: expect.objectContaining({ "if-match": 'W/"1"' }),
    });
    expect(JSON.parse(net.calls.at(-1)!.body!)).toEqual({ name: "Sidamo" });
  });
});

describe("a host field reading an object", () => {
  type Fields = Record<string, unknown>;
  const TRIPPIN = "https://services.odata.org/TripPinRESTierService";
  const TRIPPIN_XML = readFileSync(
    new URL(
      "../../../odata/src/__tests__/fixtures/metadata/TripPinRESTierService.xml",
      import.meta.url,
    ),
    "utf8",
  );
  const CITY = { CountryRegion: "US", Name: "Boise", Region: "ID" };
  const HOME = { Address: "Main St", City: CITY };
  const PLACES = [{ Address: "First St", City: CITY }];
  const PERSON = { UserName: "r", FirstName: "Russell", HomeAddress: HOME, AddressInfo: PLACES };

  /**
   * One person read with `$select` through a view whose `card` reads HomeAddress whole and
   * `places` AddressInfo: the row without its card, and what the computation got.
   */
  async function read($select: unknown, person: Fields = PERSON, hosts?: Record<string, string[]>) {
    const f = fixture(parseMetadata(TRIPPIN_XML), TRIPPIN, [v4Rows([person])], {}, "trippin");
    const odata = createODataClientFactory({
      services: [{ name: "trippin", service: f.service, types: f.types }],
    });
    const PersonRow = viewOf(f.types.Person!, "PersonRow", {
      hosts: hosts ?? { card: ["HomeAddress"], places: ["AddressInfo"] },
    });
    const saw: Fields[] = [];
    odata.computeHost(PersonRow, (rows, { fields }) => {
      for (const row of rows as Fields[]) {
        saw.push(structuredClone(row));
        for (const field of fields) row[field] = field === "card" ? row.HomeAddress : "computed";
      }
    });
    const [row] = (await odata
      .client(PersonRow)
      .query({ controls: { $select } } as never)) as Fields[];
    const { card, ...rest } = row!;
    return { row: rest, card, saw: saw[0]!, select: f.net.urls()[0]!.split("$select=")[1] };
  }

  it.each<[string, unknown, object]>([
    ["a part", ["HomeAddress.Address", "card"], { HomeAddress: { Address: "Main St" } }],
    [
      "a part, in a map",
      { "HomeAddress.Address": 1, card: true },
      { HomeAddress: { Address: "Main St" } },
    ],
    [
      "the object and a part of it",
      ["HomeAddress", "HomeAddress.Address", "card"],
      { HomeAddress: HOME },
    ],
    [
      "a deeper path",
      ["HomeAddress.City.Name", "card"],
      { HomeAddress: { City: { Name: "Boise" } } },
    ],
    ["an object inside", ["HomeAddress.City", "card"], { HomeAddress: { City: CITY } }],
    [
      "parts at two levels",
      ["HomeAddress.City.Name", "HomeAddress.Address", "card"],
      { HomeAddress: { Address: "Main St", City: { Name: "Boise" } } },
    ],
    [
      "the key beside a part",
      ["UserName", "HomeAddress.Address", "card"],
      { HomeAddress: { Address: "Main St" } },
    ],
    ["nothing of the object", ["card"], {}],
  ])(
    "returns what $select names of it and computes from the whole: %s",
    async (_, $select, own) => {
      const { row, card, saw } = await read($select, { UserName: "r", HomeAddress: HOME });
      expect(row).toEqual({ UserName: "r", ...own });
      // The computation got it whole, and what it handed on (`card` is the object) stays whole.
      expect(saw.HomeAddress).toEqual(HOME);
      expect(card).toEqual(HOME);
    },
  );

  it.each<[string, unknown, object]>([
    ["one member", { "HomeAddress.Address": 0 }, { HomeAddress: { City: CITY } }],
    [
      "a deeper member",
      { "HomeAddress.City.Name": 0 },
      { HomeAddress: { Address: "Main St", City: { CountryRegion: "US", Region: "ID" } } },
    ],
    ["every member", { "HomeAddress.Address": 0, "HomeAddress.City": 0 }, {}],
    [
      "every member, one by one",
      {
        "HomeAddress.Address": 0,
        "HomeAddress.City.Name": 0,
        "HomeAddress.City.CountryRegion": 0,
        "HomeAddress.City.Region": false,
      },
      {},
    ],
    ["the object", { HomeAddress: 0 }, {}],
    ["the object and a member of it", { "HomeAddress.City": 0, HomeAddress: 0 }, {}],
    ["the key", { UserName: 0 }, { HomeAddress: HOME }],
  ])(
    "leaves out what $select excludes of it and computes from the whole: %s",
    async (_, $select, own) => {
      const { row, card } = await read($select, { UserName: "r", HomeAddress: HOME });
      expect(row).toEqual({ UserName: "r", places: "computed", ...own });
      expect(card).toEqual(HOME);
    },
  );

  it("keeps a null object where a part of it is read, and leaves it out where none is", async () => {
    const none = { UserName: "r", HomeAddress: null };
    const of = async ($select: unknown, person: Fields = none) => (await read($select, person)).row;
    expect(await of(["HomeAddress.Address", "card"])).toEqual(none);
    expect(await of(["HomeAddress.City.Name", "card"])).toEqual(none);
    expect(await of(["card"])).toEqual({ UserName: "r" });
    expect(await of({ "HomeAddress.Address": 0 })).toEqual({ ...none, places: "computed" });
    const all = { "HomeAddress.Address": 0, "HomeAddress.City": 0 };
    expect(await of(all)).toEqual({ UserName: "r", places: "computed" });
    const inner = { UserName: "r", HomeAddress: { Address: "Main St", City: null } };
    expect(await of(["HomeAddress.City.Name", "card"], inner)).toEqual({
      UserName: "r",
      HomeAddress: { City: null },
    });
  });

  it("takes a member read for the computation out of its object, a null one too", async () => {
    const hosts = { town: ["HomeAddress.City.Name"] };
    const of = async ($select: unknown, person: Fields) => (await read($select, person, hosts)).row;
    const row = { UserName: "r", HomeAddress: { City: { Name: "Boise" } } };
    expect(await of(["town"], row)).toEqual({ UserName: "r", town: "computed" });
    const none = { UserName: "r", HomeAddress: null };
    expect(await of(["town"], none)).toEqual({ UserName: "r", town: "computed" });
    const both = { UserName: "r", HomeAddress: { Address: "Main St", City: { Name: "Boise" } } };
    expect(await of(["HomeAddress.Address", "town"], both)).toEqual({
      UserName: "r",
      HomeAddress: { Address: "Main St" },
      town: "computed",
    });
  });

  it("refuses to leave a member out of a collection, as the entity set does", async () => {
    const error = await rejection(() => read({ "AddressInfo.City": 0 }));
    expect(error).toMatchObject({
      status: 400,
      message:
        '$select: "AddressInfo.City" cannot be left out: the service selects "AddressInfo" as a whole only',
    });
  });
});

/** The `$metadata` of an amount or quantity, for both OData versions. */
const amount = (name: string, term: string, unit: string) =>
  `<Property Name="${name}" Type="Edm.Decimal" Precision="15" Scale="2" sap:unit="${unit}"><Annotation Term="Org.OData.Measures.V1.${term}" Path="${unit}"/></Property>`;
/** The `$metadata` of the currency or unit it refers to. */
const code = (name: string, semantics: string) =>
  `<Property Name="${name}" Type="Edm.String" sap:semantics="${semantics}"/>`;

describe("a view's rows and those of its entity set", () => {
  const ROW = {
    ID: 1,
    name: "Sample",
    total: "10.00",
    currency: "EUR",
    weight: "2.50",
    weightUnit: "KG",
    fee: 1.5,
    feeCurrency: "GBP",
    price: { amount: "5.00", currency: "USD", note: "net" },
  };
  const SCHEMA = `<ComplexType Name="Price">${amount("amount", "ISOCurrency", "currency")}${code("currency", "currency-code")}<Property Name="note" Type="Edm.String"/></ComplexType>
    <EntityType Name="Order"><Key><PropertyRef Name="ID"/></Key>
      <Property Name="ID" Type="Edm.Int32" Nullable="false"/><Property Name="name" Type="Edm.String"/>
      ${amount("total", "ISOCurrency", "currency")}${code("currency", "currency-code")}
      ${amount("weight", "Unit", "weightUnit")}${code("weightUnit", "unit-of-measure")}
      ${amount("fee", "ISOCurrency", "feeCurrency").replace("Edm.Decimal", "Edm.Double")}${code("feeCurrency", "currency-code")}
      <Property Name="price" Type="s.Price"/></EntityType>
    <EntityContainer Name="C"><EntitySet Name="Orders" EntityType="s.Order"/></EntityContainer>`;
  const SAP = 'xmlns:sap="http://www.sap.com/Protocols/SAPData"';
  const METADATA = {
    v4: `<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx"><edmx:DataServices><Schema Namespace="s" xmlns="http://docs.oasis-open.org/odata/ns/edm" ${SAP}>${SCHEMA}</Schema></edmx:DataServices></edmx:Edmx>`,
    v2: `<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"><edmx:DataServices xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" m:DataServiceVersion="2.0"><Schema Namespace="s" xmlns="http://schemas.microsoft.com/ado/2008/09/edm" ${SAP}>${SCHEMA}</Schema></edmx:DataServices></edmx:Edmx>`,
  };

  /** The service's answer: of the order, what the request's `$select` names. */
  const answer =
    (rows: typeof v4Rows): Reply =>
    (call) => {
      const select = new URL(call.url, ROOT).searchParams.get("$select");
      const out: Record<string, unknown> = {};
      for (const path of select?.split(",") ?? Object.keys(ROW)) {
        const [name, member] = path.split("/") as [keyof typeof ROW, "amount" | undefined];
        out[name] = member
          ? { ...(out[name] as object), [member]: ROW.price[member] }
          : structuredClone(ROW[name]);
      }
      return rows([out]);
    };

  /** The order read with `$select` from the entity set, and with `mark` through the view. */
  async function both(version: "v2" | "v4", inputs: string[], $select: unknown) {
    const reply = answer(version === "v2" ? v2Rows : v4Rows);
    const f = fixture(parseMetadata(METADATA[version]), ROOT, [reply, reply], {}, "shop");
    const odata = createODataClientFactory({
      services: [{ name: "shop", service: f.service, types: f.types }],
    });
    const Order = f.types.Order!;
    const OrderRow = viewOf(Order, "OrderRow", { hosts: { mark: inputs } });
    odata.computeHost(OrderRow, (rows) => {
      for (const row of rows as Record<string, unknown>[]) row.mark = "computed";
    });
    const read = async (type: Node, select: unknown) =>
      (
        (await odata.client(type).query({ controls: { $select: select } } as never)) as object[]
      )[0]!;
    const plain = await read(Order, $select);
    const excludes = Object.values($select as object).includes(0);
    const withMark = Array.isArray($select)
      ? [...$select, "mark"]
      : { ...($select as object), ...(!excludes && { mark: 1 }) };
    return { plain, view: await read(OrderRow, withMark) };
  }

  const INPUTS = [
    ["currency", "weightUnit", "feeCurrency", "price.currency"],
    ["price"],
    ["total", "price.amount"],
  ];
  const { ID, name, total, currency, weight, weightUnit, fee, feeCurrency, price } = ROW;
  const { note, ...paid } = price;
  const without = (...names: string[]) =>
    Object.fromEntries(Object.entries(ROW).filter(([field]) => !names.includes(field)));
  const cases: [string, unknown, object, versions?: ("v2" | "v4")[]][] = [
    ["an amount", ["total"], { ID, total, currency }],
    ["an amount, in a map", { total: 1 }, { ID, total, currency }],
    ["a quantity", ["weight"], { ID, weight, weightUnit }],
    // Its type takes no annotation (`@db.amount.currency.ref` needs a decimal).
    ["an amount in a float", ["fee"], { ID, fee, feeCurrency }],
    // OData v2 sends an object as a whole only: the rows are cut.
    ["an amount in an object", ["price.amount"], { ID, price: paid }],
    ["an amount in an object, in a map", { "price.amount": 1 }, { ID, price: paid }],
    ["another member of the object", ["price.note"], { ID, price: { note } }],
    ["an object", ["price"], { ID, price }],
    ["an object and a part of it", ["price.note", "price"], { ID, price }],
    ["no amount", ["name"], { ID, name }],
    ["all but the currency", { currency: 0 }, without("currency")],
    ["all but the unit", { weightUnit: 0 }, without("weightUnit")],
    [
      "all but the currency in the object",
      { "price.currency": 0 },
      { ...ROW, price: { amount: price.amount, note } },
      ["v4"],
    ],
    ["all but an amount and its currency", { total: 0, currency: 0 }, without("total", "currency")],
    [
      "all but an amount in an object and its currency",
      { "price.amount": 0, "price.currency": 0 },
      { ...ROW, price: { note } },
      ["v4"],
    ],
  ];

  it.each(
    cases.flatMap(([what, $select, expected, versions = ["v4", "v2"]]) =>
      versions.map((version) => ({ what, $select, expected, version })),
    ),
  )("are the same but for the host field: $what ($version)", async (one) => {
    for (const inputs of INPUTS) {
      const { plain, view } = await both(one.version, inputs, one.$select);
      expect(plain).toEqual(one.expected);
      expect(view).toEqual({ ...plain, mark: "computed" });
    }
  });
});

describe("writing through a view", () => {
  it("sends every write to the entity set without the view's own fields", async () => {
    // The CSRF token, the entity's current ETag (no version token given), the write.
    const answer: Reply = (call) =>
      call.method === "PATCH"
        ? empty()
        : call.method === "GET" && call.url.includes("Coffees(")
          ? json(COFFEE, { headers: { etag: 'W/"1"' } })
          : token("T1");
    const { odata, CoffeeRow, compute, net } = roastery([answer, answer, answer]);
    odata.computeHost(CoffeeRow, compute);
    const result = await odata
      .client(CoffeeRow as never)
      .update({ ID: 1, name: "Sidamo", soldKg: 99 } as never);
    expect(result).toEqual({ matchedCount: 1, modifiedCount: 1 });
    expect(net.calls.at(-1)).toMatchObject({ method: "PATCH" });
    expect(JSON.parse(net.calls.at(-1)!.body!)).toEqual({ name: "Sidamo" });
    // preflight answers the payload as the write sends it: without the view's own fields.
    const calls = net.calls.length;
    expect(
      await odata.client(CoffeeRow as never).preflight({ ID: 1, soldKg: 99 } as never, "patch"),
    ).toEqual({ ID: 1 });
    expect(net.calls).toHaveLength(calls);
  });

  it("refuses writes through a view that is not @db.view.writable", async () => {
    const { odata, Coffee, net } = roastery();
    const readOnly = viewOf(Coffee, "CoffeeCard", { writable: false, hosts: {} });
    const client = odata.client(readOnly);
    for (const write of [
      () => client.insert({ name: "x" } as never),
      () => client.update({ ID: 1, name: "x" } as never),
      () => client.remove(1 as never),
      () => client.preflight({ name: "x" } as never, "insert"),
      () => client.preflight({ ID: 1, name: "x" } as never, "patch"),
      () => client.preflight({ ID: 1, name: "x" } as never, "replace"),
    ]) {
      const error = (await rejection(write)) as ClientError;
      expect(error.status).toBe(400);
      expect(error.body).toMatchObject({
        code: "NOT_SUPPORTED",
        message: expect.stringContaining('the view "CoffeeCards" takes no writes'),
      });
    }
    expect(net.calls).toEqual([]);
  });
});

describe("a view over a live service", () => {
  it("follows its entity set's live type: on the slow path its inherited fields stay the entity set's", async () => {
    const generated = await generateService(XML, "roastery", "EN");
    const Coffee = generated.types.Coffee as Node;
    const CoffeeRow = viewOf(Coffee, "CoffeeRow");
    // A label in another language: the slow path.
    const live = XML.replace('String="Cup score"', 'String="Tassenpunkte"');
    const odata = createODataClientFactory({
      services: [
        {
          baseUrl: ROOT,
          model: generated.model,
          types: generated.types,
          fetch: async () => text(live, "application/xml"),
          batch: false,
        },
      ],
    });
    odata.computeHost(CoffeeRow, vi.fn());
    const connections = await odata.connect();
    expect(connections.roastery!.fast).toBe(false);
    const meta = await odata.client(CoffeeRow).meta();
    const props = (
      meta.type.type as { props: Record<string, { metadata: Record<string, unknown> }> }
    ).props;
    expect(props.score!.metadata["meta.label"]).toBe("Tassenpunkte");
    // Only the view's own field is read-only: the others are the entity set's fields.
    expect(Object.keys(meta.fields).filter((path) => meta.fields[path]!.readOnly)).toEqual([
      "soldKg",
    ]);
    expect(propsOf(CoffeeRow).get("name")).toBe(propsOf(Coffee).get("name"));
  });

  it.each(["before", "after"])(
    "answers 404 when the service dropped its entity set, as the type's own client: asked %s connect()",
    async (when) => {
      const saved = await generateService(XML, "roastery");
      const Coffee = saved.types.Coffee as Node;
      const CoffeeRow = viewOf(Coffee, "CoffeeRow");
      const live = XML.replace(/<EntitySet Name="Coffees"[\s\S]*?<\/EntitySet>/, "")
        .replaceAll(/<NavigationPropertyBinding [^>]*Target="Coffees"\/>/g, "")
        .replaceAll(/<Annotations Target="[^"]*\/Coffees"[\s\S]*?<\/Annotations>/g, "");
      expect(live).not.toContain('Name="Coffees"');
      const asked: string[] = [];
      const odata = createODataClientFactory({
        services: [
          {
            baseUrl: ROOT,
            fetch: async (url: string) => {
              asked.push(url);
              return text(live, "application/xml");
            },
            model: saved.model,
            types: saved.types,
          },
        ],
      });
      if (when === "after") await odata.connect();
      odata.computeHost(CoffeeRow as never, async () => {});
      for (const type of [Coffee, CoffeeRow]) {
        const client = odata.client(type) as ODataClient;
        for (const call of [
          () => client.query(),
          () => client.meta(),
          () => client.insert({ ID: 1 } as never),
        ]) {
          expect(await rejection(call)).toMatchObject({
            status: 404,
            body: { code: "NOT_FOUND" },
          });
        }
      }
      expect(odata.urlOf(Coffee)).toBe("/odata/roastery/Coffees");
      // Only the documents were read.
      expect(asked.every((url) => url.includes("$metadata"))).toBe(true);
    },
  );

  it("makes a copy of the view it served follow the live entity set too, its own label kept", async () => {
    const generated = await generateService(XML, "roastery", "EN");
    const Coffee = generated.types.Coffee as Node;
    const CoffeeRow = viewOf(Coffee, "CoffeeRow");
    const Form = copyOf(CoffeeRow, "CoffeeRowForm", { name: "Coffee name" });
    // Coffee's name is longer live, and score relabelled.
    const live = XML.replace(
      'MaxLength="60" Nullable="false"',
      'MaxLength="80" Nullable="false"',
    ).replace('String="Cup score"', 'String="Tassenpunkte"');
    const odata = createODataClientFactory({
      services: [
        {
          baseUrl: ROOT,
          model: generated.model,
          types: generated.types,
          fetch: async () => text(live, "application/xml"),
          batch: false,
        },
      ],
    });
    odata.computeHost(Form, vi.fn());
    expect((await odata.connect()).roastery!.fast).toBe(false);
    expect(label(CoffeeRow, "score")).toBe("Tassenpunkte");
    expect(label(Form, "score")).toBe("Tassenpunkte");
    // The copy's labelled field is the live field too.
    const maxLength = (type: Node) => propsOf(type).get("name")!.metadata.get("expect.maxLength");
    expect(maxLength(Coffee)).toEqual({ length: 80 });
    expect(maxLength(Form)).toEqual({ length: 80 });
    expect(label(Form, "name")).toBe("Coffee name");
    expect(label(CoffeeRow, "name")).not.toBe("Coffee name");
  });

  it("keeps the URL of a copy served as a view of its own when it follows the live entity set", async () => {
    const generated = await generateService(XML, "roastery", "EN");
    const Coffee = generated.types.Coffee as Node;
    const CoffeeRow = viewOf(Coffee, "CoffeeRow");
    const Cards = copyOf(
      CoffeeRow,
      "CoffeeCard",
      { name: "Coffee name" },
      { "db.view": "CoffeeCards" },
    );
    const live = XML.replace('String="Cup score"', 'String="Tassenpunkte"');
    const odata = createODataClientFactory({
      services: [
        {
          baseUrl: ROOT,
          model: generated.model,
          types: generated.types,
          fetch: async () => text(live, "application/xml"),
          batch: false,
        },
      ],
    });
    odata.computeHost(CoffeeRow, vi.fn());
    odata.computeHost(Cards, vi.fn());
    expect((await odata.connect()).roastery!.fast).toBe(false);
    expect(label(Cards, "score")).toBe("Tassenpunkte");
    expect(label(Cards, "name")).toBe("Coffee name");
    expect(Cards.metadata.get("db.view" as never)).toBe("CoffeeCards");
    expect(Cards.metadata.get("db.http.path" as never)).toBe("/odata/roastery/CoffeeCards");
    expect(CoffeeRow.metadata.get("db.http.path" as never)).toBe("/odata/roastery/CoffeeRows");
  });

  it.each([
    ["before", true],
    ["after", false],
  ])(
    "registered %s connect(), reads the live entry on the slow path: a host field whose input the service dropped is not served",
    async (_, first) => {
      const generated = await generateService(XML, "roastery", "EN");
      const Coffee = generated.types.Coffee as Node;
      const CoffeeRow = viewOf(Coffee, "CoffeeRow", {
        hosts: { soldKg: ["ID"], noteLen: ["notes"] },
      });
      // The live service dropped `notes`, and relabelled `score` (the slow path).
      const live = XML.replace(/<Property Name="notes"[\s\S]*?<\/Property>/, "").replace(
        'String="Cup score"',
        'String="Tassenpunkte"',
      );
      const reads: string[] = [];
      const odata = createODataClientFactory({
        services: [
          {
            baseUrl: ROOT,
            model: generated.model,
            types: generated.types,
            fetch: async (url: string) => {
              if (url.includes("$metadata")) return text(live, "application/xml");
              reads.push(decodeURIComponent(url).replace(`${ROOT}/`, ""));
              return v4Rows([COFFEE]);
            },
            batch: false,
          },
        ],
      });
      const compute = vi.fn<THostComputeFn>(async (rows) => {
        for (const row of rows) Object.assign(row, { soldKg: 1, noteLen: 9 });
      });
      if (first) odata.computeHost(CoffeeRow, compute);
      expect((await odata.connect()).roastery!.fast).toBe(false);
      if (!first) odata.computeHost(CoffeeRow, compute);
      const client = odata.client(CoffeeRow);
      const meta = await client.meta();
      expect(Object.keys(meta.fields)).not.toContain("notes");
      expect(meta.fields.noteLen).toBeUndefined();
      expect(meta.fields.soldKg).toEqual({
        sortable: false,
        filterable: false,
        hostComputed: true,
        readOnly: true,
      });
      const [row] = (await client.query()) as Record<string, unknown>[];
      expect(compute.mock.calls[0]![1].fields).toEqual(new Set(["soldKg"]));
      expect(row).toMatchObject({ ID: 1, soldKg: 1 });
      expect(row).not.toHaveProperty("noteLen");
      await client.query({ controls: { $select: ["name", "soldKg"] } } as never);
      expect(reads).toEqual(["Coffees?$top=1000", "Coffees?$top=1000&$select=name,ID"]);
      // Named, it is unknown, as any field the live service lacks (and as moost-db answers it).
      const error = (await rejection(() =>
        client.query({ controls: { $select: ["name", "noteLen"] } } as never),
      )) as ClientError;
      expect(error.status).toBe(400);
      expect(error.body).toMatchObject({
        code: "INVALID_QUERY",
        errors: [{ path: "noteLen", code: "UNKNOWN_FIELD", params: { field: "noteLen" } }],
      });
      expect(reads).toHaveLength(2);
    },
  );
});
