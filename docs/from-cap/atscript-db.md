---
outline: deep
---

# 3. Replace SAP CAP with Atscript DB

The same page at the same URLs as [step 2](./moost-server), with no SAP® CAP behind them. The books, authors and genres become tables of your own in SQLite, through [Atscript DB](https://db.atscript.dev), served by [Moost](/guide/atscript-primer#moost) controllers. SAP CAP's rule and action become controller code, and no `@sap/*` package is left.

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

You don't write the model from scratch. Step 2's generated [Atscript model](/guide/atscript-primer#atscript), [`catalog.as`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/generated/catalog.as) already has the keys, labels, lengths, precision, required fields, ranges, dictionary labels, descriptions, value helps, relations and the action's parameters. Copy it and change a few lines:

```bash
cp 2_atscript_moost/src/generated/catalog.as 3_atscript_full/src/models/bookshop.as
```

In [`bookshop.as`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/src/models/bookshop.as), each changed line says what it was (`// was: …`): of the copy's 104 lines of code, 12 went and 15 came, in six groups. They follow; [the step's README](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/README.md#the-model-the-generated-types-made-into-tables) has the whole diff.

### Dropping the OData service's space {#drop-the-space}

```diff
 @db.table 'Books'
-@db.space 'catalog'
+// was: @db.space 'catalog'
 @meta.label 'Book'
```

The same on Authors and Genres. [`@db.space 'catalog'`](/guide/annotations#db-space) named step 2's OData service; without it, the tables join Atscript DB's default space.

### Audit fields that Atscript DB fills {#audit-fields}

```diff
     @meta.readonly
-    @db.default.store
-    createdAt?: string.isoDate
+    // was: @db.default.store
+    @ui.form.hidden // was: nothing (a UI hint: the form leaves the four audit fields out)
+    createdAt?: number.timestamp.created // was: string.isoDate
```

The same for `modifiedAt` (`number.timestamp.updated`), and [`@db.default.store`](/guide/annotations#db-default-store) goes from `createdBy` and `modifiedBy` too. It meant "the service fills it". Now Atscript DB sets the times by their types: `number.timestamp.created` on insert, `number.timestamp.updated` on every update. Nothing fills the users, since nobody signs in ([`onWrite`](#managed-in-onwrite)). [`@ui.form.hidden`](/guide/annotations#ui-form-hidden) keeps the four fields out of the form.

### An integer version instead of SAP CAP's ETag {#the-version}

```diff
     @db.column.version
-    @db.column.version.token
-    __etag: string
+    // was: @db.column.version.token
+    version: number.int // was: __etag: string
```

[`@db.column.version`](/guide/annotations#db-column-version) stays, now on a number: Atscript DB counts the writes, and the form still refuses to save over someone else's change. [`@db.column.version.token`](/guide/annotations#db-column-version-token) goes, since there is no service handing out ETags ([versioning](https://db.atscript.dev/api/versioning)).

### Defaults that the database fills {#defaults}

```diff
     @meta.default '0'
+    @db.default 0 // was: nothing (the service filled its DefaultValue)
     @expect.min 0
```

And [`@db.default 'EUR'`](/guide/annotations#db-default) on `currency`: what an insert stores when it leaves the field out, which the service did before. [`@meta.default`](/guide/annotations#meta-default) stays, so the form still starts with it ([defaults](https://db.atscript.dev/api/defaults)).

### A full-text index for the search box {#full-text-index}

```diff
     @expect.maxLength 111
     @ui.dict.label
+    @db.index.fulltext // was: nothing (SAP CAP answered OData's $search; the search box searches this index now)
+    @ui.table.width '28ch' // was: nothing (a UI hint)
     title: string
```

The search box sends `$search`. Atscript DB looks the words up in this index, [`@db.index.fulltext`](/guide/annotations#db-index-fulltext), which `asc db sync` creates in SQLite (FTS5) and SQLite keeps up to date on every write. The books' `/meta` says they can be searched, and the search box shows.

**The box finds less than SAP CAP's did.** SAP CAP's `$search` matched part of a word, in any case, across the book's text fields and the author's name: `Emm` found Emma, and `austen` found Austen's three books. A full-text index matches words, and only in the fields it holds:

- **On SQLite, as the example has it,** the box finds whole words of the title, in any case, best match first: `emma` and `Pride and` find their books. `Emm` finds nothing unless you type `Emm*`: a trailing `*` matches the start of a word, and the box doesn't add one. `austen` finds nothing, because author names aren't in the index; the Author filter finds an author's books. Words aren't stemmed either (`prejudices` misses Prejudice): [`@db.index.fulltext.language "english"`](/guide/annotations#db-index-fulltext-language) on the table turns that on.
- **For part of a word on SQLite,** its built-in `trigram` tokenizer finds it from three characters on (`Emm` finds Emma), without stemming: give the index a language and map that language to it, `createAdapter(file, { ftsTokenizers: { english: "trigram" } })` ([tokenizers](https://db.atscript.dev/adapters/sqlite#fulltext-trigram)). It's SQLite only, and the example doesn't use it.
- **PostgreSQL, MySQL and MongoDB** match words their own way too: PostgreSQL and MongoDB stem English words and skip stop words by default, MySQL skips stop words and words under three letters, and MongoDB's Atlas Search, an index of its own, can match the start of a word. The details for each database: [full-text search](https://db.atscript.dev/search/).

### UI hints that now live in the model {#ui-hints-in-the-model}

```diff
     @db.column.precision 9, 2
+    @expect.message 'Enter a price' // was: nothing (a UI hint: a missing price in plain words)
     price: decimal
```

Steps 1 and 2 keep their UI hints in `catalog.ui.as`, next to a generated file they can't edit. This file is yours, so the hints sit in it: the form leaves out the key and the audit fields, the widths of the title and the names ([`@ui.table.width`](/guide/annotations#ui-table-width)), the author picker's single column, and the message for a missing price ([`@expect.message`](/guide/annotations#expect-message)). Step 3 has no `catalog.ui.as`.

### What stays as generated in the copy {#what-stays}

Everything else: keys, labels, lengths, precision, required fields, ranges, relations, `BooksRestockParams`, and the value helps, which now name the tables of this file. The descriptions of `createdBy` and `modifiedBy` stay ([`@meta.description "User's unique ID"`](/guide/annotations#meta-description), from SAP CAP's `User` type). So do the dictionary labels ([`@ui.dict.label`](/guide/annotations#ui-dict-label)): on the names, from SAP CAP's `author.name` and `genre.name`, so the page still shows names for the codes; and on `title`, from `ID @Common.Text: title`, so the Restock dialog still names a book by its title, then its key. Keep the field names: screens, saved table presets and filters refer to them.

### What else your own copy may need {#more-to-change}

::: details Changes the bookshop didn't need

- **[`@db.rel.store`](/guide/annotations#db-rel-store) navigations** have no foreign key in the `$metadata`: turn them into foreign-key relations ([relations](https://db.atscript.dev/relations/)).
- **`@odata.*` lines**, such as [`@odata.valueHelpService`](/guide/annotations#odata-valuehelpservice): remove them. Only the OData hosts read them.
- **What the `$metadata` doesn't carry**: other `@assert.*` checks, `@assert.unique`, the bounds in the [trailer](/guide/generating-models#the-trailer-what-the-types-cannot-express). Add them as annotations or controller rules; the [concept map](./concepts) pairs them.
- **Another database or several:** name a [space](https://db.atscript.dev/sync/model-manifest#multi-database-apps-db-space) of your own instead of the default one.
  :::

## Creating the SQLite tables with `asc db sync` {#choose-the-database}

[`atscript.config.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/atscript.config.ts) has no OData plugin now. `db` says where the tables go:

```ts
db: { adapter: "@atscript/db-sqlite", connection: () => process.env.DB_FILE ?? "./bookshop.db" },
```

`pnpm db:sync` runs `asc db sync`, Atscript's command that compares the models with the database: it creates the tables and later applies what changed (`--dry-run` to preview, `--safe` to skip destructive steps). It takes the place of `cds deploy` ([schema sync](https://db.atscript.dev/sync/)). The server opens the same file in [`src/server/db.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/src/server/db.ts):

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

With PostgreSQL or SQLite, you can keep SAP CAP's database. Name the tables and columns as SAP CAP did with [`@db.table`](/guide/annotations#db-table) and [`@db.column`](/guide/annotations#db-column): the qualified entity name with underscores (`my_bookshop_Books`), and `<association>_<key>` for a foreign key (`author_ID`). Then check with `asc db sync --dry-run` that the plan changes nothing you don't want changed.

## The controllers at the same URLs {#serve-it-with-moost}

[`src/server/controllers.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/src/server/controllers.ts) has one controller per table, at step 2's paths. The decorators are step 2's; only the base classes change, to Moost DB's own `AsDbController` (read and write) and `AsDbReadableController` (read only):

```ts
/** Books, read and written. The page reads the names for the author and genre codes from Authors and Genres, whose
 *  names bookshop.as marks as their dictionary labels (`@ui.dict.label`). */
@TableController(Books, "api/catalog/Books")
export class BooksController extends AsDbController<typeof Books> {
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
@DbAction<typeof Books, ["stock"]>("restock", { label: "Restock", requiredFields: ["stock"] })
async restock(
  @DbActionRows() rows: (Pick<Books, "ID" | "stock"> | undefined)[],
  @InputForm(BooksRestockParams) params: BooksRestockParams,
) {
  const ids = rows.map((row) => {
    if (!row) throw notFoundError();
    if ((row.stock ?? 0) + params.quantity > 9999) throw new HttpError(400, "Stock can't go above 9999");
    return row.ID;
  });
  for (const ID of ids) await this.table.updateOne({ ID, stock: $inc(params.quantity) });
}
```

- **`@Post("actions/restock")`**: the HTTP route the action is called at.
- **`@DbAction("restock", { … })`**: makes the method a db action, listed in the books' `/meta`, so Atscript UI shows a Restock button. `requiredFields` loads `stock` with each row.
- **`@DbActionRows()`**: the selected books, loaded for the method; a deleted one comes as `undefined`.
- **`@InputForm(BooksRestockParams)`**: the action's form; Atscript UI asks for the quantity, and the server validates it.
- **[`$inc`](https://db.atscript.dev/api/update-patch#field-ops)** (from `@atscript/db/ops`): the database adds the quantity, so two restocks at once both count.

Like SAP CAP's handler, it answers 404 for a deleted book and refuses a stock past 9999, checking every book before changing any. The page shows the same Restock button, and its dialog names the book by its title: `Emma (b7e2d4a0-…)` ([actions](https://db.atscript.dev/http/actions)).

### Where the other SAP CAP handlers go {#other-handlers}

| SAP CAP                                       | Moost DB                                                                                                   |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `before('CREATE' \| 'UPDATE', …)` on the body | `onWrite(action, data)`: change the body, or return an `HttpError` to refuse                               |
| a rule over the stored rows                   | `checkWrite(ctx)`: after the write, inside its transaction                                                 |
| checks before the write, in the transaction   | `guardWrite(ctx)`                                                                                          |
| `before('READ', …)` restricting rows          | `transformFilter(filter)`                                                                                  |
| actions and functions                         | db actions (`@DbAction`) or endpoints of your own                                                          |
| `@requires`, `@restrict`                      | [Aooth](https://aooth.moost.org) roles and privileges on the controllers: `@ArbacResource`, `@ArbacAction` |

[Moost DB customization](https://db.atscript.dev/http/customization) lists every hook.

## Drafts: nothing to remove {#drafts}

SAP CAP's `@odata.draft.enabled` doesn't move, and nothing in the app needs it to. In steps 1 and 2 the page saved draft-enabled entities in one go, with no draft concept in its code ([Draft-enabled Sets](/guide/drafts)). In step 3 the same insert or update goes straight to the database.

If your business really works with drafts (a long form filled in over days, work in progress shared by a team, a change that waits for approval), make them app data. It's the same model before and after the move, on SAP CAP as on Atscript DB. A status field covers most of it:

```atscript
@db.table 'Orders'
export interface Order {
    // …
    @meta.label 'Status'
    @db.default 'draft'       // a new order starts as a draft
    status: 'draft' | 'submitted' | 'approved'
}
```

- The form saves as often as the user likes; the order stays a `draft` until it is submitted.
- Lists of finished orders filter on `status`.
- A rule in `checkWrite` refuses a `submitted` order that isn't complete.
- For a change that waits for approval, a requests table holds the proposed values, and approving a request writes them to the order.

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
