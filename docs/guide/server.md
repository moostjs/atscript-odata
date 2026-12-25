---
outline: deep
---

# Moost Server

A [Moost server](./atscript-primer#moost) re-serves an OData service through the REST controllers of [Atscript DB](https://db.atscript.dev/http/), so the browser sees a plain Atscript DB backend. `@atscript/db-odata` makes each entity set a table; you declare one controller per entity set, exactly as with any Moost DB controller, and `@atscript/moost-odata` gives those controllers their base classes.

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
app.adapter(new MoostHttp({ router: { disableDuplicatePath: true } })).listen(3000);
app.registerControllers(OrderSetController, CustomerSetController);
await app.init();
```

The server is built and run by Vite: [Installation](./installation#moost-server-build) has the compiler options its decorators need, the [Quick Start](./quick-start#_5b-moost-server) the `vite.config.ts`.

`@TableController` and `@ReadableController` are Moost DB's decorators: each serves the table of one generated type, here an entity set, at a path, with or without the writes. `provideDbSpace` registers the space under the name the types carry in [`@db.space`](./annotations#db-space), which is how a controller finds its table.

`init` holds the server's own credentials for the service, a technical user: your server authenticates and authorizes its users itself, and the service never sees them. [Credentials and Sessions](./credentials-sessions) covers the strategies and the sessions the space keeps.

Each entity set is then served with the endpoints of Moost DB, the writes only where the controller extends `ODataTableController`:

```
GET    /api/sales/OrderSet/query?CustomerId=C0001&$sort=-OrderDate&$limit=20
GET    /api/sales/OrderSet/pages?$page=2&$size=50
GET    /api/sales/OrderSet/one/4500000001
GET    /api/sales/OrderSet/meta
POST   /api/sales/OrderSet
PATCH  /api/sales/OrderSet
PUT    /api/sales/OrderSet
DELETE /api/sales/OrderSet/4500000001
```

`/meta` describes the set: its fields, labels and what it can do, which Atscript UI builds its tables and forms from. The browser uses the endpoints through `@atscript/db-client`, which is what Atscript UI does by default: `<AsTableRoot url="/api/sales/OrderSet">` needs no client factory of its own.

## Connecting

`await space.connect()` reads the live `$metadata` and the value-help documents the build recorded, with the space's own `init`, and makes the generated types live (see [Live Metadata](./live-metadata)).

- **Call it once, before `app.init()`.** Moost creates the controllers there, and they read the structure of their tables. A model token binds at `app.init()`; a table of the space (`space.getTable(sales.Order)`) can be created at import as well.
- **A failed read rejects `connect()`**, and the app does not start: the `ODataError` of a refused or failed read, or the parser's `Error` for an answer that is no `$metadata`.
- **The drift report**, a Moost server feature (the browser has none), goes to the space's `logger`, else `console.warn`, once. `onDrift` replaces it (see [Drift report](./live-metadata#drift-report)).
- **The server reads once, at start.** Restart it to pick up a changed service.
- **`connect(init)`** reads with other credentials than the space's `init`, for this read only.

## The space

`createODataSpace` returns an `ODataSpace`, an Atscript DB `DbSpace` whose tables are the entity sets of the service. A type reads the entity set its [`@db.table`](./annotations#db-table) names.

The generated types name their service as their `@db.space` (`@db.space 'sales'`, the plugin's `name`). Register the space under that name with Moost DB's `provideDbSpace(space, "sales")`, and a controller binds by model token, as in any Moost DB app: `@TableController(sales.Order, "api/sales/OrderSet")`. Without a prefix the route is the `@db.table` name, the entity set's (`/OrderSet`). The other binding forms of Moost DB work too: a table of the space (`@TableController(space.getTable(sales.Order), …)`) and a lazy factory (`() => space.getTable(sales.Order)`). See [controller binding](https://db.atscript.dev/http/).

| Option                | Meaning                                                                                                                                                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `baseUrl`, `query`, … | Where and how the service is called: the transport options, as in the [browser](./browser-client#reaching-the-service)                                                                                                                                                   |
| `headers`             | Headers of every call: static ones, or a function without arguments called once per table operation (and by `connect()`), as `init` is, whose own headers win. They choose the session too (see [A function of your own](./credentials-sessions#a-function-of-your-own)) |
| `model`, `types`      | The generated model module's `model` and the whole generated module (`import * as sales`)                                                                                                                                                                                |
| `name`                | The service name. Default: the name the models were generated with                                                                                                                                                                                                       |
| `copies`              | As in the browser registration (see [Live Metadata](./live-metadata#your-annotate-blocks))                                                                                                                                                                               |
| `onDrift`             | `(drift, message) => …` in place of the warning of the [drift report](./live-metadata#drift-report)                                                                                                                                                                      |
| `init`                | The server's credentials and a time limit for every call (see [Credentials and Sessions](./credentials-sessions))                                                                                                                                                        |
| `sessions`            | `{ ttl, max }` of the sessions the space keeps, or `false` for none (see [Sessions](./credentials-sessions#sessions))                                                                                                                                                    |
| `batch`               | `{ maxParts }`, the most requests one `$batch` carries (default 100); `false` sends no `$batch` at all (below)                                                                                                                                                           |
| `search`              | `false`: a set is searchable only where the metadata declares it (see [Search](./dialects#search-on-v4-services))                                                                                                                                                        |
| `unwritable`          | `"reject"`: a write that carries a property it may not set is answered `400` `FIELD_NOT_WRITABLE` (default `"strip"`: dropped; see [Writes](./writes#what-the-service-maintains-is-not-sent))                                                                            |
| `logger`, `onClose`   | As on any `DbSpace`                                                                                                                                                                                                                                                      |

- **One space per service**, registered under the service's name. A relation is read only between tables of the same service.
- **No auto-batching**: each request's calls go out as it makes them, with its credentials. A `$batch` is sent only where one request holds several independent calls: a db action on several rows (see [Several rows](./operations#several-rows)) and an insert of several rows (see [Writes](./writes#several-rows-at-once)). With `batch: false` their rows go one call per row, with the same answers; an action whose rows are applied all or none (`changeSet`) is then refused, `400` `NOT_SUPPORTED`.
- **A read too long for a GET** (a URL over 4,096 characters, as a long `$in` list makes) goes out as a `$batch` of its one request, as in the browser (see [Batching](./browser-client#batching)); with `batch: false`, as a GET.
- **The service owns its schema**: never sync one over the OData space. In an app that also syncs a database of its own with `asc db sync`, keep the generated files out of it with the `db.exclude` option of the Atscript config (`exclude: ["src/odata/**"]`), or sync would create tables for the OData types. See [scoping sync](https://db.atscript.dev/sync/configuration#scoping-sync-to-specific-files). With Atscript DB's model manifest, the OData types are grouped under their service in `modelsBySpace` (`modelsBySpace.sales`): sync your own database from its own group (`modelsBySpace.default`), not from `atscriptModels`.

The adapter's capabilities, what each table call sends, and the refusals are listed in the [`@atscript/db-odata` API](/api/db-odata#odataadapter).

## The two base classes

| Class                     | Endpoints                                      | For an entity set the service        |
| ------------------------- | ---------------------------------------------- | ------------------------------------ |
| `ODataReadableController` | `/query`, `/pages`, `/one`, `/meta`            | lets you read                        |
| `ODataTableController`    | the same, and `POST`, `PUT`, `PATCH`, `DELETE` | lets you create, change or delete in |

Both are Moost DB's controllers (`AsDbReadableController`, `AsDbController`) with these additions:

- **`$search`** on an entity set the service cannot search is refused with `400`. Moost DB itself would answer the rows unsearched.
- **Only the writes the set allows** (`ODataTableController`): `/meta` lists in `crud` exactly the writes the service's metadata allows, so Atscript UI shows no button for the others. Another write is refused before any request with `400` `NOT_SUPPORTED`, naming why. A type you mark [`@db.table.appendOnly`](./annotations#db-table-append-only) takes inserts only: anything else is `400` `INSERT_ONLY`. A set that takes no write at all (not insertable, updatable or deletable; reached only through a navigation; the parameters of a parameterized view) is served the same way: its reads work, and every write answers `400`. A draft-enabled set takes its writes as any other ([Draft-enabled Sets](./drafts)).
- **A set gone live** answers every endpoint `404` (see [below](#sets-gone-or-changed-live)), from the bases' `prepareRequest`.
- **Operations**: `runOperation()` calls an OData operation from a db action, and `prepareRequest` refuses an operation the live service no longer fits. The plugin generates bases with a db action per operation: see [Operations](./operations).
- **An `ODataReadableController`** has no write routes: a write answers `404`.

Failures of the service need no base: the adapter reports them as Atscript DB's store-failure codes, which every Moost DB controller answers itself (`502`, `504`, `429` with `Retry-After`) and logs (see [Errors](./errors#server-answers)).

### Moost DB's own classes and Aooth's ARBAC controllers

The OData bases extend Moost DB's plain classes: they apply no ARBAC row or field scopes. For scopes, declare the OData table's controller with an ARBAC class of [Aooth](https://aooth.moost.org), the ecosystem's library for roles and privileges, whose scopes narrow the rows and fields a role sees (`AsArbacDbReadableController`, `AsArbacDbController`); it applies them as over any Atscript DB table, without the three additions below.

A controller of Moost DB's own classes (`AsDbReadableController`, `AsDbController`) over an OData table works, and so does an ARBAC controller of Aooth: each answers the failures of the service, refused writes and refused reads exactly as the bases do. A class extends one base only, so such a controller goes without the three additions above:

- `$search` on a set the service cannot search answers every row, unsearched;
- `/meta` lists in `crud` writes the set does not allow (each is still refused, `400` `NOT_SUPPORTED`, when called);
- a set gone live answers every endpoint `500` (logged), not `404`.

Three exported helpers of `@atscript/moost-odata` add them back in a base of your own over such a class:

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
    refuseGoneEntitySet(this.readable); // a set gone live: 404, as the bases answer it
    await super.prepareRequest(ctx); // ARBAC's own check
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

Each helper does nothing for a table of another adapter. Over Moost DB's own classes, which have no `prepareRequest` of their own, call `super.prepareRequest?.(ctx)`.

## Sets gone or changed live

The server starts on the live `$metadata` even where it differs from the saved one, and the drift report at start names what changed:

- **An entity set the live service no longer has**: every endpoint of its `ODataReadableController` or `ODataTableController`, `/meta` included, answers Moost DB's `404` `NOT_FOUND`, the answer of a missing row, before any request. A controller of Moost DB's own classes over it answers `500`: the adapter throws a plain `Error`, a fault of the server's build.
- **A set the live service no longer lets you write to**: `/meta` of its `ODataTableController` drops the refused writes from `crud`, and such a write is refused with `400` `NOT_SUPPORTED`.
- **A property that changed**: validation and `/meta` follow the live type, a length the service raised included.
- **An operation that changed or is gone**: its db action or route answers `500` or `404`, and is out of `/meta` (see [Operations](./operations#when-the-service-changes)).

Regenerate the models to build against the live service.

## Value-help targets

Atscript UI finds the target of a foreign key or of a [`@ui.valueHelp`](./annotations#ui-valuehelp) binding through the [`db.http.path`](./annotations#db-http-path) of the target type: the URL its picker reads. Moost DB sets it when the application initializes: the URL of the controller that serves the type, the application's `globalPrefix` included, provided exactly one controller serves the type at a path without parameters. `/meta` carries the URL in every reference to the type.

So **a value help appears when its target entity set has a controller**. A reference to a set nobody serves gets no URL, and the field gets no picker; nothing warns. A target several controllers serve is Moost DB's case: it warns, and the remedy is its `canonical: true`.

### Value-help controllers

`valueHelpControllers` declares the controllers of the value-help targets for you, from the live types. Call it after `await space.connect()` and before `app.init()`, and register what it returns next to your own controllers:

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
@ArbacResource("sales.valueHelp") // your guard: one grant for every value-help route
export class SalesValueHelp<T extends TAtscriptAnnotatedType> extends ODataReadableController<T> {}

await space.connect();

const own = [OrderSetController];
app.registerControllers(
  ...own,
  ...valueHelpControllers(space, { prefix: "api/vh", base: SalesValueHelp, own }),
);
await app.init();
```

| Option   | Meaning                                                                                                                           |
| -------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `prefix` | The route prefix of every value-help route                                                                                        |
| `base`   | The class each controller extends: `ODataReadableController` (default), or a subclass of your own, each class marked `@Inherit()` |
| `own`    | Your own controller classes: serve the value-help targets of their types, and never a set they serve already                      |

::: tip See it live
The Origin and Process dropdowns and the Region picker of [coffee 17](https://moost.demo.odata.atscript.dev/coffees/17) in the Moost server app read code lists that `valueHelpControllers` serves. Code: [`src/server/main.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/server/main.ts).
:::

Which sets get a controller:

- **Without `own`**: every set of the service's [value-help services](./value-helps#value-help-services) (OData v4 `Common.ValueListReferences`, as RAP services of SAP S/4HANA® serve value helps). A value list over a set of the service itself is not served.
- **With `own`**: every `@ui.valueHelp` target of the types your controllers serve (nested objects included), in the service or in a value-help service, except the sets one of your controllers serves. This is the way for an OData v2 service, whose value lists are sets of the service itself.

Each controller is `class extends base {}`, named `<EntitySet>ValueHelpController` for the logs, bound with Moost DB's `@ReadableController` over `space.getTable(Type)`:

| Target                        | Route                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| a set of the service          | `<prefix>/<service>/<EntitySet>`: `/api/vh/sales/CustomerSet`                                                             |
| a set of a value-help service | `<prefix>/<service>/<value-help service>/<EntitySet>`: `/api/vh/sales/srvd_f4/sap/zdemo_country_vh/0001/ZDEMO_COUNTRY_VH` |

The value-help service is its reference path without the `..` segments, and the service name keeps the sets of two spaces apart. You never write these URLs: Moost DB publishes each as its target's `db.http.path`, the `globalPrefix` included, and the parent's `/meta` carries it to Atscript UI. The table reads a value-help set at its service's own root, with the space's credentials and session.

The controllers are read-only: there are no write routes (a write answers `404`), and `$with` and relational filters are refused with `400` `INVALID_QUERY`.

A value-help set that only the live service has (a reference the build could not read, as with a `$metadata` saved from a browser, or a new one) is among the live types: it gets a controller like any other, and the drift report lists it among the entity sets added.

`valueHelpControllers` throws before the space is connected, for a space over an engine at hand (it has no types), for a `base` that is no `ODataReadableController` (a write base such as `ODataTableController`) or whose chain misses an `@Inherit()`, naming the class, and for a route made twice for the space: by a second call with the same prefix and a base of another name, or by two value-help services whose references differ only by `.` or `..` segments. Moost's router keeps a second handler on one path without a word, and runs it when the first one throws: a request the first one's guard refuses would be answered by the twin. A call made again with a base of the same name makes its routes again, so a dev server that reloads the app (`@moostjs/vite` runs your entry again over the space its unchanged module kept) starts as before. Bases are told apart by name (a class without a name only as itself), so give the classes a factory makes distinct names; `disableDuplicatePath` is the guard that refuses duplicates at `app.init()`. Create the HTTP adapter with `new MoostHttp({ router: { disableDuplicatePath: true } })`, as in the setup above, so that `app.init()` refuses any path registered twice, whoever made it.

### Who may read them

- **The service sees the technical user.** Every value-help read is made with the space's `init`, session and language, never as the end user (see [Credentials and Sessions](./credentials-sessions)). A value-help view the service restricts per user answers what the technical user may read.
- **Your guards are the only check per user**: the class guards, interceptors and hooks of `base`, and the application's global interceptors, exactly as for the controllers you declare. An application with neither exposes these routes to anyone who reaches the server: every row and field the technical user may read in each served set (with `own`, a set of the service is served whole, not only the columns its value list names).
- **Aooth**: a global `arbacAuthorizeInterceptor` checks the resource and the action. The resource is the base's `@ArbacResource`, else the generated class name, which can repeat across services: set it on the base. ARBAC row and field scopes do not apply, as for every OData controller; rules per set go into the base's hooks (`transformFilter`, reading `this.boundType`).

### Limits

- **Direct targets only**: with `own`, only the `@ui.valueHelp` targets of the types you serve, not targets of targets, and no [`@db.rel.FK`](./annotations#db-rel-fk) target: declare those.
- **Only live types are targets.** A target is matched by identity with the space's live types: a `@ui.valueHelp` you point at an `annotate … as` copy (or at a type of another space) gets no route. Declare a controller for the copy by hand and pass it in `own`.
- **Pass every controller of the space in `own`.** A controller of yours over a set the helper serves, left out of `own`, gives that set two routes: Moost DB warns and publishes no path, and the picker is gone.
- **Sets are fixed at start.** A new reference, or a document that becomes readable later, needs a restart. A document the service refuses or does not have at start (`401`, `403`, `404`) leaves its fields without a value help. One that fails because the service is busy or does not answer is read once more, then taken as saved (see [Connecting](./live-metadata#connecting)); the drift report names both.
- **One base for every value-help route**; per-set rules go into its hooks.
- **A set whose route would hold a segment outside `[A-Za-z0-9_.~-]`** (a `:` or `*` would make a route parameter) gets no route, with a warning on the console.
- **Two spaces need distinct service names.** With one name and one prefix they make the same routes, which the helper cannot see across spaces: the router keeps both, so a request one space's guard refuses is answered by the other's controller (a guard bypass), and a picker may read one space's set through the other's root and credentials. `disableDuplicatePath` turns this into a start failure.

### Declaring one by hand

A controller you declare still serves its target, at a path of your own and with hooks of its own; pass it in `own`, and the helper leaves its set alone. A set of a value-help service is a table of the same space like any other:

```ts
@ReadableController(sales.CountryVH, "api/sales/vh/CountryVH")
export class CountryVHController extends ODataReadableController<typeof sales.CountryVH> {}
```

A value-help set named like a set of the service itself gets an interface with a suffix and the same `@db.table`: give its controller an explicit path, as above, so the two do not claim one route.

## Your own base class

Hooks, the methods of Moost DB's controllers you override to change a request (`transformFilter` scopes the rows, `onWrite` changes a write), go into a class of your own between yours and ours when the entity sets of a service share them. Moost hands routes and constructor injection down only through classes marked `@Inherit()`:

```ts
import type { FilterExpr, TDbWriteAction } from "@atscript/db";
import { notFoundError, type TDbControlsType, type TDbWriteGuardContext } from "@atscript/moost-db";
import { ODataTableController } from "@atscript/moost-odata";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import type { WithRelation } from "@uniqu/core";
import { Inherit } from "moost";

@Inherit()
export class SalesTable<T extends TAtscriptAnnotatedType> extends ODataTableController<T> {
  // Scope the controller's own rows: reads, deletes and actions.
  protected override transformFilter(filter: FilterExpr): FilterExpr {
    return { ...filter, SalesOrg: currentSalesOrg() };
  }

  // Stamp every write: no row is created in, or moved to, another sales organization.
  protected override onWrite(action: TDbWriteAction, data: unknown): unknown {
    const stamp = (row: object) => ({ ...row, SalesOrg: currentSalesOrg() });
    return Array.isArray(data) ? data.map(stamp) : stamp(data as object);
  }

  // Scope the rows an update or a replace changes: transformFilter does not reach them.
  protected override async guardWrite(ctx: TDbWriteGuardContext<any>) {
    if (ctx.action === "insert" || ctx.action === "insertMany") return;
    // A row without its key has no filter: the table refuses it.
    const rows = ctx.rows.map((_, i) => ctx.filterFor(i)).filter((filter) => filter !== null);
    if (rows.length === 0) return;
    const filter = this.transformFilter({ $or: rows });
    const inScope = await this.table.findMany({ filter, controls: {} } as never);
    if (inScope.length < rows.length) throw notFoundError();
  }

  // Scope the related rows $with reads: transformFilter does not reach them.
  protected override validateControls(controls: Record<string, unknown>, type: TDbControlsType) {
    const error = super.validateControls(controls, type);
    if (error) return error;
    scopeRelations(controls.$with);
    return undefined;
  }
}

/** Adds the scope to every relation of $with, and to the relations inside it. */
function scopeRelations(relations: unknown): void {
  for (const relation of (relations ?? []) as WithRelation[]) {
    const scope = { SalesOrg: currentSalesOrg() };
    relation.filter = relation.filter ? { $and: [scope, relation.filter] } : scope;
    scopeRelations(relation.controls?.$with);
  }
}

@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends SalesTable<typeof sales.Order> {}
```

What the scope does to a row outside it:

| Request                           | Answer                                                                                                          |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `/query`, `/pages`                | the row is left out                                                                                             |
| `/one`, `DELETE`, update, replace | `404` `NOT_FOUND`, as for a row that does not exist; an array update or replace with one such row sends nothing |
| an action on ids                  | Moost DB's answer to an id of no row: `409`, or the row is skipped (`onDisabledRows: "skip"`)                   |
| an action on all matching rows    | runs on the matching rows of the scope only                                                                     |

`onWrite` alone is not enough: without `guardWrite`, an update of a row outside the scope would stamp it, and so move it into the caller's scope.

A delete reads the row by its key and the scope first, and sends the ETag of that read as `If-Match`: a row that leaves the scope in between is not deleted. An entity set without ETags leaves that moment open. So does an update without the row's version token: `guardWrite` reads the row, and the service is asked right after.

**Child rows scoped by their parent.** On OData v4 the scope may go through a to-one relation. `guardWrite` asks with the same scope, so it holds for these rows as it is; what it cannot see is the parent a new or changed row names:

```ts
@TableController(sales.OrderItem, "api/sales/OrderItemSet")
export class OrderItemSetController extends SalesTable<typeof sales.OrderItem> {
  // The items of the caller's orders.
  protected override transformFilter(filter: FilterExpr): FilterExpr {
    return { $and: [filter, { Order: { $some: { SalesOrg: currentSalesOrg() } } }] };
  }

  // An item holds no SalesOrg to stamp.
  protected override onWrite(action: TDbWriteAction, data: unknown): unknown {
    return data;
  }

  // The rows themselves, and the orders they are put under.
  protected override async guardWrite(ctx: TDbWriteGuardContext<any>) {
    await super.guardWrite(ctx);
    const named = ctx.rows.map((row) => row.OrderId).filter((id) => id !== undefined);
    const orders = [...new Set(named)];
    if (orders.length === 0) return;
    const filter = { OrderId: { $in: orders }, SalesOrg: currentSalesOrg() };
    const found = await space.getTable(sales.Order).findMany({ filter, controls: {} });
    if (found.length < orders.length) throw notFoundError();
  }
}
```

OData v2 has no filter by a relation: such a scope is refused with `400` `REL_FILTER_NOT_SUPPORTED` on every request, never dropped. So is one through a to-many relation, on both versions.

**Related rows inside a write** never meet the hooks of their own controller. A generated type refuses them (`400` `DEPTH_EXCEEDED`), so the scope holds. Before you raise [`@db.depth.limit`](./relations#relations-in-writes) on a type, check the related rows in the hooks of the controller that takes them.

Give the read-only sets an `ODataReadableController` subclass with the same read hooks. Relations nest (`$with=Items($with=Product)`; the dotted `$with=Items.Product` reaches the hook nested in the same way), so the scope is added at every level: one left out answers that level's rows unscoped. A related set without the scoped property needs a scope of its own, chosen by `relation.name`. A relation scope goes to the service inside the expansion (`Items($filter=SalesOrg eq '1000')`); on OData v2, which has no filter in an expansion, such a request is refused with `400` `NOT_SUPPORTED`, never answered unscoped.

The other hooks of Moost DB (`guardWrite`, `applyMetaOverlay`, `returnRepresentation`, …), custom endpoints and an authorization layer such as [Aooth](https://aooth.moost.org)'s `@ArbacResource` / `@ArbacAction` sit on these classes as on any Moost DB controller. The bases implement `prepareRequest` (the gone-set check, and the check of the build's operations): an override calls `await super.prepareRequest(ctx)` first. See [Moost DB customization](https://db.atscript.dev/http/customization).

A column the service does not have goes into a view of the entity set, and the controller fills it in `computeHost`: see [Views and computed columns](#computed-columns).

::: tip See it live
The [Moost server app](https://moost.demo.odata.atscript.dev/orders) has two sample users: switch to Lena, sales Germany, in the header, and Orders and Cafés keep to her country. Its rules are such hooks, added to each controller's base by one function. Code: [`src/server/rules.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/server/rules.ts). More in [Two sample users](/demo/moost#sample-users).
:::

## Views and computed columns {#computed-columns}

An Atscript DB view over an OData table is read through its entity set. `ODataAdapter` has no native views (`supportsNativeViews()` is `false`), so Atscript DB reads a managed view ([`@db.view.for`](./annotations#db-view-for)) through its entry table, selecting the view's columns. The view's own columns are then [host-computed fields](https://db.atscript.dev/views/host-computed), which the controller fills after each read, and a [writable view](https://db.atscript.dev/http/writable-views) writes back to the entity set.

The [Moost demo](/demo/moost#a-column-the-server-adds) serves its Coffees through `CoffeeRow`, a view that extends the service's `Coffee` with a Sold column (the `.as` file is in [Browser Client](./browser-client#computed-columns); the browser fills the same column itself). The controller binds the view, extends the generated base of the entity set, and implements `computeHost`:

```ts
import { TableController, type TDbComputeHostContext } from "@atscript/moost-db";
import { CoffeeRow } from "../model/coffee-row.as";

/** Coffees as the page reads them (CoffeeRow): reads through the view, writes to the Coffees entity set.
 *  https://odata.atscript.dev/guide/server#computed-columns */
@TableController(CoffeeRow, "api/roastery/CoffeeRows")
// forUser adds the demo's rules for its users; without any: extends CoffeesBase
export class CoffeesController extends forUser(CoffeesBase, {
  managers: ["insert", "replace", "update", "remove", "action"],
}) {
  // Sold: one aggregate() on OrderItems per page of rows. The browser app fills it with the same body (src/odata.ts).
  protected override async computeHost(
    rows: Partial<CoffeeRow>[],
    ctx: TDbComputeHostContext<CoffeeRow>,
  ) {
    if (!ctx.fields.has("soldKg") || rows.length === 0) return;
    const sold = await space.getTable(roastery.OrderItem).aggregate({
      filter: {
        coffee_ID: { $in: rows.map((row) => row.ID!) },
        order: { $some: { status_code: { $ne: "X" } } },
      },
      controls: {
        $groupBy: ["coffee_ID"],
        $select: ["coffee_ID", { $fn: "sum", $field: "quantityKg", $as: "kg" }],
      },
    });
    const kg = new Map(sold.map((group) => [group.coffee_ID, group.kg]));
    for (const row of rows) row.soldKg = kg.get(row.ID!) ?? 0;
  }
}
```

- **The combined controller.** `@TableController(View)` over a [`@db.view.writable`](./annotations#db-view-writable) view reads through the view and writes to its entity set ([Writable Views over HTTP](https://db.atscript.dev/http/writable-views)). Over the generated base of the set (or `ODataTableController<typeof roastery.Coffee>`) it keeps what the OData bases add: `crud` pruned to the writes the set allows, `404` for a set gone live, the refusal of an operation the live service no longer fits, and the generated `@DbAction`s (a db action per operation, see [Operations](./operations)), which run on the view's rows: their identity is the entity set's. A read-only view takes `@ReadableController(View)` over `ODataReadableController`.
- **`computeHost`** is required once the view declares [`@db.compute.host`](./annotations#db-compute-host) fields: without it the controller fails to construct. It is typed by the view even over a base typed by the table. When it runs, what `ctx` holds, and what `/meta` lists: [Moost DB's `computeHost`](https://db.atscript.dev/http/customization#computehost).
- **The space.** The view carries `@db.space 'roastery'` itself (interface annotations do not travel through `extends`), so the model token binds the space registered with `provideDbSpace(space, "roastery")`. In a script, `space.getView(CoffeeRow)` reads it.
- **Value helps.** In `valueHelpControllers`' `own`, a controller of a writable view counts as one of its entity set: no read-only controller is made for the set, and Moost DB publishes the view's route as the set's `db.http.path`, so a picker of Coffees opens CoffeeRows. The set then has no route of its own: a page reads Coffees through the view's client, `client(CoffeeRow)`.
- **Get views after `connect()`**, as model-token controllers do at `app.init()`: on the slow path the view follows the live entity set then (see [Live Metadata](./live-metadata#your-annotate-blocks)). A view got before `connect()` keeps the saved structure.
- **External views.** [`@db.view 'Set'`](./annotations#db-view) without `@db.view.for` reads the entity set it names, as a table of the space would.

Refused:

- **A host field in a filter, `$sort`, `$groupBy`, `$having` or an aggregate** answers `400` `FIELD_HOST_COMPUTED`: Moost DB's own check, before the service is called.
- **A managed view that is no projection** (a join, an aggregate, [`@db.view.having`](./annotations#db-view-having), a [`@db.compute`](./annotations#db-compute) column, a renamed field, [`@db.view.materialized`](./annotations#db-view-materialized)) is refused when it is first got (at `app.init()` for its controller), with Atscript DB's message: `View "X": ODataAdapter has no native views, so the view is read through its entry table — that works for projection views only (no joins, aggregates, computed columns or renamed fields): <problem>`. A read-only view may carry a [`@db.view.filter`](./annotations#db-view-filter): Atscript DB applies it to the entity set's reads.

::: tip See it live
Sold on [Coffees](https://moost.demo.odata.atscript.dev/coffees) in the Moost server app, the kilograms of the coffee in orders not cancelled, is a host-computed field of `CoffeeRow`, filled in the controller's `computeHost` with one `aggregate()` per page of rows. Code: [`src/server/controllers.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/server/controllers.ts) and [`src/model/coffee-row.as`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/model/coffee-row.as).
:::

## What a row holds

A row the server answers holds what its type declares, whatever the service sends:

- **A type with fewer properties than its entity set** (an [external view](#computed-columns), an interface of your own over [`@db.table`](./annotations#db-table)) reads only those: the request names them in `$select`, also when the caller asks for no selection. A generated type leaves nothing out and is read without one.
- **A field marked [`@db.ignore`](./annotations#db-ignore)** is neither asked for nor answered, a write that carries it [leaves it out](./writes#complex-values), and naming it in a query is refused as an unknown field.
- **A field marked [`@db.writeOnly`](https://db.atscript.dev/http/crud#write-only)** (callers may set it, never read it) is neither asked for nor answered over HTTP, whatever `$select` says. A `$select` of nothing else answers the key and `__etag`, in a `$with` entry the key alone.
- **A property the service sends but its `$metadata` does not declare** (an open type) is left out.
- **An optional complex value with a hidden field in it** (`@db.writeOnly` or `@db.ignore`) is missing in the row when nothing else of it is left to show, also where the service sends `null` or `{}`. So nobody can tell that a hidden value is there, and your code finds `undefined`, never `null`. A required one stays, as `{}`. The browser client does the same for `@db.ignore`.

It holds for related rows (`$with`), nested objects, value-help routes and the row an insert returns. The answer of an [operation](./operations#calling-them) that returns entities is cut the same way, and goes without the `@db.writeOnly` fields too. A request's `$select` names the fields to read or the ones to leave out (`-Phone`); both in one is refused with `400`. To hide a field from some users only, see [below](#hide-fields).

### What a `$select` returns {#select}

One rule on both hosts, the browser client and a Moost server: **a row of the read itself is complete enough to show and save, everything else is what you name.**

A `$select` that names fields also returns:

- the key;
- the currency or unit of an amount or quantity it names: the field that [`@db.amount.currency.ref`](./annotations#db-amount-currency-ref) or [`@db.unit.ref`](./annotations#db-unit-ref) of the amount points to;
- the [version token](./writes#version-tokens) `__etag`, so a save of the row is checked for conflicts.

A `$select` that leaves out the currency or `__etag` (`{ currency_code: 0 }`, or `-currency_code` in a URL) is followed. The key always comes. What a service sends beyond the `$select` is left out.

The rows of a `$with` entry hold exactly the fields the entry's `$select` names. Name the key and the currency there yourself where you use them:

```ts
const items = await orderItems.query({
  controls: {
    $select: ["quantityKg", "unitPrice"], // also ID, currency_code, __etag
    $with: [{ name: "coffee", controls: { $select: ["ID", "price", "currency_code"] } }],
  },
});
```

A table call of your own server code (`space.getTable(X).findMany(…)`) adds nothing either: it returns the fields its `$select` names.

The server does not add a currency or `__etag` it hides (`@db.writeOnly`, `hasField`). It adds them before `transformProjection` runs, so a hook that returns a list of its own names them itself.

### Hide a field from some users {#hide-fields}

[`hasField`](https://db.atscript.dev/http/customization#hasfield) of Moost DB refuses a request that names a hidden field, in a filter, a sort or a `$select`. It does not cut the rows: a read without a `$select`, or with one that leaves other fields out, still returns the field. So pair it with [`transformProjection`](https://db.atscript.dev/http/customization#transformprojection) for the rows of the read, and with `validateControls` for the related rows of `$with`. In a [base class](#your-own-base-class), all your controllers get it:

```ts
import type { AtscriptDbReadable } from "@atscript/db";
import type { TDbControlsType } from "@atscript/moost-db";
import { ODataTableController } from "@atscript/moost-odata";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import type { UniqueryControls, WithRelation } from "@uniqu/core";
import { Inherit } from "moost";

type Select = UniqueryControls["$select"];

@Inherit()
export class SalesTable<T extends TAtscriptAnnotatedType> extends ODataTableController<T> {
  // Refuse a request that names a hidden field: "CreditLimit", or "Customer.CreditLimit" in $with.
  protected override hasField(path: string): boolean {
    return super.hasField(path) && !hiddenFields().includes(path.split(".").at(-1)!);
  }

  // Leave the hidden fields out of the rows of the read.
  protected override transformProjection(select?: Select): Select {
    return this.withoutHidden(select, this.readable);
  }

  // Leave them out of the related rows.
  protected override validateControls(controls: Record<string, unknown>, type: TDbControlsType) {
    const error = super.validateControls(controls, type);
    if (error) return error;
    this.hideInRelations(controls.$with, this.readable);
    return undefined;
  }

  /** The $select without the fields of the table that hasField hides. */
  private withoutHidden(select: Select, table: AtscriptDbReadable, at = ""): Select {
    // A list stays as it is: hasField refuses one that names a hidden field.
    if (Array.isArray(select) && select.length > 0) return select;
    const fields = table.fieldDescriptors.filter((field) => !field.ignored);
    const hidden = fields.filter((field) => !this.hasField(at + field.path));
    return { ...select, ...Object.fromEntries(hidden.map((field) => [field.path, 0])) } as Select;
  }

  /** Does so for every relation of $with, and for the relations inside it. */
  private hideInRelations(relations: unknown, table: AtscriptDbReadable, at = ""): void {
    for (const relation of (relations ?? []) as WithRelation[]) {
      const target = table.relatedTable(relation.name) as AtscriptDbReadable | undefined;
      if (!target) continue; // an unknown relation is refused after this hook
      const path = `${at}${relation.name}.`;
      relation.controls ??= {};
      relation.controls.$select = this.withoutHidden(relation.controls.$select, target, path);
      this.hideInRelations(relation.controls.$with, target, path);
    }
  }
}
```

`hiddenFields()` is yours: the names of the fields the current user may not see, `["CreditLimit"]` for example. Name whole fields, not parts of an object. If your `validateControls` scopes the related rows too, do both in it.

The key of the rows of the read is always returned; the key of a related row can be hidden. `/meta` still lists a hidden field, unless you [take it out there](https://db.atscript.dev/http/customization#applymetaoverlay). The hooks run on reads, not on the answer of an operation. A field no user may read needs none of this: mark it `@db.writeOnly`.

Two things follow from a hidden field, `@db.writeOnly` or by `hasField`:

- **No free-text search by the service.** The service does not say which fields its search reads, so `$search` on that table is refused with `400`, and `/meta` lists it as not searchable, which removes the search box of an Atscript UI table. On a set the service cannot search, Moost DB's own search over the fields you mark [`@db.column.searchable`](https://db.atscript.dev/http/advanced#search-fallback) stays, without the hidden ones.
- **Nothing left to read.** Where the two hooks leave a caller only [host-computed fields](#computed-columns), the rows hold those and the key. Only a view without a key has nothing to read then, and refuses the request with `400`.

## What `/meta` says

- **Writes**: `crud` lists exactly the writes the set allows (`ODataTableController`).
- **Filters**: `filterOps` lists the operators the service allows on each field, none on a field it cannot filter by. A request for anything else is refused with `400` before the service is called.
- **Reads**: `crud` lists every query control of Moost DB, also `$count` on a set that cannot count (its `/pages` work, with the count known so far); `groupable` marks fields of a set that cannot aggregate; a mandatory filter is not marked. A request the service cannot answer is refused with `400`, or answered `400` by the service with its message.
- **`/pages` without `$sort`** is ordered by the key, and refused on a set whose key the service cannot sort by.
- **A view** is listed as Moost DB lists it ([`/meta` of a writable view](https://db.atscript.dev/http/writable-views#meta)): its inherited fields with the entity set's filter and sort capabilities, each host field `{ sortable: false, filterable: false, hostComputed: true, readOnly: true }`.

The browser client's `meta()` can say more for the same set (count, aggregation); see [Limitations](./limitations#host-differences).

## From scripts and jobs

The space works without Moost: a script or a job connects it and reads and writes through its tables, as with any Atscript DB space.

```ts
import { createODataSpace } from "@atscript/db-odata";
import { basicAuth } from "@atscript/moost-odata";
import * as sales from "./odata/sales.as";
import { model } from "./odata/sales.model.gen";

const space = createODataSpace({
  baseUrl: "https://my-gateway.example.com/sap/opu/odata/sap/ZDEMO_ORDERS_SRV",
  query: { "sap-client": "100" },
  model,
  types: sales,
  init: basicAuth({ user: process.env.ODATA_USER!, password: process.env.ODATA_PASSWORD! }),
});
await space.connect();

const orders = space.getTable(sales.Order);
const open = await orders.findMany({
  filter: { Status: "O" },
  controls: { $sort: { OrderDate: -1 }, $limit: 100, $with: [{ name: "Items" }] },
});
await orders.updateOne({ OrderId: "4500000001", Status: "R" });
```

`findMany` is Atscript DB's read: a filter, then controls for sorting, paging and `$with`, which loads related rows (OData's `$expand`, see [Relations](./relations)). Every call goes with `init`'s credentials and the session the space keeps for them, as a controller's would; the failures are the same `DbError`s ([Errors](./errors#server-answers)). `space.callOperation()` runs an operation by its handle of `ops`, typed by it; `space.callOperationByName()` one only the live service has (see [Operations](./operations)):

```ts
import { ops } from "./odata/sales.model.gen";

// params required as the operation requires them; value typed as its result
const answer = await space.callOperation({
  operation: ops.GetPrice,
  params: { Material: "M-100" },
});
```

What the compiler checks in these calls, and what it does not (a filter on a host-computed field, for one): [Type Safety](./type-safety).

## Testing

Wooks, the event layer Moost runs on, keeps one router for the whole process, and every Moost HTTP application registers its routes there unless it is given a `Wooks` instance of its own. A test file that boots a second application at the same paths gets the handlers of the first. Call `clearGlobalWooks()` (from `moost`) before creating each application, or give each its own `Wooks` instance.

A generated module holds one live version per process (see [Live Metadata](./live-metadata#limits)): a test that connects it to a mock serving other documents than an earlier test needs a fresh import of the module, as Vitest gives each test file.

## DOs and DON'Ts

- Declare one controller per entity set you serve — nothing declares them for you, save `valueHelpControllers` for value-help targets; the plugin's `controllers` option writes [operation bases](./operations) you extend, never controllers.
- Register the space with `provideDbSpace(space, "<service>")` and bind controllers by model token — the types carry the service as `@db.space`.
- Call `await space.connect()` before `app.init()` — the controllers read the structure of their tables when Moost creates them.
- Give the space the server's own credentials in `init` — the service never sees your users.
- Use `ODataReadableController` for sets you only read — it has no write routes at all.
- Serve the value-help targets with `valueHelpControllers`, and every foreign-key target with a controller — a picker needs its target's URL.
- Pass every controller of the space in `own` — a set served twice loses its picker.
- Guard the value-help routes through `base` or a global interceptor — they read as the technical user, for anyone who reaches them.
- Mark your own base class with `@Inherit()` — a plain subclass used as a controller base breaks routing.
- Call `await super.prepareRequest(ctx)` first in an override of `prepareRequest` — skipping it lets a set gone live answer `500` instead of `404`, and an operation the live service no longer fits reach its row load.
- Scope updates in `guardWrite` — `transformFilter` scopes reads, deletes and actions, not updates and replaces.
- Scope relations in `validateControls` — don't rely on `transformFilter` for rows `$with` reads.
- Serve a computed column through a writable view over the set's generated base, filled in `computeHost` — the base's checks and db actions keep working on the view's rows.
- Get views after `await space.connect()` — a view got before it keeps the saved structure.

## See also

- [Operations](./operations): the generated bases, db actions over function imports and actions.
- [Type Safety](./type-safety): what `space.getTable(type)` and `callOperation` check.
- [Live Metadata](./live-metadata): fast and slow path, drift, limits.
- [Credentials and Sessions](./credentials-sessions): `init`, strategies, sessions.
- [Writes and Concurrency](./writes) and [Errors](./errors).
- [`@atscript/moost-odata` API](/api/moost-odata) and [`@atscript/db-odata` API](/api/db-odata).
- [Moost DB controllers](https://db.atscript.dev/http/): endpoints, query syntax, hooks.
