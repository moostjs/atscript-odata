import {
  ActionNotFoundError,
  ClientError,
  ClientValidationError,
  VersionMismatchError,
} from "@atscript/db-client";
import {
  buildServiceTypes,
  createODataService,
  parseMetadata,
  type ODataFetch,
  type ServiceModel,
} from "@atscript/odata";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { afterAll, describe, expect, it } from "vite-plus/test";

import {
  server as batchServer,
  type Handler,
  type Received,
} from "../../../odata/src/__tests__/batch-server";
import { SALES_V2, SALES_V4 } from "../../../odata/src/__tests__/operations/fixtures";
import { createODataClientFactory, ODataClient, type ODataClientFactoryOptions } from "../index";
import { generateService, removeCompiled } from "./compile";
import { fixture, ORDERS_ROOT, rejection, valueHelpModel, vhKey } from "./helpers";

const ROOT = "https://sap.example.com/sales";

interface Call {
  method: string;
  /** Relative to the root, decoded. */
  url: string;
  headers: Record<string, string>;
  body?: unknown;
}

type Answer = (call: Call) => Response;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const odataError = (status: number, message: string) =>
  json({ error: { code: "X", message: { lang: "en", value: message } } }, status);

/**
 * A `fetch` of the service: the CSRF token, the `$metadata` (`xml`) and every other request
 * answered by `answer`. `calls` holds what reaches `answer`.
 */
function serve(answer: Answer, xml?: string): { fetch: ODataFetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: ODataFetch = async (url, init) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries((init.headers ?? {}) as Record<string, string>)) {
      headers[name.toLowerCase()] = value;
    }
    if (init.method === "HEAD") {
      return new Response(null, { status: 200, headers: { "x-csrf-token": "token-1" } });
    }
    const relative = decodeURIComponent(url.slice(ROOT.length + 1));
    if (xml && relative.startsWith("$metadata")) {
      return new Response(xml, { headers: { "content-type": "application/xml" } });
    }
    const call: Call = {
      method: init.method ?? "GET",
      url: relative,
      headers,
      ...(typeof init.body === "string" ? { body: JSON.parse(init.body) as unknown } : {}),
    };
    calls.push(call);
    return answer(call);
  };
  return { fetch, calls };
}

/** The client factory of the service of `xml`, its types built at runtime (a fixed registration). */
function sales(
  xml: string,
  answer: Answer = () => new Response(null, { status: 204 }),
  options: Omit<ODataClientFactoryOptions, "services"> = {},
) {
  const { fetch, calls } = serve(answer);
  const model = parseMetadata(xml);
  const service = createODataService({ model, baseUrl: ROOT, fetch });
  const built = buildServiceTypes(model, { service: "sales" });
  const factory = createODataClientFactory({
    ...options,
    services: [{ name: "sales", service, types: built }],
  });
  return {
    factory,
    calls,
    types: built.types,
    client: (set: string) => factory(`/odata/sales/${set}`),
  };
}

/**
 * The client factory of the service of `xml` behind the core's fake `$batch` server, which
 * answers each request, alone or as a part, with `handler`; `parts` holds what reached it.
 */
/** `batch: false`: the service's, which makes no `$batch` of its own. */
function batching(xml: string | ServiceModel, handler: Handler, options: { batch?: false } = {}) {
  const parts: Received[] = [];
  const net = batchServer(ROOT, (request) => {
    parts.push(request);
    return handler(request);
  });
  const model = typeof xml === "string" ? parseMetadata(xml) : xml;
  const service = createODataService({ model, baseUrl: ROOT, fetch: net.fetch, ...options });
  const built = buildServiceTypes(model, { service: "sales" });
  const operations = { service, types: built.types, plan: built.plan };
  return {
    net,
    parts,
    client: (set: string) =>
      new ODataClient({
        service,
        entitySet: set,
        type: built.types[model.entitySets[set]!.entityType.split(".").pop()!] as never,
        operations,
        url: `/odata/sales/${set}`,
      }) as any,
  };
}

const shown = (call: Call) => `${call.method} ${call.url}`;

/** A v2 order as the service answers it. */
const order = (values: Record<string, unknown> = {}, etag = 'W/"2"') => ({
  __metadata: { etag },
  OrderId: "1",
  Note: "ok",
  Release_ac: true,
  ...values,
});

/** A v4 order as the service answers it. */
const order4 = (values: Record<string, unknown> = {}, etag = 'W/"3"') => ({
  "@odata.etag": etag,
  OrderId: "1",
  Note: "ok",
  __OperationControl: { release: true },
  ...values,
});

afterAll(removeCompiled);

describe("the actions of an entity set (meta().actions)", () => {
  it("lists the operations bound to the set's type at their level, as a Moost server's base does (v2)", async () => {
    const { client, calls } = sales(SALES_V2);
    const meta = await client("OrderSet").meta();
    expect(meta.actions).toEqual([
      {
        name: "ReleaseOrder",
        label: "Release",
        level: "rows",
        processor: "backend",
        value: "/odata/sales/OrderSet/actions/ReleaseOrder",
        inputForm: "ReleaseOrderParams",
      },
      {
        name: "CopyOrder",
        label: "CopyOrder",
        level: "table",
        processor: "backend",
        value: "/odata/sales/OrderSet/actions/CopyOrder",
        inputForm: "CopyOrderParams",
      },
      {
        name: "CheckOrder",
        label: "CheckOrder",
        level: "rows",
        processor: "backend",
        value: "/odata/sales/OrderSet/actions/CheckOrder",
      },
    ]);
    // Unbound operations are no set's actions; a set without bound ones has none.
    expect((await client("ProductSet").meta()).actions).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("lists v4 bound actions and functions, never one the service marks never available", async () => {
    const meta = await sales(SALES_V4).client("Orders").meta();
    expect(meta.actions.map((a) => [a.name, a.label, a.level, a.inputForm ?? null])).toEqual([
      // The label of the UI.DataFieldForAction naming it.
      ["release", "Release order", "rows", "OrderReleaseParams"],
      ["closeAll", "closeAll", "table", "OrderCloseAllParams"],
      ["preview", "preview", "rows", null],
    ]);
  });

  it("serves each action's form: its live <Name>Params type; none for an action without parameters", async () => {
    const { client, types } = sales(SALES_V2);
    const orders = client("OrderSet");
    expect(await orders.getActionForm("ReleaseOrder")).toBe(types.ReleaseOrderParams);
    expect(await orders.getActionForm("CheckOrder")).toBeNull();
    expect(await orders.getActionForm("Unknown")).toBeNull();
    expect(await orders.getActionFormTexts("ReleaseOrder")).toBeUndefined();
  });

  it("labels an action by its type's @meta.label, as the app's annotate sets it", async () => {
    const { client, types } = sales(SALES_V2);
    (types.CopyOrderParams!.metadata as Map<string, unknown>).set("meta.label", "Copy");
    const meta = await client("OrderSet").meta();
    expect(meta.actions.find((a) => a.name === "CopyOrder")!.label).toBe("Copy");
  });
});

describe("action()", () => {
  it("runs an action on one row: the token read with the key, then the call with If-Match; no row is filtered", async () => {
    const { client, calls } = sales(SALES_V2, (call) =>
      call.method === "GET"
        ? json({ d: { results: [order({ Release_ac: false })] } })
        : json({ d: order({ Note: "done" }, 'W/"3"') }),
    );
    // The service says the action does not apply (Release_ac false): the browser calls anyway.
    const answer = await client("OrderSet").action("ReleaseOrder", [{ OrderId: "1" }], {
      Note: "done",
    });
    expect(calls.map(shown)).toEqual([
      "GET OrderSet?$filter=OrderId eq '1'&$select=OrderId",
      "POST ReleaseOrder?OrderId='1'&Note='done'",
    ]);
    expect(calls[1]!.headers["if-match"]).toBe('W/"2"');
    // What a Moost server's generated base answers: moost-db's summary with the values.
    expect(answer).toEqual({
      matched: 1,
      processed: 1,
      skipped: [],
      failed: [],
      value: [{ OrderId: "1", Note: "done", Release_ac: true, __etag: 'W/"3"' }],
    });
  });

  it("sends a function on rows and a table action with If-Match: *, reading nothing first", async () => {
    const { client, calls } = sales(SALES_V4, (call) =>
      call.url.includes("preview") ? json({ value: "1: ok" }) : new Response(null, { status: 204 }),
    );
    const orders = client("Orders");
    expect(await orders.action("preview", [{ OrderId: "1" }])).toMatchObject({
      processed: 1,
      value: ["1: ok"],
    });
    expect(await orders.action("closeAll", undefined, { reason: "eom" })).toEqual({});
    expect(calls.map(shown)).toEqual([
      "GET Orders(OrderId='1')/demo.sales.preview()",
      "POST Orders/demo.sales.closeAll",
    ]);
    expect(calls[0]!.headers["if-match"]).toBe("*");
    expect(calls[1]!.headers["if-match"]).toBe("*");
    expect(calls[1]!.body).toEqual({ reason: "eom" });
  });

  it.each([
    ["v2", SALES_V2, "OrderSet", "ReleaseOrder", "ReleaseOrderParams", "Note"],
    ["v4", SALES_V4, "Orders", "closeAll", "OrderCloseAllParams", "reason"],
  ] as const)(
    "drops the unknown fields of an input whose type says 'strip', the caller's input unchanged: %s",
    async (version, xml, set, name, form, field) => {
      const { client, calls, types } = sales(xml, (call) =>
        call.method === "GET"
          ? json({ d: { results: [order()] } })
          : version === "v2"
            ? json({ d: order() })
            : new Response(null, { status: 204 }),
      );
      const input = { [field]: "x", Nope: 1 };
      const ids = version === "v2" ? [{ OrderId: "1" }] : undefined;
      const refused = await rejection(() => client(set).action(name, ids, input));
      expect(refused).toBeInstanceOf(ClientValidationError);
      (types[form]!.metadata as Map<string, unknown>).set("expect.unknownProps", "strip");
      await client(set).action(name, ids, input);
      expect(input).toEqual({ [field]: "x", Nope: 1 });
      expect(JSON.stringify([calls.at(-1)!.url, calls.at(-1)!.body])).not.toContain("Nope");
      expect(JSON.stringify([calls.at(-1)!.url, calls.at(-1)!.body])).toContain(field);
    },
  );

  it("runs on the rows of an @db.table.appendOnly table too: the service decides what it changes", async () => {
    const { client, calls, types } = sales(SALES_V4);
    (types.Order!.metadata as Map<string, unknown>).set("db.table.appendOnly", true);
    const orders = client("Orders");
    expect((await orders.meta()).actions.map(({ name }) => name)).toContain("closeAll");
    expect(await orders.action("closeAll", undefined, { reason: "eom" })).toEqual({});
    expect(calls.map(shown)).toEqual(["POST Orders/demo.sales.closeAll"]);
  });

  it("reports a message about a parameter of a bound operation at that parameter, as of an unbound one", async () => {
    const refused = () =>
      json({ error: { code: "BAD_REASON", message: "Say why", target: "reason" } }, 400);
    const { client, factory } = sales(SALES_V4, refused);
    const orders = client("Orders");

    const viaAction = (await rejection(() =>
      orders.action("closeAll", undefined, { reason: "?" }),
    )) as ClientError;
    const viaCall = (await rejection(() =>
      factory.callByName(
        { service: "sales", operation: "demo.sales.closeAll", entitySet: "Orders" },
        { params: { reason: "?" } },
      ),
    )) as ClientError;

    for (const error of [viaAction, viaCall]) {
      expect(error).toBeInstanceOf(ClientError);
      expect(error.status).toBe(400);
      expect(error.errors).toEqual([{ path: "reason", message: "Say why", code: "BAD_REASON" }]);
    }
  });

  it("reports a parameter's message of an action on rows at that parameter: found with its rows", async () => {
    const refused = () =>
      json({ error: { code: "BAD_NOTE", message: "Too short", target: "note" } }, 400);
    // `release` is called on rows only: found without them, it is no operation at all.
    const one = sales(SALES_V4, (call) =>
      call.method === "GET" ? json({ value: [order4()] }) : refused(),
    );
    const alone = (await rejection(() =>
      one.client("Orders").action("release", [{ OrderId: "1" }], { note: "n" }),
    )) as ClientError;
    expect(alone.status).toBe(400);
    expect(alone.errors).toEqual([{ path: "note", message: "Too short", code: "BAD_NOTE" }]);
  });

  it("validates the input against the live form before any call", async () => {
    const { client, calls } = sales(SALES_V2);
    const orders = client("OrderSet");
    const wrong = await rejection(() =>
      orders.action("ReleaseOrder", [{ OrderId: "1" }], { Note: "x".repeat(41) }),
    );
    expect(wrong).toBeInstanceOf(ClientValidationError);
    expect((wrong as ClientValidationError).errors).toEqual([
      expect.objectContaining({ path: "Note" }),
    ]);
    const unknown = await rejection(() => orders.action("CopyOrder", undefined, { Other: 1 }));
    expect(unknown).toBeInstanceOf(ClientValidationError);
    expect(calls).toEqual([]);
  });

  it("refuses what db-client's action() refuses: an action it does not list, ids that are no array", async () => {
    const { client, calls } = sales(SALES_V2);
    const orders = client("OrderSet");
    expect(await rejection(() => orders.action("Unknown", [{ OrderId: "1" }]))).toBeInstanceOf(
      ActionNotFoundError,
    );
    expect(
      await rejection(() => orders.action("ReleaseOrder", { OrderId: "1" } as never)),
    ).toBeInstanceOf(TypeError);
    expect(calls).toEqual([]);
  });

  it("takes the row the token read finds for one id in whatever literal form; matches several by the codec's keys", async () => {
    // The service pads the key (SAP ALPHA): one id, one row read, that row.
    const { client, calls } = sales(SALES_V2, (call) =>
      call.method === "GET"
        ? json({ d: { results: [order({ OrderId: "0000000001" })] } })
        : json({ d: order({ OrderId: "0000000001" }) }),
    );
    await client("OrderSet").action("ReleaseOrder", [{ OrderId: "1" }]);
    expect(calls.map(shown)).toEqual([
      "GET OrderSet?$filter=OrderId eq '1'&$select=OrderId",
      "POST ReleaseOrder?OrderId='0000000001'",
    ]);

    // Several ids: each matched to its row, in any order; one the read lacks is 404.
    const many = batching(SALES_V2, (request) =>
      request.method === "GET"
        ? json({
            d: {
              results: request.resource.includes("'3'")
                ? [order()]
                : [order({ OrderId: "2" }, 'W/"two"'), order({}, 'W/"one"')],
            },
          })
        : json({ d: order() }),
    );
    await many.client("OrderSet").action("ReleaseOrder", [{ OrderId: "1" }, { OrderId: "2" }]);
    const posted = many.parts.filter((part) => part.method === "POST");
    expect(posted.map((part) => `${part.resource} ${part.headers["if-match"]}`)).toEqual([
      `ReleaseOrder?OrderId='1' W/"one"`,
      `ReleaseOrder?OrderId='2' W/"two"`,
    ]);
    const missing = (await rejection(() =>
      many.client("OrderSet").action("ReleaseOrder", [{ OrderId: "1" }, { OrderId: "3" }]),
    )) as ClientError;
    expect(missing.body.code).toBe("NOT_FOUND");
  });

  it("matches several ids to their rows by the value of a decimal key part, not its text", async () => {
    const decimalKey = SALES_V2.replaceAll(
      'Name="OrderId" Type="Edm.String" Nullable="false" MaxLength="10"',
      'Name="OrderId" Type="Edm.Decimal" Nullable="false" Precision="10" Scale="2"',
    ).replace(
      '<Parameter Name="OrderId" Type="Edm.String" Mode="In" MaxLength="10" Nullable="false"/>',
      '<Parameter Name="OrderId" Type="Edm.Decimal" Mode="In" Precision="10" Scale="2" Nullable="false"/>',
    );
    // The service answers its keys at their scale: "1.50" for the id "1.5".
    const many = batching(decimalKey, (request) =>
      request.method === "GET"
        ? json({
            d: {
              results: [
                order({ OrderId: "2.00" }, 'W/"two"'),
                order({ OrderId: "1.50" }, 'W/"one"'),
              ],
            },
          })
        : json({ d: order({ OrderId: "1.50" }) }),
    );
    await many.client("OrderSet").action("ReleaseOrder", [{ OrderId: "1.5" }, { OrderId: "2" }]);
    const posted = many.parts.filter((part) => part.method === "POST");
    expect(posted.map((part) => part.headers["if-match"])).toEqual(['W/"one"', 'W/"two"']);
  });

  it("matches a decimal key part typed by a type definition by value too (v4)", async () => {
    const typed = SALES_V4.replace(
      '<Property Name="OrderId" Type="Edm.String" Nullable="false" MaxLength="10"/>',
      '<Property Name="OrderId" Type="self.OrderNo" Nullable="false"/>',
    ).replace(
      '<ComplexType Name="OrderControl">',
      '<TypeDefinition Name="OrderNo" UnderlyingType="Edm.Decimal" Precision="10" Scale="2"/>\n      <ComplexType Name="OrderControl">',
    );
    const many = batching(typed, (request) =>
      request.method === "GET"
        ? json({
            value: [order4({ OrderId: "2.00" }, 'W/"two"'), order4({ OrderId: "1.50" }, 'W/"one"')],
          })
        : json(order4({ OrderId: "1.50" })),
    );
    await many.client("Orders").action("release", [{ OrderId: "1.5" }, { OrderId: "2" }]);
    const posted = many.parts.filter((part) => part.method === "POST");
    expect(posted.map((part) => part.headers["if-match"])).toEqual(['W/"one"', 'W/"two"']);
  });

  it("reads no rows on a set whose reads must filter outside its key: the runner reads the entity's ETag", async () => {
    // `Note` is required in every filter: a read of the rows by their key would be refused.
    const required = SALES_V2.replace(
      '<Property Name="Note" Type="Edm.String" MaxLength="40"/>',
      '<Property Name="Note" Type="Edm.String" MaxLength="40" sap:required-in-filter="true"/>',
    );
    expect(required).not.toBe(SALES_V2);
    const { client, calls } = sales(required, () => json({ d: order() }));
    await client("OrderSet").action("ReleaseOrder", [{ OrderId: "1" }]);
    expect(calls.map(shown)).toEqual([
      "GET OrderSet(OrderId='1')",
      "POST ReleaseOrder?OrderId='1'",
    ]);
    expect(calls[1]!.headers["if-match"]).toBe('W/"2"');
  });

  it("answers a row the token read does not find 404, as a Moost server, without a call", async () => {
    const { client, calls } = sales(SALES_V2, () => json({ d: { results: [] } }));
    const error = (await rejection(() =>
      client("OrderSet").action("ReleaseOrder", [{ OrderId: "9" }]),
    )) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.body).toEqual({ message: "Not found", statusCode: 404, code: "NOT_FOUND" });
    expect(calls.map((call) => call.method)).toEqual(["GET"]);
  });

  it("fails the row of several whose ETag read finds no entity as not found, never sending its call, as a Moost server", async () => {
    // `Note` is required in every filter: the runner reads each entity's ETag.
    const required = SALES_V2.replace(
      '<Property Name="Note" Type="Edm.String" MaxLength="40"/>',
      '<Property Name="Note" Type="Edm.String" MaxLength="40" sap:required-in-filter="true"/>',
    );
    const { client, net } = batching(required, (request) => {
      const id = /OrderId='(\d)'/.exec(request.resource)![1]!;
      if (id === "2") return odataError(request.method === "GET" ? 404 : 428, "No");
      return json({ d: order({ OrderId: id }, `W/"${id}"`) });
    });

    const answer = await client("OrderSet").action("ReleaseOrder", [
      { OrderId: "1" },
      { OrderId: "2" },
      { OrderId: "3" },
    ]);

    expect(net.batches[1]).toEqual([
      { changeset: ["POST ReleaseOrder?OrderId='1'"] },
      { changeset: ["POST ReleaseOrder?OrderId='3'"] },
    ]);
    expect(answer).toMatchObject({
      matched: 3,
      processed: 2,
      failed: [{ id: { OrderId: "2" }, reason: "Not found", status: 404, code: "NOT_FOUND" }],
      value: [expect.any(Object), null, expect.any(Object)],
    });
  });

  it("runs several rows as one $batch, each row on its own (isolated): the summary a Moost server answers", async () => {
    const { client, net } = batching(SALES_V2, (request) => {
      if (request.method === "GET") {
        return json({
          d: { results: ["1", "2", "3"].map((OrderId) => order({ OrderId }, `W/"${OrderId}"`)) },
        });
      }
      const id = /OrderId='(\d)'/.exec(request.resource)![1]!;
      return id === "2"
        ? odataError(400, "Order 2 is blocked")
        : json({ d: order({ OrderId: id }, 'W/"new"') });
    });
    const ids = [{ OrderId: "1" }, { OrderId: "2" }, { OrderId: "3" }];

    const answer = await client("OrderSet").action("ReleaseOrder", ids);

    expect(net.batches).toEqual([
      [
        { changeset: ["POST ReleaseOrder?OrderId='1'"] },
        { changeset: ["POST ReleaseOrder?OrderId='2'"] },
        { changeset: ["POST ReleaseOrder?OrderId='3'"] },
      ],
    ]);
    expect(answer).toEqual({
      matched: 3,
      processed: 2,
      skipped: [],
      failed: [
        { id: { OrderId: "2" }, reason: "Order 2 is blocked", status: 400, code: "INVALID_QUERY" },
      ],
      value: [
        { OrderId: "1", Note: "ok", Release_ac: true, __etag: 'W/"new"' },
        null,
        { OrderId: "3", Note: "ok", Release_ac: true, __etag: 'W/"new"' },
      ],
    });
  });

  it("sends more rows than the service's maxParts as several $batch requests, answered as one run", async () => {
    const parts: Received[] = [];
    const model = parseMetadata(SALES_V2);
    const net = batchServer(ROOT, (request) => {
      parts.push(request);
      if (request.method === "GET") {
        return json({
          d: { results: ["1", "2", "3"].map((OrderId) => order({ OrderId }, `W/"${OrderId}"`)) },
        });
      }
      const id = /OrderId='(\d)'/.exec(request.resource)![1]!;
      return id === "3"
        ? odataError(400, "Order 3 is blocked")
        : json({ d: order({ OrderId: id }) });
    });
    const service = createODataService({
      model,
      baseUrl: ROOT,
      fetch: net.fetch,
      batch: { maxParts: 2 },
    });
    const built = buildServiceTypes(model, { service: "sales" });
    const client = new ODataClient({
      service,
      entitySet: "OrderSet",
      type: built.types.Order as never,
      operations: { service, types: built.types, plan: built.plan },
      url: "/odata/sales/OrderSet",
    }) as any;

    const answer = await client.action("ReleaseOrder", [
      { OrderId: "1" },
      { OrderId: "2" },
      { OrderId: "3" },
    ]);

    expect(net.batches.map((batch) => batch.length)).toEqual([2, 1]);
    expect(answer).toMatchObject({
      matched: 3,
      processed: 2,
      failed: [{ id: { OrderId: "3" }, reason: "Order 3 is blocked", status: 400 }],
      value: [expect.any(Object), expect.any(Object), null],
    });
  });

  it("reads the tokens of many rows 50 at a time", async () => {
    const { client, parts } = batching(SALES_V2, (request) => {
      const ids = [...request.resource.matchAll(/OrderId(?: eq |=)'(\d+)'/g)].map(([, id]) => id!);
      const answers = ids.map((OrderId) => order({ OrderId }, `W/"${OrderId}"`));
      return json({ d: request.method === "GET" ? { results: answers } : answers[0] });
    });
    const ids = Array.from({ length: 120 }, (_, i) => ({ OrderId: String(i + 1) }));

    const answer = await client("OrderSet").action("ReleaseOrder", ids);

    const reads = parts.filter(({ method }) => method === "GET");
    expect(reads.map(({ resource }) => resource.split(" eq ").length - 1)).toEqual([50, 50, 20]);
    const calls = parts.filter(({ method }) => method === "POST");
    expect(calls.map(({ headers }) => headers["if-match"])).toEqual(
      ids.map(({ OrderId }) => `W/"${OrderId}"`),
    );
    expect(answer).toMatchObject({ matched: 120, processed: 120, failed: [] });
  });

  it("answers a row whose call the service does not allow (405) with the status 400", async () => {
    const { client } = batching(SALES_V2, (request) => {
      if (request.method === "GET")
        return json({ d: { results: [order(), order({ OrderId: "2" })] } });
      return request.resource.includes("'2'")
        ? new Response(null, { status: 405 })
        : json({ d: order() });
    });
    const ids = [{ OrderId: "1" }, { OrderId: "2" }];
    const { failed } = await client("OrderSet").action("ReleaseOrder", ids);
    const reason = "The service does not allow POST on this resource (HTTP 405)";
    expect(failed).toEqual([{ id: ids[1], reason, status: 400, code: "NOT_SUPPORTED" }]);
  });

  it("answers an error when every row failed: the first row's, with every row's entries at [i]", async () => {
    const { client } = batching(SALES_V2, (request) =>
      request.method === "GET"
        ? json({ d: { results: [order(), order({ OrderId: "2" })] } })
        : odataError(409, `Locked ${/OrderId='(\d)'/.exec(request.resource)![1]}`),
    );

    const error = (await rejection(() =>
      client("OrderSet").action("ReleaseOrder", [{ OrderId: "1" }, { OrderId: "2" }]),
    )) as ClientError;

    expect(error).toBeInstanceOf(ClientError);
    expect([error.status, error.body.code, error.body.message]).toEqual([
      409,
      "CONFLICT",
      "Locked 1",
    ]);
    expect(error.errors).toEqual([
      { path: "[0]", message: "Locked 1", code: "X" },
      { path: "[1]", message: "Locked 2", code: "X" },
    ]);
  });

  it("answers a row whose token met a change as its VersionMismatchError's status and code, the others run", async () => {
    const { client } = batching(SALES_V2, (request) => {
      if (request.resource.startsWith("OrderSet("))
        return json({ d: order({ OrderId: "2" }, 'W/"now"') });
      if (request.method === "GET")
        return json({ d: { results: [order(), order({ OrderId: "2" })] } });
      return request.resource.includes("'2'") ? odataError(412, "Changed") : json({ d: order() });
    });

    const answer = await client("OrderSet").action("ReleaseOrder", [
      { OrderId: "1" },
      { OrderId: "2" },
    ]);

    expect(answer.failed).toEqual([
      { id: { OrderId: "2" }, reason: "version_mismatch", status: 409, code: "VERSION_MISMATCH" },
    ]);
  });

  it("follows the live operation's grouping: a changeSet run is refused as a whole, the row named by Content-ID", async () => {
    const { client, net } = batching(SALES_V4, (request) => {
      if (request.method === "GET") {
        return json({ value: ["1", "2"].map((OrderId) => order4({ OrderId }, `W/"${OrderId}"`)) });
      }
      return request.resource.includes("'2'")
        ? json(
            {
              error: {
                code: "BLOCKED",
                message: "Order 2 is blocked",
                "@Core.ContentID": request.contentId,
              },
            },
            400,
          )
        : json(order4());
    });

    const error = (await rejection(() =>
      client("Orders").action("release", [{ OrderId: "1" }, { OrderId: "2" }], { note: "n" }),
    )) as ClientError;

    expect(net.batches).toEqual([
      [
        {
          changeset: [
            "POST Orders(OrderId='1')/demo.sales.release",
            "POST Orders(OrderId='2')/demo.sales.release",
          ],
        },
      ],
    ]);
    expect([error.status, error.body.code, error.body.message]).toEqual([
      400,
      "INVALID_QUERY",
      "Order 2 is blocked",
    ]);
    // The row at its index in the ids, its key as params.id, as a Moost server answers it.
    expect(error.errors).toEqual([
      {
        path: "[1]",
        message: "Order 2 is blocked",
        code: "BLOCKED",
        params: { id: { OrderId: "2" } },
      },
    ]);
  });

  it("answers a changeSet run refused with 412 as a Moost server: 503, the row named by Content-ID at [i] with its key", async () => {
    const { client } = batching(SALES_V4, (request) => {
      if (request.method === "GET") {
        return json({ value: ["1", "2"].map((OrderId) => order4({ OrderId }, `W/"${OrderId}"`)) });
      }
      return request.resource.includes("'2'")
        ? json(
            {
              error: {
                code: "412",
                message: "Precondition failed",
                "@Core.ContentID": request.contentId,
              },
            },
            412,
          )
        : json(order4());
    });

    const error = (await rejection(() =>
      client("Orders").action("release", [{ OrderId: "1" }, { OrderId: "2" }], { note: "n" }),
    )) as ClientError;

    expect([error.status, error.body.code]).toEqual([503, "SERIALIZATION_FAILURE"]);
    expect(error.errors).toEqual([
      { path: "", message: error.body.message },
      {
        path: "[1]",
        message: "Precondition failed",
        code: "412",
        params: { id: { OrderId: "2" } },
      },
    ]);
  });

  it("runs the rows one call per row with batch: false, answered alike; refuses a changeSet run", async () => {
    const handler: Handler = (request) => {
      if (request.method === "GET") {
        return json({ value: ["1", "2"].map((OrderId) => order4({ OrderId }, `W/"${OrderId}"`)) });
      }
      return request.resource.includes("'2'")
        ? json({ error: { code: "B", message: "No" } }, 400)
        : json(order4());
    };
    const { client, net } = batching(SALES_V4, handler, { batch: false });
    const ids = [{ OrderId: "1" }, { OrderId: "2" }];

    const refused = (await rejection(() => client("Orders").action("release", ids))) as ClientError;
    const v2 = batching(
      SALES_V2,
      (request) =>
        request.method === "GET"
          ? json({ d: { results: [order(), order({ OrderId: "2" })] } })
          : request.resource.includes("'2'")
            ? odataError(400, "No")
            : json({ d: order() }),
      { batch: false },
    );
    const answer = await v2.client("OrderSet").action("ReleaseOrder", ids);

    expect([refused.status, refused.body.code]).toEqual([400, "NOT_SUPPORTED"]);
    expect(net.log.filter((line) => line.startsWith("POST"))).toEqual([]);
    expect(v2.net.batches).toEqual([]);
    expect(answer).toMatchObject({ matched: 2, processed: 1, value: [expect.any(Object), null] });
    expect(answer.failed).toEqual([
      { id: { OrderId: "2" }, reason: "No", status: 400, code: "INVALID_QUERY" },
    ]);
  });

  it("answers a 412 on the row's token as moost-db's version mismatch, with the current token; 404 when gone", async () => {
    let gone = false;
    const { client } = sales(SALES_V2, (call) => {
      if (call.method === "POST") return odataError(412, "Changed");
      if (call.url.startsWith("OrderSet(")) {
        return gone ? odataError(404, "No order") : json({ d: order({}, 'W/"5"') });
      }
      return json({ d: { results: [order()] } });
    });
    const mismatch = await rejection(() =>
      client("OrderSet").action("ReleaseOrder", [{ OrderId: "1" }]),
    );
    expect(mismatch).toBeInstanceOf(VersionMismatchError);
    expect((mismatch as VersionMismatchError).currentVersion).toBe('W/"5"');
    gone = true;
    const missing = (await rejection(() =>
      client("OrderSet").action("ReleaseOrder", [{ OrderId: "1" }]),
    )) as ClientError;
    expect(missing.body.code).toBe("NOT_FOUND");
  });

  it("answers a 412 to a function's If-Match: * NOT_FOUND, no version mismatch: it sent no token, the entity is gone", async () => {
    const { factory, calls } = sales(SALES_V4, (call) =>
      call.url.includes("preview") ? odataError(412, "Precondition failed") : json(order4()),
    );
    const row = { OrderId: "1", __etag: 'W/"1"' };

    const error = await rejection(() =>
      factory.callByName("preview", { entitySet: "Orders", row }),
    );

    expect(error).toBeInstanceOf(ClientError);
    expect(error).not.toBeInstanceOf(VersionMismatchError);
    expect((error as ClientError).status).toBe(404);
    expect((error as ClientError).body).toMatchObject({ code: "NOT_FOUND" });
    // No read of the entity after the call: nothing to disambiguate.
    expect(calls.map((call) => [call.method, call.headers["if-match"]])).toEqual([["GET", "*"]]);
  });
});

describe("availability hints", () => {
  const answer: Answer = (call) =>
    call.url.startsWith("Orders(")
      ? json(order4({ __OperationControl: { release: false } }))
      : json({
          "@odata.count": 2,
          value: [order4(), order4({ OrderId: "2", __OperationControl: { release: false } })],
        });

  it("$actions lists on each row the row actions the live service offers on it, by its availability", async () => {
    const { client, calls } = sales(SALES_V4, answer);
    const rows = await client("Orders").query({ controls: { $actions: true, $select: ["Note"] } });
    expect(rows.map((row: any) => row.$actions)).toEqual([["release", "preview"], ["preview"]]);
    // The availability path is read for the hint alone, and taken out again.
    expect(calls[0]!.url).toContain("$select=Note,__OperationControl/release,OrderId");
    expect(rows[0]).toEqual({
      Note: "ok",
      OrderId: "1",
      __etag: 'W/"3"',
      $actions: ["release", "preview"],
    });

    const page = await client("Orders").pages({ controls: { $actions: true } }, 1, 10);
    expect(page.data.map((row: any) => row.$actions)).toEqual([
      ["release", "preview"],
      ["preview"],
    ]);
    // Without $select every property is read anyway and stays.
    expect(page.data[0]).toHaveProperty("__OperationControl");

    const one = await client("Orders").one("1", { controls: { $actions: true } });
    expect((one as any).$actions).toEqual(["preview"]);
  });

  it("leaves the rows alone without $actions", async () => {
    const rows = await sales(SALES_V4, answer).client("Orders").query({});
    expect(rows[0]).not.toHaveProperty("$actions");
  });

  it("availableActions is one key read; a row that does not exist has none", async () => {
    let missing = false;
    const { client, calls } = sales(SALES_V4, (call) =>
      missing ? odataError(404, "No order") : answer(call),
    );
    expect(await client("Orders").availableActions("1")).toEqual({ actions: ["preview"] });
    expect(calls.map(shown)).toEqual([
      "GET Orders(OrderId='1')?$select=OrderId,__OperationControl/release",
    ]);
    missing = true;
    expect(await client("Orders").availableActions("2")).toEqual({ actions: [] });
  });
});

describe("the factory's call()", () => {
  const getPrice = { service: "sales", operation: "GetPrice", paramsType: "GetPriceParams" };
  const releaseOrder = {
    service: "sales",
    operation: "ReleaseOrder",
    entitySet: "OrderSet",
    paramsType: "ReleaseOrderParams",
  };

  it("calls an unbound operation by its handle, its parameters validated against the live type", async () => {
    const { factory, calls } = sales(SALES_V2, () =>
      json({ d: { GetPrice: { Price: "1.50", Currency: "EUR" } } }),
    );
    const answer = await factory.call(getPrice, { params: { Material: "M-1" } });
    expect(answer.value).toEqual({ Price: "1.50", Currency: "EUR" });
    expect(calls.map(shown)).toEqual(["GET GetPrice?Material='M-1'"]);
    const invalid = await rejection(() => factory.call(getPrice, { params: {} }));
    expect(invalid).toBeInstanceOf(ClientValidationError);
    expect((invalid as ClientValidationError).errors).toEqual([
      expect.objectContaining({ path: "Material" }),
    ]);
    expect(calls).toHaveLength(1);
  });

  it("sends the row's own token on a bound one; a 412 on it is a version mismatch", async () => {
    let stale = false;
    const { factory, calls } = sales(SALES_V2, (call) => {
      if (call.method === "POST") return stale ? odataError(412, "Changed") : json({ d: order() });
      return json({ d: order({}, 'W/"7"') });
    });
    const row = { OrderId: "1", __etag: 'W/"2"' };
    // One row, its value: what the operation returned for it.
    expect((await factory.call(releaseOrder, { row, params: { Note: "n" } })).value).toEqual({
      OrderId: "1",
      Note: "ok",
      Release_ac: true,
      __etag: 'W/"2"',
    });
    expect(calls.map(shown)).toEqual(["POST ReleaseOrder?OrderId='1'&Note='n'"]);
    expect(calls[0]!.headers["if-match"]).toBe('W/"2"');
    stale = true;
    const error = await rejection(() => factory.call(releaseOrder, { row }));
    expect(error).toBeInstanceOf(VersionMismatchError);
    expect((error as VersionMismatchError).currentVersion).toBe('W/"7"');
  });

  it("finds the operation by the handle, whose form tells apart operations one name and binding share", async () => {
    const { fetch, calls } = serve(() => json({ d: order() }));
    const model = parseMetadata(SALES_V2);
    const service = createODataService({ model, baseUrl: ROOT, fetch });
    const built = buildServiceTypes(model, { service: "sales" });
    // A twin of ReleaseOrder in the plan: the same name and binding, another form.
    const release = built.plan.operations.find((op) => op.operation === "ReleaseOrder")!;
    built.plan.operations.push({ ...release, type: "ReleaseOrderTwinParams" });
    built.types.ReleaseOrderTwinParams = built.types.ReleaseOrderParams!;
    const factory = createODataClientFactory({
      services: [{ name: "sales", service, types: built }],
    });
    const row = { OrderId: "1", __etag: 'W/"2"' };

    await factory.call({ ...releaseOrder, paramsType: "ReleaseOrderTwinParams" }, { row });
    expect(calls.map(shown)).toEqual(["POST ReleaseOrder?OrderId='1'"]);
    // By name the two cannot be told apart.
    const ambiguous = (await rejection(() =>
      factory.callByName("ReleaseOrder", { entitySet: "OrderSet", row }),
    )) as ClientError;
    expect(ambiguous.errors).toEqual([expect.objectContaining({ code: "AMBIGUOUS_OPERATION" })]);
    expect(calls).toHaveLength(1);
  });

  it("reads the entity's ETag first for a row without its token (last-write-wins)", async () => {
    const { factory, calls } = sales(SALES_V2, () => json({ d: order() }));
    await factory.call(releaseOrder, { row: { OrderId: "1" } });
    expect(calls.map(shown)).toEqual([
      "GET OrderSet(OrderId='1')",
      "POST ReleaseOrder?OrderId='1'",
    ]);
    expect(calls[1]!.headers["if-match"]).toBe('W/"2"');
  });

  it("answers a row the service has no entity for as a Moost server does: 404 NOT_FOUND, its call not sent without If-Match", async () => {
    const { factory, calls } = sales(SALES_V2, (call) =>
      call.method === "GET" || call.url.includes("'8'")
        ? odataError(404, "No order")
        : json({ d: order() }),
    );
    const read = (await rejection(() =>
      factory.call(releaseOrder, { row: { OrderId: "9" } }),
    )) as ClientError;
    const answered = (await rejection(() =>
      factory.call(releaseOrder, { row: { OrderId: "8", __etag: 'W/"2"' } }),
    )) as ClientError;

    for (const error of [read, answered]) {
      expect(error).toBeInstanceOf(ClientError);
      expect(error.body).toEqual({ message: "Not found", statusCode: 404, code: "NOT_FOUND" });
    }
    expect(calls.map(shown)).toEqual([
      "GET OrderSet(OrderId='9')",
      "POST ReleaseOrder?OrderId='8'",
    ]);
  });

  it("sends `extra` untyped on OData v2 and refuses it on OData v4", async () => {
    const v2 = sales(SALES_V2, () => json({ d: { GetPrice: { Price: "1.50" } } }));
    await v2.factory.call(getPrice, { params: { Material: "M-1" }, extra: { Context: "SD" } });
    expect(v2.calls.map(shown)).toEqual(["GET GetPrice?Material='M-1'&Context='SD'"]);

    const v4 = sales(SALES_V4);
    const error = (await rejection(() =>
      v4.factory.callByName("CountOpen", { extra: { Context: "SD" } }),
    )) as ClientError;
    expect(error.status).toBe(400);
    expect(error.errors).toEqual([
      expect.objectContaining({ path: "Context", code: "UNKNOWN_PARAMETER" }),
    ]);
    expect(v4.calls).toEqual([]);
  });

  it("callByName() calls by name on the only service, and by an untyped handle; a name the service lacks is UNKNOWN_OPERATION", async () => {
    const { factory, calls } = sales(SALES_V2, () => new Response(null, { status: 204 }));
    await factory.callByName("RecalcPrices");
    await factory.callByName("CopyOrder", { entitySet: "OrderSet", params: { SourceOrder: "7" } });
    await factory.callByName({ service: "sales", operation: "RecalcPrices" });
    expect(calls.map(shown)).toEqual([
      "POST RecalcPrices",
      "POST CopyOrder?SourceOrder='7'",
      "POST RecalcPrices",
    ]);
    const unknown = (await rejection(() => factory.callByName("Gone"))) as ClientError;
    expect(unknown.status).toBe(400);
    expect(unknown.errors).toEqual([
      expect.objectContaining({ path: "", code: "UNKNOWN_OPERATION" }),
    ]);
    expect(
      await rejection(() => factory.callByName({ service: "other", operation: "X" })),
    ).toBeInstanceOf(Error);
  });

  it("refuses a name: call() takes a handle, callByName() a name", async () => {
    const { factory, calls } = sales(SALES_V2);
    // Untyped code, as a template or JavaScript passes it.
    const untyped = factory as unknown as { call(operation: unknown): Promise<unknown> };
    for (const operation of ["RecalcPrices", { service: "sales", operation: "RecalcPrices" }]) {
      const error = (await rejection(() => untyped.call(operation))) as Error;
      expect(error.message).toMatch(/pass the operation's handle .* with callByName\(\)/);
    }
    expect(calls).toEqual([]);
  });

  it("callByName() needs a handle when several services are registered", async () => {
    const factory = createODataClientFactory({
      services: [
        { name: "sales", service: createService(SALES_V2), types: sales(SALES_V2).types },
        { name: "sales4", service: createService(SALES_V4), types: sales(SALES_V4).types },
      ],
    });
    const error = await rejection(() => factory.callByName("RecalcPrices"));
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/2 services are registered/);
  });
});

/** An engine of the service of `xml` that answers nothing. */
function createService(xml: string) {
  return createODataService({
    model: parseMetadata(xml),
    baseUrl: ROOT,
    fetch: async () => new Response(null, { status: 204 }),
  });
}

describe("the caller's locale", () => {
  it("goes out as Accept-Language with action() and call(), the call defaults' header winning", async () => {
    const answer: Answer = (call) =>
      call.method === "GET"
        ? json({ d: { results: [order()] } })
        : json({ d: { GetPrice: { Price: "1" } } });
    const { factory, calls } = sales(SALES_V2, answer);
    await factory("/odata/sales/OrderSet", { locale: "de" }).action("ReleaseOrder", [
      { OrderId: "1" },
    ]);
    await factory.callByName("GetPrice", { params: { Material: "M" } }, { locale: "fr" });
    await factory.callByName("GetPrice", { params: { Material: "M" } });
    expect(calls.map((call) => call.headers["accept-language"])).toEqual([
      "de",
      "de",
      "fr",
      undefined,
    ]);

    const ignored = sales(SALES_V2, answer, { locale: "ignore" });
    await ignored.factory.callByName("GetPrice", { params: { Material: "M" } }, { locale: "fr" });
    const named = sales(SALES_V2, answer, { call: { headers: { "Accept-Language": "en" } } });
    await named.factory.callByName("GetPrice", { params: { Material: "M" } }, { locale: "fr" });
    expect(ignored.calls[0]!.headers["accept-language"]).toBeUndefined();
    expect(named.calls[0]!.headers["accept-language"]).toBe("en");
  });
});

describe("value-help services", () => {
  it("have no actions: the service's operations are those of its own sets, even of a set of the same name", async () => {
    // The service's own set named as a value-help service's, of a type with a bound action.
    const model = valueHelpModel(true, (xml) =>
      xml.replace(
        '<EntityContainer Name="Container">',
        '<Action Name="approve" IsBound="true"><Parameter Name="_it" Type="SAP__self.OrderType" Nullable="false"/></Action>\n            <EntityContainer Name="Container"><EntitySet Name="ZDEMO_COUNTRY_VH" EntityType="SAP__self.OrderType"/>',
      ),
    );
    const { service } = fixture(model, ORDERS_ROOT, [], {}, "orders");
    const { types } = buildServiceTypes(model, { service: "orders" });
    const factory = createODataClientFactory({ services: [{ name: "orders", service, types }] });
    const names = async (url: string) => (await factory(url).meta()).actions.map((a) => a.name);

    expect(await names("/odata/orders/Orders")).toEqual(["approve"]);
    expect(await names("/odata/orders/ZDEMO_COUNTRY_VH")).toEqual(["approve"]);
    const valueHelp = `/odata/orders/${encodeURIComponent(vhKey("zdemo_country_vh"))}/ZDEMO_COUNTRY_VH`;
    expect(await names(valueHelp)).toEqual([]);
  });
});

describe("a live service that changed since the build", () => {
  /** The generated modules of `saved`, registered live over a service whose `$metadata` is `live`. */
  async function changed(saved: string, live: string, answer: Answer) {
    const generated = await generateService(saved, "sales");
    const { fetch, calls } = serve(answer, live);
    const factory = createODataClientFactory({
      services: [{ baseUrl: ROOT, fetch, model: generated.model, types: generated.types }],
    });
    const { sales: connection } = await factory.connect();
    expect(connection!.fast).toBe(false);
    return { factory, calls, types: generated.types, connection: connection! };
  }

  it("shows and runs an operation only the live service has; one it lacks is gone, its handle UNKNOWN_OPERATION", async () => {
    // The build predates ReleaseOrder; the live service dropped CopyOrder.
    const saved = SALES_V2.replace(
      /<FunctionImport Name="ReleaseOrder"[\s\S]*?<\/FunctionImport>/,
      "",
    );
    const live = SALES_V2.replace(/<FunctionImport Name="CopyOrder"[\s\S]*?<\/FunctionImport>/, "");
    const { factory, calls, connection, types } = await changed(saved, live, (call) =>
      call.method === "GET" ? json({ d: { results: [order()] } }) : json({ d: order() }),
    );
    expect(types.ReleaseOrderParams).toBeUndefined();
    const orders = factory("/odata/sales/OrderSet");
    const meta = await orders.meta();
    expect(meta.actions.map((a) => [a.name, a.level, a.inputForm ?? null])).toEqual([
      ["ReleaseOrder", "rows", "ReleaseOrderParams"],
      ["CheckOrder", "rows", null],
    ]);
    // Its form is built from the live plan.
    expect(await orders.getActionForm("ReleaseOrder")).toBe(connection.types.ReleaseOrderParams);

    await orders.action("ReleaseOrder", [{ OrderId: "1" }], { Note: "a" });
    await factory.callByName("ReleaseOrder", {
      entitySet: "OrderSet",
      row: { OrderId: "1", __etag: 'W/"2"' },
      params: { Note: "b" },
    });
    expect(calls.filter((call) => call.method === "POST").map(shown)).toEqual([
      "POST ReleaseOrder?OrderId='1'&Note='a'",
      "POST ReleaseOrder?OrderId='1'&Note='b'",
    ]);

    const gone = (await rejection(() =>
      factory.call({
        service: "sales",
        operation: "CopyOrder",
        entitySet: "OrderSet",
        paramsType: "CopyOrderParams",
      }),
    )) as ClientError;
    expect(gone.status).toBe(400);
    expect(gone.errors).toEqual([expect.objectContaining({ code: "UNKNOWN_OPERATION" })]);
  });

  it("takes the form of the operation the live plan matched, not the class the handle names", async () => {
    // A `release` bound to the collection, ahead of the one bound to an entity, takes the name
    // `OrderReleaseParams` live: the compiled class is rebuilt as that one's form.
    const live = SALES_V4.replace(
      '<Action Name="release" IsBound="true">',
      '<Action Name="release" IsBound="true"><Parameter Name="_it" Type="Collection(self.Order)" Nullable="false"/></Action>\n      <Action Name="release" IsBound="true">',
    );
    const { factory, calls, types } = await changed(SALES_V4, live, () => json(order4()));
    const handle = {
      service: "sales",
      operation: "demo.sales.release",
      entitySet: "Orders",
      paramsType: "OrderReleaseParams",
    };
    // The compiled class is the collection one's form now: it has no `note`.
    expect([
      ...(types.OrderReleaseParams as TAtscriptAnnotatedType<any>).type.props.keys(),
    ]).toEqual([]);
    await factory.call(handle, { row: { OrderId: "1", __etag: 'W/"3"' }, params: { note: "x" } });
    expect(calls.map(shown)).toEqual(["POST Orders(OrderId='1')/demo.sales.release"]);
    expect(calls[0]!.body).toEqual({ note: "x" });
  });
});
