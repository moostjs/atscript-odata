# Browser client

`@atscript/odata-client` lets Atscript UI talk OData directly from the browser. `ODataClient` is a `ClientLike` of `@atscript/db-client`, so tables, filters, pickers and forms work with no Atscript server.

## Quick start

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
odata.connect().then(() => createApp(App).mount("#app"), showStartError); // showStartError: yours
```

React: `createRoot(document.getElementById("root")!).render(<App />)` in place of `createApp(App).mount("#app")` ([Vue and React](screens.md#vue-and-react)).

```ts
// vite.config.ts — same origin in development
server: { proxy: { "/sap": { target: "https://my-gateway.example.com", changeOrigin: true } } }
```

`<AsTableRoot url="/odata/sales/OrderSet">`; a client in code, typed by the generated type: `odata.client(sales.Order)` (URL from the type's `@db.space`/`@db.table`/`@odata.valueHelpService`; throws for a type that is no entity set of a registered service); its URL `odata.urlOf(sales.Order)`; from a URL `odata<typeof sales.Order>(url)` or `getDefaultClientFactory()<typeof sales.Order>(url)`. The second type argument is the write model (`client<T, W>`, `ODataClient<T, W>`, as db-client's `Client<T, W>`): `insert`/`update`/`replace`/`remove` typed by `W`, default db-client's `WriteOf<T>` (a `@db.view.writable` view's entity set type, else `T`); rarely passed ([Views](#views-and-computed-columns)).

## URL routing

| URL                                           | Client                                                        |
| --------------------------------------------- | ------------------------------------------------------------- |
| `<prefix>/<service>/<EntitySet>`              | `ODataClient` for that set (prefix default `/odata`)          |
| `<prefix>/<service>/<VH service>/<EntitySet>` | client for a value-help service set (factory writes it)       |
| `<prefix>/<service>/<view name>`              | a thin view's client, once the factory has seen the view type |
| anything else                                 | `fallback` (default: db-client `Client`)                      |

These URLs are names, never fetched; calls go to `baseUrl`. OData sets and your own Atscript DB tables mix in one app. A URL of a live service gets a client before the service is read; `db.http.path` is written into each entity set type once its service is connected.

## Registration (one per service)

| Option                                                                                       | Meaning                                                                                     |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `baseUrl`, `query`, `headers`, `credentials`, `dialect`, `merge`, `session`, `fetch`, `csrf` | Transport (table below)                                                                     |
| `model`                                                                                      | `model` of the generated model module                                                       |
| `types`                                                                                      | the whole generated module (`import * as sales`), after your `annotate` imports             |
| `name`                                                                                       | URL segment; default: the name the models were generated with                               |
| `copies`                                                                                     | `annotate X as Y` copies that annotate properties ([live-metadata.md](live-metadata.md) #4) |
| `language`, `entitySets`                                                                     | only without `model` (runtime mode)                                                         |
| `batch`                                                                                      | `false`: no auto-batching (every call alone); `{ maxParts }` (default 100)                  |
| `search`                                                                                     | `false`: searchable only where the metadata declares it ([dialects.md](dialects.md) #8)     |

The fixed form `{ name, service, types }` (an engine of `createODataService`) is for tests and tools only.

## Factory options (`createODataClientFactory`)

| Option       | Default                 | Meaning                                                       |
| ------------ | ----------------------- | ------------------------------------------------------------- |
| `services`   | required                | registrations                                                 |
| `prefix`     | `/odata`                | URL prefix                                                    |
| `fallback`   | db-client `Client`      | Creates the `ClientLike` for every other URL                  |
| `locale`     | `"accept-language"`     | Send Atscript UI's locale as `Accept-Language`, or `"ignore"` |
| `queryLimit` | `1000`                  | Rows `query()` returns without `$limit`; `0` = everything     |
| `call`       | one session per service | Session, headers and page limit of every call                 |

`factory.connect(name?)` reads now and resolves with the connections by name (`LiveServiceConnection`: `{ name, service, types, plan?, fast }`, no `drift`); clients connect on their first call anyway (one read shared).

## Transport options that matter in a browser

| Option        | Use                                                                              |
| ------------- | -------------------------------------------------------------------------------- |
| `baseUrl`     | Service root, absolute or root-relative, without `?…` (goes into `query`)        |
| `query`       | `{ "sap-client": "100" }`; sent with every call incl. CSRF fetch and `$metadata` |
| `headers`     | Static, or a function per request (refreshing bearer token)                      |
| `credentials` | `"include"` for cross-origin cookies (only if the service allows CORS)           |
| `dialect`     | `"sap"` / `"standard"`; default from `$metadata` ([dialects.md](dialects.md))    |
| `merge`       | `"tunnel"`: v2 `MERGE` as `POST` + `X-HTTP-Method` for proxies refusing the verb |
| `csrf`        | `false` for services without CSRF; `{ ttl }` to tune reuse                       |

## Runtime mode (no generated models)

```ts
const odata = createODataClientFactory({
  services: [
    {
      name: "sales",
      baseUrl: "/sap/opu/odata/sap/ZDEMO_ORDERS_SRV",
      entitySets: ["OrderSet", "CustomerSet"],
      language: "EN",
    },
  ],
});
setDefaultClientFactory(odata);
const { sales } = await odata.connect();
// sales.types.Order (no import); sales.plan.skipped = what the trailer would list
```

## What the client does

| `Client` member                                                       | `ODataClient`                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `meta()`, `metaEtag()`, `invalidateMeta()`, `getValidator()`          | Built from the live model, no request; same shape as Moost DB `/meta`. The first `meta()` after `invalidateMeta()` sends one `HEAD` of the service root: rejects with `TransportError` or `ClientError` 502/504 when the service is gone, any other answer is fine |
| `query()`, `count()`, `pages()`, `one()`                              | OData reads; `one()` → `null` for a missing entity                                                                                                                                                                                                                 |
| `insert()`, `update()`, `replace()`, `remove()`                       | OData writes where allowed ([writes.md](writes.md))                                                                                                                                                                                                                |
| `preflight(data, mode)`                                               | A write's checks, no request ([writes.md](writes.md#preflight))                                                                                                                                                                                                    |
| `aggregate()`                                                         | One v4 `$apply` ([aggregation.md](aggregation.md))                                                                                                                                                                                                                 |
| `geoSearch()`, `geoPages()`, `actionOnQuery()`, `countActionTarget()` | Reject: `ClientError` 400 `NOT_SUPPORTED`                                                                                                                                                                                                                          |
| `action()`, `getActionForm()`, `availableActions()`, `$actions`       | The set's bound operations: see [operations.md](operations.md#browser)                                                                                                                                                                                             |

## Rules

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Register the factory and mount after `odata.connect()` ([invariants.md](invariants.md) #6). After connecting the imports are live: `createAsFormDef(sales.Order)` builds from the live type.                                                                                                                                                                                                                           |
| 2   | Same origin or proxy; don't count on CORS from SAP systems.                                                                                                                                                                                                                                                                                                                                                            |
| 3   | The login is the browser's. A login page answered instead of data, or a redirect answering a write (a write is never followed) → `ClientError` 401 `UNEXPECTED_CONTENT`: send the user to sign in. A cross-origin redirect without CORS headers is a `TransportError` instead (CORS fails on the `3xx`).                                                                                                               |
| 4   | Session: `call.session` if given, else the registration's `session`, else one per service shared by its clients. Server process with several users: one factory per user, each with its own `session` (`createSession()`); a `headers` function, or `call.headers` with more than `Accept-Language` and trace headers, without one shares nothing there (no cookies, no token, no auto-batching).                      |
| 5   | Row order: a sort gets the missing key properties appended; `pages()` without sort/search is ordered by key — no overlap or skipped rows across pages.                                                                                                                                                                                                                                                                 |
| 6   | Server paging links are followed within one read, those of `$with`'s related rows and of an operation's collection answer included; more pages than `maxPages` (default 100) fails (`ClientError` 400 `INVALID_QUERY` on `$limit`), never a partial result.                                                                                                                                                            |
| 7   | Draft-enabled sets: saved rows only; writes (v4 and v2) run the draft steps, never inside a `$batch` (auto or `createBatch()`: run alone after it, in call order); an own draft is discarded and the save goes through (registration `draftLeftovers: "report"` → `409` conflict) ([drafts.md](drafts.md)).                                                                                                            |
| 8   | Labels come from the live `$metadata`, read in the models' `language` ([live-metadata.md](live-metadata.md) #1); `locale` only affects data calls (texts the service translates).                                                                                                                                                                                                                                      |
| 9   | Live read failures: rejects `connect()` and every call of the service's clients as a data call would (`ClientError` with status; 401 `UNEXPECTED_CONTENT` for a login page; `TransportError` for no answer / no `$metadata`). Not kept: the next call reads again (no reload after re-login). A hanging read is cancelled once every waiting call gave up by its `signal` (`connect()` and calls without one wait on). |
| 10  | An entity set the live service lacks: every call → `ClientError` 404 `NOT_FOUND`.                                                                                                                                                                                                                                                                                                                                      |
| 11  | **The browser runs on whatever the live service has**: no drift report, no `onDrift`, nothing logged. Code that uses a property the live service dropped fails at runtime; regenerate the models to find it ([live-metadata.md](live-metadata.md) "Browser: live as it is").                                                                                                                                           |
| 12  | `$select`: a list, or a map that only includes or only excludes (`{ Phone: 0 }`); empty (`[]`, `{}`) = every field; a map with both 1 and 0 → `ClientError` 400 `INVALID_QUERY`. Same on a Moost server, as is what comes along (key, currency, `__etag`): [server.md](server.md).                                                                                                                                     |

## Views and computed columns

A column the service lacks = a `@db.compute.host` field of a thin view; the factory fills it after each read with `odata.computeHost`. Concepts: Atscript DB's host-computed fields and writable views (atscript-db skill).

```atscript
// src/model/coffee-row.as
// Coffee comes from roastery.ui.as, which exports it with the app's hints, so they apply before CoffeeRow is used.
import { Coffee } from './roastery.ui'

@db.view 'CoffeeRows'
@db.view.for Coffee
@db.view.writable          // writes go to Coffees
@db.space 'roastery'
export interface CoffeeRow extends Coffee {
    @meta.label 'Sold'
    @db.compute.host 'ID'  // input(s) the computation reads
    soldKg?: number.int
}
```

```ts
// src/odata.ts, a statement after the factory
odata.computeHost(CoffeeRow, async (rows, ctx) => {
  // rows: Partial<CoffeeRow>[]; ctx.fields: Set of the host fields to fill
  if (!ctx.fields.has("soldKg") || rows.length === 0) return;
  const sold = await odata.client(roastery.OrderItem).aggregate({
    filter: { coffee_ID: { $in: rows.map((row) => row.ID!) } },
    controls: {
      $groupBy: ["coffee_ID"],
      $select: ["coffee_ID", { $fn: "sum", $field: "quantityKg", $as: "kg" }],
    },
  });
  const kg = new Map(sold.map((group) => [group.coffee_ID, group.kg]));
  for (const row of rows) row.soldKg = kg.get(row.ID!) ?? 0;
});
const url = odata.urlOf(CoffeeRow); // "/odata/roastery/CoffeeRows"
const coffees = odata.client(CoffeeRow); // reads CoffeeRow, writes typed by roastery.Coffee
```

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| V1  | Thin views only: `@db.view.for E` (E an entity set type of a registered service, not of a value-help service), `extends E` unchanged (`annotate` on inherited fields ok), every other top-level field `@db.compute.host` or `@db.ignore`. Refused (plain `Error` from `urlOf`/`client`/`computeHost`, and on first call against the live type): `@db.view.joins`, `.filter`, `.having`, `.materialized`, `@db.compute`, renamed/redeclared fields → serve those from a Moost server ([server.md](server.md#views-and-computed-columns)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| V2  | URL `<prefix>/<service>/<view name>` (`@db.view` arg, else the interface name), written into the view as `db.http.path`; `resolve()` → `{ service, entitySet, view }`. The factory knows a view only after `urlOf`/`client`/`computeHost` saw its type: a hand-spelled view URL before that goes to `fallback`. Always `odata.urlOf(View)`. A view name equal to an entity set of the service, or to another view, throws. An `annotate View as Copy` copy (of a copy too) that keeps the view's `@db.view` name, `@db.view.for` and other `@db.view.*` annotations is served as its view: the view's URL and client (`type`/`meta()` the view's, not the copy's labels), `computeHost(Copy, fn)` registers the view's computation. Use a copy for form labels (`createFormDef`); read/write through the view's client. A copy follows a live service only once served (`urlOf`/`client`/`computeHost`, before or after `connect()`): call `odata.urlOf(Copy)` once at startup when the service may differ from the saved `$metadata`. A copy that declares its own view (`@db.view 'CoffeeCards' export annotate CoffeeRow as CoffeeCard`) is that view: checked like any view, own URL, client, `meta()` labels and `computeHost`. |
| V3  | `computeHost(View, fn)`: `fn` is `THostComputeFn<Partial<Row>>` (`@atscript/db/meta`) = moost-db's `computeHost(rows, ctx)` minus server extras: one body for both hosts. Runs after `query`, `pages`, `one`, the `insert(…, { returning: true })` row (empty pages too); not for `count`, `aggregate`, `$with` rows, a `one` that finds nothing. Throwing on the insert row keeps the insert: `{ insertedId }` without `row`, a `console.warn`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| V4  | Inputs (`@db.compute.host 'ID'`) are selected for the computation and stripped again when `$select` left them out. Rows = the entity set's rows for the same `$select` ([server.md](server.md)) + host fields, only the selected parts of an object (`Address.City`). Leaving a member out of a collection (`{ "Addresses.City": 0 }`) → 400, as on the entity set. An object input reaches `fn` whole. `ctx.fields` = host fields named by `$select`, all without one; every other host field is stripped, even if `fn` set it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| V5  | A view with host fields and no `computeHost`: every call of its client (`meta` too) rejects `"CoffeeRows" declares @db.compute.host fields (soldKg): register their computation with odata.computeHost(CoffeeRow, fn)`. A view without host fields needs no registration; `computeHost` on it, on a non-view, or twice throws.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| V6  | `fn` runs as the signed-in user (second round trip after the page; its calls batch among themselves). What it throws is the read's error: catch inside `fn` to leave the column blank instead.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| V7  | Host field in a filter (an aggregate's `$where` too, `op: "filter"`), `$sort`, `$groupBy`, `$having`, an aggregate, a calendar bucket (`op: "bucket"`) or a grouped `$select` → `ClientError` 400 `FIELD_HOST_COMPUTED`, `params: { field, op }`, before any request. An aggregate alias named like a host field is fine in `$sort`/`$having`. Compiles: not caught by the types.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| V8  | `meta()`: host field `{ sortable: false, filterable: false, hostComputed: true, readOnly: true }` (`fields[p].readOnly`, no `@meta.readonly` in `type`), its input list in `type`; a host field whose input the live type lacks is dropped from `fields`, `type` and rows (named in `$select`: 400 `INVALID_QUERY`, entry `UNKNOWN_FIELD`). Keys, `__etag`, relations, actions are the entity set's; `crud` lists writes only for `@db.view.writable`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| V9  | `@db.view.writable`: writes go to the entity set, each item without the view's own top-level keys (a read row writes back as is). `odata.client(View)` types writes by the table (default write model `WriteOf<T>`): a view field in a write is a compile error. Not writable: every write `ClientError` 400 `NOT_SUPPORTED` (`… takes no writes (it is not @db.view.writable)`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| V10 | An owned view follows the live entity set on the slow path ([live-metadata.md](live-metadata.md) #5).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## Batching

Auto-batching is on by default (live registrations): the calls of one synchronous pass go out as one `$batch` on the next macrotask. The first load of a list, in Vue and in React, is one `$batch`: the page of rows and the filter bar's value lists.

```ts
// Explicit: writes all or none, a read next to them.
const batch = odata.createBatch(); // createBatch("sales") with several services
const cs = batch.changeset();
const a = orders.update({ ...rowA, Status: "R" }, { batch: cs });
const b = orders.update({ ...rowB, Status: "R" }, { batch: cs });
const page = orders.pages(q, 1, 20, { batch });
const settled = await batch.send(); // PromiseSettledResult per call, call order
```

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | One `$batch` per service root + session + headers. Each read its own part, **each write its own changeset** (a failing write rolls back nothing else). A pass of one call → a plain request.                                                                                                                                                                                                                                                                                                                                                  |
| B2  | Each call resolves/rejects exactly as alone (`null` for a missing row, its own `ClientError`, `VersionMismatchError` for a 412 part).                                                                                                                                                                                                                                                                                                                                                                                                         |
| B3  | Off: registration `batch: false`; per call `{ batch: false }` (also `odata.call(..., { batch: false })`); `$metadata` `Capabilities.BatchSupported` false; after a `$batch` 404/405/501 (calls re-sent alone, later passes unbatched for ten minutes, then `$batch` tried again).                                                                                                                                                                                                                                                             |
| B4  | Dependent requests never share a batch: a write's ETag pre-read goes first (alone), paging links / `/$count` fallback / the read after a 412 go after (alone; the paging links of several rows' related rows as one `$batch`).                                                                                                                                                                                                                                                                                                                |
| B5  | Atomic only through `batch.changeset()` (writes only). A refused changeset applied nothing and rejects **every** write in it with its one error, never read as the write's own: `404` → `ClientError` 409 `CONFLICT` (no `{0,0}`, no `NOT_FOUND`), `412` to an ETag → 503 `SERIALIZATION_FAILURE` (no retry alone, no `VersionMismatchError`: re-read the rows, send the batch again), `412` to `*` as `404`, other statuses (a `412` to no If-Match included) as alone. A write on the batch itself is a changeset of one: answers as alone. |
| B6  | With `{ batch }` / `{ batch: cs }`: array writes, a value-help service's set (other root), another session or locale → `TypeError` before any call. `send()` twice, or a call after it went out → throws.                                                                                                                                                                                                                                                                                                                                     |
| B7  | Reads given a batch go **before** its writes (a write validates its payload first): never read back a row written in the same batch. Auto-batching: a write still importing the validator (the first one) misses the pass; `getValidator()` once lets it join, the order stays reads first.                                                                                                                                                                                                                                                   |
| B8  | `send()` waits for every call given the batch (connection, validation, pre-read) before sending; an explicit batch is never re-sent call by call: to a service without `$batch` every call rejects `ClientError` 400 `NOT_SUPPORTED` (never a missing row).                                                                                                                                                                                                                                                                                   |
| B9  | `batch` is typed by `ODataClientCallOptions`, the third type parameter of db-client's `ClientLike`: the factory's clients are `ClientLike<T, W, ODataClientCallOptions>`. A variable typed `ClientLike<T>` / `Client<T>` doesn't take it (no augmentation) — type it `ClientLike<T, T, ODataClientCallOptions>` for a concrete table type, `ClientLike<T, WriteOf<T>, ODataClientCallOptions>` in generic code (a `ClientLike<T>` assigns without a cast). Only `ODataClient` reads it; a fallback `Client` ignores it.                       |
| B10 | A RAP value-help service is its own root → its own batch. A fixed registration batches as its engine was created (`batch: { auto: true }`). The Moost server never auto-batches.                                                                                                                                                                                                                                                                                                                                                              |
| B11 | A read whose URL is over 4,096 chars (a filter of ~100 UUID keys) goes as a `$batch` of its one request, alone or auto-batched, paging links too; same answer as the GET. Both hosts. With `$batch` off (B3, server `batch: false`) it goes as a GET, which a service may refuse (`414`).                                                                                                                                                                                                                                                     |

## Key imports

```ts
import {
  createODataClientFactory,
  ODataClient,
  buildMeta,
  toClientError,
  DEFAULT_ODATA_PREFIX,
  DEFAULT_QUERY_LIMIT,
} from "@atscript/odata-client";
import type {
  LiveServiceConnection,
  LiveServiceRegistration,
  ODataClientBatch,
  ODataClientCallOptions,
  ODataClientChangeset,
  ODataClientFactory,
} from "@atscript/odata-client";
import type { THostComputeFn } from "@atscript/db/meta"; // the type of a computeHost function
import { createSession } from "@atscript/odata";
import { setDefaultClientFactory, getDefaultClientFactory } from "@atscript/ui";
```

## References

| Domain        | File                                 | When                                                                              |
| ------------- | ------------------------------------ | --------------------------------------------------------------------------------- |
| Deploy        | [deploy-bsp.md](deploy-bsp.md)       | Serving the app from an SAP ABAP system (BSP): `bspApp()`, hash routes, dev proxy |
| Live metadata | [live-metadata.md](live-metadata.md) | Fast/slow path, a changed service, `language`, `copies`, limits                   |
| Writes        | [writes.md](writes.md)               | Insert/update/delete, `__etag`                                                    |
| Errors        | [errors.md](errors.md)               | Catching `ClientError` and friends                                                |
| Dialects      | [dialects.md](dialects.md)           | Case-insensitive filters, SAP CAP vs SAP Gateway/RAP                              |
| Type safety   | [type-safety.md](type-safety.md)     | Typing writes, aggregate rows, decimals; what compiles but fails                  |
| Limitations   | [limitations.md](limitations.md)     | Before promising a joined or filtered view in the browser                         |

## See also

- https://odata.atscript.dev/guide/browser-client · https://odata.atscript.dev/api/odata-client
