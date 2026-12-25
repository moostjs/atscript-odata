---
outline: [2, 3]
---

# `@atscript/odata-client`

Complete export reference for `@atscript/odata-client`. See [The browser client](/guide/browser-client) for the narrative.

```bash
pnpm add @atscript/odata-client @atscript/db-client @atscript/db @atscript/core @atscript/typescript @uniqu/core
```

Two entry points: `.`, browser and Node, and [`/vite`](#atscript-odata-client-vite), a Vite plugin for an app deployed into an SAP® system. The client stands in for the `Client` of [`@atscript/db-client`](https://db.atscript.dev/http/client): [Atscript UI](https://ui.atscript.dev) tables, filters, forms and value helps work against an OData v2 or v4 service with no Atscript server in between.

## Classes

### `ODataClient`

```ts
const ODataClient: ODataClientConstructor;

interface ODataClientConstructor {
  new <
    T extends AtscriptClientShape = AtscriptClientShape,
    W extends AtscriptClientShape = WriteOf<T>,
  >(
    options: ODataClientOptions,
  ): ODataClient<T, W>;
  readonly prototype: ODataClient;
}

interface ODataClient<
  T extends AtscriptClientShape = AtscriptClientShape,
  W extends AtscriptClientShape = WriteOf<T>,
> extends ClientLike<T, W, ODataClientCallOptions> {
  /** The engine the client reads through. Known once the client is connected. */
  readonly service: ODataService;
  readonly entitySet: string;
  /** The type of the entity set. Known once the client is connected. */
  readonly type: TAtscriptAnnotatedType;
  /** The URL atscript-ui knows the entity set by. */
  readonly url: string;
}
```

A client for one entity set. It is a `ClientLike<T, W, ODataClientCallOptions>` of `@atscript/db-client` (every public member of `Client`, its calls taking [`ODataClientCallOptions`](#odataclientcalloptions)), not a subclass: `instanceof Client` is false, and atscript-ui's client factories take it as it is. `T` types the reads, `W` the writes: `insert`, `update`, `replace` and `remove`, as db-client's [`Client<T, W>`](https://db.atscript.dev/http/client#write-model). `W` defaults to db-client's `WriteOf<T>`: a `@db.view.writable` view's entity set type, else `T`. You rarely construct one yourself: [`createODataClientFactory`](#createodataclientfactory) creates one per URL.

A client of a view ([`ODataClientTarget`](#odataclienttarget) `view`) reads the entity set as the view: its `@db.compute.host` fields are computed after each read and refused in a filter, a sort or a grouped read (`ClientError` 400 `FIELD_HOST_COMPUTED`), its writes (a `@db.view.writable` view) go to the entity set without the view's own fields, and any other view refuses writes (`ClientError` 400 `NOT_SUPPORTED`). See [Views and computed columns](/guide/browser-client#computed-columns).

A client of a live service connects before its first call (see [`ODataClientOptions`](#odataclientoptions) `connect`). Until then `service` and `type` throw an `Error`; every method works and connects first.

| `Client` member                                                          | `ODataClient`                                                                                                                                |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `meta()`, `metaEtag()`, `invalidateMeta()`, `getValidator()`             | Built from the service model and the entity set's type ([`buildMeta`](#buildmeta)), once for all clients of the set until `invalidateMeta()` |
| `query()`, `count()`, `pages()`, `one()`                                 | OData reads; `one()` resolves `null` for a missing entity                                                                                    |
| `insert()`, `update()`, `replace()`, `remove()`                          | OData writes where the entity set allows them; see [Writes and concurrency](/guide/writes)                                                   |
| `preflight(data, mode)`                                                  | A write's checks without the request; see [Checking a write](/guide/writes#preflight)                                                        |
| `aggregate()`                                                            | One OData v4 `$apply` request; see [Aggregation](/guide/aggregation)                                                                         |
| `geoSearch()`, `geoPages()`, `actionOnQuery()`, `countActionTarget()`    | Reject with `ClientError` 400 `NOT_SUPPORTED`, no call made                                                                                  |
| `action()`, `getActionForm()`, `availableActions()`, `$actions` on reads | The operations bound to the set's type, with `operations` (see below)                                                                        |
| `getActionFormTexts()`                                                   | `undefined`: the forms carry their labels                                                                                                    |

**Actions.** With the service's [`operations`](#odataclientoptions) (the factory passes them), the operations of the live service bound to the set's type are the client's db actions, as a Moost server's generated base declares them (see [Operations in the browser](/guide/operations#in-the-browser)):

- `meta().actions`: one per operation, named by its key in `ops` (the local name), `level` `rows` or `table`, `processor: "backend"`, `label` the `@meta.label` of its live `<Name>Params` type (else the name), `inputForm` where that type has properties, `value` `<url>/actions/<name>` (nothing is fetched from it).
- `getActionForm(name)`: the live `<Name>Params` type; `null` for an action without parameters or not listed.
- `action(name, ids?, input?)`: `input` validated against the form (`ClientValidationError`); on rows (`ids`, an array of key objects) the rows' tokens read in one collection read where the call writes on a set with a version token, unless its reads must filter outside the key (a row not found: `ClientError` 404; one id and one row read is that id's row, whatever literal form the id was written in, several are matched by the keys the codec writes); then [`runOperation`](./odata#runoperation) with each token as `If-Match` (a `412` on it: that row's `VersionMismatchError`), several rows as one `$batch` by the live operation's grouping (`isolated` where the `$metadata` names none; one call per row with the registration's `batch: false`, a `changeSet` run then refused `ClientError` 400 `NOT_SUPPORTED`). On rows it answers [`ODataRowsAnswer`](./odata#odatarowsanswer), as a Moost server's generated base does: every row of several failed is the first row's error with every row's entries at `[i]`, a refused `changeSet` run its one error (see [Several rows](/guide/operations#several-rows)), one row's failure its own error; `skipped` is always empty. On the collection: `{ value, message?, messages?, details? }`. An action not listed: `ActionNotFoundError`; `ids` that are no array on rows: `TypeError`.
- `availableActions(id)`: `{ actions }`, the row actions whose availability path is not `false` on the row (one read of the key and the paths); `{ actions: [] }` for a row that does not exist.
- `$actions: true` in the controls of `query()`, `pages()` or `one()`: each row gets `$actions`, those row actions. A `$select` is widened by the paths it lacks, which are taken out of the rows again. Rows are left alone when the set has no row actions.

The availability is a hint: no call is refused by it. Without `operations` the client declares no actions, and `action()` throws `ActionNotFoundError`, as `Client` does for such a backend.

Errors are db-client's classes: `ClientError`, `ClientValidationError`, `VersionMismatchError`, `TransportError`. See [Errors](/guide/errors).

**The `batch` call option.** The options of `query`, `count`, `pages`, `aggregate`, `one`, `insert`, `update`, `replace` and `remove` are [`ODataClientCallOptions`](#odataclientcalloptions), which take `batch` (see [Batching](/guide/browser-client#batching)):

| `batch`                                            | The call                                                                                                                                                                                         |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| absent                                             | is auto-batched with the calls of the same pass, where its service's engine auto-batches (a live registration's does, unless it says `batch: false`).                                            |
| `false`                                            | goes out alone, its pre-reads and retries too.                                                                                                                                                   |
| an [`ODataClientBatch`](#odataclientbatch)         | queues its request in that batch: a read as a part of its own, a write in a changeset of its own. A pre-read goes out before it, alone; what follows its answer goes out after the batch, alone. |
| an [`ODataClientChangeset`](#odataclientchangeset) | a write queues its request in that changeset; a read is refused (`TypeError`).                                                                                                                   |

Given a batch or changeset, an array `insert`, `update` or `replace`, a client of another service root (a value-help service, another registration) and a call whose session or headers differ from the batch's first call throw `TypeError`; a batch that has gone out throws `Error`. Only an `ODataClient` reads it: a client of another backend (the factory's `fallback`) ignores it.

## Functions

### `createODataClientFactory`

```ts
function createODataClientFactory(options: ODataClientFactoryOptions): ODataClientFactory;
```

Creates the client factory atscript-ui routes through. A URL `<prefix>/<service>/<EntitySet>` gets an `ODataClient` for that entity set; a URL `<prefix>/<service>/<value-help service>/<EntitySet>` (segments URI-encoded) one for a set of a value-help service; every other URL goes to `fallback`.

A live service ([`LiveServiceRegistration`](#liveserviceregistration)) is read on the first call of any of its clients, or by [`connect()`](#odataclientfactory): its `$metadata` and value-help documents, in the language the models were saved in, one read for all its clients. Its generated module's classes are the live declarations from then on (see [`createODataSource`](./odata#createodatasource)).

- **Before the read**, a URL of the service gets a client that connects first.
- **An entity set the live service lacks** answers every call with `ClientError` 404 `NOT_FOUND`.
- **A failed read is not kept**: the next call reads again, so a user who signs in again needs no reload. Its error is what a data call throws for the same failure (`ClientError` with the status, 401 `UNEXPECTED_CONTENT` for a login page, `TransportError` for no answer or an answer that is no `$metadata`).
- **A read that hangs** ends with the calls that wait for it: once every one of them has given up by its `signal`, the read is cancelled and the next call reads again. A call without a `signal`, and `connect()`, wait as long as the read takes.
- **`db.http.path`.** Once a service is connected (a fixed one: at once), the factory writes each entity set's URL into its type as `db.http.path`. That is how atscript-ui finds the target of a foreign key or of a `@ui.valueHelp`. A type object carries one URL: registering it with a second factory under another prefix or name re-points it.
- **Views.** A thin view of an entity set's type (`@db.view.for`) is served at `<prefix>/<service>/<view name>` once the factory has seen it (`urlOf`, `client`, `computeHost`), its URL written into it as `db.http.path`. Its client reads the entity set as the view, its host fields computed by [`computeHost`](#odataclientfactory). An owned view follows its entity set's live type ([`ODataConnection.rebase`](./odata#odataconnection)).

Throws for a service registered twice, and for fixed types that do not belong to the service they are registered with.

```ts
// src/main.ts
import { createODataClientFactory } from "@atscript/odata-client";
import { setDefaultClientFactory } from "@atscript/ui";
import { createApp } from "vue";
import App from "./App.vue";
import * as sales from "./odata/sales.as";
import { model } from "./odata/sales.model.gen";

const odata = createODataClientFactory({
  services: [
    {
      baseUrl: "/sap/opu/odata/sap/ZDEMO_ORDERS_SRV",
      query: { "sap-client": "100" },
      model,
      types: sales,
    },
  ],
});
setDefaultClientFactory(odata);
odata.connect().then(() => createApp(App).mount("#app"), showStartError); // React: createRoot(…).render(<App />)
// <AsTableRoot url="/odata/sales/OrderSet" /> now reads OData
```

`showStartError` stands for your own code. See [Browser client](/guide/browser-client#connecting).

### `buildMeta`

```ts
function buildMeta(options: BuildMetaOptions): MetaResponse;
```

Builds the `/meta` answer of an entity set, as `@atscript/moost-db` answers `GET /meta` for a table: the type serialized by `serializeMetaType` of `@atscript/db/meta` (the code moost-db serves `/meta` with, so the two are byte-identical for the same type), the fields with their sort and filter capabilities and `filterOps`, the key, the relations the service expands, `versionColumn`, the reads and the writes the set allows in `crud`, the aggregate functions, and the `actions` given. `ODataClient.meta()` answers this, with its actions. Throws when the model has no such entity set or the type is not an interface.

With `view` (`type` is then the view's), each host field the type serves is listed as `{ sortable: false, filterable: false, hostComputed: true, readOnly: true }`, one whose input the type lacks is left out of `fields` and `type` alike (a `$select` naming it is refused as an unknown field: 400 `INVALID_QUERY`, an `UNKNOWN_FIELD` entry), and `crud` lists the writes only for a `@db.view.writable` view. For a type marked [`@db.table.appendOnly`](/guide/annotations#db-table-append-only), or a view of one, `crud` lists `insert` alone. Keys, relations, the version token and the actions stay the entity set's.

### `toClientError`

```ts
function toClientError(error: unknown, context?: ODataClientErrorContext): unknown;
```

Turns what the OData engine throws into what `@atscript/db-client` throws, so one `instanceof ClientError` / `instanceof TransportError` branch handles both backends. An error that is already db-client's, or one this package does not know, comes back unchanged.

A failure a Moost server answers with a `DbError` ([`dbFailureOf`](./odata#dbfailureof) of `@atscript/odata`, the one mapping both hosts use) becomes the `ClientError` the Moost server's answer becomes: the status Moost DB gives the code, and its body (`message`, `statusCode`, `code`, `errors`). Both hosts give the same status and entries; branch on the entries' codes (on the server Moost DB's own checks may refuse a field first, with its code and wording at the top).

| Thrown by the engine                                             | Result                                                                                                                                        |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `ODataQueryError` `UNSUPPORTED_AGGREGATE`, `UNSUPPORTED_ON_V2`   | `ClientError` 400 `NOT_SUPPORTED`                                                                                                             |
| `ODataWriteError` of `writeRefusal` (`NOT_INSERTABLE`, …)        | `ClientError` 400 `NOT_SUPPORTED`                                                                                                             |
| `ODataQueryError` (other)                                        | `ClientError` 400 `INVALID_QUERY`; `UNKNOWN_FIELD`, `FIELD_NOT_PERMITTED`, `UNKNOWN_RELATION` at `$with`, else the engine's code on the entry |
| `ODataWriteError` (other)                                        | `ClientError` 400 `INVALID_QUERY`; the engine's code on the entry, payload path                                                               |
| `ODataValueError`                                                | `ClientError` 400 `INVALID_QUERY`, the property                                                                                               |
| `ODataServiceError` `PAGE_LIMIT`                                 | `ClientError` 400 `INVALID_QUERY` on `$limit`                                                                                                 |
| `ODataError` `400`                                               | `ClientError` 400 `INVALID_QUERY`, the service's messages by field                                                                            |
| `ODataError` `409`                                               | `ClientError` 409 `CONFLICT`, the service's messages by field                                                                                 |
| `ODataError` `412` (the last attempt of a last-write-wins write) | `ClientError` 503 `SERIALIZATION_FAILURE`                                                                                                     |
| `ODataError` `429`                                               | `ClientError` 429 `STORE_THROTTLED`, the service's `Retry-After` as `params.retryAfter` (seconds) on the entry                                |
| `ODataError` `504`                                               | `ClientError` 504 `STORE_TIMEOUT`                                                                                                             |
| `ODataError` `405`, `501`                                        | `ClientError` 400 `NOT_SUPPORTED`, the service's messages by field                                                                            |
| `ODataError` `5xx` (other)                                       | `ClientError` 502 `STORE_FAILED`                                                                                                              |
| `ODataError` `http` / `csrf` (other statuses)                    | `ClientError` with the HTTP status, the service's code and messages by field (`401`, `403`: the user's own session)                           |
| `ODataError` `unexpected-content`, an HTML page or a redirect    | `ClientError` 401 `UNEXPECTED_CONTENT`                                                                                                        |
| `ODataError` `network` / `aborted`, an unreadable `2xx`          | `TransportError`                                                                                                                              |
| `ValidatorError` (an operation's parameters, `runOperation`)     | `ClientValidationError` (400): the validator's entries, `code` and `params` kept                                                              |

### `messagePath`

```ts
function messagePath(target: string | undefined, context?: ODataClientErrorContext): string;
```

Maps the target of a service message to a field path of the entity set: [`messagePath`](./odata#messagepath) of `@atscript/odata`, with this package's context type.

### `unsupportedOperation`

```ts
function unsupportedOperation(operation: string, entitySet: string): ClientError;
```

The error of an operation the client does not implement: `ClientError` 400 `NOT_SUPPORTED`. Useful when you wrap the client and want to refuse the same way.

## Constants

### `DEFAULT_ODATA_PREFIX`

```ts
const DEFAULT_ODATA_PREFIX = "/odata";
```

The URL prefix OData entity sets are addressed under unless the factory is given another.

### `DEFAULT_QUERY_LIMIT`

```ts
const DEFAULT_QUERY_LIMIT = 1000;
```

Rows `query()` returns when the query sets no `$limit`, as moost-db's `/query` does.

## Types

### `ODataClientFactoryOptions`

```ts
interface ODataClientFactoryOptions {
  services: ClientServiceRegistration[];
  /** Default DEFAULT_ODATA_PREFIX. A trailing slash is ignored. */
  prefix?: string;
  /** Client of every other URL. Default: a plain db-client Client. */
  fallback?: (url: string, options?: ODataClientFactoryCallOptions) => ClientLike;
  /** Send atscript-ui's locale as Accept-Language (default), or leave the language to the service. */
  locale?: "accept-language" | "ignore";
  /** For every client: rows query() returns without $limit. Default 1000; 0 reads everything. */
  queryLimit?: number;
  /** For every client: session, headers and page limit of every OData call. */
  call?: ODataCallInit;
}
```

One application can mix OData and Atscript DB backends: the fallback serves every URL outside the prefix.

### `ClientServiceRegistration`

```ts
type ClientServiceRegistration = LiveServiceRegistration | FixedServiceRegistration;
```

One OData service a client factory serves. An application registers its services live.

### `LiveServiceRegistration`

```ts
type LiveServiceRegistration = Omit<ODataSourceOptions, "onDrift" | "verdicts" | "batch"> & {
  /** $batch settings: maxParts (default 100), auto (default true); false: no $batch unless asked for. */
  batch?: false | ODataSourceOptions["batch"];
};
```

A service read live: [`ODataSourceOptions`](./odata#odatasourceoptions) of `@atscript/odata`, without `onDrift` and `verdicts`; its [`draftLeftovers`](./odata#odataservicesettings) is `"discard"` unless the registration says `"report"` ([Your own drafts](/guide/drafts#own-drafts)), and it auto-batches by default (`batch.auto` of [`ODataServiceTransportOptions`](./odata#odataservicetransportoptions)). The browser runs on whatever the live service has: it computes no drift report and no operation verdicts and logs nothing about a change, and code that names a property or an operation the live service dropped fails at runtime (see [In the browser](/guide/live-metadata#in-the-browser)).

| Option                                                                               | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseUrl`, `query`, `headers`, `credentials`, `dialect`, `merge`, `session`, `fetch` | The transport options ([`ODataServiceTransportOptions`](./odata#odataservicetransportoptions)).                                                                                                                                                                                                                                                                                                                                                                     |
| `model`                                                                              | The `model` export of the generated `*.model.gen.ts`.                                                                                                                                                                                                                                                                                                                                                                                                               |
| `types`                                                                              | The generated `.as` module, whole: `import * as sales from "./odata/sales.as"`.                                                                                                                                                                                                                                                                                                                                                                                     |
| `name`                                                                               | The URL segment of the service. Default: the name the models were generated with.                                                                                                                                                                                                                                                                                                                                                                                   |
| `copies`                                                                             | The app's `annotate X as Y` copies that annotate properties (see [Your annotate blocks](/guide/live-metadata#your-annotate-blocks)).                                                                                                                                                                                                                                                                                                                                |
| `language`, `entitySets`                                                             | Only for a registration without `model`: the language to read the `$metadata` in (the models name theirs; data calls and operations carry the caller's locale instead), and the entity sets to build types for.                                                                                                                                                                                                                                                     |
| `batch`                                                                              | `false`: no auto-batching, every call goes out alone unless it is given a batch of [`createBatch`](#odataclientfactory), an action on several rows goes one call per row (a `changeSet` run refused), an array insert one create per row: the registration's services are created with the engine's [`batch: false`](./odata#odataservicetransportoptions). `{ maxParts }`: the most requests one `$batch` carries. See [Batching](/guide/browser-client#batching). |
| `search`                                                                             | `false`: an entity set is searchable only where the metadata declares it, not by the OData v4 default ([`search`](./odata#odataservicesettings)): for a v4 service that refuses `$search`.                                                                                                                                                                                                                                                                          |

A `session` given here is the session of the service's clients. In a server process that calls for several users, use one factory per user, each with its own session; a `headers` function, or `call.headers` with more than `Accept-Language` and trace headers, without a session shares no cookies, no CSRF token and no `$batch` between calls there. Without `model` and `types` the registration is runtime-only: the types are built from the live document, and the app cannot import them (see [Without generated models](/guide/live-metadata#without-generated-models)).

```ts
// Runtime-only: no build step, no TypeScript types.
const odata = createODataClientFactory({
  services: [
    {
      name: "sales",
      baseUrl: "/sap/opu/odata/sap/ZDEMO_ORDERS_SRV",
      entitySets: ["OrderSet", "CustomerSet"],
    },
  ],
});
const { sales } = await odata.connect();
// sales.plan.skipped lists what the types do not express
```

### `FixedServiceRegistration`

```ts
interface FixedServiceRegistration {
  /** The name in URLs; use the name the types were generated with (@db.space). */
  name: string;
  service: ODataService;
  /** The generated module (import * as sales), the types of buildServiceTypes, or its result. */
  types: Record<string, unknown>;
}
```

A service whose engine and types are at hand, read from no `$metadata`: for tests and tools. `service` comes from [`createODataService`](./odata#createodataservice), and batches as it was created (`batch: { auto: true }` to auto-batch). Entries of `types` that are not entity set types (`@db.table`) serve no URL; the operation types (`<Name>Params`) among them are the forms of the service's operations. A type of an entity set the model does not have is refused.

### `ODataClientFactory`

```ts
interface ODataClientFactory {
  <T extends AtscriptClientShape = AtscriptClientShape, W extends AtscriptClientShape = WriteOf<T>>(
    url: string,
    options?: ODataClientFactoryCallOptions,
  ): ClientLike<T, W, ODataClientCallOptions>;
  /** The client of the entity set (or view) a generated type is of, typed by it; W types the writes. */
  client<
    T extends TAtscriptAnnotatedType & AtscriptClientShape,
    W extends AtscriptClientShape = WriteOf<T>,
  >(
    type: T,
    options?: ODataClientFactoryCallOptions,
  ): ODataClient<T, W>;
  /** The URL of the entity set a generated type is of, or of the view it is. */
  urlOf(type: TAtscriptAnnotatedType): string;
  /** The URL of an entity set, or of a set of one of its value-help services. */
  urlOf(service: string, entitySet: string, valueHelpService?: string): string | undefined;
  /** The service and entity set a URL addresses (and the view, for a view's); undefined for a URL of the fallback. */
  resolve(
    url: string,
  ): { service: string; entitySet: string; valueHelpService?: string; view?: string } | undefined;
  /** Registers the computation of a view's @db.compute.host fields. */
  computeHost<V extends TAtscriptAnnotatedType & AtscriptClientShape>(
    view: V,
    /** THostComputeFn of @atscript/db/meta over the view's row. */
    compute: THostComputeFn<Partial<ViewRow<V>>>,
  ): void;
  /** Connects the live services (all, or the one named) now. */
  connect(service?: string): Promise<Record<string, LiveServiceConnection>>;
  /** Calls an operation by its handle of `ops`, typed by it alone. */
  call<P, R, K>(
    operation: ODataOperationRef<P, R, K>,
    // the input is required when the operation has a required parameter or is called on rows
    ...input: {} extends ODataTypedCallInput<P, K>
      ? [input?: ODataTypedCallInput<P, K>, opts?: ODataOperationCallOptions]
      : [input: ODataTypedCallInput<P, K>, opts?: ODataOperationCallOptions]
  ): Promise<ODataCallAnswer<R>>;
  /** Calls an operation by its name, untyped: one only the live service has. */
  callByName(
    operation: string | ODataOperationName,
    input?: ODataUntypedCallInput,
    opts?: ODataOperationCallOptions,
  ): Promise<ODataCallAnswer>;
  /** A new batch of a registered service (the name may be left out with one service). */
  createBatch(service?: string): ODataClientBatch;
}

/** The row of a generated class: CoffeeRow for typeof CoffeeRow. */
type ViewRow<V> = V extends new () => infer R ? R : Record<string, unknown>;
```

Pass it to `setDefaultClientFactory` of `@atscript/ui`, or to one table's `clientFactory`. The clients it returns take [`ODataClientCallOptions`](#odataclientcalloptions): an entity set's `ODataClient` reads `batch`, a fallback client ignores it.

- **`connect(service?)`** reads the live services now and resolves with their [connections](#liveserviceconnection) by service name (`{ name, service, types, plan?, fast }`). Call it before the app mounts, so every type the app hands to Atscript UI is the live one; the clients would connect on their first call anyway, and share the same read. It rejects as a client call would for the same failure: `ClientError` when the service refuses the read (401 `UNEXPECTED_CONTENT` for a login page), `TransportError` when it cannot be reached or answers no `$metadata` document. An unknown name throws `Error`.
- **The call `odata<T, W>(url, options?)`** is generic like Atscript UI's `TypedClientFactory`: the type arguments type the client (`W`, default `WriteOf<T>`, its writes), and nothing checks them at runtime.
- **`client<T, W>(type, options?)`** answers the [`ODataClient`](#odataclient) of the entity set a generated type is of, typed by it: its URL is `urlOf(type)`. A type of a value-help service gets the client of that service's set (see [Typed clients](/guide/browser-client#typed-clients)). A thin view gets a client that reads the entity set as the view; `W` types its writes, by default `WriteOf<T>`: a `@db.view.writable` view's entity set type, so `odata.client(CoffeeRow)` writes `roastery.Coffee` (see [Views and computed columns](/guide/browser-client#computed-columns)).
- **`urlOf(type)`** answers the URL the factory serves the type at, under the name of the registration that holds it; before a live service is connected, it reads it from the type's own metadata: the service (`@db.space`), the entity set (`@db.table`) and `@odata.valueHelpService`. It throws `Error` for a type with no `@db.table`, one of a service the factory does not register, and, once the service is connected, one of an entity set the live service does not have. For a view (`@db.view.for E`) it answers `<prefix>/<service>/<view name>`, the name its `@db.view`, else its declaration name, and the service the registration of `E`; it throws for a view the browser cannot read (not thin), one over a set of a value-help service, and one named as an entity set of its service or as another view of it.
- **`resolve(url)`** answers the service and entity set a URL addresses, the value-help service for a set of one, and for a view's URL its entity set and `view`, the view's name; `undefined` for a URL of the fallback.
- **`computeHost(view, compute)`** registers the computation of a view's `@db.compute.host` fields, as a Moost server's controller implements `computeHost`. After every `query`, `pages` and `one` of the view's client, and on the row `insert(…, { returning: true })` returns, `compute(rows, ctx)` fills the host fields named in `ctx.fields` (those the read's `$select` names, all of them without one) on the rows in place; the inputs read only for them are taken out again, but for the key, which every row keeps, and so is every host field the read does not serve. `rows` are `Partial` of the view's row. It is not called for `count`, `aggregate`, the rows of `$with`, or a `one` that finds nothing. What it throws is the read's error; on the row an insert returns, the insert stands: the result comes without `row`, and `console.warn` logs why. Until it is registered, every call of a view with host fields rejects with an `Error`. It throws `Error` for a type that is no view (no `@db.view.for`) or no view the browser reads, a view without host fields, and one registered already. Call it as a statement after the factory.
- **`urlOf(service, entitySet, valueHelpService?)`** answers, before a live service is connected, the URL its entity set would have; `undefined` for a service that is not registered or, once connected, an entity set it does not serve.
- **`call(handle, input?, opts?)`** calls an operation of a registered service by its handle of the model module's `ops` ([`ODataOperationRef`](./odata#odataoperationref)), connecting it first (see [Calling an operation](/guide/operations#calling-an-operation)). The handle types the call ([`ODataTypedCallInput`](./odata#odatatypedcallinput)): `params` is required when the operation has a required parameter, `row` when it is called on rows and refused otherwise, and the answer's `value` is its result. A name passed to it rejects with an `Error` pointing to `callByName`.
- **`callByName(operation, input?, opts?)`** calls an operation by its name, untyped: one only the live service has, or one of a registration without a model. A name (`"GetPrice"`, `"Ns.release"` for a v4 bound operation) is of the factory's only service, a bound one's set in `input.entitySet`; with several services pass an [`ODataOperationName`](#odataoperationname), or the call throws `Error` (so does a service that is not registered).
- **Both calls**: the operation is found in the live service by name and binding, its form is the live plan's type of the operation found (not the class the handle's `paramsType` names), and `params` is validated against it (`ClientValidationError`). `row` (an operation on rows) sends its `__etag` as `If-Match` on a call that writes (a v4 action, a v2 import that is not a `GET`; a function, and a call on the collection, sends `If-Match: *` on a set with a version token), a `412` on it a `VersionMismatchError` with the current token (a 404 when gone); without a token the runner reads the ETag first, last-write-wins (a row that read does not find, or whose call the service answers `404`, is `ClientError` 404 `NOT_FOUND`, as a Moost server answers it). `extra` (v2 only) sends undeclared parameters untyped. Answers `{ value, message?, messages?, details? }`, `value` what the operation returned (for the row); fails as [`toClientError`](#toclienterror) maps it, an operation the live service lacks `ClientError` 400 with `UNKNOWN_OPERATION` on the entry. The calls go with the factory's `call` defaults and the session the service's clients share; `opts.signal` aborts, and `opts.locale` goes out as `Accept-Language` ([`ODataOperationCallOptions`](#odataoperationcalloptions)), as the clients send atscript-ui's locale.

- **`createBatch(service?)`** answers a new [`ODataClientBatch`](#odataclientbatch) of a registered service: the calls of its clients given `{ batch }` go out as one `$batch` when it is sent. Without a name it is of the factory's only service; with several services, or a name that is not registered, it throws `Error`. The service need not be connected yet.

```ts
import { ops } from "./odata/sales.model.gen";

const { value } = await odata.call(ops.GetPrice, { params: { Material: "M-100" } });
const order = await odata.client(sales.Order).one("4500000001");
await odata.call(ops.OrderSet.ReleaseOrder, { row: order!, params: { Note: "ok" } });
await odata.callByName("Z_RECALC", { params: { Plant: "1000" } }); // only the live service has it
```

### `ODataClientCallOptions`

```ts
interface ODataClientCallOptions extends TClientCallOptions {
  /** How the call goes out: auto-batched (absent), alone (false), or in a batch or changeset. */
  batch?: ODataClientBatch | ODataClientChangeset | false;
}
```

The per-call options of the reads and writes of an [`ODataClient`](#odataclient): `signal` from db-client's `TClientCallOptions`, and [`batch`](#odataclient). They are the third type parameter of db-client's [`ClientLike`](https://db.atscript.dev/http/client#client-like): an `ODataClient<T, W>` is a `ClientLike<T, W, ODataClientCallOptions>`, and so is what the factory returns. db-client's own `TClientCallOptions` is not augmented, so a `Client`, or a variable typed `ClientLike<T>` (such as Atscript UI's results), does not take `batch`. Type a db-client compatible variable with the third parameter to pass it, the write model as the second (the read type again, or db-client's `WriteOf<T>` in generic code); a `ClientLike<T>` is assigned to it without a cast:

```ts
import type { AtscriptClientShape, ClientLike, WriteOf } from "@atscript/db-client";
import type { ODataClientBatch, ODataClientCallOptions } from "@atscript/odata-client";

const orders: ClientLike<typeof sales.Order, typeof sales.Order, ODataClientCallOptions> = odata<
  typeof sales.Order
>(odata.urlOf(sales.Order));
const page = orders.pages({}, 1, 20, { batch });

function pageOf<T extends AtscriptClientShape>(client: ClientLike<T>, batch: ODataClientBatch) {
  const typed: ClientLike<T, WriteOf<T>, ODataClientCallOptions> = client;
  return typed.pages({}, 1, 20, { batch });
}
```

### `ODataClientBatch`

```ts
interface ODataClientBatch {
  /** A changeset of the batch: the writes given it are applied all or none. */
  changeset(): ODataClientChangeset;
  /** Sends the queued calls as one $batch; each call's outcome, in call order. */
  send(): Promise<PromiseSettledResult<unknown>[]>;
}
```

Calls of the clients of one registered service grouped on purpose into one OData `$batch`, from [`createBatch`](#odataclientfactory). Give a call `{ batch }` (a read, or a write in a changeset of its own) or `{ batch: changeset }`; it returns its usual promise, which settles once the batch is sent, as the call alone would (`toClientError`'s errors, a `412` part a `VersionMismatchError`). See [Grouping calls on purpose](/guide/browser-client#batching).

- **`send()`** waits until every call given the batch has queued its request or settled (its validation, the connection, a pre-read it needs), then sends what was queued, on [`service.batch()`](./odata#odatabatch): one `$batch`, several when it holds more than `maxParts` requests, nothing when no call queued one. It resolves, once every call has settled, with each call's outcome in the order the calls were made, and does not reject for a call. A `$batch` refused as a whole rejects every call in it with its error; to a service without a batch endpoint (`404`, `405`, `501`) that is `ClientError` 400 `NOT_SUPPORTED`, never a missing row, since an explicit batch is not sent again call by call.
- The reads given a batch go before its writes, since a write validates its payload first: don't read back a row written in the same batch.
- `send()` a second time throws; so do `changeset()` and a call given the batch once it has gone out.

```ts
const batch = odata.createBatch("sales");
const changes = batch.changeset();
const orders = odata("/odata/sales/OrderSet");
const a = orders.update({ ...first, Status: "R" }, { batch: changes });
const b = orders.update({ ...second, Status: "R" }, { batch: changes });
const page = orders.pages({ filter: { Status: "O" } }, 1, 20, { batch });
const results = await batch.send();
```

### `ODataClientChangeset`

```ts
interface ODataClientChangeset {
  /** The batch the changeset is sent with. */
  readonly batch: ODataClientBatch;
}
```

A changeset of an [`ODataClientBatch`](#odataclientbatch), from `batch.changeset()`: the writes given `{ batch: changeset }` are applied all or none. It takes writes only, at the place its first write queues.

When the service refuses it, nothing in it was applied, and every write in it rejects with the changeset's one error, mapped by [`dbFailureOf`](./odata#dbfailureof) and never read as the write's own answer:

| The service answers the changeset | Every write in it                                                                                                                                                                        |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `404`, `410`                      | `ClientError` 409 `CONFLICT`, the service's message: no write reads as `{ matchedCount: 0 }` or `NOT_FOUND`                                                                              |
| `412`                             | `ClientError` 503 `SERIALIZATION_FAILURE`: a row changed since it was read; read the rows again and send the batch again. No write is sent again alone, none is a `VersionMismatchError` |
| any other status                  | what the write alone would get (`400` `INVALID_QUERY` with the service's messages by field, …)                                                                                           |

The engine's error, with its [`changeset`](./odata#odataerror) (`size`, and on OData v4 the write's `contentId`), is the `cause`. A write given the batch itself is a changeset of its own: it answers as alone (a `412` on its token is a `VersionMismatchError`).

### `LiveServiceConnection`

```ts
type LiveServiceConnection = Omit<ODataConnection, "drift" | "refusals">;
```

A service once read, as `connect()` resolves with it: the engine over the live model, the live types by name (the operation types among them), `plan` when they were built from the live documents, and `fast` when the saved ones matched (see [`ODataConnection`](./odata#odataconnection)). It has no drift report and no operation verdicts.

### `ODataClientFactoryCallOptions`

```ts
type ODataClientFactoryCallOptions = Pick<ClientOptions, "metaKey" | "metaStore"> & {
  locale?: string;
};
```

The options atscript-ui passes to a client factory, restated so this package does not depend on `@atscript/ui`.

### `ODataClientOptions`

```ts
interface ODataClientOptions {
  /** The OData service the entity set belongs to; or `connect` instead. */
  service?: ODataService;
  /** Entity set name, as in the service model. */
  entitySet: string;
  /** The annotated type of the entity set: compiled or built at runtime; or `connect` instead. */
  type?: TAtscriptAnnotatedType;
  /** Resolves with the service and the type when they are not known yet. */
  connect?: (init: { signal?: AbortSignal }) => Promise<ODataClientTarget>;
  /** Names the client in errors. Default: the type's db.http.path, else the entity set name. */
  url?: string;
  /** Sent as Accept-Language with every call; a function is read per call. */
  locale?: string | (() => string | undefined);
  /** Rows query() returns without $limit. Default 1000; 0 reads everything. */
  queryLimit?: number;
  /** Session, headers and page limit of every call. Default: the service's shared session. */
  call?: ODataCallInit;
  /** With service and type: the service's operations, whose bound ones are the client's actions. */
  operations?: ODataOperationConnection;
}
```

The options of `new ODataClient(…)`. Pass `service` and `type`, or `connect`: the factory passes `connect` for a live service. `connect` is asked before every call until it resolves; a rejection is the call's. It gets the `signal` of the call, which stops waiting once it aborts. The constructor throws without either. `operations` is a connection of the service ([`ODataOperationConnection`](./odata#odataoperationconnection): the engine, the types, the plan off the fast path); without it the client has no actions. Over a service created with `batch: false` (what the factory creates for a live registration with `batch: false`) the client makes no `$batch` of its own: an action on several rows goes one call per row, an array insert one create per row. A client you create yourself says it on its service: `new ODataClient({ service: createODataService({ model, baseUrl, batch: false }), entitySet, type })`.

### `ODataClientTarget`

```ts
interface ODataClientTarget {
  service: ODataService;
  type: TAtscriptAnnotatedType;
  /** The service's operations, whose ones bound to the set's type are the client's actions. */
  operations?: ODataOperationConnection;
  /** When `type` is a view of the entity set: what reading and writing through it takes. */
  view?: ODataClientView;
}
```

What `connect` of [`ODataClientOptions`](#odataclientoptions) resolves with: the engine and the type a client reads through, and the service's operations (the factory gives them to the clients of the service's own sets, not to those of its value-help services). The factory sets `view` for the client of a view; `type` is then the view's.

### `ODataClientView`

```ts
interface ODataClientView {
  /** The view's name: its @db.view, else its declaration name. */
  readonly name: string;
  /**
   * The fields a write through the view drops: the top-level fields a @db.view.writable view
   * declares itself (its host fields); empty for any other view.
   */
  readonly own: ReadonlySet<string>;
  /** The @db.compute.host fields, each with the fields it reads. */
  readonly hosts: ReadonlyMap<string, readonly string[]>;
  /** Whether the view takes writes (@db.view.writable). */
  readonly writable: boolean;
  /** The computation of the host fields (odata.computeHost). */
  readonly compute?: THostComputeFn;
}
```

What a client needs to read and write an entity set through a thin view of it ([`ODataClientTarget`](#odataclienttarget) `view`, [`BuildMetaOptions`](#buildmetaoptions) `view`). The factory builds it from the view type; you need it only for a client or a `/meta` you build yourself.

### `ODataOperationName`

```ts
interface ODataOperationName {
  /** The registered service (@db.space). */
  service: string;
  /** The import name, or for a v4 bound operation its qualified name. */
  operation: string;
  /** A bound operation: the entity set it is called on. */
  entitySet?: string;
}
```

An operation named without its form, for [`callByName`](#odataclientfactory) of a factory with several services: one the build does not know, or one of a registration without a model.

### `ODataOperationCallOptions`

```ts
interface ODataOperationCallOptions {
  signal?: AbortSignal;
  /** false: not auto-batched with the calls of the same pass. */
  batch?: false;
  /** Sent as Accept-Language, unless the factory's locale is "ignore" or its call headers name one. */
  locale?: string;
}
```

The third argument of [`call`](#odataclientfactory): a signal that aborts the call, `batch: false` to send it alone, and the caller's locale, which the service's messages come in. The registration's `language` is the `$metadata`'s only; data calls and operations carry the caller's locale.

### `ODataUntypedCallInput`

```ts
interface ODataUntypedCallInput extends ODataCallInput<
  Record<string, unknown>,
  Record<string, unknown>
> {
  /** With a name, a bound operation: the entity set it is called on. */
  entitySet?: string;
}
```

What `callByName` takes: `params`, `row`, `extra` of [`ODataCallInput`](./odata#odatacallinput), and the entity set of a bound operation named by a string.

### `BuildMetaOptions`

```ts
interface BuildMetaOptions {
  model: ServiceModel;
  entitySet: string;
  type: TAtscriptAnnotatedType;
  /** Version and dialect the capabilities are judged for. Default: from the model. */
  context?: ProtocolContext;
  /** The db actions of the set, as a client lists them. Default: none. */
  actions?: readonly TDbActionInfo[];
  /** When type is a thin view of the entity set: its host fields listed, writes only when writable. */
  view?: ODataClientView;
}
```

### `ODataClientErrorCode`

```ts
type ODataClientErrorCode =
  | "FIELD_HOST_COMPUTED" // 400, params { field, op }: a view's host field in a filter, $sort, $groupBy, $having, an aggregate, a calendar bucket or a grouped $select
  | "NOT_SUPPORTED" // 400: not implemented, a write the set refuses, a write through a view that is not writable, a grouped read it cannot answer, a v2 relation filter or sort
  | "INSERT_ONLY" // 400: an update, replace or remove of a table marked @db.table.appendOnly
  | "UNEXPECTED_CONTENT" // 401: an HTML page (a login redirect) where data was asked for, or a redirected write
  | "CAS_NOT_SUPPORTED" // entry of a 400 NOT_SUPPORTED: a $cas that is not the set's version token
  | "UNSUPPORTED_ARRAY_OPERATOR" // entry of a 400 NOT_SUPPORTED: $insert, $update, $upsert, $remove
  | "UNSUPPORTED_FIELD_OPERATOR" // entry of a 400 NOT_SUPPORTED: $inc, $dec, $mul
  | "NOT_FOUND" // 404: remove (or a versioned update) of an entity that does not exist, a set gone live
  | "VERSION_MISMATCH"; // 409 VersionMismatchError: a stale version token, the entity's current one in currentVersion
```

The codes this package puts into a `ClientError` body by itself. `FIELD_HOST_COMPUTED` is on the body and its one entry, with `params: { field, op }` (`op`: `filter`, an aggregate's `$where` included, `sort`, `groupBy`, `having`, `aggregate`, `bucket` or `groupedSelect`), as moost-db answers it; an aggregate's alias in `$sort` or `$having` names no field and is not refused. `NOT_FOUND` and `VERSION_MISMATCH` carry the body moost-db answers (`notFoundError()`; `kind: "version_mismatch"` with `currentVersion`). A failure of the engine a Moost server answers with a `DbError` carries the code Moost DB answers it with ([`dbFailureOf`](./odata#dbfailureof): `INVALID_QUERY`, `NOT_SUPPORTED`, `CONFLICT`, `SERIALIZATION_FAILURE`, `STORE_FAILED`, `STORE_TIMEOUT`, `STORE_THROTTLED`, with Moost DB's codes on the entries); any other error of the service carries its own code.

### `ODataClientErrorEntry`

```ts
type ODataClientErrorEntry = NonNullable<ServerError["errors"]>[number];
```

One entry of a `ClientError` body's `errors` list (`path`, `message`, optional `code` and `params`): the shape an atscript-ui form maps onto its fields.

### `ODataClientErrorContext`

```ts
interface ODataClientErrorContext {
  model?: ServiceModel;
  /** The entity set the failed call addressed. */
  entitySet?: string;
  /** The URL the client is known by, named in a TransportError. */
  url?: string;
  /** Of a failed operation call: its parameters (runParameters of @atscript/odata). */
  parameters?: readonly string[];
}
```

## `@atscript/odata-client/vite`

The Vite plugin of an app deployed into an SAP ABAP system as a BSP application, for `vite.config.ts` only. It needs `vite` (an optional peer dependency). See [Deploy into an SAP system (BSP)](/guide/deploy-bsp).

### `bspApp`

```ts
function bspApp(options: BspAppOptions): Plugin; // Plugin of vite

interface BspAppOptions {
  /** The name the app is uploaded under in /UI5/UI5_REPOSITORY_LOAD (zui_my_app, /abc/myapp). */
  app: string;
  /** Further extensions to upload byte for byte, beyond the defaults: ["heic"]. */
  binary?: string[];
}
```

- Sets `base` to `/sap/bc/ui5_ui5/sap/<app>/` (lower-case), `/sap/bc/ui5_ui5/<ns>/<app>/` for a namespaced `/ns/app`.
- Writes `.Ui5RepositoryBinaryFiles` into the root of the build: one `^.*\.<ext>$` line per binary extension, the defaults (png, jpg, jpeg, gif, webp, avif, ico, svg, woff2, woff, ttf, otf, eot, pdf, xlsx, zip, mp4, webm) and `binary`.
- After the build, fails it when an output file has an extension that is neither listed nor `html`, `js`, `css` or `json`, naming the extension to add.
- In the dev server, with `SAP_HOST` set (in the environment or a `.env` file Vite reads, such as `.env.local`), forwards `/sap/opu` and `/sap/public` to it with `changeOrigin`, signed in with `SAP_COOKIE` (sent as the `cookie` header), else `SAP_USER` / `SAP_PASSWORD` (basic authentication). Without `SAP_HOST` it forwards nothing.

```ts
import { bspApp } from "@atscript/odata-client/vite";

export default defineConfig({ plugins: [vue(), bspApp({ app: "zui_my_app" })] }); // or react()
```
