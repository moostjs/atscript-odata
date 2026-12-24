import { DbError } from "@atscript/db";
import {
  dbFailureOf,
  isODataError,
  isODataPayloadError,
  isODataQueryError,
  isODataServiceError,
  storeFailure,
  writeFailureOf,
  type ODataCallAnswer,
  type ODataDbFailure,
  type ServiceModel,
} from "@atscript/odata";

/**
 * An operation the adapter refuses before any request: one OData cannot express (a write by a
 * filter, a field operator, a grouped read `$apply` has no form for), or one the service model
 * does not allow (a write to an entity set that is not insertable, updatable or deletable, or
 * one the draft steps of a draft-enabled set cannot carry, such as a node with no way to its
 * root; a grouped read of a set without `$apply`, or of what it does not aggregate).
 *
 * A `DbError` with atscript-db's code `NOT_SUPPORTED` (the adapter cannot perform what was asked),
 * which moost-db answers with `400`: the request can avoid it. Its one entry names no `params`, as
 * moost-db's `NOT_SUPPORTED` does, and is coded `NOT_SUPPORTED`, or as the browser client codes the
 * same refusal (`UNSUPPORTED_FIELD_OPERATOR` for a field operator, `CAS_NOT_SUPPORTED` for a
 * version number); the browser client answers a write the entity set does not allow, and a
 * grouped read it cannot answer, with the same body (`dbFailureOf` of `@atscript/odata`).
 */
export class ODataNotSupportedError extends DbError {
  override name = "ODataNotSupportedError";
  /** The adapter method that was called (`insertMany`, `updateOne`, `deleteMany`, `aggregate`, …). */
  readonly operation: string;

  /**
   * @param message why it is refused; by default that the adapter does not support `operation`
   * @param cause the engine's refusal; the entry's `path` is the one an `ODataQueryError` names
   * (the field or control it is about), else empty
   * @param entry the entry's `path` and `code` where the browser client names the same refusal
   * so (a field operator at its field, `UNSUPPORTED_FIELD_OPERATOR`; a version number at `$cas`,
   * `CAS_NOT_SUPPORTED`); by default `NOT_SUPPORTED` at the path above
   */
  // oxlint-disable-next-line max-params
  constructor(
    operation: string,
    entitySet: string,
    message?: string,
    cause?: unknown,
    entry: { path?: string; code?: string } = {},
  ) {
    const text = message ?? `${operation} is not supported by the OData adapter ("${entitySet}")`;
    const path = entry.path ?? (isODataQueryError(cause) ? (cause.path ?? "") : "");
    super(
      "NOT_SUPPORTED",
      [{ path, message: text, code: entry.code ?? "NOT_SUPPORTED" }],
      text,
      cause === undefined ? undefined : { cause },
    );
    this.operation = operation;
  }
}

/** Also true for an `ODataNotSupportedError` created by another copy of this package. */
export function isODataNotSupportedError(value: unknown): value is ODataNotSupportedError {
  return (
    value instanceof ODataNotSupportedError ||
    (value instanceof Error &&
      value.name === "ODataNotSupportedError" &&
      typeof (value as { operation?: unknown }).operation === "string")
  );
}

/**
 * What a Moost server answers for a failure of its own call that `dbFailureOf` leaves to the
 * host: the service could not be reached, refused the server's credentials (`401`, `403`) or a
 * write without a session the CSRF token needs, answered another status, a page or a payload that
 * is no OData answer, or a paging link that leads nowhere: `STORE_FAILED`; the call was aborted
 * (`callTimeout`): `STORE_TIMEOUT`. The server calls the service with credentials it is given,
 * never the caller's own, so each is a fault behind the server, not of the request. A
 * precondition the service demands and its metadata does not declare (`428`, or a `412` to a
 * request without `If-Match`: `etag-required`) is `STORE_FAILED` with a message that says so, its
 * entry coded `PRECONDITION_REQUIRED`.
 */
function serverFailureOf(error: unknown, entitySet: string): ODataDbFailure | undefined {
  if (writeFailureOf(error) === "etag-required") {
    const message =
      `The data service accepts this request only with a precondition (If-Match) that its ` +
      `metadata does not declare for "${entitySet}": nothing was applied`;
    const failure = storeFailure("STORE_FAILED");
    return { ...failure, message, entries: [{ path: "", message, code: "PRECONDITION_REQUIRED" }] };
  }
  if (isODataError(error)) {
    return storeFailure(error.kind === "aborted" ? "STORE_TIMEOUT" : "STORE_FAILED");
  }
  if (isODataServiceError(error) || isODataPayloadError(error)) return storeFailure("STORE_FAILED");
  return undefined;
}

/**
 * Turns what the OData engine throws into the `DbError` the atscript-db stack expects, with the
 * original as `cause`:
 *
 * - every failure `dbFailureOf` of `@atscript/odata` maps (the one mapping both hosts answer
 *   with): `NOT_SUPPORTED` for what OData or the entity set cannot do (a write the set does not
 *   allow, a grouped read it cannot answer, what OData v2 cannot express) and for a `405` or `501`
 *   of the service (its messages by field); `INVALID_QUERY` for a
 *   read or write the engine refused (moost-db's codes on the entries: `UNKNOWN_FIELD`,
 *   `FIELD_NOT_PERMITTED`, …; a refused write keeps the engine's code), a value that cannot be
 *   written, a read past `maxPages` (on `$limit`) and a `400` of the service (its messages by
 *   field); `CONFLICT` for a `409` of the service; `SERIALIZATION_FAILURE` for a write that met a
 *   change between reading the entity's ETag and writing on every attempt; `STORE_THROTTLED`
 *   (`params.retryAfter`), `STORE_TIMEOUT` and `STORE_FAILED` for the service's `429`, `504` and
 *   other `5xx`
 * - every other failure of the service, which `dbFailureOf` leaves to the host: `STORE_FAILED`
 *   (it could not be reached, refused the server's credentials or a write without a session,
 *   demanded a precondition its metadata does not declare (`PRECONDITION_REQUIRED` on the entry),
 *   answered another status or no OData answer; a `404` is one of them: a key read never gets here
 *   with it, the engine answers that with "no entity", and the adapter answers a write by key that
 *   meets one with "nothing matched"), `STORE_TIMEOUT` (the call was aborted)
 *
 * moost-db answers the `STORE_*` codes `502`, `504` and `429` (with `Retry-After`) and logs every
 * `5xx` with the cause; their messages are generic, what the service said stays in the cause.
 * Anything else (a `DbError`, an error of the `init` hook, a bug) is returned as it is.
 *
 * @param model the service model, which maps the targets of the service's messages to field paths
 * @param parameters of a failed operation call: the parameters of the operation (`runParameters`
 * of `@atscript/odata`), whose messages are then reported at the parameter they name
 */
export function toDbError(
  error: unknown,
  entitySet: string,
  model?: ServiceModel,
  parameters?: readonly string[],
): unknown {
  const failure =
    dbFailureOf(error, { model, entitySet, parameters }) ?? serverFailureOf(error, entitySet);
  if (!failure) return error;
  return new DbError(failure.code, failure.entries, failure.message, { cause: error });
}

/**
 * What `runOperation` answered, or threw, with each error mapped as a call on its row alone: the
 * one rule of the space's and a table's `callOperation`. A `412` on the caller's own version token
 * (the row carries `token`: the entity changed since the caller read it) is `null`, the row's
 * version mismatch for the caller to answer: one row resolves `null`, a row of several is
 * `{ index, error: null }` in `failed`. A row the service has no entity for (the ETag read finds
 * none, or the call is answered `404` or `410`) is a `DbError` `NOT_FOUND`; every other failure is
 * mapped by {@link toDbError}, as a refused `changeSet` run of several rows is.
 *
 * @param context `token`, the field the rows carry the version token in, where the call sends it
 * as `If-Match` (`sendsRowToken`; none: no `null`); the entity set, the model and the operation's
 * `parameters` (`runParameters`) that map the targets of the service's messages
 */
export async function operationAnswer(
  running: Promise<ODataCallAnswer>,
  rows: readonly Record<string, unknown>[] = [],
  context: {
    token?: string;
    entitySet: string;
    model?: ServiceModel;
    parameters?: readonly string[];
  },
): Promise<ODataCallAnswer | null> {
  const { token, entitySet, model, parameters } = context;
  const mapped = (error: unknown, row: Record<string, unknown> | undefined) => {
    const failure = writeFailureOf(error);
    // The row carries the caller's token: a `412` on it is its version mismatch.
    const carried = token !== undefined && typeof row?.[token] === "string" && row[token] !== "";
    if (carried && failure === "changed") return null;
    if (row !== undefined && failure === "not-found") {
      return new DbError("NOT_FOUND", [{ path: "", message: "Not found" }], "Not found", {
        cause: error,
      });
    }
    return toDbError(error, entitySet, model, parameters);
  };
  let answer: ODataCallAnswer;
  try {
    answer = await running;
  } catch (error) {
    const failure = mapped(error, rows.length === 1 ? rows[0] : undefined);
    if (failure === null) return null;
    throw failure;
  }
  if (answer.failed) {
    answer.failed = answer.failed.map(({ index, error }) => ({
      index,
      error: mapped(error, rows[index]),
    }));
  }
  return answer;
}
