import { isObject } from "../edm/names";
import type { ODataMessage } from "../protocol";
import { isHtmlType, isXmlType } from "./headers";

/**
 * - `http`: the service answered with a status outside `2xx`
 * - `csrf`: the service still demanded a CSRF token after a fresh one was fetched and sent
 * - `unexpected-content`: a `2xx` answer that is not what was asked for, typically the HTML of a
 *   login or single-sign-on page; a redirect (`3xx`, status `0` in a browser) answering an unsafe
 *   request (a write, a `$batch`), which is never followed (`hint: "redirected"`); a part of a
 *   `$batch` answer that cannot be read
 * - `network`: no answer (connection, DNS, CORS, TLS)
 * - `aborted`: the caller's signal aborted the call, or it timed out
 */
export type ODataErrorKind = "http" | "network" | "aborted" | "unexpected-content" | "csrf";

/**
 * What the caller can do about an error, where the transport can tell:
 * - `session-required`: a write was refused for its CSRF token although a fresh one was sent, the
 *   service handed out a cookie, and the call ran without a session, so the cookie was not kept.
 *   The service binds its token to that cookie. A space (`createODataSpace`) keeps a session for
 *   each credential of its `init` or `headers`, unless its `sessions` option is `false`; with the
 *   engine alone, pass a session (`createSession()`; one per end user on a server) in the
 *   transport options or with the call.
 * - `batch-unsupported`: a `$batch` request was answered `404`, `405` or `501`: the service has no
 *   batch endpoint. Send the requests one by one.
 * - `redirected`: an unsafe request (a write, a `$batch`) was answered with a redirect, which is
 *   not followed (kind `unexpected-content`): typically a login or single-sign-on page. Sign in
 *   again, or call the address the service redirects to.
 */
export type ODataErrorHint = "session-required" | "batch-unsupported" | "redirected";

/** Where a request of a failed `$batch` changeset stood: the changeset fails as a whole. */
export interface ODataChangesetFailure {
  /** How many requests the changeset held; each of them rejects with this error. */
  size: number;
  /**
   * v4: the Content-ID the request was sent with. Its `details` are then the messages that name
   * this Content-ID and those that name none. Absent on v2, which sends no Content-ID: every
   * request of the changeset carries every message.
   */
  contentId?: string;
}

/** The HTTP call an error is about. */
export interface ODataRequestLine {
  method: string;
  url: string;
  /**
   * The `If-Match` the call was sent with, if any: what tells a `412` apart (`writeFailureOf`).
   * `If-Match: *` holds for any current entity, so its `412` says there is none; a `412` to a call
   * without one says the service demands a precondition.
   */
  ifMatch?: string;
}

export interface ODataErrorInit {
  kind: ODataErrorKind;
  message: string;
  status: number;
  request: ODataRequestLine;
  code?: string;
  target?: string;
  severity?: string;
  details?: ODataMessage[];
  body?: unknown;
  headers?: Record<string, string>;
  hint?: ODataErrorHint;
  changeset?: ODataChangesetFailure;
  contentId?: string;
  cause?: unknown;
}

export class ODataError extends Error {
  override readonly name = "ODataError";
  readonly kind: ODataErrorKind;
  /** HTTP status; `0` when there was no response. */
  readonly status: number;
  /** Error code of the service (`SY/530`, `/IWBEP/CM_MGW_RT/021`). */
  readonly code?: string;
  /** v4: what the leading error refers to. */
  readonly target?: string;
  readonly severity?: string;
  /** The detail messages the service listed, as sent and in its order. */
  readonly details: ODataMessage[];
  /** The response body as received: parsed JSON for a JSON body, text otherwise. */
  readonly body: unknown;
  /** Response headers with lower-case names; empty when there was no response. */
  readonly headers: Record<string, string>;
  /** The HTTP call that failed. For a failed CSRF fetch this is the token fetch. */
  readonly request: ODataRequestLine;
  /** The remedy, where the transport can name one; the message says the same in words. */
  readonly hint?: ODataErrorHint;
  /**
   * Set on the error of a request in a `$batch` changeset that failed as a whole: the service
   * answered the changeset with this one error, and none of its requests was applied.
   */
  readonly changeset?: ODataChangesetFailure;
  /**
   * v4 `$batch`: the Content-ID of the changeset request the leading error is about
   * (`@Core.ContentID` on the error itself, as SAP CAP writes it), as the service wrote it.
   */
  readonly contentId?: string;

  constructor(init: ODataErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.kind = init.kind;
    this.status = init.status;
    this.code = init.code;
    this.target = init.target;
    this.severity = init.severity;
    this.details = init.details ?? [];
    this.body = init.body;
    this.headers = init.headers ?? {};
    this.request = init.request;
    this.hint = init.hint;
    this.changeset = init.changeset;
    this.contentId = init.contentId;
  }
}

/** Also true for an `ODataError` created by another copy of this package. */
export function isODataError(value: unknown): value is ODataError {
  if (value instanceof ODataError) return true;
  return (
    value instanceof Error &&
    value.name === "ODataError" &&
    typeof (value as { kind?: unknown }).kind === "string"
  );
}

export interface ParsedErrorBody {
  message?: string;
  code?: string;
  target?: string;
  severity?: string;
  /** v4: `@Core.ContentID` of the error itself. */
  contentId?: string;
  details: ODataMessage[];
}

const MAX_TEXT_MESSAGE = 1000;

/**
 * How much of an XML or HTML error body is searched for its message and details. The patterns
 * take quadratic time on a body of unclosed tags; the error keeps the whole body.
 */
const MAX_MARKUP = 64 * 1024;

/**
 * Reads an error body of any shape a service or the infrastructure in front of it sends: OData v2
 * JSON and XML, OData v4 JSON, other JSON, HTML and plain text.
 *
 * @param body parsed JSON, or the body text
 */
export function parseErrorBody(body: unknown, contentType?: string): ParsedErrorBody {
  if (isObject(body)) return parseJsonError(body);
  if (typeof body !== "string" || body.trim() === "") return { details: [] };
  const markup = body.slice(0, MAX_MARKUP);
  if (isHtml(markup, contentType)) return { message: htmlMessage(markup), details: [] };
  if (XML_ERROR.test(markup) && (isXmlType(contentType) || markup.trimStart().startsWith("<"))) {
    return parseXmlError(markup);
  }
  const text = body.trim();
  return {
    message: text.length > MAX_TEXT_MESSAGE ? `${text.slice(0, MAX_TEXT_MESSAGE)}…` : text,
    details: [],
  };
}

/**
 * Whether an error body is an OData error (v2 and v4 JSON, v2 XML), the service's own words, and
 * no page, text or other JSON of a server or gateway in front of it.
 */
export function isODataErrorBody(body: unknown): boolean {
  if (isObject(body)) return isObject(body.error);
  if (typeof body !== "string") return false;
  const markup = body.slice(0, MAX_MARKUP);
  return XML_ERROR.test(markup) && !isHtml(markup);
}

/**
 * Reads the messages of a `sap-message` (v2: one message with `details`, as JSON or XML) or
 * `sap-messages` (v4: a JSON array) response header. A header that cannot be read yields nothing.
 */
export function parseSapMessages(headers: Record<string, string>): ODataMessage[] | undefined {
  const raw = headers["sap-messages"] ?? headers["sap-message"];
  if (!raw) return undefined;
  const text = raw.trim();
  let messages: ODataMessage[] = [];
  if (text.startsWith("<")) {
    messages = toMessages(
      [cutBefore(text, "details"), ...xmlBlocks(text, "detail")].map(xmlFields),
    );
  } else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return undefined;
    }
    for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
      const message = toMessage(entry);
      if (message) messages.push(message);
      if (isObject(entry)) messages.push(...toMessages(entry.details));
    }
  }
  return messages.length > 0 ? messages : undefined;
}

/** True for a body that is an HTML document, whatever its declared content type says. */
export function isHtml(text: string, contentType?: string): boolean {
  return isHtmlType(contentType) || /^﻿?\s*<(?:!doctype\s+html|html[\s>])/i.test(text);
}

// ---------------------------------------------------------------------------------------------
// JSON

function parseJsonError(body: Record<string, unknown>): ParsedErrorBody {
  const error = body.error;
  if (isObject(error)) {
    const inner = isObject(error.innererror) ? error.innererror : undefined;
    const fields = messageFields(error);
    return {
      ...fields,
      // v4 lists details next to the message; SAP Gateway v2 nests them in `innererror`.
      details: [...toMessages(error.details), ...toMessages(inner?.errordetails)],
    };
  }
  // Not an OData error: an API gateway, an OAuth endpoint, a problem+json document.
  const message =
    text(body.message) ??
    text(body.error_description) ??
    text(body.detail) ??
    text(body.title) ??
    text(error);
  return { message, code: text(body.code), details: [] };
}

function toMessages(list: unknown): ODataMessage[] {
  if (!Array.isArray(list)) return [];
  return list.map(toMessage).filter((message) => message !== undefined);
}

function toMessage(raw: unknown): ODataMessage | undefined {
  if (!isObject(raw)) return undefined;
  const fields = messageFields(raw);
  const message = fields.message ?? fields.code;
  return message === undefined ? undefined : { ...fields, message };
}

function messageFields(raw: Record<string, unknown>): Partial<ODataMessage> {
  const fields: Partial<ODataMessage> = {};
  const code = text(raw.code);
  if (code !== undefined) fields.code = code;
  // v2 wraps the text as `{ lang, value }`; v4 and message headers send a string.
  const message = isObject(raw.message) ? text(raw.message.value) : text(raw.message);
  if (message !== undefined) fields.message = message;
  const target = text(raw.target) ?? text(raw.propertyref);
  if (target !== undefined) fields.target = target;
  const severity = severityOf(raw);
  if (severity !== undefined) fields.severity = severity;
  const additionalTargets = annotation(raw, "additionalTargets");
  if (Array.isArray(additionalTargets)) {
    const targets = additionalTargets.filter((entry) => typeof entry === "string");
    if (targets.length > 0) fields.additionalTargets = targets;
  }
  const longtextUrl = text(annotation(raw, "longtextUrl")) ?? text(raw.longtext_url);
  if (longtextUrl !== undefined) fields.longtextUrl = longtextUrl;
  // Only the vocabulary term (`@Core.ContentID`, v4): v2's plain `ContentID` is not used.
  const contentId = text(qualified(raw, "ContentID"));
  if (contentId !== undefined) fields.contentId = contentId;
  return fields;
}

const NUMERIC_SEVERITY: Record<number, string> = {
  1: "success",
  2: "info",
  3: "warning",
  4: "error",
};

function severityOf(raw: Record<string, unknown>): string | undefined {
  const named = text(raw.severity);
  if (named !== undefined) return named.toLowerCase();
  const numeric = annotation(raw, "numericSeverity");
  return NUMERIC_SEVERITY[Number(numeric)] ?? text(numeric);
}

/**
 * A SAP message property by its term name, however the service qualifies it: plain
 * (`numericSeverity`), by alias (`@Common.numericSeverity`, `@SAP__common.numericSeverity`) or by
 * full vocabulary name.
 */
function annotation(raw: Record<string, unknown>, term: string): unknown {
  return term in raw ? raw[term] : qualified(raw, term);
}

/** A property by its term name with a vocabulary qualifier only (`@Core.ContentID`). */
function qualified(raw: Record<string, unknown>, term: string): unknown {
  const suffix = `.${term}`;
  for (const key of Object.keys(raw)) {
    if (key.startsWith("@") && key.endsWith(suffix)) return raw[key];
  }
  return undefined;
}

function text(value: unknown): string | undefined {
  if (typeof value === "string") return value === "" ? undefined : value;
  return typeof value === "number" ? String(value) : undefined;
}

// ---------------------------------------------------------------------------------------------
// XML and HTML, by pattern: these bodies are small and flat, and the browser bundle should not
// pay for an XML parser here.

const XML_ERROR = /<(?:[\w.-]+:)?error[\s>]/i;

function parseXmlError(xml: string): ParsedErrorBody {
  const fields = messageFields(xmlFields(cutBefore(xml, "innererror")));
  return { ...fields, details: toMessages(xmlBlocks(xml, "errordetail").map(xmlFields)) };
}

function xmlFields(xml: string): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const tag of ["code", "message", "target", "propertyref", "severity", "longtext_url"]) {
    const value = xmlText(xml, tag);
    if (value) fields[tag] = value;
  }
  return fields;
}

function xmlText(xml: string, tag: string): string | undefined {
  const match = elementPattern(tag, "i").exec(xml);
  return match ? decodeEntities(match[1]!).trim() : undefined;
}

function xmlBlocks(xml: string, tag: string): string[] {
  return Array.from(xml.matchAll(elementPattern(tag, "gi")), (match) => match[1]!);
}

function elementPattern(tag: string, flags: string): RegExp {
  const name = `(?:[\\w.-]+:)?${tag}`;
  return new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}\\s*>`, flags);
}

/** The part of a document before the opening tag of `tag`, or all of it. */
function cutBefore(xml: string, tag: string): string {
  const index = xml.search(new RegExp(`<(?:[\\w.-]+:)?${tag}[\\s>/]`, "i"));
  return index < 0 ? xml : xml.slice(0, index);
}

function htmlMessage(html: string): string | undefined {
  for (const tag of ["title", "h1"]) {
    const match = elementPattern(tag, "i").exec(html);
    const content = match
      ? decodeEntities(match[1]!.replace(/<[^>]*>/g, " "))
          .replace(/\s+/g, " ")
          .trim()
      : "";
    if (content) return content;
  }
  return undefined;
}

const ENTITIES: Record<string, string> = {
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  amp: "&",
};

function decodeEntities(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
      if (name[0] !== "#") {
        const key = name.toLowerCase();
        return Object.hasOwn(ENTITIES, key) ? ENTITIES[key]! : entity;
      }
      const code =
        name[1]!.toLowerCase() === "x"
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    });
}
