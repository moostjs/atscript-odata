import { resolveDialect } from "../../dialect";
import type { ODataDialect } from "../../protocol";
import {
  createTransport,
  type ODataFetch,
  type ODataTransport,
  type ODataTransportOptions,
} from "../../transport";

export interface RecordedCall {
  method: string;
  url: string;
  /** Header names lower-cased. */
  headers: Record<string, string>;
  /** Header names as the transport wrote them. */
  rawHeaders: Record<string, string>;
  body: unknown;
  signal: AbortSignal | undefined;
  credentials: RequestCredentials | undefined;
  redirect: RequestRedirect | undefined;
}

export type Reply = Response | Error | ((call: RecordedCall) => Response | Promise<Response>);

export interface ScriptedFetch {
  fetch: ODataFetch;
  calls: RecordedCall[];
  /** `METHOD url` of every call so far. */
  log(): string[];
  /** Fails when a scripted reply was never asked for. */
  done(): void;
}

/** A `fetch` that answers call by call from a script and fails on a call the script lacks. */
export function scriptedFetch(...script: Reply[]): ScriptedFetch {
  const calls: RecordedCall[] = [];
  const fetch: ODataFetch = async (url, init) => {
    const rawHeaders = { ...(init.headers as Record<string, string>) };
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(rawHeaders)) headers[name.toLowerCase()] = value;
    const call: RecordedCall = {
      method: init.method ?? "GET",
      url,
      headers,
      rawHeaders,
      body: init.body ?? undefined,
      signal: init.signal ?? undefined,
      credentials: init.credentials,
      redirect: init.redirect,
    };
    const reply = script[calls.length];
    calls.push(call);
    if (reply === undefined)
      throw new Error(`Unscripted call #${calls.length}: ${call.method} ${url}`);
    if (reply instanceof Error) throw reply;
    return typeof reply === "function" ? reply(call) : reply;
  };
  return {
    fetch,
    calls,
    log: () => calls.map((call) => `${call.method} ${call.url}`),
    done: () => {
      if (calls.length !== script.length) {
        throw new Error(`Expected ${script.length} calls, saw ${calls.length}`);
      }
    },
  };
}

export function json(body: unknown, init: ResponseInit & { type?: string } = {}): Response {
  const { type = "application/json", ...rest } = init;
  return text(JSON.stringify(body), type, rest);
}

export function text(body: string, type = "text/plain", init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", type);
  return new Response(body, { status: 200, ...init, headers });
}

export function empty(status = 204, headers: HeadersInit = {}): Response {
  return new Response(null, { status, headers });
}

/** The answer of SAP Gateway to a token fetch. */
export function tokenReply(token: string, headers: [string, string][] = []): Response {
  return new Response(null, { status: 200, headers: [["x-csrf-token", token], ...headers] });
}

/** The answer of SAP Gateway to a write whose token it does not accept. */
export function tokenRequired(): Response {
  return text("CSRF token validation failed", "text/plain;charset=utf-8", {
    status: 403,
    headers: { "x-csrf-token": "Required" },
  });
}

export const SAP: ODataDialect = resolveDialect("sap");
export const STANDARD: ODataDialect = resolveDialect("standard");
export const ROOT = "/sap/opu/odata/sap/ZSALES_SRV";

export function v2(
  fetch: ODataFetch,
  options: Partial<ODataTransportOptions> = {},
): ODataTransport {
  return createTransport({ baseUrl: ROOT, version: "v2", dialect: SAP, fetch, ...options });
}

export function v4(
  fetch: ODataFetch,
  options: Partial<ODataTransportOptions> = {},
): ODataTransport {
  return createTransport({
    baseUrl: "/sap/opu/odata4/sap/zui_order_o4/srvd_a2x/sap/zui_order/0001",
    version: "v4",
    dialect: SAP,
    fetch,
    ...options,
  });
}

/** A transport for a service whose version is not known yet. */
export function unversioned(
  fetch: ODataFetch,
  options: Partial<ODataTransportOptions> = {},
): ODataTransport {
  return createTransport({ baseUrl: ROOT, dialect: SAP, fetch, ...options });
}
