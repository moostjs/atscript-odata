---
outline: deep
---

# 3. Replace SAP CAP with Atscript DB

The same page at the same URLs as [step 2](./moost-server), with no SAP® CAP behind them. The books, authors and genres become tables of your own in SQLite, through [Atscript DB](https://db.atscript.dev), served by Moost controllers. SAP CAP's rule and action become controller code, and no `@sap/*` package is left.

```text:no-line-numbers
 step 2:  browser ──► /api/catalog/Books ──► ODataTableController ──► SAP CAP ──► database
 step 3:  browser ──► /api/catalog/Books ──► AsDbController ───────────────────► SQLite
```

The code: [`3_atscript_full`](https://github.com/moostjs/atscript-odata-from-cap/tree/main/3_atscript_full).

## What moves together {#what-moves-together}

The example moves all three sets at once. In a bigger app you can move a group at a time, and leave the rest on SAP CAP behind the step 2 server:

- **Related sets move together.** A relation can't cross from Atscript DB to an entity set still on SAP CAP ([Limitations](/guide/limitations#by-design)).
- **Pickers follow the type.** When a value help's type moves, point the value helps that name it at your new type, in `annotate` blocks ([Your own models next to OData sets](/guide/value-helps#your-own-models-next-to-odata-sets)).
- **Operations are rewritten** as controller code ([below](#move-the-logic)).
- **You copy the data** ([below](#the-data)).

## Running the Atscript DB app {#run-it}

```bash
cd 3_atscript_full
pnpm db:sync   # creates the tables in ./bookshop.db (asc db sync)
pnpm seed      # loads db/data/*.csv, SAP CAP's seed data
pnpm dev       # Vite on :5173, running the page and the Moost server
pnpm build && pnpm start   # the built server on :3000
```

## Turning the generated types into tables of your own {#the-model}

You don't write the model from scratch. Step 2's generated [`catalog.as`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/generated/catalog.as) already has the keys, labels, lengths, precision, required fields, ranges, value helps, relations and the action's parameters. Copy it and change a few lines:

```bash
cp 2_atscript_moost/src/generated/catalog.as 3_atscript_full/src/models/bookshop.as
```

In [`bookshop.as`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/src/models/bookshop.as), each changed line says what it was (`// was: …`): 19 lines went and 19 came, out of 106. The groups follow; [the step's README](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/README.md#the-model-the-generated-types-made-into-tables) has the whole diff.

### Dropping the OData service's space {#drop-the-space}

```diff
 @db.table 'Books'
-@db.space 'catalog'
+// was: @db.space 'catalog'
```

The same on Authors and Genres. `@db.space 'catalog'` named step 2's OData service; without it, the tables join Atscript DB's default space.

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
```

The same for `modifiedAt` (`number.timestamp.updated`) and `modifiedBy`. `@db.default.store` meant "the service fills it". Now Atscript DB sets the times by their types, and nothing fills the users, since nobody signs in ([`onWrite`](#managed-in-onwrite)).

### An integer version instead of SAP CAP's ETag {#the-version}

```diff
     @db.column.version
-    @db.column.version.token
-    __etag: string
+    // was: @db.column.version.token
+    version: number.int // was: __etag: string
```

Atscript DB counts the writes, and the form still refuses to save over someone else's change ([versioning](https://db.atscript.dev/api/versioning)).

### Defaults that the database fills {#defaults}

```diff
     @meta.default '0'
+    @db.default 0 // was: nothing (the service filled its DefaultValue)
```

And `@db.default 'EUR'` on `currency`. `@meta.default` stays, so the form still starts with it ([defaults](https://db.atscript.dev/api/defaults)).

### UI hints that can now live in the model {#ui-hints-in-the-model}

```diff
+    @ui.table.width '24ch' // was: nothing (a UI hint, here now that the model is ours: "Arthur Conan Doyle" in full)
     name: string
```

Optional. The generated file was overwritten on every build, so steps 1 and 2 kept such hints in `catalog.ui.as`. The model is yours now.

### What stays as generated in the copy {#what-stays}

Everything else: keys, labels, lengths, precision, required fields, ranges, relations, `BooksRestockParams`, and the value helps, which now name the tables of this file. Keep the field names too: screens, saved table presets and filters refer to them.

### What else your own copy may need {#more-to-change}

::: details Changes the bookshop didn't need

- **`@db.rel.store` navigations** have no foreign key in the `$metadata`: turn them into foreign-key relations ([relations](https://db.atscript.dev/relations/)).
- **`@odata.*` lines**, such as `@odata.valueHelpService`: remove them. Only the OData hosts read them.
- **What the `$metadata` doesn't carry**: other `@assert.*` checks, `@assert.unique`, the bounds in the [trailer](/guide/generating-models#the-trailer-what-the-types-cannot-express). Add them as annotations or controller rules; the [concept map](./concepts) pairs them.
- **Another database or several:** name a [space](https://db.atscript.dev/sync/model-manifest#multi-database-apps-db-space) of your own instead of the default one.
  :::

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

[`atscript.config.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/atscript.config.ts) has no OData plugin now. `db` says where the tables go:

```ts
db: { adapter: "@atscript/db-sqlite", connection: () => process.env.DB_FILE ?? "./bookshop.db" },
```

`pnpm db:sync` runs `asc db sync`, which creates the tables and later applies what changed (`--dry-run` to preview, `--safe` to skip destructive steps). It takes the place of `cds deploy` ([schema sync](https://db.atscript.dev/sync/)). The server opens the same file in [`src/server/db.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/src/server/db.ts):

```ts
export const db = createAdapter(process.env.DB_FILE ?? "./bookshop.db");
provideDbSpace(db); // the controllers find their tables here: the types name no @db.space now
```

PostgreSQL, MySQL and MongoDB work the same way, with another `adapter` ([setup](https://db.atscript.dev/guide/setup)).

::: details Some sets still on SAP CAP
Keep the OData plugin for them, and keep their generated files out of sync:

```ts
db: { adapter: "@atscript/db-postgres", connection: process.env.DATABASE_URL!, exclude: ["src/generated/**"] },
```

One Moost app then serves both: OData controllers for the sets on SAP CAP, Atscript DB controllers for the moved ones.
:::

## Moving the data {#the-data}

Nothing moves the rows for you. The example fills empty tables in one of two ways:

- **`pnpm seed`** loads SAP CAP's `db/data/*.csv`, as `cds deploy` did ([`scripts/seed.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/scripts/seed.ts)). Parents go first:

  ```ts
  await db.getTable(Genres).insertMany(csv("Genres", Genres) as Genres[]);
  await db.getTable(Authors).insertMany(csv("Authors", Authors) as Authors[]);
  await db.getTable(Books).insertMany(csv("Books", Books) as Books[]);
  ```

- **`pnpm copy-from-cap`** copies the rows of a running SAP CAP service, step 2's by default, as OData JSON ([`scripts/copy-from-cap.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/scripts/copy-from-cap.ts)). It's a one-off copy for this example, not a migration tool.

### Using the database SAP CAP already uses {#existing-database}

With PostgreSQL or SQLite, you can keep SAP CAP's database. Name the tables and columns as SAP CAP did with `@db.table` and `@db.column`: the qualified entity name with underscores (`my_bookshop_Books`), and `<association>_<key>` for a foreign key (`author_ID`). Then check with `asc db sync --dry-run` that the plan changes nothing you don't want changed.

## The controllers at the same URLs {#serve-it-with-moost}

[`src/server/controllers.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/src/server/controllers.ts) has one controller per table, at step 2's paths:

```ts
/** Books: read through the view BookRow (each book with its author's and genre's names), written to the table. */
@TableController(BookRow, "api/catalog/Books")
export class BooksController extends AsDbController<typeof BookRow> {
  // … onWrite, checkWrite and restock: below
}

/** Authors: read-only, as SAP CAP's @readonly made them. */
@ReadableController(Authors, "api/catalog/Authors")
export class AuthorsController extends AsDbReadableController<typeof Authors> {}
// … Genres the same way: the genre picker's list
```

[`src/server/main.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/src/server/main.ts) has no SAP CAP to wait for. The page is step 2's, file for file, and the server's `/meta` now describes Atscript DB tables ([Moost DB controllers](https://db.atscript.dev/http/)).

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

`checkWrite` runs after the write, inside its transaction, on the books as stored: an update that sends the title alone is checked too. A refusal rolls back, and the form shows the message under the title ([`checkWrite`](https://db.atscript.dev/http/customization#checkwrite)).

### SAP CAP's `managed` aspect in `onWrite` {#managed-in-onwrite}

SAP CAP ignored audit fields a client sent; `onWrite` drops them too:

```ts
protected override onWrite(_action: TDbWriteAction, data: unknown) {
  const strip = ({ createdAt, createdBy, modifiedAt, modifiedBy, ...book }: Record<string, unknown>) => book;
  return Array.isArray(data) ? data.map(strip) : strip(data as Record<string, unknown>);
}
```

With users, fill `createdBy` and `modifiedBy` here ([`onWrite`](https://db.atscript.dev/http/customization#onwrite)).

### Restock as a db action of your own {#restock}

The bound action becomes a db action, with `BooksRestockParams` from the copy as its form:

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

Like SAP CAP's handler, it answers 404 for a deleted book and refuses a stock past 9999, checking every book before changing any. The page shows the same Restock button ([actions](https://db.atscript.dev/http/actions)).

### Where the other SAP CAP handlers go {#other-handlers}

| SAP CAP                                       | Moost DB                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------- |
| `before('CREATE' \| 'UPDATE', …)` on the body | `onWrite(action, data)`: change the body, or return an `HttpError` to refuse |
| a rule over the stored rows                   | `checkWrite(ctx)`: after the write, inside its transaction                   |
| checks before the write, in the transaction   | `guardWrite(ctx)`                                                            |
| `before('READ', …)` restricting rows          | `transformFilter(filter)`                                                    |
| actions and functions                         | db actions (`@DbAction`) or endpoints of your own                            |
| `@requires`, `@restrict`                      | [Aooth](https://aooth.moost.org): `@ArbacResource`, `@ArbacAction`           |

[Moost DB customization](https://db.atscript.dev/http/customization) lists every hook.

## Dropping the SAP CAP runtime {#drop-the-sap-cap-runtime}

Step 3 has no `.cds` files, no `srv/`, no `src/generated/`, and no `@sap/*` package; only `db/data/*.csv` stays, for the seed. In your app, when the last set has moved:

- [ ] Every screen reads an Atscript DB endpoint, and the OData plugin config and generated files are gone.
- [ ] Nothing else needs the OData API. Atscript DB serves its own REST protocol, so an SAP Fiori® elements app or an SAP S/4HANA® integration that reads the service needs an OData service of its own.
- [ ] Sign-in has a new home, with [Aooth](https://aooth.moost.org) or the Moost auth of your choice. The example has none, so `createdBy` and `modifiedBy` stay empty.
- [ ] Deployment runs `asc db sync` instead of `cds deploy`.
- [ ] `@sap/cds`, its plugins, the `.cds` files and the SAP CAP build steps are removed.

## See also

- [Concept Map: SAP CAP to Atscript](./concepts)
- [Atscript DB](https://db.atscript.dev): tables, relations, views, sync
- [Moost DB controllers](https://db.atscript.dev/http/): the REST endpoints and their hooks
