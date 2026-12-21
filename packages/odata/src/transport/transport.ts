import type { ODataRequest, ODataResponse } from "../protocol";
import { DEFAULT_BATCH_PARTS, type ODataBatchItem, sendBatch } from "./batch";
import { ODataError, type ODataRequestLine } from "./errors";
import {
  encodeBody,
  type Exchange,
  failure,
  httpError,
  isOk,
  redirected,
  toResponse,
} from "./exchange";
import {
  getHeader,
  mergeHeaders,
  readResponseHeaders,
  requestLine,
  sessionHeaders,
  setHeader,
  toHeaderRecord,
} from "./headers";
import {
  captureCookies,
  cookieHeader,
  cookieScope,
  createSession,
  type ODataSession,
} from "./session";
import {
  BATCH_SLOT,
  type BatchSendInit,
  DEFAULT_CSRF_TTL,
  NO_ENDPOINT,
  NO_ENDPOINT_FOR,
  type ODataSendInit,
  type ODataTransport,
  type ODataTransportOptions,
} from "./types";
import { buildUrl, serviceRoot, toQueryPairs } from "./url";

/** The state one `send` works with. */
interface SessionUse {
  session: ODataSession;
  /** Store and send cookies: only for a session the host supplied. */
  cookies: boolean;
  /** Set when a response offered a cookie that was not kept, because `cookies` is off. */
  cookieDropped?: boolean;
}

const SAFE_METHODS = new Set(["GET", "HEAD"]);

/**
 * Creates the HTTP transport of one OData service. Tokens and cookies live in the
 * {@link ODataSession} a call is made with; what the transport keeps when the host supplies none
 * is described at {@link ODataTransportOptions.session}.
 */
export function createTransport(options: ODataTransportOptions): ODataTransport {
  const { version, dialect } = options;
  const root = serviceRoot(options.baseUrl);
  const scope = cookieScope(root);
  const staticQuery = toQueryPairs(options.query);
  const privateSession = createSession();
  const perCallHeaders = typeof options.headers === "function";
  const csrfEnabled = options.csrf !== false;
  const csrfTtl =
    (typeof options.csrf === "object" ? options.csrf.ttl : undefined) ?? DEFAULT_CSRF_TTL;
  const tunnelMerge = options.merge === "tunnel";
  const maxParts = options.batch?.maxParts ?? DEFAULT_BATCH_PARTS;
  if (!Number.isInteger(maxParts) || maxParts < 1) {
    throw new RangeError(`batch.maxParts must be a positive integer, got ${String(maxParts)}`);
  }
  const tokenRequest = {
    method: "HEAD",
    url: buildUrl(root, { path: "" }, staticQuery),
  };
  /** Token fetches under way, so concurrent writes of one session wait for the same one. */
  const tokenFetches = new WeakMap<ODataSession, Promise<string | undefined>>();
  /**
   * When the service answered a token fetch as having no such endpoint (`404`, `405`, `501`):
   * for {@link NO_ENDPOINT_FOR} no write fetches a token, as the batch layer remembers a service
   * without `$batch`. A property of the service, not of a user: kept by the transport, for every
   * session.
   */
  let withoutTokenSince: number | undefined;

  // v4: Int64 and Decimal as strings, which keep their precision and scale (RAP honours it).
  const jsonType =
    version === "v4" ? "application/json;IEEE754Compatible=true" : "application/json";
  const sendDefaults: Record<string, string> = { Accept: jsonType };
  if (version === "v4") {
    sendDefaults["OData-Version"] = "4.0";
    sendDefaults["OData-MaxVersion"] = "4.0";
  } else if (version === "v2") {
    sendDefaults.DataServiceVersion = "2.0";
    sendDefaults.MaxDataServiceVersion = "2.0";
  }

  function url(request: ODataRequest): string {
    return buildUrl(root, request, staticQuery);
  }

  function sessionFor(init: ODataSendInit): SessionUse {
    const supplied = init.session ?? options.session;
    if (supplied) return { session: supplied, cookies: true };
    // Headers computed or passed per call may belong to different end users, so without a
    // session to tell users apart nothing outlives the call.
    const perCall = perCallHeaders || Object.keys(sessionHeaders(init.headers)).length > 0;
    return { session: perCall ? createSession() : privateSession, cookies: false };
  }

  async function hostHeaders(request: ODataRequest): Promise<Record<string, string> | undefined> {
    return typeof options.headers === "function" ? options.headers(request) : options.headers;
  }

  /**
   * Makes one HTTP call. Header sources, weakest first: protocol defaults, the `headers` option,
   * the request's own headers, the headers of the `send` call. A token fetch (`defaults` absent)
   * carries the caller's headers that are not about one request, and its own on top.
   */
  async function exchange(
    request: ODataRequest,
    use: SessionUse,
    defaults: Record<string, string> | undefined,
    init: ODataSendInit,
  ): Promise<Exchange> {
    const host = await hostHeaders(request);
    const body = encodeBody(request.body);
    const headers = defaults
      ? mergeHeaders(
          defaults,
          body?.json ? { "Content-Type": jsonType } : undefined,
          host,
          request.headers,
          init.headers,
        )
      : mergeHeaders(sessionHeaders(host), sessionHeaders(init.headers), request.headers);
    const tunnel = tunnelMerge && request.method === "MERGE";
    if (tunnel) setHeader(headers, "X-HTTP-Method", "MERGE");
    const target = requestLine(tunnel ? "POST" : request.method, url(request), headers);
    if (use.cookies) {
      const cookies = cookieHeader(use.session, scope, getHeader(headers, "cookie"));
      if (cookies !== undefined) setHeader(headers, "Cookie", cookies);
    }

    const fetchInit: RequestInit = { method: target.method, headers: toHeaderRecord(headers) };
    if (body) fetchInit.body = body.text;
    if (options.credentials) fetchInit.credentials = options.credentials;
    if (init.signal) fetchInit.signal = init.signal;
    // `fetch` would follow a redirect of a write as a `GET`, whose answer then reads as the
    // write's own: an unsafe request is never sent on to another address (`redirected`).
    const unsafe = !SAFE_METHODS.has(target.method);
    if (unsafe) fetchInit.redirect = "manual";

    try {
      const response = await (options.fetch ?? globalThis.fetch)(target.url, fetchInit);
      const responseHeaders = readResponseHeaders(response.headers);
      if (use.cookies) captureCookies(use.session, scope, response.headers);
      else if ("set-cookie" in responseHeaders) use.cookieDropped = true;
      const answer: Exchange = {
        request: target,
        accept: getHeader(headers, "accept"),
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
        text: await response.text(),
      };
      // A browser hides a redirect it does not follow: `opaqueredirect`, status `0`.
      const redirect =
        response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400);
      if (unsafe && redirect) throw redirected(answer);
      return answer;
    } catch (cause) {
      throw failure(cause, init.signal, target);
    }
  }

  async function fetchToken(
    use: SessionUse,
    callHeaders: Record<string, string> | undefined,
  ): Promise<string | undefined> {
    const { session } = use;
    const fetchedAt = Date.now();
    // As the prototype does it: nothing but the token request and the caller's credentials. The
    // caller's signal stays out, since other calls may be waiting for the same fetch.
    const answer = await exchange(
      { method: "HEAD", path: "", headers: { "X-CSRF-Token": "fetch" } },
      use,
      undefined,
      { headers: callHeaders },
    );
    const header = answer.headers["x-csrf-token"];
    const token = header && !/^(?:required|fetch)$/i.test(header) ? header : undefined;
    // A service that answers without a token (generic OData) is not asked again before the TTL
    // passes, one without a token endpoint not for ten minutes. Another failed fetch is not
    // remembered: the next write tries again.
    if (token) session.csrf[root] = { token, fetchedAt };
    else if (isOk(answer.status)) session.csrf[root] = { fetchedAt };
    else if (NO_ENDPOINT.has(answer.status)) withoutTokenSince = fetchedAt;
    return token;
  }

  /**
   * The token to send with an unsafe request. `rejected` names a token the service has just
   * refused: it is dropped, unless another call has replaced it already.
   *
   * A session stands for one end user, so calls of one session share its token, cached or being
   * fetched, whatever headers each of them carries; a shared fetch goes out with the headers of
   * the call that started it.
   */
  async function csrfToken(
    use: SessionUse,
    init: ODataSendInit,
    rejected?: { token: string | undefined },
  ): Promise<string | undefined> {
    const { signal } = init;
    const { session } = use;
    if (signal?.aborted) throw failure(signal.reason, signal, tokenRequest);
    if (rejected && session.csrf[root]?.token === rejected.token) delete session.csrf[root];
    // A write sent without a token and refused for want of one: the service has a token after all.
    if (rejected && rejected.token === undefined) withoutTokenSince = undefined;
    const state = session.csrf[root];
    if (state && Date.now() - state.fetchedAt < csrfTtl) return state.token;
    if (withoutTokenSince !== undefined && Date.now() - withoutTokenSince < NO_ENDPOINT_FOR) {
      return undefined;
    }
    let pending = tokenFetches.get(session);
    const forget = (fetching: typeof pending): void => {
      if (tokenFetches.get(session) === fetching) tokenFetches.delete(session);
    };
    if (!pending) {
      const fetching = fetchToken(use, init.headers).finally(() => forget(fetching));
      pending = fetching;
      tokenFetches.set(session, pending);
    }
    // A write that gave up waiting may have waited for a connection that hangs: the next one
    // starts a fetch of its own.
    return waitFor(pending, signal, tokenRequest, () => forget(pending));
  }

  /** Sends a request with the given protocol defaults, handling the CSRF token for a write. */
  async function perform(
    request: ODataRequest,
    init: ODataSendInit,
    protocolDefaults: Record<string, string>,
  ): Promise<ODataResponse> {
    const use = sessionFor(init);
    const guarded = csrfEnabled && !SAFE_METHODS.has(request.method);
    const attempt = (token: string | undefined): Promise<Exchange> =>
      exchange(
        request,
        use,
        token === undefined ? protocolDefaults : { ...protocolDefaults, "X-CSRF-Token": token },
        init,
      );
    let token = guarded ? await csrfToken(use, init) : undefined;
    let answer = await attempt(token);
    if (guarded && demandsToken(answer)) {
      token = await csrfToken(use, init, { token });
      answer = await attempt(token);
      if (demandsToken(answer)) throw httpError("csrf", answer, use.cookieDropped);
    }
    return toResponse(answer);
  }

  function send(request: ODataRequest, init: ODataSendInit = {}): Promise<ODataResponse> {
    // A call queued in a batch: its batch decides where the request goes.
    const queued = (init as BatchSendInit)[BATCH_SLOT];
    return queued ? queued(request, init) : perform(request, init, sendDefaults);
  }

  async function fetchMetadata(init?: ODataSendInit, language?: string): Promise<string> {
    const request: ODataRequest = { method: "GET", path: "$metadata" };
    let readInit = init ?? {};
    if (language) {
      // Asked for both ways: SAP reads `sap-language`, every other service `Accept-Language`.
      request.query = [["sap-language", language]];
      readInit = { ...readInit, headers: { ...readInit.headers, "Accept-Language": language } };
    }
    const response = await perform(request, readInit, { Accept: "application/xml" });
    if (typeof response.body === "string" && response.body.trimStart().startsWith("<")) {
      return response.body;
    }
    throw new ODataError({
      kind: "unexpected-content",
      message: "Expected an XML $metadata document",
      status: response.status,
      request: { method: "GET", url: url(request) },
      body: response.body,
      headers: response.headers,
    });
  }

  const batchTransport = {
    version,
    root,
    jsonType,
    maxParts,
    url,
    perform: (request: ODataRequest, init: ODataSendInit) => perform(request, init, sendDefaults),
  };
  const session = options.session ? { session: options.session } : {};
  return {
    root,
    version,
    dialect,
    ...session,
    csrf: csrfEnabled,
    headersPerCall: perCallHeaders,
    send,
    fetchMetadata,
    url,
    sendBatch: (items: ODataBatchItem[], init?: ODataSendInit) =>
      sendBatch(batchTransport, items, init),
  };
}

function demandsToken(answer: Exchange): boolean {
  return answer.status === 403 && /^\s*required\s*$/i.test(answer.headers["x-csrf-token"] ?? "");
}

/**
 * Awaits a promise shared with other callers, giving up when this caller's signal aborts
 * (`gaveUp` is told).
 */
export function waitFor<T>(
  shared: Promise<T>,
  signal: AbortSignal | undefined,
  request: ODataRequestLine,
  gaveUp?: () => void,
): Promise<T> {
  if (!signal) return shared;
  return new Promise<T>((resolve, reject) => {
    // The fetch goes on for the other callers; only this one stops waiting.
    const onAbort = (): void => {
      gaveUp?.();
      reject(failure(signal.reason, signal, request));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    shared.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
