import { tryGetCurrent, type EventContext } from "@wooksjs/event-core";
import { httpKind, useCookies, useHeaders } from "@wooksjs/event-http";

/**
 * The incoming HTTP request an OData call is made for: what a credentials strategy of the
 * application reads (a tenant, to pick the token the server obtained for it).
 *
 * Outside an HTTP event (a job, a script, application start) there is no request: `headers` is
 * empty and `event` is `undefined`.
 */
export interface IncomingRequest {
  /** The request headers, names in lower case. */
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  /** The event context of the request, for composables that take one. */
  readonly event: EventContext | undefined;
  /** One header as a single string; `name` in any case. */
  header(name: string): string | undefined;
  /**
   * The value of one cookie of the `Cookie` header, as Wooks' `useCookies` reads it: the name is
   * case-sensitive, the header split only at `"; "`, percent-encoding undone, a quoted value keeps
   * its quotes; `undefined` for a missing or empty one.
   */
  cookie(name: string): string | undefined;
}

const NO_HEADERS: Readonly<Record<string, string | string[] | undefined>> = Object.freeze({});

/**
 * The HTTP request of the current event, read with Wooks' `useHeaders` and `useCookies`. Resolved
 * through the event context Wooks keeps in `AsyncLocalStorage`, so every overlapping request sees
 * its own, wherever in its call chain this is asked.
 */
export function currentIncomingRequest(): IncomingRequest {
  const current = tryGetCurrent();
  const event = current?.has(httpKind.keys.req) ? current : undefined;
  const headers = event ? useHeaders(event) : NO_HEADERS;
  const header = (name: string): string | undefined => {
    const value = headers[name.toLowerCase()];
    return Array.isArray(value) ? value.join(", ") : value;
  };
  return {
    headers,
    event,
    header,
    cookie: (name) => (event ? (useCookies(event).getCookie(name) ?? undefined) : undefined),
  };
}
