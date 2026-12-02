---
outline: deep
---

# 3. Replace SAP CAP with Atscript DB

The same page at the same URLs as [step 2](./moost-server), with no SAP® CAP behind them. The books, authors and genres become tables of your own in SQLite, through [Atscript DB](https://db.atscript.dev), and Moost controllers serve them. SAP CAP's rule and action are controller code now, and no `@sap/*` package is left.

```text:no-line-numbers
 step 2:  browser ──► /api/catalog/Books ──► ODataTableController ──► SAP CAP ──► database
 step 3:  browser ──► /api/catalog/Books ──► AsDbController ───────────────────► SQLite
```

The code is [`3_atscript_full`](https://github.com/moostjs/atscript-odata-from-cap/tree/main/3_atscript_full) in the [example repo](/from-cap/#the-example-repo).

## What moves together {#what-moves-together}

The example moves its three sets at once. In a bigger app you can move a group of related sets at a time, and leave the rest on SAP CAP behind the step 2 server. A few things decide what goes together:

- **Related sets move together.** A relation between a table on Atscript DB and an entity set still on SAP CAP is not supported: a relation stays within one service (see [Limitations](/guide/limitations#by-design)). Move a set with the sets it relates to.
- **Pickers follow the type.** A value help names the type it picks from. When that type moves, point the value helps that name it at your new type, in `annotate` blocks; a Moost server gives every type it serves its URL, both ways (see [Your own models next to OData sets](/guide/value-helps#your-own-models-next-to-odata-sets)).
- **Operations are rewritten.** The service's handlers, actions and functions become controller code ([Moving SAP CAP's handlers and actions](#move-the-logic)).
- **You copy the data.** Nothing moves the rows for you ([Moving the data](#the-data)).

## Running the Atscript DB app {#run-it}

```bash
cd 3_atscript_full
pnpm db:sync   # creates the tables in ./bookshop.db (asc db sync)
pnpm seed      # loads db/data/*.csv, SAP CAP's seed data
pnpm dev       # Vite on :5173, running the page and the Moost server
```

Open `http://localhost:5173`. `DB_FILE` moves the database file. To run the build:

```bash
pnpm build     # the page into dist/client, the server into dist/server
pnpm start     # the Moost server on :3000 (PORT)
```

## Turning the generated types into tables of your own {#the-model}

You don't write the model from scratch: step 2 already has it. [`2_atscript_moost/src/generated/catalog.as`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/generated/catalog.as) holds every entity set with its keys, labels, lengths, decimal precision, required fields, ranges, value helps, relations and the action's parameters, all read from SAP CAP's `$metadata`. Copy it, then change a few lines.

```bash
cp 2_atscript_moost/src/generated/catalog.as 3_atscript_full/src/models/bookshop.as
```

In your own app, that's a copy from `src/generated/` to a model folder of yours. In [`src/models/bookshop.as`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/src/models/bookshop.as), each changed line says what it was (`// was: …`). Of the copy's 106 lines of code, 19 went and 19 came. The groups follow, and the whole diff is in [the step's README](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/README.md#the-model-the-generated-types-made-into-tables).

### Dropping the OData service's space {#drop-the-space}

```diff
 @db.table 'Books'
-@db.space 'catalog'
+// was: @db.space 'catalog'
 @meta.label 'Book'
```

The same on Authors and Genres. `@db.space 'catalog'` named the OData service of step 2. Without it, the tables join Atscript DB's default space. To keep several databases apart, name a [space](https://db.atscript.dev/sync/model-manifest#multi-database-apps-db-space) of your own.

### Audit fields that Atscript DB fills {#audit-fields}

```diff
     @meta.readonly
-    @db.default.store
-    createdAt?: string.isoDate
+    // was: @db.default.store
+    createdAt?: number.timestamp.created // was: string.isoDate

     @meta.readonly
-    @db.default.store
+    // was: @db.default.store (SAP CAP put the user here)
     createdBy?: string

     @meta.readonly
-    @db.default.store
-    modifiedAt?: string.isoDate
+    // was: @db.default.store
+    modifiedAt?: number.timestamp.updated // was: string.isoDate

     @meta.readonly
-    @db.default.store
+    // was: @db.default.store (SAP CAP put the user here)
     modifiedBy?: string
```

`@db.default.store` means "the service fills it": SAP CAP's `managed` aspect filled all four. Now Atscript DB sets the two times by their types, as epoch milliseconds, and the books' controller drops all four from a request ([SAP CAP's `managed` aspect in `onWrite`](#managed-in-onwrite)). Nothing fills `createdBy` and `modifiedBy` here, because nobody signs in.

### An integer version instead of SAP CAP's ETag {#the-version}

```diff
     @db.column.version
-    @db.column.version.token
-    __etag: string
+    // was: @db.column.version.token
+    version: number.int // was: __etag: string
```

SAP CAP's ETag was a token it issued. Atscript DB counts the writes in an integer, and the form still refuses to save over someone else's change ([Atscript DB versioning](https://db.atscript.dev/api/versioning)).

### Defaults that the database fills {#defaults}

```diff
     @meta.default '0'
+    @db.default 0 // was: nothing (the service filled its DefaultValue)
     @expect.min 0
```

```diff
     @meta.default 'EUR'
+    @db.default 'EUR' // was: nothing (the service filled its DefaultValue)
     @expect.maxLength 3
```

SAP CAP filled its defaults; now the database does ([defaults](https://db.atscript.dev/api/defaults)). `@meta.default` stays, so the form still starts with them.

### UI hints that can now live in the model {#ui-hints-in-the-model}

```diff
     @expect.maxLength 111
+    @ui.table.width '24ch' // was: nothing (a UI hint, here now that the model is ours: "Arthur Conan Doyle" in full)
     name: string
```

The same for the genre's name. Steps 1 and 2 keep their UI hints in `catalog.ui.as`, because the generated file is overwritten. The model is yours now, so they can sit in it. This one is optional.

### What stays as generated in the copy {#what-stays}

Everything else: the keys, labels, lengths and precision, the required fields and ranges from `@mandatory` and `@assert.range`, the relations, and `BooksRestockParams`, the action's form. The value helps stay too. They name `Authors` and `Genres`, which are now the tables of this file.

Keep the field names of your `.cds` model, as the copy does. The screens, saved table presets and filters refer to fields by name, so the same names keep them working.

### What else your own copy may need {#more-to-change}

The bookshop's copy needed nothing more. Yours may:

- **`@db.rel.store` navigations**, which have no foreign key in the `$metadata`: turn them into foreign-key relations (`@db.rel.FK` and `@db.rel.to`, `@db.rel.from` on the other side; see [Atscript DB relations](https://db.atscript.dev/relations/)).
- **`@odata.*` lines**, such as `@odata.valueHelpService`: remove them. Only the OData hosts read them.
- **What the `$metadata` doesn't carry**: the other `@assert.*` checks, `@assert.unique`, and the bounds listed in the [trailer](/guide/generating-models#the-trailer-what-the-types-cannot-express). Add each as an annotation where Atscript has one, or as a rule in the controller. The [concept map](./concepts) pairs them.

## The author's and genre's names, through the view `BookRow` {#the-names}

SAP CAP's service adds the author's and the genre's names to each book, and points the two keys at them, so a table shows "Jane Austen" instead of a UUID ([`srv/cat-service.cds`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/srv/cat-service.cds)):

```cds
entity Books as projection on my.Books { *, author.name as authorName, genre.name as genreName } actions { … };
// …
author     @title: 'Author' @Common: { Text: authorName, TextArrangement: #TextOnly };
genre      @title: 'Genre'  @Common: { Text: genreName, TextArrangement: #TextOnly, ValueListWithFixedValues };
```

**In steps 1 and 2**, SAP CAP's value lists don't return these names, so a pick couldn't fill them. The generator leaves the two texts out and lists them at the end of `catalog.as`. [`src/models/catalog.ui.as`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/models/catalog.ui.as) adds them back: `@ui.valueLabel` shows the name next to the key, and `@ui.valueHelp.fill` fills it on a pick.

```atscript
annotate Books {
    // The key shows as its name, and a pick fills the name at once. SAP CAP's value list doesn't return the name,
    // so the generator leaves these two out (see the end of catalog.as).
    @ui.valueLabel 'authorName', 'text'
    @ui.valueHelp.fill 'authorName', 'name'
    @ui.valueHelp.column 'name' // the author picker lists names only: it replaces the generated ID and name columns
    author_ID

    @ui.valueLabel 'genreName', 'text'
    @ui.valueHelp.fill 'genreName', 'name'
    genre_code

    @ui.form.hidden
    authorName

    @ui.form.hidden
    genreName
    // …
}
```

**In step 3**, a table holds its own columns only. So the two names leave `Books`, and a writable view joins them in:

```diff
-    @meta.label 'Author name'
-    @meta.readonly
-    @db.default.store
-    authorName?: string
-
-    @meta.label 'Genre name'
-    @meta.readonly
-    @db.default.store
-    genreName?: string
+    // was: authorName and genreName, SAP CAP's names of the author and the genre (now in the view BookRow, below)
```

```diff
+// was: nothing. SAP CAP's projection `CatalogService.Books { *, author.name as authorName, genre.name as genreName }`:
+// each book with its author's and genre's names, read through this view and written to the Books table.
+@db.view 'BookRows'
+@db.view.for Books
+@db.view.joins Authors, `Authors.ID = Books.author_ID`, 'left'
+@db.view.joins Genres, `Genres.code = Books.genre_code`, 'left'
+@db.view.writable
+@meta.label 'Book'
+export interface BookRow extends Books {
+    @meta.label 'Author name'
+    authorName?: Authors.name
+
+    @meta.label 'Genre name'
+    genreName?: Genres.name
+}
```

```diff
-// Not expressed in these types (2):
-// - CatalogService.Books/author_ID: text authorName (a pick of the value help does not fill the text, which would then go stale (the value list does not return it))
-// - CatalogService.Books/genre_code: text genreName (a pick of the value help does not fill the text, which would then go stale (the value list does not return it))
+// was: the generator's list of what the types didn't express (the two texts, now in the view and catalog.ui.as)
```

- **Read through the view, written to the table.** `@db.view.writable` makes `BookRow` the books' read model. The books' controller is declared on `BookRow`, so it reads through the view and writes to `Books` ([writable views](https://db.atscript.dev/views/writable-views)).
- **The same hints, on the view.** [`3_atscript_full/src/models/catalog.ui.as`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/src/models/catalog.ui.as) annotates `BookRow` now, with the hints of steps 1 and 2.
- **No search box on the books.** SAP CAP answered OData's `$search`. Atscript DB searches a full-text index (`@db.index.fulltext`), and on SQLite a view doesn't search its table's index, so the books, read through `BookRow`, offer none. Filter by title in its column menu instead.

## Creating the SQLite tables with `asc db sync` {#choose-the-database}

[`atscript.config.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/atscript.config.ts) has no OData plugin any more: the models are yours. `db` says where `asc db sync` creates the tables:

```ts
export default defineConfig({
  rootDir: "src",
  plugins: [ts(), dbPlugin(), uiPlugin()],
  db: { adapter: "@atscript/db-sqlite", connection: () => process.env.DB_FILE ?? "./bookshop.db" },
});
```

`pnpm db:sync` runs `asc db sync`. It creates the tables from the models, and on later runs applies what changed: `--dry-run` shows the plan first, and `--safe` skips destructive steps. In your deployment it takes the place of `cds deploy` ([schema sync](https://db.atscript.dev/sync/)).

The server opens the same file in [`src/server/db.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/src/server/db.ts):

```ts
import "../models/catalog.ui.as"; // the app's annotate blocks, before the types are used: /meta serves them to the page
import { createAdapter } from "@atscript/db-sqlite";
import { provideDbSpace } from "@atscript/moost-db";

export const db = createAdapter(process.env.DB_FILE ?? "./bookshop.db");
provideDbSpace(db); // the controllers find their tables here: the types name no @db.space now
```

SQLite keeps the example small. PostgreSQL, MySQL and MongoDB work the same way, with another `adapter` and `connection` ([Atscript DB setup](https://db.atscript.dev/guide/setup)).

**Some sets still on SAP CAP?** Keep the OData plugin for them, and keep their generated files out of sync with `exclude`:

```ts
db: {
  adapter: "@atscript/db-postgres",
  connection: process.env.DATABASE_URL!,
  exclude: ["src/generated/**"], // the generated OData types are no tables of this database
},
```

One Moost app can serve both kinds side by side: an OData space with OData controllers for the sets still on SAP CAP, and an Atscript DB space for the moved ones.

## Moving the data {#the-data}

Nothing moves the rows for you. The example has two ways to fill the tables, both run on empty tables:

- **SAP CAP's seed data.** `pnpm seed` runs [`scripts/seed.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/scripts/seed.ts). It loads `db/data/*.csv` as they were, which is what `cds deploy` did with them. The CSV holds text only, so `coerceForType` parses each row by its type:

  ```ts
  function csv(entity: string, type: TAtscriptAnnotatedType): unknown[] {
    const [header, ...lines] = readFileSync(`db/data/my.bookshop-${entity}.csv`, "utf8")
      .trim()
      .split(/\r?\n/);
    const names = header!.split(";");
    return lines.map((line) => {
      const row = Object.fromEntries(line.split(";").map((value, i) => [names[i], value]));
      return coerceForType(type, row);
    });
  }

  // The code lists and the authors first: the books point at them
  await db.getTable(Genres).insertMany(csv("Genres", Genres) as Genres[]);
  await db.getTable(Authors).insertMany(csv("Authors", Authors) as Authors[]);
  await db.getTable(Books).insertMany(csv("Books", Books) as Books[]);
  ```

- **The rows of a running SAP CAP service.** `pnpm copy-from-cap` runs [`scripts/copy-from-cap.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/scripts/copy-from-cap.ts). It reads each entity set of step 2's SAP CAP as OData JSON, page after page, and inserts what the tables keep (`CAP_URL` points it elsewhere). SAP CAP keeps the times as ISO text, the tables as epoch milliseconds:

  ```ts
  const times = (book: Record<string, unknown>) => ({
    createdAt: Date.parse(String(book.createdAt)),
    modifiedAt: Date.parse(String(book.modifiedAt)),
  });
  await db
    .getTable(Books)
    .insertMany(books.map((book) => ({ ...book, ...times(book) })) as Books[]);
  ```

  It's a one-off copy for this example's three tables, not a migration tool. For a real app, write the same with your database's tools or a script like this one.

[`scripts/run.mjs`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/scripts/run.mjs) runs both with their `.as` imports compiled.

### Using the database SAP CAP already uses {#existing-database}

With PostgreSQL or SQLite, you can keep SAP CAP's database. Name the tables and columns as SAP CAP created them, with `@db.table` and `@db.column`, and check with `asc db sync --dry-run` that the plan changes nothing you don't want changed; `--safe` skips destructive steps. SAP CAP's default names are the qualified entity name with dots as underscores (`my_bookshop_Books`), and `<association>_<key>` for the foreign key of a managed association (`author_ID`). Compare them with what your database holds.

## The controllers at the same URLs {#serve-it-with-moost}

[`src/server/controllers.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/src/server/controllers.ts) has one controller per table, at the paths of step 2:

```ts
/** Books: read through the view BookRow (each book with its author's and genre's names), written to the table. */
@TableController(BookRow, "api/catalog/Books")
export class BooksController extends AsDbController<typeof BookRow> {
  // … onWrite, checkWrite and restock: below
}

/** Authors: read-only, as SAP CAP's @readonly made them. */
@ReadableController(Authors, "api/catalog/Authors")
export class AuthorsController extends AsDbReadableController<typeof Authors> {}

/** Genres: the genre picker's list. A value help appears only where its target has a URL. */
@ReadableController(Genres, "api/catalog/Genres")
export class GenresController extends AsDbReadableController<typeof Genres> {}
```

[`src/server/main.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/src/server/main.ts) has no SAP CAP to wait for any more:

```ts
import "./db"; // the SQLite tables, where the controllers find them
import { AuthorsController, BooksController, GenresController } from "./controllers";

const app = new Moost();
app.adapter(new MoostHttp({ router: { disableDuplicatePath: true } })).listen();
// …
app.registerControllers(BooksController, AuthorsController, GenresController);
await app.init();
```

The page is step 2's, file for file: `index.html`, `src/api.ts`, the screens and the components. It reads the same URLs, and the server's `/meta` now describes Atscript DB tables. See [Moost DB controllers](https://db.atscript.dev/http/).

## Moving SAP CAP's handlers and actions into the controllers {#move-the-logic}

### The rule "one title per author" in `checkWrite` {#the-rule}

::: code-group

```js [SAP CAP: srv/cat-service.js]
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

```ts [Atscript DB: src/server/controllers.ts]
protected override async checkWrite(ctx: TDbWriteCheckContext) {
  const books = await this.table.findMany({ filter: { $or: [...ctx.filters] }, controls: { $select: ["author_ID", "title"] } });
  for (const { author_ID, title } of books) {
    if (author_ID && (await ctx.count({ author_ID, title })) > 1) {
      throw new ValidatorError([{ path: "title", message: "This author already has a book with this title" }]);
    }
  }
}
```

:::

`checkWrite` runs inside the write's transaction, after the write. It reads the books as stored, so an update that sends the title alone is checked too, with no merging by hand. A refusal rolls the write back. The `ValidatorError` names the field, and the form shows the message under the title, as before. See [`checkWrite`](https://db.atscript.dev/http/customization#checkwrite).

### SAP CAP's `managed` aspect in `onWrite` {#managed-in-onwrite}

SAP CAP ignored the audit fields a client sent. The books' controller does the same in `onWrite`, which sees every write body first:

```ts
protected override onWrite(_action: TDbWriteAction, data: unknown) {
  const strip = ({ createdAt, createdBy, modifiedAt, modifiedBy, ...book }: Record<string, unknown>) => book;
  return Array.isArray(data) ? data.map(strip) : strip(data as Record<string, unknown>);
}
```

With users, this is also where `createdBy` and `modifiedBy` get filled. See [`onWrite`](https://db.atscript.dev/http/customization#onwrite).

### Restock as a db action of your own {#restock}

SAP CAP's bound action becomes a db action of the books' controller. Its form is `BooksRestockParams`, the parameters type that came with the copy:

```ts
@Post("actions/restock")
@DbAction<typeof BookRow, ["stock"]>("restock", { label: "Restock", requiredFields: ["stock"] })
async restock(
  @DbActionRows() rows: (Pick<Books, "ID" | "stock"> | undefined)[],
  @InputForm(BooksRestockParams) params: BooksRestockParams,
) {
  const books = rows.map((row) => {
    if (!row) throw notFoundError();
    const stock = (row.stock ?? 0) + params.quantity;
    if (stock > 9999) throw new HttpError(400, "Stock can't go above 9999");
    return { ID: row.ID, stock };
  });
  for (const book of books) await this.table.updateOne(book);
}
```

`@DbActionRows()` hands it each selected book with the fields in `requiredFields` (a deleted book as `undefined`). Like SAP CAP's handler, it answers 404 for a deleted book and refuses a stock past 9999, after checking every book and before changing any. Atscript UI reads the action from the books' `/meta`, so the page shows the same Restock button and form. See [Atscript DB actions](https://db.atscript.dev/http/actions).

### Where the other SAP CAP handlers go {#other-handlers}

| SAP CAP                                       | Moost DB                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------- |
| `before('CREATE' \| 'UPDATE', …)` on the body | `onWrite(action, data)`: change the body, or return an `HttpError` to refuse |
| a rule over the stored rows                   | `checkWrite(ctx)`: after the write, inside its transaction                   |
| checks before the write, in the transaction   | `guardWrite(ctx)`                                                            |
| `before('READ', …)` restricting rows          | `transformFilter(filter)`                                                    |
| `@assert.*`, `@mandatory`                     | annotations in the model: `@expect.*`, `@meta.required`                      |
| actions and functions                         | db actions (`@DbAction`) or endpoints of your own                            |

`@requires` and `@restrict` become [Aooth](https://aooth.moost.org) roles with `@ArbacResource` and `@ArbacAction` on the controllers. [Moost DB customization](https://db.atscript.dev/http/customization) lists every hook.

## Dropping the SAP CAP runtime {#drop-the-sap-cap-runtime}

The example's step 3 has no `db/schema.cds`, no `srv/` and no `src/generated/`, and its [`package.json`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/package.json) lists no `@sap/*` package. Only `db/data/*.csv` stays, for the seed. In your app, when the last set has moved:

- [ ] Every screen reads an Atscript DB endpoint; the OData plugin config and the generated files of retired services are gone.
- [ ] No other consumer needs the OData API. Atscript DB serves its own REST protocol, not OData: an integration with SAP S/4HANA® or an SAP Fiori® elements app that reads the service needs an OData service of its own.
- [ ] Authentication has a new home: your identity provider, with [Aooth](https://aooth.moost.org) or the Moost authentication of your choice, in place of the SAP CAP setup. The example has no users: `createdBy` and `modifiedBy` stay empty.
- [ ] The data lives in the database Atscript DB syncs, and the deployment pipeline runs `asc db sync` instead of `cds deploy`.
- [ ] `@sap/cds` and its plugins, the `.cds` files and the SAP CAP build steps are removed.

The app is then an Atscript and Moost app on Node.js, with open-source dependencies, on the host and database you choose.

## See also

- [Concept Map: SAP CAP to Atscript](./concepts): what you write in SAP CAP, and its Atscript counterpart.
- [Atscript DB](https://db.atscript.dev): tables, relations, views, sync.
- [Moost DB controllers](https://db.atscript.dev/http/): the REST endpoints and their hooks.
