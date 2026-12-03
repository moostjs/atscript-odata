import { existsSync, readFileSync } from "node:fs";

import type { ClientLike } from "@atscript/db-client";
import {
  buildServiceTypes,
  createODataService,
  mergeValueHelps,
  parseMetadata,
  valueHelpReferences,
  type BuiltTypes,
  type ODataDialectName,
  type ODataFetch,
  type ODataService,
  type ODataServiceOptions,
  type ServiceModel,
} from "@atscript/odata";
import { createDistinctPager, type DistinctPager } from "@atscript/ui";

export const GATEWAY_ROOT = "/sap/opu/odata/sap/ZDEMO_ORDERS_SRV";
export const FEATURES_ROOT = "/odata/v4/features";
export const NORTHWIND_V2 = "https://services.odata.org/V2/Northwind/Northwind.svc";
export const NORTHWIND_V4 = "https://services.odata.org/V4/Northwind/Northwind.svc";
export const TRIPPIN = "https://services.odata.org/TripPinRESTierService";

/** The `$metadata` fixtures of `@atscript/odata`. */
export function fixtureXml(name: string): string {
  return readFileSync(
    new URL(`../../../odata/src/__tests__/fixtures/metadata/${name}`, import.meta.url),
    "utf8",
  );
}

export function model(name: string): ServiceModel {
  return parseMetadata(fixtureXml(name));
}

/** The root of the synthetic RAP service whose value helps are value-help services. */
export const ORDERS_ROOT = "/sap/opu/odata4/sap/zdemo_vh_orders/srvd/sap/zdemo_vh_orders/0001";

/** The key of a value-help service of that service. */
export const vhKey = (service: string): string => `../../../../srvd_f4/sap/${service}/0001`;

/**
 * The model of `value-helps/orders.xml` of `@atscript/odata`, merged with the value-help
 * documents beside it (each named after the property in its reference's `va` parameter), as the
 * generated model module holds it. With `merged: false`, the model of the `$metadata` alone;
 * `edit` changes the `$metadata` before it is parsed.
 */
export function valueHelpModel(merged = true, edit = (xml: string) => xml): ServiceModel {
  const dir = new URL("../../../odata/src/__tests__/fixtures/value-helps/", import.meta.url);
  const read = (file: string) => readFileSync(new URL(file, dir), "utf8");
  const orders = parseMetadata(edit(read("orders.xml")));
  if (!merged) return orders;
  const documents: Record<string, string> = {};
  for (const reference of valueHelpReferences(orders)) {
    const file = `${/\.(\w+)'\/\$metadata$/.exec(reference)![1]}.xml`;
    if (existsSync(new URL(file, dir))) documents[reference] = read(file);
  }
  return mergeValueHelps(orders, documents);
}

/**
 * The synthetic Gateway model with the value list of `Order/CustomerId` cut down to one InOut
 * parameter and a display column, so the property gets a plain `@ui.valueHelp` pointing to
 * `CustomerSet` (with the display column as a picker column), and no host filter or fill.
 */
export function gatewayModel(): ServiceModel {
  const gateway = model("gateway-v2-synthetic.xml");
  const customerId = gateway.entityTypes["ZDEMO_ORDERS_SRV.Order"]!.properties.CustomerId!;
  const [list] = customerId.valueLists;
  customerId.valueLists = [
    {
      ...list!,
      parameters: list!.parameters.filter(
        (parameter) =>
          parameter.kind === "DisplayOnly" || parameter.valueListProperty === "CustomerId",
      ),
    },
  ];
  return gateway;
}

export interface RecordedCall {
  method: string;
  url: string;
  /** Header names lower-cased. */
  headers: Record<string, string>;
  signal: AbortSignal | undefined;
  /** The request body as sent. */
  body: string | undefined;
}

export type Reply = Response | Error | ((call: RecordedCall) => Response | Promise<Response>);

export interface ScriptedFetch {
  fetch: ODataFetch;
  calls: RecordedCall[];
  /** The URLs called so far, with the percent-encoding undone for reading. */
  urls(): string[];
}

/** A `fetch` that answers call by call from a script and fails on a call the script lacks. */
export function scriptedFetch(...script: Reply[]): ScriptedFetch {
  const calls: RecordedCall[] = [];
  const fetch: ODataFetch = async (url, init) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(init.headers as Record<string, string>)) {
      headers[name.toLowerCase()] = value;
    }
    const call: RecordedCall = {
      method: init.method ?? "GET",
      url,
      headers,
      signal: init.signal ?? undefined,
      body: typeof init.body === "string" ? init.body : undefined,
    };
    const reply = script[calls.length];
    calls.push(call);
    if (reply === undefined) {
      throw new Error(`Unscripted call #${calls.length}: ${call.method} ${url}`);
    }
    if (reply instanceof Error) throw reply;
    return typeof reply === "function" ? reply(call) : reply;
  };
  return { fetch, calls, urls: () => calls.map((call) => decodeURIComponent(call.url)) };
}

export function text(body: string, type = "text/plain", init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", type);
  return new Response(body, { status: 200, ...init, headers });
}

export function json(body: unknown, init: ResponseInit = {}): Response {
  return text(JSON.stringify(body), "application/json", init);
}

/** An answer without a body: `204 No Content` unless told otherwise. */
export function empty(status = 204, headers: HeadersInit = {}): Response {
  return new Response(null, { status, headers });
}

/** The answer of a service to a CSRF token fetch. */
export function token(value: string, headers: [string, string][] = []): Response {
  return new Response(null, { status: 200, headers: [["x-csrf-token", value], ...headers] });
}

/** An OData error answer of either version. */
export function odataError(
  status: number,
  message: string,
  extra: {
    code?: string;
    details?: Record<string, unknown>[];
    v4?: boolean;
    headers?: Record<string, string>;
  } = {},
): Response {
  const code = extra.code ?? "";
  const { headers } = extra;
  if (extra.v4) {
    return json({ error: { code, message, details: extra.details ?? [] } }, { status, headers });
  }
  const innererror = extra.details ? { errordetails: extra.details } : undefined;
  return json(
    { error: { code, message: { lang: "en", value: message }, ...(innererror && { innererror }) } },
    { status, headers },
  );
}

/** A v2 collection answer. */
export function v2Rows(rows: Record<string, unknown>[], count?: number): Response {
  return json({
    d: count === undefined ? { results: rows } : { __count: String(count), results: rows },
  });
}

/** A v4 collection answer. */
export function v4Rows(rows: Record<string, unknown>[], count?: number): Response {
  return json(count === undefined ? { value: rows } : { "@odata.count": count, value: rows });
}

export interface Fixture {
  model: ServiceModel;
  service: ODataService;
  types: BuiltTypes;
  net: ScriptedFetch;
}

/** A service over a scripted `fetch`, with the types of its entity sets built in memory. */
export function fixture(
  serviceModel: ServiceModel,
  baseUrl: string,
  script: Reply[] = [],
  extra: Partial<Omit<ODataServiceOptions, "model" | "transport" | "baseUrl" | "fetch">> = {},
  name = "svc",
): Fixture {
  const net = scriptedFetch(...script);
  const service = createODataService({ model: serviceModel, baseUrl, fetch: net.fetch, ...extra });
  const { types } = buildServiceTypes(serviceModel, { service: name });
  return { model: serviceModel, service, types, net };
}

/**
 * The fixtures below take the dialect the service engine picks from the model unless one is
 * given: `sap` for the Gateway model, `standard` for Northwind and the v4 feature model. A test
 * that pins a dialect-specific request form names its dialect.
 */
const withDialect = (dialect: ODataDialectName | undefined) => (dialect ? { dialect } : {});

export const gateway = (script: Reply[] = [], name?: string, dialect?: ODataDialectName): Fixture =>
  fixture(gatewayModel(), GATEWAY_ROOT, script, withDialect(dialect), name);

export const northwindV2 = (
  script: Reply[] = [],
  name?: string,
  dialect?: ODataDialectName,
): Fixture => fixture(model("northwind-v2.xml"), NORTHWIND_V2, script, withDialect(dialect), name);

export const northwindV4 = (
  script: Reply[] = [],
  name?: string,
  dialect?: ODataDialectName,
): Fixture => fixture(model("northwind-v4.xml"), NORTHWIND_V4, script, withDialect(dialect), name);

export const tripPin = (script: Reply[] = []): Fixture =>
  fixture(model("TripPinRESTierService.xml"), TRIPPIN, script);

export const features = (
  script: Reply[] = [],
  name?: string,
  dialect?: ODataDialectName,
): Fixture =>
  fixture(model("v4-features-synthetic.xml"), FEATURES_ROOT, script, withDialect(dialect), name);

/** Runs `run` and returns what it rejects with. */
export async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected a rejection");
}

/**
 * atscript-ui's distinct-values picker (`@ui.valueHelp.distinct`) of `field`, reading through
 * `client`: `(searchTerm, page, size)` → one page of values.
 */
export const distinctPager = (client: ClientLike, field: string, sortable = false): DistinctPager =>
  createDistinctPager(
    { distinct: { url: "/distinct", field }, sortable },
    { clientFactory: () => client as never },
  );
