import { isODataValueError } from "../codec/errors";
import { isDraftGone } from "../draft/conflicts";
import {
  isODataQueryError,
  type ODataAggregateReason,
  type ODataQueryError,
} from "../query/errors";
import { isODataError, type ODataError } from "../transport/errors";
import { isODataWriteError, type ODataWriteError, type ODataWriteErrorCode } from "../write/errors";
import { isChangesetFailure, writeFailureOf } from "../write/failures";
import { isODataServiceError } from "./errors";
import {
  hasMessageTarget,
  messageEntries,
  rowPath,
  type ODataMessageContext,
  type ODataMessages,
} from "./messages";

/**
 * The `DbError` codes of `@atscript/db` a failure of the engine is answered with:
 *
 * - `INVALID_QUERY`: the request cannot be expressed, or the service refused it with `400`
 * - `NOT_SUPPORTED`: what OData or the entity set cannot do, or the service answered `405` or
 *   `501`, or that the request is too large (`413`, `414`, `431`)
 * - `AGG_*`: a grouped read refused for what atscript-db has a code of its own
 *   (`ODataAggregateReason`)
 * - `CONFLICT`: the service answered `409`
 * - `SERIALIZATION_FAILURE`: a write that read the entity's ETag itself met a change between that
 *   read and the write (on every attempt of `retryWhileChanged`, or the one attempt of a row of
 *   several sent in one `$batch`)
 * - `STORE_FAILED`, `STORE_TIMEOUT`, `STORE_THROTTLED`: the service failed (`5xx`), its gateway
 *   timed out (`504`), it refused the call for its rate limits (`429`)
 */
export type ODataDbFailureCode =
  | "INVALID_QUERY"
  | "NOT_SUPPORTED"
  | ODataAggregateFailureCode
  | "CONFLICT"
  | "SERIALIZATION_FAILURE"
  | ODataStoreFailureCode;

/** atscript-db's codes of the grouped reads a store cannot answer. */
export type ODataAggregateFailureCode =
  | "AGG_FN_NOT_SUPPORTED"
  | "AGG_WHERE_NOT_SUPPORTED"
  | "AGG_FIELD_LIST_NOT_SUPPORTED"
  | "AGG_EXPR_NOT_SUPPORTED"
  | "AGG_NESTED_NOT_SUPPORTED"
  | "AGG_SEARCH_NOT_SUPPORTED";

/** The codes of a service that did not serve the call: `ODataDbFailureCode`'s `STORE_*` ones. */
export type ODataStoreFailureCode = "STORE_FAILED" | "STORE_TIMEOUT" | "STORE_THROTTLED";

/** One entry of an {@link ODataDbFailure}: what a `DbError` entry, and moost-db's envelope, hold. */
export interface ODataDbFailureEntry {
  /** The field or control the entry is about (`.` between segments); `""` for the request. */
  path: string;
  message: string;
  /**
   * Why: a code of moost-db's (`UNKNOWN_FIELD`, `FIELD_NOT_PERMITTED`, …), the engine's code of a
   * refused write (`INVALID_VALUE`, …) or the service's code of its message; else the failure's
   * own code, for `INVALID_QUERY`, `NOT_SUPPORTED` and the `STORE_*` codes, as moost-db fills it in.
   */
  code?: string;
  /**
   * Values the message names (`{ field }`), for translating it; `{ retryAfter }` (seconds) on a
   * `STORE_*` entry when the service named a wait.
   */
  params?: Record<string, unknown>;
}

/** A failure of the engine as atscript-db codes it, and the status moost-db answers it with. */
export interface ODataDbFailure {
  code: ODataDbFailureCode;
  /** The status moost-db answers the code with (see {@link dbFailureOf}). */
  status: 400 | 409 | 429 | 502 | 503 | 504;
  message: string;
  entries: ODataDbFailureEntry[];
}

/** moost-db's status for each code. */
const STATUS: Record<ODataDbFailureCode, ODataDbFailure["status"]> = {
  INVALID_QUERY: 400,
  NOT_SUPPORTED: 400,
  AGG_FN_NOT_SUPPORTED: 400,
  AGG_WHERE_NOT_SUPPORTED: 400,
  AGG_FIELD_LIST_NOT_SUPPORTED: 400,
  AGG_EXPR_NOT_SUPPORTED: 400,
  AGG_NESTED_NOT_SUPPORTED: 400,
  AGG_SEARCH_NOT_SUPPORTED: 400,
  CONFLICT: 409,
  SERIALIZATION_FAILURE: 503,
  STORE_FAILED: 502,
  STORE_TIMEOUT: 504,
  STORE_THROTTLED: 429,
};

/** The codes whose entries without a code of their own get the failure's, as moost-db fills them. */
const ENTRY_CODE_FALLBACK: ReadonlySet<ODataDbFailureCode> = new Set<ODataDbFailureCode>([
  "INVALID_QUERY",
  "NOT_SUPPORTED",
  "STORE_FAILED",
  "STORE_TIMEOUT",
  "STORE_THROTTLED",
]);

/**
 * What a client is told when the service did not serve a call: generic on purpose, since it
 * reaches the caller; what the service said stays in the error's `cause`.
 */
const STORE_MESSAGES: Record<ODataStoreFailureCode, string> = {
  STORE_FAILED: "The data service failed to answer the request",
  STORE_TIMEOUT: "The data service did not answer in time",
  STORE_THROTTLED: "The data service is busy; try again later",
};

/** The service, or a proxy in front of it, refuses a body, a URL or headers of this size. */
const TOO_LARGE: ReadonlySet<number> = new Set([413, 414, 431]);
const TOO_LARGE_MESSAGE = "The request is too large for the data service; send a smaller one";

/** Reads OData or the entity set cannot answer: `NOT_SUPPORTED`, as the adapter refuses them. */
const UNSUPPORTED_READS: ReadonlySet<string> = new Set([
  "UNSUPPORTED_AGGREGATE",
  "UNSUPPORTED_ON_V2",
]);

/** The code of an `UNSUPPORTED_AGGREGATE` that says why, as atscript-db's table layer refuses it. */
const AGGREGATE_CODES: Record<ODataAggregateReason, ODataAggregateFailureCode> = {
  function: "AGG_FN_NOT_SUPPORTED",
  condition: "AGG_WHERE_NOT_SUPPORTED",
  fieldList: "AGG_FIELD_LIST_NOT_SUPPORTED",
  expression: "AGG_EXPR_NOT_SUPPORTED",
  twoLevels: "AGG_NESTED_NOT_SUPPORTED",
  search: "AGG_SEARCH_NOT_SUPPORTED",
};

/**
 * Writes the entity set does not allow (`writeRefusal`), and a `changeSet` run on several rows
 * with no `$batch` to send it in: `NOT_SUPPORTED`.
 */
const REFUSED_WRITES: ReadonlySet<ODataWriteErrorCode> = new Set<ODataWriteErrorCode>([
  "NOT_INSERTABLE",
  "NOT_UPDATABLE",
  "NOT_DELETABLE",
  "NOT_ADDRESSABLE",
  "DRAFT_NOT_SUPPORTED",
  "CHANGESET_WITHOUT_BATCH",
]);

/** Engine codes whose `path` names an entity set or an operation rather than a field. */
const NOT_A_FIELD: ReadonlySet<ODataWriteErrorCode> = new Set<ODataWriteErrorCode>([
  "UNKNOWN_ENTITY_SET",
  "UNKNOWN_OPERATION",
  "AMBIGUOUS_OPERATION",
  "INVALID_BINDING",
  "OPERATION_GONE",
]);

function failure(
  code: ODataDbFailureCode,
  message: string,
  entries: ODataDbFailureEntry[],
): ODataDbFailure {
  const fallback = ENTRY_CODE_FALLBACK.has(code) ? code : undefined;
  return {
    code,
    status: STATUS[code],
    message,
    entries: entries.map((entry) =>
      entry.code === undefined && fallback ? { ...entry, code: fallback } : entry,
    ),
  };
}

/**
 * A call the service did not serve, as atscript-db codes it: one entry at `""` with the generic
 * message of the code, and `params.retryAfter` (seconds) when the service named a wait. moost-db
 * answers it `502`, `504` or `429` (the last with `Retry-After`).
 */
export function storeFailure(code: ODataStoreFailureCode, retryAfter?: number): ODataDbFailure {
  const message = STORE_MESSAGES[code];
  const entry: ODataDbFailureEntry = { path: "", message };
  if (retryAfter !== undefined) entry.params = { retryAfter };
  return failure(code, message, [entry]);
}

/**
 * The wait the `Retry-After` header of an answer names, in whole seconds: the number it holds, or
 * the time until the date it holds. `undefined` when it names none in the future.
 */
function retryAfterOf(error: ODataError): number | undefined {
  const value = error.headers["retry-after"]?.trim();
  if (!value) return undefined;
  const seconds = /^\d+$/.test(value)
    ? Number(value)
    : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined;
}

/**
 * The entry of a read the query layer refused: a field or relation coded as moost-db codes its own
 * refusals (an unknown relation at `$with`, as moost-db names it), any other refusal with the
 * engine's code (`UNSUPPORTED_REGEX`, `INVALID_VALUE`, `NOT_SEARCHABLE`, …).
 */
function queryEntry(error: ODataQueryError): ODataDbFailureEntry {
  const path = error.path ?? "";
  const entry: ODataDbFailureEntry = { path, message: error.message };
  switch (error.code) {
    case "UNKNOWN_PROPERTY":
      return { ...entry, code: "UNKNOWN_FIELD", params: { field: path } };
    case "UNKNOWN_NAVIGATION":
      return { ...entry, path: "$with", code: "UNKNOWN_RELATION", params: { relation: path } };
    case "NOT_FILTERABLE":
      if (!path) break;
      return { ...entry, code: "FIELD_NOT_PERMITTED", params: { field: path, op: "filter" } };
    case "NOT_SORTABLE":
      if (!path) break;
      return { ...entry, code: "FIELD_NOT_PERMITTED", params: { field: path, op: "sort" } };
    default:
      break;
  }
  return { ...entry, code: error.code };
}

/**
 * The messages of a `400` or `409` by field (`messageEntries`), and the leading message at `""`
 * with the service's code when it names no field and no detail repeats it: the code (an SAP
 * message id) is all a caller can tell the failure by.
 */
function serviceEntries(error: ODataMessages, context: ODataMessageContext): ODataDbFailureEntry[] {
  const entries: ODataDbFailureEntry[] = messageEntries(error, context);
  const { message, code } = error;
  if (
    code !== undefined &&
    !hasMessageTarget(error.target) &&
    !entries.some((entry) => entry.message === message && entry.code === code)
  ) {
    entries.unshift({ path: "", message, code });
  }
  return entries;
}

/**
 * The entries of a draft conflict: the service's own refusal is reported as its other `409`s are
 * ({@link serviceEntries}), with the conflict's message at `""` under `DRAFT_LOCKED` when the
 * service gave no code. A conflict the engine words itself (an own draft kept, a draft another save
 * replaced) is one entry; the code of a draft that is gone (a `404`) says nothing of the conflict.
 */
function conflictEntries(
  error: ODataWriteError,
  context: ODataMessageContext,
): ODataDbFailureEntry[] {
  const { message, code } = error;
  const answer = isODataError(error.cause) && !isDraftGone(error.cause) ? error.cause : undefined;
  const entry = { path: "", message, code: answer?.code ?? code };
  if (answer?.message !== message) return [entry];
  const entries = serviceEntries(answer, context);
  return answer.code === undefined ? [entry, ...entries] : entries;
}

/**
 * The one mapping of the engine's failures both hosts answer with: the `DbError` a Moost server
 * throws (`toDbError` of `@atscript/db-odata`) and the `ClientError` the browser client throws
 * (status and body as moost-db answers that `DbError`). Both hosts answer such a failure with the
 * same status and entries. The envelope can differ where moost-db's own controller checks refuse a
 * field before the adapter is asked (moost-db's code and wording at the top): branch on the
 * entries' codes.
 *
 * | Thrown                                                                         | Code (status)                 | Entries                                                                                 |
 * | ------------------------------------------------------------------------------ | ----------------------------- | --------------------------------------------------------------------------------------- |
 * | `ODataQueryError` `UNSUPPORTED_AGGREGATE`, `UNSUPPORTED_ON_V2`                 | `NOT_SUPPORTED` (400)         | one at the error's path                                                                 |
 * | `ODataQueryError` `UNSUPPORTED_AGGREGATE` with a `reason` (`function`, `condition`, `fieldList`, `expression`, `twoLevels`, `search`) | `AGG_FN_NOT_SUPPORTED`, `AGG_WHERE_NOT_SUPPORTED`, `AGG_FIELD_LIST_NOT_SUPPORTED`, `AGG_EXPR_NOT_SUPPORTED`, `AGG_NESTED_NOT_SUPPORTED`, `AGG_SEARCH_NOT_SUPPORTED` (400) | one at the control, without a code |
 * | `ODataWriteError` of `writeRefusal` (`NOT_INSERTABLE`, …), `CHANGESET_WITHOUT_BATCH` | `NOT_SUPPORTED` (400)   | one at `""`                                                                             |
 * | `ODataWriteError` `DRAFT_LOCKED` (a draft or lock blocks the write)            | `CONFLICT` (409)              | as for `409`; one at `""` with `DRAFT_LOCKED` when the service gives no code            |
 * | the same, for a draft another save of the user replaced (`404`, `410`, `412`)  | `CONFLICT` (409)              | one at `""`, `DRAFT_LOCKED`                                                             |
 * | any other `ODataQueryError`                                                    | `INVALID_QUERY` (400)         | one: `UNKNOWN_FIELD`, `FIELD_NOT_PERMITTED` at the field, `UNKNOWN_RELATION` at `$with`, else the engine's code at the path |
 * | any other `ODataWriteError`                                                    | `INVALID_QUERY` (400)         | one at the payload path, the engine's code (`INVALID_VALUE`, …)                         |
 * | `ODataValueError`                                                              | `INVALID_QUERY` (400)         | one at the property                                                                     |
 * | `ODataServiceError` `PAGE_LIMIT`                                               | `INVALID_QUERY` (400)         | one at `$limit`                                                                         |
 * | `ODataError` with `hint: "batch-unsupported"` (no `$batch` endpoint)           | `NOT_SUPPORTED` (400)         | one at `""`: the service has no `$batch` endpoint                                       |
 * | `ODataError` `412` to an ETag of a changeset of several requests (`isChangesetFailure`) | `SERIALIZATION_FAILURE` (503) | one at `""`: nothing in the changeset was applied; read again and send the batch again; the row a message names (`ODataMessage.row`) at that row as well |
 * | `ODataError` `404`, `410`, `412` to `*` of a changeset of several requests     | `CONFLICT` (409)              | as for `400`: nothing in the changeset was applied                                      |
 * | `ODataError` `400`                                                             | `INVALID_QUERY` (400)         | the service's messages by field (`messageEntries`), its leading one at `""` with its code when it names no field and no detail repeats it |
 * | `ODataError` `409`                                                             | `CONFLICT` (409)              | as for `400`                                                                            |
 * | `ODataError` `405` (a method not allowed), `501` (a method, function or query option not implemented) | `NOT_SUPPORTED` (400) | as for `400`, coded `NOT_SUPPORTED` where the service gives no code                     |
 * | `ODataError` `412` to an ETag: the last attempt of `retryWhileChanged` met a change too | `SERIALIZATION_FAILURE` (503) | one at `""`, without a code                                                    |
 * | `ODataError` `413`, `414`, `431` (a body, a URL or headers too large)          | `NOT_SUPPORTED` (400)         | one at `""`: a smaller request may pass, the same one never does                        |
 * | `ODataError` `429`                                                             | `STORE_THROTTLED` (429)       | one at `""`, `params.retryAfter` (seconds) from the service's `Retry-After`             |
 * | `ODataError` `504`                                                             | `STORE_TIMEOUT` (504)         | as for `429`                                                                            |
 * | `ODataError` other `5xx`                                                       | `STORE_FAILED` (502)          | as for `429`                                                                            |
 *
 * The `STORE_*` messages are generic: what the service said stays in the error (the `cause` of
 * the host's error). A `405` or `501` keeps the service's message: it is a definite answer to the
 * request (a method the service does not allow or implement, a filter function or query option it
 * does not support), which no retry changes, as the engine's own refusals are `NOT_SUPPORTED`. So is
 * a request that is too large, whose message is generic: a web server or proxy often answers it.
 *
 * A `412` is answered as the last attempt of a write that read the entity's ETag itself (a table
 * write, or `runOperation` on a row without its `__etag`). A write or an operation with the
 * caller's version token answers its `412` as moost-db answers a version mismatch (`409`), without
 * asking this mapping: the Moost server's adapter and controller bases do so.
 *
 * `undefined` for every other failure (the service refused the credentials, could not be reached
 * or read, demanded a precondition its metadata does not declare: `428`, or a `412` to a request
 * without `If-Match`; answered another status), which each host answers its own way: a Moost server as
 * `STORE_FAILED` or `STORE_TIMEOUT` (its own call and credentials failed), the browser as what
 * it saw (a `TransportError`, the service's status).
 *
 * @param context the service model and entity set, which map the targets of the service's
 * messages to field paths
 */
export function dbFailureOf(
  error: unknown,
  context: ODataMessageContext = {},
): ODataDbFailure | undefined {
  if (isODataQueryError(error)) {
    if (UNSUPPORTED_READS.has(error.code)) {
      const path = error.path ?? "";
      const code = error.reason === undefined ? "NOT_SUPPORTED" : AGGREGATE_CODES[error.reason];
      return failure(code, error.message, [{ path, message: error.message }]);
    }
    return failure("INVALID_QUERY", error.message, [queryEntry(error)]);
  }
  if (isODataWriteError(error)) {
    if (error.code === "DRAFT_LOCKED") {
      return failure("CONFLICT", error.message, conflictEntries(error, context));
    }
    if (REFUSED_WRITES.has(error.code)) {
      return failure("NOT_SUPPORTED", error.message, [{ path: "", message: error.message }]);
    }
    const path = NOT_A_FIELD.has(error.code) ? "" : (error.path ?? "");
    const entry = { path, message: error.message, code: error.code };
    return failure("INVALID_QUERY", error.message, [entry]);
  }
  if (isODataValueError(error)) {
    const entry = { path: error.property ?? "", message: error.message };
    return failure("INVALID_QUERY", error.message, [entry]);
  }
  if (isODataServiceError(error) && error.code === "PAGE_LIMIT") {
    return failure("INVALID_QUERY", error.message, [{ path: "$limit", message: error.message }]);
  }
  if (!isODataError(error) || error.kind !== "http") return undefined;
  // Whatever its status (404, 405, 501): no answer about what a request addresses. The calls of
  // an explicit batch can go one by one; those of a changeSet run cannot, which the runner
  // refuses with `CHANGESET_WITHOUT_BATCH` instead.
  if (error.hint === "batch-unsupported") {
    const message = "The service has no $batch endpoint: send the calls one by one";
    return failure("NOT_SUPPORTED", message, [{ path: "", message }]);
  }
  // A changeset refused as a whole: the error of each of its calls, none of them its own.
  if (isChangesetFailure(error)) {
    // A `412` to an ETag: a row changed. One to `*` is a row gone, as a `404`; one to no If-Match
    // a precondition the service demands, as alone (`writeFailureOf`), never a change to retry.
    const precondition = error.status === 412 ? writeFailureOf(error) : undefined;
    if (error.status === 412 && precondition === undefined) {
      const message =
        "A row of the changeset changed since it was read: nothing in the changeset was applied. Read the rows again and send the batch again";
      // The rows `runOperation` found the service naming (`ODataMessage.row`), at that row.
      const named = {
        message,
        details: error.details.filter((detail) => detail.row !== undefined),
      };
      return failure("SERIALIZATION_FAILURE", message, [
        { path: "", message },
        ...messageEntries(named, context),
      ]);
    }
    if (error.status === 404 || error.status === 410 || precondition === "not-found") {
      return failure("CONFLICT", error.message, serviceEntries(error, context));
    }
  }
  if (error.status === 400) {
    return failure("INVALID_QUERY", error.message, serviceEntries(error, context));
  }
  if (writeFailureOf(error) === "changed") {
    const target =
      context.entitySet === undefined ? "The entity" : `The entity of "${context.entitySet}"`;
    const message = `${target} changed after its ETag was read; nothing was written, try again`;
    return failure("SERIALIZATION_FAILURE", message, [{ path: "", message }]);
  }
  if (error.status === 409) {
    return failure("CONFLICT", error.message, serviceEntries(error, context));
  }
  if (TOO_LARGE.has(error.status)) {
    return failure("NOT_SUPPORTED", TOO_LARGE_MESSAGE, [{ path: "", message: TOO_LARGE_MESSAGE }]);
  }
  const retryAfter = retryAfterOf(error);
  if (error.status === 429) return storeFailure("STORE_THROTTLED", retryAfter);
  if (error.status === 504) return storeFailure("STORE_TIMEOUT", retryAfter);
  if (error.status === 405 || error.status === 501) {
    return failure("NOT_SUPPORTED", error.message, serviceEntries(error, context));
  }
  if (error.status >= 500) return storeFailure("STORE_FAILED", retryAfter);
  return undefined;
}

/** A failed row of a write or an operation on several rows, as a call on it alone is answered. */
export interface ODataRowFailure {
  /** The row's index in the request. */
  index: number;
  /** The answer's message. */
  message: string;
  /** The answer's code. */
  code?: string;
  /** The answer's `params`, kept on the row's entry when the answer lists no entries. */
  params?: Record<string, unknown>;
  /** The answer's entries, their paths about the row alone (`Note`, `""`). */
  entries: readonly ODataDbFailureEntry[];
}

/**
 * The message and entries of a write or an operation on several rows where rows failed, the one
 * rule both hosts answer it by. In row order: each failed row's entries at that row (`[1].Note`;
 * `[1]` for one about the row as a whole; a row whose answer lists none, one entry at `[1]` with
 * its message, code and `params`), and for each row `created`, one entry
 * `{ path: "[j]", code: "INSERTED", message: "The row at [j] was created", params: { insertedId } }`.
 * The message is the first failed row's when no row was created, else
 * "k of N rows were created; the row at [i] failed" ("the rows at [i], [m] failed"). The status and code are the first failed row's: the
 * host keeps them.
 *
 * @param total how many rows the request held
 */
export function rowsFailure(
  total: number,
  failed: readonly ODataRowFailure[],
  created: readonly { index: number; insertedId: unknown }[] = [],
): { message: string; entries: ODataDbFailureEntry[] } {
  // A row whose answer lists no entries: one with its message, code and params.
  const entriesOf = (row: ODataRowFailure): readonly ODataDbFailureEntry[] => {
    if (row.entries.length > 0) return row.entries;
    const entry: ODataDbFailureEntry = { path: "", message: row.message };
    if (row.code !== undefined) entry.code = row.code;
    if (row.params !== undefined) entry.params = row.params;
    return [entry];
  };
  const rows = [
    ...failed.map((row) => ({
      index: row.index,
      entries: entriesOf(row).map((entry) =>
        Object.assign({}, entry, { path: rowPath(row.index, entry.path) }),
      ),
    })),
    ...created.map(({ index, insertedId }) => ({
      index,
      entries: [
        {
          path: rowPath(index, ""),
          message: `The row at [${index}] was created`,
          code: "INSERTED",
          params: { insertedId },
        },
      ],
    })),
  ].toSorted((a, b) => a.index - b.index);
  const entries = rows.flatMap((row) => row.entries);
  if (created.length === 0) return { message: failed[0]?.message ?? "", entries };
  const indexes = failed.map((row) => `[${row.index}]`).join(", ");
  return {
    message: `${created.length} of ${total} rows were created; ${failed.length === 1 ? "the row at" : "the rows at"} ${indexes} failed`,
    entries,
  };
}
