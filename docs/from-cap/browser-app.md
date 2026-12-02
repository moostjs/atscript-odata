---
outline: deep
---

# 1. A browser app served by SAP CAP

The first step leaves your SAP® CAP service as it is. You add a Vue page made with [Atscript UI](https://ui.atscript.dev), with types generated from the service's `$metadata`. The page talks OData v4 to the service from the browser, and SAP CAP serves the page too, so both share one origin.

```text:no-line-numbers
 browser ──OData /odata/v4/catalog──► SAP CAP ──► database
    ▲                                   │
    └──────── the page, from app/ ──────┘
```

The code is [`1_atscript_spa`](https://github.com/moostjs/atscript-odata-from-cap/tree/main/1_atscript_spa) in the [example repo](/from-cap/#the-example-repo): the SAP CAP project as usual (`db/`, `srv/`, the `cds` section of `package.json`), plus the page in `src/`.

## Running the browser app {#run-it}

```bash
cd 1_atscript_spa
pnpm dev       # SAP CAP on :4004, and Vite on :5173, which passes /odata on to SAP CAP
```

Open `http://localhost:5173`. SAP CAP keeps the data in memory, and loads `db/data/*.csv` again on each start. To run the build:

```bash
pnpm build     # the page, into app/
pnpm start     # SAP CAP, serving the page and the service at http://localhost:4004
```

## Generating the types from SAP CAP's `$metadata` {#generate-the-models}

The page's types come from the running service, not from the `.cds` files. You save the `$metadata` once and commit it; the Atscript plugin turns it into types on every build. The folder's `generate` script does the saving, while SAP CAP runs ([`package.json`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/package.json)):

```json
"generate": "atscript-odata fetch http://localhost:4004/odata/v4/catalog --out src/generated/catalog.xml --language en && asc -f dts"
```

`--language en` reads the labels in English. If your service wants a login, add `--user` and `--password`, or `--header "Authorization: …"` ([Save the `$metadata`](/guide/generating-models#save-the-metadata)).

[`atscript.config.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/atscript.config.ts) hands the saved file to the OData plugin:

```ts
export default defineConfig({
  rootDir: "src",
  plugins: [
    ts(),
    dbPlugin(),
    uiPlugin(),
    odataPlugin({ services: [{ name: "catalog", metadata: "generated/catalog.xml" }] }),
  ],
});
```

Every build writes [`src/generated/catalog.as`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/src/generated/catalog.as), the types, and `catalog.model.gen.ts`, the service model. Never edit them by hand. After a change to the service, run `pnpm generate` again and commit the result. [Generating Models](/guide/generating-models) has the details.

## What the generated types carry {#what-the-generated-types-carry}

SAP CAP writes most of your `.cds` model into the `$metadata`, and the generator reads it back. Here are the books in [`db/schema.cds`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/db/schema.cds):

```cds
entity Books : cuid, managed {
  title    : String(111)  @mandatory;
  stock    : Integer      default 0 @assert.range: [0, 9999];
  price    : Decimal(9, 2) @mandatory;
  currency : String(3)    default 'EUR';
  author   : Association to Authors;
  genre    : Association to Genres;
}
```

with labels and value lists from [`srv/cat-service.cds`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/srv/cat-service.cds):

```cds
annotate CatalogService.Books with @title: 'Book' {
  ID         @title: 'ID';
  title      @title: 'Title';
  stock      @title: 'Stock';
  price      @title: 'Price';
  currency   @title: 'Currency';
  // …
  modifiedAt @odata.etag; // the version token: a change made to an old copy of the book is refused
}
// …
// A value list on every association to these: the author picker and the genre picker
annotate my.Authors with @cds.odata.valuelist;
annotate my.Genres with @cds.odata.valuelist;
```

And here is what the generator makes of them, in [`src/generated/catalog.as`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/src/generated/catalog.as):

```atscript
@db.table 'Books'
@db.space 'catalog'
@meta.label 'Book'
export interface Books {
    @meta.id
    @meta.label 'ID'
    @db.default.uuid
    ID: string.uuid

    // …
    @meta.label 'Title'
    @meta.required
    @expect.maxLength 111
    title: string

    @meta.label 'Stock'
    @meta.default '0'
    @expect.min 0
    @expect.max 9999
    stock?: number.int.int32

    @meta.label 'Price'
    @db.column.precision 9, 2
    price: decimal

    // …
    @meta.label 'Author'
    @ui.valueHelp Authors, 'ID'
    @ui.valueHelp.column 'ID'
    @ui.valueHelp.column 'name'
    @db.rel.FK
    author_ID?: Authors.ID

    @meta.label 'Genre'
    @expect.maxLength 3
    @ui.valueHelp Genres, 'code'
    @ui.valueHelp.column 'code'
    @ui.valueHelp.column 'name'
    @ui.type 'select'
    @db.rel.FK
    genre_code?: Genres.code

    // …
    @db.column.version
    @db.column.version.token
    __etag: string
    // …
}
```

- **Labels.** `@title` becomes `@meta.label`, which tables and forms show.
- **`@mandatory`** makes a field required: no `?` on `title` and `price`, and the text `title` also gets `@meta.required`. The form asks for both before it sends.
- **`@assert.range`** on an integer becomes `@expect.min` and `@expect.max`, so the form checks the stock.
- **Value lists** become `@ui.valueHelp`. `@cds.odata.valuelist` on Authors gives the author picker. The genre's `ValueListWithFixedValues` adds `@ui.type 'select'`, a dropdown.
- **Defaults** (`default 0`, `default 'EUR'`) become `@meta.default`: a new book's form starts with them.
- **`cuid`** puts `@db.default.uuid` on `ID`, so a new book doesn't need one. SAP CAP makes it.
- **`@odata.etag`** becomes the version token `__etag`: a save over someone else's change is refused.

::: details Everything the generator reads from an SAP CAP service
| In your `.cds` model | In the generated `.as` |
| ----------------------------------------- | -------------------------------------------------------------------------- |
| entities exposed by the service | one interface per entity set, with `@db.table` |
| `key` elements | `@meta.id` |
| `cuid` keys | `@db.default.uuid`: a create may leave the key out |
| `@title`, `@Common.Label` | `@meta.label` |
| `String(n)`, `Decimal(p,s)` | `@expect.maxLength`, `@db.column.precision` |
| `@mandatory` | a required field (no `?`); a text also `@meta.required` |
| `@assert.range` on an integer or `Double` | `@expect.min`, `@expect.max` |
| `@assert.range` on a `Decimal` or `Int64` | listed in the trailer: Atscript checks the bounds of numbers only |
| `@readonly` elements, `@Core.Computed` | `@meta.readonly`, with `@db.default.store` on a scalar |
| `managed` (`createdAt`, `createdBy`, …) | read-only fields the service fills (`@meta.readonly`, `@db.default.store`) |
| `@Common.ValueList` | `@ui.valueHelp` with fills and columns ([Value Helps](/guide/value-helps)) |
| `@Common.Text` with `@UI.TextArrangement` | `@ui.valueLabel`; on the text of a single key also `@ui.dict.label` |
| associations and compositions | relations, loaded with `$with` ([Relations](/guide/relations)) |
| `@odata.etag` | the version token `__etag` ([Writes](/guide/writes#version-tokens)) |

The file ends with a list of what the types couldn't express, and why ([the trailer](/guide/generating-models#the-trailer-what-the-types-cannot-express)). Read it after each generation.
:::

An SAP CAP service is recognized as such, and gets the `standard` dialect by itself ([Dialects](/guide/dialects)).

### SAP CAP's rules still run on every save {#sap-cap-rules}

The page checks what the types know before it sends. SAP CAP still checks `@mandatory` and `@assert.range` on every save, and runs your handlers. The bookshop's rule is "one title per author", in [`srv/cat-service.js`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/srv/cat-service.js):

```js
// One title per author. An update carries only the changed fields: check them over the stored book.
// The message names the field, so a form shows it at the title.
this.before(["CREATE", "UPDATE"], Books, async (req) => {
  const book =
    req.event === "UPDATE" ? { ...(await SELECT.one.from(req.subject)), ...req.data } : req.data;
  if (!book.author_ID) return;
  const twin = await SELECT.one
    .from(Books)
    .columns("ID")
    .where({ author_ID: book.author_ID, title: book.title });
  if (twin && twin.ID !== book.ID)
    req.error(400, "This author already has a book with this title", "title");
});
```

The browser client puts SAP CAP's message at the field it names, so the form shows it under the title ([Messages by field](/guide/errors#messages-by-field)).

## Your own UI hints over the generated types {#your-ui-hints}

The generated file is overwritten on every build, so your own hints go into `annotate` blocks in a file of yours, [`src/models/catalog.ui.as`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/src/models/catalog.ui.as):

```atscript
import { Authors, Books, Genres } from '../generated/catalog'

annotate Books {
    // …
    @ui.form.hidden
    ID

    @ui.form.hidden
    createdAt
    // …

    @ui.table.width '28ch'
    title

    @expect.message 'Enter a price' // a missing price in plain words: SAP CAP's @mandatory made it required
    price
}
```

SAP Fiori® elements annotations (`@UI.LineItem`, `@UI.FieldGroup`, …) aren't read: the screens are yours to lay out, with `@ui.table.*` and `@ui.form.*` here. `src/api.ts` imports this file before the types are used. `pnpm check` warns once per annotated type that a block "applies only in builds including this file"; that's expected ([Enrich the generated types](/guide/generating-models#enrich-the-generated-types)).

## SAP CAP serving the page from `app/` {#serving-the-page}

SAP CAP's built-in server serves the files in a project's `app/` folder at its root ([SAP CAP's `server.js`](https://cap.cloud.sap/docs/node.js/cds-server#built-in-serverjs): `express.static`, "defaults to ./app"). So `pnpm build` writes the page there, in [`vite.config.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/vite.config.ts):

```ts
build: { outDir: "app", emptyOutDir: true },
```

In production, the page and `/odata/v4/catalog` come from one origin: no proxy, no CORS. The routes are hash routes (`#/books`), so a deep link needs no fallback on the server ([`src/main.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/src/main.ts)). Behind an approuter or a reverse proxy, the same rule holds: serve the page where the service is, on one origin ([Reaching the service](/guide/browser-client#reaching-the-service)).

## Proxying `/odata` to SAP CAP in development {#the-dev-proxy}

In development, Vite serves the page and passes `/odata` on to SAP CAP ([`vite.config.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/vite.config.ts)):

```ts
const { PORT = "4004", DEV_PORT = "5173" } = process.env;

export default defineConfig({
  plugins: [atscript(), uno(), vue()],
  server: { port: Number(DEV_PORT), proxy: { "/odata": `http://localhost:${PORT}` } },
  build: { outDir: "app", emptyOutDir: true },
});
```

`pnpm dev` starts both: SAP CAP (`cds-serve`) and Vite.

## Building the screens over the OData service {#build-the-screens}

[`src/api.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/src/api.ts) is the only file that knows where the data is:

```ts
import "./models/catalog.ui.as"; // the app's annotate blocks, before the types are used
import { createODataClientFactory } from "@atscript/odata-client";
import { setDefaultClientFactory } from "@atscript/ui";

import * as catalog from "./generated/catalog.as";
import { model } from "./generated/catalog.model.gen";

export const odata = createODataClientFactory({
  services: [{ baseUrl: "/odata/v4/catalog", model, types: catalog }],
});
setDefaultClientFactory(odata);

/** Reads the live $metadata before the first screen renders: the generated types follow the running service. */
export const connect = () => odata.connect();

/** The screens' entity sets. Each URL names a set; a table or a form reads its columns, fields and actions from it. */
export const urls = { books: odata.urlOf(catalog.Books), authors: odata.urlOf(catalog.Authors) };
```

[`src/main.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/src/main.ts) waits for `connect()` before it mounts the app. The screens only take a URL. The books table in [`src/screens/BooksScreen.vue`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/src/screens/BooksScreen.vue) reads its columns, filters, pickers and actions from it:

```vue
<AsTableRoot ref="root" v-model:column-names="columnNames" v-model:filter-fields="filterFields" :url="urls.books" :types @action="settled">
```

The book form in [`src/components/BookForm.vue`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/src/components/BookForm.vue) is built from the same URL's metadata, and puts the server's messages at their fields:

```ts
const entry = getMetaEntry(urls.books); // the books' client, metadata and type, loaded once and shared with the table
// …
const built = createAsFormDef(await entry.type, undefined, {
  metaFields: meta.fields,
  versionColumn: meta.versionColumn,
  mode: creating ? "create" : "edit",
});
// …
errors.value = validatorErrorsToMap(error.errors); // e.g. { title: "This author already has …" }
```

See [Atscript UI's form example](https://ui.atscript.dev/forms/canonical-example) for the whole pattern, and [Browser Client](/guide/browser-client) for the factory.

::: tip Keep the URLs in one file
The screens read `urls.books` and `urls.authors`, never a URL of their own. In step 2 the page talks to a Moost server instead, and `src/api.ts` is the only page file that changes ([What changes on the page](./moost-server#what-changes-on-the-page)). You can also go from here straight to step 3: the browser client's `fallback` gives every URL that isn't OData a plain Atscript DB client ([How URLs are routed](/guide/browser-client#how-urls-are-routed)), so a Moost server can serve the moved sets next to the page. Again, only the URLs change.
:::

## The restock action from SAP CAP's service {#the-restock-action}

SAP CAP declares `restock` as a bound action of Books in [`srv/cat-service.cds`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/srv/cat-service.cds):

```cds
entity Books as projection on my.Books { … } actions {
  @title: 'Restock'
  action restock(quantity : Integer @title: 'Quantity' @mandatory @assert.range: [1, 999]) returns Books;
};
```

and handles it in [`srv/cat-service.js`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/srv/cat-service.js):

```js
// POST /odata/v4/catalog/Books(ID=<ID>)/CatalogService.restock { "quantity": 5 }
// UPDATE skips the input checks (@assert.range), so the handler checks the new stock itself.
this.on("restock", Books, async (req) => {
  const book = await SELECT.one.from(req.subject);
  if (!book) return req.reject(404);
  const stock = (book.stock ?? 0) + req.data.quantity;
  if (stock > 9999) return req.reject(400, "Stock can't go above 9999", "quantity");
  await UPDATE(req.subject).with({ stock });
  return SELECT.one.from(req.subject);
});
```

The page has no code for it. The browser client lists the books' bound actions from the live `$metadata`, and Atscript UI shows Restock as a button on each row, with a form for the quantity. The form is the generated `BooksRestockParams`, so it knows the label, that the quantity is required, and its range of 1 to 999. The call posts `Books(ID=…)/CatalogService.restock` with the book's ETag.

In your own code, the generated handle types the call, with `ops` from `src/generated/catalog.model.gen.ts`:

```ts
odata.call(ops.Books.restock, { row, params: { quantity: 5 } });
```

See [Operations in the browser](/guide/operations#in-the-browser).

## Signing in: each user's own login {#credentials}

The example's service asks for no login, to keep it short. With one, the browser's own session is the login: users sign in to SAP CAP (or to the approuter in front of it), and every call of the page carries that session ([`src/api.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/src/api.ts)), as with an SAP Fiori app. SAP CAP sees each user and authorizes them as before. That's why the page and the service share one origin ([Serving the page](#serving-the-page)). See [Credentials and Sessions](/guide/credentials-sessions).

## What the browser app doesn't cover {#not-covered}

- **Drafts.** Draft-enabled entities (`@odata.draft.enabled`) are read for their active entities, and take no write yet. Keep editing them in your existing app ([Limitations](/guide/limitations#not-supported-yet)).
- **Your existing SAP Fiori apps** keep working next to the new page, against the same service. Nothing replaces them here.

Next: [2. A Moost server in front of SAP CAP](./moost-server) puts a server of yours between the page and SAP CAP.
