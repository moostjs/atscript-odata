import type { ODataVersion } from "../edm/version";
import type { ODataDialect, ODataRequest, ODataResponse } from "../protocol";
import type { ODataBatchItem, ODataBatchOutcome } from "./batch";
import type { ODataSession } from "./session";

/** The part of `fetch` the transport uses: always called with a URL string and an init object. */
export type ODataFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Headers for one outgoing HTTP call. Called for every call the transport makes, the CSRF token
 * fetch included, which makes it a place for authentication: on a server it returns the current
 * end user's `Authorization` or cookies. An error it throws reaches the caller unchanged. Of what
 * it returns for a token fetch, headers that describe a request (`Accept`, `If-Match`, …) are
 * dropped, as for {@link ODataSendInit.headers}.
 */
export type ODataHeadersHook = (
  request: ODataRequest,
) => Record<string, string> | Promise<Record<string, string>>;

export interface ODataTransportOptions {
  /**
   * Service root, absolute (`https://host/sap/opu/odata/sap/ZSRV`) or root-relative
   * (`/sap/opu/odata/sap/ZSRV`). A trailing slash is tolerated; a query string is refused, its
   * options go into {@link query}.
   */
  baseUrl: string;
  /**
   * Protocol version of the service. Leave it out while it is not known yet (before `$metadata`
   * has been read): requests then carry no version headers and ask for plain `application/json`.
   */
  version?: ODataVersion;
  dialect: ODataDialect;
  /** Defaults to `globalThis.fetch`, looked up at call time. */
  fetch?: ODataFetch;
  /** Static headers, or a hook called for every outgoing HTTP call. */
  headers?: Record<string, string> | ODataHeadersHook;
  /** Passed to `fetch`; relevant in browsers only. */
  credentials?: RequestCredentials;
  /**
   * CSRF token handling for unsafe methods. On by default; `ttl` is how long a fetched token is
   * reused, in milliseconds (default {@link DEFAULT_CSRF_TTL}). A service that answers the token
   * fetch without a token is not asked again for `ttl`; one that answers it `404`, `405` or `501`
   * (it has no token endpoint) not for ten minutes, unless a write is refused for want of a token
   * (`403` with `x-csrf-token: Required`), which fetches one at once.
   */
  csrf?: boolean | { ttl?: number };
  /**
   * Session used when a call names none.
   *
   * Without any session the transport keeps private state that is safe to share between
   * callers, and no more:
   * - cookies are neither stored nor sent. In Node, a service that binds its CSRF token to a
   *   session cookie (SAP does) then refuses writes: supply a session. A browser is not
   *   affected, its own cookie jar does the work.
   * - with static `headers`, the CSRF token is cached for all calls, since they all carry the
   *   same credentials. With a `headers` function, or for a call that passes headers of its own
   *   that reach the token fetch (see {@link ODataSendInit.headers}), either of which may differ
   *   per end user, nothing is kept between calls: every write fetches its own token.
   *
   * Supply a session here when all calls of the transport act for one user (a browser app, a
   * server with one technical user). A server acting for several end users passes one session
   * per end user with every call instead.
   */
  session?: ODataSession;
  /**
   * Query options appended to every call, the CSRF fetch and `$metadata` included (`sap-client`,
   * `sap-language`). An option the request itself carries is not repeated.
   */
  query?: Record<string, string> | [name: string, value: string][];
  /**
   * How a `MERGE` request (OData v2 partial update) is sent: `verb` uses the HTTP method `MERGE`
   * as the OData 2.0 specification defines it; `tunnel` sends `POST` with `X-HTTP-Method: MERGE`,
   * for proxies and firewalls that refuse the non-standard verb. Default `verb`.
   */
  merge?: "verb" | "tunnel";
  /**
   * `$batch` settings. `maxParts`: how many requests one `$batch` carries at most (default
   * {@link DEFAULT_BATCH_PARTS}); more go out as further batches, one after the other, and a
   * changeset is never split.
   */
  batch?: { maxParts?: number };
}

export interface ODataSendInit {
  /**
   * State of the end user this call is made for: cookies are stored in it and sent from it, and
   * its CSRF token is reused. Defaults to the session of the transport options.
   */
  session?: ODataSession;
  signal?: AbortSignal;
  /**
   * Headers for this call; they win over every other source. This is where a server puts the end
   * user's credentials when it has them per call.
   *
   * A CSRF token fetch made for the call (also the one before a retry) carries them too, like the
   * headers of the `headers` option, minus those that describe the request itself: `Accept`,
   * `Content-*`, `If-*`, `X-HTTP-Method`, `X-CSRF-Token`, `Prefer`, `Range` and the OData version
   * headers. Headers of the request object never go to a token fetch.
   *
   * Calls of one session share its token, and a token fetch already under way, whatever headers
   * they carry: a session stands for one end user. Pass credentials of different users with
   * different sessions. Without a session, a call that brings such headers shares nothing: its
   * write fetches a token of its own.
   */
  headers?: Record<string, string>;
}

export interface ODataTransport {
  /** The service root requests are built on, without a trailing slash. */
  readonly root: string;
  /** The protocol version the transport was created for, if any. */
  readonly version: ODataVersion | undefined;
  readonly dialect: ODataDialect;
  /**
   * The session of the transport options: the one a call that names none uses. Absent when there
   * is none (or the transport does not say).
   */
  readonly session?: ODataSession;
  /**
   * Whether unsafe methods fetch and send a CSRF token (the `csrf` option). A transport that does
   * not say is taken to send one.
   */
  readonly csrf?: boolean;
  /**
   * Whether the `headers` option is a function, so the calls may act for different end users.
   * Absent on a transport that does not say.
   */
  readonly headersPerCall?: boolean;
  /**
   * Sends a request and resolves with the response of a `2xx` answer. Everything else rejects
   * with an `ODataError`. The messages of a `sap-message` (v2) or `sap-messages` (v4) response
   * header are returned as `messages`: the leading message first, then its details.
   *
   * A `GET` or `HEAD` follows redirects; an unsafe request (any other method) never does: a
   * redirect answering it rejects with kind `unexpected-content`, status `3xx` (`0` in a browser,
   * which hides the redirect).
   */
  send(request: ODataRequest, init?: ODataSendInit): Promise<ODataResponse>;
  /**
   * Reads `$metadata` and resolves with the XML text. The request carries no version headers,
   * whatever the transport was created for: the document is what tells the version. With a
   * `language` it asks for the document in it, as the query option `sap-language` (over one of
   * the `query` option) and as `Accept-Language` (over one of the headers).
   */
  fetchMetadata(init?: ODataSendInit, language?: string): Promise<string>;
  /**
   * Sends requests as one OData `$batch` (multipart/mixed, v2 and v4) and resolves one array of
   * outcomes per item, in order: each the response `send` would resolve with, or the error it
   * would reject with, judged by the same rules (statuses, `sap-message`, ETags, `412`).
   *
   * - The `$batch` request is a write: it fetches the CSRF token and retries once on `403` +
   *   `x-csrf-token: Required`, as `send` does. `init` (session, credentials, signal) is that
   *   request's, except an `Accept`, `Content-Type` or `Prefer` of its headers, which the
   *   `$batch` request sets itself; of its headers only `Accept-Language` is repeated on every
   *   part.
   * - The parts' request lines are relative to the service root and carry the static `query`.
   *   v4 numbers the requests of every changeset with a Content-ID and asks the service to go on
   *   past a failure (`Prefer: odata.continue-on-error`); v2 sends no Content-ID and matches the
   *   answers by position. The Content-IDs are the transport's, numbered per `$batch`: a request
   *   cannot refer to another by Content-ID (`$1`).
   * - A changeset the service refused as a whole gives its error to every request in it, with
   *   `changeset` set (on v4 each request's `details` are its own messages).
   * - Requests a v4 service left unanswered in a complete answer are sent again in a further
   *   `$batch`. An answer that ends early on v2, or is cut off, sends nothing again: its
   *   unanswered requests get an `unexpected-content` error, as they may have run. More than
   *   `batch.maxParts` requests go out as several batches in a row.
   * - Rejects when the `$batch` request fails as a whole before any request has an answer; a
   *   service without a batch endpoint (`404`, `405`, `501`) gives `hint: "batch-unsupported"`.
   *   A later batch of the same call that fails gives its error to every request not answered
   *   yet (a failure that is no `ODataError` wrapped in one, kind `network`).
   */
  sendBatch(items: ODataBatchItem[], init?: ODataSendInit): Promise<ODataBatchOutcome[][]>;
  /** The URL `send` would call for the request. */
  url(request: ODataRequest): string;
}

/**
 * How long a CSRF token is reused before a new one is fetched: 15 minutes, below the session
 * timeouts of common services. A token the service dropped earlier is refused and fetched anew.
 */
export const DEFAULT_CSRF_TTL = 15 * 60 * 1000;

/**
 * @internal The answers of a service that has no endpoint for a request: `404`, `405`, `501`. A
 * `$batch` so answered has no batch endpoint (`hint: "batch-unsupported"`), a CSRF token fetch so
 * answered no token endpoint.
 */
export const NO_ENDPOINT: ReadonlySet<number> = new Set([404, 405, 501]);

/**
 * @internal How long a service that answered as having no endpoint (`$batch`, the CSRF token
 * fetch) is taken at its word: ten minutes, then it is asked again. One passing `404` turns
 * nothing off for good.
 */
export const NO_ENDPOINT_FOR = 10 * 60 * 1000;

/**
 * Where a request of a call queued in an `ODataBatch` goes: the batch's queue for its first
 * request, alone for what follows.
 *
 * @internal Set by `ODataBatch` on the `init` it calls the service with, under {@link BATCH_SLOT};
 * `send` hands the request to it instead of sending it.
 */
export type BatchSlot = ((request: ODataRequest, init: ODataSendInit) => Promise<ODataResponse>) & {
  /**
   * Runs a call that never joins the batch (a draft write, whose steps depend on each other's
   * answers) once the batch has been answered, with the `init` of the `$batch` request (session,
   * headers, signal). The calls of one batch run so one after the other, in call order.
   */
  alone?: <T>(run: (init: ODataSendInit) => Promise<T>) => Promise<T>;
  /**
   * The options of a request that follows the queued one (a paging link), sent on its own once the
   * batch has been answered: those of the `$batch` request, with the call's own signal.
   */
  followUp?: (init: ODataSendInit) => ODataSendInit;
};

/**
 * @internal The key of the {@link BatchSlot} on a queued call's `init`: a symbol, so no option of
 * a caller's can collide with it, and spreads of the `init` keep it.
 */
export const BATCH_SLOT: unique symbol = Symbol("batch slot");

/** @internal {@link ODataSendInit} with the hidden {@link BatchSlot} of a queued call. */
export interface BatchSendInit extends ODataSendInit {
  [BATCH_SLOT]?: BatchSlot;
}
