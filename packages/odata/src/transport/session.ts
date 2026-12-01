/**
 * What must stay together for one end user: the cookies that identify the user's session on the
 * service host and the CSRF token bound to that session. A plain, JSON-serializable object; a
 * transport reads and writes it, nothing else holds a copy.
 *
 * In a browser the cookie jar is the browser's and `cookies` stays empty. In Node `fetch` keeps
 * no cookies, so the transport stores what responses set and sends it back. It does so only for
 * a session the host supplied (in the transport options or with a call), never on its own: a
 * session cookie identifies an end user, and only the host knows whose call it is making.
 */
export interface ODataSession {
  /**
   * Captured cookies: origin of the service root (`""` for a root-relative one) → cookie name →
   * value. Scoping by origin lets several transports share one end user's session without
   * sending one host's cookies to another.
   */
  cookies: Record<string, Record<string, string>>;
  /** CSRF state by service root URL. */
  csrf: Record<string, ODataCsrfState>;
}

export interface ODataCsrfState {
  /** Absent when the service answered the token fetch without a token. */
  token?: string;
  /** `Date.now()` at the start of the token fetch. */
  fetchedAt: number;
}

export function createSession(): ODataSession {
  return { cookies: {}, csrf: {} };
}

/** The key cookies of a service root are stored under. */
export function cookieScope(baseUrl: string): string {
  const match = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]+/i.exec(baseUrl);
  return match ? match[0].toLowerCase() : "";
}

/**
 * Stores the cookies a response sets. Only name, value and expiry are interpreted: a cookie that
 * arrives expired (`Max-Age` not above zero, or `Expires` in the past) is removed; `Domain`,
 * `Path` and the security attributes are ignored, since the store is already scoped to one origin.
 */
export function captureCookies(session: ODataSession, scope: string, headers: Headers): void {
  for (const line of readSetCookie(headers)) {
    const cookie = parseSetCookie(line);
    if (!cookie) continue;
    if (cookie.expired) {
      const jar = session.cookies[scope];
      if (!jar) continue;
      delete jar[cookie.name];
      if (Object.keys(jar).length === 0) delete session.cookies[scope];
    } else {
      (session.cookies[scope] ??= {})[cookie.name] = cookie.value;
    }
  }
}

/**
 * The `Cookie` header value to send: the caller's own cookies followed by the stored ones the
 * caller did not name. `undefined` when the store has nothing to add.
 */
export function cookieHeader(
  session: ODataSession,
  scope: string,
  own: string | undefined,
): string | undefined {
  const jar = session.cookies[scope];
  if (!jar) return undefined;
  const ownNames = new Set<string>();
  for (const part of (own ?? "").split(";")) {
    const name = part.split("=", 1)[0]!.trim();
    if (name) ownNames.add(name);
  }
  const stored = Object.entries(jar)
    .filter(([name]) => !ownNames.has(name))
    .map(([name, value]) => `${name}=${value}`);
  if (stored.length === 0) return undefined;
  const ownTrimmed = (own ?? "").trim().replace(/;$/, "");
  return ownTrimmed ? `${ownTrimmed}; ${stored.join("; ")}` : stored.join("; ");
}

function readSetCookie(headers: Headers): string[] {
  const withList = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withList.getSetCookie === "function") return withList.getSetCookie();
  const joined = headers.get("set-cookie");
  // A comma separates two cookies only when a `name=` follows; the one inside `Expires` does not.
  return joined ? joined.split(/,(?=\s*[^;,=\s]+=)/) : [];
}

function parseSetCookie(
  line: string,
): { name: string; value: string; expired: boolean } | undefined {
  const [pair = "", ...attributes] = line.split(";");
  const eq = pair.indexOf("=");
  if (eq < 1) return undefined;
  const name = pair.slice(0, eq).trim();
  if (!name || name === "__proto__") return undefined;
  let expired = false;
  let hasMaxAge = false;
  for (const attribute of attributes) {
    const sep = attribute.indexOf("=");
    if (sep < 0) continue;
    const key = attribute.slice(0, sep).trim().toLowerCase();
    const value = attribute.slice(sep + 1).trim();
    if (key === "max-age") {
      const seconds = Number(value);
      if (value !== "" && Number.isFinite(seconds)) {
        hasMaxAge = true;
        expired = seconds <= 0;
      }
    } else if (key === "expires" && !hasMaxAge) {
      const time = Date.parse(value);
      if (!Number.isNaN(time)) expired = time <= Date.now();
    }
  }
  return { name, value: pair.slice(eq + 1).trim(), expired };
}
