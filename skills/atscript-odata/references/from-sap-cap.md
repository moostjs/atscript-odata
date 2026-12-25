# From SAP CAP

Moving an SAP CAP app to Atscript in three steps, each a working app. Worked through in the example repo https://github.com/moostjs/atscript-odata-from-cap (a bookshop: Books, `@readonly` Authors, a Genres code list, one rule, one bound action `restock`), one folder per step:

| Step                                | Folder             | Page talks to                      | SAP CAP                  |
| ----------------------------------- | ------------------ | ---------------------------------- | ------------------------ |
| 1. Browser app served by SAP CAP    | `1_atscript_spa`   | SAP CAP's OData, browser client    | runs, serves the page    |
| 2. Moost server in front of SAP CAP | `2_atscript_moost` | `/api/catalog/<Set>` (REST)        | runs, behind the server  |
| 3. Replace SAP CAP with Atscript DB | `3_atscript_full`  | the same `/api/catalog/<Set>` URLs | gone (SQLite, no `@sap`) |

Steps 1–2 are this skill; step 3's tables, sync and hooks are mostly the atscript-db skill.

## Step 1: browser app served by SAP CAP

```bash
npx atscript-odata fetch 'http://localhost:${PORT:-4004}/odata/v4/catalog' --out src/generated/catalog.xml --language en  # fetch fills in ${NAME:-default} itself
```

```ts
// atscript.config.ts
plugins: [
  ts(),
  dbPlugin(),
  uiPlugin(),
  odataPlugin({ services: [{ name: "catalog", metadata: "generated/catalog.xml" }] }),
];
// src/api.ts: the only file that knows where the data is
import "./models/catalog.ui.as"; // annotate blocks before the types are used
const odata = createODataClientFactory({
  services: [{ baseUrl: "/odata/v4/catalog", model, types: catalog }],
});
setDefaultClientFactory(odata);
export const connect = () => odata.connect(); // await before mounting
export const urls = { books: odata.urlOf(catalog.Books), authors: odata.urlOf(catalog.Authors) };
// vite.config.ts: server.proxy { "/odata": "http://localhost:4004" }; build.outDir "app" (SAP CAP serves ./app at its root)
```

Screens take `urls.*` only: `<AsTableRoot :url="urls.books">`, forms from `getMetaEntry(urls.books)`. Bound actions show as row buttons with no page code; the dialog names each row by the set's `@ui.dict.label`, then its full key (`ID @Common.Text: title` → `Emma (b7e2d4a0-…)`); typed call `odata.call(ops.Books.restock, { row, params })`. `--user`/`--password` or `--header "Authorization: …"` when the service needs a login. Full setup: [getting-started.md](getting-started.md).

## What the `.cds` model becomes (generated)

| In the `.cds` model                                    | In the generated `.as`                                                                                                                                                                             |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| entities the service exposes, `key`                    | one `@db.table` interface per entity set, `@meta.id`                                                                                                                                               |
| `cuid`                                                 | `@db.default.uuid`: a create may leave the key out                                                                                                                                                 |
| `@title`, `@Common.Label`; `String(n)`, `Decimal(p,s)` | `@meta.label`; `@expect.maxLength`, `@db.column.precision`                                                                                                                                         |
| `@description`, doc comments; `@UI.MultiLineText`      | `@meta.description` (their `Core.Description`, unless `@Common.QuickInfo`); `@ui.form.type 'textarea'` (a code with a value help keeps its picker)                                                 |
| `default <value>`                                      | `@meta.default` (the form starts with it; the service fills it)                                                                                                                                    |
| `@readonly` elements, `@Core.Computed`, `managed`      | `@meta.readonly`, plus `@db.default.store` on scalars                                                                                                                                              |
| `@mandatory`; `@assert.range` on an integer, `Double`  | required (no `?`), a text also `@meta.required`; `@expect.min`/`.max`                                                                                                                              |
| `@assert.range` on a `Decimal`, `Int64`                | listed in the trailer (Atscript bounds check numbers only)                                                                                                                                         |
| `@Common.ValueList`, `@cds.odata.valuelist`            | `@ui.valueHelp` + `.fill` + `.column` ([value-helps.md](value-helps.md))                                                                                                                           |
| `ValueListWithFixedValues`                             | also `@ui.type 'select'` (a dropdown)                                                                                                                                                              |
| `@Common.Text` + `@UI.TextArrangement`                 | `@ui.valueLabel`; a single key's text, or an FK's through its association (`author.name`): `@ui.dict.label` on the target, else `@ui.valueHelp.label` on the FK ([value-helps.md](value-helps.md)) |
| associations, compositions                             | relations, loaded with `$with` ([relations.md](relations.md))                                                                                                                                      |
| `@odata.etag`                                          | the version token `__etag` ([writes.md](writes.md))                                                                                                                                                |
| actions, functions                                     | `<Name>Params` forms (bound: type + op, `BooksRestockParams`) + `ops` handles ([operations.md](operations.md))                                                                                     |

## Rules (steps 1–2)

| #   | Rule                                                                                                                                                                                                                                                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | An SAP CAP service gets the `standard` dialect by itself ([dialects.md](dialects.md)).                                                                                                                                                                                                                                                               |
| 2   | `@UI` annotations (line items, field groups, facets) are not read: lay out screens with `@ui.table.*` / `@ui.form.*` in `annotate` blocks of your own `.as` file, imported once before the types are used.                                                                                                                                           |
| 3   | SAP CAP's checks and handlers still run on every write; their `400` messages reach the form fields they name ([errors.md](errors.md)).                                                                                                                                                                                                               |
| 4   | Draft-enabled entities (`@odata.draft.enabled`) save like any other: the write runs SAP CAP's draft steps; no `IsActiveEntity`, business key only. Serve OData v4 (over the v2 adapter child rows can't be inserted: no FK in its v2 metadata). Prefer update to replace (`PUT` fails under `cds.odata.put_as_replace`). See [drafts.md](drafts.md). |
| 5   | Browser app in production: same origin as the service. SAP CAP serves the built page from `app/`; use hash routes (no server fallback). Login = the browser's session (each user's own).                                                                                                                                                             |
| 6   | Keep every screen URL in one module (`urls`). Step 2 changes only that module; the Moost server's URLs then survive step 3 unchanged.                                                                                                                                                                                                                |

## Step 2: Moost server in front of SAP CAP

- **Space:** `createODataSpace({ baseUrl: process.env.CAP_URL, model, types: catalog, init: basicAuth({ user, password }) })` (or `bearerAuth(token)`, both `@atscript/moost-odata`) + `provideDbSpace(space, "catalog")`; import the `annotate` file first (`/meta` serves the hints).
- **Controllers module:** `controllers: { writable: ["Books"] }` in the plugin's service → generated `BooksBase` with `restock` as a db action. `@TableController(catalog.Books, "api/catalog/Books") class BooksController extends BooksBase {}`; `@readonly` sets → `ODataReadableController`; every value-help target (Genres) needs a controller too, or its picker is empty ([server.md](server.md), [operations.md](operations.md)).
- **Startup:** `await space.connect()` (retry while SAP CAP gives no network answer) → `registerControllers` → `app.init()`; `MoostHttp({ router: { disableDuplicatePath: true } })`; `@moostjs/vite` with `prefix: "/api"` runs it inside Vite.
- **Page:** `src/api.ts` only: drop the OData factory; `urls = { books: "/api/catalog/Books", … }`; `connect` is a no-op. Screens unchanged.
- **Users and rules:** users sign in at the server (interceptor or guards, Aooth); rules as controller hooks (`onWrite`, `transformFilter`, guards). SAP CAP sees only the technical user. The server validates writes against the generated types before calling SAP CAP.

## Step 3: copy the generated `.as` and make it tables

Never write the model from scratch: copy `src/generated/catalog.as` (only the sets that move) into a file of yours, e.g. `src/models/bookshop.as`, and change a few lines (the example marks each with `// was: …`).

| Generated                                                                                                                                                | Own table                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `@db.space '<service>'`                                                                                                                                  | remove (default space) or name your own space                                                                        |
| `managed` times: `@db.default.store` + `string.isoDate`                                                                                                  | `number.timestamp.created` / `number.timestamp.updated`, no `@db.default.store`                                      |
| `createdBy` / `modifiedBy` with `@db.default.store`                                                                                                      | drop `@db.default.store`; fill them in `onWrite` once there are users                                                |
| `__etag: string` with `@db.column.version.token`                                                                                                         | `version: number.int` with `@db.column.version`                                                                      |
| `@meta.default` only                                                                                                                                     | add `@db.default <value>`; keep `@meta.default` for the form                                                         |
| `@ui.dict.label` on a target's name (`@Common.Text: author.name`) or a set's own text field (`ID @Common.Text: title`)                                   | keep: names still show for the codes (read from the target's controller), and action dialogs name a row by its label |
| OData `$search` the page relied on                                                                                                                       | `@db.index.fulltext` on the searched fields (`asc db sync` creates it; SQLite FTS5); the search box shows again      |
| hints from your `annotate` file                                                                                                                          | may move into the copy (it is yours now); drop the `annotate` file                                                   |
| `@db.rel.store` navigation                                                                                                                               | FK relation (`@db.rel.FK` + `@db.rel.to`, `@db.rel.from`)                                                            |
| `@odata.*` lines                                                                                                                                         | remove                                                                                                               |
| keys, labels, lengths, precision, required, ranges, descriptions (`createdBy`/`modifiedBy`: SAP CAP's `User` type), value helps, relations, params types | keep as generated; value helps now name the copied tables. Keep the field names (screens, presets, filters use them) |
| what the `$metadata` lacks (other `@assert.*`, `@assert.unique`, trailer bounds)                                                                         | add by hand: annotations or controller rules                                                                         |

- **Config:** no OData plugin for moved sets; `db: { adapter: "@atscript/db-sqlite", connection }`; `asc db sync` (`--dry-run`, `--safe`) replaces `cds deploy`. While some sets stay on SAP CAP: keep the plugin for them and `exclude: ["src/generated/**"]` in `db`. Server: `provideDbSpace(createAdapter(file))` (no name: default space).
- **Data:** nothing moves it. Seed SAP CAP's `db/data/*.csv` (`coerceForType` per row) or copy from the running service (OData JSON, follow `@odata.nextLink`, ISO times → epoch ms); insert parents first. Reusing SAP CAP's database (PostgreSQL, SQLite): name tables/columns as SAP CAP did (`my_bookshop_Books`, `author_ID`) with `@db.table` / `@db.column`, convert its audit times first (ISO text in SQLite → epoch ms), check with `--dry-run`.
- **Controllers:** same paths, `AsDbController` / `AsDbReadableController`; the page does not change. One Moost app can serve OData spaces and Atscript DB spaces side by side.
- **Search:** a full-text index matches whole words of its own fields only, unlike SAP CAP's `$search` (part of a word, every text field, and the author's and genre's names through `@Common.Text`). SQLite as the example has it: no stemming without `@db.index.fulltext.language`, a word start only as `word*` (the box adds no `*`). Part of a word, SQLite only: `createAdapter(file, { ftsTokenizers: { english: "trigram" } })` with `@db.index.fulltext.language "english"` on the index (3+ characters, no stemming; the example doesn't). Search authors with a filter. Per-database rules: https://db.atscript.dev/search/.
- **Related sets move together** (no relation across a moved table and an OData set); re-point value helps naming a moved type (`annotate`).
- **Not OData.** Atscript DB serves its own REST protocol; consumers that need OData (SAP Fiori® elements apps, integrations) keep an OData service.
- **Drafts:** nothing to remove (the app never saw SAP CAP's drafts). Business drafts become app data: a `status: 'draft' | 'submitted' | 'approved'` field (`@db.default 'draft'`; lists filter on it; `checkWrite` refuses an incomplete `submitted` row) or a requests table holding proposed values until approved. No framework.

| SAP CAP                                          | Atscript                                                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `before('CREATE' \| 'UPDATE')` changing the body | `onWrite(action, data)` (return `HttpError` to refuse); strip client-sent audit fields here                                    |
| a rule over the stored rows (update merges)      | `checkWrite(ctx)`: after the write, in its transaction; `ctx.count`, throw `ValidatorError([{ path, message }])`               |
| checks before the write, in the transaction      | `guardWrite(ctx)`                                                                                                              |
| `before('READ')` restricting rows                | `transformFilter`                                                                                                              |
| bound action `on('restock')`                     | `@Post("actions/restock") @DbAction(name, { requiredFields })` + `@DbActionRows()` + `@InputForm(<Params type from the copy>)` |
| `@readonly` entity                               | `@ReadableController` + `AsDbReadableController`                                                                               |
| `@requires`, `@restrict`                         | Aooth `@ArbacResource`, `@ArbacAction` (aoothjs skill)                                                                         |
| `cds deploy`                                     | `asc db sync`                                                                                                                  |

Mapping for what you add by hand (full list: https://odata.atscript.dev/from-cap/concepts):

| `.cds` model                                     | Atscript                                                                                                                                                     |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cuid`                                           | `@meta.id` + `@db.default.uuid` on `ID: string.uuid`                                                                                                         |
| `managed`                                        | `number.timestamp.created` / `.updated`; `createdBy` / `modifiedBy` in `onWrite`                                                                             |
| `String(111)`, `Decimal(9,2)`, `Integer`         | `@expect.maxLength 111`; `decimal` + `@db.column.precision 9, 2`; `number.int`                                                                               |
| `default 'new'`; `enum { … }`                    | `@db.default 'new'`; a union of literals                                                                                                                     |
| `Association to Authors`                         | `@db.rel.FK` on the foreign key + `@db.rel.to` on the navigation                                                                                             |
| `Association to many … on … = $self`             | `@db.rel.from`                                                                                                                                               |
| `Composition of many Items`                      | `@db.rel.from` + `@db.rel.onDelete 'cascade'` on the child's foreign key                                                                                     |
| `@mandatory`; `@assert.range` / `.format`        | no `?`, on a text also `@meta.required`; `@expect.min`/`.max` / `@expect.pattern`                                                                            |
| `@assert.unique`                                 | `@db.index.unique`                                                                                                                                           |
| `as projection on`, `as select from`             | `@db.view` + `@db.view.for` (+ `@db.view.joins`)                                                                                                             |
| a projection that only restricts rows or columns | a controller over the table: `transformFilter` + `guardWrite` (rows), `hasField` + `transformProjection` (columns; `hasField` alone leaves them in the rows) |
| a projection read and written (the read model)   | `@db.view.writable` on a view that `extends` the table                                                                                                       |
| `virtual` element filled in `after('READ', …)`   | `@db.compute.host` field of the view + the controller's `computeHost` (browser: `odata.computeHost`)                                                         |

Drop the runtime when the last set moved: every screen reads an Atscript DB endpoint, no consumer needs the OData API, authentication has a new home, `@sap/cds`, `.cds` files and SAP CAP build steps removed.

## References

| Domain      | File                             | When                                                       |
| ----------- | -------------------------------- | ---------------------------------------------------------- |
| Screens     | [screens.md](screens.md)         | Building the step 1 screens                                |
| Server      | [server.md](server.md)           | Step 2: the space, controllers whose URLs survive step 3   |
| Operations  | [operations.md](operations.md)   | Bound actions on either host; the controllers module       |
| Drafts      | [drafts.md](drafts.md)           | `@odata.draft.enabled` entities: writes, conflicts, limits |
| Limitations | [limitations.md](limitations.md) | Relations across services, what stays in SAP CAP           |

## See also

- https://odata.atscript.dev/from-cap/ (overview, three step pages, concept map) · example repo: https://github.com/moostjs/atscript-odata-from-cap · Atscript DB tables, sync, controllers: https://db.atscript.dev (atscript-db skill)
