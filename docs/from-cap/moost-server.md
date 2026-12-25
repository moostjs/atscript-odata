---
outline: deep
---

# 2. A Moost server in front of SAP CAP

The same SAP® CAP project and the same page as [step 1](./browser-app). The page now talks only to a [Moost](https://moost.org) server of yours, at `/api/catalog/<EntitySet>`. Moost is a TypeScript server framework built on classes and decorators ([in short](/guide/atscript-primer#moost)). The server calls SAP CAP as one technical user. Your users and rules go there, and step 3 keeps its URLs.

```text:no-line-numbers
 browser ──REST /api/catalog/Books──► Moost server ──OData /odata/v4/catalog──► SAP CAP ──► database
```

The code: [`2_atscript_moost`](https://github.com/moostjs/atscript-odata-from-cap/tree/main/2_atscript_moost).

## Running the Moost server app {#run-it}

```bash
cd 2_atscript_moost
pnpm dev         # SAP CAP on :4004, and Vite on :5173 running the page and the Moost server
pnpm build       # the page into dist/client, the server into dist/server
pnpm start:cap   # SAP CAP on :4004, in one terminal
pnpm start       # the Moost server on :3000, in another
```

In development, `@moostjs/vite` runs the server inside Vite and passes it every `/api` request ([`vite.config.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/vite.config.ts)). `CAP_URL` says where SAP CAP is.

## The SAP CAP service as an Atscript DB space {#the-space}

A space is Atscript DB's set of tables over one data source. [`src/server/space.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/server/space.ts) makes one over SAP CAP's service, a table per entity set, for the controllers to serve:

```ts
import "../models/catalog.ui.as"; // the app's annotate blocks, before the types are used: /meta serves them to the page
// …
export const space = createODataSpace({
  baseUrl: process.env.CAP_URL ?? "http://localhost:4004/odata/v4/catalog",
  model,
  types: catalog,
  // A service that asks for a login gets the technical user here, from the environment:
  // init: basicAuth({ user: process.env.CAP_USER!, password: process.env.CAP_PASSWORD! }), // basicAuth from @atscript/moost-odata
});
provideDbSpace(space, "catalog"); // the generated types carry @db.space 'catalog'
```

`provideDbSpace` registers the space under the name the generated types carry in [`@db.space`](/guide/annotations#db-space), so each controller finds its table by its type. The generated types and your hints are step 1's, unchanged. See [The space](/guide/server#the-space).

## The controllers, with a generated base for Books {#the-generated-controllers}

One line in [`atscript.config.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/atscript.config.ts) makes the OData plugin write a controller base with the service's operations:

```ts
controllers: { writable: ["Books"] },
```

[`catalog.controllers.gen.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/generated/catalog.controllers.gen.ts) then has `BooksBase`, with `restock` as a db action: an action Moost DB serves on the table's rows, which Atscript UI shows as a button. It calls the service with each book's ETag. [`src/server/controllers.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/server/controllers.ts) uses it:

```ts
@TableController(catalog.Books, "api/catalog/Books")
export class BooksController extends BooksBase {}

/** Authors: read-only, as in the service. */
@ReadableController(catalog.Authors, "api/catalog/Authors")
export class AuthorsController extends ODataReadableController<typeof catalog.Authors> {}

/** Genres: the genre picker's list. A value help appears only where its target has a URL. */
@ReadableController(catalog.Genres, "api/catalog/Genres")
export class GenresController extends ODataReadableController<typeof catalog.Genres> {}
```

- **`@TableController(type, path)`** is Moost DB's decorator: it serves the type's table at that path, read and write, as REST endpoints (`/query`, `/pages`, `/one`, `/meta` and the writes), which Atscript UI calls.
- **`@ReadableController`** serves the reads only. With `ODataReadableController`, Atscript OData's base class, the table is the entity set.

The page shows the same Restock button as in step 1, now read from the books' `/meta`. Its dialog still names the book by its title, then its key (`Emma (b7e2d4a0-…)`). The page reads the authors' and genres' names from the other two URLs, one query per dictionary and page. [`src/server/main.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/server/main.ts) reads SAP CAP's `$metadata` (`space.connect()`, retried while SAP CAP starts), then registers the controllers and calls `app.init()`. See [The controllers module](/guide/operations-server#the-controllers-module) and [Connecting](/guide/server#connecting).

## Calling SAP CAP as one technical user {#the-technical-user}

The example's service asks for no login, so `init` is a comment in `space.ts`. With a login, set `CAP_USER` and `CAP_PASSWORD` and uncomment it; a token goes in `bearerAuth(token)`. SAP CAP then sees only that user, so its `@requires` and `@restrict` apply to it, and who may do what moves to the server. See [Credentials and Sessions](/guide/credentials-sessions).

## Where your own users and rules go {#where-your-rules-go}

- **Users** sign in at the server: an auth interceptor or guards, such as [Aooth](https://aooth.moost.org)'s. The place is marked in `src/server/main.ts`.
- **Rules** go on the controllers, as hooks (`onWrite`, `transformFilter`, …) and guards ([Moost DB customization](https://db.atscript.dev/http/customization)).
- **The types are checked first.** A missing price or a stock of -1 is refused before SAP CAP is called.
- **SAP CAP's rules still run**, and the form shows their messages at their fields, as in step 1.

## What changes on the page: `src/api.ts` only {#what-changes-on-the-page}

The screens, the form and the hints stay. [`src/api.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/api.ts) loses its OData client, and Atscript UI makes an Atscript DB client for each URL by itself:

```diff
-import "./models/catalog.ui.as"; // the app's annotate blocks, before the types are used
-import { createODataClientFactory } from "@atscript/odata-client";
 // …
-export const odata = createODataClientFactory({ services: [{ baseUrl: "/odata/v4/catalog", model, types: catalog }] });
-setDefaultClientFactory(odata);
-export const connect = () => odata.connect();
-export const urls = { books: odata.urlOf(catalog.Books), authors: odata.urlOf(catalog.Authors) };
+export const connect = async () => {};
+export const urls = { books: "/api/catalog/Books", authors: "/api/catalog/Authors" };
```

Typed calls change too: `odata.call(ops.Books.restock, …)` becomes the controller's db action ([Switching from a browser app to a Moost server](/guide/choose-your-path#switching-from-a-browser-app-to-a-moost-server)).

::: details The other files that change from step 1

- **New:** `src/server/space.ts`, `controllers.ts`, `main.ts`, and the generated `catalog.controllers.gen.ts`.
- **`atscript.config.ts`:** `controllers: { writable: ["Books"] }`.
- **`vite.config.ts`:** `@moostjs/vite` runs the server; no `/odata` proxy, no build into `app/`.
- **`package.json`:** Moost, `@atscript/moost-db`, `@atscript/moost-odata` and `@atscript/db-odata` in; `@atscript/odata-client` out.
- **Unchanged:** `db/`, `srv/`, the generated types, every screen and component.
  :::

::: tip Choose URLs you will keep
The page only knows `/api/catalog/Books`. In step 3 a different controller answers there, and the page doesn't change.
:::

Next: [3. Replace SAP CAP with Atscript DB](./atscript-db).
