---
outline: deep
---

# Browser Client

With `@atscript/odata-client`, Atscript UI talks to an OData service straight from the browser. Tables, filters, value helps and forms work with no server of your own in between.

::: code-group

```ts [Vue]
// src/main.ts
import { createODataClientFactory } from "@atscript/odata-client";
import { setDefaultClientFactory } from "@atscript/ui";
import { createApp } from "vue";
import App from "./App.vue";
import * as sales from "./odata/sales.as";
import { model } from "./odata/sales.model.gen";
import "@atscript/ui-styles/css/all";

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
import App from "./App";
import * as sales from "./odata/sales.as";
import { model } from "./odata/sales.model.gen";
import "@atscript/ui-styles/css/all";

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

`sales` is the generated [`.as` module](./atscript-primer#atscript), `model` its [model module](./what-is-generated#the-model-module). `showStartError` stands for your own code: what the page shows when the service cannot be read. The styles come ready-made; to change colors and sizes, see Styles with UnoCSS for [Vue](https://ui.atscript.dev/guide/installation#unocss) or [React](https://ui.atscript.dev/guide/installation-react#unocss).

`setDefaultClientFactory(odata)` makes the factory the source of Atscript UI's data: it asks a [client factory](https://ui.atscript.dev/api/ui#client-factory) for the client behind each URL. A table of the orders is then `<AsTableRoot url="/odata/sales/OrderSet">`, and every value help over an entity set of the service works without further setup.

## Connecting

`odata.connect()` reads the service's `$metadata` (and its value-help documents) and makes the generated types live, as [Live Metadata](./live-metadata) describes. Mount the app after it, so every type the app hands to Atscript UI is the live one.

- **It resolves with the connections** by service name: `{ name, service, types, plan?, fast }`. `connect("sales")` reads one service.
- **The app follows the live service.** The browser reports no drift and logs nothing about a change; code that uses a property the service dropped fails at runtime (see [In the browser](./live-metadata#in-the-browser)). An entity set the service lacks answers every call with `ClientError` 404 `NOT_FOUND`.
- **Without `connect()`** the clients connect on their first call, and all clients of a service share that read. Data calls are right; only a type the app used before is the saved one.
- **When the read fails**, `connect()` rejects, and every call does, as a data call would: a `ClientError` with the service's status, `401` `UNEXPECTED_CONTENT` for a login page, a `TransportError` when nothing answers or the answer is no `$metadata`. It is not kept: the next call reads again, so a user who signs in again needs no reload.
- **A read that hangs** is cancelled when nobody waits for it: give your calls a `signal` (`{ signal: AbortSignal.timeout(10_000) }`).

The read goes out with the browser's login, like every call: the user must be allowed to read the service's `$metadata`.

## How URLs are routed

Atscript UI names every data source by a URL. The factory answers:

| URL                                                   | Client                                                                                                                                             |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<prefix>/<service>/<EntitySet>` (prefix `/odata`)    | an `ODataClient` of that entity set                                                                                                                |
| `<prefix>/<service>/<value-help service>/<EntitySet>` | one for a set of a [value-help service](./value-helps#value-help-services); the factory writes these URLs itself                                   |
| `<prefix>/<service>/<View>`                           | one that reads a [view](./computed-columns) of an entity set, once the factory has seen the view's type                                            |
| every other URL                                       | the `fallback`, by default a plain `Client` of `@atscript/db-client`: one app can mix OData entity sets with tables of its own Atscript DB backend |

These URLs are names. Nothing is fetched from them: the client calls the service at the registration's `baseUrl`. `prefix`, `fallback` and the other options are in the API reference: [of the factory](/api/odata-client#odataclientfactoryoptions) and [of a service](/api/odata-client#liveserviceregistration).

### Typed clients

In code, ask for the client of a generated type instead of spelling a URL. A misspelled field in a filter, a selection, a write or a row is then a compile error:

```ts
const orders = odata.client(sales.Order); // ODataClient<typeof sales.Order>
const open = await orders.query({ filter: { Status: "O" }, controls: { $select: ["OrderId"] } });

const url = odata.urlOf(sales.Order); // "/odata/sales/OrderSet": what Atscript UI components take
const typed = odata<typeof sales.Order>(url); // the same client from a URL, typed by the argument
```

- **`$select`** names the fields to read, or as a map the ones to leave out (`{ Status: 0 }`). The key, the currency of an amount and the version token come along: see [What a `$select` returns](./what-a-read-returns#select). An empty one reads every field, and a map that does both is refused with `ClientError` 400 `INVALID_QUERY`.
- **`client(type)` and `urlOf(type)` throw** for a type that is no entity set type (no [`@db.table`](./annotations#db-table)), one of a service the factory does not register, and, once connected, one of an entity set the live service does not have. `urlOf(service, entitySet, valueHelpService?)` answers a URL by name, or `undefined`.
- **The write model** is a second type argument you rarely pass, as in db-client's [`Client<T, W>`](https://db.atscript.dev/http/client-types#write-model): see [The write model](./type-safety#the-write-model).

Once connected, the factory writes each entity set's URL into its type as [`db.http.path`](./annotations#db-http-path). That is how Atscript UI finds the target of a foreign key or a [`@ui.valueHelp`](./annotations#ui-valuehelp). A type carries one URL: a second factory that registers it re-points it there.

## Reaching the service

The browser calls the service at `baseUrl`, so it must be reachable from the page:

- **Same origin.** Serve the app from the system's own web server (for an SAP® ABAP® system: [Deploy into an SAP system (BSP)](./deploy-bsp)), or put both behind one reverse proxy. In development, proxy the service path in Vite (`server.proxy`), as the [Quick Start](./quick-start#_4-send-the-calls-to-the-service) does; against a system with single sign-on, use the dev proxy of [`bspApp()`](./deploy-bsp#develop-against-your-sap-system), which takes a session cookie.
- **Cross-origin** needs the service to allow it (CORS), which most SAP® Gateway systems do not. Pass `credentials: "include"` in the registration when it does and the login travels in cookies.

| Option        | Use                                                                                                |
| ------------- | -------------------------------------------------------------------------------------------------- |
| `baseUrl`     | The service root, absolute or root-relative                                                        |
| `query`       | Query options for every call, the `$metadata` read included, such as `{ "sap-client": "100" }`     |
| `headers`     | Static headers, or a function called per request (a bearer token you refresh, for example)         |
| `credentials` | Passed to `fetch` (`"include"` for cross-origin cookies)                                           |
| `dialect`     | `"sap"` or `"standard"`; by default the one the `$metadata` fits (see [Dialects](./dialects))      |
| `merge`       | `"tunnel"` sends OData v2 `MERGE` as `POST` with `X-HTTP-Method`, for proxies that refuse the verb |
| `fetch`       | The `fetch` to call: for tests, or a wrapper that logs                                             |

**The login is the browser's**: whoever is signed in to the system, or redirected through single sign-on, is the user the service sees. When the service answers with a login page instead of data, or with a redirect where a write was sent (a write is never followed to another address), the client throws a `ClientError` with status `401`, so the app can send the user to sign in again. A read redirected to another origin without CORS headers is a `TransportError`: see [When the session ends](./deploy-bsp#when-the-session-ends).

## Sessions and CSRF

Every call is made with a session, one per service that all its clients share, so the CSRF token a write needs is fetched once and reused. The cookies are the browser's. A `session` of your own goes into the registration, or into the factory's `call` option, which wins.

The client also runs in Node. In a process that calls for several users (server-side rendering, for example), create one factory per user, each with a `session` of its own (`createSession()` of `@atscript/odata`). Without one, calls that may act for different users share no cookies, no CSRF token and no batch: those of a registration whose `headers` is a function, and of a client or factory whose `call.headers` hold more than `Accept-Language` and trace headers (`Authorization`, for example).

## Locale

The registration's `language` is the language the `$metadata` is read in: the labels of the types (see [The language](./live-metadata#the-language)). Data calls and actions send the language Atscript UI asks for as `Accept-Language`, so translated texts and messages come back in it; [`odata.call`](./operations-browser#calling-an-operation) sends the `locale` you give it. With `locale: "ignore"` on the factory, the service decides: its `sap-language` parameter or the user's logon language. An `Accept-Language` among the factory's `call` headers wins over both.

## What the client does

`ODataClient` has every member of the `Client` of `@atscript/db-client`, so code for one runs on the other:

| Member                                                                | What it does                                                                        |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `meta()`, `metaEtag()`, `invalidateMeta()`, `getValidator()`          | Built from the live model and the entity set's type                                 |
| `query()`, `count()`, `pages()`, `one()`                              | OData reads; `one()` resolves `null` for a missing entity                           |
| `insert()`, `update()`, `replace()`, `remove()`                       | OData writes where the set allows them ([Writes](./writes))                         |
| `preflight()`                                                         | A write's checks without the request ([Writes](./writes#preflight))                 |
| `aggregate()`                                                         | One OData v4 `$apply` request ([Aggregation](./aggregation))                        |
| `action()`, `availableActions()`, `getActionForm()`                   | The operations bound to the set ([Operations in the Browser](./operations-browser)) |
| `geoSearch()`, `geoPages()`, `actionOnQuery()`, `countActionTarget()` | Reject: `ClientError` 400, `NOT_SUPPORTED`                                          |

`meta()` answers what a Moost server's [`/meta`](https://db.atscript.dev/http/crud#get-meta) answers for the same set, the description a table is built from: the reads and exactly the writes the set allows (`crud`), the `actions`, what each field can be sorted and filtered by, the `versionColumn`, the `relations`, and aggregation facts where the set declares `$apply`. Atscript UI hides what a set cannot do from that. No request is made for it, except for the first `meta()` after `invalidateMeta()`: it asks the service with a `HEAD` of its root whether it is there, and rejects when it is not. That is how Atscript UI notices that the connection is lost or back.

- **Row order.** A sort gets the key properties it leaves out appended in the direction of its last key; `pages()` without a sort and without a search is ordered by the key. Consecutive pages neither overlap nor skip rows, as far as the set can sort by its key.
- **Draft-enabled sets** show their saved rows only, and a save runs the service's draft steps ([Draft-enabled Sets](./drafts)).
- **A set that cannot count** answers `pages()` with the count known so far, and refuses `count()` (see [Limitations](./limitations#by-design)).
- **Paging links** of the service are followed inside one read up to the asked limit, also those of related rows; a read that would need more pages than `maxPages` (default 100) fails rather than return part of the rows. `query()` without a `$limit` returns at most 1,000 rows (the factory's `queryLimit`; `0` reads everything).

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

The app waits for the document before its first screen and cannot import the types: it takes them from the connection. `plan.skipped` lists what the types do not express, as the [trailer](./what-is-generated#the-trailer-what-the-types-cannot-express) of a generated file does. This suits tools and prototypes; generate the models for anything you ship.

## Next steps

- [Batching](./batching): several calls in one request, and writes that are applied together.
- [Computed Columns](./computed-columns): a column the service does not have.
- [Operations in the Browser](./operations-browser): actions, functions and function imports.
- [Another client for one table or form](https://ui.atscript.dev/forms/references#authenticated-fetches-clientfactory) in Atscript UI.
- [`@atscript/odata-client` API](/api/odata-client): every export and signature.
