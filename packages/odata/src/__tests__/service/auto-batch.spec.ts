import { describe, expect, it } from "vite-plus/test";

import { batchSupported } from "../../edm/batch-support";
import type { ServiceModel } from "../../edm/model";
import { parseMetadata } from "../../edm/parse";
import { pruneModel } from "../../emit/prune-model";
import { createODataService, type ODataService, type ODataServiceOptions } from "../../service";
import { batchAvailable, sendEach, type ODataEachTarget } from "../../service/batch";
import { createSession, isODataError } from "../../transport";
import { isODataWriteError } from "../../write";
import { server, type Handler, type Received, type ServerOptions } from "../batch-server";
import {
  empty,
  gatewayV2,
  GATEWAY_ROOT,
  HOST,
  json,
  model,
  readFixture,
  text,
  v2Meta,
} from "./helpers";

const V2_ROOT = `${HOST}${GATEWAY_ROOT}`;
const V4_ROOT = "https://services.odata.org/TripPinRESTierService";
const ETAG = "W/\"datetime'2024-01-31T10%3A20%3A30.1230000'\"";
const BATCH_SUPPORTED = "@Org.OData.Capabilities.V1.BatchSupported";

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

const v2Error = (status: number, message: string): Response =>
  json({ error: { code: "E", message: { lang: "en", value: message } } }, { status });

const gateway: Handler = (request: Received) => {
  switch (`${request.method} ${request.resource}`) {
    case "GET OrderSet?$top=2&$inlinecount=allpages":
      return json({ d: { __count: "37", results: [orderWire("1"), orderWire("2")] } });
    case "GET OrderSet(OrderId='1')":
      return json({ d: orderWire("1") });
    case "GET OrderSet(OrderId='ZZ')":
      return v2Error(404, "Resource not found for segment 'Order'");
    case "GET OrderSet/$count?$filter=Country eq 'DE'":
      return text("12");
    case "MERGE OrderSet(OrderId='1')":
    case "MERGE OrderSet(OrderId='2')":
      return request.body?.includes('"XX"') ? v2Error(400, "No such country") : empty(204);
    default:
      return v2Error(599, `Unscripted: ${request.method} ${request.resource}`);
  }
};

const v2Model = (): ServiceModel => structuredClone(gatewayV2());

/** The newer `Capabilities.BatchSupport` term of a container. */
const batchSupport = (supported: boolean) =>
  `<Annotation Term="Capabilities.BatchSupport"><Record><PropertyValue Property="Supported" Bool="${supported}" /><PropertyValue Property="ContinueOnErrorSupported" Bool="false" /></Record></Annotation>`;

const airline = (code: string) => ({
  "@odata.etag": `W/"${code}"`,
  AirlineCode: code,
  Name: code,
});

function autoService(
  serviceModel: ServiceModel,
  root: string,
  handler: Handler,
  options: ServerOptions = {},
  extra: Partial<Omit<ODataServiceOptions, "model" | "baseUrl" | "fetch">> = {},
) {
  const net = server(root, handler, options);
  const service = createODataService({
    model: serviceModel,
    baseUrl: root,
    fetch: net.fetch,
    batch: { auto: true },
    ...extra,
  });
  return { net, service };
}

/** The same calls, made in one synchronous pass. */
function pass(service: ODataService): Promise<unknown>[] {
  const one = { OrderId: "1" };
  return [
    service.read({ entitySet: "OrderSet", top: 2, count: true }),
    service.readOne({ entitySet: "OrderSet", key: one }),
    service.readOne({ entitySet: "OrderSet", key: { OrderId: "ZZ" } }),
    service.count({ entitySet: "OrderSet", filter: { Country: "DE" } }),
    service.update("OrderSet", one, { Country: "FR" }),
    service.update("OrderSet", { OrderId: "2" }, { Country: "XX" }),
  ];
}

const outcomes = (results: PromiseSettledResult<unknown>[]) =>
  results.map((result) =>
    result.status === "fulfilled"
      ? { fulfilled: result.value }
      : { rejected: isODataError(result.reason) ? result.reason.status : result.reason },
  );

describe("auto-batching (batch: { auto: true })", () => {
  it("sends the calls of one synchronous pass as one $batch: reads as parts, each write a changeset of its own, in call order", async () => {
    const plain = server(V2_ROOT, gateway);
    const alone = createODataService({ model: v2Model(), baseUrl: V2_ROOT, fetch: plain.fetch });
    const expected = outcomes(await Promise.allSettled(pass(alone)));

    const { net, service } = autoService(v2Model(), V2_ROOT, gateway);
    const results = outcomes(await Promise.allSettled(pass(service)));

    // Each call settles as it would alone: the missing order is `undefined`, the refused write
    // the service's 400, the other write applied.
    expect(results).toEqual(expected);
    expect(results[2]).toEqual({ fulfilled: undefined });
    expect(results[5]).toEqual({ rejected: 400 });
    expect(net.log).toEqual(["HEAD ", "POST $batch"]);
    expect(net.batches).toEqual([
      [
        "GET OrderSet?$top=2&$inlinecount=allpages",
        "GET OrderSet(OrderId='1')",
        "GET OrderSet(OrderId='ZZ')",
        "GET OrderSet/$count?$filter=Country eq 'DE'",
        { changeset: ["MERGE OrderSet(OrderId='1')"] },
        { changeset: ["MERGE OrderSet(OrderId='2')"] },
      ],
    ]);
  });

  it("sends a pass of one call alone, as without the option", async () => {
    const { net, service } = autoService(v2Model(), V2_ROOT, gateway);
    expect(
      await service.readOne({ entitySet: "OrderSet", key: { OrderId: "ZZ" } }),
    ).toBeUndefined();
    await service.update("OrderSet", { OrderId: "1" }, { Country: "FR" });
    expect(net.log).toEqual(["GET OrderSet(OrderId='ZZ')", "HEAD ", "MERGE OrderSet(OrderId='1')"]);
    expect(net.batches).toEqual([]);
  });

  it("collects per session and headers: one $batch request carries one set of credentials", async () => {
    const { net, service } = autoService(v2Model(), V2_ROOT, gateway);
    const [first, second] = [createSession(), createSession()];
    const read = (init: object) =>
      service.readOne({ entitySet: "OrderSet", key: { OrderId: "1" } }, init);
    await Promise.all([
      read({ session: first }),
      read({ session: second }),
      read({ session: first }),
      read({ session: second, headers: { "Accept-Language": "de" } }),
      read({ session: second, headers: { "accept-language": "de" } }),
    ]);
    expect(net.log.filter((line) => line !== "HEAD ")).toEqual([
      "POST $batch",
      "GET OrderSet(OrderId='1')",
      "POST $batch",
    ]);
    expect(net.batches).toEqual([
      ["GET OrderSet(OrderId='1')", "GET OrderSet(OrderId='1')"],
      ["GET OrderSet(OrderId='1')", "GET OrderSet(OrderId='1')"],
    ]);
    // The second session's pair went with its own Accept-Language, on every part.
    const batches = net.headers.filter((_, index) => net.log[index] === "POST $batch");
    expect(batches.map((headers) => headers["accept-language"])).toEqual([undefined, "de"]);
  });

  it("leaves a call with batch: false out: it goes alone, the others of the pass together", async () => {
    const { net, service } = autoService(v2Model(), V2_ROOT, gateway);
    const one = { entitySet: "OrderSet", key: { OrderId: "1" } };
    await Promise.all([
      service.readOne(one),
      service.readOne(one, { batch: false }),
      service.count({ entitySet: "OrderSet", filter: { Country: "DE" } }),
    ]);
    expect(net.log).toEqual(["GET OrderSet(OrderId='1')", "HEAD ", "POST $batch"]);
    expect(net.batches).toEqual([
      ["GET OrderSet(OrderId='1')", "GET OrderSet/$count?$filter=Country eq 'DE'"],
    ]);
  });

  it("leaves a call aborted before the flush out of the batch; it rejects as aborted", async () => {
    const { net, service } = autoService(v2Model(), V2_ROOT, gateway);
    const controller = new AbortController();
    const one = { entitySet: "OrderSet", key: { OrderId: "1" } };
    const calls = [
      service.readOne(one),
      service.readOne(one, { signal: controller.signal }),
      service.count({ entitySet: "OrderSet", filter: { Country: "DE" } }),
    ];
    controller.abort();
    const results = await Promise.allSettled(calls);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
    expect((results[1] as PromiseRejectedResult).reason).toMatchObject({ kind: "aborted" });
    expect(net.batches).toEqual([
      ["GET OrderSet(OrderId='1')", "GET OrderSet/$count?$filter=Country eq 'DE'"],
    ]);
  });

  it("collects nothing where the container says Capabilities.BatchSupported is false", async () => {
    const declared = v2Model();
    declared.annotations[BATCH_SUPPORTED] = false;
    const { net, service } = autoService(declared, V2_ROOT, gateway);
    await Promise.all(pass(service).map((call) => call.catch(() => undefined)));
    expect(net.batches).toEqual([]);
    expect(net.log.filter((line) => line !== "HEAD ")).toHaveLength(6);

    // An explicit batch still goes out as one: the app asked for it.
    const batch = service.batch();
    void batch.readOne({ entitySet: "OrderSet", key: { OrderId: "1" } });
    await batch.send();
    expect(net.batches).toHaveLength(1);
  });

  it("collects nothing either over a generated model module of such a container", async () => {
    const declared = v2Model();
    declared.annotations[BATCH_SUPPORTED] = false;
    const { net, service } = autoService(pruneModel(declared), V2_ROOT, gateway);
    await Promise.all(pass(service).map((call) => call.catch(() => undefined)));
    expect(net.batches).toEqual([]);
  });

  it("reads BatchSupported and the newer BatchSupport/Supported of the container", () => {
    const xml = readFixture("v4-features-synthetic.xml");
    const declared = '<Annotation Term="Capabilities.BatchSupported" Bool="true" />';
    expect(xml).toContain(declared);
    const edited = (annotation: string) => parseMetadata(xml.replace(declared, annotation));
    expect(batchSupported(edited(declared))).toBe(true);
    expect(batchSupported(edited(declared.replace("true", "false")))).toBe(false);
    expect(batchSupported(edited(batchSupport(false)))).toBe(false);
    expect(batchSupported(edited(batchSupport(true)))).toBe(true);
    expect(batchSupported(edited(""))).toBe(true);
    // What generation prunes the model to says the same.
    expect(batchSupported(pruneModel(edited(batchSupport(false))))).toBe(false);
    expect(batchSupported(pruneModel(edited(batchSupport(true))))).toBe(true);
  });

  it("sends the calls alone when the service has no $batch endpoint (404), and collects nothing after", async () => {
    const { net, service } = autoService(v2Model(), V2_ROOT, gateway, { batch: false });
    const plain = server(V2_ROOT, gateway);
    const alone = createODataService({ model: v2Model(), baseUrl: V2_ROOT, fetch: plain.fetch });
    const expected = outcomes(await Promise.allSettled(pass(alone)));

    // Each call still answers what it would alone: a missing order is no `$batch` 404.
    expect(outcomes(await Promise.allSettled(pass(service)))).toEqual(expected);
    expect(net.log.slice(0, 2)).toEqual(["HEAD ", "POST $batch"]);
    expect(net.log.slice(2).toSorted()).toEqual(
      plain.log.filter((line) => line !== "HEAD ").toSorted(),
    );

    net.log.length = 0;
    await Promise.all([
      service.readOne({ entitySet: "OrderSet", key: { OrderId: "1" } }),
      service.count({ entitySet: "OrderSet", filter: { Country: "DE" } }),
    ]);
    expect(net.log).toEqual([
      "GET OrderSet(OrderId='1')",
      "GET OrderSet/$count?$filter=Country eq 'DE'",
    ]);
  });

  it("sends a call's follow-ups alone after the batch: a paging link", async () => {
    const tripPin = model("TripPinRESTierService.xml");
    const handler: Handler = (request) => {
      switch (`${request.method} ${request.resource}`) {
        case "GET Airlines":
          return json({
            value: [airline("AA")],
            "@odata.nextLink": `${V4_ROOT}/Airlines?$skiptoken=1`,
          });
        case "GET Airlines?$skiptoken=1":
          return json({ value: [airline("FM")] });
        case "GET Airlines(AirlineCode='AA')":
          return json(airline("AA"));
        default:
          return json({ error: { code: "E", message: request.resource } }, { status: 599 });
      }
    };
    const { net, service } = autoService(tripPin, V4_ROOT, handler);
    const [all, one] = await Promise.all([
      service.read({ entitySet: "Airlines" }),
      service.readOne({ entitySet: "Airlines", key: { AirlineCode: "AA" } }),
    ]);
    expect(all.rows.map((row) => row.AirlineCode)).toEqual(["AA", "FM"]);
    expect(one?.row.AirlineCode).toBe("AA");
    expect(net.log).toEqual(["HEAD ", "POST $batch", "GET Airlines?$skiptoken=1"]);
    expect(net.batches).toEqual([["GET Airlines", "GET Airlines(AirlineCode='AA')"]]);
  });

  it("is off without the option: concurrent calls go out one by one", async () => {
    const net = server(V2_ROOT, gateway);
    const service = createODataService({ model: v2Model(), baseUrl: V2_ROOT, fetch: net.fetch });
    await Promise.allSettled(pass(service));
    expect(net.batches).toEqual([]);
    expect(net.log.filter((line) => line !== "HEAD ")).toHaveLength(6);
  });
});

describe("a service created with batch: false", () => {
  it("makes no $batch of its own: the calls sendEach sends go one after the other, never auto-batched; an explicit batch still goes out", async () => {
    const net = server(V2_ROOT, gateway);
    const service = createODataService({
      model: v2Model(),
      baseUrl: V2_ROOT,
      fetch: net.fetch,
      batch: false,
    });
    const keys = [{ OrderId: "1" }, { OrderId: "ZZ" }];
    const targets: ODataEachTarget[] = [];

    const settled = await sendEach(service, keys.length, (index, target) => {
      targets.push(target);
      return service.readOne({ entitySet: "OrderSet", key: keys[index]! }, target.init);
    });

    expect(batchAvailable(service)).toBe(false);
    expect(settled.map((outcome) => outcome.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(targets.map((target) => target.init?.batch)).toEqual([false, false]);
    expect(net.log).toEqual(["GET OrderSet(OrderId='1')", "GET OrderSet(OrderId='ZZ')"]);
    expect(net.batches).toEqual([]);

    // An explicit batch still goes out as one: the app asked for it.
    const batch = service.batch();
    void batch.readOne({ entitySet: "OrderSet", key: keys[0]! });
    await batch.send();
    expect(net.batches).toHaveLength(1);
  });
});

describe("sendEach on a service without a $batch endpoint", () => {
  const rows = [{ Country: {} }, { Country: "DE" }, { Country: "FR" }];
  const run = async (options?: { resend: false }) => {
    const net = server(V2_ROOT, (request) =>
      request.resource === "$batch" || request.method !== "MERGE"
        ? v2Error(404, "Not Found")
        : empty(204),
    );
    const refusing: typeof net.fetch = (url, init) =>
      String(url).endsWith("$batch") ? Promise.resolve(empty(404)) : net.fetch(url, init);
    const service = createODataService({
      model: v2Model(),
      baseUrl: V2_ROOT,
      fetch: refusing,
      csrf: false,
    });
    const settled = await sendEach(
      service,
      rows.length,
      (index, target) => {
        const key = { OrderId: String(index) };
        return target.batch
          ? target.batch.update("OrderSet", key, rows[index]!)
          : service.update("OrderSet", key, rows[index]!, target.init);
      },
      {},
      options,
    );
    return { net, settled };
  };

  it("sends the calls the batch carried one by one, and keeps the error of one refused before", async () => {
    const { net, settled } = await run();
    expect(settled.map((outcome) => outcome.status)).toEqual([
      "rejected",
      "fulfilled",
      "fulfilled",
    ]);
    const [refused] = settled;
    expect(refused?.status === "rejected" && isODataWriteError(refused.reason)).toBe(true);
    expect(net.log).toEqual(["MERGE OrderSet(OrderId='1')", "MERGE OrderSet(OrderId='2')"]);
  });

  it("sends none of them where they only go together", async () => {
    await expect(run({ resend: false })).rejects.toMatchObject({
      code: "CHANGESET_WITHOUT_BATCH",
    });
  });
});
