---
outline: deep
---

# Browser Client

`@atscript/odata-client` lets Atscript UI talk to an OData service directly from the browser. Its `ODataClient` has every member of the `Client` of `@atscript/db-client` (it is a `ClientLike`), so tables, filters, value-help pickers and forms work with no Atscript server in between.

::: code-group

```ts [Vue]
// src/main.ts
import { createODataClientFactory } from "@atscript/odata-client";
import { setDefaultClientFactory } from "@atscript/ui";
import { createApp } from "vue";
import App from "./App.vue";
import * as sales from "./odata/sales.as";
import { model } from "./odata/sales.model.gen";
import "@unocss/reset/tailwind.css";
import "virtual:uno.css";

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
odata.connect().then(() => createApp(App).mount("#app"), showStartError);
```

```tsx [React]
// src/main.tsx
import { createODataClientFactory } from "@atscript/odata-client";
import { setDefaultClientFactory } from "@atscript/ui";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import * as sales from "./odata/sales.as";
import { model } from "./odata/sales.model.gen";
import "@unocss/reset/tailwind.css";
import "virtual:uno.css";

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
odata
  .connect()
  .then(() => createRoot(document.getElementById("root")!).render(<App />), showStartError);
```

:::

`sales` is the generated [`.as` module](./atscript-primer#atscript) and `model` its model module ([Generating Models](./generating-models#what-is-generated)). Atscript UI asks a [client factory](https://ui.atscript.dev/api/ui#client-factory) for the client behind each URL, and `setDefaultClientFactory(odata)` makes the OData factory that source. `showStartError` stands for your own code: what the page shows when the service cannot be read. A table of `OrderSet` is then `<AsTableRoot url="/odata/sales/OrderSet">`, and every value help that targets an entity set of the service works without further setup.

## Connecting

A registration with `model` and `types` is live: the factory reads the service's `$metadata` (and its value-help documents) at runtime and makes the generated types live, as [Live Metadata](./live-metadata) describes.

- **`odata.connect()`** reads every live service now (`connect("sales")` reads one) and resolves with the connections by service name: `{ name, service, types, plan?, fast }`. Mount the app after it, so every type the app hands Atscript UI is the live one.
- **The browser runs on whatever the live service has.** It reports no drift and logs nothing about a change; code that uses a property the live service dropped fails at runtime (see [In the browser](./live-metadata#in-the-browser)).
- **The imports are live** once connected: `createAsFormDef(Order)` with `Order` imported from `./odata/sales.as` builds the form from the live type.
- **The clients connect on their first call anyway**, and all clients of a service share one read. An app that skips `connect()` still gets correct data calls; only a type it used before the connection is the saved one.
- **Before the read**, a URL of a live service already gets a client. An entity set the live service lacks answers every call with `ClientError` 404 `NOT_FOUND`.
- **A failed read is not kept**: the next call reads again, so a user who signs in again needs no reload. A failure rejects `connect()` and every call of the service's clients as a data call would: a `ClientError` with the service's status, `401` `UNEXPECTED_CONTENT` for a login page, a `TransportError` when nothing answers or the answer is no `$metadata`.
- **A read that hangs is cancelled when nobody waits for it any more**: give your calls a `signal` (`{ signal: AbortSignal.timeout(10_000) }`), and once all waiting calls have given up, the next one reads again.

The read goes out with the browser's login, like every call: the user must be allowed to read the service's `$metadata`.

## How URLs are routed

Atscript UI names every data source by a URL and asks its client factory for a client. The OData factory answers:

- `<prefix>/<service>/<EntitySet>` (default prefix `/odata`) with an `ODataClient` for that entity set;
- `<prefix>/<service>/<value-help service>/<EntitySet>` with a client for a set of a value-help service (see [Value Helps](./value-helps#value-help-services)); each segment is URI-encoded, and the factory writes these URLs itself;
- `<prefix>/<service>/<View>` with a client that reads a view of one of the service's entity sets, once the factory has seen the view's type (see [Views and computed columns](#computed-columns));
- every other URL with the `fallback`, by default a plain `@atscript/db-client` `Client`. One app can mix OData entity sets with tables of its own Atscript DB backend.

These URLs are names. Nothing is fetched from them: the client calls the service at the registration's `baseUrl`.

### Typed clients

In code, ask the factory for the client of a generated type instead of spelling a URL. The URL is the one the factory serves the type at, under its registration's name (before a live service is connected, read from the type's own [`@db.space`](./annotations#db-space), [`@db.table`](./annotations#db-table), and [`@odata.valueHelpService`](./annotations#odata-valuehelpservice) for a set of a value-help service), and the client is typed by the type: a misspelled field in a filter, a selection, a write or a row is a compile error.

```ts
const orders = odata.client(sales.Order); // ODataClient<typeof sales.Order>
const open = await orders.query({ filter: { Status: "O" }, controls: { $select: ["OrderId"] } });

const url = odata.urlOf(sales.Order); // "/odata/sales/OrderSet": what Atscript UI components take
const typed = odata<typeof sales.Order>(url); // the same client from a URL, typed by the argument
```

A `$select` works as on a Moost server: it names the fields to read, or as a map the ones to leave out (`{ Status: 0 }`). The key, the currency of an amount and the version token come along: see [What a `$select` returns](./server#select). An empty one reads every field, and a map that does both is refused with `ClientError` 400 `INVALID_QUERY`.

`client(type)` and `urlOf(type)` throw for a type that is no entity set type (no `@db.table`), one of a service the factory does not register, and, once the service is connected, one of an entity set the live service does not have. `urlOf(service, entitySet, valueHelpService?)` still answers a URL by name, or `undefined`. What the compiler checks in these calls, and what it does not: [Type Safety](./type-safety).

The second type argument is the write model, as in db-client's [`Client<T, W>`](https://db.atscript.dev/http/client#write-model): `client<T, W>(type)` types the reads by `T` and `insert`, `update`, `replace` and `remove` by `W`, which defaults to db-client's `WriteOf<T>`: the entity set's type for a [`@db.view.writable`](./annotations#db-view-writable) view, whose writes go to its entity set (see [Typed writes](#reads-and-writes-through-a-view)), the type itself for any other. You rarely pass it.

Once a service is connected, the factory writes each entity set's URL into its type as [`db.http.path`](./annotations#db-http-path). That is how Atscript UI finds the target of a foreign key or a [`@ui.valueHelp`](./annotations#ui-valuehelp) binding, in a served type and in a compiled one. So **register the factory and connect before the first table or form**. A type object carries one URL: registering it with a second factory re-points it there.

## Registration options

| Option                   | Meaning                                                                                                                                                            |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `baseUrl`, `query`, …    | Where and how the service is called: see [Reaching the service](#reaching-the-service)                                                                             |
| `model`                  | The `model` of the generated model module                                                                                                                          |
| `types`                  | The whole generated module (`import * as sales from "./odata/sales.as"`), imported after your own [`annotate`](./atscript-primer#how-atscript-odata-uses-it) files |
| `name`                   | The service's URL segment. Default: the name the models were generated with                                                                                        |
| `copies`                 | Your `annotate … as` [copies](./atscript-primer#how-atscript-odata-uses-it) that annotate properties (see [Live Metadata](./live-metadata#your-annotate-blocks))   |
| `session`                | The session the service's clients make their calls with (see [Sessions and CSRF](#sessions-and-csrf))                                                              |
| `batch`                  | `false` sends every call alone; `{ maxParts }` caps the requests of one `$batch` (default 100). See [Batching](#batching)                                          |
| `search`                 | `false`: a set is searchable only where the metadata declares it (see [Search](./dialects#search-on-v4-services))                                                  |
| `language`, `entitySets` | Only without `model`: the language to read the document in, and the entity sets to build (see [Without a build step](#without-a-build-step))                       |

Signatures are in the [API reference](/api/odata-client#liveserviceregistration).

## Factory options

| Option       | Default              | Meaning                                                                                                                                                                                                           |
| ------------ | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services`   | required             | One registration per OData service                                                                                                                                                                                |
| `prefix`     | `/odata`             | URL prefix of the OData entity sets                                                                                                                                                                               |
| `fallback`   | a db-client `Client` | Creates the client (any `ClientLike`) of every other URL                                                                                                                                                          |
| `locale`     | `"accept-language"`  | Send Atscript UI's locale as `Accept-Language`, or `"ignore"` it                                                                                                                                                  |
| `queryLimit` | `1000`               | Rows `query()` returns without a `$limit`; `0` reads everything                                                                                                                                                   |
| `call`       | none                 | Session, headers and page limit of every OData call. Without a session in it, a service's calls use its registration's `session`, else one session the service's clients share (its value-help sets' clients too) |

A service registered twice is refused. See [`createODataClientFactory`](/api/odata-client#createodataclientfactory).

## Without a build step

A registration without `model` and `types` builds the types from the live document, in memory:

```ts
import { createODataClientFactory } from "@atscript/odata-client";
import { setDefaultClientFactory } from "@atscript/ui";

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
// sales.types.Order, sales.plan.skipped
```

The app waits for the document before its first screen and cannot import the types: it takes them from the connection. `plan.skipped` lists what the types do not express, as the trailer of a generated file does. Prefer generated models for anything you ship; runtime mode suits tools and prototypes.

## Reaching the service

The browser calls the service at `baseUrl`, so it must be reachable from the page:

- **Same origin.** Serve the app from the system's own web server (for an SAP® ABAP® system: [Deploy into an SAP system (BSP)](./deploy-bsp)), or put both behind one reverse proxy. In development, proxy the service path in Vite (`server.proxy`), as the [Quick Start](./quick-start#_5a-browser-client) does; against a system with single sign-on, use the dev proxy of [`bspApp()`](./deploy-bsp#develop-against-your-sap-system), which takes a session cookie.
- **Cross-origin** needs the service to allow it (CORS), which most SAP® Gateway systems do not. Pass `credentials: "include"` in the registration when it does and the login travels in cookies.

The transport options of a registration:

| Option        | Use                                                                                                |
| ------------- | -------------------------------------------------------------------------------------------------- |
| `baseUrl`     | The service root, absolute or root-relative                                                        |
| `query`       | Query options for every call, the `$metadata` read included, such as `{ "sap-client": "100" }`     |
| `headers`     | Static headers, or a function called per request (a bearer token you refresh, for example)         |
| `credentials` | Passed to `fetch` (`"include"` for cross-origin cookies)                                           |
| `dialect`     | `"sap"` or `"standard"`; by default the one the `$metadata` fits (see [Dialects](./dialects))      |
| `merge`       | `"tunnel"` sends OData v2 `MERGE` as `POST` with `X-HTTP-Method`, for proxies that refuse the verb |
| `fetch`       | The `fetch` to call: for tests, or a wrapper that logs                                             |

The login is the browser's: whoever is signed in to the system (or redirected through single sign-on) is the user the service sees and authorizes. A cookie belongs to the host that set it, so a single sign-on login does not reach a page on `localhost` through a dev proxy: [give the proxy a session cookie](./deploy-bsp#develop-against-your-sap-system). When the service answers with a login page instead of data, or with a redirect where a write was sent (a write is never followed to another address), the client throws a `ClientError` with status `401`, so the app can send the user to sign in again. That holds for a same-origin call and a redirect that carries CORS headers; a redirect to another origin without them is a network error (`TransportError`), since the browser checks CORS on the `3xx` first.

## Sessions and CSRF

Every call is made with a session, so the CSRF token a write needs is fetched once and reused. The session is the `session` of the factory's `call` option when it names one, else the `session` of the registration, else one per service that all its clients share. In a browser the cookies themselves are the browser's.

The client also runs in Node. In a server process that calls for several users (server-side rendering, for example), create one factory per user, each with a `session` of its own (`createSession()` of `@atscript/odata`). Without a session, calls that may act for different users share nothing there: no cookies, no CSRF token, no auto-batching. Those are the calls of a registration whose `headers` is a function, and of a client or factory whose `call.headers` hold more than `Accept-Language` and trace headers (`Authorization`, for example).

## Batching

The clients batch by default, as UI5 does. The calls made in one synchronous pass (the value lists of a filter bar or a form, the figures of an overview page) go out as one OData `$batch` on the next macrotask, instead of one request each:

```ts
// One POST $batch, three parts: the page and two value lists.
const [page, customers, currencies] = await Promise.all([
  odata.client(sales.Order).pages({ filter: { Status: "O" } }, 1, 20),
  odata.client(sales.Customer).query({}),
  odata.client(sales.Currency).query({}),
]);
```

- **Each call answers what it would alone**: its rows, `null` for a missing entity, its own `ClientError`. A read is a part of its own and each write a changeset of its own, so a write that fails rolls back no other call.
- **The first load of a list** is one `$batch` in a Vue app: the page of rows and the value lists of the filter bar. A React app sends the page of rows as a request of its own, and the value lists in a `$batch` after it.
- **A pass with one call** goes out alone, as a plain request. So does what a call sends after its first answer: a paging link, the `/$count` of a read answered without its count, the read of a row after a `412`. Only the paging links of several rows' related rows go out together, as a `$batch` of their own.
- **A read whose URL is longer than 4,096 characters** goes out as a `$batch` of its one request, alone or not, paging links too: SAP Gateway and the proxies in front of it refuse long request lines (SAP documents 8,000 characters for an OData V4 URL), and a filter of 100 UUID keys is about 7,500. It answers as the GET would. Not with the opt-outs below: such a read then goes as a GET.
- **One `$batch` per service root, session and headers.** On SAP Gateway a page and the value lists of its own service share one; a RAP service reads its value helps from value-help services, each at its own root, so each gets a batch of its own.
- **A write validates its payload first**, and reads it before writing where it carries no `__etag` (see [Writes](./writes#version-tokens)): it joins the pass in which it is ready.
- The `$batch` request is a write: the first one of a session fetches the CSRF token, which is then reused for 15 minutes.
- **A write to a draft-enabled set never joins a batch**, auto-batched or given one, changesets included: its steps depend on each other's answers, so it runs alone after the batch, in call order, and is not atomic with the batch's other writes ([Draft-enabled Sets](./drafts#limits)).
- **A call of several rows makes its own `$batch`**: an array `insert` (a changeset per row, see [Writes](./writes#several-rows-at-once)) and an action on several rows (see [Operations](./operations#several-rows)). The registration's `batch: false` sends their rows one by one too; an array `insert` given `{ batch: false }` as well.

**Opt-outs.** Batching is off

- for a service registered with `batch: false`: `services: [{ baseUrl, model, types: sales, batch: false }]`;
- for a call given `{ batch: false }`: `client.query(q, { batch: false })`;
- for a service whose `$metadata` says `Capabilities.BatchSupported` is false;
- from the first `$batch` a service answers `404`, `405` or `501` (it has no batch endpoint), auto-batched or of a call of several rows: the calls of that batch are sent again one by one, with the answers they get alone (a `changeSet` action's are not: it is refused, `400` `NOT_SUPPORTED`), and later calls go out unbatched, the rows of a call of several rows one by one, for ten minutes: then a `$batch` is tried again.

The browser's network tab shows `$batch` requests instead of single ones; `batch: false` restores them while you debug.

::: tip See it live
Open the network tab on the [Overview](https://browser.demo.odata.atscript.dev/) of the browser app: three grouped reads and a function call go out as one `$batch`. Code: [`OverviewScreen.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/screens/OverviewScreen.vue) (the calls) and [`src/odata.ts`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/odata.ts) (the factory).
:::

**Grouping calls on purpose.** `odata.createBatch()` (name the service when several are registered) collects the calls you give it, and `batch.changeset()` makes writes that are applied all or none:

```ts
// first, second: rows read before, with their __etag
const batch = odata.createBatch();
const changes = batch.changeset();
const orders = odata.client(sales.Order);
const released = orders.update({ ...first, Status: "R" }, { batch: changes });
const closed = orders.update({ ...second, Status: "C" }, { batch: changes });
const page = orders.pages({ filter: { Status: "O" } }, 1, 20, { batch });
const results = await batch.send(); // one PromiseSettledResult per call, in call order
```

- Each call returns its usual promise, which settles once the batch is sent, as the call alone would.
- A changeset the service refuses applied nothing, and every write in it rejects with the changeset's one error, never read as its own: a `404` is `ClientError` 409 `CONFLICT` (no write answers `{ matchedCount: 0 }` or `NOT_FOUND`), a `412` is 503 `SERIALIZATION_FAILURE` (a row changed since it was read; no write is sent again alone, none is a `VersionMismatchError`): read the rows again and send the batch again. Any other status is what the write alone would get.
- `send()` waits for every call given the batch until its request is queued: its validation, the service's connection, and a pre-read it needs first (which goes out alone, before the batch).
- The reads given a batch go before its writes, since a write validates its payload first: don't read back a row written in the same batch.
- A changeset takes writes only; an array `insert`, `update` or `replace`, a set of a value-help service (another root), and a call whose session or headers differ from the first one's (another locale) are refused with a `TypeError`, before any call.
- A batch is sent once: `send()` again, or a call given it after it went out, throws.
- An explicit batch is sent as a `$batch` whatever the service declares, and never again call by call: to a service without a batch endpoint every call rejects with `ClientError` 400 `NOT_SUPPORTED` (never a missing row).

**Typing `batch`.** It is an option of the client's own call options, [`ODataClientCallOptions`](/api/odata-client#odataclientcalloptions): the factory's clients (`odata.client(sales.Order)`, `odata<T>(url)`) are `ClientLike<T, W, ODataClientCallOptions>` of `@atscript/db-client` and take it. db-client's options are not extended, so a variable typed `ClientLike<T>` (what Atscript UI's factories return) or `Client<T>` does not take `batch`. Type it with the third parameter, the write model as the second (the type again, or db-client's `WriteOf<T>` in generic code); a `ClientLike<T>` is assigned to it without a cast:

```ts
import type { ClientLike } from "@atscript/db-client";
import type { ODataClientCallOptions } from "@atscript/odata-client";

const orders: ClientLike<typeof sales.Order, typeof sales.Order, ODataClientCallOptions> =
  getDefaultClientFactory()<typeof sales.Order>(odata.urlOf(sales.Order));
```

Signatures: [`createBatch`](/api/odata-client#odataclientfactory), [`ODataClientBatch`](/api/odata-client#odataclientbatch), [`ODataClientCallOptions`](/api/odata-client#odataclientcalloptions).

## Locale

The registration's `language` (from the models, or given) is the language the `$metadata` is read in: the labels of the types. It is not sent with data calls. With the default `locale: "accept-language"`, the language Atscript UI asks a client for goes out as `Accept-Language` with every data call and every action, so texts the service translates (text properties, messages) come back in it; [`odata.call`](./operations#calling-an-operation) sends the `locale` you give it. The labels of the types are those of the live `$metadata` (see [Live Metadata](./live-metadata#the-language)). Use `"ignore"` to leave the language of the data calls to the service: its `sap-language` parameter or the user's logon language. An `Accept-Language` among the factory's `call` headers wins over both.

## What the client does

| `Client` member                                              | `ODataClient`                                                               |
| ------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `meta()`, `metaEtag()`, `invalidateMeta()`, `getValidator()` | Built from the live model and the entity set's type                         |
| `query()`, `count()`, `pages()`, `one()`                     | OData reads; `one()` resolves `null` for a missing entity                   |
| `insert()`, `update()`, `replace()`, `remove()`              | OData writes where the set allows them ([Writes](./writes))                 |
| `preflight()`                                                | A write's checks without the request ([Writes](./writes#preflight))         |
| `aggregate()`                                                | One OData v4 `$apply` request ([Aggregation](./aggregation))                |
| `geoSearch()`, `geoPages()`                                  | Reject: `ClientError` 400, `NOT_SUPPORTED`                                  |
| `action()`, `availableActions()`, `getActionForm()`          | The operations bound to the set ([Operations](./operations#in-the-browser)) |
| `actionOnQuery()`, `countActionTarget()`                     | Reject: `ClientError` 400, `NOT_SUPPORTED`                                  |

`meta()` answers what a [Moost DB](./atscript-primer#moost) [`/meta`](https://db.atscript.dev/http/crud#get-meta) answers for the same set, the description of a table Atscript UI builds its screens from: `crud` lists the reads and exactly the writes the set allows, `actions` the operations bound to it, every field carries the sort and filter capabilities and filter operators the service declares, `versionColumn` names the version token, `relations` the navigations the service expands, and aggregation facts where the set declares `$apply`. Atscript UI hides what a set cannot do from that.

- **Row order.** A sort gets the key properties it leaves out appended in the direction of its last key; `pages()` without a sort and without a search is ordered by the key. Consecutive pages neither overlap nor skip rows, as far as the set can sort by its key.
- **Draft-enabled sets** (`Common.DraftRoot`, `Common.DraftNode`) show their saved rows only, never a draft. A write runs the service's draft steps inside one save, on OData v4 and v2. An own draft of the record, one the person left open in an SAP Fiori® app included, is discarded and the save goes through, unless the registration sets `draftLeftovers: "report"` (see [Your own drafts](./drafts#own-drafts)).
- **A set that cannot count** answers `pages()` with the count known so far (see [Limitations](./limitations#by-design)); `count()` on it is refused.
- **Paging links** of the service are followed inside one read up to the asked limit, also those of the related rows a `$with` loads; a read that would need more pages than `maxPages` (default 100) fails rather than return part of the rows.

## Views and computed columns {#computed-columns}

A column the service does not have, such as the kilograms of a coffee sold, is a host-computed field of an Atscript DB view, an interface that reads another table's rows: the `.as` model declares it with [`@db.compute.host`](./annotations#db-compute-host), and the host that serves the view fills it after each read. In the browser that host is the client factory. Register the computation with `odata.computeHost`, and the view's client reads the entity set, fills the column and writes back to the set. The concepts are Atscript DB's: [Host-Computed Fields](https://db.atscript.dev/views/host-computed) and [Writable Views](https://db.atscript.dev/views/writable-views).

The [browser demo](/demo/browser#a-column-the-page-adds) adds Sold to its Coffees this way:

```atscript
// src/model/coffee-row.as
// Coffee comes from roastery.ui.as, which exports it with the app's hints, so they apply before CoffeeRow is used.
import { Coffee } from './roastery.ui'

@db.view 'CoffeeRows'
@db.view.for Coffee
@db.view.writable
@db.space 'roastery'
export interface CoffeeRow extends Coffee {
    @meta.label 'Sold'
    @db.unit 'kg'
    @ui.table.width '11ch'
    @db.compute.host 'ID'
    soldKg?: number.int
}
```

- [`@db.view 'CoffeeRows'`](./annotations#db-view) and [`@db.view.for Coffee`](./annotations#db-view-for): a view named CoffeeRows that reads the Coffees entity set.
- [`@db.view.writable`](./annotations#db-view-writable): reads go through the view and writes go to Coffees, which is why it `extends Coffee`.
- [`@db.space 'roastery'`](./annotations#db-space): the service the view belongs to. A view doesn't take it over from the type it extends.
- `@db.compute.host 'ID'`: Sold is not in the service. The factory fills it after each read, through the function below, and the read selects each row's `ID` for it.
- [`@db.unit 'kg'`](./annotations#db-unit), [`@meta.label`](./annotations#meta-label) and [`@ui.table.width`](./annotations#ui-table-width): the column is headed Sold, shows kg after the number and starts 11 characters wide.

```ts
// src/odata.ts, after the factory
import { CoffeeRow } from "./model/coffee-row.as";

odata.computeHost(CoffeeRow, async (rows, ctx) => {
  if (!ctx.fields.has("soldKg") || rows.length === 0) return;
  const sold = await odata.client(roastery.OrderItem).aggregate({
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
});

const url = odata.urlOf(CoffeeRow); // "/odata/roastery/CoffeeRows", for <AsTableRoot :url="url">
```

The filter and `controls` are Atscript DB's [query syntax](https://db.atscript.dev/http/query-syntax): `$in` matches any of the listed values, `$some` keeps the items whose related order matches, here one not cancelled (`$ne: "X"`), and `$groupBy` with a `sum` adds up the kilograms per coffee ([Aggregation](./aggregation)).

### Which views

The browser reads a **thin view** only:

- `@db.view.for E`, where `E` is an entity set type of a registered service (not of a value-help service);
- the view `extends E`, so it has every field of `E` unchanged (`annotate` blocks on inherited fields are fine);
- every other top-level field is `@db.compute.host` (or [`@db.ignore`](./annotations#db-ignore), a field no read asks for or hands on and no write sends).

Such a view reads the entity set of `E`. A view that joins ([`@db.view.joins`](./annotations#db-view-joins)), filters ([`@db.view.filter`](./annotations#db-view-filter), [`@db.view.having`](./annotations#db-view-having)) or is [`@db.view.materialized`](./annotations#db-view-materialized), one with a [`@db.compute`](./annotations#db-compute) column, and one that renames or declares again a field of `E` are refused (see [Errors](#view-errors)): serve them from a [Moost server](./server#computed-columns). A thin view without host fields needs no registration.

### The view's URL

`urlOf(CoffeeRow)` is `<prefix>/<service>/<view name>`: the name is the `@db.view` argument, else the interface's name, and the service is the registration of `E`. Here that is `/odata/roastery/CoffeeRows`, which the factory writes into the view type as `db.http.path`. `resolve()` of it answers `{ service: "roastery", entitySet: "Coffees", view: "CoffeeRows" }`.

The factory serves a view once `urlOf`, `client` or `computeHost` has been called with its type. Before that, the URL string goes to the `fallback`: get it from `urlOf(CoffeeRow)`, don't spell it.

An `annotate … as` copy of a view (`export annotate CoffeeRow as CoffeeRowForm { … }`, a copy of a copy too) that declares no view of its own (its `@db.view` name, `@db.view.for` and other `@db.view.*` annotations are the view's) is served as its view, as a copy of an entity set's type is served as its entity set: `urlOf` and `client` give the view's URL and client, whose `type` and `meta()` are the view's (not the copy's labels), and `computeHost` registers the view's computation. Use such a copy for a form's labels (`createFormDef` of `@atscript/ui`), and read and write through the view's client. A copy follows a live service only once the factory has served it (`urlOf`, `client` or `computeHost`, before or after `connect()`), so pass it to `odata.urlOf(CoffeeRowForm)` once, at startup, if the service may differ from the saved `$metadata`. A copy that declares a view of its own (`@db.view 'CoffeeCards' export annotate CoffeeRow as CoffeeCard { … }`) is that view: checked like any view, and served at its own URL (`/odata/roastery/CoffeeCards`) with its own client, `meta()` labels and computation (`computeHost(CoffeeCard, fn)`).

### When the computation runs

`odata.computeHost(View, fn)` is a statement after the factory, in the file that creates it. `fn` is a `THostComputeFn<Partial<CoffeeRow>>` of `@atscript/db/meta`: `rows` are `Partial`, holding only what the read selected, and `ctx.fields`, a `Set` typed by the view's keys, names the host fields to fill. This is moost-db's [`computeHost(rows, ctx)`](https://db.atscript.dev/http/customization#computehost) without the server's extras on `ctx`, so a body moves between the two hosts unchanged.

| Call                                                                        | `fn`                                             |
| --------------------------------------------------------------------------- | ------------------------------------------------ |
| `query()`, `pages()`, `one()`                                               | called with the rows read, an empty page as well |
| `insert(…, { returning: true })`                                            | called with the row returned                     |
| `count()`, `aggregate()`, the rows of `$with`, a `one()` that finds nothing | not called                                       |

- **`ctx.fields`** holds the host fields the read serves: those its `$select` names, all of them without a `$select`.
- **Inputs.** The read selects the inputs of each requested field (`@db.compute.host 'ID'`), and takes out of the rows again what `$select` did not ask for. An input that is an object reaches `fn` whole, also when `$select` names or excludes only parts of it (`HomeAddress.City`). Besides the host fields, a row holds what the entity set returns for the same `$select` ([the rule](./server#select)). A member of a collection cannot be left out (`{ "Addresses.City": 0 }`): it is refused with `ClientError` 400, as on the entity set.
- **Unserved host fields** are taken out of the rows, even when `fn` fills them.
- **A second round trip.** The calls `fn` makes go out after the page read, which they need; those of one pass are batched among themselves.
- **The user's authorizations.** `fn` calls the service as the signed-in user, like every call of the page, and what it throws is the read's error: a user who may not read OrderItems gets no Coffees at all. To show an empty column instead, catch inside `fn`.
- **After an insert** the entity is created already: when `fn` throws on the returned row, `insert` resolves with `{ insertedId }` and no `row`, and `console.warn` logs why, as moost-db does.

### Reads and writes through a view

- **Keys, the version token (`__etag`), relations and actions** (`availableActions` too) are the entity set's.
- **A host field is selectable only.** In a filter, `$sort`, `$groupBy`, `$having`, an aggregate (its `$where` included), a calendar bucket or a grouped `$select` it is refused before any request with `ClientError` 400 `FIELD_HOST_COMPUTED`, `params: { field, op }`, as moost-db answers. The compiler does not catch it (see [Type Safety](./type-safety#limitations)). The alias of an aggregate names no field: `$sort` and `$having` take it, even when it is named like a host field.
- **`meta()`** lists a host field in `fields` as `{ sortable: false, filterable: false, hostComputed: true, readOnly: true }`, and in `type` with its input list (`db.compute.host`). `fields[path].readOnly` is what marks a field no write takes; the type carries no [`@meta.readonly`](./annotations#meta-readonly) for it. A host field whose input the live type lacks is left out of `fields`, `type` and the rows, and a `$select` naming it is refused as any unknown field (400 `INVALID_QUERY`, an `UNKNOWN_FIELD` entry). `crud` lists writes only for a `@db.view.writable` view.
- **A `@db.view.writable` view writes to its entity set.** Every write item drops the view's own top-level fields, so a row read through the view writes back as it is. `odata.client(CoffeeRow)` types its writes by the entity set's type, `roastery.Coffee`: a view field in a write is a compile error (see [The write model](./type-safety#the-write-model)).
- **Any other view takes no write**: `ClientError` 400 `NOT_SUPPORTED`, `"update" is not supported: the view "CoffeeRows" takes no writes (it is not @db.view.writable)`.
- **Live.** An owned view follows the live type of its entity set (see [Your annotate blocks](./live-metadata#your-annotate-blocks)).

What the browser does not do with views is listed in [Limitations](./limitations#by-design).

### Errors {#view-errors}

Each is a plain `Error`, thrown before any request:

| Thrown by                                                                         | Message                                                                                                                                                                                        |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `urlOf`, `client`, `computeHost`; the first call of the view's client (live type) | `View "CoffeeRows" cannot be read in the browser: <why>. The browser reads a view that extends its entity set's type and adds @db.compute.host fields; serve other views from a Moost server.` |
| every call of the view's client, `meta()` included, until `computeHost`           | `"CoffeeRows" declares @db.compute.host fields (soldKg): register their computation with odata.computeHost(CoffeeRow, fn)`                                                                     |
| `computeHost`                                                                     | `not a view (no @db.view.for); …`, `"CoffeeRows" declares no @db.compute.host field`, `the view's computation is registered already`                                                           |
| `urlOf`, `client`, `computeHost`                                                  | `service "roastery" has an entity set "CoffeeRows"; give the view another name (@db.view)`, `service "roastery" serves another view named "CoffeeRows"`, `… is of value-help service …`        |

The messages of the last two rows start with the call and the type: `urlOf(CoffeeRow): ` (from `client` too) or `computeHost(CoffeeRow): `. `<why>` is one of `it joins "<Type>"`, `it has a @db.view.filter`, `it has a @db.view.having`, `it is @db.view.materialized`, `it lacks "<field>" of <Entity>`, `it declares "<field>" again`, `"<field>" is computed (@db.compute)` and `"<field>" is no field of <Entity> and no @db.compute.host field`.

## DOs and DON'Ts

- Register the factory and mount the app after `odata.connect()` — don't hand Atscript UI a type before its service is connected.
- Get clients and URLs in code from the generated type (`odata.client(sales.Order)`, `odata.urlOf(sales.Order)`) — don't spell `/odata/sales/OrderSet` by hand.
- Pass the whole generated module as `types`, after importing your `annotate` files — don't pick single types out of it.
- Set `language` for the service in the plugin — without it the labels follow the signed-in user's language.
- Serve the service from the page's origin or a proxy — don't count on CORS from an SAP system.
- Pass a session in the registration if you need to reach it — the clients use that one.
- Leave batching on — don't turn it off for good to read the network tab; use `batch: false` per call while debugging.
- Put writes that must succeed together in one `batch.changeset()` — don't count on calls of one pass being atomic: each write is a changeset of its own.
- Limit `entitySets` in the plugin to what the app shows — don't ship a whole service's model for a few screens.
- Regenerate the models when the service changed — the browser warns about nothing, and code that uses a dropped property fails at runtime.
- Get a view's URL from `odata.urlOf(CoffeeRow)` — don't spell `/odata/roastery/CoffeeRows`: the factory serves a view only once it has seen its type.
- Register `odata.computeHost` right after the factory, before the first screen — a view with host fields rejects every call until then.
- Catch inside a computation that may be refused — what it throws fails the whole read.

## See also

- [Live Metadata](./live-metadata): fast and slow path, what the browser does with a changed service, limits.
- [`@atscript/odata-client` API](/api/odata-client): every export and signature.
- [Atscript UI client factories](https://ui.atscript.dev/forms/references#authenticated-fetches-clientfactory): per-table and per-form factories.
- [Operations](./operations#in-the-browser): the db actions of a set and `odata.call`.
- [Type Safety](./type-safety): what the typed clients check.
- [Errors](./errors): what the client throws.
- [Atscript DB views](https://db.atscript.dev/views/host-computed): host-computed fields and writable views.
