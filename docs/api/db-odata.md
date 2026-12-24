---
outline: [2, 3]
---

# `@atscript/db-odata`

Complete export reference for `@atscript/db-odata`. See [Moost Server](/guide/server) for the narrative; the adapter's behavior on reads, writes and relations is covered in [Relations](/guide/relations), [Writes and concurrency](/guide/writes) and [Aggregation](/guide/aggregation).

```bash
pnpm add @atscript/db-odata @atscript/odata @atscript/db @atscript/core @atscript/typescript @uniqu/core
```

One entry point (`.`), Node. The package plugs an OData service into [Atscript DB](https://db.atscript.dev): its entity sets become tables that work with everything that takes an atscript-db table, the REST controllers of `@atscript/moost-db` included. Schema sync is never run: the service owns its schema.

"An SAP® service" on this page means one whose `$metadata` an SAP S/4HANA® or SAP® Gateway system produced (RAP services included): the engine detects it and applies the `sap` [dialect](/guide/dialects).

## Classes

### `ODataSpace`

```ts
class ODataSpace extends DbSpace {
  /** The live source; absent on a space over an engine at hand. */
  readonly source?: ODataSource;
  /** The connection, once connect() succeeded (from the start on a fixed space). */
  get connection(): ODataConnection | undefined;
  /** The engine of the connection. Throws before the space is connected. */
  get service(): ODataService;
  connect(init?: ODataAdapterOptions["init"]): Promise<ODataConnection>;
  refusalOf(operation: ODataOperationRef<any, unknown, unknown>): ODataOperationVerdict | undefined;
  callOperation<P, R, K>(
    input: ODataTypedRunInput<P, R, K>,
  ): Promise<ODataCallAnswer<ODataRunValue<R, K>> | null>;
  callOperationByName(input: ODataNamedRunInput): Promise<ODataCallAnswer | null>;
  /** The view of a type, as on any space; once connected, an owned view follows the live entry first. */
  getView<T extends TAtscriptAnnotatedType>(type: T, logger?: TGenericLogger): AtscriptDbView<T>;
}
```

The `DbSpace` [`createODataSpace`](#createodataspace) returns: `space.getTable(Type)` as on any space. The generated types name their service as `@db.space`: register the space under that name with Moost DB's `provideDbSpace(space, "sales")`, and controllers bind by model token (`@TableController(sales.Order, …)`). Never run schema sync over it: the service owns its schema.

- **`connect(init?)`** reads the live `$metadata` and value-help documents, in the language the models were saved in, and makes the generated types live ([`createODataSource`](./odata#createodatasource)). It reads with the space's own `init`; its argument is an optional override. Call it once before `app.init()`: Moost creates the controllers there, and they read the tables' structure. It resolves with the same connection ever after. What the live metadata changed against the saved one is warned once through the space's `logger` (else `console.warn`), unless `onDrift` takes it. Rejects with what reading `$metadata` throws: the `ODataError` of a refused or failed read, the parser's `Error` for an answer that is no `$metadata` document.
- **`getView(type)`** (and `get(type)` of a view type) answers the view as any `DbSpace` does: a managed view (`@db.view.for`) reads through its entry table, a projection view only ([`supportsNativeViews()`](#odataadapter)); an external view (`@db.view 'Set'`) reads the entity set it names. Once the space is connected, an owned view of a generated declaration first follows the live entry ([`ODataConnection.rebase`](./odata#odataconnection)): get views after `connect()`. See [Views and computed columns](/guide/server#computed-columns).
- **`service`** throws `Error` until the space is connected.
- **`source`** is the live source of the space, for its `name`, `model` and `language`.
- **`refusalOf(handle)`** is the verdict of an operation of the build the live service no longer fits: `gone` (it no longer has it) or `incompatible` (the build's calls no longer fit it), with the reason; `undefined` when it fits. A live space computes the verdicts once, on `connect()`, when the live `$metadata` differs from the saved one, and lists them in the drift report ([`operationVerdicts`](./odata#operationverdicts)). The OData bases of `@atscript/moost-odata` refuse such an operation `404` or `500`.
- **`callOperation(input)`** calls an operation by its handle of `ops` ([`runOperation`](./odata#runoperation)) with the space's credentials, the session it keeps for them and its language, as the tables' calls are made: an unbound one, or a bound one (a table calls its own through `ODataAdapter.callOperation`). The handle types the call ([`ODataTypedRunInput`](./odata#odataruninput)): `params` is required when the operation has a required parameter, `rows` when it is called on rows, and the answer's `value` is its result, one per row on rows. `callOperationByName(input)` calls one only the live service has by name, untyped; a bound one names its set in `entitySet`. An operation the live service no longer fits is refused: `OPERATION_GONE` (`400`) or a plain `Error`; the parameters are validated against the live operation type (the validator's `ValidatorError`); what the call throws, and the error of each row in `failed`, is mapped as a table's `callOperation` maps it (see [`ODataAdapter`](#odataadapter), Operations): a `412` on the row's own `__etag` is that row's version mismatch, for you to answer (one row resolves `null`, a row of several is `{ index, error: null }` in `failed`), a row the service has no entity for a `DbError` `NOT_FOUND`, the rest as the tables' calls ([`toDbError`](#todberror)). Throws `Error` before the space is connected. The operations base of `@atscript/moost-odata` calls it, on no rows: it never resolves `null` there.

### `ODataAdapter`

```ts
class ODataAdapter extends BaseDbAdapter {
  constructor(
    service: ODataService | (() => ODataService | undefined),
    options?: ODataAdapterOptions,
  );

  readonly options: ODataAdapterOptions;
  /** The service the table is read from (a value-help service's engine for its types). */
  get service(): ODataService;
  /** The live service no longer has the entity set (a live space only). */
  get gone(): boolean;
  /** The entity set this adapter reads, as the query layer describes it. */
  get entitySet(): EntitySetDescription;
  /** The writes the service model allows on the entity set. */
  get allowedWrites(): Record<EntitySetWrite, boolean>;
  refusalOf(operation: ODataOperationRef<any, unknown, unknown>): ODataOperationVerdict | undefined;
  callOperation<P, R, K>(
    input: ODataTypedRunInput<P, R, K>,
  ): Promise<ODataCallAnswer<ODataRunValue<R, K>> | null>;
  callOperationByName(
    input: Omit<ODataNamedRunInput, "entitySet">,
  ): Promise<ODataCallAnswer | null>;
}
```

The `@atscript/db` adapter over one entity set; one instance per table. Its entity set is the table's name (`@db.table`, which the generator writes as the entity set's name). [`createODataSpace`](#createodataspace) creates one per table for you, so construct it yourself only to build a `DbSpace` by hand.

**Operations.** `callOperation(input)` calls an operation bound to the entity set by its handle ([`runOperation`](./odata#runoperation), the entity set filled in; typed as the space's), `callOperationByName(input)` one only the live service has by name, with the space's credentials and session: on the collection, or on `rows` (each with its key and, on a set with a version token, its `__etag`, sent as `If-Match` on a call that writes). The handle of an unbound operation is called unbound; a function, and a call on the collection, sends `If-Match: *` on a set with a version token. A `412` on the row's own `__etag` (sent by a call that writes; [`sendsRowToken`](./odata#sendsrowtoken)) resolves `null`: the entity changed since the caller read it, a version mismatch for the caller to answer (the OData bases answer `409` `VERSION_MISMATCH` with the current token). Code of your own that calls it answers as they do: read the row, then throw moost-db's `versionMismatchError(row.__etag)`, or `notFoundError()` when it is gone. Without the token the ETag is read right before the call (`*` where the set cannot be read from the root, or the entity comes without one), and read again after a `412` (three attempts, then `SERIALIZATION_FAILURE`). A row the service has no entity for (that read finds none, its call then not sent; or the call is answered `404` or `410`) is a `DbError` `NOT_FOUND`, which the OData bases answer with moost-db's `notFoundError()`: do so in code of your own. Everything else throws as the table's calls do. Several rows go out as one `$batch` by `input.grouping`: each failed row of an `isolated` run is in `failed`, its error mapped as a call on that row alone (a `DbError`, or `null` for a `412` on its own `__etag`); a refused `changeSet` run throws its one `DbError`, a message that names a row at that row (`[1]`). `refusalOf(handle)` is the verdict that refuses an operation, as on [`ODataSpace`](#odataspace). Both need the space's connection (`ODataAdapterOptions.connection`), which `createODataSpace` gives.

`service` may be a function that answers the engine once it is known: a live space connects after its tables are created. `service`, `gone` and `entitySet` throw `Error` before then. On a set the live service no longer has (`gone`), every call throws a plain `Error` before any request (the server's build no longer fits the service: Moost DB answers `500`); the controller bases of `@atscript/moost-odata` answer such a table `404` first. `allowedWrites` are the live service's. Every failure is a `DbError` ([`toDbError`](#todberror)).

What it declares to the table layer, and so what `/meta` and the table layer's own checks follow:

| Capability                                    | Answer                                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `supportsNestedObjects()`                     | `true`: complex types are nested objects, paths arrive as `Address.City`                          |
| `supportsNativeForeignKeys()`                 | `true`: referential integrity is the service's business                                           |
| `supportsNativeViews()`                       | `false`: a managed view reads through its entry table, a projection view only (see below)         |
| `supportsWithInRead()`                        | `true`: the relations of `$with` ride the read as `$expand`                                       |
| `supportsRelationFilters(mode)`               | `read`: a filter by a related row of a to-one navigation (`$some` / `$none`), OData v4; see below |
| `sharesStoreWith(other)`                      | only a table of the same service                                                                  |
| `canFilterField`, `canSortField`, `filterOps` | from the service model; a key or foreign key always takes `$eq` and `$in`                         |
| `isSearchable()`, `getSearchIndexes()`        | the entity set's free-text search, as one index named [`ODATA_SEARCH_INDEX`](#odata-search-index) |
| `aggregateFns()`                              | the functions of the set's `$apply`; none on OData v2                                             |
| `nativeDefaultFns()`                          | `store`: values the service fills in (`@db.default.store`)                                        |
| `supportsVersionTokens()`                     | `true`: the ETag is the version token (`@db.column.version.token`)                                |

| Method                                              | OData                                                                                              |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `findOne`, `findMany`, `count`, `findManyWithCount` | key read, `$filter` / `$select` / `$orderby` / `$skip` / `$top`, `/$count`, inline count           |
| `search`, `searchWithCount`                         | `search` (v2) or `$search` (v4), where the set allows it                                           |
| `aggregate`                                         | one `$apply` request (OData v4)                                                                    |
| `insertOne`, `insertMany`                           | `POST`; several rows one `$batch`, a changeset per row (one by one with `batch: false`); see below |
| `updateOne`, `replaceOne`, `deleteOne`              | `MERGE` / `PATCH`, `PUT`, `DELETE` of one entity by key                                            |
| `deleteMany`                                        | one `DELETE` per entity the filter names by its key, else refused; see below                       |
| `updateMany`, `replaceMany`                         | refused with `ODataNotSupportedError`                                                              |
| `ensureTable`                                       | does nothing                                                                                       |

**Writes by key.** The filter of `updateOne`, `replaceOne` and `deleteOne` needs an equality on every key property (else `ODataNotSupportedError`, before any request) and may carry further conditions: `{ ID: 1, order_ID: 7 }`. The entity has to meet them. The adapter reads it by the whole filter first; found, it is written with the ETag of that read as `If-Match`, so it cannot stop meeting them in between (without an ETag that moment stays open); not found, nothing is written and the result counts 0. With an expected version (`$cas`), that token is the `If-Match`: a stale one matches nothing. A filter that is the key alone needs no such read. `deleteMany` takes the same filters, one or several in an `$or`, and deletes one entity after the other: the first failure ends it, and what was deleted stays deleted. Any other filter is refused before the first request.

**Views.** An OData service holds none of an application's views, so `DbSpace.getView` reads a managed view (`@db.view.for`) through its entry table's adapter, selecting the view's columns: that works for a projection view, and any other view (joins, aggregates, `@db.compute` columns, renamed fields) is refused with Atscript DB's message, `View "X": ODataAdapter has no native views, so the view is read through its entry table — that works for projection views only (…)`. An external view (`@db.view 'Set'` without `.for`) reads the entity set it names. See [Views and computed columns](/guide/server#computed-columns).

**Filters by a related row.** A read, a count and an `aggregate()` take `$some` / `$none` on a to-one navigation of the same service, sent as its navigation path in `$filter` or in the `filter()` of the `$apply`. Any other relational predicate (to-many, OData v2, a navigation the set does not let a filter use, a write) is refused before any request with `REL_FILTER_NOT_SUPPORTED`. See [Filtering by a related row](/guide/relations#filtering-by-a-related-row).

`insertMany` of several rows sends one `$batch`, each row in a changeset of its own (one `POST` after the other with the space's `batch: false` or on a service without `$batch`): not atomic, the rows after a refused one still run. Every row created: `{ insertedCount, insertedIds }`. Rows refused: a `DbError` with the first refused row's code, its message "k of N rows were created; the row at [i] failed", every refused row's entries at that row (`[1].City`) and an entry `{ path: "[j]", code: "INSERTED", params: { insertedId } }` per row created; every row refused: the first row's message, no `INSERTED` entry ([`rowsFailure`](./odata#rowsfailure)). See [Several rows at once](/guide/writes#several-rows-at-once).

### `ODataNotSupportedError`

```ts
class ODataNotSupportedError extends DbError {
  name: string;
  /** The adapter method that was called (insertMany, updateOne, deleteMany, aggregate, …). */
  readonly operation: string;
  constructor(
    operation: string,
    entitySet: string,
    message?: string,
    cause?: unknown,
    entry?: { path?: string; code?: string },
  );
}
```

An operation the adapter refuses before any request: one OData cannot express (a write by filter, a field operator, a grouped read `$apply` has no form for), or one the service model does not allow (a write to a set that is not insertable, updatable or deletable, or one the draft steps of a draft-enabled set cannot carry, such as a child row with no way to its root). A `DbError` with code `NOT_SUPPORTED`, which moost-db answers `400`. Its one entry has no `params`, as Moost DB's own `NOT_SUPPORTED`, and is coded `NOT_SUPPORTED`, or as the browser client codes the same refusal (`entry`): a field operator `UNSUPPORTED_FIELD_OPERATOR` at its field, a version number `CAS_NOT_SUPPORTED` at `$cas`. The browser client answers a write the set does not allow, and a grouped read it cannot answer, with the same entry ([`dbFailureOf`](./odata#dbfailureof)).

## Functions

### `createODataSpace`

```ts
function createODataSpace(options: ODataSpaceOptions): ODataSpace;
```

Creates a [`ODataSpace`](#odataspace) whose tables are the entity sets of one OData service: `space.getTable(Order)` returns a table that reads the entity set `Order` was generated from. A type of one of the service's value-help services (`@odata.valueHelpService`) is read at that service's root, with the space's `init`.

The live form ([`ODataLiveSpaceOptions`](#odatalivespaceoptions)) reads the service's `$metadata` with `space.connect()`. Register it under the types' `@db.space` with `provideDbSpace`, and connect before `app.init()`:

```ts
// src/server/main.ts
import { createODataSpace } from "@atscript/db-odata";
import { TableController, provideDbSpace } from "@atscript/moost-db";
import { ODataTableController, basicAuth } from "@atscript/moost-odata";
import { MoostHttp } from "@moostjs/event-http";
import { Moost } from "moost";
import * as sales from "../odata/sales.as";
import { model } from "../odata/sales.model.gen";

const space = createODataSpace({
  baseUrl: "https://my-gateway.example.com/sap/opu/odata/sap/ZDEMO_ORDERS_SRV",
  query: { "sap-client": "100" },
  model,
  types: sales,
  init: basicAuth({ user: process.env.ODATA_USER!, password: process.env.ODATA_PASSWORD! }),
});
provideDbSpace(space, "sales"); // the types' @db.space

@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends ODataTableController<typeof sales.Order> {}

await space.connect(); // the live $metadata, before app.init()

const app = new Moost();
app.adapter(new MoostHttp()).listen(3000);
app.registerControllers(OrderSetController);
await app.init();
```

Every call of a table is made with:

- **the space's `init`**: the credentials the server was given for the service, a time limit (see [`@atscript/moost-odata`](./moost-odata#functions-credentials)).
- **the session the space keeps for the credentials it sends**: one per credential, so two credentials never share a session or a CSRF token. See [`ODataSessionOptions`](#odatasessionoptions).
- **the saved language**: when the models name a `language`, `Accept-Language: <language>` on every data call, unless `init` sets one, so labels and data texts come in one language.

An entity set the live service no longer has keeps its table: every call of it throws a plain `Error` (Moost DB: `500`; the OData controller bases answer `404` first), and the drift warning names it.

The fixed form ([`ODataFixedSpaceOptions`](#odatafixedspaceoptions)) takes an engine at hand and reads no `$metadata`; it is connected from the start. Use it for tests and tools:

```ts
import { createODataService } from "@atscript/odata";
import { createODataSpace } from "@atscript/db-odata";
import { model } from "./odata/sales.model.gen";
import { Order } from "./odata/sales.as";

const service = createODataService({
  model,
  baseUrl: "https://host/sap/opu/odata/sap/ZDEMO_ORDERS_SRV",
});
const space = createODataSpace({
  service,
  init: () => ({ headers: { Authorization: process.env.ODATA_AUTHORIZATION! } }),
});

const orders = space.getTable(Order);
await orders.findMany({
  filter: { CustomerId: "C0001" },
  controls: { $limit: 20, $with: [{ name: "Items" }] },
});
```

Over a model parsed from the `$metadata` alone, `getTable` of a value-help service type throws: create the engine from the generated model module. See [Credentials and sessions](/guide/credentials-sessions).

### `toDbError`

```ts
function toDbError(
  error: unknown,
  entitySet: string,
  model?: ServiceModel,
  parameters?: readonly string[],
): unknown;
```

Turns what the OData engine throws into the `DbError` the atscript-db stack expects, with the original as `cause`. For a failed operation call, `parameters` ([`runParameters`](./odata#runparameters)) reports a message about a parameter at it. The adapter applies it to every call; use it only in code of your own that calls the engine directly and should answer like a table.

- every failure [`dbFailureOf`](./odata#dbfailureof) of `@atscript/odata` maps (a refused read or write, a value that cannot be written, a read past `maxPages`, the service's `400`, `409`, `412`, `429` and `5xx`) becomes a `DbError` with that code and those entries: the one mapping the browser client answers with too;
- any other failure of the service is a call the service did not serve: `STORE_TIMEOUT` when the call was aborted (`callTimeout`), else `STORE_FAILED` (no answer, the server's credentials refused, a write without a session, a login page, a redirect answering a write, an answer that is no OData, another status; a precondition the service demands and its metadata does not declare, `428` or a `412` to no `If-Match`, with a message that says so and the entry code `PRECONDITION_REQUIRED`). One entry at `""` with a generic message; what the service said stays in `cause`.

Moost DB answers the store-failure codes `502`, `504` and `429` (with `Retry-After` from the entry's `params.retryAfter`) and logs every `5xx` with its cause; see [Errors](/guide/errors#server-answers). Anything else (a `DbError`, an error of `init`) is returned as it is. `model` maps the targets of the service's messages to field paths.

### `isODataNotSupportedError`

```ts
function isODataNotSupportedError(value: unknown): value is ODataNotSupportedError;
```

Also true for an `ODataNotSupportedError` created by another copy of this package.

## Constants

### `DEFAULT_SESSION_TTL`

```ts
const DEFAULT_SESSION_TTL: number; // 30 minutes, in milliseconds
```

How long an unused session is kept unless `sessions.ttl` says otherwise.

### `DEFAULT_MAX_SESSIONS`

```ts
const DEFAULT_MAX_SESSIONS = 1000;
```

How many sessions a space keeps unless `sessions.max` says otherwise.

### `ODATA_SEARCH_INDEX`

```ts
const ODATA_SEARCH_INDEX = "DEFAULT";
```

The name of the one search index an entity set with free-text search has. A search that names another index is refused.

## Types

### `ODataSpaceOptions`

```ts
type ODataSpaceOptions = ODataLiveSpaceOptions | ODataFixedSpaceOptions;
```

The options of [`createODataSpace`](#createodataspace): live, or over an engine at hand.

### `ODataLiveSpaceOptions`

```ts
type ODataLiveSpaceOptions = Omit<ODataSourceOptions, "verdicts" | "batch" | "warn" | "headers"> &
  Pick<TDbSpaceOptions, "logger" | "onClose" | "unwritable"> & {
    /** $batch settings: maxParts only (a Moost server never auto-batches); false: no $batch at all. */
    batch?: false | { maxParts?: number };
    /** Headers of every call: static ones, or a function called once per table operation. */
    headers?:
      | Record<string, string>
      | (() => Record<string, string> | Promise<Record<string, string>>);
    /** What every call to the service is made with; see ODataAdapterOptions. */
    init?: () => ODataCallInit | undefined | Promise<ODataCallInit | undefined>;
    /** The sessions the space keeps with the service, or false for none. */
    sessions?: ODataSessionOptions | false;
  };
```

A live space: everything [`ODataSourceOptions`](./odata#odatasourceoptions) takes but `verdicts`, which a space always sets (it holds the live service to the build's operations), and the space's own options. It takes the engine's [`draftLeftovers`](./odata#odataservicesettings) (`"discard"` by default, `"report"`: [Your own drafts](/guide/drafts#own-drafts)) and sets its `warn` to the space's logger. Its engine never auto-batches (`batch.auto` is the browser's: see [auto-batching](./odata#odataservicetransportoptions)): every call goes out as the request that made it sends it. A `$batch` goes out in three cases: an operation on several rows (`callOperation`), an `insertMany` of several rows, and a read whose URL is longer than 4,096 characters (a `$batch` of its one request).

| Option                                                                                | Meaning                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseUrl`, `query`, `dialect`, `merge`, `fetch`, `csrf`, `read`, `write`, `search`, … | The transport options and settings of the engine ([`ODataConnectOptions`](./odata#odataconnectoptions)); `search: false` keeps search only where the metadata declares it ([`ODataServiceSettings`](./odata#odataservicesettings)).                                                                                                                            |
| `headers`                                                                             | Headers of every call: static ones, or a function without arguments called once per table operation (and by `connect()`), as `init` is, whose own headers win. What it returns chooses the session, as the headers of `init` do ([`ODataSessionOptions`](#odatasessionoptions)).                                                                               |
| `model`, `types`                                                                      | The generated model module's `model` and the generated `.as` module, whole (`import * as sales`).                                                                                                                                                                                                                                                              |
| `copies`, `name`                                                                      | See [`ODataSourceOptions`](./odata#odatasourceoptions).                                                                                                                                                                                                                                                                                                        |
| `onDrift`                                                                             | Receives the drift report, operations included. Default: a warning through `logger`, else `console.warn`.                                                                                                                                                                                                                                                      |
| `init`                                                                                | The credentials of the server for the service, called once per table operation; also what `connect()` reads with by default.                                                                                                                                                                                                                                   |
| `sessions`                                                                            | `{ ttl, max }` of the sessions the space keeps ([`ODataSessionOptions`](#odatasessionoptions)); `false` for none (writes to an SAP service then fail).                                                                                                                                                                                                         |
| `batch`                                                                               | `{ maxParts }`, the most requests of one `$batch` (default 100). `false`: no `$batch` (its services are created with `batch: false`); an operation on several rows goes one call per row (refused, `NOT_SUPPORTED`, for a `changeSet` run), the space's own `callOperation` too; `insertMany` sends one `POST` after the other, and a long read goes as a GET. |
| `unwritable`                                                                          | What a write does with a property it may not set: a create-only one (`@db.writable.create`) in an update or replace, an update-only one (`@db.writable.update`) in a create. `"strip"` (default) drops it; `"reject"` refuses the write, `DbError` `FIELD_NOT_WRITABLE` (Moost DB: `400`), one entry per property. As on any `DbSpace`.                        |
| `logger`, `onClose`                                                                   | As on any `DbSpace`.                                                                                                                                                                                                                                                                                                                                           |

### `ODataFixedSpaceOptions`

```ts
type ODataFixedSpaceOptions = Pick<TDbSpaceOptions, "logger" | "onClose" | "unwritable"> & {
  /** The OData service whose entity sets are the tables of the space. */
  service: ODataService;
  init?: () => ODataCallInit | undefined | Promise<ODataCallInit | undefined>;
  sessions?: ODataSessionOptions | false;
};
```

A space over an engine at hand, read from no `$metadata`: for tests and tools. `init`, `sessions` and `unwritable` work as on a live space. No `$batch`, as a live space's `batch: false`, is the service's own option ([`ODataServiceTransportOptions`](./odata#odataservicetransportoptions)): `createODataSpace({ service: createODataService({ model, baseUrl, batch: false }) })`.

### `ODataSessionOptions`

```ts
interface ODataSessionOptions {
  /** Milliseconds a session is kept after its last use. Default DEFAULT_SESSION_TTL. */
  ttl?: number;
  /** The most sessions kept at once. Default DEFAULT_MAX_SESSIONS. */
  max?: number;
}
```

The sessions a space keeps with the service: the service's cookies and the CSRF token a write needs. The space keeps one per credential its calls send, told apart by the SHA-256 of the call's headers (those of `init` and of a `headers` function) except `Accept-Language` and the trace headers `traceparent`, `tracestate`, `x-request-id`, `x-correlation-id` and `sap-passport`, so two credentials never share a session. With one technical user that is one session; a rotating token starts a new one. Calls without credentials stay stateless. A call whose `init` brings a session of its own keeps it. One more session than `max` drops the one unused for the longest time; a dropped session is no error, the next call starts a new one. Keep `ttl` at or below the idle timeout of the service's own sessions. A `ttl` or `max` that is not a positive number throws. See [Sessions](/guide/credentials-sessions#sessions).

### `ODataAdapterOptions`

```ts
interface ODataAdapterOptions {
  /** Called once per adapter operation: session, headers, signal, page limit of every call. */
  init?: () => ODataCallInit | undefined | Promise<ODataCallInit | undefined>;
  /** The saved model of a live space: describes a set the live service no longer has. */
  saved?: ServiceModel;
  /** The space's connection, once connected: what operations run on. */
  connection?: () => ODataConnection | undefined;
}
```

`init` runs at the time of the call, so it may read the request context; the reads a write makes (its ETag read, the CSRF fetch) and the write itself carry the same answer. An error it throws reaches the caller unchanged. In Node every write to an SAP service needs a `session` in it; a space puts one in for you. `saved` is what `createODataSpace` gives the adapters of a live space: a set the live service no longer has is described by it, and every call of its table is refused as gone. `connection` is the space's connection, which `callOperation` runs on; `createODataSpace` gives it. Whether several rows go out as one `$batch` is the service's: one created with `batch: false` sends none. See [`ODataCallInit`](./odata#odatacallinit).
