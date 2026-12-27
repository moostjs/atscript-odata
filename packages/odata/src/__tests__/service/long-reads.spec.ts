import { describe, expect, it } from "vite-plus/test";

import type { ServiceModel } from "../../edm/model";
import { MAX_GET_URL } from "../../service/batch";
import type { ReadSpec } from "../../protocol";
import { createODataService, type ODataServiceOptions } from "../../service";
import { isODataError } from "../../transport";
import { server, type Received } from "../batch-server";
import { gatewayV2, GATEWAY_ROOT, HOST, json, model, text } from "./helpers";

const V2_ROOT = `${HOST}${GATEWAY_ROOT}`;
const V4_ROOT = "https://services.odata.org/TripPinRESTierService";

/** The codes of 150 orders: a filter of them makes a URL longer than {@link MAX_GET_URL}. */
const CODES = Array.from({ length: 150 }, (_, i) => `ORD${String(i).padStart(7, "0")}`);

/** A lookup of codes' texts, as atscript-ui writes one: the scope and the codes, key and text. */
const LOOKUP: ReadSpec = {
  entitySet: "OrderSet",
  filter: { $and: [{ Country: "DE" }, { OrderId: { $in: CODES } }] },
  select: ["OrderId", "CustomerName"],
};

/** A Gateway service answering every order read with the first two codes. */
function gateway(options: { batch?: false } = {}) {
  const net = server(
    V2_ROOT,
    (request: Received) => {
      if (request.resource.startsWith("OrderSet/$count")) return text("2");
      if (request.resource.startsWith("OrderSet")) {
        return json({ d: { results: CODES.slice(0, 2).map((OrderId) => ({ OrderId })) } });
      }
      return json({ error: { code: "UNSCRIPTED", message: request.resource } }, { status: 599 });
    },
    options,
  );
  return net;
}

const serviceOf = (
  serviceModel: ServiceModel,
  net: { fetch: ODataServiceOptions["fetch"] },
  extra: Partial<ODataServiceOptions> = {},
) => createODataService({ model: serviceModel, baseUrl: V2_ROOT, fetch: net.fetch, ...extra });

describe("a read whose URL is too long for a GET", () => {
  it("goes as a $batch of its one request, the URL in the body, and reads as the GET would", async () => {
    const net = gateway();
    const service = serviceOf(gatewayV2(), net);
    expect(service.url(LOOKUP).length).toBeGreaterThan(MAX_GET_URL);

    const result = await service.read(LOOKUP);
    expect(result.rows).toEqual([{ OrderId: CODES[0] }, { OrderId: CODES[1] }]);
    // A CSRF token for the POST, then the $batch.
    expect(net.log).toEqual(["HEAD ", "POST $batch"]);
    const [[part]] = net.batches as [[string]];
    expect(part).toBe(
      `GET OrderSet?$filter=(Country eq 'DE' and (${CODES.map((c) => `OrderId eq '${c}'`).join(" or ")}))&$select=OrderId,CustomerName`,
    );
  });

  it("goes as a GET when it fits, and on a service without $batch", async () => {
    const short = gateway();
    await serviceOf(gatewayV2(), short).read({
      ...LOOKUP,
      filter: { OrderId: { $in: CODES.slice(0, 5) } },
    });
    expect(short.log).toEqual([expect.stringMatching(/^GET OrderSet\?\$filter=/)]);

    // Created with `batch: false`.
    const off = gateway();
    await serviceOf(gatewayV2(), off, { batch: false }).read(LOOKUP);
    expect(off.log).toEqual([expect.stringMatching(/^GET OrderSet\?\$filter=/)]);

    // Its model says so.
    const unsupported = structuredClone(gatewayV2());
    unsupported.annotations["@Org.OData.Capabilities.V1.BatchSupported"] = false;
    const declared = gateway();
    await serviceOf(unsupported, declared).read(LOOKUP);
    expect(declared.log).toEqual([expect.stringMatching(/^GET OrderSet\?\$filter=/)]);
  });

  it("goes as a GET when the call says batch: false, auto-batching or not", async () => {
    for (const extra of [{}, { batch: { auto: true } }] as const) {
      const net = gateway();
      expect(
        (await serviceOf(gatewayV2(), net, extra).read(LOOKUP, { batch: false })).rows,
      ).toHaveLength(2);
      expect(net.log).toEqual([expect.stringMatching(/^GET OrderSet\?\$filter=/)]);
    }
  });

  it("is not sent again as a GET when its $batch is refused as too large or busy, whole or as a part", async () => {
    const refusal = (status: number) => json({ error: { code: "X", message: "No" } }, { status });
    for (const status of [413, 431, 503]) {
      const part = server(V2_ROOT, () => refusal(status));
      const whole = {
        log: [] as string[],
        fetch: (async (url: string, init: RequestInit) => {
          whole.log.push(`${init.method} ${url.replace(`${V2_ROOT}/`, "")}`);
          return init.method === "HEAD" ? text("") : refusal(status);
        }) as ODataServiceOptions["fetch"],
      };
      for (const net of [part, whole]) {
        const service = serviceOf(gatewayV2(), net);
        const error = await service.read(LOOKUP).catch((thrown: unknown) => thrown);
        expect(isODataError(error) && error.status).toBe(status);
        expect(net.log.filter((line) => !line.startsWith("HEAD"))).toEqual(["POST $batch"]);
        // Its next long read is one again: the service has a $batch endpoint.
        await service.read(LOOKUP).catch(() => undefined);
        expect(net.log.at(-1)).toBe("POST $batch");
      }
    }
  });

  it("counts through a $batch", async () => {
    const net = gateway();
    expect(await serviceOf(gatewayV2(), net).count(LOOKUP)).toBe(2);
    expect(net.log).toEqual(["HEAD ", "POST $batch"]);
    expect(net.batches).toEqual([[expect.stringMatching(/^GET OrderSet\/\$count\?\$filter=/)]]);
  });

  it("reads one row through a $batch: its ETag, and a missing row as none", async () => {
    // A query option every request carries makes every URL long.
    const query = { "sap-pad": "x".repeat(MAX_GET_URL) };
    const net = server(V2_ROOT, (request) =>
      request.resource.startsWith("OrderSet(OrderId='A')")
        ? json({ d: { OrderId: "A" } }, { headers: { etag: 'W/"7"' } })
        : json(
            { error: { code: "NF", message: { lang: "en", value: "Not found" } } },
            { status: 404 },
          ),
    );
    const service = serviceOf(gatewayV2(), net, { query });
    const one = await service.readOne({ entitySet: "OrderSet", key: { OrderId: "A" } });
    expect(one).toMatchObject({ row: { OrderId: "A" }, etag: 'W/"7"' });
    expect(await service.readOne({ entitySet: "OrderSet", key: { OrderId: "B" } })).toBeUndefined();
    expect(net.log.map((line) => line.split("?")[0])).toEqual([
      "HEAD ",
      "POST $batch",
      "POST $batch",
    ]);
  });

  it("fails with the error the GET gets", async () => {
    const refuse = () =>
      json({ error: { code: "ZE/001", message: { lang: "en", value: "Boom" } } }, { status: 400 });
    const failure = async (extra: Partial<ODataServiceOptions>) => {
      try {
        await serviceOf(gatewayV2(), server(V2_ROOT, refuse), extra).read(LOOKUP);
      } catch (error) {
        if (!isODataError(error)) throw error;
        const { name, kind, status, code, message, details, request, hint } = error;
        return { name, kind, status, code, message, details, request, hint };
      }
      throw new Error("Expected a rejection");
    };
    const viaBatch = await failure({});
    expect(viaBatch).toMatchObject({ status: 400, code: "ZE/001", message: "Boom" });
    expect(viaBatch).toEqual(await failure({ batch: false }));
  });

  it("fetches the CSRF token again when the service refuses it, as a write does", async () => {
    const net = gateway();
    let tokens = 0;
    const fetch: typeof net.fetch = async (url, init) => {
      if (init.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "x-csrf-token": `T${++tokens}` } });
      }
      const token = new Headers(init.headers).get("x-csrf-token");
      if (init.method === "POST" && token === "T1") {
        return new Response("CSRF token validation failed", {
          status: 403,
          headers: { "x-csrf-token": "Required" },
        });
      }
      return net.fetch(url, init);
    };
    expect((await serviceOf(gatewayV2(), { fetch }).read(LOOKUP)).rows).toHaveLength(2);
    expect(tokens).toBe(2);
    expect(net.log).toEqual(["POST $batch"]);
  });

  it("goes as a GET after the service answered a $batch as having no endpoint, and from then on", async () => {
    const net = gateway({ batch: false });
    const service = serviceOf(gatewayV2(), net);
    expect((await service.read(LOOKUP)).rows).toHaveLength(2);
    expect(await service.count(LOOKUP)).toBe(2);
    expect(net.log.map((line) => line.slice(0, 18))).toEqual([
      "HEAD ",
      "POST $batch",
      "GET OrderSet?$filt",
      "GET OrderSet/$coun",
    ]);
  });

  it("goes as a $batch when auto-batching sends it alone", async () => {
    const net = gateway();
    const service = serviceOf(gatewayV2(), net, { batch: { auto: true } });
    expect((await service.read(LOOKUP)).rows).toHaveLength(2);
    expect(net.log).toEqual(["HEAD ", "POST $batch"]);
  });

  it("v4: the same", async () => {
    const people = CODES.map((code) => `user-${code}`);
    const net = server(V4_ROOT, () => json({ value: [{ UserName: people[0] }] }));
    const service = createODataService({
      model: model("TripPinRESTierService.xml"),
      baseUrl: V4_ROOT,
      fetch: net.fetch,
    });
    const spec: ReadSpec = { entitySet: "People", filter: { UserName: { $in: people } } };
    expect(service.url(spec).length).toBeGreaterThan(MAX_GET_URL);
    expect((await service.read(spec)).rows).toEqual([{ UserName: people[0] }]);
    expect(net.log).toEqual(["HEAD ", "POST $batch"]);
  });
});
