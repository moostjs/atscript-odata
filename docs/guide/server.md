---
outline: deep
---

# Moost Server

A [Moost server](./atscript-primer#moost) of yours stands between the page and the OData service. It serves each entity set through the REST controllers of [Atscript DB](https://db.atscript.dev/http/), so the page sees a plain Atscript DB backend, and your own users and rules go there. [Add a Moost Server](./moost-quick-start) builds a first one step by step.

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

- **[`@TableController`](https://db.atscript.dev/http/)** and `@ReadableController` are Moost DB's decorators: each serves the table of one type at a path, with or without the writes.
- **`provideDbSpace`** registers the space under the name the types carry in [`@db.space`](./annotations#db-space). That is how a controller finds its table.
- **`init`** holds the server's own login for the service. Your server checks its users itself, and the service never sees them: see [Credentials and Sessions](./credentials-sessions).

[Installation](./installation#moost-server-build) has the compiler options that the decorators need. Each set is then served with these endpoints, the writes only by an `ODataTableController`:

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

`/meta` describes the set: its fields, its labels and what it can do. Atscript UI builds its tables and forms from it: `<AsTableRoot url="/api/sales/OrderSet">` needs no client factory of its own.

## Connecting

`await space.connect()` reads the live `$metadata` and the value-help documents the build recorded, with the space's own `init`, and makes the generated types live (see [Live Metadata](./live-metadata)).

- **Call it once, before `app.init()`**, where Moost creates the controllers: they read the structure of their tables then.
- **When the read fails**, `connect()` rejects and the app does not start: with the `ODataError` of the read, or the parser's `Error` for an answer that is no `$metadata`.
- **What changed in the service** since your build goes once to the space's `logger`, else to `console.warn`: see [Drift report](./live-metadata#drift-report).
- **The server reads once, at start.** Restart it to pick up a changed service.
- **`connect(init)`** reads with other credentials than the space's `init`, for this read only.

## The space

`createODataSpace` returns an `ODataSpace`, an Atscript DB `DbSpace` whose tables are the entity sets. A type reads the entity set its [`@db.table`](./annotations#db-table) names.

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
| `batch`               | `{ maxParts }`, the most requests one `$batch` carries (default 100); `false` sends no `$batch` at all                                                                                                                                                                   |
| `search`              | `false`: a set is searchable only where the metadata declares it (see [Search](./dialects#search-on-v4-services))                                                                                                                                                        |
| `unwritable`          | `"reject"`: a write that carries a property it may not set is answered `400` `FIELD_NOT_WRITABLE` (default `"strip"`: dropped; see [What the Service Maintains](./maintained-fields))                                                                                    |
| `logger`, `onClose`   | As on any `DbSpace`                                                                                                                                                                                                                                                      |

A controller binds by the type, as above, or by a table of the space (`space.getTable(sales.Order)`): see [controller binding](https://db.atscript.dev/http/). Without a path the route is the entity set's name (`/OrderSet`).

- **One space per service**, registered under the service's name. A relation is read only between tables of the same service.
- **Each request's calls go out as it makes them**, with its credentials. A `$batch` is sent for the rows of one call: a db action on several rows ([Several Rows](./operations-rows)) and an insert of several rows ([Writes](./writes#several-rows-at-once)). With `batch: false` these go one call per row, with the same answers; an action whose rows are applied all or none is then refused, `400` `NOT_SUPPORTED`. When one read needs several further requests for its [related rows](./relations), they go as one `$batch` too.
- **A read too long for a GET** (a URL over 4,096 characters) goes out as a `$batch` of its one request; with `batch: false`, as a GET.
- **A query too long for an address of your server** (over 7,000 characters) comes from Atscript DB's client as a [`POST`](https://db.atscript.dev/http/query-syntax#long) to the same route, from Atscript DB 0.1.260 on. It gets the answer of the GET, with every rule of your controller. The service may have a limit of its own for the number of conditions; above it, your server answers `502`.

::: warning Never sync a schema over the OData space
The service owns its schema. In an app that also syncs a database of its own with `asc db sync`, keep the generated files out of it with the `db.exclude` option of the Atscript config (`exclude: ["src/odata/**"]`), or sync creates tables for the OData types. See [scoping sync](https://db.atscript.dev/sync/configuration#scoping-sync-to-specific-files). With Atscript DB's model manifest, sync your own database from its own group (`modelsBySpace.default`), not from `atscriptModels`.
:::

## The two base classes

| Class                     | Endpoints                                      | For an entity set the service        |
| ------------------------- | ---------------------------------------------- | ------------------------------------ |
| `ODataReadableController` | `/query`, `/pages`, `/one`, `/meta`            | lets you read                        |
| `ODataTableController`    | the same, and `POST`, `PUT`, `PATCH`, `DELETE` | lets you create, change or delete in |

They are Moost DB's controllers with these additions:

- **Only the writes the set allows.** `/meta` lists them in `crud`, so Atscript UI shows no button for the others. Another write is refused before any request with `400` `NOT_SUPPORTED`, naming why. A set that takes no write at all is served the same way: its reads work.
- **`$search`** on a set the service cannot search is refused with `400`. Moost DB itself would answer the rows unsearched.
- **A set the live service dropped** answers `404` (see [below](#sets-gone-or-changed-live)).
- **Operations**: a db action per operation of the service, on bases the plugin generates (see [Operations](./operations)).

An `ODataReadableController` has no write routes: a write answers `404`. A [draft-enabled set](./drafts) takes its writes as any other, and a type you mark [`@db.table.appendOnly`](./annotations#db-table-append-only) takes inserts only (`400` `INSERT_ONLY`). When the service fails, every Moost DB controller answers `502`, `504` or `429` and logs it (see [Errors](./errors#server-answers)).

## Reads without a network {#offline}

A page in front of a Moost server can go on showing rows when the network or the service is away. The browser then keeps rows it has read, for the sets you allow. You allow a set in your own `.as` file, next to the generated one:

```atscript
// src/odata/sales-offline.as
import { Order, Customer } from './sales'   // the generated file

@db.http.offline
annotate Order {}

@db.http.offline 'all'
annotate Customer {}
```

Import the file in the server's entry, before the controllers and `space.connect()`: `import "../odata/sales-offline.as"`.

[`@db.http.offline`](./annotations#db-http-offline) says that the rows of this entity set may lie on the user's device. It keeps the answers the user has seen: the same query with the same filter and page works again without a network. With `'all'` the page loads the whole set, and other filters, sorting and search work on that copy too. Nothing of the other sets is kept but their `/meta`, and rows read with `$with` only when each set in the query has the annotation.

In the page, give the clients a store and say who is signed in:

```ts
import { Client } from "@atscript/db-client";
import { createOfflineStore } from "@atscript/db-client/offline";
import type { Order } from "../odata/sales.as";

const offline = createOfflineStore();
const orders = new Client<typeof Order>("/api/sales/OrderSet", { offline });

await offline.setUser(user.id); // after sign-in; setUser(null) at sign-out deletes everything
```

Without `setUser()` nothing is kept. What it does, how the page can tell old rows from new ones, and what a shared computer means for your data: [Work Offline](https://db.atscript.dev/http/offline) in the Atscript DB docs. Read it before you allow a set.

What is special about an OData service behind the server:

- **A failing service counts as no answer.** When it answers `5xx` (maintenance included), refuses the server's login or cannot be reached, your server answers `502` or `504`, and the page shows the rows it has kept. `offlineInfo()` tells you that they are old. A read with no kept rows fails with that error, and `params.retryAfter` on its entry names the wait if the service named one.
- **A `429` does not.** When the service throttles your calls, your server answers `429` too: the read fails, with the wait in `params.retryAfter` if the service named one, and no kept rows are shown.
- **`'all'` is for small sets**: at most 5,000 rows, read in one go. If the service sends them in pages, the read follows at most `maxPages` of them (100, an option of `createODataSpace`). A set that takes more is kept as without `'all'`: only what the user has seen.
- **Writes and operations** always need the network and the service.

The [browser client](./browser-client), which works without a server of yours, has no offline store.

## Sets gone or changed live

The server starts also when the live service differs from your build:

- **An entity set the service no longer has**: every endpoint of its controller, `/meta` included, answers `404` `NOT_FOUND` before any request. So does the controller of a [view](./computed-columns) of it. The other sets are served without the relations, foreign keys and value helps that led to it.
- **A set it no longer lets you write to**: the refused writes are gone from `crud`, and answer `400` `NOT_SUPPORTED`.
- **A property that changed**: validation and `/meta` follow the live type.
- **An operation that changed or is gone**: its route answers `500` or `404` ([When the service changes](./operations-server#when-the-service-changes)).

Regenerate the models to build against the live service.

## Testing

Every Moost HTTP application of a process registers its routes in one shared router. A test file that boots a second application at the same paths gets the handlers of the first: call `clearGlobalWooks()` (from `moost`) before creating each application, or give each a `Wooks` instance of its own.

A generated module holds one live version per process (see [Live Metadata](./live-metadata#limits)): a test that connects it to other documents than an earlier test needs a fresh import of the module, as Vitest gives each test file.

## Next steps

- [Value-help Controllers](./value-help-controllers): serve the lists that the pickers read.
- [Your Own Rules](./own-rules): limit rows, stamp writes and hide fields per user. One field says whose a row is? Then an annotation and [`rowOwner()`](./own-rules#row-owner) are enough.
- [Operations on a Moost Server](./operations-server): the service's actions as buttons and routes.
- [Scripts and Jobs](./scripts-and-jobs): the same space without a server.
- API: [`@atscript/moost-odata`](/api/moost-odata), [`@atscript/db-odata`](/api/db-odata).
