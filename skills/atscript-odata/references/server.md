# Moost Server

A Moost server re-serves an OData service through Atscript DB's REST controllers: the browser sees a plain Atscript DB backend. `@atscript/db-odata` makes each entity set a table; you declare one controller per set with the base classes of `@atscript/moost-odata`, and `valueHelpControllers` declares those of the value-help targets.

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
  init: basicAuth({ user: process.env.ODATA_USER!, password: process.env.ODATA_PASSWORD! }), // technical user
});
provideDbSpace(space, "sales"); // the generated types carry @db.space 'sales'

@TableController(sales.Order, "api/sales/OrderSet") // model token
export class OrderSetController extends ODataTableController<typeof sales.Order> {}

// FK / value-help target declared by hand (or use valueHelpControllers, below)
@ReadableController(sales.Customer, "api/sales/CustomerSet")
export class CustomerSetController extends ODataReadableController<typeof sales.Customer> {}

await space.connect(); // the live $metadata, before app.init()

const app = new Moost();
// app.init() refuses a path registered twice (Moost keeps both silently otherwise)
const http = app.adapter(new MoostHttp({ router: { disableDuplicatePath: true } }));
app.registerControllers(OrderSetController, CustomerSetController);
await app.init();
await http.listen(3000); // after init(): earlier requests would get 404
```

`createODataSpace` live options: transport options, `model`, `types`, `copies`, `name`, `onDrift`, `init`, `sessions`, `batch`, `search` ([dialects.md](dialects.md) #8), `unwritable` (`"strip"` default / `"reject"`: [writes.md](writes.md#dropped-not-sent)), `logger`, `onClose`; returns an `ODataSpace` (a `DbSpace`) with `connect(init?)`, `connection`, `service`. The fixed form `createODataSpace({ service, init })` is for tests and tools only.

Browser: no OData package; `<AsTableRoot url="/api/sales/OrderSet">` uses Atscript UI's default db-client. Endpoints are Moost DB's: `GET /query`, `/pages`, `/one/:id`, `/meta`; `POST`, `PATCH`, `PUT`, `DELETE` only on `ODataTableController`.

## Build

Vite runs the server next to the page with `@moostjs/vite`. The tsconfig that includes the server's files needs the decorator options, or the server starts but serves no route (every call `404`; log: "does not bind the route handler(s)"). In a `create-vite` project that is `tsconfig.app.json`, which includes `src/` only: keep the server under `src/server/`.

```json
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true,
    "useDefineForClassFields": false,
    "types": ["vite/client", "node"]
  }
}
```

```ts
// vite.config.ts: beside atscript(), UnoCSS() and vue(), Components() (Vue) or react() (React)
import { moostVite } from "@moostjs/vite";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  Object.assign(process.env, loadEnv(mode, process.cwd(), "ODATA_")); // ODATA_USER, ODATA_PASSWORD from .env.local
  return {
    plugins: [
      // … the page's plugins
      moostVite({ entry: "/src/server/main.ts", middleware: true, prefix: "/api" }),
    ],
  };
});
```

Dev: `npx vite` (page and `/api` on one port). Production: `npx vite build`, then `node dist/server/server.js` with the `ODATA_*` variables in its environment ([Moost's Vite plugin](https://moost.org/webapp/vite)).

## Base classes

| Class                     | Endpoints                                   | Use for                          |
| ------------------------- | ------------------------------------------- | -------------------------------- |
| `ODataReadableController` | `/query`, `/pages`, `/one`, `/meta`         | sets you read                    |
| `ODataTableController`    | the same + `POST`, `PUT`, `PATCH`, `DELETE` | sets you create/change/delete in |

Both extend Moost DB's `AsDbReadableController` / `AsDbController` and add: `runOperation()` and the build's operation check in `prepareRequest` ([operations.md](operations.md)); `$search` on a non-searchable set refused `400` (plain Moost DB would answer unsearched); `/meta.crud` lists exactly the allowed writes and other writes are refused `400` `NOT_SUPPORTED`.

## Rules

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | One controller per served entity set, declared by hand: nothing declares them for you. **Exceptions**: `valueHelpControllers` (read-only, value-help targets only, your `base`; see below), and the plugin's `controllers` option, which writes operation **bases** you extend ([operations.md](operations.md)).                                                                                                                                                                                                                                                                                                 |
| 2   | `ODataTableController` over a set that takes no write at all (not insertable/updatable/deletable, not addressable, parameterized view) **starts**: reads work, `crud` lists no write, each write answers `400 NOT_SUPPORTED` naming why. `ODataReadableController` has no write routes (writes answer `404`).                                                                                                                                                                                                                                                                                                    |
| 3   | Serve every value-help target (`valueHelpControllers`) and every FK target (a controller of yours) ([invariants.md](invariants.md) #7). Several controllers for one type: Moost DB warns; fix with its `canonical: true`.                                                                                                                                                                                                                                                                                                                                                                                        |
| 4   | Value-help service sets are tables of the same space. Declared by hand: explicit path when the name clashes (e.g. `"api/sales/vh/CountryVH"`), and pass that controller in `own`.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 5   | One space per service, registered with `provideDbSpace(space, "<service>")` under the types' `@db.space` (the plugin's `name`); bind by model token `@TableController(sales.Order, …)`. A table reads the set its `@db.table` names. `space.getTable(Type)` / a lazy factory bind too. `model` + `types` from the generated modules ([invariants.md](invariants.md) #2).                                                                                                                                                                                                                                         |
| 6   | Never sync a schema over the OData space. An app that also runs `asc db sync` must exclude generated files: Atscript config `db.exclude: ["src/odata/**"]`, or sync creates tables for OData types. With the model manifest, sync your own DB from `modelsBySpace.default`, not `atscriptModels` (OData types sit in `modelsBySpace.<service>`).                                                                                                                                                                                                                                                                 |
| 7   | Failures of the service need no base: moost-db answers the adapter's `STORE_*` codes on any controller. Moost DB's own classes / Aooth ARBAC controllers over an OData table work but lack the bases' three additions (`$search` refusal, `crud` pruning, `404` for a set gone live) until their base adds them: `refuseGoneEntitySet(this.readable)` first in `prepareRequest`, `refuseUnappliedSearch(this.readable, filter, controls, applied)` after `super.applySearchFallback`, `allowedCrud(super.buildCrud(), this.readable)` in `buildCrud`.                                                            |
| 8   | Writes need credentials in `init` (the space then keeps a session per credential) ([invariants.md](invariants.md) #8, [credentials-sessions.md](credentials-sessions.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 9   | Tests booting several Moost HTTP apps in one process: call `clearGlobalWooks()` (from `moost`) before creating each, or give each its own `Wooks` instance. A generated module holds one live version per process ([live-metadata.md](live-metadata.md) #6).                                                                                                                                                                                                                                                                                                                                                     |
| 10  | **`await space.connect()` once, before `app.init()`** (controllers read the tables' structure there). A model token binds at `app.init()`; `space.getTable(…)` may be created at import. Reads with the space's `init` (`connect(init)` overrides). Fails → rejects, app does not start. Reads once: restart to pick up service changes.                                                                                                                                                                                                                                                                         |
| 11  | **Set gone live**: server starts, every endpoint of its `ODataReadableController` / `ODataTableController` (`/meta` included) → moost-db's `404` `NOT_FOUND` from `prepareRequest` (an override must `await super.prepareRequest(ctx)` first: it also holds the operations' check); the start warning names it. A plain moost-db controller over it → `500`.                                                                                                                                                                                                                                                     |
| 12  | **Set no longer writable live**: server starts, `/meta.crud` drops the refused writes, a refused write → `400` `NOT_SUPPORTED`; the start warning names it.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 13  | Value-help sets only the live service has (a reference the build could not read, e.g. a browser-saved `$metadata`, or a new one) get a type at connect; `valueHelpControllers` serves them, a hand-declared list cannot. The drift report lists them as entity sets added.                                                                                                                                                                                                                                                                                                                                       |
| 14  | Operations in code: `space.callOperation({ operation: ops.GetPrice, params })` (also `ODataAdapter.callOperation` with `rows`) is typed by the handle alone: `params` required when the operation requires one, `rows` required on a rows operation and refused otherwise, `value` its result (one per row on rows). By name, untyped (live-only operations): `callOperationByName({ operation: "Z_RECALC", params })`. `rows` of a set with `@db.table.ownedBy` → `OWNER_MISSING`: read them with `of(owner)`, then `(space.getTable(T).ofAll().dbAdapter as ODataAdapter).callOperation({ operation, rows })`. |

## Reads without a network

```atscript
// src/odata/sales-offline.as: your own file; import it in the server's entry, before the controllers and space.connect()
import { Order, Customer } from './sales'
@db.http.offline
annotate Order {}
@db.http.offline 'all'
annotate Customer {}
```

```ts
import { Client, offlineInfo } from "@atscript/db-client";
import { createOfflineStore } from "@atscript/db-client/offline";
const offline = createOfflineStore();
const orders = new Client<typeof Order>("/api/sales/OrderSet", { offline });
await offline.setUser(user.id); // after sign-in; null at sign-out; without it nothing is kept
```

| #   | Rule                                                                                                                                                                                                                       |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Only sets with the annotation are kept (plus every `/meta`); `$with` only when each set in the query has it. Plain: the answers seen, same request again. `'all'`: the whole set, other filters, sort and search work too. |
| 2   | The service failing = no answer: `5xx` (maintenance included), no connection, the server's login refused → server `502` / `504` → kept rows, marked by `offlineInfo(rows)`; none kept → the read rejects with that error.  |
| 3   | Service `429` → server `429` → the read rejects (`STORE_THROTTLED`, `params.retryAfter`), no kept rows.                                                                                                                    |
| 4   | `'all'`: at most 5,000 rows, read at once; a service that pages them needs at most `maxPages` pages (default 100, option of `createODataSpace`), else only what was seen is kept.                                          |
| 5   | Sign-out, shared computers, `offlineOwner()`, options: https://db.atscript.dev/http/offline. Read it before marking a set.                                                                                                 |
| 6   | Browser client (`@atscript/odata-client`): no offline store; the annotation has no effect there.                                                                                                                           |

## Value-help controllers

```ts
import { ArbacResource } from "@aooth/arbac-moost"; // or any guard of yours
import { ODataReadableController, valueHelpControllers } from "@atscript/moost-odata";
import { Inherit } from "moost";

@Inherit() // required; the helper throws without it
@ArbacResource("sales.valueHelp") // one grant for every value-help route
export class SalesValueHelp<T extends TAtscriptAnnotatedType> extends ODataReadableController<T> {}

await space.connect(); // first
const own = [OrderSetController]; // every controller of this space you register
app.registerControllers(
  ...own,
  ...valueHelpControllers(space, { prefix: "api/vh", base: SalesValueHelp, own }),
);
await app.init();
```

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Call after `await space.connect()`, before `app.init()`. Throws before connect, for a fixed space (`createODataSpace({ service })`), for a write `base` (`ODataTableController`), for a `base` chain missing `@Inherit()`, and for a route made twice for the space (second call, same prefix, base of another name; refs differing only by `.`/`..`). One call per space and prefix; a same-named base again (dev reload) remakes its routes. Bases are told apart by name (nameless: by identity), so give the classes a factory makes distinct names; `disableDuplicatePath` is the guard that refuses duplicates at `app.init()`. |
| 2   | Without `own`: every value-help service set (v4 `Common.ValueListReferences`, RAP). With `own`: every `@ui.valueHelp` target of the `own` types (nested objects too), in-service or value-help service, minus sets an `own` class serves. OData v2 in-service lists need `own`.                                                                                                                                                                                                                                                                                                                                                       |
| 3   | Routes: `<prefix>/<service>/<EntitySet>` (in-service), `<prefix>/<service>/<VH reference path without ..>/<EntitySet>`. Never hard-code them: the parent's `/meta` carries them (`db.http.path`, `globalPrefix` included).                                                                                                                                                                                                                                                                                                                                                                                                            |
| 4   | Read-only: writes `404`; `$with` and relational filters `400 INVALID_QUERY`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 5   | **Reads as the technical user** (space `init`, session, language). Your guards on `base` + global interceptors are the only per-user check; with neither, the routes are open: every row and field the technical user reads (with `own`, an in-service set is served whole). Aooth: put `@ArbacResource` on `base` (class-name fallback `<EntitySet>ValueHelpController` repeats across services); ARBAC row/field scopes do not apply — per-set rules in `base` hooks (`this.boundType`).                                                                                                                                            |
| 6   | Pass **every** controller of the space in `own`: one left out over a helper-served set → two routes → Moost DB warns, publishes no path, no picker.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 7   | Not served: targets of targets, `@db.rel.FK` targets (declare those). Sets fixed at start (restart for a new reference). A route segment outside `[A-Za-z0-9_.~-]` → skipped, console warning. Targets match the live types by identity: a `@ui.valueHelp` re-pointed at an `annotate … as` copy gets no route — declare the copy's controller, pass it in `own`.                                                                                                                                                                                                                                                                     |
| 8   | **Two spaces need distinct service names.** Same name + same prefix → same routes the helper cannot see across spaces; Moost keeps both and runs the twin when the first one's guard throws → guard bypass and reads across spaces. Always create the adapter with `new MoostHttp({ router: { disableDuplicatePath: true } })`: `app.init()` then throws on any duplicate path.                                                                                                                                                                                                                                                       |
| 9   | Do not build a generic proxy controller or a generated `.ts` controller list instead — the helper is the supported form.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## Rows that belong to an owner

One field says whose a row is (sales organization, tenant)? Prefer this to hooks:

```atscript
// src/odata/sales-rules.as: import it before the controllers and space.connect()
import { Order } from './sales'

@db.table.ownedBy 'SalesOrg'
annotate Order {
    @db.column.collate 'binary'   // the app's word: the service compares it exactly
    SalesOrg
}
```

```ts
@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends OrderSetBase {
  protected override rowOwner() {
    return currentSalesOrg(); // ALL_OWNERS (@atscript/moost-db): every row, on purpose
  }
}
```

- One block per set that has the field; it must be required (`Nullable="false"`). Without `rowOwner()`, or a text field without `@db.column.collate 'binary'`: the app does not start.
- **Never write `@db.column.collate 'binary'` without checking the service**: `$filter=SalesOrg eq '<the owner in the other case>'`, and without its leading zeros, must answer no row. Else two owners can be one.
- Covers reads, `$with` and filters by a related row, creates (field filled in), updates, replaces, deletes, nested writes, foreign keys, generated operations on rows. Another owner's row: `404` or `matchedCount: 0`; an action's id `409` or skipped; another owner in a body `400` `OWNER_MISMATCH`; a foreign key to it `400` `FK_VIOLATION`.
- An override of an `op_…` that hands on a row the action was not asked for → `404`, before the call.
- A set without the field gives all rows: scope it with hooks (below). Its controller needs `rowOwner()` returning `{ SalesOrg: … }` when `$with` reaches sets with an owner. `valueHelpControllers`: `rowOwner()` on `base`.
- Not covered: operations without rows (unbound, on the collection): the service decides, so guard them. A set without ETags: a row that changes its owner between the check and the write is not noticed.
- Scripts: `space.getTable(T)` alone throws `OWNER_MISSING`; `.of("1000")`, `space.of({ SalesOrg: "1000" })`, `.ofAll()`.

## Your own base class

Shared hooks go into a class between yours and ours, marked `@Inherit()` (Moost passes routes and DI down only through it):

```ts
import type { FilterExpr, TDbWriteAction } from "@atscript/db";
import { notFoundError, type TDbControlsType, type TDbWriteGuardContext } from "@atscript/moost-db";
import { ODataTableController } from "@atscript/moost-odata";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import type { WithRelation } from "@uniqu/core";
import { Inherit } from "moost";

@Inherit()
export class SalesTable<T extends TAtscriptAnnotatedType> extends ODataTableController<T> {
  protected override transformFilter(filter: FilterExpr): FilterExpr {
    return { $and: [filter, { SalesOrg: currentSalesOrg() }] }; // own rows: reads, deletes, actions
  }
  protected override onWrite(action: TDbWriteAction, data: unknown): unknown {
    const stamp = (row: object) => ({ ...row, SalesOrg: currentSalesOrg() });
    return Array.isArray(data) ? data.map(stamp) : stamp(data as object); // array writes too
  }
  protected override async guardWrite(ctx: TDbWriteGuardContext<any>) {
    // update / replace: transformFilter does not reach them
    if (ctx.action === "insert" || ctx.action === "insertMany") return;
    // A row without its key has no filter: the table refuses it.
    const rows = ctx.rows.map((_, i) => ctx.filterFor(i)).filter((filter) => filter !== null);
    if (rows.length === 0) return;
    const filter = this.transformFilter({ $or: rows });
    const inScope = await this.table.findMany({ filter, controls: {} } as never);
    if (inScope.length < rows.length) throw notFoundError();
  }
  protected override validateControls(controls: Record<string, unknown>, type: TDbControlsType) {
    const error = super.validateControls(controls, type);
    if (error) return error;
    scopeRelations(controls.$with); // $with rows: transformFilter does not reach them
    return undefined;
  }
}

// Every level: `$with=Items($with=Product)`; a dotted `$with=Items.Product` arrives nested too.
function scopeRelations(relations: unknown): void {
  for (const relation of (relations ?? []) as WithRelation[]) {
    const scope = { SalesOrg: currentSalesOrg() };
    relation.filter = relation.filter ? { $and: [scope, relation.filter] } : scope;
    scopeRelations(relation.controls?.$with);
  }
}
```

Never scope writes by `onWrite` alone: without `guardWrite` an update of a foreign row stamps it into the caller's scope. Outside the scope: `/one`, `DELETE`, update, replace → `404`; an action's id → as an id of no row (`409`, or skipped). A scoped `DELETE` reads the row by key + scope, then deletes with that read's ETag (no ETag → a small window stays).

Child rows scoped by their parent (v4): `transformFilter` → `{ $and: [filter, { Order: { $some: { SalesOrg } } }] }`; the `guardWrite` above holds as it is. Also check in it the parent the rows name (`ctx.rows[i].OrderId`, inserts too) with a `findMany` on the parent table under its scope. v2 and to-many relations: `400` `REL_FILTER_NOT_SUPPORTED` on every request.

Related rows inside a write body never meet their own controller's hooks: keep generated types at no `@db.depth.limit` (refused, `400` `DEPTH_EXCEEDED`), or check them in the hooks of the controller that takes them ([relations.md](relations.md#relations-in-writes)).

Never scope only the first level of `$with`: the inner relations are then answered unscoped. A related set without the scoped property needs a scope of its own (by `relation.name`).

**What a row holds**: what its type declares, whatever the service sends. A type with fewer properties than its set (external view `@db.view 'Set'`, your own `@db.table` interface) or an `@db.ignore` field (no write sends it either) → the read names the declared ones in `$select`; undeclared (open-type) properties are left out; related rows, value-help routes and an insert's returned row alike. A `@db.writeOnly` field is neither asked for nor answered over HTTP; a `$select` of nothing else → the key and `__etag` (in a `$with` entry the key alone); one that both names and excludes (`a,-b`) → `400`. An optional complex value with a hidden field in it (`@db.writeOnly` / `@db.ignore`) is missing in the row when nothing else of it is left to show, also where the service sends `null` or `{}` → code finds `undefined`, never `null`; a required one stays `{}` (browser client: the same for `@db.ignore`). An operation's returned entities are cut the same way, `@db.writeOnly` fields too, but `hasField` / `transformProjection` do not run on them ([operations.md](operations.md)).

**What a `$select` returns** (both hosts): a row of the read itself (`query`, `pages`, `one`) is complete enough to show and save. A `$select` that names fields also returns the key, the currency/unit of a named amount (`@db.amount.currency.ref` / `@db.unit.ref`) and `__etag`; one that leaves out the currency or `__etag` (`{ currency_code: 0 }`) is followed, the key always comes. Everything else is literal: a `$with` entry returns exactly the fields its `$select` names → name the key and the currency there (`["ID", "price", "currency_code"]`); so does a table call (`space.getTable(X).findMany(…)`). The server does not add a currency or `__etag` it hides (`@db.writeOnly`, `hasField`); a `transformProjection` that returns its own list names them itself.

**Hide a field from some users**: `hasField` only refuses requests that name the field; it cuts no rows, so a read or a `$with` entry without a `$select`, or with an exclusion, still returns it. Pair it with `transformProjection` (rows of the read) and `validateControls` (related rows, every level), in the base class of all controllers:

```ts
type Select = UniqueryControls["$select"]; // @uniqu/core

protected override hasField(path: string): boolean { // "CreditLimit", "Customer.CreditLimit"
  return super.hasField(path) && !hiddenFields().includes(path.split(".").at(-1)!);
}
protected override transformProjection(select?: Select): Select {
  return this.withoutHidden(select, this.readable);
}
protected override validateControls(controls: Record<string, unknown>, type: TDbControlsType) {
  const error = super.validateControls(controls, type);
  if (error) return error;
  this.hideInRelations(controls.$with, this.readable); // and scopeRelations(controls.$with), if you scope
  return undefined;
}
private withoutHidden(select: Select, table: AtscriptDbReadable, at = ""): Select {
  if (Array.isArray(select) && select.length > 0) return select; // hasField refuses a hidden name in it
  // Only fields the table has: an exclusion of an unknown field is a 400.
  const fields = table.fieldDescriptors.filter((field) => !field.ignored);
  const hidden = fields.filter((field) => !this.hasField(at + field.path));
  return { ...select, ...Object.fromEntries(hidden.map((field) => [field.path, 0])) } as Select;
}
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
```

`hiddenFields()` names whole fields, not parts of an object. The key of the rows of the read always comes; a related key can be hidden. `/meta` still lists the field (prune it with `applyMetaOverlay`). A field no user may read: `@db.writeOnly`, no hooks. A hidden field (either way) turns off the service's `$search` on that table: `400`, and `/meta` says `searchable: false`; on a set the service cannot search, `@db.column.searchable` fields keep Moost DB's own search, without the hidden ones. A caller whom the hooks leave only host-computed fields gets those and the key; only a view without a key answers `400`.

A computed column: a view + `computeHost`, see [Views and computed columns](#views-and-computed-columns). Give read-only sets an `ODataReadableController` subclass with the same read hooks. On OData v2 a scoped relation is refused `400` `NOT_SUPPORTED`, never answered unscoped. Other Moost DB hooks (`guardWrite`, `applyMetaOverlay`, `returnRepresentation`, …) and Aooth's `@ArbacResource` work as on any Moost DB controller (atscript-db skill); `prepareRequest` too, but the bases implement it (the gone-set check): an override calls `await super.prepareRequest(ctx)` first.

## Views and computed columns

`ODataAdapter.supportsNativeViews()` is `false`: Atscript DB reads a managed view (`@db.view.for`) through its entity set, selecting the view's columns. A column the service lacks = a `@db.compute.host` field of a writable view, filled in the controller's `computeHost` (moost-db hook, atscript-db skill). The `.as` view: [browser-client.md](browser-client.md#views-and-computed-columns) (same file on both hosts).

```ts
import { TableController, type TDbComputeHostContext } from "@atscript/moost-db";
import { CoffeeRow } from "../model/coffee-row.as";

@TableController(CoffeeRow, "api/roastery/CoffeeRows") // the view: reads through it, writes to Coffees
export class CoffeesController extends CoffeesBase {
  // generated base of the set (or ODataTableController<typeof roastery.Coffee>)
  protected override async computeHost(
    rows: Partial<CoffeeRow>[],
    ctx: TDbComputeHostContext<CoffeeRow>,
  ) {
    if (!ctx.fields.has("soldKg") || rows.length === 0) return;
    const sold = await space.getTable(roastery.OrderItem).aggregate({
      filter: { coffee_ID: { $in: rows.map((row) => row.ID!) } },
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

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W1  | A `@db.view.writable` view takes `@TableController(View)` over the set's generated base (or `ODataTableController`); a read-only view `@ReadableController(View)` over `ODataReadableController`. The OData additions keep working on the entity set: `crud` pruning, `404` for a set gone live, refused operations, the generated `@DbAction`s (they run on the view's rows: identity is the table's).              |
| W2  | `computeHost` is required once the view has `@db.compute.host` fields (the controller fails to construct without it). Typed by the view even over a base typed by the table.                                                                                                                                                                                                                                         |
| W3  | The view declares `@db.space '<service>'` itself (interface annotations don't travel through `extends`) so the model token finds the space.                                                                                                                                                                                                                                                                          |
| W4  | Projection views only (filtered read-only views too). Joins, aggregates, `@db.view.having`, `@db.compute`, renamed fields, materialized → refused when the view is first got (`app.init()` for its controller): `View "X": ODataAdapter has no native views, so the view is read through its entry table — that works for projection views only (…)`. An external view (`@db.view 'Set'`, no `.for`) reads that set. |
| W5  | Host field in filter/`$sort`/`$groupBy`/`$having`/aggregate → `400` `FIELD_HOST_COMPUTED` (moost-db).                                                                                                                                                                                                                                                                                                                |
| W6  | In `valueHelpControllers`' `own`, a writable view's controller counts as its entity set's: no duplicate read-only controller; Moost DB publishes the view's route as the set's `db.http.path` (pickers open the view). The set has no route of its own then: read it through `client(View)`.                                                                                                                         |
| W7  | Get views after `await space.connect()` (model-token controllers do, at `app.init()`): a view got before keeps the saved structure ([live-metadata.md](live-metadata.md) #5).                                                                                                                                                                                                                                        |

## What `/meta` says (server)

- `crud`: exactly the allowed writes; every Moost DB query control except for grouping (below), even `count` on a set that cannot count.
- `filterOps`: operators the service allows per field; others refused `400` before any call.
- `groupable` and the grouping controls only where the set can aggregate; mandatory filters are not marked.
- `/pages` without `$sort` is ordered by key; refused on a set that cannot sort by its key.
- A view: Moost DB's `/meta` of the view; host fields `{ sortable: false, filterable: false, hostComputed: true, readOnly: true }`.
- The browser client's `meta()` can say more (count, aggregation): see [limitations.md](limitations.md#host-differences).

## Key imports

```ts
import { createODataSpace, ODataSpace, ODataAdapter, ODATA_SEARCH_INDEX } from "@atscript/db-odata";
import {
  ODataReadableController,
  ODataTableController,
  valueHelpControllers,
  basicAuth,
  refuseGoneEntitySet, // for a base of your own (ARBAC): prepareRequest
  refuseUnappliedSearch, // applySearchFallback
  allowedCrud, // buildCrud
} from "@atscript/moost-odata";
import { ReadableController, TableController, provideDbSpace } from "@atscript/moost-db";
import type { TDbComputeHostContext } from "@atscript/moost-db"; // computeHost of a view's controller
```

## References

| Domain                | File                                               | When                                        |
| --------------------- | -------------------------------------------------- | ------------------------------------------- |
| Live metadata         | [live-metadata.md](live-metadata.md)               | `connect()`, drift report, `copies`, limits |
| Credentials, sessions | [credentials-sessions.md](credentials-sessions.md) | Building `init`, `sessions`                 |
| Writes                | [writes.md](writes.md)                             | What each endpoint sends                    |
| Errors                | [errors.md](errors.md)                             | Status codes the controllers answer         |
| Value helps           | [value-helps.md](value-helps.md)                   | Which bindings a set is a target of         |

## See also

- https://odata.atscript.dev/guide/server · https://odata.atscript.dev/api/db-odata · https://odata.atscript.dev/api/moost-odata
- Moost DB controllers and hooks: https://db.atscript.dev/http/ (atscript-db skill)
