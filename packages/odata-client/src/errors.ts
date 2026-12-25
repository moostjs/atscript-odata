import {
  ClientError,
  ClientValidationError,
  TransportError,
  VersionMismatchError,
  type ServerError,
} from "@atscript/db-client";
import {
  dbFailureOf,
  isODataError,
  isODataPayloadError,
  isODataServiceError,
  messageEntries,
  messagePath as corePath,
  rowsFailure,
  ODataError,
  type ODataMessageContext,
} from "@atscript/odata";
import { ValidatorError } from "@atscript/typescript/utils";

/** One entry of a `ClientError` body's `errors` list. */
export type ODataClientErrorEntry = NonNullable<ServerError["errors"]>[number];

/**
 * The codes this package puts into a `ClientError` body by itself. A failure of the engine a
 * Moost server answers with a `DbError` carries the code moost-db answers it with (`dbFailureOf`
 * of `@atscript/odata`: `INVALID_QUERY`, `NOT_SUPPORTED`, `CONFLICT`); any other error the
 * service answered carries the service's own code.
 *
 * - `NOT_SUPPORTED` (400): the client does not implement the operation yet, the entity set does
 *   not allow the write (`NOT_INSERTABLE`, …, of `writeRefusal`) or cannot answer the grouped
 *   read (the engine's `UNSUPPORTED_AGGREGATE`), or OData v2 cannot express the read
 *   (`UNSUPPORTED_ON_V2`: a filter or sort of a relation), as moost-db answers the core's
 *   `NOT_SUPPORTED`
 * - `INSERT_ONLY` (400): an update, replace or remove of a table marked `@db.table.appendOnly`, as
 *   Atscript DB refuses it
 * - `UNEXPECTED_CONTENT` (401): the service answered with an HTML page where data was asked for,
 *   or with a redirect where a write was sent (never followed), which is what a login or
 *   single-sign-on redirect leads to
 * - `CAS_NOT_SUPPORTED` (on the entry of a 400 `NOT_SUPPORTED`): a write carries a `$cas` that is
 *   not the entity set's version token: an insert, an entity set that declares no optimistic
 *   concurrency, an integer version, or a `$cas` that differs from the token the row carries
 * - `UNSUPPORTED_ARRAY_OPERATOR` (on the entry of a 400 `NOT_SUPPORTED`): a patch changes part
 *   of a collection (`$insert`, `$update`, `$upsert`, `$remove`); OData replaces a collection as a
 *   whole
 * - `UNSUPPORTED_FIELD_OPERATOR` (on the entry of a 400 `NOT_SUPPORTED`): a patch computes a value
 *   (`$inc`, `$dec`, `$mul`)
 * - `NOT_FOUND` (404): `remove` of an entity that does not exist, an update or replace with a
 *   version token of one, and every call of an entity set the live service no longer has, with
 *   moost-db's body (`notFoundError()`)
 * - `VERSION_MISMATCH` (409, a `VersionMismatchError`): an update or replace with the caller's
 *   version token met a change (the service answered `412 Precondition Failed`), with moost-db's
 *   body: `kind: "version_mismatch"` and the entity's current token, read after the `412`
 * - `FIELD_HOST_COMPUTED` (400, on the body and its entry, `params: { field, op }`): a view's
 *   `@db.compute.host` field in a filter (an aggregate's `$where` too), `$sort`, `$groupBy`,
 *   `$having`, an aggregate, a calendar bucket or a grouped `$select`, as moost-db refuses it; the
 *   field exists only after the read
 */
export type ODataClientErrorCode =
  | "FIELD_HOST_COMPUTED"
  | "NOT_SUPPORTED"
  | "INSERT_ONLY"
  | "UNEXPECTED_CONTENT"
  | "CAS_NOT_SUPPORTED"
  | "UNSUPPORTED_ARRAY_OPERATOR"
  | "UNSUPPORTED_FIELD_OPERATOR"
  | "NOT_FOUND"
  | "VERSION_MISMATCH";

/**
 * What an error is about, for mapping service message targets to field paths: the core's message
 * context (model, entity set, an operation's parameters) and the client's URL.
 */
export interface ODataClientErrorContext extends ODataMessageContext {
  /** The URL the client is known by, named in a `TransportError` that has no request of its own. */
  url?: string;
}

function body(
  statusCode: number,
  message: string,
  code: string | undefined,
  errors: ODataClientErrorEntry[],
): ServerError {
  return code === undefined
    ? { message, statusCode, errors }
    : { message, statusCode, code, errors };
}

/** The error of an operation the client does not implement yet: `400`, `NOT_SUPPORTED`. */
export function unsupportedOperation(operation: string, entitySet: string): ClientError {
  return new ClientError(
    400,
    body(
      400,
      `"${operation}" is not supported on the OData entity set "${entitySet}" yet`,
      "NOT_SUPPORTED" satisfies ODataClientErrorCode,
      [],
    ),
  );
}

/**
 * A write through a view without `@db.view.writable`: `400`, `NOT_SUPPORTED`, before any call.
 */
export function readOnlyView(operation: string, view: string): ClientError {
  return new ClientError(
    400,
    body(
      400,
      `"${operation}" is not supported: the view "${view}" takes no writes (it is not @db.view.writable)`,
      "NOT_SUPPORTED" satisfies ODataClientErrorCode,
      [],
    ),
  );
}

/**
 * An update, replace or remove of an `@db.table.appendOnly` table: `400`, `INSERT_ONLY`, before
 * any call, with the text and the entry a Moost server answers. The text is Atscript DB's
 * (`assertInsertOnly`, which it does not export).
 */
export function insertOnly(operation: "update" | "replace" | "remove", table: string): ClientError {
  const reason = operation === "remove" ? "deleted" : "updated or replaced";
  const message = `Table "${table}" is insert-only (@db.table.appendOnly): its rows are not ${reason}`;
  const code = "INSERT_ONLY" satisfies ODataClientErrorCode;
  return new ClientError(400, body(400, message, code, [{ path: "", message, code }]));
}

/** Where a host field is used, as moost-db's `FIELD_HOST_COMPUTED` names it in `params.op`. */
export type HostFieldUse =
  | "filter"
  | "sort"
  | "groupBy"
  | "having"
  | "aggregate"
  | "bucket"
  | "groupedSelect";

const HOST_FIELD_USES: Record<HostFieldUse, string> = {
  filter: "a filter",
  sort: "$sort",
  groupBy: "$groupBy",
  having: "$having",
  aggregate: "an aggregate",
  bucket: "a calendar bucket",
  groupedSelect: "a grouped $select",
};

/**
 * A view's host field used where a read cannot use it, as moost-db refuses it: `400`,
 * `FIELD_HOST_COMPUTED` with `params: { field, op }` on the body and its one entry.
 */
export function hostFieldRefused(field: string, use: HostFieldUse): ClientError {
  const message = `Field "${field}" is computed by the host after the read and cannot be used in ${HOST_FIELD_USES[use]}`;
  const params = { field, op: use };
  const code = "FIELD_HOST_COMPUTED" satisfies ODataClientErrorCode;
  return new ClientError(400, {
    message,
    statusCode: 400,
    code,
    params,
    errors: [{ path: field, message, code, params }],
  } as ServerError);
}

/** A `$select` that both includes and excludes fields, refused as a Moost server refuses it. */
export function mixedSelect(): ClientError {
  const message = "Mixed inclusion/exclusion $select maps are not supported";
  const code = "INVALID_QUERY";
  return new ClientError(400, body(400, message, code, [{ path: "$select", message, code }]));
}

/**
 * A write the client refuses before any call, as a Moost server refuses what it cannot write:
 * `400` `NOT_SUPPORTED`, one entry at `path` carrying the specific `code`.
 */
export function writeRefused(
  code: "CAS_NOT_SUPPORTED" | "UNSUPPORTED_ARRAY_OPERATOR" | "UNSUPPORTED_FIELD_OPERATOR",
  path: string,
  message: string,
): ClientError {
  return new ClientError(400, body(400, message, "NOT_SUPPORTED", [{ path, message, code }]));
}

/**
 * What moost-db answers for a row that does not exist, or a table it refuses (`notFoundError()`):
 * `404`, `{ message: "Not found", statusCode: 404, code: "NOT_FOUND" }`.
 */
export function notFound(): ClientError {
  return new ClientError(404, {
    message: "Not found",
    statusCode: 404,
    code: "NOT_FOUND" satisfies ODataClientErrorCode,
  });
}

/**
 * What `@atscript/db-client` throws for moost-db's answer to a write with a stale version token:
 * a `VersionMismatchError` with moost-db's body (`409`, `code: "VERSION_MISMATCH"`,
 * `kind: "version_mismatch"`, the entity's current token as `currentVersion` and in `params`).
 */
export function versionMismatch(currentVersion: string | undefined): VersionMismatchError {
  return new VersionMismatchError(409, {
    message: "version_mismatch",
    statusCode: 409,
    code: "VERSION_MISMATCH" satisfies ODataClientErrorCode,
    params: currentVersion === undefined ? {} : { currentVersion },
    kind: "version_mismatch",
    ...(currentVersion === undefined ? {} : { currentVersion }),
  } as ServerError);
}

/**
 * What db-client's preflight throws for a payload its type rejects, from the validator's error of
 * an operation's parameters: a `ClientValidationError` (400) with one entry per message, the
 * path, the message, and the code and `params` where the validator gave them.
 */
function validationError(error: ValidatorError): ClientValidationError {
  return new ClientValidationError(
    error.errors.map(({ path, message, code, params }) => {
      const entry: ODataClientErrorEntry = { path, message };
      if (code !== undefined) entry.code = code;
      if (params !== undefined) entry.params = params;
      return entry;
    }),
  );
}

/** `entries` with `[index]` in front of every path, as db-client words the rows of an array. */
function indexed(entries: ODataClientErrorEntry[], index: number): ODataClientErrorEntry[] {
  return entries.map((entry) => ({
    ...entry,
    path: entry.path ? `[${index}].${entry.path}` : `[${index}]`,
  }));
}

/**
 * The error of row `index` of an array write: the paths of a `ClientError` gain the row's index
 * (`[2].Country`), as db-client's preflight reports them, its `cause` kept. Anything else comes
 * back unchanged.
 */
export function atRow(error: unknown, index: number): unknown {
  if (!(error instanceof ClientError)) return error;
  const errors = indexed(error.errors, index);
  if (error instanceof ClientValidationError) {
    return causedAs(new ClientValidationError(errors), error);
  }
  if (error instanceof VersionMismatchError) {
    return causedAs(new VersionMismatchError(error.status, { ...error.body, errors }), error);
  }
  return causedAs(new ClientError(error.status, { ...error.body, errors }), error);
}

/**
 * The error of a request on several rows where rows failed (an operation on rows, an array
 * insert), as a Moost server answers it: the first failed row's error (its class, status and
 * code), its message and entries those of `rowsFailure` of `@atscript/odata` (every failed row's
 * entries at that row, `[i]`, `[i].Note`, and an `INSERTED` entry for each row `created`). Anything
 * but `ClientError`s: the first failed row's error.
 *
 * @param total how many rows the request held
 */
export function rowsFailed(
  total: number,
  failed: readonly { index: number; error: unknown }[],
  created: readonly { index: number; insertedId: unknown }[] = [],
): unknown {
  const first = failed[0]!.error;
  if (!failed.every(({ error }) => error instanceof ClientError)) return first;
  const { message, entries } = rowsFailure(
    total,
    failed.map(({ index, error }) => {
      const { body, errors } = error as ClientError;
      const { code, params } = body as ServerError & { params?: Record<string, unknown> };
      return {
        index,
        message: body.message,
        entries: errors,
        ...(code === undefined ? {} : { code }),
        ...(params === undefined ? {} : { params }),
      };
    }),
    created,
  );
  const { status, body } = first as ClientError;
  const answer = { ...body, message, errors: entries };
  return causedAs(
    first instanceof VersionMismatchError
      ? new VersionMismatchError(status, answer)
      : new ClientError(status, answer),
    first as ClientError,
  );
}

/**
 * Maps the target of a service message to a field path of the entity set: `@atscript/odata`'s
 * `messagePath`, the rule both hosts use. `CompanyCode`, `/OrderSet('1')/NetAmount`,
 * `Items(ItemNo='10')/Quantity` and `_it/Address/City` become `CompanyCode`, `NetAmount`,
 * `Items.Quantity` and `Address.City`; a target that names no property of the entity type, and a
 * pseudo target like `/#TRANSIENT#`, yield `""`.
 */
export function messagePath(
  target: string | undefined,
  context: ODataClientErrorContext = {},
): string {
  return corePath(target, context);
}

/**
 * Awaits what a call shares with other calls (the connection of its service), and gives up when
 * the call's own signal aborts: the call rejects as an aborted one, the others go on.
 */
export function unlessAborted<T>(
  shared: Promise<T>,
  signal: AbortSignal | undefined,
  url: string,
): Promise<T> {
  if (!signal) return shared;
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      const cause: unknown = signal.reason;
      const timedOut = cause instanceof Error && cause.name === "TimeoutError";
      const message = timedOut ? "The request timed out" : "The request was aborted";
      const request = { method: "GET", url };
      reject(new ODataError({ kind: "aborted", status: 0, message, request, cause }));
    };
    shared.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** A cause db-client's `TransportError.aborted` recognizes. */
function abortCause(error: ODataError): unknown {
  const name = (error.cause as { name?: unknown } | undefined)?.name;
  if (name === "AbortError" || name === "TimeoutError") return error.cause;
  const cause = new Error(error.message, { cause: error.cause ?? error });
  cause.name = /timed out/i.test(error.message) ? "TimeoutError" : "AbortError";
  return cause;
}

/**
 * A page where data was asked for, or a redirect of a write (`hint: "redirected"`): what a login
 * or single-sign-on redirect leads to.
 */
function isLoginLike(error: ODataError): boolean {
  if (error.hint === "redirected") return true;
  const type = error.headers["content-type"] ?? "";
  return (
    /html/i.test(type) ||
    (typeof error.body === "string" &&
      /^\uFEFF?\s*<(?:!doctype\s+html|html[\s>])/i.test(error.body))
  );
}

function fromODataError(
  error: ODataError,
  context: ODataClientErrorContext,
): ClientError | TransportError {
  const { method, url } = error.request;
  switch (error.kind) {
    case "network":
      return new TransportError(method, url, error.message, error.cause ?? error);
    case "aborted":
      return new TransportError(method, url, error.message, abortCause(error));
    case "unexpected-content":
      // Anything but a page or a redirect (a body declared as JSON that is none) is an answer
      // without a verdict.
      return isLoginLike(error)
        ? new ClientError(
            401,
            body(401, error.message, "UNEXPECTED_CONTENT" satisfies ODataClientErrorCode, []),
          )
        : new TransportError(method, url, error.message, error);
    default:
      return new ClientError(
        error.status,
        // The service's messages by field, by the rule both hosts follow.
        body(error.status, error.message, error.code, messageEntries(error, context)),
      );
  }
}

/**
 * `client` with the engine's error as its `cause`, as a server's `DbError` carries it: not
 * enumerable, so the error's body and its JSON stay what a Moost server answers.
 */
function withCause<E extends ClientError>(client: E, cause: unknown): E {
  Object.defineProperty(client, "cause", {
    value: cause,
    enumerable: false,
    writable: true,
    configurable: true,
  });
  return client;
}

/** `client`, a copy of `error` (a row's error re-worded), with the `cause` `error` carries. */
function causedAs<E extends ClientError>(client: E, error: ClientError): E {
  return Object.hasOwn(error, "cause") ? withCause(client, error.cause) : client;
}

/**
 * Turns what the OData engine throws into what `@atscript/db-client` throws, so an application
 * handles both backends with one `instanceof ClientError` / `instanceof TransportError` branch.
 * The error to throw is returned; an error that is already one of db-client's, and any error this
 * package does not know, comes back unchanged.
 *
 * A failure a Moost server answers with a `DbError` (`dbFailureOf` of `@atscript/odata`, the one
 * mapping both hosts use) is the `ClientError` a Moost server's answer becomes: the status
 * moost-db answers the code with and its body (`message`, `statusCode`, `code`, `errors`). The
 * engine's error is its `cause` (not enumerable, outside the body): what the service said behind
 * a generic `STORE_*` message.
 *
 * | Thrown by the engine                                           | Result                                                                    |
 * | -------------------------------------------------------------- | ------------------------------------------------------------------------- |
 * | `ODataQueryError` `UNSUPPORTED_AGGREGATE`, `UNSUPPORTED_ON_V2` | `ClientError` 400, `NOT_SUPPORTED`                                        |
 * | `ODataWriteError` of `writeRefusal` (`NOT_INSERTABLE`, …)      | `ClientError` 400, `NOT_SUPPORTED`                                        |
 * | `ODataQueryError` (other)                                      | `ClientError` 400, `INVALID_QUERY`; `UNKNOWN_FIELD`, … on the entry       |
 * | `ODataWriteError` (other)                                      | `ClientError` 400, `INVALID_QUERY`; the engine's code on the entry        |
 * | `ODataValueError`                                              | `ClientError` 400, `INVALID_QUERY`, the property                          |
 * | `ODataServiceError` `PAGE_LIMIT`                               | `ClientError` 400, `INVALID_QUERY` on `$limit`                            |
 * | `ODataError` `400`                                             | `ClientError` 400, `INVALID_QUERY`, the service's messages by field       |
 * | `ODataError` `409`                                             | `ClientError` 409, `CONFLICT`, as for `400`                               |
 * | `ODataError` `405`, `501`                                      | `ClientError` 400, `NOT_SUPPORTED`, the service's messages by field       |
 * | `ODataError` `412` (the last attempt of a last-write-wins write) | `ClientError` 503, `SERIALIZATION_FAILURE`                              |
 * | `ODataError` `429`                                             | `ClientError` 429, `STORE_THROTTLED`, `params.retryAfter` on the entry    |
 * | `ODataError` `504`                                             | `ClientError` 504, `STORE_TIMEOUT`                                        |
 * | `ODataError` `5xx` (other than `501`)                          | `ClientError` 502, `STORE_FAILED`                                         |
 * | `ODataError` `http` / `csrf` (other)                           | `ClientError` with the HTTP status, the service's code and messages       |
 * | `ODataError` `unexpected-content`, an HTML page or a redirect  | `ClientError` 401, `UNEXPECTED_CONTENT`                                   |
 * | `ODataError` `unexpected-content`, otherwise                   | `TransportError`: a `2xx` answer that cannot be read                      |
 * | `ODataError` `network` / `aborted`                             | `TransportError` (`aborted` is `true` for an aborted call)                |
 * | `ODataServiceError` (other), an unreadable body                | `TransportError`: the service answered, the answer is not usable          |
 * | `ValidatorError` (an operation's parameters, `runOperation`)   | `ClientValidationError` (400): the validator's entries, nothing sent      |
 *
 * The browser calls the service with the user's own session: a `401` or `403` is the user's, and
 * reaches the caller as it is (a Moost server answers its own credentials' refusal `502`). The
 * failures a write maps by itself (a version mismatch of the caller's token, a missing entity) are
 * the client's business, not this function's.
 */
export function toClientError(error: unknown, context: ODataClientErrorContext = {}): unknown {
  if (error instanceof ClientError || error instanceof TransportError) return error;
  if (error instanceof ValidatorError) return validationError(error);
  const failure = dbFailureOf(error, context);
  if (failure) {
    const { status, message, code, entries } = failure;
    return withCause(new ClientError(status, body(status, message, code, entries)), error);
  }
  if (isODataError(error)) return fromODataError(error, context);
  if (isODataServiceError(error)) {
    // The call it is about where it has one (a write the service refused), else the read's.
    const { method, url } = isODataError(error.cause)
      ? error.cause.request
      : { method: "GET", url: error.link ?? context.url ?? "" };
    return new TransportError(method, url, error.message, error);
  }
  if (isODataPayloadError(error)) {
    return new TransportError("GET", context.url ?? "", error.message, error);
  }
  return error;
}
