---
outline: deep
---

# 2. A Moost server in front of SAP CAP

The same SAP® CAP project and the same page as [step 1](./browser-app). The page now talks only to a [Moost](https://moost.org) server of yours, in Atscript DB's REST protocol, at `/api/catalog/<EntitySet>`. The server calls the SAP CAP service with Atscript OData, as one technical user. That's where your own users and rules go, and its URLs are the ones step 3 keeps.

```text:no-line-numbers
 browser ──REST /api/catalog/Books──► Moost server ──OData /odata/v4/catalog──► SAP CAP ──► database
```

The code is [`2_atscript_moost`](https://github.com/moostjs/atscript-odata-from-cap/tree/main/2_atscript_moost) in the [example repo](/from-cap/#the-example-repo).

## Running the Moost server app {#run-it}

```bash
cd 2_atscript_moost
pnpm dev       # SAP CAP on :4004, and Vite on :5173 running the page and the Moost server
```

Open `http://localhost:5173`. Vite runs the server in the same process and passes it every `/api` request ([`vite.config.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/vite.config.ts)):

```ts
plugins: [atscript(), uno(), vue(), moostVite({ entry: "/src/server/main.ts", middleware: true, prefix: "/api" })],
```

The server finds SAP CAP at `CAP_URL`, `http://localhost:4004/odata/v4/catalog` by default. To run the build:

```bash
pnpm build       # the page into dist/client, the server into dist/server
pnpm start:cap   # SAP CAP on :4004, in one terminal
pnpm start       # the Moost server on :3000 (PORT), in another
```

In production, SAP CAP runs where it runs, and `CAP_URL` points there.

## The SAP CAP service as an Atscript DB space {#the-space}

[`src/server/space.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/server/space.ts) turns the service into a space: each entity set is a table, which the controllers serve.

```ts
import "../models/catalog.ui.as"; // the app's annotate blocks, before the types are used: /meta serves them to the page
import { createODataSpace } from "@atscript/db-odata";
import { provideDbSpace } from "@atscript/moost-db";

import * as catalog from "../generated/catalog.as";
import { model } from "../generated/catalog.model.gen";

export const space = createODataSpace({
  baseUrl: process.env.CAP_URL ?? "http://localhost:4004/odata/v4/catalog",
  model,
  types: catalog,
  // A service that asks for a login gets the technical user here, from the environment:
  // init: basicAuth({ user: process.env.CAP_USER!, password: process.env.CAP_PASSWORD! }), // basicAuth from @atscript/moost-odata
});
provideDbSpace(space, "catalog"); // the generated types carry @db.space 'catalog'
```

The generated types and your hints in `catalog.ui.as` are step 1's, unchanged. The server imports the hints now, and serves them to the page in each set's `/meta`. See [The space](/guide/server#the-space).

## The controllers, with a generated base for Books {#the-generated-controllers}

In [`atscript.config.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/atscript.config.ts), the OData plugin also writes controller bases:

```ts
odataPlugin({
  services: [
    {
      name: "catalog",
      metadata: "generated/catalog.xml",
      // src/generated/catalog.controllers.gen.ts: BooksBase serves Books with its bound action restock as a db action.
      // https://odata.atscript.dev/guide/operations#the-controllers-module
      controllers: { writable: ["Books"] },
    },
  ],
}),
```

So every build writes [`src/generated/catalog.controllers.gen.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/generated/catalog.controllers.gen.ts), with `BooksBase`. Its `op_restock` is a db action on rows: it reads each book's ETag, checks the parameters against `BooksRestockParams`, and calls the service's `restock`:

```ts
@Inherit()
export class BooksBase extends ODataTableController<typeof T.Books> {
  @Post("actions/restock")
  @DbAction("restock", {
    label: "Restock",
    maxIds: 50,
    queryTarget: { maxRows: 50 },
    requiredFields: ["__etag"],
  })
  @ODataOperation(ops.Books.restock, { grouping: "isolated" })
  op_restock(
    @DbActionRows() rows: Pick<T.Books, "ID" | "__etag">[],
    @InputForm(T.BooksRestockParams) params: T.BooksRestockParams,
  ): Promise<ODataRowsAnswer<T.Books>> {
    return this.runOperation({ rows, params });
  }
}
```

The controllers in [`src/server/controllers.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/server/controllers.ts) take it from there, one per entity set:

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

- **Books** are read and written, and Atscript UI reads the restock action from the books' `/meta`. The page shows the same Restock button and form as in step 1.
- **Authors** are `@readonly` in SAP CAP, so they get a readable controller: no write endpoints.
- **Genres** need a controller too, or the genre dropdown has nothing to read.

See [The controllers module](/guide/operations#the-controllers-module) and [The two base classes](/guide/server#the-two-base-classes).

[`src/server/main.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/server/main.ts) starts it all, in this order: read SAP CAP's `$metadata`, register the controllers, then `app.init()`. `pnpm dev` starts SAP CAP and the server together, so the server tries again for 30 seconds while SAP CAP gives no answer:

```ts
for (let attempt = 1; ; attempt++) {
  try {
    await space.connect();
    break;
  } catch (error) {
    const noAnswer = isODataError(error) && error.kind === "network";
    if (!noAnswer || attempt === 30) throw error;
    await sleep(1000);
  }
}

const app = new Moost();
app.adapter(new MoostHttp({ router: { disableDuplicatePath: true } })).listen();
// …
app.registerControllers(BooksController, AuthorsController, GenresController);
await app.init();
```

See [Connecting](/guide/server#connecting).

## Calling SAP CAP as one technical user {#the-technical-user}

The server signs in to SAP CAP as one user of its own. The example's service asks for no login, so that line is a comment in `space.ts` (above). With a login, uncomment it and set `CAP_USER` and `CAP_PASSWORD`. A token goes in `bearerAuth(token)` instead, also from `@atscript/moost-odata`.

SAP CAP then sees that one user, never the people using the page. Its `@requires` and `@restrict` apply to the technical user, so who may do what moves to the server. See [Credentials and Sessions](/guide/credentials-sessions).

## Where your own users and rules go {#where-your-rules-go}

- **Your users** sign in at the server: an auth interceptor for every route, or guards on each controller, such as [Aooth](https://aooth.moost.org)'s. The place is marked in `src/server/main.ts`.
- **Your rules** go on the controllers in `src/server/controllers.ts`, as hooks such as `onWrite` and `transformFilter`, and as guards ([Moost DB customization](https://db.atscript.dev/http/customization), [Your own base class](/guide/server#your-own-base-class)).
- **The types' own checks run first.** The server checks each write against the generated types: required fields, lengths and ranges. A missing price or a stock of -1 is refused before SAP CAP is called.
- **SAP CAP's rules still run.** "One title per author" is SAP CAP's. The server passes its message on with the field it names, and the form shows it under the title, as in step 1.

## What changes on the page: `src/api.ts` only {#what-changes-on-the-page}

The screens, the book form and the hints are step 1's, file for file. Only [`src/api.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/api.ts) changes. The page has no OData code now: Atscript UI makes an Atscript DB client for each URL by itself.

```diff
-// Step 1: the page talks OData v4 to the SAP CAP service, on the page's own origin. Atscript UI's tables and forms get
-// their clients from this factory: a URL such as /odata/catalog/Books names an entity set, and the calls go to baseUrl.
-// The calls carry the browser's session, so a service behind a login sees the signed-in user.
-// https://odata.atscript.dev/guide/browser-client
-import "./models/catalog.ui.as"; // the app's annotate blocks, before the types are used
-import { createODataClientFactory } from "@atscript/odata-client";
-import { setDefaultClientFactory } from "@atscript/ui";
+// The page talks only to the Moost server (src/server/), in Atscript DB's REST protocol: no OData in the page.
+// Atscript UI's tables and forms make an Atscript DB client for each URL by themselves.
+// https://db.atscript.dev/http/client

-import * as catalog from "./generated/catalog.as";
-import { model } from "./generated/catalog.model.gen";
+/** Nothing to wait for: the server is ready once it serves the page. */
+export const connect = async () => {};

-export const odata = createODataClientFactory({ services: [{ baseUrl: "/odata/v4/catalog", model, types: catalog }] });
-setDefaultClientFactory(odata);
-
-/** Reads the live $metadata before the first screen renders: the generated types follow the running service. */
-export const connect = () => odata.connect();
-
-/** The screens' entity sets. Each URL names a set; a table or a form reads its columns, fields and actions from it. */
-export const urls = { books: odata.urlOf(catalog.Books), authors: odata.urlOf(catalog.Authors) };
+/** The screens' sources: the server's controllers. A table or a form reads its columns, fields and actions there. */
+export const urls = { books: "/api/catalog/Books", authors: "/api/catalog/Authors" };
```

Around the page, a few more files change:

- **New:** `src/server/space.ts`, `controllers.ts` and `main.ts`, and the generated `catalog.controllers.gen.ts`.
- **`atscript.config.ts`:** `controllers: { writable: ["Books"] }`.
- **`vite.config.ts`:** `@moostjs/vite` runs the server; no `/odata` proxy, no build into `app/`.
- **`package.json`:** Moost, `@atscript/moost-db`, `@atscript/moost-odata` and `@atscript/db-odata` in; `@atscript/odata-client` out.
- **Unchanged:** `db/`, `srv/`, the generated types, and every screen and component.

Typed calls in your own code change too: `odata.call(ops.Books.restock, …)` becomes the db action of the books' controller. [Switching from a browser app to a Moost server](/guide/choose-your-path#switching-from-a-browser-app-to-a-moost-server) has the full list.

::: tip Choose URLs you will keep
The page only knows `/api/catalog/Books`. In step 3, the controller behind that URL changes from an OData one to an Atscript DB one, and the page doesn't change at all.
:::

Next: [3. Replace SAP CAP with Atscript DB](./atscript-db) drops SAP CAP behind the same URLs.
