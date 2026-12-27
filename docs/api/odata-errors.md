---
outline: [2, 3]
---

# `@atscript/odata`: Errors and Messages

For code that catches a failed call: a script, a job, a controller of your own, or a host. This page holds the error classes of `@atscript/odata`, the functions that tell failures apart, and the messages an SAP® service or another one sends with an answer. What the two hosts make of them, for a page or an HTTP client, is on the [Errors](/guide/errors) page of the guide.

| For                                             | Exports                                                                                                                                                                                                                                                                 |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Errors](#errors): the classes and their guards | [`ODataError`](#odataerror), [`ODataQueryError`](#odataqueryerror), [`ODataWriteError`](#odatawriteerror), [`ODataServiceError`](#odataserviceerror), [`ODataValueError`](#odatavalueerror), [`ODataPayloadError`](#odatapayloaderror), [`isODataError`](#isodataerror) |
| What a failed write means                       | [`writeFailureOf`](#writefailureof), [`isNotFoundError`](#isnotfounderror), [`isConcurrencyError`](#isconcurrencyerror)                                                                                                                                                 |
| Send a write again, or in Atscript DB's terms   | [`retryWhileChanged`](#retrywhilechanged), [`completePatch`](#completepatch), [`changeByKey`](#changebykey)                                                                                                                                                             |
| Answer as Moost DB does                         | [`dbFailureOf`](#dbfailureof), [`storeFailure`](#storefailure), [`rowsFailure`](#rowsfailure)                                                                                                                                                                           |
| [Messages](#messages) by field                  | [`messageEntries`](#messageentries), [`messagePath`](#messagepath), [`hasMessageTarget`](#hasmessagetarget), [`ODataMessage`](#odatamessage)                                                                                                                            |

A type that belongs to one of them is declared in its entry.

## Errors

Every error class has an `is…` guard that is also true for an instance created by another copy of the package; prefer the guards over `instanceof`.

### `ODataError`

```ts
class ODataError extends Error {
  readonly name: "ODataError";
  readonly kind: ODataErrorKind;
  /** HTTP status; 0 when there was no response. */
  readonly status: number;
  /** Error code of the service. */
  readonly code?: string;
  /** v4: what the leading error refers to. */
  readonly target?: string;
  readonly severity?: string;
  /** The detail messages the service listed, in its order. */
  readonly details: ODataMessage[];
  readonly body: unknown;
  readonly headers: Record<string, string>;
  /** The HTTP call that failed (the token fetch for a failed CSRF fetch). */
  readonly request: ODataRequestLine;
  readonly hint?: ODataErrorHint;
  /** Set when the request was part of a `$batch` changeset the service refused as a whole. */
  readonly changeset?: ODataChangesetFailure;
  /** v4 `$batch`: the Content-ID the error itself names (`@Core.ContentID`, as SAP CAP writes it). */
  readonly contentId?: string;
  constructor(init: ODataErrorInit);
}

interface ODataErrorInit {
  kind: ODataErrorKind;
  message: string;
  status: number;
  request: ODataRequestLine;
  cause?: unknown;
  // optional, as above: code, target, severity, details, body, headers, hint, changeset, contentId
}

type ODataErrorKind = "http" | "network" | "aborted" | "unexpected-content" | "csrf";
type ODataErrorHint = "session-required" | "batch-unsupported" | "redirected";

interface ODataRequestLine {
  method: string;
  url: string;
  /** The If-Match the call was sent with: `*`, an ETag, or none. */
  ifMatch?: string;
}

interface ODataChangesetFailure {
  /** How many requests the changeset held: each rejects with this error. */
  size: number;
  /** v4: the request's Content-ID; its `details` are then the messages naming it or none. */
  contentId?: string;
}
```

The HTTP exchange failed. `kind` says how:

| `kind`               | What happened                                                                                                                                                                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `http`               | A status outside `2xx`.                                                                                                                                                                                                                                     |
| `csrf`               | The CSRF token was still refused after a fresh fetch.                                                                                                                                                                                                       |
| `unexpected-content` | The answer is not what was asked for: a `2xx` with other content, typically a login page; a redirect answering an unsafe request (status `3xx`, `0` in a browser, with `hint: "redirected"`); a part of a `$batch` answer that cannot be read (status `0`). |
| `network`            | No answer: connection, DNS, CORS, TLS.                                                                                                                                                                                                                      |
| `aborted`            | The signal fired or the call timed out.                                                                                                                                                                                                                     |

`hint` says what to do about some of them:

| `hint`              | Meaning                                                                                                                                                                                                                      |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session-required`  | A write ran without a session, so the cookie its CSRF token is bound to was lost.                                                                                                                                            |
| `batch-unsupported` | A `$batch` was answered `404`, `405` or `501`: the service has no batch endpoint, send the requests one by one.                                                                                                              |
| `redirected`        | An unsafe request was answered with a redirect. A write or a `$batch` is never sent on to another address, while `GET` and `HEAD` follow redirects. Sign in again: the browser client answers it `401` `UNEXPECTED_CONTENT`. |

- `request` names the call, with the `If-Match` it carried, which tells a `412` apart ([`writeFailureOf`](#writefailureof)): to an ETag a change, to `*` an entity gone, to none a precondition the service demands.
- `changeset` is set on the error of each request of a `$batch` changeset the service refused as a whole: none of them was applied, and each carries the same status and message.

### `ODataQueryError`

```ts
class ODataQueryError extends Error {
  readonly name: "ODataQueryError";
  readonly code: ODataQueryErrorCode;
  /** The property, navigation or control the error is about. */
  readonly path?: string;
  /** Of an UNSUPPORTED_AGGREGATE: why, where Atscript DB has a code for it (see dbFailureOf). */
  readonly reason?: ODataAggregateReason;
  constructor(
    code: ODataQueryErrorCode,
    message: string,
    details?: { path?: string; reason?: ODataAggregateReason; cause?: unknown },
  );
}

type ODataQueryErrorCode =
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

type ODataAggregateReason =
  | "function"
  | "condition"
  | "fieldList"
  | "expression"
  | "twoLevels"
  | "search";
```

A read cannot be turned into an OData request: the name is unknown (`UNKNOWN_*`), OData or this OData version cannot express it (`UNSUPPORTED_*`), the model says the set does not allow it (`NOT_*`), or a value does not fit its type. Thrown before any request. The codes are stable.

### `ODataWriteError`

```ts
class ODataWriteError extends Error {
  readonly name: "ODataWriteError";
  readonly code: ODataWriteErrorCode;
  /** A payload path (Items.0.Product), a parameter, an entity set or an operation. */
  readonly path?: string;
  constructor(
    code: ODataWriteErrorCode,
    message: string,
    details?: { path?: string; cause?: unknown },
  );
}

type ODataWriteErrorCode =
  | "UNKNOWN_ENTITY_SET"
  | "UNKNOWN_PROPERTY"
  | "UNKNOWN_NAVIGATION"
  | "UNKNOWN_OPERATION"
  | "UNKNOWN_PARAMETER"
  | "NOT_INSERTABLE"
  | "NOT_UPDATABLE"
  | "NOT_DELETABLE"
  | "NOT_ADDRESSABLE"
  | "DRAFT_NOT_SUPPORTED"
  | "DRAFT_LOCKED"
  | "UNSUPPORTED_DEEP_UPDATE"
  | "UNSUPPORTED_NAVIGATION"
  | "UNSUPPORTED_PARAMETER"
  | "UNSUPPORTED_IN_CHANGESET"
  | "MISSING_PARAMETER"
  | "AMBIGUOUS_OPERATION"
  | "INVALID_BINDING"
  | "INVALID_VALUE"
  | "INVALID_KEY"
  | "DECLARED_PARAMETER"
  | "OPERATION_GONE"
  | "CHANGESET_WITHOUT_BATCH";
```

A write or operation call cannot be turned into a request: the model refuses it or the payload does not fit. Thrown before any request. `UNSUPPORTED_IN_CHANGESET`: a function was queued in a `$batch` [changeset](./odata#odatachangeset), which holds writes and actions only. From [`runOperation`](./odata#runoperation):

| Code                      | Meaning                                                                                                                                                                                                                                                        |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DECLARED_PARAMETER`      | `extra` names a parameter the operation declares: give it in `params`.                                                                                                                                                                                         |
| `OPERATION_GONE`          | The live service no longer has the operation the build was made for (a refusal of a source created with `verdicts`).                                                                                                                                           |
| `CHANGESET_WITHOUT_BATCH` | An operation called on several rows as one changeset (`changeSet`) with no `$batch` to send it in (`batch: false`, a service without `$batch`): one call after the other cannot be applied all or none. [`dbFailureOf`](#dbfailureof) answers `NOT_SUPPORTED`. |

Of a write to a draft-enabled set ([Draft-enabled Sets](/guide/drafts)):

- `DRAFT_NOT_SUPPORTED`: the draft steps cannot carry the write (a root created only through a NewAction, a child row with no way to its root). Thrown before any request.
- `DRAFT_LOCKED`: a draft or lock of the service blocks the write (someone else's, or an own one the host does not discard), with the service's message (the browser client's for an own draft) and the service's answer as its `cause`.

A write whose draft another save of the same user replaced while it ran is `DRAFT_LOCKED` too ([Two saves at once](/guide/drafts#two-saves-at-once)): it may be stored all the same. Its message ends with the service's own text, if the answer had one.

### `ODataServiceError`

```ts
class ODataServiceError extends Error {
  readonly name: "ODataServiceError";
  readonly code: ODataServiceErrorCode;
  /** The paging link the error is about, as sent. */
  readonly link?: string;
  constructor(
    code: ODataServiceErrorCode,
    message: string,
    details?: { link?: string; cause?: unknown },
  );
}

type ODataServiceErrorCode = "PAGE_LIMIT" | "PAGING_LINK" | "IF_MATCH_REFUSED";
```

A call the engine gave up on: a read past `maxPages` pages (`PAGE_LIMIT`) or along a paging link that leads nowhere in the service (`PAGING_LINK`), or a write by key the service refuses whatever is sent (`IF_MATCH_REFUSED`: its read found the entity without an ETag, the service answered the `If-Match: *` sent instead with `412`, and a further read finds the entity there; the `412` is the `cause`). The Moost server answers it `502` `STORE_FAILED` (`PAGE_LIMIT`: `400` `INVALID_QUERY`), the browser client a `TransportError`.

### `ODataValueError`

```ts
class ODataValueError extends Error {
  readonly name: "ODataValueError";
  readonly code: ODataValueErrorCode;
  readonly edmType?: string;
  readonly property?: string;
  constructor(
    code: ODataValueErrorCode,
    message: string,
    details?: { edmType?: string; property?: string },
  );
}

type ODataValueErrorCode = "INVALID_VALUE" | "MISSING_KEY";
```

A value cannot be written as an OData literal or payload value of its type, or a key property is missing.

### `ODataPayloadError`

```ts
class ODataPayloadError extends Error {
  readonly name: "ODataPayloadError";
  readonly code: "INVALID_PAYLOAD";
}
```

A response body without the envelope its OData version prescribes: a collection or an entity that is none (a collection answer is no entity), an operation's v4 value without `value`.

### `isODataError`

```ts
function isODataError(value: unknown): value is ODataError;
function isODataQueryError(value: unknown): value is ODataQueryError;
function isODataWriteError(value: unknown): value is ODataWriteError;
function isODataServiceError(value: unknown): value is ODataServiceError;
function isODataValueError(value: unknown): value is ODataValueError;
function isODataPayloadError(value: unknown): value is ODataPayloadError;
```

The guards of the classes above (`isODataQueryError`, `isODataWriteError`, `isODataServiceError`, `isODataValueError`, `isODataPayloadError` share this entry).

### `writeFailureOf`

```ts
function writeFailureOf(error: unknown): ODataWriteFailure | undefined;

type ODataWriteFailure = "not-found" | "changed" | "etag-required";
```

Classifies a failed write by its HTTP status and, for a `412`, the `If-Match` the request carried (`ODataError.request.ifMatch`):

- `not-found`: `404`, `410`, and a `412` to `If-Match: *`, which holds for any entity that exists. The entity is gone.
- `changed`: `412` to an ETag. The entity changed since that ETag was read.
- `etag-required`: `428`, or a `412` to a request without `If-Match`. The service wants a precondition and got none.

Two errors are none of them, since they say nothing about what one request addresses:

- a `$batch` answered `404` because the service has no batch endpoint (`hint: "batch-unsupported"`);
- the error of a changeset of several requests (`changeset.size` over 1), whose `404` or `412` to an ETag may be another request's.

So a host neither reads such an error as its own row missing or changed nor sends its write again alone (`retryWhileChanged`).

A `412` to `*` or to no `If-Match` names no ETag that changed, and reads alike in a changeset. [`dbFailureOf`](#dbfailureof) answers a changeset's `412` to `*` as its `404` (`CONFLICT`) and leaves one to no `If-Match` to the host, as a `428`. See [Writes](/guide/writes).

### `isNotFoundError`

```ts
function isNotFoundError(error: unknown): boolean;
```

The service answered that what the request addresses does not exist.

### `isConcurrencyError`

```ts
function isConcurrencyError(error: unknown): boolean;
```

Whether [`writeFailureOf`](#writefailureof) answers `changed` or `etag-required`: a `412` to an ETag or to a request without `If-Match`, or a `428`. Read the entity again before writing. `false` for a `412` to `If-Match: *` (the entity is gone) and for a `412` to an ETag in a changeset of several requests (it may be another request's).

### `retryWhileChanged`

```ts
function retryWhileChanged<T>(attempt: () => Promise<T>): Promise<T>;
```

Sends a last-write-wins write the way both hosts do: `attempt` reads the entity's current ETag and sends the write with it as `If-Match`; while the service answers `412` to that ETag (the entity changed between that read and the write; `writeFailureOf` `changed`), `attempt` runs again, three times in all. Only for an attempt that reads the ETag itself: nothing else changes between two attempts. The last attempt's `412` is thrown, which [`dbFailureOf`](#dbfailureof) answers as `SERIALIZATION_FAILURE`; any other failure is thrown at once. Not for a write with the caller's version token, where a `412` is the caller's version mismatch.

### `completePatch`

```ts
function completePatch(
  patch: Record<string, unknown>,
  type: TAtscriptAnnotatedType,
): Record<string, unknown>;
```

The payload of a partial update for a patch in Atscript DB's terms, as both hosts send it: OData merges a complex value of a `PATCH` or `MERGE` into the stored one, Atscript DB replaces it. `type` is the Atscript type of the entity set.

- An optional member a complex value leaves out (or gives as `undefined`) is `null`, at every level.
- A `@db.writeOnly` member it leaves out stays out, and so does one inside or around a `@db.writeOnly` member: the service keeps it.
- Under `@db.patch.strategy "merge"` whatever a value leaves out stays out, and a value that sets nothing is dropped.
- The top level is sent as given, a collection as a whole. A dot path (`Address.City`) is written into its complex value.

The engine's own `update` sends the patch it is given: call this first when you write through the engine with Atscript DB's meaning.

```ts
import { completePatch } from "@atscript/odata";

await service.update("Suppliers", key, completePatch({ Address: { City: "Boise" } }, Supplier));
```

### `changeByKey`

```ts
function changeByKey(
  write: (etag: string | undefined) => Promise<unknown>,
  options: {
    /** Reads the entity: its ETag ({} when it has none), undefined when it is not there. */
    read: () => Promise<{ etag?: string } | undefined>;
    /** The caller's version token: sent as If-Match, nothing read first (but see conditional). */
    etag?: string;
    /** Without etag: read the entity's ETag right before the write (optimistic concurrency). */
    readEtag?: boolean;
    /** read also checks conditions the entity has to meet, so it runs before every write. */
    conditional?: boolean;
    /** Whether the entity is there, after a write with nothing to send. Default: read. */
    exists?: () => Promise<boolean>;
  },
): Promise<ODataKeyedChange>;

interface ODataKeyedChange {
  /** The entity was there (with etag: still had it); the write was applied or had nothing to send. */
  matched: boolean;
  /** The write was sent and applied. */
  modified: boolean;
  /** After a skipped write with etag: the entity as the read found it (null: not there). */
  current?: { etag?: string } | null;
}
```

Writes one entity by key (an update, a replace, a delete) the way both hosts do, and tells whether it matched. `write(etag)` sends it with `etag` as `If-Match`.

- **With `etag`** (the caller's version token) the write goes once. A `412` or a `404` matches nothing. A write with nothing to send (`skipped`) matches when the entity still has the token.
- **With `readEtag`** the current ETag is read first and sent, `*` for an entity that comes without one. An entity that is not there matches nothing. After a `412` to the ETag it is read and sent again ([`retryWhileChanged`](#retrywhilechanged)).
- **With `conditional`** `read` finds the entity only while it meets the conditions of the write. It runs first in every case; when it finds nothing, nothing is sent. Without `etag` the write carries the ETag of that read (`*` in place of none only with `readEtag`) and is retried as with `readEtag`.
- **With none of them** the write goes once, without `If-Match`.

Without `etag`, a `404` matches nothing, and a write with nothing to send matches when the entity is there. A `412` to the `*` is followed by one more read: entity gone, nothing matches; entity there, the service does not take `*` ([`ODataServiceError`](#odataserviceerror) `IF_MATCH_REFUSED`).

A write the service answers by creating the entity (`created` of [`ODataWriteResult`](./odata#odatawriteresult)) matches nothing. Any other failure is thrown. The two hosts map the outcome to moost-db's answers: `{ matchedCount, modifiedCount }`, `{ deletedCount }`, and for an unmatched write with the token a `404` or a version mismatch.

```ts
import { changeByKey } from "@atscript/odata";

const { matched, modified } = await changeByKey(
  (etag) => service.update("OrderSet", key, { Status: "R" }, { etag }),
  {
    read: async () => {
      const found = await service.readOne({ entitySet: "OrderSet", key });
      return found && { etag: found.etag };
    },
    readEtag: true,
  },
);
```

### `dbFailureOf`

```ts
function dbFailureOf(error: unknown, context?: ODataMessageContext): ODataDbFailure | undefined;

interface ODataDbFailure {
  /** The DbError code of @atscript/db the failure is answered with. */
  code: ODataDbFailureCode;
  /** The status moost-db answers the code with. */
  status: 400 | 409 | 429 | 502 | 503 | 504;
  message: string;
  entries: ODataDbFailureEntry[];
}

type ODataDbFailureCode =
  | "INVALID_QUERY"
  | "NOT_SUPPORTED"
  | ODataAggregateFailureCode
  | "CONFLICT"
  | "SERIALIZATION_FAILURE"
  | ODataStoreFailureCode;

type ODataAggregateFailureCode =
  | "AGG_FN_NOT_SUPPORTED"
  | "AGG_WHERE_NOT_SUPPORTED"
  | "AGG_FIELD_LIST_NOT_SUPPORTED"
  | "AGG_EXPR_NOT_SUPPORTED"
  | "AGG_NESTED_NOT_SUPPORTED"
  | "AGG_SEARCH_NOT_SUPPORTED";

type ODataStoreFailureCode = "STORE_FAILED" | "STORE_TIMEOUT" | "STORE_THROTTLED";

interface ODataDbFailureEntry {
  path: string;
  message: string;
  /** moost-db's code (UNKNOWN_FIELD, …), the engine's, the service's; else the failure's code. */
  code?: string;
  /** Values the message names; { retryAfter } (seconds) on a STORE_* entry. */
  params?: Record<string, unknown>;
}
```

The one mapping of the engine's failures both hosts answer with: `@atscript/db-odata` throws it as a `DbError` (`toDbError`), the browser client as the `ClientError` a Moost server's answer becomes (`toClientError`). `context` maps the targets of the service's messages to field paths.

Both hosts answer such a failure with the same status and entries. The envelope can differ where Moost DB's own controller checks refuse a field before the adapter is asked (its code and wording at the top): branch on the entries' codes.

`undefined` is for a failure each host answers its own way: the service refused the credentials, could not be reached or read, or answered another status (a `428`, or a `412` to `If-Match: *` or to a request without `If-Match` of a single write). A Moost server answers it as `STORE_FAILED` or `STORE_TIMEOUT` (`toDbError`), the browser as what it saw (`toClientError`).

| Thrown                                                                                                                       | `code` (status)                      | Entries                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ODataQueryError` `UNSUPPORTED_AGGREGATE` with a `reason`                                                                    | the `AGG_…` code of the reason (400) | one at the error's path                                                                                                                                                           |
| `ODataQueryError` `UNSUPPORTED_AGGREGATE` without one, `UNSUPPORTED_ON_V2`                                                   | `NOT_SUPPORTED` (400)                | one at the error's path                                                                                                                                                           |
| `ODataWriteError` of [`writeRefusal`](./odata-building-blocks#writerefusal) (`NOT_INSERTABLE`, …), `CHANGESET_WITHOUT_BATCH` | `NOT_SUPPORTED` (400)                | one at `""`                                                                                                                                                                       |
| `ODataWriteError` `DRAFT_LOCKED` (a draft or lock blocks the write)                                                          | `CONFLICT` (409)                     | as for a `409` of the service; one at `""` with `DRAFT_LOCKED` when it gives no code                                                                                              |
| the same, for a draft another save of the user replaced (a `404`, `410` or `412` after Edit)                                 | `CONFLICT` (409)                     | one at `""`, `DRAFT_LOCKED`                                                                                                                                                       |
| any other `ODataQueryError`                                                                                                  | `INVALID_QUERY` (400)                | one: `UNKNOWN_FIELD` or `FIELD_NOT_PERMITTED` (with `params`) at the field, `UNKNOWN_RELATION` at `$with` (`params.relation` the dotted name), else the engine's code at the path |
| any other `ODataWriteError`                                                                                                  | `INVALID_QUERY` (400)                | one at the payload path, the engine's code (`INVALID_VALUE`, …)                                                                                                                   |
| `ODataValueError`                                                                                                            | `INVALID_QUERY` (400)                | one at the property                                                                                                                                                               |
| `ODataServiceError` `PAGE_LIMIT`                                                                                             | `INVALID_QUERY` (400)                | one at `$limit`                                                                                                                                                                   |
| `ODataError` with `hint: "batch-unsupported"` (the service has no `$batch` endpoint: `404`, `405`, `501`)                    | `NOT_SUPPORTED` (400)                | one at `""`: never a missing row                                                                                                                                                  |
| `ODataError` `412` to an ETag, of a changeset of several requests (`changeset.size` over 1)                                  | `SERIALIZATION_FAILURE` (503)        | one at `""`: nothing in the changeset was applied; read the rows again and send the batch again                                                                                   |
| `ODataError` `404`, `410`, or `412` to `If-Match: *`, of a changeset of several requests                                     | `CONFLICT` (409)                     | as for `400`: nothing in the changeset was applied                                                                                                                                |
| `ODataError` `400`                                                                                                           | `INVALID_QUERY` (400)                | the service's messages by field ([`messageEntries`](#messageentries)); its leading message at `""` with its code when it names no field and no detail repeats it                  |
| `ODataError` `409`                                                                                                           | `CONFLICT` (409)                     | as for `400`                                                                                                                                                                      |
| `ODataError` `412` to an ETag                                                                                                | `SERIALIZATION_FAILURE` (503)        | one at `""`, no code: the last attempt of [`retryWhileChanged`](#retrywhilechanged) met a change too                                                                              |
| `ODataError` `413`, `414`, `431` (a body, a URL or headers too large)                                                        | `NOT_SUPPORTED` (400)                | one at `""`, with a generic message: a smaller request may pass, the same one never does                                                                                          |
| `ODataError` `429`                                                                                                           | `STORE_THROTTLED` (429)              | one at `""`, `params.retryAfter` (seconds) from the service's `Retry-After`                                                                                                       |
| `ODataError` `504`                                                                                                           | `STORE_TIMEOUT` (504)                | as for `429`                                                                                                                                                                      |
| `ODataError` other `5xx`                                                                                                     | `STORE_FAILED` (502)                 | as for `429`                                                                                                                                                                      |
| `ODataError` `405`, `501`                                                                                                    | `NOT_SUPPORTED` (400)                | as for `400`: a definite answer (a method the service does not allow, a method, function or query option it does not implement)                                                   |

The `AGG_…` code of each `reason`:

- `function`: `AGG_FN_NOT_SUPPORTED`
- `condition`: `AGG_WHERE_NOT_SUPPORTED`
- `fieldList`: `AGG_FIELD_LIST_NOT_SUPPORTED`
- `expression`: `AGG_EXPR_NOT_SUPPORTED`
- `twoLevels`: `AGG_NESTED_NOT_SUPPORTED`
- `search`: `AGG_SEARCH_NOT_SUPPORTED`

An entry without a code of its own takes the failure's (`INVALID_QUERY`, `NOT_SUPPORTED`, the `STORE_*` codes), as Moost DB fills it in. The `STORE_*` messages are generic: what the service said stays in the error, the `cause` of the host's. Both hosts answer a `412` to a write with the caller's version token as Moost DB answers a version mismatch, without asking this mapping.

### `storeFailure`

```ts
function storeFailure(code: ODataStoreFailureCode, retryAfter?: number): ODataDbFailure;
```

A call the service did not serve, as `dbFailureOf` answers it: one entry at `""` with the code's generic message, and `params.retryAfter` when a wait is given. `toDbError` of `@atscript/db-odata` uses it for the failures only a Moost server answers so (no answer, refused server credentials, an aborted call).

### `rowsFailure`

```ts
function rowsFailure(
  total: number,
  failed: readonly ODataRowFailure[],
  created?: readonly { index: number; insertedId: unknown }[],
): { message: string; entries: ODataDbFailureEntry[] };

interface ODataRowFailure {
  /** The row's index in the request. */
  index: number;
  /** The message, code and params a call on the row alone is answered with. */
  message: string;
  code?: string;
  params?: Record<string, unknown>;
  /** Its entries, their paths about the row alone. */
  entries: readonly ODataDbFailureEntry[];
}
```

The message and entries of a write or an operation on several rows where rows failed, the one rule both hosts answer it by (an array insert, an operation on several rows whose every row failed).

- The entries, in row order: each failed row's entries at that row (`[1].Note`, `[1]`; a row whose answer lists none, one entry at `[1]` with its message, code and `params`), and for each row `created` one `{ path: "[j]", code: "INSERTED", message: "The row at [j] was created", params: { insertedId } }`.
- The message: the first failed row's when none was created, else "k of N rows were created; the row at [i] failed" ("the rows at [i], [j] failed").
- The status and code are the first failed row's, which the host keeps.

## Messages

### `messageEntries`

```ts
function messageEntries(
  messages: ODataMessages,
  context?: ODataMessageContext,
): ODataMessageEntry[];

interface ODataMessages {
  message: string;
  code?: string;
  target?: string;
  details: readonly ODataMessage[];
}

interface ODataMessageEntry {
  /** Field path, "." between segments; "" for the request as a whole. */
  path: string;
  message: string;
  code?: string;
  /** `{ id }`: the key of the row of an operation on several rows the message names. */
  params?: Record<string, unknown>;
}

interface ODataMessageContext {
  model?: ServiceModel;
  /** The entity set the failed call addressed. */
  entitySet?: string;
  /** Of a failed operation call: its parameters (runParameters); a target naming one is that field. */
  parameters?: readonly string[];
}
```

The messages of a failure as entries by field: the one rule both hosts report a service's messages by, on v2 and v4. An [`ODataError`](#odataerror) is an `ODataMessages`.

- The leading message becomes an entry only when it has a target.
- Every message with a target becomes an entry at the field path it maps to ([`messagePath`](#messagepath)); a message with `additionalTargets` becomes an entry at each of them.
- A detail without a target becomes an entry at `""`, unless it repeats the leading message or is SAP Gateway's own remark "An exception was raised" (`/IWBEP/CX_…`) next to a real one.
- Details of a severity other than `error` are left out.
- A message that names a row of an operation run on several rows (`ODataMessage.row`) is at that row: `[1]`, `[1].Note`, with the row's key as `params.id` (`ODataMessage.id`).

[`dbFailureOf`](#dbfailureof) adds the leading message of a `400` or `409` at `""`, with its code, when it names no field and no detail repeats it.

### `messagePath`

```ts
function messagePath(target: string | undefined, context?: ODataMessageContext): string;
```

Maps the target of a service message to a field path of the entity set: `CompanyCode`, `/OrderSet('1')/NetAmount`, `Items(ItemNo='10')/Quantity` and `_it/Address/City` become `CompanyCode`, `NetAmount`, `Items.Quantity` and `Address.City`. With the context's `parameters` (an operation call), a target whose first segment is one of them is that parameter's path first (`percent`, `address.City`). A target that names no property, and a pseudo target like `/#TRANSIENT#`, yield `""`.

### `hasMessageTarget`

```ts
function hasMessageTarget(target: string | undefined): target is string;
```

Whether a target names something: empty targets and pseudo targets such as `/#TRANSIENT#` count as none.

### `ODataMessage`

```ts
interface ODataMessage {
  code?: string;
  message: string;
  /** A property name or a resource path, as the service wrote it. */
  target?: string;
  /** success, info, warning or error where the service used a known value. */
  severity?: string;
  additionalTargets?: string[];
  longtextUrl?: string;
  /** v4 `$batch`: the Content-ID of the changeset request it is about (`@Core.ContentID`). */
  contentId?: string;
  /** In the error of an operation run on several rows as one changeset: the row it names. */
  row?: number;
  /** With `row`: the key of that row. */
  id?: Record<string, unknown>;
}
```

One message of a service: an error detail, or a note attached to a successful answer. `row` and `id` (the index and the key of the row) are set by [`runOperation`](./odata#runoperation) on the messages of a refused `changeSet` run that name a row; [`messageEntries`](#messageentries) reports them at that row, the key as `params.id`.
