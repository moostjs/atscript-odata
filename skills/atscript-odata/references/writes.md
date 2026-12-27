# Writes and concurrency

Both hosts write one entity at a time, by key, where the set allows it. A write carrying the row's version token is conditional; without it the last write wins.

## Quick start

```ts
import { VersionMismatchError } from "@atscript/db-client";
import { getDefaultClientFactory } from "@atscript/ui";

const orders = getDefaultClientFactory()("/odata/sales/OrderSet"); // or "/api/sales/OrderSet" (Moost server)

const { insertedId } = await orders.insert({ CustomerId: "C0001", Country: "DE" });
const row = await orders.one(insertedId); // carries __etag
try {
  await orders.update({ ...row, Country: "FR" }); // If-Match: the ETag of that read
} catch (error) {
  if (error instanceof VersionMismatchError) reload(); // changed since read
  else throw error;
}
```

Edit forms: build with `createFormDef(deserializeServedType(meta.type), { mode: "edit", versionColumn: meta.versionColumn })` so the token is no form field but is sent ([screens.md](screens.md#edit-form)).

## What each write sends

| Call / Moost DB endpoint      | OData                                  | Result                                 |
| ----------------------------- | -------------------------------------- | -------------------------------------- |
| `insert(row)` / `POST` object | `POST` to the set                      | `{ insertedId }` (value or key object) |
| `insert(rows)` / `POST` array | one `$batch`, a changeset per row      | `{ insertedCount, insertedIds }`       |
| `update(patch)` / `PATCH`     | `MERGE` (v2) / `PATCH` (v4) of changes | `{ matchedCount, modifiedCount }`      |
| `replace(row)` / `PUT`        | `PUT` of the whole entity              | `{ matchedCount, modifiedCount }`      |
| `remove(id)` / `DELETE`       | `DELETE` by key                        | `{ deletedCount }`; missing → `404`    |

- Patch = key properties + changed members (form `getPatch()` + the row's key). No write by filter.
- `insertedId`: from the returned entity, else `Location` / `OData-EntityId`, else the row's key.
- `insert(row, { returning: true })` (browser) answers the returned entity; server: controller's `returnRepresentation()`.
- Update/replace of a missing entity: `{ matchedCount: 0 }` (or `404` with a token). A v4 service may create it on a replace (SAP CAP's default `cds.runtime.put_as_upsert: true`; sets without a version token only): the row is back, the answer is `{ matchedCount: 0 }` all the same (engine: `ODataWriteResult.created`). Prevent it with `@odata.etag` on the entity or the setting off.
- Draft-enabled set (RAP, SAP Gateway BOPF drafts, SAP CAP `@odata.draft.enabled`; v4 and v2): same calls and answers, the write runs the draft steps; one row at a time, never in a `$batch` ([drafts.md](drafts.md)).
- v4: a type in an inheritance hierarchy (base type, or derived types) is sent with `"@odata.type": "#Ns.Type"` on create, update, replace and deep-insert rows (some services refuse it otherwise); v2 never.
- **Array insert = one `$batch`, a changeset per row, not atomic**: rows after a refused one still run. Rows refused → error with the first refused row's status/code, message `"k of N rows were created; the row at [i] failed"`, refused rows' entries at `[i].field` / `[i]`, `{ path: "[j]", code: "INSERTED", params: { insertedId } }` per created row (all refused: first row's message, no `INSERTED`). Both hosts alike. `batch: false` (space, registration, browser per call) → one `POST` per row, same answers. One row = plain `POST`, its own error. An array insert can't join `createBatch()` (`TypeError`).
- Server array update/replace stops at the first refused row and names no row.

## Dropped, not sent

| Property kind                                                                                                       | Behavior                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| computed (`Core.Computed`, `sap:creatable/updatable=false`; a key with a lone `sap:creatable="false"`)              | never sent; scalars are `@db.default.store` so create forms don't require them                                                                                                                                                                    |
| `Core.ComputedDefaultValue` GUID (`@db.default.uuid`)                                                               | Server generates one when absent; browser leaves it to the service; a given one is sent                                                                                                                                                           |
| SAP number with `Nullable="false"` (`@db.default.store`, not read-only; no key, FK, `Mandatory` or insert-required) | left out of a create when absent (SAP stores 0); a replace that leaves it out sets it to 0 (a PUT resets it); a given one is sent; an update refuses empty                                                                                        |
| create-only (`Core.Immutable`, lone v2 `sap:updatable="false"`; `@db.writable.create`)                              | edit form: read-only, never sent. Dropped from update/replace; a replace doesn't need it (non-nullable too): the `PUT` leaves it out, the service keeps it                                                                                        |
| update-only (lone v2 `sap:creatable="false"`; `@db.writable.update`)                                                | create form: read-only, never sent. Dropped from create (a create's `null` = not set). Non-nullable scalar: also `@db.default.store`, the service fills it, no create demands it; an update refuses empty; a replace that leaves it out resets it |

Create-only / update-only, per host: **Moost server** — Atscript DB drops them (`unwritable: "strip"`, default); `createODataSpace({ …, unwritable: "reject" })` → `400 FIELD_NOT_WRITABLE`, one entry per property, `params: { field, write }` ("insert" / "update"), nothing sent. **Browser** — nothing refused; left out of the request without notice (only the engine's `ODataWriteResult.dropped` names them; the client's results don't). A complex type's member set on create/update only gets no flag (Atscript DB: top-level fields only): forms offer it, both hosts drop it, never `reject`.

A row as read can be written back unchanged (with `unwritable: "reject"`: without its create-only properties); an update of only such properties sends nothing (`modifiedCount: 0`), but on a Moost server one that also carries the row's version token → `400 NOT_SUPPORTED` (Atscript DB: what is left is a versioned touch; atscript-ui edit forms never send one). Don't strip them by hand.

## Refused before any request

| What                                                       | Browser client                                                                                                                                                                                                                              | Server                                                                                |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| write the set does not allow                               | `400` `NOT_SUPPORTED` (same body as the server)                                                                                                                                                                                             | `400` `NOT_SUPPORTED`                                                                 |
| a write the draft steps of a draft set cannot carry        | `400` `NOT_SUPPORTED`                                                                                                                                                                                                                       | `400` `NOT_SUPPORTED`                                                                 |
| any write to a set reached only via navigation             | `400` `NOT_SUPPORTED`                                                                                                                                                                                                                       | `400` `NOT_SUPPORTED`                                                                 |
| update/replace/remove, table marked `@db.table.appendOnly` | `400` `INSERT_ONLY`                                                                                                                                                                                                                         | `400` `INSERT_ONLY`                                                                   |
| payload the type rejects                                   | `ClientValidationError`, by field                                                                                                                                                                                                           | `400` with field paths                                                                |
| value in a `@db.rel.store` navigation                      | `NAV_STORE_WRITE`                                                                                                                                                                                                                           | `NAV_STORE_WRITE`                                                                     |
| `$inc`, `$dec`, `$mul`                                     | `400` `NOT_SUPPORTED`, entry `UNSUPPORTED_FIELD_OPERATOR`                                                                                                                                                                                   | the same                                                                              |
| `$insert`/`$update`/`$upsert`/`$remove` on a collection    | `400` `NOT_SUPPORTED`, entry `UNSUPPORTED_ARRAY_OPERATOR`                                                                                                                                                                                   | emulated: read + write whole collection (last-write-wins)                             |
| related entities in update/replace                         | `INVALID_QUERY`, entry `UNSUPPORTED_DEEP_UPDATE`                                                                                                                                                                                            | split into one write per table, only within `@db.depth.limit` (else `DEPTH_EXCEEDED`) |
| `$cas` other than the set's token                          | `400` `INVALID_QUERY`, at `$cas.<key>` for another key or a number, at `$cas` for a set without a token, a malformed `$cas` or a version other than the row's own `__etag`; on an insert: validation error, `UNEXPECTED_PROPERTY` at `$cas` | the same                                                                              |
| `onConflict: "ignore"`                                     | `INVALID_QUERY`, entry `UNSUPPORTED_CONTROL` on `$onConflict`                                                                                                                                                                               | —                                                                                     |

Allowed writes come from one function, `writeRefusal` / `allowedWrites` of `@atscript/odata`, used by both hosts and by `crud` in their metadata. Both hosts judge writes by the live `$metadata`: a write the live service stopped allowing is refused (server: [server.md](server.md) rule 12).

## Complex values, collections, write-only and ignored fields

Both hosts alike (engine callers: `completePatch(patch, type)` of `@atscript/odata`):

| In an update                                                                                                                                           | Sent                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| complex value, optional member omitted or `undefined`                                                                                                  | `null`, at every level (OData would merge and keep the old value)                                                                                                                |
| complex value under `@db.patch.strategy "merge"`                                                                                                       | the given members only; one that sets nothing is not sent                                                                                                                        |
| `@db.writeOnly` member omitted (own mark, an ancestor's, or inside)                                                                                    | left out: the service keeps it; explicit `null` (or `null` for the value around it) clears it                                                                                    |
| collection                                                                                                                                             | whole (plain array or `$replace`); `null` → `[]`; `@db.writeOnly` members inside its items are lost if not sent, and HTTP reads of a Moost server leave the whole collection out |
| field the type does not declare, object marked `@expect.unknownProps 'strip'` (`annotate`; per object: nested objects and related rows need their own) | dropped, also from insert, replace, action input and `preflight`'s payload; the caller's row stays as it is. Without the mark: validation error, `UNEXPECTED_PROPERTY`           |
| `@db.ignore` field, flat or nested                                                                                                                     | dropped without an error, also from insert, replace and `preflight`'s payload; nothing else in the patch → no write sent                                                         |

**Replace (`PUT`)** resets everything it leaves out, write-only fields too: send them or use an update. Moost server, a role (`allowedFields`) or a controller (`keptOnReplace`) lets the caller write only some fields → `PUT` is refused `400` `NOT_SUPPORTED` before any request; use `PATCH`. A service can refuse every `PUT` with `405` without declaring it (`/meta` still lists `replace`) → `400` `NOT_SUPPORTED` on both hosts; use `PATCH`.

## Preflight

Browser client `client.preflight(data, mode)` — `mode` `"insert"` | `"patch"` | `"replace"` = the checks of `insert()` / `update()` / `replace()`, same order, NO request:

- Throws exactly what the write throws, same entries and paths: set refusal (`400 NOT_SUPPORTED`, read-only view too), the table above, `$cas` refusals, `ClientValidationError` by field. One row or an array (`[i].field` paths).
- Returns the payload as the write sends it: `@normalize.*` applied, `$replace` → plain array, omitted complex members as `null`, view-own and `@db.ignore` fields dropped, the key kept. Version token NOT in it (`__etag` / `$cas` go as `If-Match`), unlike Atscript DB's own client (`$cas` lifted into the version field). Service-maintained properties stay in it (the request drops them).
- Typed like the write of the mode (db-client's overloads). Use it before a step that saves later (wizard page, a dependent write); a write runs it itself — never call it right before the same write.

## Version tokens

| Case                                                              | Behavior                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| update/replace with `__etag` (row as read, or `$cas: { __etag }`) | sent as `If-Match` without a prior read; `412` → entity read, as moost-db does: `409` `VERSION_MISMATCH` + `currentVersion` (browser `VersionMismatchError`), `404` when gone; an array row counts `{ 0, 0 }`                                                                                                                             |
| update/replace without it, **every delete**                       | host reads the current ETag right before writing: last write wins; a `412` (change in between) → read + write again, 3 attempts, then `503` `SERIALIZATION_FAILURE`; a set without a token: no read, sent once, a `412`/`428` (no If-Match sent) → server `502` `STORE_FAILED` `PRECONDITION_REQUIRED`, browser the service's `412`/`428` |
| set without optimistic concurrency                                | no token, no `If-Match`                                                                                                                                                                                                                                                                                                                   |
| token in an insert row                                            | not sent                                                                                                                                                                                                                                                                                                                                  |
| rows from `$with`                                                 | no token                                                                                                                                                                                                                                                                                                                                  |

`__etag` is never sent as data, filtered or sorted by. SAP services declaring concurrency without properties carry no ETag → no token.

## CSRF

Transport fetches a token with `HEAD` on the service root before the first unsafe request, reuses it 15 minutes (`DEFAULT_CSRF_TTL`), refetches and retries once on `403` + `x-csrf-token: required`. Token is bound to the session cookie:

- Browser: automatic (one session per service; cookies are the browser's).
- Server: the space keeps a session per credential; a write without credentials or with `sessions: false` → `DbError` `STORE_FAILED` (cause's `hint: "session-required"`) → `502`.
- `csrf: false` in the registration / space for services without CSRF; `csrf: { ttl }` to tune.
- Without it no write pays a `HEAD` each: a `HEAD` answered without a token is not repeated for `ttl`, one answered `404`/`405`/`501` (no token endpoint) not for 10 minutes (per transport), unless a write gets `403` + `Required` (then one fetch).
- v2 `MERGE` refused by a proxy: `merge: "tunnel"` in the registration / space.

## Rules

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Carry `__etag` into updates: a row read has it unless its `$select` leaves it out (typed only when the `$select` names it); read again before a second save; read by key before editing ([invariants.md](invariants.md) #9).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 2   | Array and nested writes are not atomic ([invariants.md](invariants.md) #10).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 3   | Conditions beside the key: deletes only. `DELETE` takes the controller's row scope (`transformFilter`; outside it → `404`), a table's `deleteOne(id, { scope })` yours (→ `deletedCount: 0`). `update` / `replace` and a table's `updateOne` / `replaceOne` name the row by key (+ the version token) → check the rows in `guardWrite` ([server.md](server.md#your-own-base-class)). A table's `deleteMany` takes a filter naming each row by its whole key, several in an `$or` or a key `$in`, conditions beside the list checked per row: one `DELETE` each. Not possible: any other write by filter (`updateMany`, `replaceMany`), transactions, server deep insert, long-lived drafts. Actions and functions are calls, not writes: [operations.md](operations.md). Server nested writes (one write per row) need `@db.depth.limit` raised on the type (an `annotate`; generated types have `0` → `400` `DEPTH_EXCEEDED`), see [relations.md](relations.md#relations-in-writes). |

## Key imports

```ts
import { VersionMismatchError, ClientError } from "@atscript/db-client";
import {
  writeRefusal,
  allowedWrites,
  describeEntitySet,
  isConcurrencyError,
  isNotFoundError,
} from "@atscript/odata";
```

## References

| Domain                | File                                               | When                                 |
| --------------------- | -------------------------------------------------- | ------------------------------------ |
| Errors                | [errors.md](errors.md)                             | Showing service messages on the form |
| Credentials, sessions | [credentials-sessions.md](credentials-sessions.md) | Server sessions for writes           |
| Relations             | [relations.md](relations.md)                       | Nested writes                        |
| Screens               | [screens.md](screens.md)                           | Create and edit forms                |

## See also

- https://odata.atscript.dev/guide/writes · Atscript DB versioning: https://db.atscript.dev/api/versioning
