import type { ODataRequest } from "../protocol";

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * Percent-encodes a raw query option value.
 *
 * Left as they are: `A-Z a-z 0-9` and `- _ . ! ~ * ' ( ) ; , / ? : @ = $`. Everything else is
 * written as percent-encoded UTF-8, so a space is `%20` (never `+`), and `& # + %` become
 * `%26 %23 %2B %25`. This is `encodeURI` plus the three characters that would otherwise end the
 * option (`&`), end the query (`#`) or be read as a space (`+`): the rule SAPUI5's OData V4 model
 * applies to the URLs it sends to SAP Gateway.
 *
 * `fetch` normalizes the URL once more and writes `'` in a query as `%27`; nothing else changes
 * on the way to the wire.
 */
export function encodeQueryValue(value: string): string {
  return encodeURI(value.replace(LONE_SURROGATE, "�"))
    .replace(/&/g, "%26")
    .replace(/#/g, "%23")
    .replace(/\+/g, "%2B");
}

/** Like {@link encodeQueryValue}, and `=` becomes `%3D` so it cannot end the name. */
export function encodeQueryName(name: string): string {
  return encodeQueryValue(name).replace(/=/g, "%3D");
}

/** The scheme, host and port of an absolute URL. */
export const ORIGIN = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i;

/** Strips trailing slashes from a service root. */
export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

/**
 * The service root of the `baseUrl` option.
 *
 * @throws TypeError for one with a query string or a fragment: every request path would be
 * written behind it.
 */
export function serviceRoot(baseUrl: string): string {
  if (/[?#]/.test(baseUrl)) {
    throw new TypeError(
      `baseUrl "${baseUrl}" must be the service root alone: pass what follows "?" in the "query" ` +
        'option, for example query: { "sap-client": "100" }',
    );
  }
  return normalizeBaseUrl(baseUrl);
}

/**
 * The root of a service whose `$metadata` URL is `path/$metadata` relative to the `$metadata`
 * URL of the service at `root` (a `Common.ValueListReferences` URL without `/$metadata`): `..`
 * and `.` segments are applied to `root`, an absolute URL or a root-relative path is taken as it
 * is. The rest of the path, matrix parameters included, is kept as written.
 */
export function resolveServiceRoot(root: string, path: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return normalizeBaseUrl(path);
  const origin = ORIGIN.exec(root)?.[0] ?? "";
  if (path.startsWith("/")) return normalizeBaseUrl(`${origin}${path}`);
  const segments = normalizeBaseUrl(root).slice(origin.length).split("/");
  for (const segment of path.split("/")) {
    // The first segment of a root-relative or absolute root is empty: it stays.
    if (segment === "..") {
      if (segments.length > 1) segments.pop();
    } else if (segment !== "." && segment !== "") {
      segments.push(segment);
    }
  }
  return `${origin}${segments.join("/")}`;
}

export function toQueryPairs(
  query: Record<string, string> | [name: string, value: string][] | undefined,
): [name: string, value: string][] {
  if (!query) return [];
  return Array.isArray(query) ? query : Object.entries(query);
}

/**
 * `root` + `/` + path + query string. The path is taken as already percent-encoded; it may carry
 * a query string of its own (a server-driven paging link), which is kept verbatim and extended
 * with `&`. An option with an empty value is written as its bare name. Static options follow the
 * request's own and are skipped when the request already has an option of that name.
 */
export function buildUrl(
  root: string,
  request: Pick<ODataRequest, "path" | "query">,
  staticQuery: [name: string, value: string][],
): string {
  const path = request.path.replace(/^\/+/, "");
  const queryStart = path.indexOf("?");
  const names = new Set<string>();
  if (queryStart >= 0) {
    for (const part of path.slice(queryStart + 1).split("&")) {
      names.add(safeDecode(part.split("=", 1)[0]!));
    }
  }
  const parts: string[] = [];
  for (const [name, value] of request.query ?? []) {
    names.add(name);
    parts.push(encodePair(name, value));
  }
  for (const [name, value] of staticQuery) {
    if (!names.has(name)) parts.push(encodePair(name, value));
  }
  const url = `${root}/${path}`;
  if (parts.length === 0) return url;
  return `${url}${queryStart >= 0 ? "&" : "?"}${parts.join("&")}`;
}

function encodePair(name: string, value: string): string {
  const encodedName = encodeQueryName(name);
  return value === "" ? encodedName : `${encodedName}=${encodeQueryValue(value)}`;
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
