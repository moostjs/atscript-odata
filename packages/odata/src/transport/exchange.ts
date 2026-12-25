import type { ODataResponse } from "../protocol";
import {
  isHtml,
  isODataErrorBody,
  ODataError,
  parseErrorBody,
  parseSapMessages,
  type ODataErrorHint,
  type ODataRequestLine,
} from "./errors";
import { isJsonType } from "./headers";

/** One HTTP call as it came back, before it is judged a success or a failure. */
export interface Exchange {
  request: ODataRequestLine;
  /** The `Accept` header that was sent. */
  accept: string | undefined;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  text: string;
}

const NO_CONTENT = new Set([204, 205, 304]);

export function isOk(status: number): boolean {
  return status >= 200 && status < 300;
}

/**
 * A request body as sent, alone or as a `$batch` part: a string as it is, any other value as JSON
 * (`json`, declared with the transport's JSON media type). None for `undefined` or `null`.
 */
export function encodeBody(body: unknown): { text: string; json: boolean } | undefined {
  if (body === undefined || body === null) return undefined;
  return typeof body === "string"
    ? { text: body, json: false }
    : { text: JSON.stringify(body), json: true };
}

/** The response of a `2xx` answer; any other answer is thrown as an `ODataError`. */
export function toResponse(answer: Exchange): ODataResponse {
  if (!isOk(answer.status)) throw httpError("http", answer);
  const contentType = answer.headers["content-type"];
  const response: ODataResponse = {
    status: answer.status,
    headers: answer.headers,
    body: undefined,
  };
  const messages = parseSapMessages(answer.headers);
  if (messages) response.messages = messages;
  if (NO_CONTENT.has(answer.status) || answer.text === "") return response;

  if (isJsonType(contentType)) {
    try {
      response.body = JSON.parse(answer.text);
    } catch (cause) {
      throw unexpected(answer, "The response is declared as JSON but cannot be parsed", { cause });
    }
    return response;
  }
  // HTML is never an OData payload: with a 2xx status it is a login or single-sign-on page that a
  // redirect led to. Only a caller that asked for HTML (or for anything) gets it as a result.
  if (isHtml(answer.text, contentType) && !/html|\*\/\*/i.test(answer.accept ?? "")) {
    const title = parseErrorBody(answer.text, "text/html").message;
    throw unexpected(
      answer,
      `Expected ${answer.accept || "an OData response"} but received an HTML page` +
        `${title ? ` ("${title}")` : ""}; the service may require a login`,
    );
  }
  response.body = answer.text;
  return response;
}

/**
 * The error of an unsafe request (a write, a `$batch`) the service answered with a redirect, which
 * is not followed: `fetch` would repeat it as a `GET` at the new address and take that answer for
 * the write's. Status `3xx`, or `0` where a browser hides the redirect (`opaqueredirect`).
 */
export function redirected(answer: Exchange): ODataError {
  const location = answer.headers.location;
  return unexpected(
    answer,
    `The service answered the ${answer.request.method} with a redirect` +
      `${location ? ` to ${location}` : ""}, which is not followed for an unsafe request or a ` +
      "$batch: nothing it carried is known to have been applied; the service may require a login",
    { hint: "redirected" },
  );
}

function unexpected(
  answer: Exchange,
  message: string,
  extra: { cause?: unknown; hint?: ODataErrorHint } = {},
): ODataError {
  return new ODataError({
    kind: "unexpected-content",
    message,
    status: answer.status,
    request: answer.request,
    body: answer.text,
    headers: answer.headers,
    ...extra,
  });
}

const SESSION_REQUIRED =
  "The service binds its CSRF token to a session cookie, and the cookie it sent was not kept " +
  "because the call ran without a session. With createODataSpace: leave its `sessions` option on " +
  "and give the credentials in `init` or `headers`, a session is then kept for each of them. " +
  "With the engine alone: pass a session in the transport options or with the call " +
  "(createSession(); one per credential on a server).";

/**
 * What a `405` or `501` says of the request where the service gives no words of its own (no OData
 * error, or one without a text). Both hosts pass the message on to the caller, whom a page or text
 * of the web server tells no more, or something internal; it stays in the error's `body`.
 * `undefined` for any other status.
 */
function refusalText({ status, request: { method } }: Exchange): string | undefined {
  if (status === 405) return `The service does not allow ${method} on this resource (HTTP 405)`;
  if (status === 501) return `The service does not implement this ${method} request (HTTP 501)`;
  return undefined;
}

export function httpError(
  kind: "http" | "csrf",
  answer: Exchange,
  sessionRequired = false,
): ODataError {
  const contentType = answer.headers["content-type"];
  let body: unknown = answer.text === "" ? undefined : answer.text;
  if (body !== undefined && isJsonType(contentType)) {
    try {
      body = JSON.parse(answer.text);
    } catch {
      // Left as text: an error body is reported, never a reason to fail differently.
    }
  }
  const parsed = parseErrorBody(body, contentType);
  const fallback =
    kind === "csrf"
      ? "CSRF token validation failed"
      : `HTTP ${answer.status}${answer.statusText ? ` ${answer.statusText}` : ""}`;
  const refusal = kind === "http" ? refusalText(answer) : undefined;
  const said = refusal === undefined || isODataErrorBody(body) ? parsed.message : undefined;
  const message = said ?? refusal ?? fallback;
  return new ODataError({
    kind,
    message: sessionRequired ? `${message.replace(/[.\s]+$/, "")}. ${SESSION_REQUIRED}` : message,
    hint: sessionRequired ? "session-required" : undefined,
    status: answer.status,
    request: answer.request,
    code: parsed.code,
    target: parsed.target,
    severity: parsed.severity,
    details: parsed.details,
    ...(parsed.contentId === undefined ? {} : { contentId: parsed.contentId }),
    body,
    headers: answer.headers,
  });
}

/**
 * Wraps what `fetch` or reading the body threw.
 *
 * @internal Also `ODataBatch` and the draft writes, for a queued call whose signal aborts.
 */
export function failure(
  cause: unknown,
  signal: AbortSignal | undefined,
  request: ODataRequestLine,
): ODataError {
  if (cause instanceof ODataError) return cause;
  const name = cause instanceof Error ? cause.name : "";
  const reason = cause instanceof Error ? cause.message : String(cause);
  if (signal?.aborted || name === "AbortError" || name === "TimeoutError") {
    const timedOut = name === "TimeoutError";
    return new ODataError({
      kind: "aborted",
      message: timedOut ? "The request timed out" : "The request was aborted",
      status: 0,
      request,
      cause,
    });
  }
  // Node reports the reason (ECONNREFUSED, ENOTFOUND) one level down.
  const inner =
    cause instanceof Error ? (cause.cause as { code?: unknown } | undefined) : undefined;
  const code = typeof inner?.code === "string" ? ` (${inner.code})` : "";
  return new ODataError({
    kind: "network",
    message: `Network error: ${reason}${code}`,
    status: 0,
    request,
    cause,
  });
}
