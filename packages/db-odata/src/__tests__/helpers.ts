import { existsSync, readFileSync } from "node:fs";

import type { AtscriptDbTable, DbSpace } from "@atscript/db";
import {
  buildServiceTypes,
  createODataService,
  mergeValueHelps,
  parseMetadata,
  valueHelpReferences,
  type BuiltTypes,
  type ODataFetch,
  type ODataService,
  type ODataServiceOptions,
  type ServiceModel,
} from "@atscript/odata";

import { createODataSpace, type ODataFixedSpaceOptions } from "../index";

export const HOST = "https://sap.example.com";
export const GATEWAY = `${HOST}/sap/opu/odata/sap/ZDEMO_ORDERS_SRV`;
export const NORTHWIND = `${HOST}/V2/Northwind.svc`;
export const DEMO_V2 = `${HOST}/V2/OData.svc`;
export const TRIPPIN = `${HOST}/TripPin`;
export const RAP = `${HOST}/sap/opu/odata4/sap/z_order_items_o4/srvd_a2x/sap/z_order_items/0001`;
export const FEATURES = `${HOST}/features`;

/** A `$metadata` document of the core package's fixtures. */
export function model(file: string): ServiceModel {
  const url = new URL(`../../../odata/src/__tests__/fixtures/metadata/${file}`, import.meta.url);
  return parseMetadata(readFileSync(url, "utf8"));
}

/** The demo service of the browser client's type tests (OData v4): Coffee, OrderItem → order, … */
export function roasteryModel(): ServiceModel {
  const url = new URL(
    "../../../odata-client/src/__tests__/fixtures/roastery/roastery.xml",
    import.meta.url,
  );
  return parseMetadata(readFileSync(url, "utf8"));
}

/** The root of the synthetic RAP service whose value helps are value-help services. */
export const ORDERS = `${HOST}/sap/opu/odata4/sap/zdemo_vh_orders/srvd/sap/zdemo_vh_orders/0001`;

/**
 * The model of `value-helps/orders.xml` of the core package, merged with the value-help
 * documents beside it (each named after the property in its reference's `va` parameter), as the
 * generated model module holds it. With `merged: false`, the model of the `$metadata` alone.
 */
export function valueHelpModel(merged = true): ServiceModel {
  const dir = new URL("../../../odata/src/__tests__/fixtures/value-helps/", import.meta.url);
  const read = (file: string) => readFileSync(new URL(file, dir), "utf8");
  const orders = parseMetadata(read("orders.xml"));
  if (!merged) return orders;
  const documents: Record<string, string> = {};
  for (const reference of valueHelpReferences(orders)) {
    const file = `${/\.(\w+)'\/\$metadata$/.exec(reference)![1]}.xml`;
    if (existsSync(new URL(file, dir))) documents[reference] = read(file);
  }
  return mergeValueHelps(orders, documents);
}

export interface RecordedCall {
  method: string;
  url: string;
  /** Header names lower-cased. */
  headers: Record<string, string>;
  signal: AbortSignal | undefined;
  /** The request body, parsed when it is JSON; absent when there was none. */
  body?: unknown;
}

export type Reply = Response | Error | ((call: RecordedCall) => Response);

export interface ScriptedFetch {
  fetch: ODataFetch;
  calls: RecordedCall[];
  /** The URLs called so far, relative to the service root and with the percent-encoding undone. */
  urls(): string[];
}

/** A `fetch` that answers call by call from a script and fails on a call the script lacks. */
export function scriptedFetch(root: string, ...script: Reply[]): ScriptedFetch {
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
    };
    if (typeof init.body === "string") {
      try {
        call.body = JSON.parse(init.body);
      } catch {
        call.body = init.body;
      }
    }
    const reply = script[calls.length];
    calls.push(call);
    if (reply === undefined) {
      throw new Error(
        `Unscripted call #${calls.length}: ${call.method} ${decodeURIComponent(url)}`,
      );
    }
    if (reply instanceof Error) throw reply;
    return typeof reply === "function" ? reply(call) : reply;
  };
  return {
    fetch,
    calls,
    urls: () => calls.map((call) => decodeURIComponent(call.url).replace(`${root}/`, "")),
  };
}

export function json(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { status: 200, ...init, headers });
}

export function text(body: string, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has("content-type")) headers.set("content-type", "text/plain");
  return new Response(body, { status: 200, ...init, headers });
}

/** An answer without content (`204`), with the headers given. */
export function noContent(headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 204, headers });
}

/** A v2 collection answer. */
export function v2(rows: Record<string, unknown>[], extra: Record<string, unknown> = {}): Response {
  return json({ d: { results: rows, ...extra } });
}

/** A v2 single-entity answer. */
export function v2One(row: Record<string, unknown>): Response {
  return json({ d: row });
}

/** A v4 collection answer. */
export function v4(rows: Record<string, unknown>[], extra: Record<string, unknown> = {}): Response {
  return json({ value: rows, ...extra });
}

/** The error answer of an SAP Gateway v2 service. */
export function v2Error(status: number, code: string, message: string): Response {
  return json({ error: { code, message: { lang: "en", value: message } } }, { status });
}

type Tables = Record<string, AtscriptDbTable>;

export interface Stack {
  model: ServiceModel;
  types: BuiltTypes;
  service: ODataService;
  space: DbSpace;
  net: ScriptedFetch;
  /** The table of a type by its declaration name. */
  table: (name: string) => AtscriptDbTable;
}

/**
 * The whole stack over a metadata fixture and a scripted `fetch`: service model → runtime-built
 * types → OData service → `DbSpace` → tables.
 *
 * The service names no dialect unless `options.service.dialect` does, so it gets the one the
 * engine derives from the fixture: `sap` for SAP Gateway and RAP metadata, `standard` otherwise.
 * A test that asserts a request form the dialects write differently names its dialect.
 */
export function stack(
  file: string | ServiceModel,
  root: string,
  script: Reply[],
  options: {
    space?: Omit<ODataFixedSpaceOptions, "service">;
    service?: Partial<Omit<ODataServiceOptions, "model" | "transport" | "baseUrl" | "fetch">>;
    /** Changes the parsed model before anything is built from it, for facts no fixture declares. */
    patch?: (model: ServiceModel) => void;
    /** The service's `fetch` in place of the script's (a fake `$batch` service). */
    fetch?: ODataServiceOptions["fetch"];
  } = {},
): Stack {
  const serviceModel = typeof file === "string" ? model(file) : file;
  options.patch?.(serviceModel);
  const { types } = buildServiceTypes(serviceModel, { service: "test" });
  const net = scriptedFetch(root, ...script);
  const service = createODataService({
    model: serviceModel,
    baseUrl: root,
    fetch: options.fetch ?? net.fetch,
    ...options.service,
  } as ODataServiceOptions);
  const space = createODataSpace({ service, ...options.space });
  const tables: Tables = {};
  return {
    model: serviceModel,
    types,
    service,
    space,
    net,
    table: (name) => {
      const type = types[name];
      if (!type) throw new Error(`The service model has no type "${name}"`);
      return (tables[name] ??= space.getTable(type) as unknown as AtscriptDbTable);
    },
  };
}

/** Runs `run` and returns what it rejects with. */
export async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected a rejection");
}
