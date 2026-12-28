---
outline: deep
---

# 1. A browser app served by SAP CAP

Your SAP® CAP service stays as it is. You add a Vue page made with [Atscript UI](https://ui.atscript.dev), typed from the service's `$metadata`. The page talks OData to the service, and SAP CAP serves the page, so both share one origin.

```text:no-line-numbers
 browser ──OData /odata/v4/catalog──► SAP CAP ──► database
    ▲                                   │
    └──────── the page, from app/ ──────┘
```

The code: [`1_atscript_spa`](https://github.com/moostjs/atscript-odata-from-cap/tree/main/1_atscript_spa), an SAP CAP project as usual (`db/`, `srv/`) plus the page in `src/`.

## Running the browser app {#run-it}

```bash
cd 1_atscript_spa
pnpm dev       # SAP CAP on :4004, and Vite on :5173, which passes /odata on to SAP CAP
pnpm build     # the page, into app/
pnpm start     # SAP CAP, serving the page and the service at :4004
```

SAP CAP keeps the data in memory and loads `db/data/*.csv` on each start.

## Generating the types from SAP CAP's `$metadata` {#generate-the-models}

The types come from the running service. Save its `$metadata` once and commit it; the Atscript plugin turns it into types on every build. With SAP CAP running, `pnpm generate` saves it ([`package.json`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/package.json)):

```bash
atscript-odata fetch http://localhost:${PORT:-4004}/odata/v4/catalog --out src/generated/catalog.xml --language en
```

The command fills in `${PORT:-4004}` itself, in any shell, so it finds SAP CAP where `pnpm dev` started it. A service with a login takes `--user` and `--password`, or `--header` ([Save the `$metadata`](/guide/generating-models#save-the-metadata)). [`atscript.config.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/atscript.config.ts) registers the file:

```ts
odataPlugin({ services: [{ name: "catalog", metadata: "generated/catalog.xml" }] }),
```

Each build writes [`src/generated/catalog.as`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/src/generated/catalog.as), an [Atscript model](/guide/atscript-primer#atscript) with an interface per entity set, and `catalog.model.gen.ts`. Never edit them: after a change to the service, run `pnpm generate` again. See [Generating Models](/guide/generating-models).

## What the generated types carry {#what-the-generated-types-carry}

SAP CAP writes most of your `.cds` model into the `$metadata`. The books in [`db/schema.cds`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/db/schema.cds), with `@title` labels and `@cds.odata.valuelist` from [`srv/cat-service.cds`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/srv/cat-service.cds):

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

become, in `catalog.as`:

```atscript
export interface Books {
    // …
    @meta.label 'Title'
    @meta.required
    @expect.maxLength 111
    @ui.dict.label
    title: string

    @meta.label 'Stock'
    @meta.default '0'
    @expect.min 0
    @expect.max 9999
    stock?: number.int.int32

    // …
    @meta.label 'Genre'
    @expect.maxLength 3
    @ui.valueHelp Genres, 'code'
    @ui.valueHelp.column 'code'
    @ui.valueHelp.column 'name'
    @ui.type 'select'
    @db.rel.FK
    genre_code?: Genres.code
    // …
}
```

- [`@meta.label`](/guide/annotations#meta-label): the labels in the table and the form, from `@title`.
- [`@meta.required`](/guide/annotations#meta-required) and no `?`: `@mandatory` makes the title required, and not blank. The price, without `?`, is required too.
- [`@expect.maxLength 111`](/guide/annotations#expect-maxlength): `String(111)`.
- [`@meta.default '0'`](/guide/annotations#meta-default): a new book's form starts at the default.
- [`@expect.min`](/guide/annotations#expect-min) and [`@expect.max`](/guide/annotations#expect-max): the stock's `@assert.range`, checked in the form.
- [`@ui.valueHelp Genres, 'code'`](/guide/annotations#ui-valuehelp) with its [columns](/guide/annotations#ui-valuehelp-column) and [`@ui.type 'select'`](/guide/annotations#ui-type): a genre dropdown, from the value list and `ValueListWithFixedValues`. The author gets a picker the same way.
- [`@db.rel.FK`](/guide/annotations#db-rel-fk): `genre_code` holds a genre's key (`Genres.code`), from the association.

`cuid` lets a new book leave out its `ID` ([`@db.default.uuid`](/guide/annotations#db-default-uuid)), and `@odata.etag` gives the type a version token ([`@db.column.version.token`](/guide/annotations#db-column-version-token)), which refuses a save over someone else's change.

The names of the author and the genre come from SAP CAP's usual texts, read through the association. The book's own key has a text too, its title:

```cds
ID         @title: 'ID'     @Common.Text: title;
// …
author     @title: 'Author' @Common: { Text: author.name, TextArrangement: #TextOnly };
genre      @title: 'Genre'  @Common: { Text: genre.name, TextArrangement: #TextOnly, ValueListWithFixedValues };
```

The generator makes `name` the dictionary label of `Authors` and `Genres` ([`@ui.dict.label 'text'`](/guide/annotations#ui-dict-label)), so Atscript UI shows a name wherever a code shows: in the table, the filter chips and the form. It reads the names of the codes on the screen with one lookup per dictionary and page. See [Texts through a navigation](/guide/value-helps#texts-through-a-navigation).

The book's text, `ID @Common.Text: title`, makes `title` the dictionary label of `Books` (`@ui.dict.label` on `title`, and [`@ui.valueLabel 'title'`](/guide/annotations#ui-valuelabel) on `ID`). So an action names the books it runs on by their titles: the Restock dialog shows the title, then the book's key, `Persuasion (b7e2d4a0-5c1f-4e8b-8a10-000000000003)`. See [Dictionary labels](/guide/value-helps#dictionary-labels).

::: details Everything the generator reads from an SAP CAP service
| In your `.cds` model                      | In the generated `.as`                                                                                                                                                                                                                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| entities exposed by the service           | one interface per entity set, with [`@db.table`](/guide/annotations#db-table)                                                                                                                                                                                                                          |
| `key` elements                            | [`@meta.id`](/guide/annotations#meta-id)                                                                                                                                                                                                                                                               |
| `cuid` keys                               | [`@db.default.uuid`](/guide/annotations#db-default-uuid): a create may leave the key out                                                                                                                                                                                                               |
| `@title`, `@Common.Label`                 | [`@meta.label`](/guide/annotations#meta-label)                                                                                                                                                                                                                                                         |
| `@description`, doc comments              | [`@meta.description`](/guide/annotations#meta-description), unless there is a quick info (`@Common.QuickInfo`)                                                                                                                                                                                         |
| `String(n)`, `Decimal(p,s)`               | [`@expect.maxLength`](/guide/annotations#expect-maxlength), [`@db.column.precision`](/guide/annotations#db-column-precision)                                                                                                                                                                           |
| `@mandatory`                              | a required field (no `?`); a text also [`@meta.required`](/guide/annotations#meta-required)                                                                                                                                                                                                            |
| `@assert.range` on an integer or `Double` | [`@expect.min`](/guide/annotations#expect-min), [`@expect.max`](/guide/annotations#expect-max)                                                                                                                                                                                                         |
| `@assert.range` on a `Decimal` or `Int64` | listed in the trailer: Atscript checks the bounds of numbers only                                                                                                                                                                                                                                      |
| `@Common.IsDigitSequence`                 | [`@expect.pattern '^\d*$'`](/guide/annotations#expect-pattern) on a text: digits only, or empty                                                                                                                                                                                                        |
| `@UI.MultiLineText`                       | [`@ui.form.type 'textarea'`](/guide/annotations#ui-form-type): a multi-line input in the form                                                                                                                                                                                                          |
| `@readonly` elements, `@Core.Computed`    | [`@meta.readonly`](/guide/annotations#meta-readonly), with [`@db.default.store`](/guide/annotations#db-default-store) on a scalar                                                                                                                                                                      |
| `managed` (`createdAt`, `createdBy`, …)   | read-only fields the service fills ([`@meta.readonly`](/guide/annotations#meta-readonly), [`@db.default.store`](/guide/annotations#db-default-store)); `createdBy` and `modifiedBy` also get [`@meta.description "User's unique ID"`](/guide/annotations#meta-description), from SAP CAP's `User` type |
| `@Common.ValueList`                       | [`@ui.valueHelp`](/guide/annotations#ui-valuehelp) with fills and columns ([Value Helps](/guide/value-helps))                                                                                                                                                                                          |
| `@Common.Text` with `@UI.TextArrangement` | [`@ui.valueLabel`](/guide/annotations#ui-valuelabel); the text of a single key, or a foreign key's through its association (`author.name`): [`@ui.dict.label`](/guide/annotations#ui-dict-label) on the target ([Value Helps](/guide/value-helps#texts-through-a-navigation))                          |
| associations and compositions             | relations, loaded with `$with` ([Relations](/guide/relations))                                                                                                                                                                                                                                         |
| `@odata.etag`                             | the version token `__etag` ([Version Tokens and CSRF](/guide/version-tokens))                                                                                                                                                                                                                          |

The file ends with what the types couldn't express ([the trailer](/guide/what-is-generated#the-trailer-what-the-types-cannot-express)). An SAP CAP service gets the `standard` [dialect](/guide/dialects) by itself.
:::

### SAP CAP's rules still run on every save {#sap-cap-rules}

SAP CAP still checks every save and runs your handlers, such as the bookshop's "one title per author" in [`srv/cat-service.js`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/srv/cat-service.js):

```js
this.before(["CREATE", "UPDATE"], Books, async (req) => {
  // …
  if (twin && twin.ID !== book.ID)
    req.error(400, "This author already has a book with this title", "title");
});
```

The form shows the message under the field it names ([Messages by field](/guide/errors#messages-by-field)).

## Your own UI hints over the generated types {#your-ui-hints}

The generated file is overwritten, so your hints go into [`annotate` blocks](/guide/atscript-primer#how-atscript-odata-uses-it) in [`src/models/catalog.ui.as`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/src/models/catalog.ui.as):

```atscript
annotate Books {
    // …
    @ui.table.width '28ch'
    title

    @ui.table.width '12ch'
    genre_code

    @expect.message 'Enter a price'
    price
}
```

- [`@ui.table.width`](/guide/annotations#ui-table-width): a wider title column, and a narrower one for the genre, so that Restock stays in view beside an open book.
- [`@expect.message`](/guide/annotations#expect-message): a missing price in plain words. SAP CAP's `@mandatory` made the price required, and the validator's own message reads too technical.

SAP Fiori® elements annotations (`@UI.LineItem`, …) aren't read: you lay out the screens here. `src/api.ts` imports this file before the types are used ([Enrich the generated types](/guide/generating-models#enrich-the-generated-types)).

## SAP CAP serving the page from `app/` {#serving-the-page}

SAP CAP's server serves the `app/` folder at its root ([`server.js`](https://cap.cloud.sap/docs/node.js/cds-server#built-in-serverjs): "defaults to ./app"), so the build goes there ([`vite.config.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/vite.config.ts)):

```ts
build: { outDir: "app", emptyOutDir: true },
```

The page and `/odata/v4/catalog` then share one origin: no proxy, no CORS. Hash routes (`#/books`) need no fallback on the server. Behind an approuter or a reverse proxy, keep page and service on one origin the same way ([Reaching the service](/guide/browser-client#reaching-the-service)).

## Proxying `/odata` to SAP CAP in development {#the-dev-proxy}

In development, Vite passes `/odata` on to SAP CAP:

```ts
server: { port: Number(DEV_PORT), proxy: { "/odata": `http://localhost:${PORT}` } },
```

## Building the screens over the OData service {#build-the-screens}

[`src/api.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/src/api.ts) is the only file that knows where the data is:

```ts
export const odata = createODataClientFactory({
  services: [{ baseUrl: "/odata/v4/catalog", model, types: catalog }],
});
setDefaultClientFactory(odata);

/** Reads the live $metadata before the first screen renders: the generated types follow the running service. */
export const connect = () => odata.connect();

/** The screens' entity sets. Each URL names a set; a table or a form reads its columns, fields and actions from it. */
export const urls = { books: odata.urlOf(catalog.Books), authors: odata.urlOf(catalog.Authors) };
```

The screens only take a URL. The books table in [`BooksScreen.vue`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/src/screens/BooksScreen.vue) is `<AsTableRoot :url="urls.books" …>`, and [`BookForm.vue`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/src/components/BookForm.vue) builds the form from the same URL's metadata, after [Atscript UI's form example](https://ui.atscript.dev/forms/canonical-example).

::: tip Keep the URLs in one file
In step 2 only `src/api.ts` changes on the page ([What changes on the page](./moost-server#what-changes-on-the-page)). Going straight to step 3 works too: the browser client's `fallback` gives every URL that isn't OData a plain Atscript DB client ([How URLs are routed](/guide/browser-client#how-urls-are-routed)).
:::

## The restock action from SAP CAP's service {#the-restock-action}

SAP CAP declares a bound action in [`srv/cat-service.cds`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/srv/cat-service.cds) and handles it in `srv/cat-service.js`:

```cds
action restock(quantity : Integer @title: 'Quantity' @mandatory @assert.range: [1, 999]) returns Books;
```

The page has no code for it. The browser client reads the action from the live `$metadata`, and Atscript UI shows a Restock button on each row, with a form built from the generated `BooksRestockParams`. The dialog names the book by its title, `Emma (b7e2d4a0-…)`, since `title` is the dictionary label of `Books`. In your own code, the generated handle types the call:

```ts
odata.call(ops.Books.restock, { row, params: { quantity: 5 } });
```

See [Operations in the Browser](/guide/operations-browser).

## Signing in: each user's own login {#credentials}

The example asks for no login. With one, the browser's session is the login: users sign in to SAP CAP or its approuter, every call carries that session, and SAP CAP authorizes each user as before. See [Credentials and Sessions](/guide/credentials-sessions).

## What the browser app doesn't cover {#not-covered}

- **Drafts kept open.** A draft-enabled entity saves in one go: SAP CAP's draft steps run inside each save ([Draft-enabled Sets](/guide/drafts)). Editing a draft over several visits stays with your SAP Fiori apps. With `cds.odata.put_as_replace` on, a replace of one fails: use update ([Limits](/guide/drafts#limits)).
- **Your SAP Fiori apps** keep working next to the new page, against the same service.

Next: [2. A Moost server in front of SAP CAP](./moost-server).
