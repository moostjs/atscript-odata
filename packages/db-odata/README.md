<p align="center">
  <img src="https://odata.atscript.dev/logo.svg" alt="Atscript" width="120" />
</p>

<h1 align="center">@atscript/db-odata</h1>

<p align="center">
  Atscript DB adapter that uses an OData v2/v4 service as the database.
</p>

<p align="center">
  Part of Atscript OData. Works with SAP S/4HANA®, SAP Gateway and SAP RAP services, and with any standard OData v2/v4 service.
</p>

<p align="center">
  <a href="https://odata.atscript.dev">Documentation</a>
</p>

---

> Preview release (0.0.x) — APIs may still change between releases. Writes are single-entity; an update or replace detects
> a conflict when the caller carries the row's version token, and is last-write-wins when it does
> not (see [Writes](#writes)). The service's operations run through the space and its tables
> (`callOperation`), which the generated bases of `@atscript/moost-odata` call (see
> [Operations](https://odata.atscript.dev/guide/operations)).

## Installation

```bash
pnpm add @atscript/db-odata @atscript/odata @atscript/db @atscript/core @atscript/typescript @uniqu/core
```

Needs `@atscript/db` 0.1.261 or newer, `@atscript/typescript` 0.2.63 or newer and `@uniqu/core`
0.6.2 or newer.

The models come from the generator of `@atscript/odata`: see the
[installation guide](https://odata.atscript.dev/guide/installation). Every export is documented in the
[API reference](https://odata.atscript.dev/api/db-odata).

## Usage

`createODataSpace` returns a `DbSpace` (an `ODataSpace`) whose tables are the entity sets of one
OData service. Typed at build time, live at runtime: the table types are the ones `@atscript/odata`
generates from the saved `$metadata`, and `space.connect()` reads the live `$metadata` (its
value-help documents included) and makes the generated module's classes the live declarations.

```ts
import { createODataSpace } from "@atscript/db-odata";
import { basicAuth } from "@atscript/moost-odata"; // or any function answering { headers }
import * as sales from "./odata/sales.as";
import { model } from "./odata/sales.model.gen";

const space = createODataSpace({
  baseUrl: "https://my-gateway.example.com/sap/opu/odata/sap/ZDEMO_ORDERS_SRV",
  query: { "sap-client": "100" },
  model,
  types: sales,
  init: basicAuth({ user: process.env.ODATA_USER!, password: process.env.ODATA_PASSWORD! }),
});

await space.connect(); // the live $metadata, read with the space's init

const orders = space.getTable(sales.Order);

await orders.findMany({
  filter: { CustomerId: "C0001", OrderDate: { $gte: "2024-01-01" } },
  controls: { $sort: { OrderDate: -1 }, $limit: 20, $with: [{ name: "Items" }] },
});
await orders.findById("4500000001");
await orders.findManyWithCount({ filter: {}, controls: { $skip: 20, $limit: 20 } });
```

A table reads and writes the entity set its type names in `@db.table`. The tables work with
everything that takes an atscript-db table, the REST controllers of `@atscript/moost-db` included.
The generated types name their service as `@db.space`: register the space under that name with
moost-db's `provideDbSpace`, and declare a controller per entity set by model token; the base
classes of `@atscript/moost-odata` add the error mapping and offer only the writes the set allows:

```ts
import { TableController, provideDbSpace } from "@atscript/moost-db";
import { ODataTableController } from "@atscript/moost-odata";

provideDbSpace(space, "sales"); // the types' @db.space

@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends ODataTableController<typeof sales.Order> {}

await space.connect(); // before app.init()
```

A table of the space (`space.getTable(sales.Order)`) binds as well, and can be created at import.
Never run schema sync over the space: the service owns its schema. Call `space.connect()` once before
Moost's `app.init()`, which creates the controllers and reads the tables' structure. `connect()`
reads with the space's own `init` unless it is given another, and resolves with the same
connection ever after (`space.connection`, `space.service`). A failed read rejects, and the app
does not start.

- **Drift.** When the live documents differ from the saved ones, the space warns once through its
  `logger` (else `console.warn`): entity sets gone or added, sets allowing fewer writes,
  properties added, removed or changed. `onDrift(drift, message)` replaces the warning.
- **A set the live service no longer has** keeps its table: every call of it throws a plain
  `Error` before any request, a fault of the server's build (moost-db answers `500`); the
  controller bases of `@atscript/moost-odata` answer it `404` first.
- **Other options** of the live form: the transport options of `@atscript/odata`, `copies`
  (`annotate X as Y` copies that annotate properties), `name`, `sessions`, `logger`, `onClose`,
  and `unwritable` (Atscript DB's: `"strip"`, the default, drops a create-only property from an
  update or replace and an update-only one from a create; `"reject"` refuses such a write,
  `FIELD_NOT_WRITABLE`).
  `search: false` is for an OData v4 service that refuses `$search` and declares nothing: its
  sets are then searchable only where the metadata declares it, a `SearchRestrictions` record
  (`/meta` and
  `isSearchable()` say so, and a search is refused before any request).

The fixed form `createODataSpace({ service, init })`, over an engine of `createODataService`, reads
no `$metadata`: for tests and tools. See [Moost Server](https://odata.atscript.dev/guide/server) and
[Live metadata](https://odata.atscript.dev/guide/live-metadata).

The entity sets of the service's value-help services (OData v4 `Common.ValueListReferences`, as
SAP RAP serves value helps; their types carry `@odata.valueHelpService`) are tables of the same
space: `space.getTable(sales.CountryVH)` reads the set at the value-help service's own root,
through `service.valueHelpService(…)`, with the space's `init`. The space reads their documents
with the live `$metadata`.

### Credentials and sessions

The connection to the service is an integration: the server calls it with credentials it was
given (a technical user), never with those of its own end users. `init` answers them; it is called
once per table operation, so the reads a write makes (its ETag read, the CSRF token fetch) and the
write itself carry the same answer. The strategies of `@atscript/moost-odata` (`basicAuth`,
`bearerAuth`, `staticHeaders`, `callTimeout`, `combineAuth`) build it; any function answering
`{ headers }` does too.

The space keeps the sessions itself, one per credential the calls send (the SHA-256 of a call's
headers, `Accept-Language` and trace headers such as `traceparent` left out): the service's cookies and the CSRF token a write needs. With
one technical user that is one session; a rotating token starts a new one, and two credentials
never share a session or a token. Calls without credentials stay stateless.

| `sessions`     | Meaning                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------ |
| not set        | `{ ttl: DEFAULT_SESSION_TTL, max: DEFAULT_MAX_SESSIONS }`: 30 minutes after last use, 1000 |
| `{ ttl, max }` | milliseconds a session is kept after its last use; the most kept (the longest unused goes) |
| `false`        | no session: every call stateless, so writes to an SAP service fail                         |

Keep `ttl` at or below the idle timeout of the service's own sessions. A write the service refuses
for want of a session (no credentials, or `sessions: false`) fails with a `DbError`
`STORE_FAILED` whose `cause` has the `hint` `"session-required"` (see [Errors](#errors)).

When the models name the language they were saved in (the plugin's `language`), every data call
also sends `Accept-Language: <language>` unless `init` sets one, so labels and data texts come in
one language.

### What is supported

| Table API                              | OData                                                               |
| -------------------------------------- | ------------------------------------------------------------------- |
| `findById`, `findOne` by the whole key | key read, `EntitySet(key)`; a missing entity is `null`              |
| `findMany`, `findOne`                  | `$filter`, `$select`, `$orderby`, `$skip`, `$top`                   |
| `count`                                | `/$count`                                                           |
| `findManyWithCount`                    | one request with `$inlinecount=allpages` (v2) or `$count=true` (v4) |
| `search`, `searchWithCount`            | `search` (v2) or `$search` (v4), where the entity set allows it     |
| `$with`                                | `$expand` in the same request; see [Relations](#relations)          |
| complex types                          | nested objects; paths are written `Address.City`                    |
| `insertOne`, `insertMany`              | `POST`, one per row; see [Writes](#writes)                          |
| `updateOne`, `bulkUpdate`              | `MERGE` (v2) / `PATCH` (v4) of one entity by key                    |
| `replaceOne`, `bulkReplace`            | `PUT` of one entity by key                                          |
| `deleteOne`                            | `DELETE` of one entity by key                                       |
| `aggregate`                            | one `$apply` request (OData v4); see [Aggregation](#aggregation)    |
| `deleteMany`                           | one `DELETE` per entity the filter names by its key, else refused   |
| `updateMany`, `replaceMany`            | refused: `ODataNotSupportedError`                                   |

- Whether a field can be filtered or sorted by comes from the service metadata and is reported
  through `canFilterField` / `canSortField`, so `/meta` shows it and a request that ignores it is
  refused before the service is called. `filterOps` lists the operators the service allows on a
  field (none where it cannot filter, the operators of a filter restriction where it declares one:
  single-value `$eq`, multi-value `$eq $in`, interval `$eq $gt $gte $lt $lte`); any other operator,
  a lone `$exists` included, is refused the same way. A primary-key or foreign-key field always
  takes `$eq` and `$in`, which the table layer reads it by, even where the service declares it
  non-filterable or single-value.
- A row holds what the table's type declares, whatever the service sends. A type with fewer
  properties than the entity set (an external view, an interface of your own, an `@db.ignore`
  field) is read with a `$select` of those it declares, related rows included; a generated type
  leaves nothing out and is read without one.
- A `$select` reads the fields it names, in a `$with` entry too. For the rows of an HTTP read,
  `@atscript/moost-db` adds the currency or unit of a named amount and the version token.
- The primary key the table layer appends to every `$sort` is left out of `$orderby` where the
  service cannot sort by it.
  A `$sort` by such a key that the caller asks for is refused like any other field the service
  cannot sort by; that includes the primary-key order `@atscript/moost-db` gives `/pages` when
  the request has no `$sort`.
- A read without `$limit` follows the paging links of the service to the end. When the service
  cuts it into more pages than the engine follows (`maxPages` of the service), the read fails
  instead of returning a part of the rows.
- A draft-enabled entity set (`Common.DraftRoot` / `Common.DraftNode`) is read for its saved rows
  only, never a draft, by its business key: the generated types carry no `IsActiveEntity` or
  other draft field. Its writes: see [Writes](#writes).

### Relations

The adapter reads relations inside the read (`supportsWithInRead()`): the relations of `$with`
ride the request of the rows as `$expand`, and every row comes back with its related rows under
the navigation name. There is no second read by the keys of the rows, so a relation to an entity
set that can only be reached through a navigation loads, and the URL does not grow with the
number of rows. (A filter an entity set declares mandatory is advisory: reads are sent without
it, and a service that needs it answers `400`, `INVALID_QUERY` with its message.)

```ts
await orders.findMany({
  filter: { CustomerId: "C0001" },
  controls: {
    $select: ["OrderId", "OrderDate"],
    $with: [{ name: "Items", filter: { Product: "HT-1000" }, controls: { $select: ["ItemNo"] } }],
  },
});
// v4: Orders?$filter=CustomerId eq 'C0001'&$select=OrderId,OrderDate
//       &$expand=Items($filter=Product eq 'HT-1000';$select=ItemNo,OrderId)
```

- **Every part of an entry reaches the service**: the relation's filter (the client's and any a
  controller conjoins into the entry, such as a row scope in `validateControls`), its `$select`,
  its `$sort` and its nested `$with`. The related rows hold exactly what their `$select`
  names, at every depth: name their key where you use it. Nothing in an entry is dropped: what the
  service cannot express is refused.
- **A filter that can never match** (an empty `$in`, say a controller's scope for a user with no
  values) leaves the relation out of the request: every row has it empty, `[]` or `null`, as
  atscript-db answers it on other adapters. Nothing like `$filter=false` is sent.
- **A filter on a to-one relation is a request of its own**, on both OData versions: a service may
  ignore `$filter` in the expansion of a single row. The rows are read first, then the related
  entity set is asked by key which of their related rows match, in the same session and language;
  the others are `null`. A related set that cannot be read directly, or not be filtered by its key,
  refuses the filter before any request.
- **OData v2** has no options inside an expansion except the selection (written `Nav/Property` in
  the root `$select`). A filter on a to-many relation and a sort of any relation, a scope added by
  a controller included, are refused with a `DbError` `NOT_SUPPORTED` before any request; moost-db
  answers `400`. Read the related set itself, filtered by its foreign key too.
- **No paging inside `$with`.** The table layer refuses `$skip` and `$limit` in a `$with` entry
  (`NOT_SUPPORTED`).
- **One service.** A relation is read only to a table of the same service (`sharesStoreWith`).
- **Navigations without a foreign key** (`@db.rel.store`, which the generator emits where the
  service declares no usable referential constraint) are read the same way. The table layer
  refuses a value in one on every write; only relations with foreign keys (`@db.rel.to` /
  `.from`) give a foreign key to a value help.
- Related rows carry no version token: the adapter reads no ETag of an expanded entity (read the
  row itself for its token).

### Aggregation

`table.aggregate()` (moost-db's `/query` with `$groupBy`) is one OData v4 `$apply` request, on an
entity set the service declares `$apply` for (`Aggregation.ApplySupported` on the set, its type or
the container, as RAP writes it):

```ts
await lineItems.aggregate({
  filter: { CompanyCode: "1000" },
  controls: {
    $groupBy: ["CompanyCode", "Currency"],
    $select: ["CompanyCode", "Currency", { $fn: "sum", $field: "Amount", $as: "total" }],
    $sort: { total: -1 },
    $limit: 10,
  },
});
// LineItems?$apply=filter(CompanyCode eq '1000')/groupby((CompanyCode,Currency),
//   aggregate(Amount with sum as total))&$orderby=total desc&$top=10
// → [{ CompanyCode: "1000", Currency: "EUR", total: "1500.25" }, …]
```

- **Functions** (`aggregateFns()`, `/meta.aggregateFns`): `sum`, `avg`, `min`, `max` on an SAP
  service (RAP answers `$count` and `countdistinct` with `501`); on any other also `count(*)`
  (`$count as …`) and `countDistinct`. `count` of a field has no `$apply` form.
- **`$having`** is a `filter()` after the grouping, **`$sort`**, **`$skip`** / **`$limit`** apply
  to the groups, and **`$count`** answers `[{ count }]`, the number of groups
  (`$top=0&$count=true`). `$groupBy: []` is one row over every matching row, also over none. A
  grouping without aggregates gives the distinct values of a field (atscript-ui's distinct-values
  picker).
- **Rows**: the grouped fields (a member of a complex property nested, as in reads) and every
  aggregate under its alias, decimals as strings (an `avg` of a decimal or a long is typed
  `DecimalText`). An aggregate over no value is `null` and a count `0`, and the row types say
  where: every aggregate but a count of `$groupBy: []`, those of an optional field. An alias the
  service could take for a property (RAP refuses those, "already used") is sent under another name
  and comes back under yours.
- **Refused before any request** (`ODataNotSupportedError` for `aggregate`, `400` over HTTP, the
  entry's `path` at the field or control): an entity set without `$apply` (every set on OData v2);
  `count` of a field; a path through a navigation; `$search`. As `INVALID_QUERY`: `sum` / `avg` of
  what is no number, a `$having` or `$sort` key that is neither a `$groupBy` field nor an alias, and
  an amount aggregated without its currency (or unit) in `$groupBy`.
- **Left to the service**: which properties it lets you group by or aggregate, and an amount
  compared in `$having` without its currency (RAP answers `400`, which reaches the caller as
  `INVALID_QUERY` with its message).
- **Not supported**: calendar buckets, expressions, `first` / `last`, conditional aggregates,
  field lists and two-level aggregates (the table layer refuses them, as the adapter does not
  declare them); OData v2 analytical sets (`sap:semantics="aggregate"`), which aggregate by the
  dimensions and measures of a `$select` with no function to choose.

### Writes

Every write addresses one entity by its key, as OData writes it:

| Adapter method              | OData                                                                  |
| --------------------------- | ---------------------------------------------------------------------- |
| `insertOne`, `insertMany`   | `POST` to the entity set, one request per row                          |
| `updateOne`                 | `MERGE` (v2) or `PATCH` (v4) to `Set(key)` with the changed properties |
| `replaceOne`                | `PUT` to `Set(key)` with the whole entity                              |
| `deleteOne`                 | `DELETE` of `Set(key)`                                                 |
| `deleteMany`                | `DELETE` of each `Set(key)` an `$or` of keys names, one by one         |
| `updateMany`, `replaceMany` | refused (`ODataNotSupportedError`): there is no write by query         |

- **By key only.** The table layer addresses a row by its primary key, which arrives as a filter;
  a filter without an equality on every key property is refused.
- **Conditions beside the key** (`deleteOne(id, { scope })`, as moost-db deletes under a
  controller's `transformFilter`; the foreign key of a child in a nested write) have to hold for the
  row. It is read by the whole filter first: not there, nothing is written; there, it is written with
  the ETag of that read as `If-Match` (or with the caller's `$cas` token), so it cannot stop
  meeting them in between. Without an ETag that moment stays open. The owner of a row
  (`@db.table.ownedBy`) is such a condition, on every write; a text owner needs
  `@db.column.collate 'binary'`, your word that the service compares it exactly
  ([Rows that belong to an owner](https://odata.atscript.dev/guide/own-rules#row-owner)).
- **The inserted key** is the one the service reports (from the returned entity, else from the
  `Location` / `OData-EntityId` header), else the one the row carried. A key the service computes
  (`Core.Computed`, v2 `StoreGeneratedPattern="Identity"`, `sap:creatable="false"` with
  `sap:updatable="false"`, or a lone `sap:creatable="false"`: no create sets it) is never sent.
- **What the service maintains is not sent**: computed properties in any write, create-only ones
  (`@db.writable.create`) in an update or replace, update-only ones (`@db.writable.update`) in a
  create. Atscript DB drops the flagged ones before the adapter (or refuses the write under
  `unwritable: "reject"`), the adapter the rest, so a row that was read can be written back as it
  is (under `"reject"`, without its create-only properties). An update made only of such
  properties sends nothing and reports `modifiedCount: 0`, unless it carries the row's version
  token: Atscript DB then takes the empty rest for a versioned touch and refuses it
  (`NOT_SUPPORTED`).
- **What the service computes** (`Core.Computed`, `StoreGeneratedPattern`, v2 `sap:creatable` and
  `sap:updatable` false) carries `@db.default.store` in the generated type when it is a scalar:
  the service fills it, so the table layer's insert validation does not demand it and an insert
  leaves it out (the adapter lists `store` in `nativeDefaultFns()`). A value given anyway is not
  sent. A computed key comes back in `insertedId` from the service's answer: no placeholder
  needed. A computed complex value or collection gets no default.
- **A GUID with a computed default** (`Core.ComputedDefaultValue`, SAP CAP's `cuid` keys)
  carries `@db.default.uuid`: the table layer generates one when the row leaves it out, and it is
  sent, as a key given by the caller is; the service takes it.
- **A number an SAP service declares `Nullable="false"`** (not a key, a foreign key, a computed
  or a `Mandatory` property, nor one the entity set requires on create) carries
  `@db.default.store` too: SAP stores 0 when a create leaves it out, so an insert need not give
  it. It stays writable: a value given is sent. An update-only scalar that is never null
  carries `@db.default.store` on any service: no insert sends it, and the service fills it
  ([What the service maintains](https://odata.atscript.dev/guide/maintained-fields)).
- **Complex values** in an update replace the stored value: the members a value leaves out are sent
  as `null`, because OData merges a complex value into the stored one. A patch with
  `@db.patch.strategy "merge"` is sent as a merge into the stored value.
- **Collections** are written as a whole (a plain array, or `$replace`): OData has no operator
  for part of a collection. The array operators `$insert`, `$upsert`, `$update` and `$remove` are
  emulated by the table layer, which reads the entity and writes the whole collection back. Nothing
  keeps a concurrent change of the collection from being overwritten in between: last write wins,
  as for every write.
- **Field operators** (`$inc`, `$mul`) and an integer version (`$cas` with a number) are refused:
  OData has neither. A version token is compared (see [ETags](#etags-the-version-token)).
- **Draft-enabled sets.** On OData v4 and v2 a write runs the service's draft steps inside one save
  (Edit, the change, Prepare, Activate; a child row's through its root's draft), and the draft is
  discarded if a step fails. Someone else's draft or lock is a `DbError` `CONFLICT` (`409`) with
  the service's message, and their draft is never touched. An own draft of the record is
  discarded, whatever its age, and the write tried again once (`draftLeftovers: "report"` makes it
  a conflict instead). Several rows go one after the other. See
  [Draft-enabled Sets](https://odata.atscript.dev/guide/drafts).
- **What the entity set allows.** A set that is not insertable, updatable or deletable (`sap:creatable`,
  `Capabilities.InsertRestrictions`, …) refuses that write, and a set that is draft-enabled on
  OData v2, can only be reached through a navigation, or holds the parameters of a parameterized view
  refuses every write, with `ODataNotSupportedError` before any request. The rule and its messages
  are `writeRefusal` of `@atscript/odata`, which the browser client follows too; `allowedWrites` says
  the same in advance. The refusal names the adapter method that was called (a single insert
  reaches the adapter as `insertMany`).
- **A missing entity** matches nothing: `{ matchedCount: 0 }` for an update or replace,
  `{ deletedCount: 0 }` for a delete.
- **No transactions.** `insertMany` of several rows sends one `$batch`, each row in a changeset of
  its own (row after row with the space's `batch: false`): the rows after a refused one still run.
  When rows are refused, the error is the first refused row's (its code), with the paths of every
  refused row's entries naming it (`[1].City`, `[1]` for a message about the row as a whole) and an
  entry `{ path: "[j]", code: "INSERTED", params: { insertedId } }` for each row created. `bulkUpdate` and `bulkReplace` write row by row as well, but the table layer calls the
  adapter for each row without saying which, so their errors name no row. Nested writes are split
  by the table layer into one write per row and table (OData deep insert is not used).

#### ETags: the version token

An entity set that declares optimistic concurrency (`Core.OptimisticConcurrency`, also with an
empty property list except on an SAP service, whose entities carry no ETag then, or v2
`ConcurrencyMode="Fixed"`) gets a version token from the generator:
`__etag: string` with `@db.column.version @db.column.version.token`, a field the service does
not have. A read fills it with the entity's ETag (`__metadata.etag`, `@odata.etag`, or the
`ETag` header of a single read). It is never sent to the service, and cannot be filtered or sorted
by. (A set whose entity type has a property named `__etag` gets no token; the generator reports it.)

- **With the token, real conflict detection.** An update or replace whose `$cas` carries the
  token (`{ __etag: "<ETag>" }`; moost-db lifts the `__etag` of a request body into it) is sent
  with it as `If-Match`, and nothing is read first. A `412` (someone changed the entity since the
  caller's read) answers `{ matchedCount: 0 }`, which moost-db turns into its `409`
  `VERSION_MISMATCH` with the entity's current token (or `404` when the entity is gone). A write
  with nothing to send compares the token with the entity's.
- **Without the token, last write wins.** An update or replace without `$cas`, and every delete,
  overwrites whatever changed since the caller read the entity. The service still requires
  `If-Match`, so the adapter reads the entity right before the write and sends that ETag (`*`
  for an entity that comes without one; a `412` to `*` matches nothing when one more read finds
  the entity gone, and is `STORE_FAILED` when it finds it: the service does not take `*`). A `412`
  (a change in the moment between that read and the write) has the ETag read and the write sent
  again, three attempts in all; then the write fails with `SERIALIZATION_FAILURE` (moost-db `503`).

Sets without the declaration have no token and are written without `If-Match`. A token in the
row of an insert is not sent. The table layer refuses a patch that carries `$cas` and writes no
column (a versioned touch).

### Errors

| Situation                                                                                                                  | Error                                                                                          |
| -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| a read OData cannot express, or the service metadata forbids                                                               | `DbError` `INVALID_QUERY` with the path                                                        |
| a filter or sort of a relation on OData v2                                                                                 | `DbError` `NOT_SUPPORTED` with the relation's path                                             |
| the service answers `400`                                                                                                  | `DbError` `INVALID_QUERY` with its messages, by field (see below)                              |
| a read needs more pages than the engine follows                                                                            | `DbError` `INVALID_QUERY` on `$limit`                                                          |
| a write the entity set does not allow (or its draft steps cannot carry), a write by filter or not by key, field operators  | `ODataNotSupportedError`: a `DbError` `NOT_SUPPORTED`                                          |
| a draft or a lock of the service blocks a write to a draft-enabled set                                                     | `DbError` `CONFLICT`, the service's message and code                                           |
| a grouped read the entity set cannot answer (see [Aggregation](#aggregation))                                              | `ODataNotSupportedError` for `aggregate`: a `DbError` `NOT_SUPPORTED`                          |
| a payload the engine refuses (unknown property, bad value)                                                                 | `DbError` `INVALID_QUERY`, entry `code` of the engine (`UNKNOWN_PROPERTY`, `INVALID_VALUE`, …) |
| the service answers `412` to a write with the caller's token                                                               | not an error: nothing matched (moost-db answers `409` with the current token)                  |
| the service answers `412` on each of three attempts (changed since the ETag was read)                                      | `DbError` `SERIALIZATION_FAILURE` (retryable)                                                  |
| the service answers `409`                                                                                                  | `DbError` `CONFLICT` with its messages, by field (see below)                                   |
| a write by key answers `404`                                                                                               | not an error: nothing matched                                                                  |
| the service answers `405` (a method it does not allow) or `501` (a method, function or query option it does not implement) | `DbError` `NOT_SUPPORTED` with its messages, by field                                          |
| the service answers another `5xx`, `401`, `403`, `428` or another status, a collection read `404`, no usable answer        | `DbError` `STORE_FAILED`                                                                       |
| a write without credentials, or with `sessions: false`, fails its CSRF check                                               | `DbError` `STORE_FAILED`, the `cause`'s `hint` `"session-required"`                            |
| the service's gateway answers `504`, or the call is aborted or times out                                                   | `DbError` `STORE_TIMEOUT`                                                                      |
| the service answers `429`                                                                                                  | `DbError` `STORE_THROTTLED`, `params.retryAfter` (seconds) when it named a wait                |
| a call of a table whose entity set the live service no longer has                                                          | a plain `Error`, before any request                                                            |

The original error is the `cause`. `@atscript/moost-db` answers a `DbError` `INVALID_QUERY` or
`NOT_SUPPORTED` with `400`, `CONFLICT` with `409`, `SERIALIZATION_FAILURE` with `503`, and the
store-failure codes `STORE_FAILED`, `STORE_TIMEOUT`, `STORE_THROTTLED` with `502`, `504` and `429`
(with `Retry-After`), on any controller, and logs every `5xx` with its cause. A store failure's
message is generic; what the service said stays in the cause. An `ODataNotSupportedError` is a
`DbError` with atscript-db's code `NOT_SUPPORTED`, one entry coded `NOT_SUPPORTED` without
`params`, and the adapter method as `operation`. The `DbError`s come from `dbFailureOf` of
`@atscript/odata`, the one mapping the browser client answers with too, and from `toDbError` for
what only a server answers so (its own credentials, connection and session). A `404` on a key read
is not an error (the entity is `null`); on a collection read it means the service or the entity set
is not where it was configured.

The messages of a `400` or `409` follow `messageEntries` of `@atscript/odata`, the rule the browser
client follows too, on v2 and v4: the service's leading message is the error's `message`, and an
entry of `errors` at its field when its target names one, else at `""` with the service's code when
it has one no detail repeats (`dbFailureOf`); every message with a target is an entry at
the field path it maps to (with the service's code); a detail without a target is an entry at `""`
unless it repeats the leading message; a pseudo target like SAP CAP's `/#TRANSIENT#` counts as
none.

## License

MIT

---

SAP, SAP S/4HANA and the other SAP products named here are trademarks or registered trademarks of SAP SE (or an SAP affiliate company) in Germany and other countries. Atscript OData is not affiliated with or endorsed by SAP SE.
