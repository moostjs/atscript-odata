---
outline: deep
---

# Writes and Concurrency

Both hosts write one entity at a time, by its key, where the entity set allows it. A write carries the row's version token when the caller has it, which makes it a conditional write; without one, the last write wins. This page covers what a write sends, what it refuses, version tokens and CSRF.

```ts
const orders = getDefaultClientFactory()("/odata/sales/OrderSet"); // or "/api/sales/OrderSet"

const { insertedId } = await orders.insert({ CustomerId: "C0001", Country: "DE" });
const row = await orders.one(insertedId); // carries __etag
await orders.update({ ...row, Country: "FR" }); // If-Match: the ETag of that read
```

`getDefaultClientFactory()` is Atscript UI's client factory: it hands out the client for a URL, the OData client in a browser app, a plain Atscript DB client behind a Moost server ([Quick Start](./quick-start#_4-the-screen)).

## What each write sends

| Call (browser client / Moost DB endpoint) | OData                                       | Result                                             |
| ----------------------------------------- | ------------------------------------------- | -------------------------------------------------- |
| `insert(row)` / `POST` with an object     | `POST` to the entity set                    | `{ insertedId }`: the key value, or the key object |
| `insert(rows)` / `POST` with an array     | one `$batch`, a changeset per row (below)   | `{ insertedCount, insertedIds }`                   |
| `update(patch)` / `PATCH`                 | `MERGE` (v2) or `PATCH` (v4) of the changes | `{ matchedCount, modifiedCount }`                  |
| `replace(row)` / `PUT`                    | `PUT` of the whole entity                   | `{ matchedCount, modifiedCount }`                  |
| `remove(id)` / `DELETE`                   | `DELETE` by key                             | `{ deletedCount }`; a missing entity is a `404`    |

- **By key only.** A patch carries the key properties and the changed members, as an Atscript UI form's `getPatch()` plus the row's key gives it: the key goes into the URL, the rest into the body. There is no write by filter.
- **Conditions beside the key, on a Moost server.** Only a delete takes them: a `DELETE` request the row scope of its controller ([`transformFilter`](./server#your-own-base-class)), a table call the one you give it, `deleteOne(id, { scope })`. The server reads the entity by key and scope first. When it finds none, nothing is deleted: `404` over HTTP, `{ deletedCount: 0 }` in code. An update or a replace names its row by the key, and the version token it carries; check the rows of a request in the controller's [`guardWrite`](./server#your-own-base-class). The children of a nested write are written only while they belong to their parent ([Relations in writes](./relations#nested-writes)).
- **The inserted key** is the one the service reports (from the returned entity, else the `Location` / `OData-EntityId` header), else the one the row carried.
- **`insert(row, { returning: true })`** in the browser client answers the entity the service returned. On a [Moost server](./atscript-primer#moost) the controller decides with Moost DB's `returnRepresentation()`.
- **A missing entity** matches nothing on an update or replace (`{ matchedCount: 0 }`, or `404` with a version token); a delete of one is a `404`.
- **Some OData v4 services create the entity instead** when a replace names one they don't have, SAP CAP by default (`cds.runtime.put_as_upsert`). On a set without a version token the entity is then there again, and the answer still is `{ matchedCount: 0 }`: that's how you notice. Where a deleted row must stay deleted, give the entity an ETag (`@odata.etag`), or switch the setting off.
- **An array write is not a transaction**: when a row fails, the rows before it stay written, and for an insert the rows after it too (see [Several rows at once](#several-rows-at-once)). On the server an array update or replace names no row yet.
- **OData v2 `MERGE`** goes out as the real verb. Behind a proxy that refuses it, create the service with `merge: "tunnel"` (`POST` with `X-HTTP-Method: MERGE`).

On a draft-enabled set (RAP, SAP® Gateway's BOPF drafts, SAP CAP's `@odata.draft.enabled`; OData v4 and v2), each of these writes runs the service's draft steps inside one save, and answers the same. See [Draft-enabled Sets](./drafts).

## Several rows at once

An array insert goes out as one OData `$batch`, each row in a changeset of its own, on both hosts:

```ts
await orders.insert([first, second, third]); // POST $batch: three changesets of one POST each
```

- **Not atomic**: a row the service refuses rolls nothing else back, and the rows after it still run (on OData v4 the batch asks the service to continue past a failure). A changeset of one row works on every backend, also the classic SAP® Gateway services that refuse a changeset of several operations.
- **One CSRF token, one round trip**, as many rows as `batch.maxParts` allows per `$batch` (100 by default; more rows go out as several).
- **One row** is one plain `POST`, its failure its own.
- **On a draft-enabled set** the rows go one after the other, each its own save, never in a `$batch` (see [Draft-enabled Sets](./drafts#limits)).

What it answers keeps Atscript DB's `insertMany` contract:

| Outcome                        | Answer                                                                                                                                                                                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every row created              | `{ insertedCount, insertedIds }`, in request order                                                                                                                                                                                                         |
| Some rows refused              | The first refused row's error (its status and code), message "2 of 3 rows were created; the row at [1] failed": each refused row's entries at that row (`[1].label`), and for each row created `{ path: "[j]", code: "INSERTED", params: { insertedId } }` |
| Every row refused              | The first row's error and message, every row's entries at that row, no `INSERTED` entry                                                                                                                                                                    |
| The `$batch` failed as a whole | As a single `POST`'s failure: nothing is known to have run                                                                                                                                                                                                 |

```json
{
  "statusCode": 400,
  "code": "INVALID_QUERY",
  "message": "2 of 3 rows were created; the row at [1] failed",
  "errors": [
    {
      "path": "[0]",
      "message": "The row at [0] was created",
      "code": "INSERTED",
      "params": { "insertedId": "4500000001" }
    },
    { "path": "[1].Country", "message": "Country DX does not exist", "code": "ZSD/012" },
    {
      "path": "[2]",
      "message": "The row at [2] was created",
      "code": "INSERTED",
      "params": { "insertedId": "4500000003" }
    }
  ]
}
```

Without `$batch` (the space's or the registration's `batch: false`, `{ batch: false }` on the call in the browser, a service whose `$metadata` says it has none or that answers a `$batch` `404`, `405` or `501`) the rows go one `POST` after the other, on past a refused one, with the same answers. An array insert never joins a batch of `createBatch()`: it sends one of its own.

## What the service maintains is not sent

- **Computed properties** (`Core.Computed`, v2 `StoreGeneratedPattern`, `sap:creatable` and `sap:updatable` false, and a key a create never sets: an OData v2 `sap:creatable="false"` alone) are never sent. A computed scalar carries [`@db.default.store`](./annotations#db-default-store) (the service fills it) next to its [`@meta.readonly`](./annotations#meta-readonly) in the generated type: a create form shows it read-only, and neither the form, the client's [preflight](#preflight) nor the server's validation demands it. A key the service assigns comes back in `insertedId`.
- **A GUID the service fills in when left out** (`Core.ComputedDefaultValue`, SAP CAP's `cuid` keys) carries [`@db.default.uuid`](./annotations#db-default-uuid): a create without it gets one from the table layer (server) or leaves it to the service (browser), and a given one is sent.
- **A number an SAP service declares `Nullable="false"`** (SAP Gateway, RAP; not a key, a foreign key, a `Mandatory` property or one the entity set requires on create) carries `@db.default.store` without `@meta.readonly`: a create without it leaves it to the service, which stores 0, and a given one is sent. A replace that leaves it out sets it to 0, as a PUT resets what it leaves out. An update still refuses an empty one, as SAP does.
- **A property set on create only** (`Core.Immutable`, an OData v2 `sap:updatable="false"` alone) carries [`@db.writable.create`](./annotations#db-writable-create), **one never set on create** (an OData v2 `sap:creatable="false"` alone) [`@db.writable.update`](./annotations#db-writable-update). A create form shows an update-only property read-only and never sends it; an edit form does the same with a create-only one. A replace doesn't need a create-only property, even a non-nullable one: the `PUT` leaves it out and the service keeps its value. A create's `null` for an update-only property counts as not set.
  - **Moost server**: Atscript DB drops such a property from a write that may not set it and writes the rest. Create the space with `unwritable: "reject"` to refuse the write instead: `400` `FIELD_NOT_WRITABLE`, one entry per property, with `params: { field, write }` (see Atscript DB's [write lifecycle](https://db.atscript.dev/api/write-lifecycle#unwritable)).
  - **Browser**: the client refuses nothing; the property is left out of the request without notice (the engine's own [`ODataWriteResult`](/api/odata#odatawriteresult) names it in `dropped`).
- **An update-only property that is never null** (`Nullable="false"`, a single value) also carries `@db.default.store`: no create sends it, so the service fills it, and neither the form, the preflight nor the server's validation demands it on a create. An update refuses an empty one. A replace that leaves it out resets it, as a PUT resets what it leaves out.

```ts
const space = createODataSpace({ baseUrl, model, types: sales, init, unwritable: "reject" }); // default: "strip"
```

A row that was read can therefore be written back as it is (to a space with `unwritable: "reject"`, without its create-only properties). An update made only of such properties sends nothing and reports `modifiedCount: 0`; on a Moost server, one that also carries the row's version token is refused `400` `NOT_SUPPORTED` instead, as Atscript DB takes what is left after it drops them for a versioned touch (an Atscript UI edit form never sends one).

On OData v4, an entity of a type that takes part in inheritance (it has a base type, or another entity type derives from it) is sent with its type as `@odata.type`, OData's own type marker in the JSON payload (`"#Namespace.Type"`, the entity set's type), in a create, an update, a replace and for each related row of a deep insert: some services refuse such a payload without it ("Type information must be specified for types that take part in inheritance"). A service takes the base type for a row of a derived type too. v2 payloads carry no type.

## Refused before any request

| What                                                                                                                                     | Browser client                                            | Server                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A write the set does not allow (not insertable, updatable, deletable)                                                                    | `400` `NOT_SUPPORTED`                                     | `400` `NOT_SUPPORTED`                                                                                                                                                        |
| A write to a draft-enabled set the draft steps cannot carry                                                                              | `400` `NOT_SUPPORTED`                                     | `400` `NOT_SUPPORTED`                                                                                                                                                        |
| Any write to a set reached only through a navigation                                                                                     | `400` `NOT_SUPPORTED`                                     | `400` `NOT_SUPPORTED`                                                                                                                                                        |
| An update, replace or delete in a table you mark [`@db.table.appendOnly`](./annotations#db-table-append-only), whose rows are only added | `400` `INSERT_ONLY`                                       | `400` `INSERT_ONLY`                                                                                                                                                          |
| A payload the type rejects                                                                                                               | `ClientValidationError`, by field                         | `400` with the field paths                                                                                                                                                   |
| A value in a [`@db.rel.store`](./annotations#db-rel-store) navigation                                                                    | `NAV_STORE_WRITE`                                         | `NAV_STORE_WRITE`                                                                                                                                                            |
| `$inc`, `$dec`, `$mul`                                                                                                                   | `400` `NOT_SUPPORTED`, entry `UNSUPPORTED_FIELD_OPERATOR` | `400` `NOT_SUPPORTED`, the same entry                                                                                                                                        |
| `$insert`, `$update`, `$upsert`, `$remove` on a collection                                                                               | `400` `NOT_SUPPORTED`, entry `UNSUPPORTED_ARRAY_OPERATOR` | emulated: read, then write the whole collection                                                                                                                              |
| Related entities in an update or replace                                                                                                 | `INVALID_QUERY`, entry `UNSUPPORTED_DEEP_UPDATE`          | split into one write per table, where the type's [`@db.depth.limit`](./annotations#db-depth-limit) allows them; else `DEPTH_EXCEEDED`                                        |
| A `$cas` that is not the set's version token (an integer version, a set without a token)                                                 | `400` `NOT_SUPPORTED`, entry `CAS_NOT_SUPPORTED`          | an integer version: the same; a set without a token: `400` `INVALID_QUERY` at `$cas` (Atscript DB: the table has no [`@db.column.version`](./annotations#db-column-version)) |

The browser client answers a write the set does not allow with the body a Moost server answers: `400` `NOT_SUPPORTED`, one entry at `""` with the reason ("OrderSet does not allow deleting entities"). It also refuses `onConflict: "ignore"` (`400` `INVALID_QUERY`, entry `UNSUPPORTED_CONTROL` on `$onConflict`). The rule of which writes a set allows is one function, `writeRefusal` of `@atscript/odata`, used by both hosts on the live `$metadata`: `crud` in the metadata of both lists the same writes, and Atscript UI shows no button for the others. A write the live service stopped allowing is refused the same way (see [Moost Server](./server#sets-gone-or-changed-live)).

## Complex values and collections {#complex-values}

An update names the fields it changes. What it means by a complex value (an address, say) is the whole of it, on both hosts:

```ts
await suppliers.update({ ID: 1, Address: { City: "Boise" } });
// PATCH Suppliers(1) {"Address":{"City":"Boise","Street":null,"Country":null}}
```

- **An optional member you leave out is emptied.** OData itself would keep its old value: a `PATCH` merges a complex value into the stored one. So both hosts send `null` for it, at every level. That is what makes an emptied form field stay empty.
- **To change one member and keep the others**, mark the field [`@db.patch.strategy "merge"`](./annotations#db-patch-strategy): the members a patch leaves out are then not sent.
- **A member marked [`@db.writeOnly`](https://db.atscript.dev/http/crud#write-only)** keeps its value when an update leaves it out, on both hosts. A Moost server never returns such a field over HTTP, so a page can't send it back. The browser client does return it: see [Host differences](./limitations#host-differences). An explicit `null` clears it, and so does `null` for the value around it.
- **A collection is written as a whole** (a plain array, or `$replace`): OData has no operator for part of one. `null` for a collection goes out as `[]`, since OData knows no null collection. A `@db.writeOnly` member inside its items is lost unless you send it, and a read over HTTP from a Moost server goes without the whole collection.
- **A replace (`PUT`) resets what it leaves out**, and that includes a write-only field: the service sets it to its default. Send it along, or use an update. On a Moost server where a role or a controller lets the caller write only some of the fields ([`keptOnReplace`](https://db.atscript.dev/http/customization#keptonreplace)), a replace would reset the others: it is refused with `400` `NOT_SUPPORTED` before the service is called. Use an update there, which sends only the fields it carries.
- **A service can refuse a replace without declaring it.** `/meta` then lists the replace, and the service answers the `PUT` with `405`: `400` `NOT_SUPPORTED` with its message, on both hosts. Use an update.
- **A field marked `@db.ignore`** (one of your app's, not the service's) is dropped from every write on both hosts, without an error, also inside a complex value. An update that holds nothing else sends no change.

## Checking a write without sending it {#preflight}

The browser client's `preflight(data, mode)` runs the checks of a write and sends nothing: `"insert"` those of `insert()`, `"patch"` those of `update()`, `"replace"` those of `replace()`. It takes one row or an array, as the write does, and throws what the write would throw, with the same entries and paths: a write the set does not allow, the refusals in the table above, and a payload the type rejects (`ClientValidationError`, by field).

Use it to check data before the step that saves it, such as the first page of a wizard. A save runs these checks itself, so there is no need to call it right before `insert()` or `update()`.

```ts
import { ClientValidationError } from "@atscript/db-client";

try {
  await orders.preflight(draft, "insert"); // no request
  goToNextStep();
} catch (error) {
  if (error instanceof ClientValidationError)
    showErrors(error.errors); // [{ path: "Country", message }]
  else throw error;
}
```

It returns the payload as the write sends it: text upper-cased where the service declares it (the type's [`@normalize.uppercase`](./annotations#normalize)), a `$replace` as the plain array, the `null`s of a [complex value](#complex-values), a view's own fields and `@db.ignore` fields left out. The version token is not in it: the write sends the row's `__etag` (or `$cas`) as the `If-Match` header, not in the body. Properties the service maintains are still in it; the request leaves them out ([above](#what-the-service-maintains-is-not-sent)).

Behind a Moost server the browser uses Atscript DB's own client, whose [`preflight`](https://db.atscript.dev/http/client#preflight) runs its checks and keeps the version in the payload (a `$cas` moved into the version field), as its request carries it.

## Version tokens

An entity set that declares optimistic concurrency (`Core.OptimisticConcurrency`, or v2 `ConcurrencyMode="Fixed"`) gets a version token in its generated type:

```atscript
@db.column.version          // the row's version,
@db.column.version.token    // a token the service hands out
__etag: string              // here: the entity's ETag
```

A row carries the entity's ETag there, also when it is read with a `$select`, unless the `$select` leaves it out ([the rule](./server#select)). `/meta` (a set's description, which Atscript UI reads) names the field `versionColumn`, and it is never sent to the service as data, nor filtered or sorted by.

- **With the token, conflicts are detected.** An update or replace that carries it (the row as read, or `$cas: { __etag }`, Atscript DB's compare-and-set) is sent with it as `If-Match`, without reading first. If someone changed the entity since, the service answers `412`, and both hosts answer as Moost DB answers a stale version: the entity is read, and the answer is `409` `VERSION_MISMATCH` with its current token in `currentVersion` (db-client's `VersionMismatchError`), or `404` `NOT_FOUND` when it is gone. In an array write, such a row counts `{ matchedCount: 0 }` instead. The write moves the token, so read the row again before you save it a second time.
- **Without it, the last write wins.** An update or replace without the token, and **every delete**, overwrites whatever changed since the caller read the row. The service still requires `If-Match`, so the host reads the entity's current ETag right before the write and sends that, `*` for an entity that comes without one (a `412` to that `*` matches nothing when one more read finds the entity gone; found, the service does not take `*`, and the write fails: `502` `STORE_FAILED` on the server, a `TransportError` in the browser). When the entity changes in the moment between that read and the write (`412`), the host reads it again and sends the write again, three attempts in all; then the answer is `503` `SERIALIZATION_FAILURE`, which a caller may retry. A write to a set that declares no version token reads nothing and is sent once: a `412` (or `428`) to it, which carried no `If-Match`, is a precondition the service demands without declaring it, never a change: the server answers `502` `STORE_FAILED` (entry code `PRECONDITION_REQUIRED`, a message that says so), the browser client the service's own `412` or `428`.

Sets without the declaration have no token and are written without `If-Match`. A token in the row of an insert is not sent. Related rows read through `$with` (Atscript DB's way to load related rows, OData's `$expand`) carry no token.

An Atscript UI edit form sends the token of the row it loaded, so its save detects conflicts. Build it with the `versionColumn` of `/meta` and handle the mismatch:

```ts
import { VersionMismatchError } from "@atscript/db-client";
import { createFormDef, deserializeServedType, getDefaultClientFactory } from "@atscript/ui";

const orders = getDefaultClientFactory()(url);
const meta = await orders.meta();
const def = createFormDef(deserializeServedType(meta.type), {
  metaFields: meta.fields,
  mode: "edit",
  versionColumn: meta.versionColumn,
});
const record = await orders.one(id);

async function save(data: unknown) {
  try {
    await orders.update(data as Record<string, unknown>);
  } catch (error) {
    if (error instanceof VersionMismatchError) {
      // Changed since it was opened: reload, or show the user what changed.
    } else throw error;
  }
}
```

The full pattern, with the reload, is in Atscript UI's [edit forms with optimistic concurrency](https://ui.atscript.dev/tables/edit-form-occ).

::: tip See it live
Open [coffee 17](https://browser.demo.odata.atscript.dev/coffees/17) in the browser app in two tabs and save both: the second save is refused, and the form reads the row again with your edits kept. Code: [`RecordForm.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/components/RecordForm.vue). In React: [`record-form.tsx`](https://github.com/moostjs/atscript-odata-demo-react/blob/main/src/components/record-form.tsx).
:::

## CSRF tokens

Every write to a service with CSRF protection (SAP Gateway and RAP services have it) needs a token. The transport handles it: it fetches one with a `HEAD` request on the service root before the first unsafe request, reuses it for 15 minutes, and fetches a new one and retries once when the service answers `403` with `x-csrf-token: required`. A service without CSRF protection costs no extra round trip per write: one that answers the `HEAD` without a token is not asked again for 15 minutes, one that answers it `404`, `405` or `501` (it has no token endpoint, as most non-SAP services) not for ten minutes, unless a write is refused for want of a token, which fetches one at once.

The token is bound to the service's session cookie, so it lives in a session:

- **Browser client**: every call has a session, one per service by default, and the cookies are the browser's. Nothing to do.
- **Moost server (Node)**: the transport keeps cookies only in a session the host supplies. The space keeps one per credential its calls send, so a space with credentials in `init` has a session for its writes (see [Credentials and Sessions](./credentials-sessions#sessions)). A write without credentials, or on a space created with `sessions: false`, has none and is refused: `502` `STORE_FAILED`, the transport's `hint: "session-required"` and its remedy in the logged cause.

Turn the handling off with `csrf: false` in the registration or the space for a service without CSRF protection, or tune how long a token is reused with `csrf: { ttl }`.

## Not possible

- Writes by filter (`updateMany`, `replaceMany`, `deleteMany`). A `deleteMany` whose filter names each row by its whole key works: one `DELETE` per row.
- Field operators (`$inc`, `$mul`) and integer versions.
- Transactions: multi-row and nested writes cannot roll back.
- OData deep insert on the server (nested rows are written one by one, and only as deep as the type's [`@db.depth.limit`](./annotations#db-depth-limit), which a generated type leaves at `0`: raise it in an [`annotate` block](./atscript-primer#how-atscript-odata-uses-it), see [Relations in writes](./relations#relations-in-writes)).
- Long-lived drafts: a write to a draft-enabled set is one save, and no draft stays open ([Draft-enabled Sets](./drafts#limits)).

## DOs and DON'Ts

- Carry the row's `__etag` into updates (an edit form does it for you) — without it the last write wins.
- Read a row by its key before editing it — rows from a `$with` expansion carry no token.
- Give the server's space its credentials in `init` and leave `sessions` on — a write without a session fails.
- Read the `INSERTED` entries of a failed array insert — the rows they name were created, before and after the refused one; don't treat an array write as atomic.
- Leave computed, create-only and update-only fields in the row — the hosts drop them (unless a Moost server's space says `unwritable: "reject"`); don't strip them by hand.

## See also

- [Draft-enabled Sets](./drafts): writes to sets that take changes only through drafts.
- [Errors](./errors): how a refusal of the service reaches the form.
- [`writeRefusal`](/api/odata#writerefusal), [`allowedWrites`](/api/odata#allowedwrites): the write rule for your own code.
- [Atscript DB optimistic concurrency](https://db.atscript.dev/api/versioning): `$cas` and version columns.
