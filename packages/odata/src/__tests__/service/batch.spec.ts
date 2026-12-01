import { describe, expect, it } from "vite-plus/test";

import type { ServiceModel } from "../../edm/model";
import {
  batchAvailable,
  createODataService,
  type ODataBatch,
  type ODataCallInit,
  type ODataService,
  type ODataServiceOptions,
  type ODataWriteInit,
} from "../../service";
import { createSession, isODataError, ODataError, type ODataFetch } from "../../transport";
import { isNotFoundError, isODataWriteError, writeFailureOf } from "../../write";
import { server, type Handler, type Received } from "../batch-server";
import { empty, gatewayV2, GATEWAY_ROOT, HOST, json, model, text, v2Meta } from "./helpers";

const V2_ROOT = `${HOST}${GATEWAY_ROOT}`;
const V4_ROOT = "https://services.odata.org/TripPinRESTierService";
const ETAG = "W/\"datetime'2024-01-31T10%3A20%3A30.1230000'\"";
const NEW_ETAG = "W/\"datetime'2024-02-01T08%3A00%3A00.0000000'\"";
const STALE = 'W/"stale"';

const tripPin = (): ServiceModel => model("TripPinRESTierService.xml");

/** The Gateway fixture, its orders deletable (the fixture says `sap:deletable="false"`). */
function gateway2(): ServiceModel {
  const copy = structuredClone(gatewayV2());
  copy.entitySets.OrderSet!.capabilities.deletable = true;
  return copy;
}

/** An engine over `net`. */
function serviceOf(
  model: ServiceModel,
  baseUrl: string,
  net: { fetch: ODataFetch },
  extra: Partial<Omit<ODataServiceOptions, "model" | "baseUrl" | "fetch">> = {},
): ODataService {
  return createODataService({ model, baseUrl, fetch: net.fetch, ...extra });
}

function unscripted(request: Received): Response {
  return json(
    { error: { code: "UNSCRIPTED", message: `${request.method} ${request.resource}` } },
    { status: 599 },
  );
}

// ---------------------------------------------------------------------------------------------
// Outcomes compared: an error by what a host reads of it

function errorShape(error: unknown): unknown {
  if (!isODataError(error)) return error;
  const {
    name,
    kind,
    status,
    code,
    message,
    target,
    severity,
    details,
    body,
    headers,
    request,
    hint,
  } = error;
  return {
    name,
    kind,
    status,
    code,
    message,
    target,
    severity,
    details,
    body,
    headers,
    request,
    hint,
  };
}

function shape(results: PromiseSettledResult<unknown>[]): unknown[] {
  return results.map((result) =>
    result.status === "fulfilled"
      ? { fulfilled: result.value }
      : { rejected: errorShape(result.reason) },
  );
}

async function settled(promises: Promise<unknown>[]): Promise<PromiseSettledResult<unknown>[]> {
  return Promise.allSettled(promises);
}

function rejectionOf(result: PromiseSettledResult<unknown> | undefined): ODataError {
  if (result?.status !== "rejected") throw new Error("Expected a rejection");
  expect(result.reason).toBeInstanceOf(ODataError);
  return result.reason as ODataError;
}

// ---------------------------------------------------------------------------------------------
// v2: SAP Gateway

const orderWire = (id: string): Record<string, unknown> => ({
  __metadata: v2Meta(`${V2_ROOT}/OrderSet('${id}')`, "ZDEMO_ORDERS_SRV.Order", ETAG),
  OrderId: id,
  CustomerId: "C0001",
  CustomerName: "Acme Corp",
  Country: "DE",
  Status: "",
  OrderDate: "/Date(1706659200000)/",
  NetAmount: "1234.50",
  Currency: "EUR",
  ChangedAt: "/Date(1706696430123)/",
});

const v2Error = (status: number, code: string, message: string, details: object[] = []): Response =>
  json(
    {
      error: {
        code,
        message: { lang: "en", value: message },
        innererror: { transactionid: "T", errordetails: details },
      },
    },
    {
      status,
      headers: { "content-type": "application/json;charset=utf-8", dataserviceversion: "1.0" },
    },
  );

const gateway: Handler = (request) => {
  switch (`${request.method} ${request.resource}`) {
    case "GET OrderSet?$top=2&$inlinecount=allpages":
      return json({ d: { __count: "37", results: [orderWire("1"), orderWire("2")] } });
    case "GET OrderSet(OrderId='1')":
      return json({ d: orderWire("1") });
    case "GET OrderSet(OrderId='ZZ')":
      return v2Error(404, "/IWBEP/CM_MGW_RT/020", "Resource not found for segment 'Order'");
    case "GET OrderSet/$count?$filter=Country eq 'DE'":
      return text("12");
    case "GET GetOpenOrderCount":
      return json({ d: { GetOpenOrderCount: 42 } });
    case "MERGE OrderSet(OrderId='1')":
      return request.headers["if-match"] === ETAG
        ? empty(204, { etag: NEW_ETAG })
        : v2Error(412, "/IWBEP/CM_MGW_RT/061", "Precondition failed");
    case "POST ReleaseOrder?OrderId='1'&Note='go'":
      return json(
        { d: orderWire("1") },
        {
          headers: {
            "sap-message": '{"code":"ZORDER/007","message":"Order released","severity":"success"}',
          },
        },
      );
    case "DELETE OrderSet(OrderId='3')":
      return empty(204);
    case "POST OrderSet":
      return json(
        { d: orderWire("9") },
        { status: 201, headers: { location: `${V2_ROOT}/OrderSet('9')` } },
      );
    default:
      return unscripted(request);
  }
};

/** The same calls, one by one or queued in a batch. */
function gatewayCalls(target: ODataService | ODataBatch): Promise<unknown>[] {
  const order = { entitySet: "OrderSet", key: { OrderId: "1" } };
  return [
    target.read({ entitySet: "OrderSet", top: 2, count: true }),
    target.readOne(order),
    target.readOne({ entitySet: "OrderSet", key: { OrderId: "ZZ" } }),
    target.count({ entitySet: "OrderSet", filter: { Country: "DE" } }),
    target.call("GetOpenOrderCount"),
    target.update("OrderSet", order.key, { Country: "FR" }, { etag: ETAG }),
    target.update("OrderSet", order.key, { Country: "FR" }, { etag: STALE }),
    target.call("ReleaseOrder", { Note: "go" }, { bound: order, etag: ETAG }),
    target.remove("OrderSet", { OrderId: "3" }),
    target.create("OrderSet", { CustomerId: "C0001", Country: "DE", Currency: "EUR" }),
  ];
}

// ---------------------------------------------------------------------------------------------
// v4: a generic service

const airline = (code: string, name = "American Airlines"): Record<string, unknown> => ({
  "@odata.etag": `W/"${code}"`,
  AirlineCode: code,
  Name: name,
});

const v4Error = (status: number, code: string, message: string, extra: object = {}): Response =>
  json({ error: { code, message, ...extra } }, { status });

const trippin: Handler = (request) => {
  switch (`${request.method} ${request.resource}`) {
    case "GET Airlines?$top=2&$count=true":
      return json({ "@odata.count": 8, value: [airline("AA"), airline("FM", "Shanghai Airline")] });
    case "GET Airlines(AirlineCode='AA')":
      return json(airline("AA"), { headers: { etag: 'W/"AA"' } });
    case "GET Airlines(AirlineCode='ZZ')":
      return v4Error(404, "NOT_FOUND", "No airline ZZ");
    case "GET Airlines/$count?$filter=Name eq 'x'":
      return text("0");
    case "GET GetNearestAirport(lat=33.63,lon=-84.42)":
      return json({ IcaoCode: "KATL", Name: "Hartsfield-Jackson" });
    case "PATCH Airlines(AirlineCode='AA')":
      return request.headers["if-match"] === 'W/"AA"'
        ? empty(204, { etag: 'W/"AA2"' })
        : v4Error(412, "PRECONDITION", "The airline was changed");
    case "POST People(UserName='russellwhyte')/Trippin.UpdateLastName":
      return json(
        { value: true },
        { headers: { "sap-messages": '[{"code":"M1","message":"Renamed","numericSeverity":1}]' } },
      );
    case "DELETE Airlines(AirlineCode='FM')":
      return empty(204);
    case "POST ResetDataSource":
      return empty(204);
    default:
      return unscripted(request);
  }
};

function trippinCalls(target: ODataService | ODataBatch): Promise<unknown>[] {
  const aa = { entitySet: "Airlines", key: { AirlineCode: "AA" } };
  const russell = { entitySet: "People", key: { UserName: "russellwhyte" } };
  return [
    target.read({ entitySet: "Airlines", top: 2, count: true }),
    target.readOne(aa),
    target.readOne({ entitySet: "Airlines", key: { AirlineCode: "ZZ" } }),
    target.count({ entitySet: "Airlines", filter: { Name: "x" } }),
    target.call("GetNearestAirport", { lat: 33.63, lon: -84.42 }),
    target.update("Airlines", aa.key, { Name: "AA" }, { etag: 'W/"AA"' }),
    target.update("Airlines", aa.key, { Name: "AA" }, { etag: STALE }),
    target.call("UpdateLastName", { lastName: "O'Neil" }, { bound: russell }),
    target.remove("Airlines", { AirlineCode: "FM" }),
    target.call("ResetDataSource"),
  ];
}

// ---------------------------------------------------------------------------------------------

describe("service.batch(): every call settles as it would alone", () => {
  it("v2: reads, a function import, writes and an action: the same results and the same errors, from one $batch", async () => {
    const alone = server(V2_ROOT, gateway);
    const single = shape(
      await settled(
        gatewayCalls(serviceOf(gateway2(), V2_ROOT, alone, { session: createSession() })),
      ),
    );

    const net = server(V2_ROOT, gateway);
    const batch = serviceOf(gateway2(), V2_ROOT, net).batch();
    const calls = gatewayCalls(batch);
    const results = await batch.send({ session: createSession() });

    expect(JSON.stringify(single)).not.toContain("UNSCRIPTED");
    expect(shape(results)).toEqual(single);
    expect(shape(await settled(calls))).toEqual(single);
    expect(net.log).toEqual(["HEAD ", "POST $batch"]);
    // Reads and the GET import are parts of their own; every write its own changeset, in order.
    expect(net.batches).toEqual([
      [
        "GET OrderSet?$top=2&$inlinecount=allpages",
        "GET OrderSet(OrderId='1')",
        "GET OrderSet(OrderId='ZZ')",
        "GET OrderSet/$count?$filter=Country eq 'DE'",
        "GET GetOpenOrderCount",
        { changeset: ["MERGE OrderSet(OrderId='1')"] },
        { changeset: ["MERGE OrderSet(OrderId='1')"] },
        { changeset: ["POST ReleaseOrder?OrderId='1'&Note='go'"] },
        { changeset: ["DELETE OrderSet(OrderId='3')"] },
        { changeset: ["POST OrderSet"] },
      ],
    ]);

    // What the hosts read of them.
    expect(results[0]).toMatchObject({ status: "fulfilled", value: { count: 37 } });
    expect(results[2]).toEqual({ status: "fulfilled", value: undefined });
    expect(results[5]).toMatchObject({ status: "fulfilled", value: { etag: NEW_ETAG } });
    const stale = rejectionOf(results[6]);
    expect(writeFailureOf(stale)).toBe("changed");
    // A write is a changeset of one; its error says so.
    expect(stale.changeset).toEqual({ size: 1 });
    expect(results[7]).toMatchObject({
      status: "fulfilled",
      value: { messages: [{ code: "ZORDER/007", message: "Order released", severity: "success" }] },
    });
    expect(results[9]).toMatchObject({ status: "fulfilled", value: { key: { OrderId: "9" } } });
  });

  it("v4: the same, the changeset parts numbered by Content-ID", async () => {
    const alone = server(V4_ROOT, trippin);
    const single = shape(await settled(trippinCalls(serviceOf(tripPin(), V4_ROOT, alone))));

    const net = server(V4_ROOT, trippin);
    const batch = serviceOf(tripPin(), V4_ROOT, net).batch();
    const calls = trippinCalls(batch);
    const results = await batch.send();

    expect(JSON.stringify(single)).not.toContain("UNSCRIPTED");
    expect(shape(results)).toEqual(single);
    expect(shape(await settled(calls))).toEqual(single);
    expect(net.batches).toEqual([
      [
        "GET Airlines?$top=2&$count=true",
        "GET Airlines(AirlineCode='AA')",
        "GET Airlines(AirlineCode='ZZ')",
        "GET Airlines/$count?$filter=Name eq 'x'",
        "GET GetNearestAirport(lat=33.63,lon=-84.42)",
        { changeset: ["PATCH Airlines(AirlineCode='AA')"] },
        { changeset: ["PATCH Airlines(AirlineCode='AA')"] },
        { changeset: ["POST People(UserName='russellwhyte')/Trippin.UpdateLastName"] },
        { changeset: ["DELETE Airlines(AirlineCode='FM')"] },
        { changeset: ["POST ResetDataSource"] },
      ],
    ]);
    expect(net.headers[1]).toMatchObject({ prefer: "odata.continue-on-error" });
    expect(results[1]).toMatchObject({ status: "fulfilled", value: { etag: 'W/"AA"' } });
    expect(results[2]).toEqual({ status: "fulfilled", value: undefined });
    const stale = rejectionOf(results[6]);
    expect(writeFailureOf(stale)).toBe("changed");
    expect(stale.changeset).toEqual({ size: 1, contentId: "2" });
    expect(results[7]).toMatchObject({
      status: "fulfilled",
      value: { value: true, messages: [{ code: "M1", message: "Renamed" }] },
    });
  });

  it("v4: an aggregate, as alone", async () => {
    const handler: Handler = (request) =>
      request.resource.startsWith("Sales?$apply=")
        ? json({ value: [{ Region: "EU", total: 12 }] })
        : unscripted(request);
    const spec = {
      entitySet: "Sales",
      groupBy: ["Region"],
      aggregates: [{ fn: "sum" as const, field: "Units", alias: "total" }],
    };
    const sales = model("apply-v4-synthetic.xml");
    const single = await serviceOf(
      sales,
      "/odata/sales",
      server("/odata/sales", handler),
    ).aggregate(spec);

    const net = server("/odata/sales", handler);
    const batch = serviceOf(sales, "/odata/sales", net).batch();
    const grouped = batch.aggregate(spec);
    await batch.send();
    expect(await grouped).toEqual(single);
    expect(single.rows).toHaveLength(1);
    expect(net.batches[0]).toHaveLength(1);
  });
});

describe("changesets", () => {
  it("v4: writes on one changeset share it; its failure rejects each with the one error, details by Content-ID", async () => {
    const net = server(V4_ROOT, (request) => {
      if (request.method === "POST" && request.resource.endsWith("UpdateLastName")) {
        return v4Error(400, "NAME", "The last name is not allowed", {
          target: "lastName",
          "@Core.ContentID": request.contentId,
          details: [
            { code: "D1", message: "About the airline", "@Core.ContentID": "1" },
            { code: "D2", message: "About the name", "@Core.ContentID": "2" },
            { code: "D3", message: "About both" },
          ],
        });
      }
      return trippin(request);
    });
    const batch = serviceOf(tripPin(), V4_ROOT, net).batch();
    const before = batch.readOne({ entitySet: "Airlines", key: { AirlineCode: "AA" } });
    const cs = batch.changeset();
    const rename = cs.update("Airlines", { AirlineCode: "AA" }, { Name: "AA" }, { etag: 'W/"AA"' });
    const lastName = cs.call(
      "UpdateLastName",
      { lastName: "X" },
      { bound: { entitySet: "People", key: { UserName: "russellwhyte" } } },
    );
    const alone = batch.remove("Airlines", { AirlineCode: "FM" });
    const results = await batch.send();

    expect(net.batches).toEqual([
      [
        "GET Airlines(AirlineCode='AA')",
        {
          changeset: [
            "PATCH Airlines(AirlineCode='AA')",
            "POST People(UserName='russellwhyte')/Trippin.UpdateLastName",
          ],
        },
        { changeset: ["DELETE Airlines(AirlineCode='FM')"] },
      ],
    ]);
    expect(results.map((result) => result.status)).toEqual([
      "fulfilled",
      "rejected",
      "rejected",
      "fulfilled",
    ]);
    const [first, second] = [
      await rename.catch((e: unknown) => e),
      await lastName.catch((e: unknown) => e),
    ] as [ODataError, ODataError];
    for (const error of [first, second]) {
      expect(error).toBeInstanceOf(ODataError);
      expect(error).toMatchObject({ kind: "http", status: 400, code: "NAME", target: "lastName" });
      expect(error.message).toBe("The last name is not allowed");
    }
    expect(first.changeset).toEqual({ size: 2, contentId: "1" });
    expect(second.changeset).toEqual({ size: 2, contentId: "2" });
    expect(first.details.map((detail) => detail.code)).toEqual(["D1", "D3"]);
    expect(second.details.map((detail) => detail.code)).toEqual(["D2", "D3"]);
    // Each request's own line, with the If-Match it carried.
    expect(first.request).toEqual({
      method: "PATCH",
      url: `${V4_ROOT}/Airlines(AirlineCode='AA')`,
      ifMatch: 'W/"AA"',
    });
    expect(await before).toMatchObject({ row: { AirlineCode: "AA" } });
    expect(await alone).toEqual({});
  });

  it("v2: a failed changeset gives every call in it the one error with every message", async () => {
    const details = [
      {
        ContentID: "",
        code: "ZORDER/010",
        message: "Order 1 is locked",
        target: "",
        severity: "error",
      },
      {
        ContentID: "",
        code: "ZORDER/011",
        message: "Note too short",
        target: "Note",
        severity: "error",
      },
    ];
    const net = server(V2_ROOT, (request) =>
      request.resource.startsWith("ReleaseOrder")
        ? v2Error(400, "ZORDER/010", "Order 1 is locked", details)
        : gateway(request),
    );
    const batch = serviceOf(gateway2(), V2_ROOT, net, { csrf: false }).batch();
    const cs = batch.changeset();
    const order = { entitySet: "OrderSet", key: { OrderId: "1" } };
    const merge = cs.update("OrderSet", order.key, { Country: "FR" }, { etag: ETAG });
    const release = cs.call("ReleaseOrder", { Note: "go" }, { bound: order, etag: ETAG });
    const results = await batch.send();

    expect(net.log).toEqual(["POST $batch"]);
    expect(net.batches).toEqual([
      [{ changeset: ["MERGE OrderSet(OrderId='1')", "POST ReleaseOrder?OrderId='1'&Note='go'"] }],
    ]);
    const errors = results.map(rejectionOf);
    expect(errors).toHaveLength(2);
    expect(errors[0]).not.toBe(errors[1]);
    for (const error of errors) {
      expect(error).toMatchObject({
        kind: "http",
        status: 400,
        code: "ZORDER/010",
        changeset: { size: 2 },
      });
      expect(error.changeset).not.toHaveProperty("contentId");
      expect(error.details.map((detail) => detail.code)).toEqual(["ZORDER/010", "ZORDER/011"]);
    }
    expect(errors.map((error) => error.request.method)).toEqual(["MERGE", "POST"]);
    await expect(merge).rejects.toBe(errors[0]);
    await expect(release).rejects.toBe(errors[1]);
  });

  it("sits where it was opened; one left empty is not sent", async () => {
    const net = server(V4_ROOT, trippin);
    const batch = serviceOf(tripPin(), V4_ROOT, net, { csrf: false }).batch();
    const cs = batch.changeset();
    batch.changeset();
    void batch.readOne({ entitySet: "Airlines", key: { AirlineCode: "AA" } });
    void cs.remove("Airlines", { AirlineCode: "FM" });
    await batch.send();
    expect(net.batches).toEqual([
      [{ changeset: ["DELETE Airlines(AirlineCode='FM')"] }, "GET Airlines(AirlineCode='AA')"],
    ]);
  });

  it("refuses a function: a changeset holds writes and actions only", async () => {
    const net = server(V2_ROOT, gateway);
    const batch = serviceOf(gateway2(), V2_ROOT, net).batch();
    const count = batch.changeset().call("GetOpenOrderCount");
    const error = await count.catch((e: unknown) => e);
    expect(isODataWriteError(error)).toBe(true);
    expect(error).toMatchObject({ code: "UNSUPPORTED_IN_CHANGESET" });
    expect(await batch.send()).toEqual([{ status: "rejected", reason: error }]);
    expect(net.log).toEqual([]);
  });
});

describe("what goes out, and when", () => {
  it("a read's paging links go out alone after the batch, with the session and headers of send", async () => {
    const pages: Handler = (request) => {
      if (request.resource === "Airlines") {
        return json({
          value: [airline("AA")],
          "@odata.nextLink": `${V4_ROOT}/Airlines?$skiptoken=1`,
        });
      }
      if (request.resource === "Airlines?$skiptoken=1") return json({ value: [airline("FM")] });
      return unscripted(request);
    };
    const single = await serviceOf(tripPin(), V4_ROOT, server(V4_ROOT, pages)).read({
      entitySet: "Airlines",
    });

    const net = server(V4_ROOT, pages);
    const batch = serviceOf(tripPin(), V4_ROOT, net).batch();
    const all = batch.read({ entitySet: "Airlines" });
    const session = createSession();
    await batch.send({ session, headers: { Authorization: "Basic dXNlcg==" } });

    expect(await all).toEqual(single);
    expect(single.rows).toHaveLength(2);
    expect(net.log).toEqual(["HEAD ", "POST $batch", "GET Airlines?$skiptoken=1"]);
    expect(net.batches).toEqual([["GET Airlines"]]);
    expect(net.headers[2]).toMatchObject({ authorization: "Basic dXNlcg==", cookie: "sid=s1" });
    expect(net.headers[2]).not.toHaveProperty("x-csrf-token");
  });

  it("a read answered without its count asks /$count alone after the batch, with the session and headers of send", async () => {
    const uncounted: Handler = (request) => {
      if (request.resource === "Airlines?$count=true") return json({ value: [airline("AA")] });
      if (request.resource === "Airlines/$count") return text("7");
      return unscripted(request);
    };
    const single = await serviceOf(tripPin(), V4_ROOT, server(V4_ROOT, uncounted)).read({
      entitySet: "Airlines",
      count: true,
    });

    const net = server(V4_ROOT, uncounted);
    const batch = serviceOf(tripPin(), V4_ROOT, net).batch();
    const counted = batch.read({ entitySet: "Airlines", count: true });
    await batch.send({ session: createSession(), headers: { Authorization: "Basic dXNlcg==" } });

    expect(await counted).toEqual(single);
    expect(single.count).toBe(7);
    expect(net.log).toEqual(["HEAD ", "POST $batch", "GET Airlines/$count"]);
    expect(net.batches).toEqual([["GET Airlines?$count=true"]]);
    expect(net.headers[2]).toMatchObject({ authorization: "Basic dXNlcg==", cookie: "sid=s1" });
  });

  it("a call that needs no request, or that the engine refuses, settles without a part; nothing to send sends nothing", async () => {
    const net = server(V2_ROOT, gateway);
    const batch = serviceOf(gateway2(), V2_ROOT, net).batch();
    const key = { OrderId: "1" };
    const none = batch.read({ entitySet: "OrderSet", filter: { OrderId: { $in: [] } } });
    const skipped = batch.update("OrderSet", key, { CustomerName: "read-only" });
    const refused = batch.create("OrderSet", { Nope: 1 });
    const results = await batch.send();

    expect(net.log).toEqual([]);
    expect(await none).toEqual({ rows: [] });
    expect(await skipped).toEqual({ dropped: ["CustomerName"], skipped: true });
    await expect(refused).rejects.toMatchObject({
      name: "ODataWriteError",
      code: "UNKNOWN_PROPERTY",
    });
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled", "rejected"]);
  });

  it("a call aborted before the batch goes out is left out of it, and rejects as aborted", async () => {
    const net = server(V4_ROOT, trippin);
    const batch = serviceOf(tripPin(), V4_ROOT, net, { csrf: false }).batch();
    const early = new AbortController();
    early.abort();
    const late = new AbortController();
    const gone = batch.readOne(
      { entitySet: "Airlines", key: { AirlineCode: "ZZ" } },
      { signal: early.signal },
    );
    const dropped = batch.remove("Airlines", { AirlineCode: "FM" }, { signal: late.signal });
    const kept = batch.readOne({ entitySet: "Airlines", key: { AirlineCode: "AA" } });
    late.abort();
    const results = await batch.send();

    expect(net.batches).toEqual([["GET Airlines(AirlineCode='AA')"]]);
    await expect(gone).rejects.toMatchObject({ name: "ODataError", kind: "aborted" });
    await expect(dropped).rejects.toMatchObject({
      kind: "aborted",
      request: { method: "DELETE", url: `${V4_ROOT}/Airlines(AirlineCode='FM')` },
    });
    expect(await kept).toMatchObject({ row: { AirlineCode: "AA" } });
    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected", "fulfilled"]);
  });

  it("a call aborted after the batch went out rejects at once; its part still runs", async () => {
    let open!: () => void;
    const net = server(V4_ROOT, trippin);
    net.gate = new Promise((resolve) => {
      open = resolve;
    });
    const batch = serviceOf(tripPin(), V4_ROOT, net, { csrf: false }).batch();
    const controller = new AbortController();
    const removed = batch.remove("Airlines", { AirlineCode: "FM" }, { signal: controller.signal });
    const sent = batch.send();
    controller.abort();
    await expect(removed).rejects.toMatchObject({ kind: "aborted" });
    expect(net.batches).toEqual([]);
    open();
    expect((await sent).map((result) => result.status)).toEqual(["rejected"]);
    expect(net.batches).toEqual([[{ changeset: ["DELETE Airlines(AirlineCode='FM')"] }]]);
  });

  it("send waits for every hold: a call made before its release joins the batch", async () => {
    const net = server(V4_ROOT, trippin);
    const batch = serviceOf(tripPin(), V4_ROOT, net, { csrf: false }).batch();
    const first = batch.readOne({ entitySet: "Airlines", key: { AirlineCode: "AA" } });
    const release = batch.hold();
    const again = batch.hold();
    const sent = batch.send();
    await Promise.resolve();
    const second = batch.readOne({ entitySet: "Airlines", key: { AirlineCode: "ZZ" } });
    release();
    again();
    again();
    await sent;
    expect(net.log).toEqual(["POST $batch"]);
    expect(net.batches).toEqual([
      ["GET Airlines(AirlineCode='AA')", "GET Airlines(AirlineCode='ZZ')"],
    ]);
    expect(await first).toMatchObject({ row: { AirlineCode: "AA" } });
    expect(await second).toBeUndefined();
  });

  it("a $batch refused as a whole rejects every call with its error; send still answers", async () => {
    const net = server(V4_ROOT, trippin);
    const fetch: ODataFetch = async (url, init) =>
      url.includes("$batch")
        ? text(
            "<error><message>Batch request payload is invalid</message></error>",
            "application/xml",
            {
              status: 400,
            },
          )
        : net.fetch(url, init);
    const batch = serviceOf(tripPin(), V4_ROOT, { fetch }, { csrf: false }).batch();
    const read = batch.readOne({ entitySet: "Airlines", key: { AirlineCode: "AA" } });
    const write = batch.remove("Airlines", { AirlineCode: "FM" });
    const results = await batch.send();
    const errors = results.map(rejectionOf);
    expect(errors[0]).toBe(errors[1]);
    expect(errors[0]).toMatchObject({ kind: "http", status: 400, request: { method: "POST" } });
    await expect(read).rejects.toBe(errors[0]);
    await expect(write).rejects.toBe(errors[0]);
  });

  it("is sent once: sending again, or queueing after it went out, throws", async () => {
    const net = server(V4_ROOT, trippin);
    const batch = serviceOf(tripPin(), V4_ROOT, net, { csrf: false }).batch();
    void batch.readOne({ entitySet: "Airlines", key: { AirlineCode: "AA" } });
    const sent = batch.send();
    expect(() => batch.send()).toThrow("sent already");
    expect(() => batch.readOne({ entitySet: "Airlines", key: { AirlineCode: "AA" } })).toThrow(
      "has been sent",
    );
    expect(() => batch.changeset()).toThrow("has been sent");
    expect(() => batch.hold()).toThrow("has been sent");
    await sent;
    expect(net.batches).toHaveLength(1);
  });
});

describe("review fixes", () => {
  const AA = { entitySet: "Airlines", key: { AirlineCode: "AA" } };
  const FM = { AirlineCode: "FM" };
  const russell = { entitySet: "People", key: { UserName: "russellwhyte" } };
  const urlOf = (path: string): string => `${V4_ROOT}/${path}`;

  it("a $batch the service has no endpoint for (404) is never a missing entity: readOne, read by key and remove reject", async () => {
    const net = server(V4_ROOT, trippin);
    const fetch: ODataFetch = async (url, init) =>
      url.includes("$batch")
        ? v4Error(404, "NOT_FOUND", "No resource $batch")
        : net.fetch(url, init);
    const batch = serviceOf(tripPin(), V4_ROOT, { fetch }, { csrf: false }).batch();
    const one = batch.readOne(AA);
    const byKey = batch.read(AA);
    const removed = batch.remove("Airlines", FM);
    const results = await batch.send();

    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected", "rejected"]);
    const errors = results.map(rejectionOf);
    for (const error of errors) {
      expect(error).toMatchObject({ kind: "http", status: 404, hint: "batch-unsupported" });
      expect(writeFailureOf(error)).toBeUndefined();
      expect(isNotFoundError(error)).toBe(false);
    }
    await expect(one).rejects.toBe(errors[0]);
    await expect(byKey).rejects.toBe(errors[0]);
    await expect(removed).rejects.toBe(errors[0]);
  });

  it("an explicit $batch the service has no endpoint for marks it as without $batch, as the other batches do", async () => {
    const net = server(V4_ROOT, trippin, { batch: false });
    const service = serviceOf(tripPin(), V4_ROOT, net, { csrf: false });
    const batch = service.batch();
    const one = batch.readOne(AA);
    await batch.send();

    await expect(one).rejects.toMatchObject({ hint: "batch-unsupported" });
    expect(batchAvailable(service)).toBe(false);
  });

  it("a call of a changeset aborted before the batch goes out leaves the whole changeset out", async () => {
    const net = server(V4_ROOT, trippin);
    const batch = serviceOf(tripPin(), V4_ROOT, net, { csrf: false }).batch();
    const controller = new AbortController();
    const cs = batch.changeset();
    const first = cs.remove("Airlines", { AirlineCode: "AA" }, { signal: controller.signal });
    const second = cs.remove("Airlines", FM);
    const read = batch.readOne(AA);
    controller.abort();
    const later = cs.call("ResetDataSource");
    // A call already aborted when it is queued leaves its changeset out as well.
    const other = batch.changeset();
    const kept = other.remove("Airlines", FM);
    const early = AbortSignal.abort();
    const dropped = other.call(
      "UpdateLastName",
      { lastName: "X" },
      { bound: russell, signal: early },
    );
    const results = await batch.send();

    expect(net.batches).toEqual([["GET Airlines(AirlineCode='AA')"]]);
    await expect(first).rejects.toMatchObject({
      kind: "aborted",
      request: { method: "DELETE", url: urlOf("Airlines(AirlineCode='AA')") },
    });
    await expect(second).rejects.toMatchObject({
      kind: "aborted",
      request: { method: "DELETE", url: urlOf("Airlines(AirlineCode='FM')") },
    });
    await expect(later).rejects.toMatchObject({ kind: "aborted", request: { method: "POST" } });
    await expect(kept).rejects.toMatchObject({ kind: "aborted" });
    await expect(dropped).rejects.toMatchObject({ kind: "aborted" });
    expect(await read).toMatchObject({ row: { AirlineCode: "AA" } });
    expect(results.map((result) => result.status)).toEqual([
      "rejected",
      "rejected",
      "fulfilled",
      "rejected",
      "rejected",
      "rejected",
    ]);
  });

  it("a call of a changeset aborted after the batch went out stops alone: the others keep their own answers", async () => {
    let open!: () => void;
    const net = server(V4_ROOT, trippin);
    net.gate = new Promise((resolve) => {
      open = resolve;
    });
    const batch = serviceOf(tripPin(), V4_ROOT, net, { csrf: false }).batch();
    const controller = new AbortController();
    const cs = batch.changeset();
    const removed = cs.remove("Airlines", FM, { signal: controller.signal });
    const renamed = cs.call("UpdateLastName", { lastName: "O'Neil" }, { bound: russell });
    const sent = batch.send();
    controller.abort();
    await expect(removed).rejects.toMatchObject({ kind: "aborted" });
    open();
    const results = await sent;

    expect(net.batches).toEqual([
      [
        {
          changeset: [
            "DELETE Airlines(AirlineCode='FM')",
            "POST People(UserName='russellwhyte')/Trippin.UpdateLastName",
          ],
        },
      ],
    ]);
    expect(results.map((result) => result.status)).toEqual(["rejected", "fulfilled"]);
    expect(await renamed).toMatchObject({ value: true, messages: [{ code: "M1" }] });
  });

  it("send's signal aborting while a hold is open sends nothing: every call rejects as aborted", async () => {
    const net = server(V4_ROOT, trippin);
    const batch = serviceOf(tripPin(), V4_ROOT, net, { csrf: false }).batch();
    const read = batch.readOne(AA);
    const write = batch.remove("Airlines", FM);
    const release = batch.hold();
    const controller = new AbortController();
    const sent = batch.send({ signal: controller.signal });
    controller.abort();
    const results = await sent;

    expect(net.log).toEqual([]);
    const errors = results.map(rejectionOf);
    expect(errors[0]).toBe(errors[1]);
    expect(errors[0]).toMatchObject({
      kind: "aborted",
      request: { method: "POST", url: urlOf("$batch") },
    });
    await expect(read).rejects.toBe(errors[0]);
    await expect(write).rejects.toBe(errors[0]);
    release();
    expect(() => batch.readOne(AA)).toThrow("has been sent");

    // Aborted already when sent: nothing goes out either, with or without a hold.
    const again = serviceOf(tripPin(), V4_ROOT, net, { csrf: false }).batch();
    const late = again.readOne(AA);
    again.hold();
    await again.send({ signal: AbortSignal.abort() });
    await expect(late).rejects.toMatchObject({ kind: "aborted" });
    expect(net.log).toEqual([]);
  });

  it("a queued call takes no session and no headers: they are send's, and a call that brings them throws", async () => {
    const net = server(V4_ROOT, trippin);
    const batch = serviceOf(tripPin(), V4_ROOT, net, { csrf: false }).batch();
    const withHeaders: ODataCallInit = { headers: { Authorization: "Basic dXNlcg==" } };
    const withSession: ODataWriteInit = { session: createSession() };
    expect(() => batch.readOne(AA, withHeaders)).toThrow(TypeError);
    expect(() => batch.remove("Airlines", FM, withSession)).toThrow(TypeError);
    expect(() => batch.changeset().remove("Airlines", FM, withSession)).toThrow(
      "takes no session or headers",
    );
    expect(await batch.send()).toEqual([]);
    expect(net.log).toEqual([]);
  });

  it("a follow-up carries the call's own signal, else send's", async () => {
    const pages: Handler = (request) => {
      if (request.resource === "Airlines") {
        return json({ value: [airline("AA")], "@odata.nextLink": "Airlines?$skiptoken=1" });
      }
      if (request.resource === "Airlines?$orderby=Name asc") {
        return json({ value: [airline("AA")], "@odata.nextLink": "Airlines?$skiptoken=2" });
      }
      if (request.resource.startsWith("Airlines?$skiptoken="))
        return json({ value: [airline("FM")] });
      return unscripted(request);
    };
    const net = server(V4_ROOT, pages);
    const batch = serviceOf(tripPin(), V4_ROOT, net, { csrf: false }).batch();
    const own = new AbortController();
    const outer = new AbortController();
    const mine = batch.read({ entitySet: "Airlines" }, { signal: own.signal });
    const theirs = batch.read({ entitySet: "Airlines", orderBy: [{ path: "Name" }] });
    await batch.send({ signal: outer.signal });
    expect((await mine).rows).toHaveLength(2);
    expect((await theirs).rows).toHaveLength(2);

    const signalOf = (call: string) => net.signals[net.log.indexOf(call)];
    expect(net.log).toHaveLength(3);
    expect(signalOf("POST $batch")).toBe(outer.signal);
    expect(signalOf("GET Airlines?$skiptoken=1")).toBe(own.signal);
    expect(signalOf("GET Airlines?$skiptoken=2")).toBe(outer.signal);
  });
});
