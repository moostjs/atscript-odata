import { createHash } from "node:crypto";

import { createSession, type ODataCallInit, type ODataSession } from "@atscript/odata";

/** How long an unused session is kept unless `ttl` says otherwise: 30 minutes. */
export const DEFAULT_SESSION_TTL = 30 * 60_000;
/** How many sessions a space keeps unless `max` says otherwise. */
export const DEFAULT_MAX_SESSIONS = 1000;

/** The sessions a space keeps with the service. */
export interface ODataSessionOptions {
  /**
   * Milliseconds a session is kept after its last use. Default {@link DEFAULT_SESSION_TTL}. Keep
   * it at or below the idle timeout of the service's own sessions.
   */
  ttl?: number;
  /**
   * The most sessions kept at once. Default {@link DEFAULT_MAX_SESSIONS}. When one more is
   * needed, the one unused for the longest time is dropped.
   */
  max?: number;
}

/**
 * Headers that are no credentials: they do not tell sessions apart. The language, and the ones a
 * server passes on to trace a request (W3C Trace Context, request and correlation ids, SAP
 * Passport), which are new with every request.
 */
const NOT_CREDENTIALS: ReadonlySet<string> = new Set([
  "accept-language",
  "traceparent",
  "tracestate",
  "x-request-id",
  "x-correlation-id",
  "sap-passport",
]);

function positive(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`createODataSpace: "sessions.${name}" must be a positive number`);
  }
  return value;
}

/**
 * Gives each call the session of the credentials it sends: the cookies the service set for them
 * and the CSRF token bound to those cookies. The key is the SHA-256 of the call's headers (names
 * in lower case, sorted, values exact), `Accept-Language` and trace headers left out; with no
 * header, the one session of the space's static credentials, or none when it has none either: such
 * calls stay stateless. A call that brings a session of its own keeps it. Bounded and expiring; a
 * dropped session is no error, the next call starts a new one.
 */
export function sessionKeeper(
  options: ODataSessionOptions,
  staticCredentials: boolean,
): (init: ODataCallInit) => ODataCallInit {
  const ttl = positive(options.ttl, DEFAULT_SESSION_TTL, "ttl");
  const max = Math.floor(positive(options.max, DEFAULT_MAX_SESSIONS, "max")) || 1;
  // In order of last use, the longest unused first.
  const entries = new Map<string, { session: ODataSession; usedAt: number }>();

  const get = (key: string): ODataSession => {
    const now = Date.now();
    for (const [known, entry] of entries) {
      if (now - entry.usedAt < ttl) break;
      entries.delete(known);
    }
    const entry = entries.get(key) ?? { session: createSession(), usedAt: now };
    entry.usedAt = now;
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > max) entries.delete(entries.keys().next().value as string);
    return entry.session;
  };

  return (init) => {
    if (init.session) return init;
    const credentials = Object.entries(init.headers ?? {})
      .map(([name, value]) => [name.toLowerCase(), value] as const)
      .filter(([name]) => !NOT_CREDENTIALS.has(name))
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    if (credentials.length === 0 && !staticCredentials) return init;
    const key = createHash("sha256").update(JSON.stringify(credentials)).digest("hex");
    return { ...init, session: get(key) };
  };
}
