import type { ODataVersion } from "../edm/version";
import type { ODataRequest, ODataResponse } from "../protocol";
import { isODataError, ODataError, type ODataErrorInit } from "./errors";
import { encodeBody, type Exchange, httpError, isOk, toResponse } from "./exchange";
import {
  getHeader,
  type HeaderMap,
  mediaType,
  mergeHeaders,
  requestLine,
  setHeader,
  withoutHeaders,
} from "./headers";
import { NO_ENDPOINT, type ODataSendInit } from "./types";

/**
 * One entry of a `$batch`: a request of its own, or a changeset, whose requests the service
 * applies all or nothing.
 */
export type ODataBatchItem = { request: ODataRequest } | { changeset: ODataRequest[] };

/**
 * What one request of a `$batch` came to: the response `send` would resolve with, or the error it
 * would reject with.
 */
export type ODataBatchOutcome =
  | { ok: true; response: ODataResponse }
  | { ok: false; error: ODataError };

/** How many requests one `$batch` carries at most, unless the transport options say otherwise. */
export const DEFAULT_BATCH_PARTS = 100;

/** What `sendBatch` needs of the transport it belongs to. */
export interface BatchTransport {
  version: ODataVersion | undefined;
  root: string;
  /** The media type single calls ask for and declare their JSON bodies in. */
  jsonType: string;
  maxParts: number;
  url(request: ODataRequest): string;
  /** Sends a request as `send` does: protocol defaults, CSRF token, session, the HTML check. */
  perform(request: ODataRequest, init: ODataSendInit): Promise<ODataResponse>;
}

const CRLF = "\r\n";
const PART_HEAD = `Content-Type: application/http${CRLF}Content-Transfer-Encoding: binary${CRLF}`;
/** Headers that belong to the `$batch` request itself, never to a part. */
const OUTER_ONLY = /^(?:cookie|authorization|x-csrf-token)$/i;
/** Headers of the caller that would turn the `$batch` request into something else. */
const BATCH_OWN = /^(?:accept|content-type|prefer)$/i;

/** A request of a `$batch` as it is written into the body. */
interface PlannedRequest {
  method: string;
  /** The request line's target: the URL relative to the service root. */
  target: string;
  /** The URL a single call would go to, for errors. */
  url: string;
  /** The headers of the part, `Content-Length` included. */
  headers: HeaderMap;
  /** The body as written; `""` without one. */
  payload: string;
  accept: string | undefined;
  /** v4: the Content-ID of a changeset part. */
  contentId?: string;
}

type PlannedItem =
  | { kind: "request"; planned: PlannedRequest }
  | { kind: "changeset"; planned: PlannedRequest[] };

/**
 * Sends `items` as one `$batch`, or as several in a row when they hold more than
 * `transport.maxParts` requests (a changeset is never split). Resolves one array of outcomes per
 * item, in request order.
 *
 * Items a v4 service left unanswered in a complete answer (it stopped at a failure although asked
 * to continue) are sent again in the next `$batch`: such requests were not processed. An answer
 * that ends early on v2, or that is cut off before its close delimiter, sends nothing again: its
 * unanswered items get an `unexpected-content` error, since they may have run.
 *
 * Content-IDs are the transport's own, numbered per `$batch`: a request cannot refer to another
 * one by Content-ID (`$1`).
 *
 * Rejects only when no item has an answer yet: the `$batch` request failed as a whole (network,
 * `401`, a `400` for a malformed body, a refused CSRF token after the retry) or its answer cannot
 * be read. A later `$batch` of the same `sendBatch` call that fails so gives its error to every
 * item not answered yet, sent or not; a failure that is no `ODataError` (a `headers` hook that
 * threw) is wrapped in one, kind `network`, with the original as its `cause`.
 */
export async function sendBatch(
  transport: BatchTransport,
  items: ODataBatchItem[],
  init: ODataSendInit = {},
): Promise<ODataBatchOutcome[][]> {
  const outcomes: ODataBatchOutcome[][] = items.map(() => []);
  let pending = items.flatMap((item, index) => (requestsOf(item).length > 0 ? [index] : []));
  let answered = false;
  while (pending.length > 0) {
    const round = takeRound(items, pending, transport.maxParts);
    let answers: (ODataBatchOutcome[] | undefined)[];
    try {
      answers = await sendRound(
        transport,
        round.map((index) => items[index]!),
        init,
      );
    } catch (error) {
      if (!answered) throw error;
      const failed: ODataBatchOutcome = { ok: false, error: asODataError(transport, error) };
      for (const index of pending) outcomes[index] = requestsOf(items[index]!).map(() => failed);
      break;
    }
    answered = true;
    const unanswered: number[] = [];
    round.forEach((index, position) => {
      const answer = answers[position];
      if (answer) outcomes[index] = answer;
      else unanswered.push(index);
    });
    pending = [...unanswered, ...pending.slice(round.length)];
  }
  return outcomes;
}

function requestsOf(item: ODataBatchItem): ODataRequest[] {
  return "changeset" in item ? item.changeset : [item.request];
}

/** The leading items of `pending` that fit into one `$batch`: at least one. */
function takeRound(items: ODataBatchItem[], pending: number[], maxParts: number): number[] {
  const round: number[] = [];
  let parts = 0;
  for (const index of pending) {
    const size = requestsOf(items[index]!).length;
    if (round.length > 0 && parts + size > maxParts) break;
    round.push(index);
    parts += size;
  }
  return round;
}

/**
 * One `$batch` request. Resolves an answer per item, `undefined` for an item the service left
 * unanswered; throws when the batch failed as a whole or answered nothing readable.
 */
async function sendRound(
  transport: BatchTransport,
  items: ODataBatchItem[],
  init: ODataSendInit,
): Promise<(ODataBatchOutcome[] | undefined)[]> {
  const { version } = transport;
  const planned = plan(transport, items, init);
  const outer: ODataSendInit = { ...init, headers: withoutHeaders(init.headers, BATCH_OWN) };
  const boundary = `batch_${randomId()}`;
  const headers: Record<string, string> = {
    "Content-Type": `multipart/mixed; boundary=${boundary}`,
    Accept: "multipart/mixed",
  };
  if (version === "v4") headers.Prefer = "odata.continue-on-error";
  const request: ODataRequest = {
    method: "POST",
    path: "$batch",
    headers,
    body: writeBody(planned, boundary),
  };

  let response: ODataResponse;
  try {
    response = await transport.perform(request, outer);
  } catch (error) {
    if (isODataError(error) && error.kind === "http" && NO_ENDPOINT.has(error.status)) {
      throw copyError(error, { hint: "batch-unsupported", cause: error });
    }
    throw error;
  }

  const answer = readMultipart(response.body, response.headers["content-type"]);
  if (!answer || answer.parts.length === 0) {
    throw new ODataError({
      kind: "unexpected-content",
      message: answer
        ? "The $batch answer holds no part"
        : "Expected a multipart/mixed answer to the $batch request",
      status: response.status,
      request: { method: "POST", url: transport.url(request) },
      body: response.body,
      headers: response.headers,
    });
  }
  // Only a v4 service stops at a failure, and only a complete answer says it stopped there.
  const resend = version === "v4" && answer.closed;
  return planned.map((item, position) => {
    const part = answer.parts[position];
    if (part) {
      return item.kind === "request"
        ? [answerOf(part, item.planned)]
        : changesetAnswer(part, item.planned);
    }
    if (resend) return undefined;
    const requests = item.kind === "request" ? [item.planned] : item.planned;
    return requests.map((request) => ({
      ok: false,
      error: unreadable(
        request,
        "The $batch answer ends before the part for this request: the service may have run it",
      ),
    }));
  });
}

// ---------------------------------------------------------------------------------------------
// Request body

function plan(
  transport: BatchTransport,
  items: ODataBatchItem[],
  init: ODataSendInit,
): PlannedItem[] {
  const prefix = `${transport.root}/`;
  const language = acceptLanguage(init.headers);
  let contentId = 0;
  const planOne = (request: ODataRequest, inChangeset: boolean): PlannedRequest => {
    const url = transport.url(request);
    const body = encodeBody(request.body);
    const headers = partHeaders(transport.jsonType, request, language, body?.json === true);
    const accept = getHeader(headers, "accept");
    // The specification and SAP Gateway count bytes; a string's length counts UTF-16 units.
    if (body) setHeader(headers, "Content-Length", String(utf8Length(body.text)));
    const planned: PlannedRequest = {
      method: request.method,
      target: url.slice(prefix.length),
      url,
      headers,
      payload: body ? body.text : "",
      accept,
    };
    // v4.0 and RAP demand a Content-ID on every changeset part; v2 sends none, as notsapodata.
    if (inChangeset && transport.version === "v4") planned.contentId = String(++contentId);
    return planned;
  };
  return items.map((item) =>
    "changeset" in item
      ? { kind: "changeset", planned: item.changeset.map((request) => planOne(request, true)) }
      : { kind: "request", planned: planOne(item.request, false) },
  );
}

/**
 * The headers of a part: what a single call would send for itself (`Accept`, a JSON body's
 * `Content-Type`, the request's own headers) and the caller's `Accept-Language`. Never cookies,
 * credentials or the CSRF token: those go on the `$batch` request.
 */
function partHeaders(
  jsonType: string,
  request: ODataRequest,
  language: string | undefined,
  jsonBody: boolean,
): HeaderMap {
  return mergeHeaders(
    { Accept: jsonType },
    jsonBody ? { "Content-Type": jsonType } : undefined,
    language === undefined ? undefined : { "Accept-Language": language },
    withoutHeaders(request.headers, OUTER_ONLY),
  );
}

function acceptLanguage(headers: Record<string, string> | undefined): string | undefined {
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (/^accept-language$/i.test(name)) return value;
  }
  return undefined;
}

function writeBody(items: PlannedItem[], boundary: string): string {
  let body = "";
  for (const item of items) {
    body += `--${boundary}${CRLF}`;
    if (item.kind === "request") {
      body += `${PART_HEAD}${CRLF}${partText(item.planned)}`;
      continue;
    }
    const changeset = `changeset_${randomId()}`;
    body += `Content-Type: multipart/mixed; boundary=${changeset}${CRLF}${CRLF}`;
    for (const planned of item.planned) {
      body += `--${changeset}${CRLF}${PART_HEAD}`;
      if (planned.contentId !== undefined) body += `Content-ID: ${planned.contentId}${CRLF}`;
      body += `${CRLF}${partText(planned)}`;
    }
    body += `--${changeset}--${CRLF}${CRLF}`;
  }
  return `${body}--${boundary}--${CRLF}`;
}

/** The HTTP request of a part: request line, headers, an empty line, the body, a line end. */
function partText(planned: PlannedRequest): string {
  let text = `${planned.method} ${planned.target} HTTP/1.1${CRLF}`;
  for (const [name, value] of planned.headers.values()) text += `${name}: ${value}${CRLF}`;
  return `${text}${CRLF}${planned.payload}${CRLF}`;
}

const encoder = new TextEncoder();

function utf8Length(text: string): number {
  return encoder.encode(text).length;
}

function randomId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------------------------------------
// Answer

/** A part of a multipart answer: an HTTP response, or a changeset's nested multipart. */
type Part =
  | { kind: "http"; contentId?: string; answer?: HttpAnswer }
  | { kind: "multipart"; contentId?: string; parts: Part[] };

/** An HTTP response inside a part; absent from a part when it cannot be read. */
interface HttpAnswer {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  text: string;
}

/**
 * The parts of a multipart body, nested changesets read too, and whether it ended with its close
 * delimiter. `undefined` when the content type is no multipart type with a boundary, or the body
 * holds no delimiter of it.
 */
function readMultipart(
  body: unknown,
  contentType: string | undefined,
): { parts: Part[]; closed: boolean } | undefined {
  const boundary = boundaryOf(contentType);
  if (typeof body !== "string" || boundary === undefined) return undefined;
  const raw = splitParts(body, boundary);
  if (!raw) return undefined;
  return { parts: raw.parts.map(readPart), closed: raw.closed };
}

function boundaryOf(contentType: string | undefined): string | undefined {
  if (!mediaType(contentType).startsWith("multipart/")) return undefined;
  const match = /;\s*boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(contentType ?? "");
  return match ? (match[1] ?? match[2]) : undefined;
}

function readPart(text: string): Part {
  const { head, rest } = splitHead(text);
  const headers = readHeaders(head);
  const contentId = headers["content-id"];
  const nested = boundaryOf(headers["content-type"]);
  if (nested === undefined) return { kind: "http", contentId, answer: readHttp(rest) };
  return {
    kind: "multipart",
    contentId,
    parts: splitParts(rest, nested)?.parts.map(readPart) ?? [],
  };
}

/**
 * The texts between the delimiters of `boundary`: a delimiter starts a line, and the line end
 * before it belongs to it. Preamble and epilogue are dropped. A body cut off before its close
 * delimiter keeps the parts it has, and says so (`closed: false`).
 */
function splitParts(
  body: string,
  boundary: string,
): { parts: string[]; closed: boolean } | undefined {
  const delimiter = `--${boundary}`;
  let at = findDelimiter(body, delimiter, 0);
  if (at < 0) return undefined;
  const parts: string[] = [];
  let closed = false;
  while (at >= 0) {
    const after = at + delimiter.length;
    if (body.startsWith("--", after)) {
      closed = true;
      break;
    }
    const lineEnd = body.indexOf("\n", after);
    if (lineEnd < 0) break;
    const start = lineEnd + 1;
    const next = findDelimiter(body, delimiter, start);
    let end = next < 0 ? body.length : next;
    if (next >= 0) {
      if (body[end - 1] === "\n") end--;
      if (body[end - 1] === "\r") end--;
    }
    const text = body.slice(start, Math.max(start, end));
    if (next >= 0 || text.trim() !== "") parts.push(text);
    at = next;
  }
  return { parts, closed };
}

function findDelimiter(body: string, delimiter: string, from: number): number {
  for (let at = body.indexOf(delimiter, from); at >= 0; at = body.indexOf(delimiter, at + 1)) {
    if (at !== 0 && body[at - 1] !== "\n") continue;
    const next = body.slice(at + delimiter.length, at + delimiter.length + 2);
    // The delimiter, the close delimiter (`--`), or transport padding and the line end.
    if (next === "" || next === "--" || /^[ \t\r\n]/.test(next)) return at;
  }
  return -1;
}

/** Splits at the first empty line only: a body may hold empty lines of its own. */
function splitHead(text: string): { head: string; rest: string } {
  const leading = /^\r?\n/.exec(text);
  if (leading) return { head: "", rest: text.slice(leading[0].length) };
  const blank = /\r?\n\r?\n/.exec(text);
  if (!blank) return { head: text, rest: "" };
  return { head: text.slice(0, blank.index), rest: text.slice(blank.index + blank[0].length) };
}

/** Header lines by lower-case name, values trimmed; a repeated header is joined with `, `. */
function readHeaders(head: string): Record<string, string> {
  const headers: Record<string, string> = {};
  let last: string | undefined;
  for (const line of head.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && last !== undefined) {
      headers[last] = `${headers[last]} ${line.trim()}`.trim();
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    headers[name] = Object.hasOwn(headers, name) ? `${headers[name]}, ${value}` : value;
    last = name;
  }
  return headers;
}

function readHttp(text: string): HttpAnswer | undefined {
  const { head, rest } = splitHead(text);
  const [statusLine = "", ...lines] = head.split(/\r?\n/);
  const match = /^HTTP\/\d+(?:\.\d+)?\s+(\d{3})(?:\s+(.*))?$/i.exec(statusLine.trim());
  if (!match) return undefined;
  return {
    status: Number(match[1]),
    statusText: (match[2] ?? "").trim(),
    headers: readHeaders(lines.join("\n")),
    text: rest,
  };
}

/** The outcome of one request from the part that answers it. */
function answerOf(part: Part, planned: PlannedRequest): ODataBatchOutcome {
  if (part.kind !== "http" || !part.answer) {
    return {
      ok: false,
      error: unreadable(planned, "The $batch answer for this request cannot be read"),
    };
  }
  try {
    return { ok: true, response: toResponse(exchangeOf(part.answer, planned)) };
  } catch (error) {
    return { ok: false, error: error as ODataError };
  }
}

function exchangeOf(answer: HttpAnswer, planned: PlannedRequest): Exchange {
  return {
    request: requestLine(planned.method, planned.url, planned.headers),
    accept: planned.accept,
    status: answer.status,
    statusText: answer.statusText,
    headers: answer.headers,
    text: answer.text,
  };
}

/**
 * The outcomes of a changeset. A successful one answers with a nested multipart, a part per
 * request: matched by Content-ID on v4, which sent them (the service may answer in any order), by
 * position otherwise. A failed one answers with a single error part, which becomes the error of
 * every request in it.
 */
function changesetAnswer(part: Part, planned: PlannedRequest[]): ODataBatchOutcome[] {
  if (part.kind === "multipart") {
    const byId =
      planned[0]!.contentId !== undefined &&
      part.parts.every((inner) => inner.contentId !== undefined);
    return planned.map((request, position) => {
      const inner = byId
        ? part.parts.find((candidate) => candidate.contentId === request.contentId)
        : part.parts[position];
      return inner
        ? answerOf(inner, request)
        : {
            ok: false,
            error: unreadable(
              request,
              "The $batch answer has no part for this request of its changeset",
            ),
          };
    });
  }
  const answer = part.answer;
  if (answer && isOk(answer.status) && planned.length === 1) return [answerOf(part, planned[0]!)];
  if (!answer || isOk(answer.status)) {
    return planned.map((request) => ({
      ok: false,
      error: unreadable(request, "The $batch answer for this changeset cannot be read"),
    }));
  }
  const failure = httpError("http", exchangeOf(answer, planned[0]!));
  const size = planned.length;
  return planned.map((request) => {
    const { contentId } = request;
    const changes: Partial<ODataErrorInit> = {
      request: requestLine(request.method, request.url, request.headers),
      changeset: contentId === undefined ? { size } : { size, contentId },
    };
    // v4: the messages that name another request of the changeset are that request's.
    if (contentId !== undefined) {
      changes.details = failure.details.filter(
        (detail) => detail.contentId === undefined || detail.contentId === contentId,
      );
    }
    return { ok: false, error: copyError(failure, changes) };
  });
}

function unreadable(planned: PlannedRequest, message: string): ODataError {
  return new ODataError({
    kind: "unexpected-content",
    message,
    status: 0,
    request: { method: planned.method, url: planned.url },
  });
}

/** A failure of a later `$batch` as the error of the items it leaves without an answer. */
function asODataError(transport: BatchTransport, error: unknown): ODataError {
  if (isODataError(error)) return error;
  return new ODataError({
    kind: "network",
    message: `The $batch request could not be sent: ${error instanceof Error ? error.message : String(error)}`,
    status: 0,
    request: { method: "POST", url: transport.url({ method: "POST", path: "$batch" }) },
    cause: error,
  });
}

/**
 * The error with some of its fields changed.
 *
 * @internal Also the operation runner, for the one error of a changeset, and the draft writes, for
 * the retargeted messages of an activation.
 */
export function copyError(error: ODataError, changes: Partial<ODataErrorInit>): ODataError {
  return new ODataError({
    kind: error.kind,
    message: error.message,
    status: error.status,
    request: error.request,
    code: error.code,
    target: error.target,
    severity: error.severity,
    details: error.details,
    body: error.body,
    headers: error.headers,
    hint: error.hint,
    changeset: error.changeset,
    contentId: error.contentId,
    cause: error.cause,
    ...changes,
  });
}
