---
outline: deep
---

# Writes

You create, change and delete one entity at a time, by its key, on both hosts. A row you read carries its version, so a save that would overwrite somebody else's change is refused.

```ts
import { getDefaultClientFactory } from "@atscript/ui";

const orders = getDefaultClientFactory()("/odata/sales/OrderSet"); // or "/api/sales/OrderSet"

const { insertedId } = await orders.insert({ CustomerId: "C0001", Country: "DE" });
const row = await orders.one(insertedId); // carries __etag
await orders.update({ ...row, Country: "FR" }); // If-Match: the ETag of that read
```

`getDefaultClientFactory()` is Atscript UI's client factory: it hands out the client for a URL, the OData client in a browser app, a plain Atscript DB client in front of a Moost server ([Quick Start](./quick-start), [Add a Moost Server](./moost-quick-start)).

## What each write sends

| Call (browser client / Moost DB endpoint) | OData                                                              | Result                                             |
| ----------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------- |
| `insert(row)` / `POST` with an object     | `POST` to the entity set                                           | `{ insertedId }`: the key value, or the key object |
| `insert(rows)` / `POST` with an array     | one `$batch`, a changeset per row ([below](#several-rows-at-once)) | `{ insertedCount, insertedIds }`                   |
| `update(patch)` / `PATCH`                 | `MERGE` (v2) or `PATCH` (v4) of the changes                        | `{ matchedCount, modifiedCount }`                  |
| `replace(row)` / `PUT`                    | `PUT` of the whole entity                                          | `{ matchedCount, modifiedCount }`                  |
| `remove(id)` / `DELETE`                   | `DELETE` by key                                                    | `{ deletedCount }`; a missing entity is a `404`    |

- **An unknown field is refused** by the type's check, before any request. On an object you mark [`@expect.unknownProps 'strip'`](./annotations#expect-unknown-props) it is left out of the write instead, on both hosts.
- **By key only.** A patch carries the key properties and the changed members, as an Atscript UI form's `getPatch()` plus the row's key gives it. There is no write by filter.
- **The inserted key** is the one the service reports, else the one the row carried. `insert(row, { returning: true })` in the browser client also answers the entity; on a Moost server the controller decides with Moost DB's `returnRepresentation()`.
- **A missing entity** matches nothing on an update or replace (`{ matchedCount: 0 }`, or `404` with a version token); a delete of one is a `404`.
- **Some OData v4 services create the entity instead** when a replace names one they don't have, SAP CAP by default (`cds.runtime.put_as_upsert`). On a set without a version token the entity is then there again, and the answer still is `{ matchedCount: 0 }`. Where a deleted row must stay deleted, give the entity an ETag (`@odata.etag`), or switch the setting off.
- **A service can refuse a replace without declaring it.** It then answers the `PUT` with `405`: `400` `NOT_SUPPORTED` with its message, on both hosts. Use an update.
- **OData v2 `MERGE`** goes out as the real verb. Behind a proxy that refuses it, create the service with `merge: "tunnel"` (`POST` with `X-HTTP-Method: MERGE`).

On a draft-enabled set (RAP, SAP® Gateway's BOPF drafts, SAP CAP's `@odata.draft.enabled`), each of these writes runs the service's draft steps inside one save, and answers the same: see [Draft-enabled Sets](./drafts). Rows with their related rows: see [Relations in Writes](./relations-in-writes).

### Delete under a condition {#conditions}

On a Moost server a delete can carry a condition beside the key: the row scope of its controller ([`transformFilter`](./own-rules#your-own-base-class)), or your own in a table call, `deleteOne(id, { scope })`. The server reads the entity by key and scope first. When it finds none, nothing is deleted: `404` over HTTP, `{ deletedCount: 0 }` in code. Updates and replaces are checked in the controller's [`guardWrite`](./own-rules#your-own-base-class).

## Several rows at once

An array insert goes out as one OData `$batch`, each row in a changeset of its own, on both hosts:

```ts
await orders.insert([first, second, third]); // POST $batch: three changesets of one POST each
```

**It is not atomic**: a row the service refuses rolls nothing else back, and the rows after it still run. The answer names both, the rows that failed and the rows that were created:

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

- **Up to 100 rows** go in one `$batch` (`batch.maxParts`), more in several. One row is one plain `POST`.
- **Without `$batch`** (`batch: false` on the space, the registration or the call, or a service that has none) the rows go one `POST` after the other, with the same answers. So do the rows of a draft-enabled set.
- **An array update or replace** goes row by row: when one fails, the rows before it stay written. On the server the error names no row.

## Refused before any request

| What                                                                                                                                     | Browser client                                                                                                                                                                                                                                    | Server                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| A write the set does not allow (not insertable, updatable, deletable)                                                                    | `400` `NOT_SUPPORTED`                                                                                                                                                                                                                             | `400` `NOT_SUPPORTED`                                                                                                                 |
| A write to a draft-enabled set the draft steps cannot carry                                                                              | `400` `NOT_SUPPORTED`                                                                                                                                                                                                                             | `400` `NOT_SUPPORTED`                                                                                                                 |
| Any write to a set reached only through a navigation                                                                                     | `400` `NOT_SUPPORTED`                                                                                                                                                                                                                             | `400` `NOT_SUPPORTED`                                                                                                                 |
| An update, replace or delete in a table you mark [`@db.table.appendOnly`](./annotations#db-table-append-only), whose rows are only added | `400` `INSERT_ONLY`                                                                                                                                                                                                                               | `400` `INSERT_ONLY`                                                                                                                   |
| A payload the type rejects                                                                                                               | `ClientValidationError`, by field                                                                                                                                                                                                                 | `400` with the field paths                                                                                                            |
| A value in a [`@db.rel.store`](./annotations#db-rel-store) navigation                                                                    | `NAV_STORE_WRITE`                                                                                                                                                                                                                                 | `NAV_STORE_WRITE`                                                                                                                     |
| `$inc`, `$dec`, `$mul`                                                                                                                   | `400` `NOT_SUPPORTED`, entry `UNSUPPORTED_FIELD_OPERATOR`                                                                                                                                                                                         | `400` `NOT_SUPPORTED`, the same entry                                                                                                 |
| `$insert`, `$update`, `$upsert`, `$remove` on a collection                                                                               | `400` `NOT_SUPPORTED`, entry `UNSUPPORTED_ARRAY_OPERATOR`                                                                                                                                                                                         | emulated: read, then write the whole collection                                                                                       |
| Related entities in an update or replace                                                                                                 | `INVALID_QUERY`, entry `UNSUPPORTED_DEEP_UPDATE`                                                                                                                                                                                                  | split into one write per table, where the type's [`@db.depth.limit`](./annotations#db-depth-limit) allows them; else `DEPTH_EXCEEDED` |
| A `$cas` that is not the set's [version token](./version-tokens) (an integer version, a set without a token)                             | `400` `INVALID_QUERY`, at `$cas.<key>` for another key or a number, at `$cas` for a set without a token, a malformed `$cas` or a version other than the row's own `__etag`. On an insert: a validation error with `UNEXPECTED_PROPERTY` at `$cas` | the same                                                                                                                              |

The browser client also refuses `onConflict: "ignore"` (`400` `INVALID_QUERY`, entry `UNSUPPORTED_CONTROL` on `$onConflict`). A refused write names its reason ("OrderSet does not allow deleting entities"). `/meta` lists the same writes the hosts allow, so Atscript UI shows no button for the others.

## Complex values and collections {#complex-values}

An update names the fields it changes. A complex value (an address, say) is changed as a whole, on both hosts:

```ts
await suppliers.update({ ID: 1, Address: { City: "Boise" } });
// PATCH Suppliers(1) {"Address":{"City":"Boise","Street":null,"Country":null}}
```

- **An optional member you leave out is emptied.** OData itself would keep its old value: a `PATCH` merges a complex value into the stored one. So both hosts send `null` for it, at every level. That is what makes an emptied form field stay empty.
- **To change one member and keep the others**, mark the field [`@db.patch.strategy "merge"`](./annotations#db-patch-strategy): the members a patch leaves out are then not sent.
- **A member marked [`@db.writeOnly`](https://db.atscript.dev/http/crud#write-only)** keeps its value when an update leaves it out, on both hosts. A Moost server never returns such a field over HTTP, so a page can't send it back. The browser client does return it: see [Host differences](./limitations#host-differences). An explicit `null` clears it, and so does `null` for the value around it.
- **A collection is written as a whole** (a plain array, or `$replace`): OData has no operator for part of one. `null` for an optional collection goes out as `[]`, since OData knows no null collection. A `@db.writeOnly` member inside its items is lost unless you send it, and a read over HTTP from a Moost server goes without the whole collection.
- **A replace (`PUT`) resets what it leaves out** to the service's default, a write-only field included. Send it along, or use an update. On a Moost server where a role or a controller lets the caller write only some of the fields ([`keptOnReplace`](https://db.atscript.dev/http/customization#keptonreplace)), a replace is refused with `400` `NOT_SUPPORTED`, since it would reset the others.
- **A field marked `@db.ignore`** (one of your app's, not the service's) is dropped from every write on both hosts, without an error, also inside a complex value. An update that holds nothing else sends no change.

## Checking a write without sending it {#preflight}

The browser client's `preflight(data, mode)` runs the checks of a write and sends nothing. `mode` is `"insert"`, `"patch"` or `"replace"`. It throws what the write would throw. Use it before the step that saves, such as on the first page of a wizard; a save runs these checks itself.

```ts
import { ClientValidationError } from "@atscript/db-client";

try {
  await orders.preflight(draft, "insert"); // no request
  goToNextStep();
} catch (error) {
  if (error instanceof ClientValidationError) showErrors(error.errors); // [{ path: "Country", message }]
  else throw error;
}
```

It returns the payload as the write sends it: text upper-cased where the service declares it ([`@normalize.uppercase`](./annotations#normalize)), a `$replace` as the plain array, a view's own fields and `@db.ignore` fields left out. The version token is not in it (the write sends it as a header), and properties [the service maintains](./maintained-fields) still are.

In front of a Moost server the page uses Atscript DB's own client, whose [`preflight`](https://db.atscript.dev/http/client#preflight) keeps the version in the payload.

## Not possible

- **Writes by filter** (`updateMany`, `replaceMany`, `deleteMany`). A `deleteMany` in your server code whose filter names each row by its whole key works: one `DELETE` per row. The keys stand in an `$or` or an `$in`, and a condition beside them is checked for each row: `{ OrderId: { $in: ["4500000001", "4500000002"] }, SalesOrg: "1000" }`.
- **Field operators** (`$inc`, `$dec`, `$mul`): send the new value. On the server a table's `updateOne` and `updateMany` both answer with the entry `UNSUPPORTED_FIELD_OPERATOR` at the field.
- **Integer versions**: OData compares the [version token](./version-tokens).
- **Transactions**: multi-row and nested writes cannot roll back.

## Next steps

- [Version Tokens and CSRF](./version-tokens): how a conflict is found, and what an edit form does with it.
- [What the Service Maintains](./maintained-fields): fields a write leaves out for you.
- [Errors](./errors): how a refusal of the service reaches the form.
