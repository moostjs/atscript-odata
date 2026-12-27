---
outline: [2, 3]
---

# `@atscript/moost-odata`

Complete export reference for `@atscript/moost-odata`. See [Moost Server](/guide/server), [Operations](/guide/operations), [Credentials and sessions](/guide/credentials-sessions) and [Errors](/guide/errors) for the narrative.

```bash
pnpm add @atscript/moost-odata @atscript/db-odata @atscript/odata \
  @atscript/moost-db @atscript/db @atscript/core @atscript/typescript @uniqu/core \
  moost @moostjs/event-http @wooksjs/event-core @wooksjs/event-http @wooksjs/http-body
```

Two entry points: `.`, Node, and [`/client`](#atscript-moost-odata-client), for the browser. The package adds OData specifics to the controllers of [`@atscript/moost-db`](https://db.atscript.dev/http/):

- **base classes** for the controllers you declare, one per entity set you serve;
- **the operations** of the service: the marker of the generated bases and the base of the operations controller (see [Operations on a Moost Server](/guide/operations-server));
- **[`valueHelpControllers`](#valuehelpcontrollers)**, the read-only controllers of value-help targets;
- **credentials strategies** for the space's `init`.

Failures of the service need nothing of it: the adapter throws Atscript DB's store-failure codes, which every moost-db controller answers itself (see [Errors](/guide/errors#server-answers)). The sessions are kept by the space (see [`ODataSessionOptions`](./db-odata#odatasessionoptions)).

"An SAP® service" on this page means one whose `$metadata` an SAP S/4HANA® or SAP® Gateway system produced (RAP services included): the engine detects it and applies the `sap` [dialect](/guide/dialects).

## Classes

### `ODataReadableController`

```ts
class ODataReadableController<
  T extends TAtscriptAnnotatedType = TAtscriptAnnotatedType,
  DataType = TAtscriptDataType<T>,
> extends AsDbReadableController<T, DataType> {
  protected prepareRequest(ctx: TDbRequestContext): void | Promise<void>;
  protected applySearchFallback(
    filter: FilterExpr | undefined,
    controls: Record<string, unknown>,
  ): FilterExpr | undefined;
  protected buildActions(): TDbActionInfo[];
  protected runOperation<R = unknown>(
    input: ODataOperationInput & ({ rows: readonly object[] } | { ids: readonly object[] }),
  ): Promise<ODataRowsAnswer<R>>;
  protected runOperation<R = unknown>(input?: ODataOperationInput): Promise<ODataCallAnswer<R>>;
}
```

moost-db's read-only controller (`/query`, `/pages`, `/one`, `/meta`) for an entity set of an OData service. On top of `AsDbReadableController` it:

- refuses `$search` with `400` on an entity set the service cannot search, unless the type has `@db.column.searchable` fields, which moost-db then searches (without either, moost-db would answer every row unsearched);
- answers every endpoint, `/meta` included, with moost-db's `404` `NOT_FOUND` (`notFoundError()`) when the live service no longer has the entity set, from `prepareRequest`. The server still starts, and the drift warning of the space names the set. A subclass that implements `prepareRequest` calls `await super.prepareRequest(ctx)` first;
- refuses a db action marked with [`@ODataOperation`](#odataoperation) whose operation the live service no longer fits, from `prepareRequest` (after the guards, before the ids are read): moost-db's `404` `NOT_FOUND` when the service no longer has it, a plain `Error` (`500`, logged) when it changed it so that the build's calls no longer fit (see [`ODataSpace.refusalOf`](./db-odata#odataspace)). `buildActions` leaves such actions out of `/meta`, `$actions` and `GET /meta/actions/:id`, which moost-db all builds from it;
- calls the operation a db action is marked with: `runOperation` (see [below](#runoperation)).

Use it for every set you only read, and for the targets of value helps.

```ts
import { ReadableController } from "@atscript/moost-db";
import { ODataReadableController } from "@atscript/moost-odata";

@ReadableController(sales.Customer, "api/sales/CustomerSet")
export class CustomerSetController extends ODataReadableController<typeof sales.Customer> {}
```

The model token resolves the space registered under the types' `@db.space` (`provideDbSpace(space, "sales")`); a table of the space (`space.getTable(sales.Customer)`) binds as well. A class of your own between yours and this one needs Moost's `@Inherit()`. Such a class is also the `base` of [`valueHelpControllers`](#valuehelpcontrollers). Bound to a view of an entity set (`@ReadableController(View)`, `@TableController(View)` for a `@db.view.writable` one), the additions of both bases work on the entity set the view reads through: see [Views and computed columns](/guide/computed-columns).

### `ODataTableController`

```ts
class ODataTableController<
  T extends TAtscriptAnnotatedType = TAtscriptAnnotatedType,
  DataType = TAtscriptDataType<T>,
> extends AsDbController<T, DataType> {
  protected buildCrud(): TCrudPermissions;
  protected prepareRequest(ctx: TDbRequestContext): void | Promise<void>;
  protected applySearchFallback(
    filter: FilterExpr | undefined,
    controls: Record<string, unknown>,
  ): FilterExpr | undefined;
  protected buildActions(): TDbActionInfo[];
  protected runOperation<R = unknown>(
    input: ODataOperationInput & ({ rows: readonly object[] } | { ids: readonly object[] }),
  ): Promise<ODataRowsAnswer<R>>;
  protected runOperation<R = unknown>(input?: ODataOperationInput): Promise<ODataCallAnswer<R>>;
}
```

moost-db's read and write controller (`POST`, `PUT`, `PATCH`, `DELETE` next to the read endpoints) for an entity set the service lets you write to. Everything `ODataReadableController` adds, and:

- **Only the writes the set allows.** `/meta` lists in `crud` only the writes the live set allows ([`allowedWrites`](./odata-building-blocks#allowedwrites)). Another write is refused with `400` `NOT_SUPPORTED` before any request.
- **A set that takes no write at all**, or one the live service no longer lets you write to, starts like any other: `/meta` lists no refused write in `crud`, and each refused write answers `400` `NOT_SUPPORTED`. The drift warning of the space names a set that lost writes.

Its writes go in the session the space keeps for the credentials it sends. See [Writes](/guide/writes).

```ts
import { TableController } from "@atscript/moost-db";
import { ODataTableController } from "@atscript/moost-odata";

@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends ODataTableController<typeof sales.Order> {}
```

### `ODataOperationsController`

```ts
class ODataOperationsController {
  protected runOperation<R = unknown>(
    input?: Pick<ODataOperationInput, "params" | "extra">,
  ): Promise<ODataCallAnswer<R>>;
}
```

The base of a service's operations controller: what the generated `<Service>OperationsBase` extends, one POST route per unbound operation, the parameters as the JSON body. Declare a leaf over the generated base with Moost's `@Controller(path)` and `@Inherit()`:

```ts
import { Controller, Inherit } from "moost";
import { SalesOperationsBase } from "../odata/sales.controllers.gen";

@Inherit()
@Controller("api/sales/ops")
export class SalesOperations extends SalesOperationsBase {}
```

`runOperation` calls the operation the current method is marked with ([`@ODataOperation`](#odataoperation)) on the space registered under the handle's service (`provideDbSpace(space, "sales")`, the types' `@db.space`), with the space's credentials and session ([`ODataSpace.callOperation`](./db-odata#odataspace)). In order: an operation the live service no longer has answers moost-db's `404`, one it changed a plain `Error` (`500`); `params` (none for a request without a body) is validated against the live `<Name>Params` type (moost-db's `400` envelope); the call; `{ value, message?, messages?, details? }`. The class carries moost-db's `validationErrorTransform`, so the service's failures answer as on a moost-db controller (`400`, `409`, `502`, `504`, `429`). `extra` (OData v2) sends parameters the operation does not declare, untyped: set it in an override, never from the request.

## Operations

### `ODataOperation`

```ts
function ODataOperation(
  operation: ODataOperationRef<any, unknown, unknown>,
  options?: ODataOperationOptions,
): MethodDecorator;
```

Marks a controller method as the route of an OData operation: `operation` is its typed handle of the model module's `ops` (`ops.OrderSet.ReleaseOrder`). The generated bases put it on every method, beside moost-db's `@DbAction`, `@InputForm` and `@DbActionRows` / `@DbActionIDs`. It is how `runOperation()` finds the operation (a method without it throws), and how the OData bases know which db actions are operations to check against the live service. Put it, with `@DbAction`, on a db action of your own that calls an operation (a button over an unbound one; see [the recipe](/guide/operations-override#a-button-over-an-unbound-operation)). An override that sets it again replaces it, a new `grouping` included.

### `runOperation`

`runOperation` of `ODataReadableController` and `ODataTableController` calls the operation the current method is marked with, through the table's adapter ([`ODataAdapter.callOperation`](./db-odata#odataadapter)):

| `input`  | Meaning                                                                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rows`   | An operation called on rows: the rows of `@DbActionRows()`, each with its key and, on a set with a version token, the `__etag` the row load read                 |
| `ids`    | The same without a row load: the ids of `@DbActionIDs()`, the key alone; the entity's ETag is read right before a call that writes on a set with a version token |
| `params` | The parameters: the form of `@InputForm`                                                                                                                         |
| `extra`  | OData v2 only: parameters the operation does not declare, sent untyped; set in code, in an override                                                              |

The handle of a bound operation is called on the controller's entity set, the handle of an unbound one unbound. What the service answers is mapped as for every call of the table (see [Errors](/guide/errors#operations)).

- **The row's `__etag`** is the server's own read, from the row load. It goes as `If-Match` on a call that writes (a v4 action, a v2 import that is not a `GET`); a function, and a call on the collection, sends `If-Match: *` on a set with a version token.
- **A `412` on it** means the row changed between that load and the call: moost-db's `409` `VERSION_MISMATCH` with the current token, or `404` when the entity is gone, without a retry.
- **A row that does not exist** answers moost-db's `404` `NOT_FOUND`: an id the row load does not find (the gate of a gated action counts it unavailable: `409`), a row of `@DbActionIDs()` whose ETag read finds no entity, and a row whose call the service answers `404`. Of several rows it is that row's `failed` entry (`status: 404`, `code: "NOT_FOUND"`).
- **On a table with an owner** ([`@db.table.ownedBy`](/guide/own-rules#row-owner)) `rows` and `ids` are held against the rows the action was asked for, which moost-db loaded for the owner of the request. An override that hands on any other row gets `404` `NOT_FOUND`, before any call. With `ALL_OWNERS` nothing is checked.
- **An operation the live service no longer fits** is refused by `prepareRequest`, before the ids are read. An override of `prepareRequest` that does not call `super` still gets it refused here, but after the row load.

On rows it answers [`ODataRowsAnswer`](./odata#odatarowsanswer): moost-db's action target summary (`useDbActionTarget()`) with one `value` per row that ran and the service's messages. Each entry of `failed` carries the `status`, `code` and message moost-db answers that error with. On the collection it answers `{ value, message?, messages?, details? }`.

- **An action on one row** of your own (`@DbActionRow()`, `@DbActionID()`), or one on the table that names its row itself, answers the same, with one `value`. Several rows need an action on rows (`@DbActionRows()`, `@DbActionIDs()`): from another one they are refused before any call, a plain `Error` (`500`).
- **Several rows** go out as one `$batch` by the mark's grouping ([`ODataOperationOptions`](#odataoperationoptions)); with the space's `batch: false` one call per row, and a `changeSet` run is refused (`400` `NOT_SUPPORTED`).
- **Every row of several failed**: the first row's error with every row's entries at `[i]`. Where the gate skipped rows, or on a query target, it is the summary instead (`processed: 0`, each row in `failed`).
- **A refused `changeSet` run**: its one error, nothing applied (see [Several Rows](/guide/operations-rows)).
- **One row's failure** is its own error.

The entities (and complex values) in `value` hold the fields their type declares, without the `@db.writeOnly` and `@db.ignore` ones, nested and related ones too: the controller's own type for the entities of its set, the generated one otherwise. The controller's hooks do not run on them. `details` comes without `longtextUrl`. The operations base answers alike. `callOperation` of the [adapter](./db-odata#odataadapter) and the [space](./db-odata#odataspace) returns the answer whole.

## `@atscript/moost-odata/client`

The browser entry: what a page in front of a Moost server calls the operations base with. It ships no OData and no server code; it needs `@atscript/db-client` (an optional peer dependency), which the page has for its tables.

### `operationsClient`

```ts
function operationsClient(
  baseUrl: string,
  options?: ODataOperationsClientOptions,
): ODataOperationsClient;

type ODataOperationsClientOptions = Pick<ClientOptions, "fetch" | "headers">; // of @atscript/db-client

interface ODataOperationsClient {
  call<P, R>(
    operation: ODataOperationRef<P, R>, // a handle of an unbound operation
    ...params: {} extends P ? [params?: P] : [params: P]
  ): Promise<ODataCallAnswer<R>>;
}
```

`baseUrl` is the path of your operations controller (`@Controller("api/sales/ops")` over the generated operations base). `call(handle, params)` posts `params` as the JSON body to `<baseUrl>/<operation>` and answers what the route answers, `{ value, message?, messages?, details? }`. The handle types it: the parameters are required when the operation has a required one, and `value` is its result. A non-`2xx` answer throws db-client's `ClientError` with its status and body (`{ message: statusText, statusCode }` for a body that is no JSON object; the wait of a `Retry-After` on a `429` or `503` as `errors[0].params.retryAfter`, in seconds, as db-client's own `Client` gives it); a server that cannot be reached, or an answer that is no JSON, throws `TransportError`; a handle of a bound operation throws `Error` (it is a db action of its table's controller). See [From a Moost page](/guide/operations-server#from-a-moost-page).

```ts
import { operationsClient } from "@atscript/moost-odata/client";
import { ops } from "./odata/sales.model.gen";

const salesOps = operationsClient("/api/sales/ops", {
  headers: () => ({ Authorization: token() }),
});
const { value } = await salesOps.call(ops.GetPrice, { Material: "M-100" });
```

## Functions: controllers of another base

What the two base classes add, for a moost-db controller that extends another base over an OData table: an ARBAC controller of [Aooth](https://aooth.moost.org), or moost-db's own classes. Each does nothing for a table of another adapter. See [Moost DB's own classes and Aooth's ARBAC controllers](/guide/own-rules#moost-db-s-own-classes-and-aooth-s-arbac-controllers) for the whole base class.

### `refuseGoneEntitySet`

```ts
function refuseGoneEntitySet(readable: AtscriptDbReadable<any>): void;
```

Throws moost-db's `404` `NOT_FOUND` (`notFoundError()`) when the live service no longer has the table's entity set. Call it first in `prepareRequest`, which moost-db runs on every endpoint, `/meta` included; without it such a table answers `500`.

```ts
protected override async prepareRequest(ctx: TDbRequestContext) {
  refuseGoneEntitySet(this.readable);
  await super.prepareRequest?.(ctx); // the base's own, when it has one
}
```

### `refuseUnappliedSearch`

```ts
function refuseUnappliedSearch(
  readable: AtscriptDbReadable<any>,
  filter: FilterExpr | undefined,
  controls: Record<string, unknown>,
  applied: FilterExpr | undefined,
): void;
```

Throws `400` `INVALID_QUERY` on `$search` when moost-db's `applySearchFallback` returned the filter unapplied (`applied === filter`) on a table that cannot search; moost-db would answer every row unsearched.

```ts
protected override applySearchFallback(filter: FilterExpr | undefined, controls: Record<string, unknown>) {
  const applied = super.applySearchFallback(filter, controls);
  refuseUnappliedSearch(this.readable, filter, controls, applied);
  return applied;
}
```

### `allowedCrud`

```ts
function allowedCrud(crud: TCrudPermissions, readable: AtscriptDbReadable<any>): TCrudPermissions;
```

`crud` without the writes the entity set does not allow (`insert`; `update` and `replace`; `remove`), by the adapter's [`allowedWrites`](./db-odata#odataadapter). Return it from `buildCrud` of a write controller, so `/meta` offers only what the set takes.

```ts
protected override buildCrud() {
  return allowedCrud(super.buildCrud(), this.readable);
}
```

## Functions: value help

### `valueHelpControllers`

```ts
function valueHelpControllers(space: ODataSpace, options: ValueHelpControllerOptions): Function[];
```

The read-only controllers of the value-help targets of a live space, made from its live types. Call it after `await space.connect()` and before `app.init()`, and register what it returns. See [Value-help Controllers](/guide/value-help-controllers).

- **Without `own`**: every set of the service's value-help services. **With `own`**: every `@ui.valueHelp` target of the types those controllers serve (in the service or in a value-help service), except the sets they serve (a controller of a `@db.view.writable` view serves its entity set).
- **Each** is `class extends base {}`, named `<EntitySet>ValueHelpController`, bound with moost-db's `@ReadableController` at `<prefix>/<service>/<EntitySet>` or `<prefix>/<service>/<value-help service>/<EntitySet>`. It refuses `$with` and relational filters with `400` `INVALID_QUERY` and has no write routes.
- **Its reads are the space's**, as the technical user: guard the routes through `base` or a global interceptor.
- **A set with a route segment outside `[A-Za-z0-9_.~-]`** gets no route, with a console warning.

It throws:

- before the space is connected, and for a space over an engine at hand (`createODataSpace({ service })`);
- for a `base` that is no `ODataReadableController`, or misses `@Inherit()` between the two;
- for a route made twice for the space: a second call with the same prefix and a base of another name, or references that differ only by `.` / `..` segments.

A call made again with a base of the same name makes its routes again, as a dev server's reload does. Bases are told apart by name (a class without a name only as itself), so give the classes a factory makes distinct names.

Two spaces with one service name and one prefix make the same routes, which it cannot see. Create the adapter with `new MoostHttp({ router: { disableDuplicatePath: true } })`, so that `app.init()` refuses any duplicate path: Moost's router would keep both handlers and answer with the second what the first one's guard refuses.

```ts
import { valueHelpControllers } from "@atscript/moost-odata";

await space.connect();
const own = [OrderSetController];
app.registerControllers(
  ...own,
  ...valueHelpControllers(space, { prefix: "api/vh", base: SalesValueHelp, own }),
);
await app.init();
```

## Functions: credentials

A Moost server authenticates and authorizes its own users (with [Aooth](https://aooth.moost.org), or any Moost auth). Its connection to the OData service is an integration with credentials the server is given, a technical user: the service never sees the end users, and the server never passes on the incoming request's `Authorization` header or cookies.

Each strategy is an [`ODataAuth`](#odataauth): an `init` function for [`createODataSpace`](./db-odata#createodataspace), called once per table operation, in the HTTP request it runs for, and by `space.connect()` for the `$metadata` read. See [Credentials and sessions](/guide/credentials-sessions#strategies).

### `basicAuth`

```ts
function basicAuth(options: { user: string; password: string }): ODataAuth;
```

HTTP Basic authentication of a technical user. Throws for an empty user name and for one that contains `:`.

```ts
const space = createODataSpace({
  // … baseUrl, query, model, types
  init: basicAuth({ user: process.env.ODATA_USER!, password: process.env.ODATA_PASSWORD! }),
});
```

### `bearerAuth`

```ts
function bearerAuth(
  token: string | ((request: IncomingRequest) => string | Promise<string>),
): ODataAuth;
```

Bearer authentication of a technical user: a token, or a function asked for one at every table operation. The function caches and refreshes a token that expires (an OAuth client-credentials token, for example); it runs in the request it is asked for and receives it. Throws when there is no token to send.

```ts
const auth = bearerAuth(() => tokens.current()); // tokens: your client-credentials cache
```

### `staticHeaders`

```ts
function staticHeaders(headers: Record<string, string>): ODataAuth;
```

Headers sent with every call: a credential the server was given in a header of its own, such as an API key (`staticHeaders({ "x-api-key": key })`).

### `callTimeout`

```ts
function callTimeout(ms: number): ODataAuth;
```

Limits every table operation to `ms` milliseconds, all its OData requests together. A call that takes longer fails as a timeout, answered `504` `STORE_TIMEOUT`. Throws for a limit that is not a positive number.

### `combineAuth`

```ts
function combineAuth(...strategies: ODataAuth[]): ODataAuth;
```

One strategy out of several, each asked for the current request and the answers merged in the order given: a later header replaces an earlier one of the same name (in any case), a later session replaces an earlier one, and the call aborts when any signal fires.

```ts
const space = createODataSpace({
  // … baseUrl, query, model, types
  init: combineAuth(basicAuth({ user, password }), callTimeout(15_000)),
});
```

### `currentIncomingRequest`

```ts
function currentIncomingRequest(): IncomingRequest;
```

The HTTP request of the current event, read with Wooks' `useHeaders` and `useCookies` on the event context Wooks keeps in `AsyncLocalStorage`, so overlapping requests never see each other's. Read it in a credentials function of your own, for example to pick the token the server obtained for a tenant. Outside an HTTP event (a job, a script, application start) `headers` is empty and `event` is `undefined`.

## Constants

The session constants `DEFAULT_SESSION_TTL` and `DEFAULT_MAX_SESSIONS` are exported by [`@atscript/db-odata`](./db-odata#default-session-ttl).

## Types

### `ODataOperationOptions`

```ts
interface ODataOperationOptions {
  /** An operation on rows: how several rows are sent. */
  grouping?: ODataOperationGrouping; // "isolated" | "changeSet"
}
```

The options of [`ODataOperation`](#odataoperation). The generated bases write the build's grouping (the `InvocationGrouping` of the `UI.DataFieldForAction` naming the operation, else `isolated`, Fiori's default) on every operation called on rows: several rows go out as one `$batch`, each row in a changeset of its own (`isolated`: the rows that ran stay applied when others fail) or all in one (`changeSet`: applied all or none). An override in your subclass sets another; a live change of it is neither refused nor followed. See [Several rows](/guide/operations-rows).

### `ODataOperationInput`

```ts
interface ODataOperationInput {
  rows?: readonly object[];
  ids?: readonly object[];
  params?: object;
  extra?: ODataExtraParams;
}
```

What [`runOperation`](#runoperation) of the set bases takes; the operations base takes `params` and `extra`. See the table there.

### `ValueHelpControllerOptions`

```ts
interface ValueHelpControllerOptions {
  /** The route prefix of every value-help route: `api/vh`. */
  prefix: string;
  /** The class every controller extends. Default `ODataReadableController`. */
  base?: typeof ODataReadableController<any>;
  /** The application's own controller classes. */
  own?: readonly Function[];
}
```

The options of [`valueHelpControllers`](#valuehelpcontrollers). `base` is `ODataReadableController` or a subclass of it, each class between them marked `@Inherit()`: where the guards (`@Authenticate`, `@ArbacResource`, interceptors) and hooks of every value-help route go. `own` lists every controller of the space you register: the helper then serves only the value-help targets of their types, and no set one of them serves.

### `ODataAuth`

```ts
type ODataAuth = () => ODataCallInit | undefined | Promise<ODataCallInit | undefined>;
```

A credentials strategy: what the `init` option of `createODataSpace` takes, called once per table operation, in the HTTP request it is made for. It returns the credentials the server was given for the service, and may add a time limit (`callTimeout`). A function of your own is one too; `currentIncomingRequest()` gives it the request. An error it throws reaches your code unchanged; over HTTP the client gets a `500` without its text. Throw an `HttpError` to choose the answer.

### `IncomingRequest`

```ts
interface IncomingRequest {
  /** The request headers, names in lower case. */
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  /** The event context of the request, for composables that take one. */
  readonly event: EventContext | undefined;
  /** One header as a single string; name in any case. */
  header(name: string): string | undefined;
  /** One cookie, as Wooks' useCookies reads it: case-sensitive name, split at "; ", "" → undefined. */
  cookie(name: string): string | undefined;
}
```

What [`currentIncomingRequest`](#currentincomingrequest) answers, and what a `bearerAuth` function receives.
