import type { FilterExpr } from "@uniqu/core";

import type { ODataVersion } from "./edm/version";

/**
 * Contract between the layers that turn a read into an HTTP exchange:
 *
 * - `query/` turns a {@link ReadSpec} into an {@link ODataRequest}
 * - `transport/` sends an {@link ODataRequest} and returns an {@link ODataResponse}
 * - `codec/` converts values and payloads between the wire and Atscript
 *
 * Values on the Atscript side are what the generated types declare: `decimal` as a string, a date-only value as `YYYY-MM-DD`, a v2 `Edm.DateTime` as
 * epoch milliseconds, `Edm.DateTimeOffset` as an ISO string, and so on.
 */

// ---------------------------------------------------------------------------------------------
// Dialect

/**
 * Wire-level choices that differ between services of the same OData version, as the two presets
 * set them. The `sap` preset records what the production-proven notsapodata client sends; the
 * `standard` preset follows the OData specification. A service picks one preset.
 */
export interface ODataDialect {
  /**
   * How a case-insensitive pattern filter (`/x/i`) is sent:
   * - `ignore`: sent case-sensitive; the term is upper-cased for upper-case-only properties
   * - `tolower`: both sides wrapped in `tolower()`
   */
  caseInsensitive: "ignore" | "tolower";
  /**
   * Treat an empty string as "no value" for string properties: `$exists: false` becomes
   * `(p eq '' or p eq null)` and `$exists: true` the negation. ABAP character fields are never
   * null, so a plain null check finds nothing on SAP services.
   */
  emptyStringIsNull: boolean;
  /**
   * v2 only: write numeric literals with their type suffix (`10L`, `1.5M`, `1.5d`, `1.5f`) as
   * OData 2 specifies. Off, they are written bare, which is what notsapodata sends to SAP Gateway.
   */
  v2NumericSuffixes: boolean;
  /**
   * v4 only: how a free-text search term is written into `$search`. `raw` sends it as typed, so
   * the service reads quotes and the words `AND`, `OR`, `NOT` as search syntax. `phrase` sends it
   * as one double-quoted phrase, so whatever the user typed is searched for literally.
   */
  v4SearchTerm: "raw" | "phrase";
  /**
   * v2 only: send `Content-Type: application/json` with a function import call whose method is
   * not `GET`, although the call has no body (its parameters travel in the query string).
   *
   * - `standard` sends it. CAP's OData v2 adapter reads the URL parameters of such a call only
   *   when the request is declared as JSON; without the header the action runs with every
   *   parameter absent and nothing fails.
   * - `sap` does not: notsapodata sends `Accept` and nothing else on these calls, and that is the
   *   form proven against SAP Gateway. Whether Gateway takes a JSON content type on a POST
   *   without a body has not been shown.
   *
   * Known consequence: naming the `sap` dialect for a service that needs the header (a CAP v2
   * service is detected as non-SAP and gets `standard` by default) loses the parameters of every
   * such call silently: name the `standard` preset there.
   */
  v2OperationContentType: boolean;
}

export type ODataDialectName = "sap" | "standard";

// ---------------------------------------------------------------------------------------------
// Read

/**
 * A version-neutral read against one entity set. Hosts build it from their own query shape (a
 * Uniquery in the browser client, a `DbQuery` in the adapter).
 *
 * Property paths use `.` between segments (`Address.City`); the query layer writes the OData form.
 */
export interface ReadSpec {
  entitySet: string;
  /**
   * Read a single entity by key (all key properties, Atscript-side values). The other options then
   * apply to that entity: `select` and `expand` are honoured, the rest is ignored.
   */
  key?: Record<string, unknown>;
  filter?: FilterExpr;
  /** Property paths to return. Key properties are always added. Absent means all. */
  select?: string[];
  /**
   * `false`: the currency or unit of a selected amount is not added to `select`. Set for a
   * selection made of an exclusion, which says itself what is left out.
   */
  selectUnits?: false;
  orderBy?: OrderBySpec[];
  skip?: number;
  top?: number;
  /** Ask for the total number of matching entities alongside the page. */
  count?: boolean;
  /** Free-text search. */
  search?: string;
  expand?: ExpandSpec[];
}

export interface OrderBySpec {
  path: string;
  desc?: boolean;
}

export interface ExpandSpec extends Pick<
  ReadSpec,
  "filter" | "select" | "selectUnits" | "orderBy" | "skip" | "top" | "count" | "expand"
> {
  /** Navigation property name on the parent. */
  navigation: string;
}

// ---------------------------------------------------------------------------------------------
// Aggregate

/**
 * The aggregate functions of an atscript-db grouped query that OData v4 `$apply` has a form for:
 * `with sum`, `with min`, `with max`, `with average`, `$count`, `with countdistinct`.
 */
export type AggregateFunction = "sum" | "min" | "max" | "avg" | "count" | "countDistinct";

/** One computed column of an {@link AggregateSpec}. */
export interface AggregateEntry {
  /** An {@link AggregateFunction}; anything else is refused. */
  fn: string;
  /** The property path to aggregate, `.` between segments; `*` for `count`. */
  field: string;
  /** The key of the column in the result rows. */
  alias: string;
}

/**
 * A version-neutral grouped read of one entity set, as `$apply` on OData v4 expresses it: the
 * rows matching `filter` grouped by `groupBy`, one result row per group with the grouped
 * properties and each aggregate under its alias. An empty `groupBy` is one group over every
 * matching row.
 */
export interface AggregateSpec {
  entitySet: string;
  /** The rows the groups are formed from. */
  filter?: FilterExpr;
  /** Property paths to group by, `.` between segments. */
  groupBy: string[];
  aggregates: AggregateEntry[];
  /** A filter on the groups: its keys are grouped paths and aliases. */
  having?: FilterExpr;
  /** Ordering of the groups, by a grouped path or an alias. */
  orderBy?: OrderBySpec[];
  skip?: number;
  top?: number;
  /** Ask for the number of groups alongside them. */
  count?: boolean;
  /** Free-text search: refused, `$apply` is not combined with a search here. */
  search?: string;
}

// ---------------------------------------------------------------------------------------------
// HTTP exchange

export interface ODataRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "MERGE" | "DELETE" | "HEAD";
  /**
   * Resource path relative to the service root, without a leading slash and already
   * percent-encoded: `Orders`, `Orders('A%2F1')/Items`, `$metadata`, `$batch`, or empty for the
   * service root.
   */
  path: string;
  /**
   * Query options in the order they are to be written. Values are raw (not percent-encoded); the
   * transport encodes them.
   */
  query?: [name: string, value: string][];
  headers?: Record<string, string>;
  /** JSON-serializable body, or a string sent as is. */
  body?: unknown;
}

export interface ODataResponse {
  status: number;
  /** Header names in lower case. */
  headers: Record<string, string>;
  /** Parsed JSON for a JSON response, text otherwise, `undefined` for an empty body. */
  body: unknown;
  /** Messages the service attached to a successful response (`sap-message` / `sap-messages`). */
  messages?: ODataMessage[];
}

/** One message from a service: an error detail, or a note attached to a successful response. */
export interface ODataMessage {
  code?: string;
  message: string;
  /** What the message refers to, as the service wrote it (a property name or a resource path). */
  target?: string;
  /** `success`, `info`, `warning` or `error` where the service used a known value. */
  severity?: string;
  additionalTargets?: string[];
  longtextUrl?: string;
  /**
   * v4 `$batch`: the Content-ID of the changeset request the message is about
   * (`@Core.ContentID`), as the service wrote it.
   */
  contentId?: string;
  /**
   * In the error of an operation run on several rows as one changeset (`runOperation`, grouping
   * `changeSet`): the index of the row the message names (by its request's Content-ID on v4, by a
   * target that is the row's key path on v2). A host reports it at that row (`[1]`, `[1].Note`).
   */
  row?: number;
  /** With `row`: the key of that row (`{ OrderId: "2" }`), which a host reports as `params.id`. */
  id?: Record<string, unknown>;
}

/** A page of entities as read from a collection response, before value decoding. */
export interface CollectionPayload {
  /** Raw entity objects as the service sent them. */
  items: Record<string, unknown>[];
  /** Total count, when the service returned one. */
  count?: number;
  /** Server-driven paging link (`__next` / `@odata.nextLink`), as sent. */
  nextLink?: string;
}

/** Everything a codec or query function needs to know about the service it works for. */
export interface ProtocolContext {
  version: ODataVersion;
  dialect: ODataDialect;
}
