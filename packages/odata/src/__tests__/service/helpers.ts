import type { ServiceModel } from "../../edm/model";
import { createODataService, type ODataService, type ODataServiceOptions } from "../../service";
import type { ScriptedFetch } from "../transport/helpers";

export { model, northwindV2, northwindV4, gatewayV2, sapV4, featuresV4 } from "../codec/helpers";
export { readFixture } from "../edm/helpers";
export { empty, json, scriptedFetch, text, type ScriptedFetch } from "../transport/helpers";

export const HOST = "https://sap.example.com";
export const GATEWAY_ROOT = "/sap/opu/odata/sap/ZDEMO_ORDERS_SRV";
export const RAP_ROOT = "/sap/opu/odata4/sap/z_order_items_o4/srvd_a2x/sap/z_order_items/0001";
export const NORTHWIND_V2 = "https://services.odata.org/V2/Northwind/Northwind.svc";
export const NORTHWIND_V4 = "https://services.odata.org/V4/Northwind/Northwind.svc";

type Extra = Partial<Omit<ODataServiceOptions, "model" | "transport" | "baseUrl" | "fetch">>;

/** A service over a scripted `fetch`. */
export function serviceOf(
  model: ServiceModel,
  baseUrl: string,
  net: ScriptedFetch,
  extra: Extra = {},
): ODataService {
  return createODataService({ model, baseUrl, fetch: net.fetch, ...extra });
}

/** The URLs called so far, with the percent-encoding undone for reading. */
export function urls(net: ScriptedFetch): string[] {
  return net.calls.map((call) => decodeURIComponent(call.url));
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

/** A v2 `__metadata` block as SAP Gateway writes it. */
export function v2Meta(uri: string, type: string, etag?: string): Record<string, string> {
  return etag === undefined ? { id: uri, uri, type } : { id: uri, uri, type, etag };
}

/** Everything an async iterable yields. */
export async function collect<T>(pages: AsyncIterable<T>): Promise<T[]> {
  const all: T[] = [];
  for await (const page of pages) all.push(page);
  return all;
}
