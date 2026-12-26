import { isNamedError } from "../codec/errors";

/**
 * Why a read cannot be turned into an OData request. Stable: hosts map these to their own error
 * envelope.
 *
 * - `UNKNOWN_*`: the name is not in the service model
 * - `UNSUPPORTED_*`: OData (or this OData version) cannot express the request
 * - `UNSUPPORTED_AGGREGATE`: a grouped read the entity set cannot answer: no `$apply` (OData v2,
 *   no `Aggregation.ApplySupported`), a function or a property the service does not aggregate, or
 *   a shape `$apply` has no form for
 * - `NOT_*`: the service model says the entity set does not allow it
 * - `INVALID_VALUE`, `INVALID_KEY`: a value does not fit the type it is compared with
 * - `MATCHES_NOTHING`: a filter is false for every entity (an empty `$in`, …). Without a `path` it
 *   is the filter of the read itself: there is nothing to ask the service, and the service engine
 *   answers empty. With the `path` of an expansion it is that expansion's filter: the service
 *   engine leaves the expansion out and answers it empty (a to-many one on OData v2 it refuses,
 *   `UNSUPPORTED_ON_V2`)
 */
export type ODataQueryErrorCode =
  | "UNKNOWN_ENTITY_SET"
  | "UNKNOWN_PROPERTY"
  | "UNKNOWN_NAVIGATION"
  | "UNSUPPORTED_FILTER"
  | "UNSUPPORTED_REGEX"
  | "UNSUPPORTED_ON_V2"
  | "UNSUPPORTED_EXPAND"
  | "UNSUPPORTED_SELECT"
  | "UNSUPPORTED_CONTROL"
  | "UNSUPPORTED_AGGREGATE"
  | "INVALID_VALUE"
  | "INVALID_KEY"
  | "NOT_ADDRESSABLE"
  | "NOT_FILTERABLE"
  | "NOT_SORTABLE"
  | "NOT_SEARCHABLE"
  | "NOT_COUNTABLE"
  | "NOT_EXPANDABLE"
  | "MATCHES_NOTHING";

/**
 * Why a grouped read is refused (`UNSUPPORTED_AGGREGATE`), where Atscript DB has a code for it, so
 * both hosts answer that code (`dbFailureOf`):
 *
 * - `function`: the entity set does not aggregate with the function (`AGG_FN_NOT_SUPPORTED`)
 * - `condition`: an aggregate with a `$where` (`AGG_WHERE_NOT_SUPPORTED`)
 * - `fieldList`: `countDistinct` of several fields (`AGG_FIELD_LIST_NOT_SUPPORTED`)
 * - `expression`: arithmetic in the `$select` (`AGG_EXPR_NOT_SUPPORTED`)
 * - `twoLevels`: a `$from` (`AGG_NESTED_NOT_SUPPORTED`)
 * - `search`: a `$search` (`AGG_SEARCH_NOT_SUPPORTED`)
 */
export type ODataAggregateReason =
  | "function"
  | "condition"
  | "fieldList"
  | "expression"
  | "twoLevels"
  | "search";

export class ODataQueryError extends Error {
  override readonly name = "ODataQueryError";
  readonly code: ODataQueryErrorCode;
  /**
   * What the error is about, with `.` between segments: a property or navigation path as the
   * caller wrote it (prefixed with the expansion it sits in), or a control name such as `$groupBy`.
   */
  readonly path?: string;
  /** Of an `UNSUPPORTED_AGGREGATE`: why, where Atscript DB has a code for it. */
  readonly reason?: ODataAggregateReason;

  constructor(
    code: ODataQueryErrorCode,
    message: string,
    details: { path?: string; reason?: ODataAggregateReason; cause?: unknown } = {},
  ) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.code = code;
    this.path = details.path;
    if (details.reason !== undefined) this.reason = details.reason;
  }
}

/** Also true for an `ODataQueryError` created by another copy of this package. */
export function isODataQueryError(value: unknown): value is ODataQueryError {
  if (value instanceof ODataQueryError) return true;
  return isNamedError(value, "ODataQueryError") && typeof value.code === "string";
}

/** `UNSUPPORTED_ON_V2` for what the caller-side path `label` asks for; `wayOut` ends the message. */
export function onlyV4(label: string, what: string, wayOut = ""): ODataQueryError {
  const message = `"${label}": ${what} cannot be expressed in OData v2${wayOut}`;
  return new ODataQueryError("UNSUPPORTED_ON_V2", message, { path: label });
}

/** {@link onlyV4} for a filter on the to-many expansion `label`, with the way out. */
export function filteredListOnV2(label: string): ODataQueryError {
  return onlyV4(
    label,
    "a filter on a to-many expansion",
    ": read the related entity set itself, filtered by its foreign key too",
  );
}
