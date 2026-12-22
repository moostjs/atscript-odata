import type { ODataRequestLine } from "./errors";

/** Headers keyed by lower-case name, remembering the spelling of the last writer. */
export type HeaderMap = Map<string, [name: string, value: string]>;

/**
 * Merges header records, later ones winning, with names compared case-insensitively. Entries
 * whose value is `undefined` or `null` are skipped, so they do not remove an earlier value.
 */
export function mergeHeaders(
  ...layers: (Record<string, string | undefined | null> | undefined)[]
): HeaderMap {
  const map: HeaderMap = new Map();
  for (const layer of layers) {
    if (!layer) continue;
    for (const [name, value] of Object.entries(layer)) {
      if (value === undefined || value === null) continue;
      map.set(name.toLowerCase(), [name, String(value)]);
    }
  }
  return map;
}

const REQUEST_ONLY =
  /^(?:accept|content-.+|if-.+|x-http-method(?:-override)?|x-csrf-token|prefer|range|(?:max)?dataserviceversion|odata-(?:max)?version)$/i;

/**
 * The caller's headers that also belong on the CSRF token fetch made for a request: everything
 * (credentials, language, tracing) except what describes that one request: `Accept`,
 * `Content-*`, conditional headers (`If-*`), `X-HTTP-Method`, `X-CSRF-Token`, `Prefer`, `Range`
 * and the OData version headers.
 */
export function sessionHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> {
  return withoutHeaders(headers, REQUEST_ONLY);
}

/** A copy of `headers` without the names `pattern` matches and without `undefined` or `null` values. */
export function withoutHeaders(
  headers: Record<string, string> | undefined,
  pattern: RegExp,
): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (value !== undefined && value !== null && !pattern.test(name)) kept[name] = value;
  }
  return kept;
}

export function getHeader(map: HeaderMap, name: string): string | undefined {
  return map.get(name.toLowerCase())?.[1];
}

/** The line of a call an error names: method, URL, and the `If-Match` the call carries. */
export function requestLine(method: string, url: string, headers: HeaderMap): ODataRequestLine {
  const ifMatch = getHeader(headers, "if-match");
  return ifMatch === undefined ? { method, url } : { method, url, ifMatch };
}

export function setHeader(map: HeaderMap, name: string, value: string): void {
  map.set(name.toLowerCase(), [name, value]);
}

/**
 * The language, and what a server passes on to trace a request (W3C Trace Context, request and
 * correlation ids, SAP Passport), which is new with every request.
 */
const NO_CREDENTIALS =
  /^(?:accept-language|traceparent|tracestate|x-request-id|x-correlation-id|sap-passport)$/i;

/**
 * The headers of a call that may say who calls: all but `Accept-Language` and the ones that trace a
 * request. Both hosts tell the callers of a server process apart by them.
 */
export function credentialHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> {
  return withoutHeaders(headers, NO_CREDENTIALS);
}

/**
 * The headers of a call as one comparable text: names in lower case, sorted. Two calls with the
 * same key send the same headers: what one `$batch` request, which carries one set, may hold.
 */
export function headersKey(headers: Record<string, string> | undefined): string {
  const entries = Object.entries(headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]);
  return JSON.stringify(entries.toSorted(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0)));
}

/**
 * `init` with `locale` as its `Accept-Language` header, so the texts a service translates come in
 * it: unless its headers name one already (in any case), which wins, or there is no locale
 * (`undefined`, `""`). A new object; `init` is not changed.
 */
export function withLocale<I extends { headers?: Record<string, string> }>(
  init: I,
  locale: string | undefined,
): I {
  const named = Object.keys(init.headers ?? {}).some(
    (name) => name.toLowerCase() === "accept-language",
  );
  if (!locale || named) return init;
  return { ...init, headers: { ...init.headers, "Accept-Language": locale } };
}

export function toHeaderRecord(map: HeaderMap): Record<string, string> {
  const record: Record<string, string> = {};
  for (const [name, value] of map.values()) record[name] = value;
  return record;
}

/** Response headers as a record with lower-case names; repeated headers are joined with `, `. */
export function readResponseHeaders(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {};
  headers.forEach((value, name) => {
    const key = name.toLowerCase();
    record[key] = Object.hasOwn(record, key) ? `${record[key]}, ${value}` : value;
  });
  return record;
}

/** The media type of a `Content-Type` value, lower-cased and without parameters. */
export function mediaType(contentType: string | undefined): string {
  return (contentType ?? "").split(";", 1)[0]!.trim().toLowerCase();
}

export function isJsonType(contentType: string | undefined): boolean {
  const type = mediaType(contentType);
  return type === "application/json" || type === "text/json" || type.endsWith("+json");
}

export function isHtmlType(contentType: string | undefined): boolean {
  const type = mediaType(contentType);
  return type === "text/html" || type === "application/xhtml+xml";
}

export function isXmlType(contentType: string | undefined): boolean {
  const type = mediaType(contentType);
  return type === "application/xml" || type === "text/xml" || type.endsWith("+xml");
}
