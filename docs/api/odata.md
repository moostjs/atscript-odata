---
outline: [2, 3]
---

# `@atscript/odata`

For code that calls an OData service itself: a script, a job, a tool, or a host of your own. This page holds the live source, the operations runner and the service engine of `@atscript/odata`; two more pages hold the rest of the package.

Most applications use nothing of it directly. They hand the generated `model` and the generated module (`import * as sales from "./odata/sales.as"`) to a host, [`@atscript/odata-client`](./odata-client) in the browser or [`@atscript/db-odata`](./db-odata) on a server, and the host connects a [live source](#live-metadata) over them: typed at build time, live at runtime (see [Live metadata](/guide/live-metadata)). `createODataService` and `connectODataService` are the low-level engines, for tests, scripts and tools.

```bash
pnpm add @atscript/odata @atscript/core @atscript/typescript @atscript/db @atscript/ui @uniqu/core
pnpm add -D unplugin-atscript
```

| Entry point              | Runs in       | Holds                                                                                                                                                           |
| ------------------------ | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@atscript/odata`        | browser, Node | This page: the live source, operations and the service engine                                                                                                   |
|                          |               | [Errors and messages](./odata-errors): the error classes, what they mean to a host, the messages of a service                                                   |
|                          |               | [Building blocks](./odata-building-blocks): the `$metadata` parser, the runtime type builder, dialects, planners, codecs, the transport, the types of the model |
| `@atscript/odata/plugin` | Node          | The Atscript plugin and `fetchODataMetadata`: see [`@atscript/odata/plugin` and CLI](./odata-plugin)                                                            |
| `atscript-odata` (bin)   | Node          | `atscript-odata fetch`: see [CLI](./odata-plugin#cli-atscript-odata-fetch)                                                                                      |

What this page holds:

| For                                                          | Exports                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Live metadata](#live-metadata): connect to the live service | [`createODataSource`](#createodatasource), [`ODataSourceOptions`](#odatasourceoptions), [`ODataSource`](#odatasource), [`ODataConnection`](#odataconnection)                                                                                                                                                                                      |
| What changed against the saved `$metadata`                   | [`ODataDrift`](#odatadrift), [`driftOf`](#driftof), [`driftMessage`](#driftmessage), [`isNoDrift`](#isnodrift), [`metadataDigest`](#metadatadigest)                                                                                                                                                                                               |
| [Operations](#operations): run one                           | [`runOperation`](#runoperation), [`ODataRunInput`](#odataruninput), [`ODataOperationConnection`](#odataoperationconnection), [`ODataOperationGrouping`](#odataoperationgrouping), [`incompatibleOperationError`](#incompatibleoperationerror)                                                                                                     |
| What an operation answers                                    | [`ODataCallAnswer`](#odatacallanswer), [`ODataRowsAnswer`](#odatarowsanswer)                                                                                                                                                                                                                                                                      |
| Typed handles and calls                                      | [`ODataOperationRef`](#odataoperationref), [`ODataCallInput`](#odatacallinput), [`ODataTypedCallInput`](#odatatypedcallinput), [`ODataExtraParams`](#odataextraparams)                                                                                                                                                                            |
| Which operations there are, and facts of one                 | [`selectOperations`](#selectoperations), [`operationsOf`](#operationsof), [`operationOf`](#operationof), [`operationWrites`](#operationwrites), [`sendsRowToken`](#sendsrowtoken), [`runParameters`](#runparameters), [`runResult`](#runresult), [`demandsOtherFilter`](#demandsotherfilter)                                                      |
| Operations the live service changed                          | [`operationVerdicts`](#operationverdicts), [`ODataOperationVerdict`](#odataoperationverdict), [`operationsDrift`](#operationsdrift)                                                                                                                                                                                                               |
| [Service engine](#service-engine): create it                 | [`createODataService`](#createodataservice), [`connectODataService`](#connectodataservice), [`ODataServiceOptions`](#odataserviceoptions), [`ODataConnectOptions`](#odataconnectoptions), [`ODataServiceTransportOptions`](#odataservicetransportoptions), [`ODataServiceSettings`](#odataservicesettings)                                        |
| Read, write, call                                            | [`ODataService`](#odataservice), [`pageRead`](#pageread)                                                                                                                                                                                                                                                                                          |
| Several calls in one `$batch`                                | [`ODataBatch`](#odatabatch), [`ODataChangeset`](#odatachangeset), [`sendEach`](#sendeach), [`batchAvailable`](#batchavailable)                                                                                                                                                                                                                    |
| What a call takes                                            | [`ReadSpec`](#readspec), [`AggregateSpec`](#aggregatespec), [`OperationSpec`](#operationspec), [`ODataSendInit`](#odatasendinit), [`ODataCallInit`](#odatacallinit), [`ODataWriteInit`](#odatawriteinit), [`ODataOperationInit`](#odataoperationinit), [`ODataBatchCallInit`](#odatabatchcallinit), [`WriteRequestOptions`](#writerequestoptions) |
| What a call answers                                          | [`ODataReadResult`](#odatareadresult), [`ODataEntityResult`](#odataentityresult), [`ODataAggregateResult`](#odataaggregateresult), [`ODataWriteResult`](#odatawriteresult), [`ODataRemoveResult`](#odataremoveresult), [`OperationResult`](#operationresult)                                                                                      |
| Sessions and headers                                         | [`createSession`](#createsession), [`ODataSession`](#odatasession), [`ODataFetch`](#odatafetch), [`ODataHeadersHook`](#odataheadershook)                                                                                                                                                                                                          |
| Constants                                                    | [`DEFAULT_MAX_PAGES`](#default-max-pages), [`DEFAULT_CSRF_TTL`](#default-csrf-ttl), [`VERSION_TOKEN`](#version-token)                                                                                                                                                                                                                             |

A type that belongs to one of them is declared in its entry.

Values on the Atscript side are what the generated types declare: a `decimal` as a string, a date-only value as `YYYY-MM-DD`, a v2 `Edm.DateTime` as epoch milliseconds, an `Edm.DateTimeOffset` as an ISO string. If you call the engine yourself, a date-only value may also be a `Date` or an ISO date-time (its UTC day), but not a number or bare digits (`20240131`): [`ODataValueError`](./odata-errors#odatavalueerror). A typed client or table takes only the text: a write with anything else is refused before that. Property paths use `.` between segments (`Address.City`).

"An SAP® service" on these pages means one whose `$metadata` an SAP S/4HANA® or SAP® Gateway system produced (RAP services included): the engine detects it and applies the `sap` [dialect](/guide/dialects).

## Live metadata

What both hosts run on: the live `$metadata` of the service, compared with the one the models were generated from. See [Live metadata](/guide/live-metadata) for the narrative.

### `createODataSource`

```ts
function createODataSource(options: ODataSourceOptions): ODataSource;
```

Creates the live source of a service. No request is made until `connect()`. `connect()` reads the live `$metadata` and every value-help document the build recorded, in the [language](#odatasourceoptions) the models were saved in, then:

- **fast path**: every document has the digest `model.build` records, and every document the build could not read still cannot be read. Nothing is parsed or rebuilt: the engine runs on the saved model, the generated classes stay as compiled.
- **slow path** otherwise: the live documents are parsed and planned as at build time, the generated classes are rebuilt in place, and the changes the app's own `annotate` blocks made are written on them again.

The drift report is opt-in: with `onDrift`, the slow path also computes what the live metadata changed against the saved one, hands it to `onDrift` and keeps it as `connection.drift`. Without `onDrift` no drift is computed and nothing is logged. The Moost server's space passes it; the browser client does not, as it runs on whatever the live service has.

Without `model` and `types` the types are built from the live documents (runtime-only mode): no fast path, no drift.

A generated module holds one live state per process: the first connection over it binds it. Another source over the same module reuses that state when it reads the same documents, and throws when it reads other ones. The hosts create the source for you ([`createODataClientFactory`](./odata-client#createodataclientfactory), [`createODataSpace`](./db-odata#createodataspace)); call it yourself in a host of your own.

```ts
import { createODataSource } from "@atscript/odata";
import * as sales from "./odata/sales.as";
import { model } from "./odata/sales.model.gen";

const source = createODataSource({
  baseUrl: "/sap/opu/odata/sap/ZDEMO_ORDERS_SRV",
  query: { "sap-client": "100" },
  model,
  types: sales,
});
const { service, fast } = await source.connect();
// sales.Order is the live declaration from here on
```

Throws `Error` when `types` comes without a `model` that has a build record (`model.build`; regenerate the models), and when no `name` can be told.

### `ODataSourceOptions`

```ts
interface ODataSourceOptions extends ODataConnectOptions {
  /** @db.space of the types. Default: model.build.service; required without model. */
  name?: string;
  /** The model of the generated model module. */
  model?: ServiceModel;
  /** The generated .as module, whole (import * as sales), after the app's annotate modules. */
  types?: Record<string, unknown>;
  /** The app's `annotate X as Y` copies that annotate properties of their own. */
  copies?: readonly TAtscriptAnnotatedType[];
  /** Without model: limits the types to these entity sets and what they reference. */
  entitySets?: string[];
  /** Asks for the drift report of the slow path; without it no drift is computed. */
  onDrift?: (drift: ODataDrift, message: string) => void;
  /** Holds the live service to the build's operations: verdicts and refusals on the slow path. */
  verdicts?: boolean;
}
```

Every option of [`ODataConnectOptions`](#odataconnectoptions) (`baseUrl`, `query`, `headers`, `session`, `language`, …) plus the fields above. `language` defaults to the one the models were saved in (`model.build.language`).

| Option     | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`     | The service's name: `@db.space` of its types, its URL segment in the browser client. Default: the name the models were generated with.                                                                                                                                                                                                                                                                                                      |
| `model`    | The `model` export of the generated `*.model.gen.ts`. Its `build` record is what the live documents are compared with.                                                                                                                                                                                                                                                                                                                      |
| `types`    | The generated `.as` module, whole. Import the app's own `annotate` modules before connecting: their changes are carried over to the live classes.                                                                                                                                                                                                                                                                                           |
| `copies`   | Every `annotate X as Y` copy of a generated declaration that annotates properties. A copy without property entries follows X by itself. See [Your annotate blocks](/guide/live-metadata#your-annotate-blocks).                                                                                                                                                                                                                              |
| `onDrift`  | Asks for the drift report: called once on the slow path, unless the drift holds nothing; on the fast path only for value-help documents that could not be read. `message` is [`driftMessage`](#driftmessage) of the drift. Without it no drift is computed and nothing is logged.                                                                                                                                                           |
| `verdicts` | On the slow path over a generated module, gives every operation the build selected a [verdict](#operationverdicts) against the live metadata: those gone or incompatible become `connection.refusals`, which [`runOperation`](#runoperation) refuses, and the drift gets `operations`. The Moost server's space (`createODataSpace` of `@atscript/db-odata`) always sets it; the browser client never does. The fast path compares nothing. |

### `ODataSource`

```ts
interface ODataSource {
  readonly name: string;
  /** The saved model (options.model). */
  readonly model?: ServiceModel;
  /** The language the metadata is read in: options.language, else the saved model's. */
  readonly language?: string;
  /** The connection, once one succeeded. */
  readonly connection: ODataConnection | undefined;
  connect(init?: ODataSendInit): Promise<ODataConnection>;
}
```

`connect(init)` reads with the session and headers of `init`:

- One read serves every caller. Once it succeeded, `connect` resolves with the same connection ever after; a failed one is not kept, so the next call reads again.
- `init.signal` ends the waiting of its own caller only (`ODataError`, kind `aborted`): the read goes on while another caller waits. When the last one has given up, the read is cancelled, and the next call reads anew: a `$metadata` request that hangs blocks nobody who connects with a signal (`AbortSignal.timeout(…)`).
- It rejects with what reading `$metadata` throws ([`ODataError`](./odata-errors#odataerror), the parser's `Error` for an answer that is no `$metadata` document), and with `Error` when the generated module is already connected to other documents.

### `ODataConnection`

```ts
interface ODataConnection {
  readonly name: string;
  /** The engine over the live model (on the fast path the saved one, which is the same). */
  readonly service: ODataService;
  /** The declarations by name: the live classes of `types`, or the types built at runtime. */
  readonly types: BuiltTypes;
  /** What the types were built from, when they were built (plan.skipped among it). */
  readonly plan?: ServicePlan;
  /** The live documents are the saved ones: nothing was parsed or rebuilt. */
  readonly fast: boolean;
  /** What the live metadata changed against the saved one: slow path, with onDrift only. */
  readonly drift?: ODataDrift;
  /** The build's operations the live service no longer fits, by <Name>Params: slow path, with verdicts only. */
  readonly refusals?: Readonly<Record<string, ODataOperationVerdict>>;
  /** Makes an app's own view of a generated declaration follow the live declaration, once per view. */
  rebase?(view: TAtscriptAnnotatedType): void;
}
```

A generated declaration the live service no longer has is not among `types`: its class, and your copies and views of it, stay as compiled, with your annotations. When an entity set is gone and its entity type is not, `types` holds the live type under that name, another object than the generated class; a declaration only the live documents have is, an operation type (`<Name>Params`) included. `drift` is there on the slow path over a generated module when the source was given `onDrift`, on the fast path only when a value-help document could not be read (`unreadable`); `refusals` (an empty object when every operation fits) when it was given `verdicts`.

`rebase(view)` is for a host of your own: call it before you first read a view (`@db.view.for Order`, `interface OrderRow extends Order`). On the slow path the view's properties become the live entry's, in the live order (one the live service dropped goes, one only it has comes), then the view's own; an `annotate` block's change to an inherited property is written on the live one again.

It does nothing on the fast path, for a type that is no such view, or without a generated module. Both hosts call it themselves: the browser client factory when it serves a view, `ODataSpace.getView` on the Moost server. See [Your annotate blocks](/guide/live-metadata#your-annotate-blocks).

### `ODataDrift`

```ts
interface ODataDrift {
  /** Entity sets (Set, or <value-help service>/Set) added and removed. */
  entitySets: { added: string[]; removed: string[] };
  /** Entity sets that allow fewer writes than they did: "OrderSet: insert, delete". */
  writes: string[];
  /** Properties (Interface.property) added and removed, of interfaces in both. */
  properties: { added: string[]; removed: string[] };
  /** Changes of a property's type, optionality or non-text annotations. */
  changed: string[];
  /** Value-help documents that could not be read: "<reference>: <reason> (<effect>)". */
  unreadable?: string[];
  /** The app's annotate changes that could not be carried over: their path and keys. */
  dropped: string[];
  /** The build's operations against the live ones: with verdicts only. */
  operations?: { added: string[]; removed: string[]; incompatible: string[] };
}
```

What the live metadata changed against the saved one, as far as the generated types see it, for example `Order.Name: expect.maxLength 40 → 60` in `changed`. Texts (labels, descriptions, headings) are not drift: they are simply live. Writes a set newly allows are not listed. Operation types are not in `properties` and `changed`: with `verdicts`, `operations` lists the operations only the live service offers, those gone, and those incompatible with the reason (`ReleaseOrder: parameter Note Edm.String → Edm.Int32`); see [`operationsDrift`](#operationsdrift).

`unreadable` lists the value-help documents that could not be read, with the reason and what became of their fields: `(the saved one is used)` after a passing failure (no answer, `408`, `429`, `5xx`, twice), `(its fields have no value help)` otherwise. It is absent when every document was read or was missing at build time already.

### `driftOf`

```ts
function driftOf(
  saved: { plan: ServicePlan; model: ServiceModel },
  live: { plan: ServicePlan; model: ServiceModel },
  dropped?: string[],
): ODataDrift;
```

The drift between two plans planned with the same options, and their models (for the writes each entity set allows). A source given `onDrift` computes it on the slow path; use it to compare two saved documents yourself.

### `driftMessage`

```ts
function driftMessage(service: string, drift: ODataDrift, lines?: number): string;
```

The drift as one message for a log: a summary line and at most `lines` details (default 12). What the Moost server's space warns with.

### `isNoDrift`

```ts
function isNoDrift(drift: ODataDrift): boolean;
```

Whether the drift holds nothing. A source does not call `onDrift` for such a drift (a slow path for changed labels only, for example).

### `metadataDigest`

```ts
function metadataDigest(text: string): string;
```

The digest of a `$metadata` or value-help document: what the generator records in `model.build` and the source compares a live document with. A byte order mark, line ends and whitespace between tags do not count, so a copy saved from a browser or checked out with other line ends has the digest of the document the service sends. Any other difference gives another digest. Not a security hash.

## Operations

Function imports, functions and actions: the generated operation types (`<Name>Params`, see [Generating models](./odata-plugin#odataplugin)), the typed handles of the model module (`ops`), and the runner both hosts call. Hosts call [`runOperation`](#runoperation) for you; call it yourself in a host or a script of your own.

### `runOperation`

```ts
function runOperation(
  connection: ODataOperationConnection,
  input: ODataRunInput,
  init?: ODataSendInit,
): Promise<ODataCallAnswer>;
```

Runs an operation of the connection's selection. In order:

1. With `connection.refusals` (a source created with `verdicts`), an operation the live service no longer fits is refused: `OPERATION_GONE` for one it no longer has; a plain `Error` (the server's build no longer fits; Moost DB answers `500`) for one it changed incompatibly.
2. The operation is found among those the connection selects, by its handle or its name and the binding (the entity set, rows or none): `UNKNOWN_OPERATION` when none is (a draft lifecycle operation included), `AMBIGUOUS_OPERATION` when the name fits several, `INVALID_BINDING` when the entity set or the rows do not fit it.
3. `params` is validated against its live `<Name>Params` type: the validator's `ValidatorError` (`@atscript/typescript/utils`), with the type's `annotate` changes in effect.
4. `extra` is refused on OData v4 (`UNKNOWN_PARAMETER`), and for a name the operation declares (`DECLARED_PARAMETER`).
5. An operation called on rows: each row's key fills its call. A row that is not there (`null` or `undefined`, the gap a row load leaves for an id it did not find) is refused with `INVALID_KEY`, never called without its key. The `If-Match` of a call, and what a `412` to it means:
   - **The row's own `__etag`**: sent by a call that writes (a v4 action, a v2 import that is not a `GET`: [`sendsRowToken`](#sendsrowtoken)). A `412` is the caller's version mismatch; the Moost server answers `409` `VERSION_MISMATCH`.
   - **An ETag the runner reads**: for a call that writes, on a row without an `__etag`, on an entity set with a version token. The entity's current ETag is read first (the whole entity); it is `*` where the set cannot be read from the root, or the entity comes without an ETag. A `412` is not the caller's mismatch: on one row the ETag is read again and the call sent again, three attempts in all ([`retryWhileChanged`](./odata-errors#retrywhilechanged)). Then the `412` is thrown, which [`dbFailureOf`](./odata-errors#dbfailureof) answers `SERIALIZATION_FAILURE`.
   - **`*`** (the entity exists): for every other call bound to an entity set with a version token, a function on a row or any operation on the collection. SAP CAP refuses a bound call without `If-Match` (`428`). A row's `__etag` is never sent with such a call, and nothing is read first. A `412` is not the caller's mismatch.
   - **None**: for the calls that are left, on an entity set without a version token.
6. One row, the collection or none: one call, its failure thrown. The answer's `value` is what the operation returned (an array of one for a call on rows; a returned entity carries its ETag as `__etag`), with the service's messages.
7. Several rows: one `$batch` (several past the transport's `maxParts`) by the grouping, `input.grouping`, else the operation's (`OperationModel.grouping`), else `isolated`:
   - `isolated`: each row's call in a changeset of its own (OData v4 adds `Prefer: odata.continue-on-error`; parts the service leaves unanswered go out again). Every row that ran has its value in `value`; a failed one is `null` there and in `failed` with its index and what the engine threw for it, as that call alone would have thrown it. `details` holds the messages of the rows that ran, each with its row's key as `id` ([`ODataCallAnswer`](#odatacallanswer)).
   - `changeSet`: every call in one changeset. Applied, it answers as above; refused, it throws the changeset's one [`ODataError`](./odata-errors#odataerror) (`changeset: { size }`) with every call's messages, those that name a row marked with its index (`row`: by the Content-ID of its request on v4, by a target that is the row's key path on v2), which [`dbFailureOf`](./odata-errors#dbfailureof) reports at that row (`[1]`).
   - An operation that does not write (a function) goes out a part per row, whatever the grouping.
   - The ETags the runner reads itself go first, in a `$batch` of their own (one by one for an `isolated` run on a service that turns out to have no `$batch` endpoint); each row's call is sent with the ETag read, not read again, also after a `412`. Under `changeSet` a row whose ETag cannot be read refuses the run before its changeset is sent, as a refused changeset (`changeset: { size }`), that row's error at the row; nothing is applied.
   - A `$batch` that failed as a whole (no answer, refused) throws its error. Under `changeSet` one the service has no endpoint for, the ETag reads' included, refuses the run with `CHANGESET_WITHOUT_BATCH`: the run never goes out row by row.
   - Without `$batch` (`input.batch: false`, a service created with `batch: false`, a model whose container says `Capabilities.BatchSupported` false, or a service that answered a `$batch` `404`, `405` or `501` in the last ten minutes) an `isolated` run goes one call after the other, on past a failed row, answered alike; a `changeSet` run is refused before any call with `CHANGESET_WITHOUT_BATCH`.

Every refusal comes before a call is sent. It is an [`ODataWriteError`](./odata-errors#odatawriteerror), but for the `ValidatorError` of step 3 and the plain `Error` of step 1. What the call itself throws is the engine's ([`ODataError`](./odata-errors#odataerror) for the service's answer). Empty `rows` send nothing and answer `{ value: [] }`.

```ts
import { createODataSource, runOperation } from "@atscript/odata";
import * as sales from "./odata/sales.as";
import { model, ops } from "./odata/sales.model.gen";

const connection = await createODataSource({ baseUrl, model, types: sales }).connect();
const { value: price } = await runOperation(connection, {
  operation: "GetPrice",
  params: { Material: "M-1" },
});
await runOperation(connection, {
  operation: ops.OrderSet.ReleaseOrder, // a handle of the model module, or a name and `entitySet`
  rows: [{ OrderId: "1", __etag: order.__etag }],
  params: { Note: "ok" },
  extra: { Context: "SD" }, // OData v2 only: sent untyped
});
```

### `incompatibleOperationError`

```ts
function incompatibleOperationError(verdict: ODataOperationVerdict): Error;
```

The plain `Error` of an operation the live service changed so that the build's calls no longer fit (verdict `incompatible`): "The operation … changed on the data service (…); the build no longer fits it: rebuild it", a fault of the server's build that Moost DB answers `500` and logs. What [`runOperation`](#runoperation) throws for it, and what the OData bases of `@atscript/moost-odata` throw. Throw it from a host of your own that checks the verdict itself.

### `ODataRunInput`

```ts
interface ODataRunInput {
  /** A handle of the model module's ops, or the name (a handle's operation, or the local name). */
  operation: string | ODataOperationRef<any, unknown, unknown>;
  /** With a name, a bound operation's entity set (a handle names its own). */
  entitySet?: string;
  /** An operation called on rows: the rows, each with its key and __etag. */
  rows?: readonly Record<string, unknown>[];
  /** The parameters, validated against the live operation type. */
  params?: Record<string, unknown>;
  /** OData v2 only: parameters the operation does not declare, sent untyped. */
  extra?: ODataExtraParams;
  /** Several rows: how they go out; default the operation's grouping, else "isolated". */
  grouping?: ODataOperationGrouping;
  /** false: several rows go out one call after the other, never as one $batch. */
  batch?: false;
}
```

A bound operation is called on rows (`rows`) or on its entity set (`table`, no `rows`) as the [selection](#selectoperations) gives its level; an unbound one takes neither. The operation is matched by name and binding; a handle's `paramsType` only tells apart what still fits more than one. Give `extra` from code only, never from a request body: it is sent unchecked.

The hosts take it typed (`callOperation` of the space and the adapter of [`@atscript/db-odata`](./db-odata#odataspace)) or by name (their `callOperationByName`):

```ts
type ODataTypedRunInput<P, R, K> = Omit<
  ODataRunInput,
  "operation" | "entitySet" | "params" | "rows"
> & {
  operation: ODataOperationRef<P, R, K>;
} & ODataParamsOf<P> & // params: required when P has a required property
  ODataRowsOf<K, "rows", readonly K[]>; // rows: required for an operation on rows, refused for any other
type ODataNamedRunInput = Omit<ODataRunInput, "operation" | "rows"> & {
  operation: string;
  rows?: readonly object[]; // each with its key and, where it has one, __etag
};
type ODataRunValue<R, K> = [K] extends [never] ? R : unknown extends K ? unknown : (R | null)[]; // the answer's value: one per row on rows
```

`P`, `R` and `K` are inferred from the handle alone, so a parameter or a row of the wrong type is an error on that property (see [`ODataTypedCallInput`](#odatatypedcallinput)).

### `ODataOperationConnection`

```ts
interface ODataOperationConnection {
  readonly service: ODataService;
  /** The declarations by name, the operation types among them. */
  readonly types: BuiltTypes;
  /** What the types were built from; without it the selection of the model's build record counts, else the model is planned once. */
  readonly plan?: ServicePlan;
  /** The build's operations the live service no longer fits, by <Name>Params. */
  readonly refusals?: Readonly<Record<string, ODataOperationVerdict>>;
}
```

What [`runOperation`](#runoperation) runs on: an [`ODataConnection`](#odataconnection) is one. On the fast path a connection has no plan: the selection is taken from the model module's model and its build record once.

### `ODataOperationGrouping`

```ts
type ODataOperationGrouping = "isolated" | "changeSet";
```

How an operation called on several rows sends them in their one `$batch`: each row's call in a changeset of its own, each row with its own outcome (`isolated`, SAP Fiori elements' default), or all in one changeset, which the service applies all or none (`changeSet`). The parser reads it from the `InvocationGrouping` of the `UI.DataFieldForAction` naming the operation (`OperationModel.grouping`). See [Several rows](/guide/operations-rows).

### `ODataCallAnswer`

```ts
interface ODataCallAnswer<R = unknown> {
  /** What the operation returned; on rows one value per row, null for a failed one. */
  value: R;
  /** The text of the leading message. */
  message?: string;
  /** The texts of the messages, each once. */
  messages?: string[];
  /** The messages as the service sent them (sap-message / sap-messages); on several rows each with its row's key. */
  details?: ODataRowMessage[];
  /** Several rows, isolated: the rows whose call failed, with what the engine threw for each. */
  failed?: { index: number; error: unknown }[];
}

type ODataRowMessage = ODataMessage & { id?: Record<string, unknown> };
```

What [`runOperation`](#runoperation) answers. Without messages from the service, only `value`. On several rows a message's `id` is the key of the row whose call it came with. In a run applied as one changeset (`changeSet`), a message whose target names another row of the run by its key path has that row's key; one that names another entity of the same set, or a request by its Content-ID, has none. `failed` is there only when a row of several failed; the hosts turn it into [`ODataRowsAnswer`](#odatarowsanswer).

### `ODataRowsAnswer`

```ts
interface ODataRowsAnswer<R = unknown> extends TDbActionTargetSummary {
  // matched, processed, skipped, failed: Moost DB's
  /** One per row that ran, in request order; null for a failed one. */
  value: (R | null)[];
  message?: string;
  messages?: string[];
  details?: ODataRowMessage[];
}
```

What a db action of an operation on rows answers, on both hosts: the generated bases of a Moost server (through Moost DB's action target, `useDbActionTarget()`) and the browser client's `action()`. It is Moost DB's action target summary (`TDbActionTargetSummary` of `@atscript/db`), which Atscript UI recognises:

- `matched`: the rows asked for.
- `processed`: those that ran.
- `skipped`: those the availability gate left out (none in the browser).
- `failed`: those whose call failed. Each entry carries the `status` a call on the row alone is answered with and that answer's `code` (`INVALID_QUERY`, `CONFLICT`, `VERSION_MISMATCH`, …), with the error's message as `reason`. It has Moost DB's entry type, a union that `entry.status !== undefined` narrows to that member.

See [Several rows](/guide/operations-rows) for its outcomes.

### `ODataOperationRef`

```ts
interface ODataOperationRef<P = Record<string, unknown>, R = unknown, K = never> {
  readonly service: string;
  /** The name the engine calls it by. */
  readonly operation: string;
  /** A bound operation: the entity set it is called on. */
  readonly entitySet?: string;
  /** Its form: the name of its <Name>Params declaration in the generated .as module. */
  readonly paramsType: string;
  /** Phantom: the types of a typed call. Never set. */
  readonly types?: { params: P; result: R; row: K };
}
```

A typed handle, as the model module's `ops` holds them: `P` is the `<Name>Params` type, `R` the result (an entity or complex interface, `R[]` for a collection, a primitive, `void` when it returns nothing), `K` the row of an operation called on rows (`Pick<Order, "OrderId"> & Partial<Pick<Order, "__etag">>`: a row without its version token has its ETag read first). `paramsType` names its form in the generated `.as` module: a host finds the live form type there (`types[ref.paramsType]`). The operation's facts (availability, grouping) are in the service model (`OperationModel.available`, `.grouping`).

### `ODataCallInput`

```ts
interface ODataCallInput<P = Record<string, unknown>, K = never> {
  params?: P;
  /** OData v2 only: parameters the operation does not declare, sent untyped. */
  extra?: ODataExtraParams;
  /** An operation called on rows: the row. */
  row?: K;
}
```

What a call of an operation takes: the loose shape, which `callByName` of the browser client factory takes (see [`@atscript/odata-client`](./odata-client#odataclientfactory)).

### `ODataTypedCallInput`

```ts
type ODataTypedCallInput<P, K> = Pick<ODataCallInput, "extra"> &
  ODataParamsOf<P> & // params: required when P has a required property
  ODataRowsOf<K, "row", K>; // row: required when K is a row, refused when K is never

type ODataParamsOf<P> = {} extends P ? { params?: P } : { params: P };
type ODataRowsOf<K, Field extends string, V> = [K] extends [never]
  ? { [F in Field]?: undefined }
  : unknown extends K
    ? { [F in Field]?: V }
    : { [F in Field]: V };
```

What a typed call of the handle `ODataOperationRef<P, R, K>` takes: `call(handle, input)` of the browser client factory. `ODataParamsOf` makes `params` required when `P` has a required property. `ODataRowsOf` makes its field required for an operation called on rows, refuses it (`K` is `never`) for any other, and leaves it optional for a handle whose row type is not known (`unknown`).

### `ODataExtraParams`

```ts
type ODataExtraParams = Record<string, string | number | boolean | null>;
```

Parameters an OData v2 function import does not declare: a number or a boolean is sent bare, a string quoted (`'` doubled), `null` as `null`.

### `selectOperations`

```ts
function selectOperations(model: ServiceModel, build?: OperationSelection): PlanOperation[];

type OperationSelection = Partial<Pick<ServiceModelBuild, "service" | "entitySets" | "operations">>;
```

The operations a model offers, by the one rule the generator, the model module and both hosts apply: every operation but

- the draft lifecycle ones;
- those `operations.exclude` names;
- those the service marks never available (`Core.OperationAvailable` false);
- those bound to a type no selected entity set serves;
- those whose types fall outside the closure of `entitySets`, or that the engine cannot call (a structured v2 parameter, a structured v4 function parameter, overloads bound alike): the plan lists them as skipped.

The complex and enumeration types the selected operations use join the selection; a returned entity set does not. Default `build`: the model's build record, so a model module's model selects what was generated.

Each [`PlanOperation`](./odata-building-blocks#model-and-plan-types) names its `<Name>Params` type, the name the engine calls it by, its binding, its level (`rows` on an entity: v4 bound to an entity, v2 when its parameters cover the key; `table` otherwise) and the entity sets it is called on.

### `operationsOf`

```ts
function operationsOf(connection: ODataOperationConnection): PlanOperation[];
```

The operations a connection runs, as [`runOperation`](#runoperation) finds them: its plan's (on the slow path the live selection, live-only operations included), or on the fast path, without a plan, the selection the build record of its engine's model holds (`model.build.selected`); a model without one is planned for it, once ([`selectOperations`](#selectoperations)). The browser client lists its actions from it.

### `operationOf`

```ts
function operationOf(model: ServiceModel, op: PlanOperation): OperationModel | undefined;
```

The operation of the service model a selected operation is, by its name and binding: where its facts are (the HTTP method, the parameters, `available`, `grouping`). See [`operationWrites`](#operationwrites).

### `operationWrites`

```ts
function operationWrites(operation: OperationModel | undefined): boolean;
```

Whether a call of an operation writes: its method is no `GET` (a v4 action, a v2 import that is not a `GET`). Only such a call sends a row's `__etag` as `If-Match`, as SAP Fiori elements does; every other call bound to a set with a version token (a function, an operation on the collection) sends `If-Match: *` instead ([`runOperation`](#runoperation)), so it needs no token. `false` for `undefined`. The runner, the generated bases and the browser client decide by it.

### `sendsRowToken`

```ts
function sendsRowToken(connection: ODataOperationConnection, input: ODataRunInput): boolean;
```

Whether [`runOperation`](#runoperation) sends the rows' own `__etag` as `If-Match` for `input`: the operation it finds writes ([`operationWrites`](#operationwrites)). A `412` on such a call, on a row that carries its token, is the caller's version mismatch; a `412` on any other call (`If-Match: *`, or an ETag the runner read) is not. `false` for an operation the connection does not find. Both hosts answer a stale token by it.

### `runParameters`

```ts
function runParameters(connection: ODataOperationConnection, input: ODataRunInput): string[];
```

The names of the parameters of the operation [`runOperation`](#runoperation) finds for `input` (a v4 binding parameter is none; a v2 key parameter is one), for the `parameters` of an [`ODataMessageContext`](./odata-errors#messageentries): both hosts map the messages of a failed run with them, so a message whose target names a parameter is reported at that parameter, the field of the operation's input form, on a bound operation as on an unbound one. Empty for an operation the connection does not find.

### `runResult`

```ts
function runResult(
  connection: ODataOperationConnection,
  input: ODataRunInput,
): ODataRunResult | undefined;

interface ODataRunResult {
  type: TAtscriptAnnotatedType; // the declaration of the connection's types
  entityType?: string; // an entity: its qualified type name
  entitySet?: string; // and its set, when the service names it
}
```

What the operation [`runOperation`](#runoperation) finds for `input` returns, where that is an entity or a complex value, or several: `undefined` for a plain value, for nothing, and for an operation the connection does not find. A Moost server cuts an answer's `value` back by it (see [`keepDeclared`](./odata-building-blocks#declared-fields)).

### `demandsOtherFilter`

```ts
function demandsOtherFilter(
  model: ServiceModel,
  entitySet: string,
  key: readonly string[],
): boolean;
```

Whether reads of an entity set must filter on a property outside its key (`sap:required-in-filter`, `Capabilities.FilterRestrictions/RequiredProperties`): a read of rows by their key alone would be refused. Such a set's operations read no rows first (a Moost server's generated actions take `@DbActionIDs()`, the browser reads no tokens); the runner reads each entity's ETag where the call needs one.

### `operationVerdicts`

```ts
function operationVerdicts(
  saved: PlannedModel,
  live: PlannedModel,
): Record<string, ODataOperationVerdict>;

interface PlannedModel {
  plan: ServicePlan;
  model: ServiceModel;
}
```

A verdict for every operation the build selected (`saved.plan.operations`), by its `<Name>Params` type, against the live metadata; both plans planned with the same options. A source created with `verdicts` computes them on the slow path and keeps the refused ones as `connection.refusals`.

| Verdict        | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `compatible`   | A call the build makes still fits: the same binding, every saved parameter with its Edm type (a v2 calendar date included) and collection-ness, no parameter made required, no new required one; for an operation on rows the same availability path to a Boolean; its `<Name>Params` name still its own. Facets, labels, the result and the v2 method may change; the grouping is no part of the verdict (the Moost server runs on the build's, the browser follows the live metadata). |
| `gone`         | The live service no longer has it, or binds it to something else (unbound, another type, entity versus collection).                                                                                                                                                                                                                                                                                                                                                                      |
| `incompatible` | A parameter removed, retyped or made required; a new required parameter; an availability path changed, gone or no longer a Boolean; overloads bound alike; the live plan gives its `<Name>Params` name to another declaration (its generated class would be rebuilt as that one's form); or the live selection no longer offers it.                                                                                                                                                      |

### `ODataOperationVerdict`

```ts
interface ODataOperationVerdict {
  verdict: "compatible" | "gone" | "incompatible";
  /** The operation as the build selected it. */
  operation: PlanOperation;
  /** ReleaseOrder; on v4 a bound one with its binding: Ns.Release(Ns.Order). */
  label: string;
  /** Why it is gone or incompatible: "parameter Note Edm.String → Edm.Int32". */
  reason?: string;
}
```

### `operationsDrift`

```ts
function operationsDrift(
  verdicts: Record<string, ODataOperationVerdict>,
  saved: ServicePlan,
  live: ServicePlan,
): { added: string[]; removed: string[]; incompatible: string[] };
```

The operations part of [`ODataDrift`](#odatadrift): the labels of operations only the live plan selects, of those gone, and `label: reason` of those incompatible.

## Service engine

### `createODataService`

```ts
function createODataService(options: ODataServiceOptions): ODataService;
```

Creates the engine of one OData service from a model that is already at hand: the `model` export of a generated `*.model.gen.ts` module, or the result of [`parseMetadata`](./odata-building-blocks#parsemetadata). No request is made. The hosts create it over the live model themselves; call it for tests, scripts and tools that run on a saved model.

```ts
import { createODataService } from "@atscript/odata";
import { model } from "./odata/sales.model.gen";

const service = createODataService({
  model,
  baseUrl: "/sap/opu/odata/sap/ZDEMO_ORDERS_SRV",
  query: { "sap-client": "100" },
});
```

Create it from the generated model module, not from a `$metadata` parsed alone, when the service has value-help services: only the module holds them. See [Generating models](/guide/generating-models).

### `connectODataService`

```ts
function connectODataService(
  options: ODataConnectOptions,
  init?: ODataSendInit,
): Promise<ODataService>;
```

A low-level engine read from the live `$metadata`, for scripts and tools. It reads `$metadata` through the transport (in `language` when the options name one), parses it, reads the value-help documents it references (v4 `Common.ValueListReferences`, the first of each property, all at once, with the same options and `init`) and merges them in. It builds no types and compares nothing: an app connects a [live source](#createodatasource) through its host instead.

Throws `ODataError` when `$metadata` cannot be read and the parser's `Error` when the answer is not EDMX. A value-help document that cannot be read leaves its properties without a value list; it fails nothing unless `init.signal` aborts.

### `createSession`

```ts
function createSession(): ODataSession;
```

A new, empty session: the cookies and CSRF tokens of one set of credentials. Pass it with a call (`init.session`) or as the transport's `session` option. In Node every write to an SAP service needs one, because the service binds its CSRF token to its session cookie. A live space of `@atscript/db-odata` keeps its sessions itself, one per credential its calls send (see [`ODataSessionOptions`](./db-odata#odatasessionoptions) and [Credentials and sessions](/guide/credentials-sessions#sessions)); create one yourself in a script or a host of your own.

### `ODataService`

```ts
interface ODataService {
  readonly model: ServiceModel;
  readonly context: ProtocolContext;
  readonly transport: ODataTransport;

  read(spec: ReadSpec, init?: ODataCallInit): Promise<ODataReadResult>;
  readOne(
    spec: ReadSpec & { key: Record<string, unknown> },
    init?: ODataCallInit,
  ): Promise<ODataEntityResult | undefined>;
  count(spec: ReadSpec, init?: ODataCallInit): Promise<number>;
  aggregate(spec: AggregateSpec, init?: ODataCallInit): Promise<ODataAggregateResult>;
  plan(spec: ReadSpec): ReadPlan;
  url(spec: ReadSpec): string;

  create(
    entitySet: string,
    data: Record<string, unknown>,
    init?: Omit<ODataWriteInit, "etag">,
  ): Promise<ODataWriteResult>;
  update(
    entitySet: string,
    key: Record<string, unknown>,
    patch: Record<string, unknown>,
    init?: ODataWriteInit,
  ): Promise<ODataWriteResult>;
  replace(
    entitySet: string,
    key: Record<string, unknown>,
    data: Record<string, unknown>,
    init?: ODataWriteInit,
  ): Promise<ODataWriteResult>;
  remove(
    entitySet: string,
    key: Record<string, unknown>,
    init?: ODataWriteInit,
  ): Promise<ODataRemoveResult>;
  call(
    operation: string,
    parameters?: Record<string, unknown>,
    init?: ODataOperationInit,
  ): Promise<OperationResult>;

  valueHelpService(key: string): ODataService | undefined;
  batch(): ODataBatch;
}
```

One OData service: its model, and reads and writes that go out as OData requests and come back decoded. It holds no state of its own; sessions and tokens live in the session a call is made with. The hosts call it for you; call it directly in scripts, jobs or a host of your own.

| Member             | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read`             | Reads a collection whole, following server-driven paging links until `spec.top` rows or the end. An expansion the service sends in pages is read to its end the same way, at every depth, up to its own `top`. More than `maxPages` pages, those of the expansions included, fail with `ODataServiceError` `PAGE_LIMIT`, never a partial result. With `spec.count`, a service that answers without the count is asked through `/$count` (filter and search). A filter that can never match answers empty without a call; an expansion whose filter can never match is left out and answered empty (`[]`, `null`). A filter on a to-one expansion is asked of the related entity set after the read, with the same `init`; related rows that do not match are `null`. One on a to-many expansion is refused on v2 (`UNSUPPORTED_ON_V2`). |
| `readOne`          | Reads one entity by key; `undefined` when the service answers `404`. Expansions as in `read`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `count`            | `/$count` of the entities matching `filter` and `search`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `aggregate`        | A grouped read as OData v4 `$apply`. Throws `ODataQueryError` `UNSUPPORTED_AGGREGATE` before any call when the set cannot be aggregated that way. See [Aggregation](/guide/aggregation).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `plan`, `url`      | What `read` would send, without sending it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `create`           | `POST` to the entity set. Navigation members of `data` are created with it (deep insert).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `update`           | `MERGE` (v2) or `PATCH` (v4) of the members in `patch`. `init.etag` goes out as `If-Match`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `replace`          | `PUT` of the whole entity.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `remove`           | `DELETE` of one entity; an entity already gone is an error (`writeFailureOf` answers `not-found`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `call`             | Calls a v2 function import or a v4 function or action, unbound or bound through `init.bound`. A collection the service answers in pages is read to its end, within `maxPages`. The hosts call it for the db actions of a set and for `odata.call`: see [Operations](/guide/operations).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `valueHelpService` | The engine of a value-help service of this one (by its key in `model.valueHelpServices`), created on first use with this service's options and session. `undefined` for an unknown key.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `batch`            | A new, empty [`ODataBatch`](#odatabatch): calls queued in it go out as one OData `$batch` when it is sent, whatever `batch.auto`, `batch: false` and `BatchSupported` say. Auto-batching and the browser client's `createBatch()` are built on it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

Writes drop members the service maintains (computed ones always, immutable ones in an update or replace, update-only ones in a create) and report them in `dropped`. In Node a write needs an explicit session. See [Writes](/guide/writes).

On a draft-enabled entity set (`draft` of [`describeEntitySet`](./odata-building-blocks#describeentityset)), `create`, `update`, `replace` and `remove` run the service's draft steps inside the one call, by the business key, and answer as a plain write would: see [Draft-enabled Sets](/guide/drafts). A write the steps cannot carry throws `ODataWriteError` `DRAFT_NOT_SUPPORTED` before any request; a draft or lock that blocks it throws `DRAFT_LOCKED`. Queued in an [`ODataBatch`](#odatabatch) or a changeset, such a write never joins it: it runs alone once the batch has gone out, in call order.

### `ODataBatch`

```ts
interface ODataBatch extends ODataChangeset {
  read(spec: ReadSpec, init?: ODataBatchCallInit): Promise<ODataReadResult>;
  readOne(
    spec: ReadSpec & { key: Record<string, unknown> },
    init?: ODataBatchCallInit,
  ): Promise<ODataEntityResult | undefined>;
  count(spec: ReadSpec, init?: ODataBatchCallInit): Promise<number>;
  aggregate(spec: AggregateSpec, init?: ODataBatchCallInit): Promise<ODataAggregateResult>;
  // create, update, replace, remove, call: as on ODataChangeset, each write a changeset of its own
  changeset(): ODataChangeset;
  hold(): () => void;
  send(init?: ODataSendInit): Promise<PromiseSettledResult<unknown>[]>;
}
```

Calls of one service queued to go out as one OData `$batch`, from [`service.batch()`](#odataservice). Each method takes what the [`ODataService`](#odataservice) method of the same name takes, but for the session and the headers, and returns the same promise: once the batch is sent it settles as the call alone would, with the same result or the same error (`readOne` of a missing key is `undefined`, a `412` is `changed` to [`writeFailureOf`](./odata-errors#writefailureof)). For scripts, jobs and a host of your own.

```ts
const order = { entitySet: "OrderSet", key: { OrderId: "1" } };
const batch = service.batch();
const page = batch.read({ entitySet: "OrderSet", top: 20, count: true });
const open = batch.count({ entitySet: "OrderSet", filter: { Status: "O" } });
const cs = batch.changeset(); // both writes or neither
const merged = cs.update("OrderSet", order.key, { Status: "R" }, { etag });
const released = cs.call("ReleaseOrder", {}, { bound: order });
const results = await batch.send({ session }); // one PromiseSettledResult per call, in call order
```

| Member      | Does                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| reads       | `read`, `readOne`, `count`, `aggregate`, and a `call` of a function (an operation called with `GET`): each a part of its own.                                                                                                                                                                                                                                                                                 |
| writes      | `create`, `update`, `replace`, `remove`, and a `call` of an action: each in a changeset of its own, so its failure rolls nothing else back.                                                                                                                                                                                                                                                                   |
| `changeset` | A new [`ODataChangeset`](#odatachangeset) at this place in the batch's order: the writes queued on it are applied all or none (but for draft-enabled sets).                                                                                                                                                                                                                                                   |
| `hold`      | Keeps the batch from going out until the returned function is called. `send` waits for every open hold, so a call that still awaits something (a connection, a pre-read) joins the batch when it is made before its release.                                                                                                                                                                                  |
| `send`      | Sends the queued calls as one `$batch` (several when they hold more than `batch.maxParts` requests) with `init`'s session, headers and signal; nothing when no call reached it, or when the signal aborts while a hold is open (every call then rejects as `aborted`). Resolves once every call has settled, with each call's outcome in call order. It does not reject for a call. Throws when called twice. |

- The parts go out in the order the calls (and the changesets) were made. A call that needs no request (a filter that can never match, an update with nothing left to write) or that the engine refuses before any request ([`ODataWriteError`](./odata-errors#odatawriteerror), [`ODataQueryError`](./odata-errors#odataqueryerror)) settles without joining the batch.
- The `$batch` request is a write, a batch of reads included: it fetches the CSRF token first. In Node a batch to a service that binds its token to a session cookie (an SAP service) needs a session (`send({ session })`), where the same reads sent alone need none.
- A `$batch` the service refuses as a whole (a malformed body, a token still refused after the retry, a login page) rejects every call in it with that one [`ODataError`](./odata-errors#odataerror), a `readOne` included. When the service has no `$batch` endpoint (`404`, `405`, `501`) the error has `hint: "batch-unsupported"`, the service is marked as without `$batch` for ten minutes, as by every other batch of it ([`batchAvailable`](#batchavailable)), and a `404` of it is never a missing entity: `readOne` rejects instead of answering `undefined`, and [`writeFailureOf`](./odata-errors#writefailureof) answers nothing for it.
- A call's follow-up requests (its paging links, the `/$count` of a `read` answered without its count) go out after the batch, with the session and headers of `send`.
- A call whose `signal` aborts before the batch goes out is left out of it and rejects as `aborted`. In a [changeset](#odatachangeset) the whole changeset is left out with it, all or nothing: every call in it rejects as `aborted`, and so does a call queued on it later. After the batch has gone out only the call's own promise rejects: the service still runs its part.
- A queued call takes no `session` and no `headers` (they are `send`'s): a call whose `init` brings either throws a `TypeError`.
- A write that fails, when the service answers its changeset as one error part (as SAP Gateway and SAP CAP answer a failed changeset), carries `changeset` on its error: `{ size: 1 }` on v2 for a write on the batch itself, `{ size: 1, contentId }` on v4, or the shared changeset's size. Otherwise its error is the one it has alone.
- After `send`, once the batch has gone out, its methods, `changeset` and `hold` throw: queue further calls in a new batch.
- The wire format, Content-IDs and the resend of unanswered v4 parts are [`sendBatch`](./odata-building-blocks#transport)'s, which the batch is sent with.

### `ODataChangeset`

```ts
interface ODataChangeset {
  create(
    entitySet: string,
    data: Record<string, unknown>,
    init?: Omit<ODataBatchWriteInit, "etag">,
  ): Promise<ODataWriteResult>;
  update(
    entitySet: string,
    key: Record<string, unknown>,
    patch: Record<string, unknown>,
    init?: ODataBatchWriteInit,
  ): Promise<ODataWriteResult>;
  replace(
    entitySet: string,
    key: Record<string, unknown>,
    data: Record<string, unknown>,
    init?: ODataBatchWriteInit,
  ): Promise<ODataWriteResult>;
  remove(
    entitySet: string,
    key: Record<string, unknown>,
    init?: ODataBatchWriteInit,
  ): Promise<ODataRemoveResult>;
  call(
    operation: string,
    parameters?: Record<string, unknown>,
    init?: ODataBatchOperationInit,
  ): Promise<OperationResult>;
}
```

The writes of one changeset of an [`ODataBatch`](#odatabatch), from `batch.changeset()`: the service applies them all or none.

- A write to a draft-enabled set is not part of it: it runs alone once the batch has been answered, and succeeds or fails by itself (see [Draft-enabled Sets](/guide/drafts#limits)).
- A changeset the service refuses rejects every call in it with the one error it answered, each with `changeset: { size, contentId? }` ([`ODataError`](./odata-errors#odataerror)). On v4 each call's `details` are the messages that name its Content-ID, and those that name none; v2 sends no Content-ID, so every call carries every message.
- A `call` of a function (`GET`) is a read, which a changeset cannot hold: it rejects with `ODataWriteError` `UNSUPPORTED_IN_CHANGESET` and is not sent.

### `sendEach`

```ts
function sendEach<T>(
  service: ODataService,
  count: number,
  call: (index: number, target: ODataEachTarget) => Promise<T>,
  init?: ODataSendInit,
  options?: { batch?: false; resend?: false },
): Promise<PromiseSettledResult<T>[]>;

type ODataEachTarget =
  | { batch: ODataBatch; init?: undefined }
  | { batch?: undefined; init: ODataSendInit & { batch: false } };
```

Sends independent calls of one service, each on its own, as the hosts send an array insert and an operation on several rows. `call(index, target)` makes call `index` on its target (`target.batch`, or the service with `target.init`) and resolves as that call does. `sendEach` resolves each call's outcome in index order.

- **With a `$batch`** ([`batchAvailable`](#batchavailable)): every call is made on one [`service.batch()`](#odatabatch), in index order, which is sent with `init`. Each write queued on the batch itself is a changeset of its own, so its failure rolls nothing else back.
- **A `$batch` that failed as a whole** throws its error.
- **A `$batch` the service has no endpoint for** (`404`, `405`, `501`) marks the service as without `$batch`, for its auto-batching too. The calls it carried are made again one by one; a call refused before it was queued keeps its error.
- **Without a `$batch`**, the calls go one after the other with `init` and `batch: false` (so an auto-batching engine sends each alone), on past a failed one.
- **`resend: false`** is for calls only a `$batch` sends together, as a `changeSet` run: they are never made one by one. Without a `$batch`, also when the service was learned to have none since the caller checked, no call is made and `CHANGESET_WITHOUT_BATCH` is thrown; when the service answers that it has no endpoint, the same is thrown with that answer as its `cause`.

```ts
import { sendEach } from "@atscript/odata";

const outcomes = await sendEach(service, rows.length, (i, target) =>
  target.batch
    ? target.batch.create("OrderSet", rows[i])
    : service.create("OrderSet", rows[i], target.init),
);
```

### `batchAvailable`

```ts
function batchAvailable(service: ODataService, batch?: false): boolean;
```

Whether [`sendEach`](#sendeach) sends the calls of `service` as one `$batch`: not with `batch: false`, not on a service created with `batch: false`, not on one whose model says it has none (`Capabilities.BatchSupported` false, or `Supported` false of `Capabilities.BatchSupport`), and not on one that answered a `$batch` `404`, `405` or `501` in the last ten minutes (one sent by `sendEach` or by its auto-batching: one memory per service; then a `$batch` is tried again).

### `pageRead`

```ts
function pageRead(spec: ReadSpec, countable: boolean): PageRead;

interface PageRead {
  spec: ReadSpec;
  finish(result: ODataReadResult): ODataReadResult & { count: number };
}
```

Plans the read of one page (`skip`, `top`) with the count a table pages by, as both hosts answer `pages()`: read `spec`, then pass the result to `finish`. On a set that counts, the count is the service's. On one that cannot (`countable` of [`describeEntitySet`](./odata-building-blocks#describeentityset) is `false`), the page is read with one row more, and the count is the one known by then: the rows up to the end of the page, plus one while there is a next page.

### `ODataServiceOptions`

```ts
type ODataServiceOptions = ODataServiceSettings &
  ODataServiceTransportOptions & {
    /** The service model, generated at build time or parsed by the host. */
    model: ServiceModel;
  };
```

The options of [`createODataService`](#createodataservice).

### `ODataConnectOptions`

```ts
type ODataConnectOptions = ODataServiceSettings &
  ODataServiceTransportOptions & {
    /** Receives everything the $metadata parser tolerated instead of failing on. */
    onWarning?: (warning: ParseWarning) => void;
    /** The language to read the metadata documents in ($metadata and value-help documents). */
    language?: string;
  };
```

The options of [`connectODataService`](#connectodataservice), and the base of [`ODataSourceOptions`](#odatasourceoptions). `language` (an SAP code such as `EN`, or a tag such as `en`) is sent as the query option `sap-language` and the header `Accept-Language` with the metadata reads only, over a `sap-language` of `query` and an `Accept-Language` of the headers; data calls are not affected. Absent: none is asked for, and the service picks one. See [The language](/guide/live-metadata#the-language).

### `ODataServiceTransportOptions`

```ts
type ODataServiceTransportOptions = Omit<ODataTransportOptions, "version" | "dialect" | "batch"> & {
  /** Wire dialect preset. Default: the one the model fits (`sap` for SAP Gateway and RAP, else `standard`). */
  dialect?: ODataDialectName;
  /** $batch settings: maxParts (the transport's), auto (the engine's auto-batching); false: no $batch of its own. */
  batch?: false | { maxParts?: number; auto?: boolean };
};
```

What the engine creates its transport from. The fields of `ODataTransportOptions` it keeps:

| Option        | Default             | Meaning                                                                                                                                                                                                                                                                                                                                                               |
| ------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseUrl`     | required            | Service root, absolute (`https://host/sap/opu/odata/sap/ZSRV`) or root-relative (`/sap/opu/odata/sap/ZSRV`), without a query string: one is refused with a `TypeError`, its options go into `query`.                                                                                                                                                                  |
| `dialect`     | from the model      | `"sap"` or `"standard"`. See [Dialects and vendors](/guide/dialects).                                                                                                                                                                                                                                                                                                 |
| `fetch`       | `globalThis.fetch`  | The `fetch` to call, looked up at call time.                                                                                                                                                                                                                                                                                                                          |
| `headers`     | none                | Static headers, or an [`ODataHeadersHook`](#odataheadershook) called for every HTTP call, the CSRF fetch included.                                                                                                                                                                                                                                                    |
| `credentials` | none                | Passed to `fetch`; relevant in browsers only.                                                                                                                                                                                                                                                                                                                         |
| `csrf`        | `true`              | CSRF token handling for unsafe methods; `{ ttl }` sets how long a token is reused (default [`DEFAULT_CSRF_TTL`](#default-csrf-ttl)). A token fetch answered without a token is not repeated for `ttl`; one answered `404`, `405` or `501` (no token endpoint) not for ten minutes, for every session of the transport, unless a write is refused for want of a token. |
| `session`     | none                | The session a call that names none uses. Supply it when every call acts for one user (a browser app, one technical user).                                                                                                                                                                                                                                             |
| `query`       | none                | Query options appended to every call, `$metadata` and the CSRF fetch included (`sap-client`). A metadata read with a `language` asks for it over a `sap-language` here.                                                                                                                                                                                               |
| `merge`       | `"verb"`            | How a v2 `MERGE` is sent: the `MERGE` verb, or `"tunnel"` as `POST` with `X-HTTP-Method: MERGE` for proxies that refuse it.                                                                                                                                                                                                                                           |
| `batch`       | `{ maxParts: 100 }` | `$batch` settings: `maxParts` is how many requests one `$batch` carries at most (see [`sendBatch`](./odata-building-blocks#transport)); `auto: true` turns on auto-batching (below). `false`: no `$batch` of the engine's own (below).                                                                                                                                |

**Auto-batching** (`batch: { auto: true }`, what the [browser client factory](./odata-client#liveserviceregistration) sets by default): the engine collects the calls made in one synchronous pass with the same session and headers, and sends them on the next macrotask (`setTimeout(0)`) as one `$batch` on [`batch()`](#odatabatch). Each read is a part of its own and each write (an action included) a changeset of its own, in the order they queued.

- A pass with one call sends it alone. A call with `batch: false` ([`ODataCallInit`](#odatacallinit)) is never collected.
- Each call settles as it would alone; its follow-ups (its paging links, the `/$count` of a read answered without its count) go out after the batch.
- Off where the model's container says `Capabilities.BatchSupported` is false.
- From the first `$batch` the service answers `404`, `405` or `501` (no batch endpoint), the calls of that batch are sent again one by one, and nothing is collected for ten minutes (then a `$batch` is tried again). A `$batch` refused otherwise (a malformed body, a login page) rejects every call in it.
- The engine of a value-help service (`valueHelpService`) inherits the option and batches at its own root.
- For a browser, where every call acts for one user. Not on a server acting for several end users: a `$batch` goes out after its calls were made, so a `headers` function is called outside the call that needed it. The Moost server's space never auto-batches.

**Long reads**: a read (`read`, `readOne`, `count`, `aggregate`, and the paging links they follow) whose URL is longer than 4,096 characters goes out as a `$batch` of its one request, with or without auto-batching: SAP Gateway and the proxies in front of it refuse long request lines (`414`). It resolves and rejects as the GET would. Not with `batch: false` (the service's, or the call's [`ODataCallInit`](#odatacallinit)), on a model whose container says `Capabilities.BatchSupported` is false, or within ten minutes of a `$batch` answered `404`, `405` or `501`: the read then goes as a GET. A read queued on a batch is a part of it anyway.

**`batch: false`**: the engine makes no `$batch` of its own, as on a service without one: no auto-batching, no long read as a `$batch`, and the calls sent together ([`sendEach`](#sendeach): an array insert, an operation on several rows) go one after the other ([`batchAvailable`](#batchavailable) is `false`); an operation on several rows applied all or none is refused (`CHANGESET_WITHOUT_BATCH`). A batch you make yourself ([`batch()`](#odatabatch)) still goes out as one. The engines of its value-help services take it too. A space's and a browser registration's `batch: false` create their services so.

### `ODataServiceSettings`

```ts
interface ODataServiceSettings {
  /** The most pages one call reads while following paging links, those of its expansions included. Default DEFAULT_MAX_PAGES. */
  maxPages?: number;
  /** Defaults for building write and operation requests. */
  write?: WriteRequestOptions;
  /** false: an entity set is searchable only where the metadata says so. */
  search?: false;
  /** An own draft that blocks a draft write: discarded and the request sent again (discard, default), or a conflict (report). */
  draftLeftovers?: "discard" | "report";
  /** Where the engine logs what it fails no call for (a draft it could not discard). Default console.warn. */
  warn?: (message: string) => void;
}
```

**`search: false`**: an entity set is searchable only where its metadata says so (a `Capabilities.SearchRestrictions` record whose `Searchable` is not false, v2 `sap:searchable="true"`: `EntitySetCapabilities.searchDeclared`), not by the OData v4 default, which takes every set without `SearchRestrictions` as searchable. It is for a v4 service that refuses `$search` and declares nothing (Northwind and other services built on WCF Data Services or ASP.NET Web API).

The engine's model (`service.model`) then gives such sets `searchable: false`, `/meta` of both hosts says so (Atscript UI shows no search box), and a search is refused before any request (`ODataQueryError` `NOT_SEARCHABLE`). The engines of its value-help services take it too. On v2 it changes nothing: a v2 set is searchable only by `sap:searchable`. A space and a browser registration take it as one of their options.

**`draftLeftovers`**: what a write to a draft-enabled set does when the service refuses its Edit (or a root's `DELETE`) because a draft of the record exists that the caller's user made:

- `"discard"` (the default, on both hosts): the draft is discarded, whatever its age, and the request sent again, once, so the save goes through with what was sent. In the browser that drops the unsaved changes of a draft the person left open in an SAP Fiori® app.
- `"report"`: a conflict, `ODataWriteError` `DRAFT_LOCKED` with the message "You have an unsaved draft of this record in another app.", for an app that keeps such work.

Another user's draft is always a conflict and never touched. The browser client's registration and the Moost server's `createODataSpace` take it too. See [Your own drafts](/guide/drafts#own-drafts).

**`warn`**: where the engine logs what it fails no call for: a draft it could not discard after a failed draft write (the service removes it later). Default `console.warn`; a Moost server's live space passes its logger.

### `ODataSendInit`

```ts
interface ODataSendInit {
  /** The caller's state: cookies are stored in it and sent from it, its CSRF token reused. */
  session?: ODataSession;
  signal?: AbortSignal;
  /** Headers for this call; they win over every other source. */
  headers?: Record<string, string>;
}
```

Per-call options every engine method takes, through the init types below. This is where a host puts the credentials and the session of a call. Calls of one session share its CSRF token whatever headers they carry: pass different credentials with different sessions.

### `ODataCallInit`

```ts
interface ODataCallInit extends ODataSendInit {
  /** Page limit of this call, in place of the service's maxPages. */
  maxPages?: number;
  /** false: never auto-batched, the call goes out alone. */
  batch?: false;
}
```

The per-call options of reads (`batch` as on every init type: see [auto-batching](#odataservicetransportoptions)), and what the `init` of [`createODataSpace`](./db-odata#createodataspace) and the `call` option of the [browser client](./odata-client#odataclientoptions) return.

### `ODataWriteInit`

```ts
interface ODataWriteInit extends ODataSendInit {
  /** Overrides single write options of the service for this call. */
  write?: WriteRequestOptions;
  /** Update, replace, delete: the ETag sent as If-Match; "*" overwrites whatever is there. */
  etag?: string;
  /** false: never auto-batched, the call goes out alone. */
  batch?: false;
}
```

Without `etag` no `If-Match` is sent, also on an entity set that declares optimistic concurrency; the service's refusal is then recognised by [`writeFailureOf`](./odata-errors#writefailureof).

### `ODataOperationInit`

```ts
interface ODataOperationInit extends ODataSendInit {
  write?: WriteRequestOptions;
  /** The entity (with key) or entity set the operation is called on. */
  bound?: { entitySet: string; key?: Record<string, unknown> };
  /** The ETag of the entity the operation is called on, sent as If-Match. */
  etag?: string;
  /** false: never auto-batched, the call goes out alone. */
  batch?: false;
}
```

### `ODataBatchCallInit`

```ts
type ODataBatchCallInit = Omit<ODataCallInit, "session" | "headers" | "batch">;
type ODataBatchWriteInit = Omit<ODataWriteInit, "session" | "headers" | "batch">;
type ODataBatchOperationInit = Omit<ODataOperationInit, "session" | "headers" | "batch">;
```

The per-call options of a read, a write and an operation call queued in an [`ODataBatch`](#odatabatch): those that shape the request (`read`, `maxPages`, `write`, `etag`, `bound`) and the call's `signal`. The session and the headers are those of `send`, since one `$batch` is one HTTP request: a call whose `init` brings either (a variable typed `ODataCallInit` passes the type check) throws a `TypeError`.

### `ODataReadResult`

```ts
interface ODataReadResult {
  /** Decoded entities: Atscript-side values, no protocol control information. */
  rows: Record<string, unknown>[];
  /** Total count, when the service reported one with the first page. */
  count?: number;
  /** ETag per row, in row order; absent when no entity carried one. */
  etags?: (string | undefined)[];
  /** Inline counts of expanded to-many navigations per row, keyed by navigation path. */
  expandCounts?: (Record<string, number> | undefined)[];
}
```

### `ODataEntityResult`

```ts
interface ODataEntityResult {
  row: Record<string, unknown>;
  /** From the payload, else from the ETag response header. */
  etag?: string;
  expandCounts?: Record<string, number>;
}
```

### `ODataAggregateResult`

```ts
interface ODataAggregateResult {
  /** One row per group: the grouped properties and each aggregate under its alias. */
  rows: Record<string, unknown>[];
  /** The number of groups, when the spec asked for it. */
  count?: number;
}
```

### `ODataWriteResult`

```ts
interface ODataWriteResult extends WriteResult {
  /** Payload members not sent because they may not be written. Absent when everything was sent. */
  dropped?: string[];
  /** An update or replace sent no request: every member was dropped. */
  skipped?: true;
  /** An update or replace sent without an ETag was answered 201: the service had no such entity and created it. */
  created?: true;
}

interface WriteResult {
  /** The entity as returned: after a create, and after an update only on v4 when asked for. */
  row?: Record<string, unknown>;
  /** The new ETag, from the payload or the ETag header. */
  etag?: string;
  /** The key, from the returned entity or the OData-EntityId / Location header. */
  key?: Record<string, unknown>;
  /** The Location (or OData-EntityId) header. */
  location?: string;
  /** Messages the service attached (sap-message / sap-messages). */
  messages?: ODataMessage[];
}
```

`WriteResult` is exported too; it is what [`readWriteResponse`](./odata-building-blocks#write-planning) reads from an answer.

### `ODataRemoveResult`

```ts
interface ODataRemoveResult {
  /** Messages the service attached to the answer. */
  messages?: ODataMessage[];
}
```

### `OperationResult`

```ts
interface OperationResult {
  /** The returned value decoded by the declared return type; undefined when nothing is returned. */
  value: unknown;
  etag?: string;
  messages?: ODataMessage[];
}
```

What [`ODataService.call`](#odataservice) resolves with.

### `ReadSpec`

```ts
interface ReadSpec {
  entitySet: string;
  /** Read one entity by key; then only select and expand apply. */
  key?: Record<string, unknown>;
  filter?: FilterExpr; // Uniquery filter of @uniqu/core
  /** Property paths to return, and no others but the key, which is always added. */
  select?: string[];
  orderBy?: OrderBySpec[];
  skip?: number;
  top?: number;
  /** Ask for the total count alongside the page. */
  count?: boolean;
  /** Free-text search. */
  search?: string;
  expand?: ExpandSpec[];
}

interface OrderBySpec {
  path: string;
  desc?: boolean;
}

interface ExpandSpec extends Pick<
  ReadSpec,
  "filter" | "select" | "orderBy" | "skip" | "top" | "count" | "expand"
> {
  /** Navigation property name on the parent. */
  navigation: string;
}
```

A version-neutral read of one entity set. [`readSpecFromUniquery`](./odata-building-blocks#read-planning) builds one from a Uniquery.

### `AggregateSpec`

```ts
interface AggregateSpec {
  entitySet: string;
  filter?: FilterExpr;
  /** Property paths to group by; [] is one group over every matching row. */
  groupBy: string[];
  aggregates: AggregateEntry[];
  /** A filter on the groups: its keys are grouped paths and aliases. */
  having?: FilterExpr;
  orderBy?: OrderBySpec[];
  skip?: number;
  top?: number;
  /** Ask for the number of groups. */
  count?: boolean;
  /** Refused: $apply is not combined with a search. */
  search?: string;
}

interface AggregateEntry {
  /** An AggregateFunction; anything else is refused. */
  fn: string;
  /** The property path to aggregate; "*" for count. */
  field: string;
  /** The key of the column in the result rows. */
  alias: string;
}

type AggregateFunction = "sum" | "min" | "max" | "avg" | "count" | "countDistinct";
```

A grouped read as OData v4 `$apply` expresses it. See [Aggregation](/guide/aggregation).

### `OperationSpec`

```ts
interface OperationSpec {
  /** Import name, local name or qualified name. */
  operation: string;
  parameters?: Record<string, unknown>;
  /** One entity (key given) or the collection of an entity set (no key). */
  bound?: { entitySet: string; key?: Record<string, unknown> };
  etag?: string;
}
```

### `WriteRequestOptions`

```ts
interface WriteRequestOptions {
  /** v4: ask for the entity in the answer (Prefer: return=representation) or not (return=minimal). */
  returnEntity?: boolean;
}
```

OData v2 has no way to ask: a create answers with the entity anyway, an update or replace never does.

### `ODataSession`

```ts
interface ODataSession {
  /** Captured cookies: origin of the service root → cookie name → value. */
  cookies: Record<string, Record<string, string>>;
  /** CSRF state by service root URL. */
  csrf: Record<string, ODataCsrfState>;
}

interface ODataCsrfState {
  /** Absent when the service answered the token fetch without a token. */
  token?: string;
  /** Date.now() at the start of the token fetch. */
  fetchedAt: number;
}
```

Plain data, created with [`createSession`](#createsession). Cookies are scoped by origin, so several services can share one session without sending one host's cookies to another.

### `ODataFetch`

```ts
type ODataFetch = (url: string, init: RequestInit) => Promise<Response>;
```

The part of `fetch` the transport uses. Inject one for tests, a proxy agent or logging.

### `ODataHeadersHook`

```ts
type ODataHeadersHook = (
  request: ODataRequest,
) => Record<string, string> | Promise<Record<string, string>>;
```

Headers for one outgoing HTTP call, the CSRF token fetch included. An error it throws reaches the caller unchanged. With a hook and no session, no CSRF token is cached between calls, since each call may act for another user.

### `DEFAULT_MAX_PAGES`

```ts
const DEFAULT_MAX_PAGES = 100;
```

How many pages one `read` follows before it fails with `PAGE_LIMIT`, unless `maxPages` says otherwise.

### `DEFAULT_CSRF_TTL`

```ts
const DEFAULT_CSRF_TTL = 900000; // 15 minutes
```

How long a fetched CSRF token is reused before a new one is fetched.

### `VERSION_TOKEN`

```ts
const VERSION_TOKEN = "__etag";
```

The name of the version token field the generator gives an entity set with optimistic concurrency (`@db.column.version.token`): a row read carries its entity's ETag in it, and a write or an operation call on the row sends it as `If-Match`. A set whose entity type has a property of that name gets no token (the plan reports it). Read it rather than spelling the name.
