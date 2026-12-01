import type { ODataCallInit } from "@atscript/odata";

import { currentIncomingRequest, type IncomingRequest } from "./request";

/**
 * A credentials strategy: what the adapter option `init` of `@atscript/db-odata` takes, called
 * once per table operation, in the HTTP request it is made for. It returns the credentials the
 * server was given for the service (a technical user), and may add a time limit
 * (`callTimeout`). The service never sees the end users of the server: the server authenticates
 * and authorizes them itself.
 */
export type ODataAuth = () => ODataCallInit | undefined | Promise<ODataCallInit | undefined>;

/**
 * Headers sent with every call: `staticHeaders({ "x-api-key": key })`, a credential the server was
 * given in a header of its own.
 */
export function staticHeaders(headers: Record<string, string>): ODataAuth {
  const fixed = { ...headers };
  return () => ({ headers: { ...fixed } });
}

/** HTTP Basic authentication of a technical user. */
export function basicAuth(options: { user: string; password: string }): ODataAuth {
  const { user, password } = options;
  if (user === "" || user.includes(":")) {
    throw new Error('basicAuth: the user name must not be empty and cannot contain ":"');
  }
  const value = `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`;
  return () => ({ headers: { Authorization: value } });
}

function bearerHeader(token: string): ODataCallInit {
  if (typeof token !== "string" || token === "") {
    throw new Error("bearerAuth: there is no token to authenticate with");
  }
  return { headers: { Authorization: `Bearer ${token}` } };
}

/**
 * Bearer authentication of a technical user: a token, or a function asked for one at every table
 * operation, which caches and refreshes a token that expires (an OAuth client-credentials token,
 * for example). The function runs in the request it is asked for and receives it.
 */
export function bearerAuth(
  token: string | ((request: IncomingRequest) => string | Promise<string>),
): ODataAuth {
  if (typeof token === "string") {
    bearerHeader(token);
    return () => bearerHeader(token);
  }
  return () => {
    const value = token(currentIncomingRequest());
    return typeof value === "string" ? bearerHeader(value) : value.then(bearerHeader);
  };
}

/**
 * Limits every table operation to `ms` milliseconds, all its OData requests together. A call
 * that takes longer fails as a timeout, which the error mapping answers with `504`.
 */
export function callTimeout(ms: number): ODataAuth {
  if (!Number.isFinite(ms) || ms <= 0) {
    throw new Error("callTimeout: the limit must be a positive number of milliseconds");
  }
  return () => ({ signal: AbortSignal.timeout(ms) });
}

function mergeInits(parts: (ODataCallInit | undefined)[]): ODataCallInit | undefined {
  const merged: Record<string, unknown> = {};
  const headers = new Map<string, [name: string, value: string]>();
  const signals: AbortSignal[] = [];
  let read: ODataCallInit["read"];
  for (const part of parts) {
    if (!part) continue;
    for (const [key, value] of Object.entries(part)) {
      if (value !== undefined) merged[key] = value;
    }
    for (const [name, value] of Object.entries(part.headers ?? {})) {
      headers.set(name.toLowerCase(), [name, value]);
    }
    if (part.signal) signals.push(part.signal);
    if (part.read) read = Object.assign(read ?? {}, part.read);
  }
  if (Object.keys(merged).length === 0) return undefined;
  if (headers.size > 0) merged.headers = Object.fromEntries(headers.values());
  if (read) merged.read = read;
  if (signals.length > 1) merged.signal = AbortSignal.any(signals);
  return merged as ODataCallInit;
}

/**
 * One strategy out of several: each is asked for the current request and the answers are merged
 * in the order given. A later header replaces an earlier one of the same name (in any case), a
 * later session replaces an earlier one, read options are merged, and the call is aborted when
 * any of the signals fires.
 *
 * ```ts
 * combineAuth(basicAuth({ user, password }), callTimeout(15_000))
 * ```
 */
export function combineAuth(...strategies: ODataAuth[]): ODataAuth {
  return async () => mergeInits(await Promise.all(strategies.map(async (init) => init())));
}
