<p align="center">
  <img src="https://odata.atscript.dev/logo.svg" alt="Atscript" width="120" />
</p>

<h1 align="center">@atscript/moost-odata</h1>

<p align="center">
  Moost integration for serving OData services as Atscript DB controllers.
</p>

<p align="center">
  Part of Atscript OData. Works with SAP S/4HANA®, SAP Gateway and SAP RAP services, and with any standard OData v2/v4 service.
</p>

<p align="center">
  <a href="https://odata.atscript.dev">Documentation</a>
</p>

---

> Preview release (0.0.x) — APIs may still change between releases. The controllers serve queries, pages, single entities,
> `/meta` and, where the service allows them, single-entity writes, with conflict detection when
> the client sends back the row's version token (see [Writes](#writes)), and the service's
> operations through generated bases (see [Operations](#operations)).

A Moost server re-serves an OData v2 / v4 service through the REST controllers of
[`@atscript/moost-db`](https://db.atscript.dev), so a browser sees a plain atscript-db backend.
[`@atscript/db-odata`](https://www.npmjs.com/package/@atscript/db-odata) is the database adapter. You declare the controllers yourself,
one per entity set, exactly as with any moost-db controller; this package gives you:

- **base classes** for those controllers, `ODataReadableController` and `ODataTableController`, which
  offer only what the entity set can do and answer a set gone live `404`;
- **operations**: function imports and actions as moost-db db actions of generated bases you
  extend, and unbound ones as POST routes of a generated operations base (`ODataOperation`,
  `ODataOperationsController`);
- **value-help controllers**, `valueHelpControllers`: the read-only controllers of the sets your
  value helps target, made from the live types, so every field gets its picker;
- **credentials strategies** for the space's `init`: the credentials the server was given for the
  service (a technical user), a time limit.

Typed at build time, live at runtime: the controllers are declared over the generated types, and
`space.connect()` reads the live `$metadata` before the app starts.

## Installation

```bash
pnpm add @atscript/moost-odata @atscript/db-odata @atscript/odata \
  @atscript/moost-db @atscript/db @atscript/core @atscript/typescript @uniqu/core \
  moost @moostjs/event-http @wooksjs/event-core @wooksjs/event-http @wooksjs/http-body
```

Needs `@atscript/db` and `@atscript/moost-db` 0.1.262 or newer, `@atscript/typescript` 0.2.63 or
newer, `@uniqu/core` 0.6.2 or newer, Moost 0.7.38 or newer and Wooks 0.8.30 or newer.

The models come from the generator of `@atscript/odata`: see the
[installation guide](https://odata.atscript.dev/guide/installation). Every export is documented in the
[API reference](https://odata.atscript.dev/api/moost-odata).

## Quick start

```ts
// src/server/main.ts
import { createODataSpace } from "@atscript/db-odata";
import { ReadableController, TableController, provideDbSpace } from "@atscript/moost-db";
import { ODataReadableController, ODataTableController, basicAuth } from "@atscript/moost-odata";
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
// The generated types carry `@db.space 'sales'`: register the space under that name.
provideDbSpace(space, "sales");

@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends ODataTableController<typeof sales.Order> {}

@ReadableController(sales.Customer, "api/sales/CustomerSet")
export class CustomerSetController extends ODataReadableController<typeof sales.Customer> {}

await space.connect(); // the live $metadata, before app.init()

const app = new Moost();
// disableDuplicatePath: app.init() refuses a path registered twice instead of keeping both
const http = app.adapter(new MoostHttp({ router: { disableDuplicatePath: true } }));
app.registerControllers(OrderSetController, CustomerSetController);
await app.init();
await http.listen(3000);
```

`space.connect()` reads the live `$metadata` (its value-help documents included) with the space's
own `init`, and makes the generated classes the live declarations. Call it once before
`app.init()`: Moost creates the controllers there, and they read the tables' structure. A
`$metadata` that cannot be read rejects `connect()`, and the server does not start. What the live
service changed against the saved one is warned once through the space's `logger`. See
[Live metadata](https://odata.atscript.dev/guide/live-metadata).

Each entity set is now served with the endpoints of moost-db, the writes only where the controller
extends `ODataTableController`:

```
GET    /api/sales/OrderSet/query?CustomerId=C1&$sort=-OrderDate&$limit=20
GET    /api/sales/OrderSet/pages?$page=2&$size=50
GET    /api/sales/OrderSet/one/4500000001
GET    /api/sales/OrderSet/meta
POST   /api/sales/OrderSet
PATCH  /api/sales/OrderSet
PUT    /api/sales/OrderSet
DELETE /api/sales/OrderSet/4500000001
```

and with [`@atscript/db-client`](https://db.atscript.dev):

```ts
const orders = new Client("/api/sales/OrderSet");
await orders.pages({ filter: { CustomerId: "C1" }, controls: { $with: [{ name: "Items" }] } });
```

## Controllers

Declare one controller per entity set you serve, with moost-db's decorators, extending one of
these classes:

| Class                     | Endpoints                                      | For an entity set the service        |
| ------------------------- | ---------------------------------------------- | ------------------------------------ |
| `ODataReadableController` | `/query`, `/pages`, `/one`, `/meta`            | lets you read (any)                  |
| `ODataTableController`    | the same, and `POST`, `PUT`, `PATCH`, `DELETE` | lets you create, change or delete in |

Both are moost-db's controllers (`AsDbReadableController`, `AsDbController`) with these
additions:

- **`$search`** on an entity set the service cannot search is refused with `400`. moost-db itself
  ignores such a term and answers the rows unsearched; a type whose fields carry
  `@db.column.searchable` keeps moost-db's substring search over those fields.
- **Only the writes the set allows** (`ODataTableController`): `/meta` lists in `crud` the writes the
  entity set allows (insertable, updatable, deletable), so atscript-ui shows no button for the
  others. Another write is refused before any request with moost-db's `400` `NOT_SUPPORTED`, naming
  why. A set that takes no write at all (not insertable, updatable or deletable; reached only
  through a navigation; the parameters of a parameterized view) is served the same way: reads
  work, every write answers `400`. An `ODataReadableController` has no write routes:
  a write answers `404`.
- **A set the live service no longer has**: the server still starts, and every endpoint of its
  controller, `/meta` included, answers moost-db's `404` `NOT_FOUND`, from `prepareRequest` (an
  override of it calls `await super.prepareRequest(ctx)` first). The start warning names it.

Failures of the service need neither class: the adapter throws atscript-db's store-failure codes,
which every moost-db controller answers itself (see [Errors](#errors)). A controller of moost-db's
own classes, or an ARBAC controller of Aooth, over an OData table answers them alike; it goes
without the three additions above (`$search` is answered unsearched, `crud` lists writes the set
refuses, a set gone live answers `500`) unless its base adds them with three exported helpers:

```ts
import type { FilterExpr } from "@atscript/db";
import type { TDbRequestContext } from "@atscript/moost-db";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { AsArbacDbController } from "@aooth/arbac-moost";
import { allowedCrud, refuseGoneEntitySet, refuseUnappliedSearch } from "@atscript/moost-odata";
import { Inherit } from "moost";

@Inherit()
export class SalesArbacTable<T extends TAtscriptAnnotatedType> extends AsArbacDbController<T> {
  protected override async prepareRequest(ctx: TDbRequestContext) {
    refuseGoneEntitySet(this.readable); // 404 for a set gone live
    await super.prepareRequest(ctx);
  }
  protected override applySearchFallback(
    filter: FilterExpr | undefined,
    controls: Record<string, unknown>,
  ) {
    const applied = super.applySearchFallback(filter, controls);
    refuseUnappliedSearch(this.readable, filter, controls, applied); // 400 on $search
    return applied;
  }
  protected override buildCrud() {
    return allowedCrud(super.buildCrud(), this.readable); // only the writes the set allows
  }
}
```

- **A set the live service no longer lets you write to**: the server starts, `/meta` drops the
  refused writes from `crud`, and a refused write answers `400` `NOT_SUPPORTED`. The start warning
  names it.

### Rows that belong to an owner

When one field of every row says whose it is, name it with `@db.table.ownedBy` in an `annotate`
block, and say in the controller whose rows a request is for:

```atscript
@db.table.ownedBy 'SalesOrg'
annotate Order {
    @db.column.collate 'binary'   // your word: the service compares it exactly
    SalesOrg
}
```

```ts
@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends ODataTableController<typeof sales.Order> {
  protected override rowOwner() {
    return currentSalesOrg();
  }
}
```

Reads, writes, related rows and operations on rows then stay with that owner. Before you use it,
see [how to check your service](https://odata.atscript.dev/guide/own-rules#exact-owner) and
[what it cannot see](https://odata.atscript.dev/guide/own-rules#row-owner-limits). For any other
rule, write a base class:

### Your own base class

Hooks shared by the entity sets of a service go into a class of your own between yours and ours.
Moost hands routes and constructor injection down only through classes marked `@Inherit()`, so
mark it:

```ts
import type { FilterExpr, TDbWriteAction } from "@atscript/db";
import { notFoundError, type TDbWriteGuardContext } from "@atscript/moost-db";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { Inherit } from "moost";

@Inherit()
export class SalesTable<T extends TAtscriptAnnotatedType> extends ODataTableController<T> {
  protected override transformFilter(filter: FilterExpr): FilterExpr {
    return { $and: [filter, { SalesOrg: currentSalesOrg() }] };
  }
  protected override onWrite(action: TDbWriteAction, data: unknown): unknown {
    const stamp = (row: object) => ({ ...row, SalesOrg: currentSalesOrg() });
    return Array.isArray(data) ? data.map(stamp) : stamp(data as object);
  }
  protected override async guardWrite(ctx: TDbWriteGuardContext<any>) {
    if (ctx.action === "insert" || ctx.action === "insertMany") return;
    // A row without its key has no filter: the table refuses it.
    const rows = ctx.rows.map((_, i) => ctx.filterFor(i)).filter((filter) => filter !== null);
    if (rows.length === 0) return;
    const filter = this.transformFilter({ $or: rows });
    const inScope = await this.table.findMany({ filter, controls: {} } as never);
    if (inScope.length < rows.length) throw notFoundError();
  }
}

@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends SalesTable<typeof sales.Order> {}
```

Give the read-only sets an `ODataReadableController` subclass with the same read hooks.

`transformFilter` scopes the controller's own rows in reads, deletes and actions. Updates and
replaces it does not reach: `guardWrite` answers one of a row outside the scope with `404`, before
anything is sent (`onWrite` alone would stamp the row into the caller's scope).

`transformFilter` does not reach the related rows `$with` reads either. Scope a
relation in `validateControls`, as moost-db documents it, by conjoining the scope into the
`$with` entry. For a to-many relation the scope goes to the service with the expansion
(`Items($filter=SalesOrg eq '1000')`); on OData v2, which has no filter in an expansion, such a
request is refused with `400` `NOT_SUPPORTED`, never answered unscoped. For a to-one relation the
related entity set is asked, after the read, which of the related rows are in the scope; the
others are `null`.

```ts
protected override validateControls(controls: Record<string, unknown>, type: TDbControlsType) {
  const error = super.validateControls(controls, type);
  if (error) return error;
  scopeRelations(controls.$with);
  return undefined;
}
```

```ts
/** Adds the scope to every relation of $with, and to the relations inside it. */
function scopeRelations(relations: unknown): void {
  for (const relation of (relations ?? []) as WithRelation[]) {
    const scope = { SalesOrg: currentSalesOrg() };
    relation.filter = relation.filter ? { $and: [scope, relation.filter] } : scope;
    scopeRelations(relation.controls?.$with);
  }
}
```

Relations nest (`$with=Items($with=Product)`, or dotted, `$with=Items.Product`, which reaches the
hook nested in the same way): scope every level, or the inner rows come unscoped.

An authorization layer (resources, scopes and actions), custom endpoints, actions and the other
hooks of moost-db (`guardWrite`, `applyMetaOverlay`, …) sit on these classes as on any moost-db
controller. `prepareRequest` too, but the bases implement it (the gone-set check): an override
calls `await super.prepareRequest(ctx)` first. `returnRepresentation()` is one of them: moost-db answers an insert
with the stored row (db-client's `insert(row, { returning: true })`) only where the controller
returns `true` from it.

### Value help

atscript-ui finds the target of a foreign key or of a `@ui.valueHelp` binding through the
`db.http.path` of the target type. moost-db sets it when the application initializes: to the URL
of the controller serving the type, the application's `globalPrefix` included, provided exactly one
controller serves the type at a path without parameters. `/meta` carries the URL in every
reference to the type.

So **a value help appears when its target entity set has a controller**. A reference to an entity
set no controller serves gets no URL, and atscript-ui offers no value help for the field; nothing
warns about it.

The value-help annotations the generator writes from the service's value lists (`@ui.valueHelp`
with its filter, `.fill`, `.column`, `@ui.type 'select'`, `@ui.valueLabel`; see `@atscript/odata`)
are served in `/meta` as they are: a picker in a form narrows by the form's values and fills
the fields the value list returns.

#### `valueHelpControllers`

`valueHelpControllers(space, { prefix, base?, own? })` declares the controllers of the value-help
targets from the live types. Call it after `await space.connect()` and before `app.init()`:

```ts
import { ArbacResource } from "@aooth/arbac-moost";
import { TableController } from "@atscript/moost-db";
import {
  ODataReadableController,
  ODataTableController,
  valueHelpControllers,
} from "@atscript/moost-odata";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { Inherit } from "moost";

@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends ODataTableController<typeof sales.Order> {}

@Inherit() // required: Moost passes routes down only through classes marked @Inherit()
@ArbacResource("sales.valueHelp") // your guard (Aooth here): one grant for every value-help route
export class SalesValueHelp<T extends TAtscriptAnnotatedType> extends ODataReadableController<T> {}

await space.connect();
const own = [OrderSetController];
app.registerControllers(
  ...own,
  ...valueHelpControllers(space, { prefix: "api/vh", base: SalesValueHelp, own }),
);
await app.init();
```

- **Which sets.** Without `own`: every set of the service's value-help services (OData v4
  `Common.ValueListReferences`, SAP RAP). With `own` (your controller classes): every
  `@ui.valueHelp` target of the types they serve, in the service or in a value-help service,
  except the sets they serve already. A value-help set only the live service has (a reference
  the build could not read, as with a `$metadata` saved from a browser) is served too.
- **Routes.** `<prefix>/<service>/<EntitySet>` for a set of the service,
  `<prefix>/<service>/<value-help service>/<EntitySet>` (the reference path without `..`) for a
  value-help set: `/api/vh/sales/srvd_f4/sap/zdemo_country_vh/0001/ZDEMO_COUNTRY_VH`. moost-db
  publishes each as the target's `db.http.path`; the parent's `/meta` carries it.
- **Read-only.** Each controller is `class extends base {}` (`base` defaults to
  `ODataReadableController`; a class of your own needs `@Inherit()`, which the helper checks), with
  no write routes; `$with` and relational filters answer `400` `INVALID_QUERY`.
- **Who may read them.** The reads are the space's, as its technical user: the service never sees
  the end user. Your guards on `base` and your global interceptors are the only check per user;
  without either, these routes are open to anyone who reaches the server, with every row and field
  the technical user may read (with `own`, a set of the service is served whole). With Aooth, put
  `@ArbacResource` on `base` (the class name, the fallback, repeats across services); ARBAC row
  and field scopes do not apply.
- **One route per path.** The helper throws for a route made twice for the space (a second call
  with the same prefix and a base of another name, or references that differ only by `.` / `..`
  segments): Moost's router keeps a second handler on one path without a word and runs it when
  the first one throws, so the twin would answer what the first one's guard refuses. A call made
  again with a base of the same name makes its routes again, as a dev server's reload does
  (`@moostjs/vite` runs the entry again over the space it kept). Bases are told apart by name (a
  class without a name only as itself), so give the classes a factory makes distinct names;
  `disableDuplicatePath` is the guard that refuses duplicates at `app.init()`. Two spaces with one
  service name and one prefix make the same routes, which the helper cannot see: a guard bypass
  and reads across spaces. Give each space its own name, and create the adapter with
  `new MoostHttp({ router: { disableDuplicatePath: true } })`, which makes `app.init()` refuse any
  duplicate path.
- **Limits.** Only direct `@ui.valueHelp` targets of the `own` types, no `@db.rel.FK` target
  (declare those); a target is matched by identity with the live types, so one you point at an
  `annotate … as` copy gets no route (declare the copy's controller and pass it in `own`); pass
  every controller of the space in `own`, or a set gets two routes and moost-db publishes none;
  sets are fixed at start (restart for a new reference); a set with a route segment outside
  `[A-Za-z0-9_.~-]` is skipped with a console warning.

A controller you declare by hand serves its target as well, at a path of your own; pass it in
`own` and the helper leaves its set alone. In `own`, a controller counts by the binding of
moost-db's `@TableController` / `@ReadableController`, whatever class it extends (moost-db's own
`AsDbReadableController` included); a value-help controller of moost-db's own
(`AsValueHelpController`, `AsJsonValueHelpController`) has no such binding and is not seen. A
target several controllers serve is moost-db's case: it warns itself, and the remedy is its
`canonical: true`.

#### Value-help services (OData v4, SAP RAP)

On SAP RAP v4 a value list lives in a separate value-help service (`Common.ValueListReferences`).
With the documents of those services given to the generator (saved by `atscript-odata fetch`, or
named in `valueHelps`; see `@atscript/odata`), the generated file holds an interface per
value-help entity set a binding targets, marked `@odata.valueHelpService`; at runtime the space
reads them live. Its table comes from the same space, and reads the set at the value-help
service's root with the space's credentials and session. `valueHelpControllers` serves each; one
declared by hand works as any target:

```ts
@ReadableController(sales.CountryVH, "api/sales/vh/CountryVH")
export class CountryVHController extends ODataReadableController<typeof sales.CountryVH> {}
```

A value-help set named like a set of the service itself (both have a `Country` set, say) gets an
interface with a suffix (`CountryType_2`) and the same `@db.table 'Country'`: declare its
controller with an explicit path, as above, so the two do not claim one route.

With `atscript-odata fetch` (see `@atscript/odata`) the value-help documents are saved with a manifest
the generator reads by itself; `valueHelps` is needed only for documents saved by hand.

## Credentials

A Moost server authenticates and authorizes its own users, with [Aooth](https://aooth.moost.org) or any
Moost auth. Its connection to the OData service is an integration with a technical user: the
service never sees the end users, and the server never passes on the incoming request's
`Authorization` header or cookies.

The space's `init` answers the credentials of every call; it is called once per table operation,
in the HTTP request it runs for. Build it from these strategies (each an `ODataAuth`):

| Strategy                         | Sends                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------ |
| `basicAuth({ user, password })`  | `Authorization: Basic …` of a technical user                                         |
| `bearerAuth(token)`              | `Authorization: Bearer …` of a technical token                                       |
| `bearerAuth((request) => token)` | a token the function gives at every table operation (cache and refresh it there)     |
| `staticHeaders({ … })`           | fixed headers: a credential in a header of its own, such as an API key               |
| `callTimeout(ms)`                | an abort signal limiting one table operation, all its requests together (`504`)      |
| `combineAuth(a, b, …)`           | all of them merged in order; a later header replaces an earlier one of the same name |
| a function of your own           | whatever `{ headers, signal, … }` it returns                                         |

```ts
import { bearerAuth, callTimeout, combineAuth } from "@atscript/moost-odata";

// An OAuth client-credentials token that expires: `tokens` is yours, and refreshes it.
const init = combineAuth(
  bearerAuth(() => tokens.current()),
  callTimeout(15_000),
);
```

The function of `bearerAuth`, and a function of your own, runs in the request it is asked for:
`currentIncomingRequest()` gives it the request's headers and cookies (a tenant, to pick the token
the server obtained for it), and Wooks composables work there too. Outside an HTTP request (a job,
a script, the start) there is no request. An error a strategy throws reaches the caller unchanged;
throw an `HttpError` to choose the answer.

## Sessions

The space keeps the sessions with the service itself, one per credential the calls send: the
service's cookies and the CSRF token a write needs. With one technical user it is simply one
session; a rotating token starts a new one; two credentials never share a session or a CSRF token.
Calls without credentials stay stateless.

```ts
const space = createODataSpace({ /* … */ init, sessions: { ttl: 20 * 60_000, max: 100 } });
```

`sessions` takes `ttl` (milliseconds a session is kept after its last use, default 30 minutes)
and `max` (the most kept, default 1000), or `false` for none. Keep `ttl` at or below the idle
timeout of the service's own sessions. A dropped session is no error: the next call starts a new
one. Without a session (no credentials, or `sessions: false`) a write to an SAP service is refused,
answered `502` `STORE_FAILED`, the remedy in the server's log. See
[Credentials and sessions](https://odata.atscript.dev/guide/credentials-sessions).

## Errors

The adapter reports a failure of the service as one of atscript-db's store-failure codes (since
atscript-db 0.1.197), which moost-db answers itself, on any controller over the space, in its
envelope (`{ message, statusCode, code, errors }`, the code also on the one entry):

| The service                                                                                                                                                       | Answer | `code`            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ----------------- |
| `5xx` but `501` and `504`, no answer, `401` / `403` (the server's credentials), an HTML login page, a redirected write, a write without a session, another status | `502`  | `STORE_FAILED`    |
| timed out, or the call was aborted (`callTimeout`); `504`                                                                                                         | `504`  | `STORE_TIMEOUT`   |
| `429`                                                                                                                                                             | `429`  | `STORE_THROTTLED` |

- Refused credentials are always the server's fault: the server calls the service with
  credentials it was given, and the caller can do nothing about them.
- A `429` sends `Retry-After` when the service named a wait (in seconds; an HTTP date becomes
  seconds), also as `params.retryAfter` on the entry.
- The message is generic, rendered by `code` by the application's translator (`setTranslator` of
  Moost) when there is one. What the service said is not in the body: its texts can name internal
  objects, hosts and users.
- moost-db logs every `5xx` it answers (topic `moost-db`) with the service's error as the cause:
  its status, code, message, the URL called, and for a write without a session the remedy.

A `400` and a `409` of the service are not among these failures, and their messages do reach the
caller: moost-db answers them `400` `INVALID_QUERY` and `409` `CONFLICT`. That is deliberate: they
are the service's answer to what the caller sent, worded for the caller, and they explain a rejected
filter value or a rejected write. The service's leading message is the answer's `message`;
`errors` lists its messages by the field their target names (the leading one only when it names a
field), the same on v2 and v4 and in the browser client. A service that puts internals into these
texts needs an interceptor of your own in front.

What moost-db answers itself, for the other errors of `@atscript/db-odata`: an operation the adapter
refuses (a write the entity set does not allow, which `/meta` of an `ODataTableController` leaves out
of `crud`; a write by filter, `$inc` / `$mul`, a grouped read the entity
set cannot answer; on OData v2 a filter or sort of a relation) `400` `NOT_SUPPORTED`, the adapter's
message saying why, with one entry coded `NOT_SUPPORTED` (the browser client answers a write the
set does not allow with the same body); a write without the version token whose entity changed
between the adapter's ETag read and the write on each of three attempts `503`
`SERIALIZATION_FAILURE`; a query the service cannot run `400`; a missing entity `404`.

## Writes

The write endpoints are moost-db's, over the writes of [`@atscript/db-odata`](https://odata.atscript.dev/guide/writes):

| Request                                   | OData                                    | Answer                                 |
| ----------------------------------------- | ---------------------------------------- | -------------------------------------- |
| `POST /<Set>` with an object              | `POST <Set>`                             | `{ insertedId }`, the service's key    |
| `POST /<Set>` with an array               | one `POST` per row, no rollback          | `{ insertedCount, insertedIds }`       |
| `PATCH /<Set>` with the key and changes   | `MERGE` (v2) / `PATCH` (v4) `<Set>(key)` | `{ matchedCount, modifiedCount }`      |
| `PUT /<Set>` with the whole entity        | `PUT <Set>(key)`                         | `{ matchedCount, modifiedCount }`      |
| `DELETE /<Set>/<id>`, `DELETE /<Set>?k=v` | `DELETE <Set>(key)`                      | `{ deletedCount }`; `404` when missing |

- **Version tokens.** A row of an entity set with optimistic concurrency carries its ETag as
  `__etag`, with a `$select` too unless that leaves it out, and `/meta` names it `versionColumn`.
  A `PATCH` or `PUT` that sends it back (the row as read, or `$cas: { __etag }`; db-client lifts it) is a real conditional write: the
  ETag goes out as `If-Match`, and a change made since the read answers moost-db's `409` with `code:
  "VERSION_MISMATCH"` and the current token in `currentVersion` (`404` when the entity is gone).
- **Last write wins without it.** A `PATCH` or `PUT` without the token, and every `DELETE`,
  overwrites whatever changed since the caller read the entity, without a conflict. Where the
  service requires `If-Match`, the adapter reads the current ETag right before the write: that
  satisfies the service's If-Match requirement, nothing more. A change in the moment between that
  read and the write has both repeated, three attempts in all, then `503` `SERIALIZATION_FAILURE`.
  A set that declares no version token gets no read and no repeat: a `412` or `428` to its write
  is `502` `STORE_FAILED`, entry code `PRECONDITION_REQUIRED`. An atscript-ui edit form (0.1.190
  and later) sends the token of the row it loaded, so its save detects conflicts.
- **Sessions.** A write needs the session the space keeps for its credentials
  ([Sessions](#sessions)).
- **404 or 400.** An `ODataReadableController` has no write routes: its writes answer `404`. A
  `ODataTableController` answers `400` `NOT_SUPPORTED` for a write the set does
  not allow (a `DELETE` where only creates and updates are allowed; `/meta` does not offer it) and
  for what OData cannot express ([Errors](#errors)).
- **Keys and values the service fills in.** A scalar the service computes (`Core.Computed`,
  `StoreGeneratedPattern`, v2 `sap:creatable` and `sap:updatable` false) carries
  `@db.default.store`: neither db-client, the server's validation nor an atscript-ui create form
  demands it, it is never sent, and a computed key comes back in `insertedId` from the service's
  answer. A GUID that is filled in only when left out (`Core.ComputedDefaultValue`, SAP CAP's
  `cuid`) carries `@db.default.uuid`: the table layer generates one and sends it, as it sends one
  given. A number an SAP service declares `Nullable="false"` (not a key, a foreign key, a
  computed or a `Mandatory` property, nor one the entity set requires on create) carries
  `@db.default.store` and stays writable: a create may leave it out, and SAP stores 0. A key no
  create sets (a lone v2 `sap:creatable="false"`) is a computed key.
- **Set on create only, never set on create.** `Core.Immutable` or a lone v2
  `sap:updatable="false"` becomes `@db.writable.create`, a lone v2 `sap:creatable="false"`
  `@db.writable.update`, with `@db.default.store` on a scalar that is never null: the service fills
  it, so no create demands it
  ([What the service maintains](https://odata.atscript.dev/guide/maintained-fields)).
  Atscript DB drops such a property from a write that may not set it (an atscript-ui form never
  sends it there), and a replace need not carry a create-only one. Create
  the space with `unwritable: "reject"` to answer such a write `400` `FIELD_NOT_WRITABLE`
  instead.
- **An array `POST`** goes out as one `$batch`, each row in a changeset of its own: not atomic,
  the rows after a refused one still run. When rows are refused it answers the first refused row's
  status and code, every refused row's entries at that row (`[1].City`) and an `INSERTED` entry
  (`params.insertedId`) for each row created. An array `PATCH` or `PUT` stops at the first refused
  row, and its error names no row yet.
- **Partial array operators** (`$insert`, `$upsert`, `$update`, `$remove`) are applied by the
  table layer: it reads the entity and writes the whole array back, last-write-wins.
- **Draft-enabled sets** take their writes on OData v4 and v2: the service's draft steps run inside each
  save, and someone else's draft or lock answers `409` `CONFLICT`
  ([Draft-enabled Sets](https://odata.atscript.dev/guide/drafts)).
- **Not possible:** writes by filter, `$inc` / `$mul`, deep insert (the table layer writes nested
  rows one by one), long-lived drafts.

## Operations

Ask the OData plugin for the controllers module (`controllers: true`, or `{ writable: [...] }`): it
writes a base per entity set with operations bound to its type, each operation a moost-db db
action (`@DbAction` with its label and availability gate, `@InputForm` of its `<Name>Params` type,
`@DbActionRows`, and `@ODataOperation` with its handle), and the service's operations base, one
POST route per unbound operation. Extend them; never edit the generated file:

```ts
import { TableController } from "@atscript/moost-db";
import { Controller, Inherit } from "moost";
import * as sales from "./odata/sales.as";
import { OrderSetBase, SalesOperationsBase } from "./odata/sales.controllers.gen";

@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends OrderSetBase {}

@Inherit()
@Controller("api/sales/ops")
export class SalesOperations extends SalesOperationsBase {}
```

Several rows go out as one `$batch`, by the operation's grouping, which the generated base writes
from the metadata (an override sets another): `isolated`, each row in a changeset of its own (the
default, as in Fiori Elements), or `changeSet`, all or none. A run answers moost-db's action target
summary (`matched`, `processed`, the gate's `skipped`, `failed` with each row's `status` and `code`)
with one `value` per row; every row failed is the first row's error with every row's entries at
`[i]`, a refused `changeSet` run its one error, nothing applied. Every generated action on rows
takes moost-db's `queryTarget` (atscript-ui's "all matching rows", at most 50). Where the call
writes, it sends the version token the row load read right before it as `If-Match`; a `412` (the
row changed in between) answers `409` `VERSION_MISMATCH` with the current token. A function, and
any call on the collection, sends `If-Match: *` on a set with a version token (SAP CAP refuses a
bound call without one); a `412` to it means the row is gone, `404` `NOT_FOUND`. An operation
the live service no longer has answers `404`, one it changed so that the build no longer fits
`500`, after your guards and before any call, and both are left out of `/meta`. If you override
`prepareRequest`, call `await super.prepareRequest(ctx)` first. See
[Operations](https://odata.atscript.dev/guide/operations).

## What a client sees today

- **Writes**: see [Writes](#writes).
- **Aggregation**: `/query` with `$groupBy` (db-client's `aggregate()`) is one OData v4 `$apply`
  request on an entity set that declares `Aggregation.ApplySupported`, through moost-db's own
  aggregate path; `/meta.aggregateFns` lists the functions. See the aggregation section of
  `@atscript/db-odata`.
- **`/meta`** lists more reads than an entity set can do: every query control of moost-db in
  `crud`, `groupable` on fields of a set that cannot aggregate, and no mark for an entity set that
  cannot count or declares a mandatory filter (reads are sent without one; a service that needs
  it answers `400` with its message). `filterOps` lists the operators the service allows on each
  field, none on a field it cannot filter by. A request for what the service cannot do is refused
  with `400`. The writes in `crud` are exactly those the set allows.
- **`/pages` without `$sort`** is ordered by the key, and refused on an entity set whose key the
  service cannot sort by.

## Testing

Wooks keeps one router for the whole process, and every Moost HTTP application registers its
routes there unless it is given a `Wooks` instance of its own. A test file that boots a second
application at the same paths therefore gets the handlers of the first one. Call
`clearGlobalWooks()` (exported by `moost`) before creating each application, or create each with
its own `Wooks` instance.

## License

MIT

---

SAP, SAP S/4HANA and the other SAP products named here are trademarks or registered trademarks of SAP SE (or an SAP affiliate company) in Germany and other countries. Atscript OData is not affiliated with or endorsed by SAP SE.
