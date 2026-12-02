# From SAP CAP

Moving an app from SAP CAP to Atscript, with a working app after every step: (1) new screens over the unchanged SAP CAP service through Atscript OData; (2) entities moved to Atscript DB one service, or one group of related sets, at a time, behind a Moost server; (3) the SAP CAP runtime removed. Step 1 is this skill; step 2 is mostly the atscript-db skill.

## Quick start (step 1)

```bash
npx atscript-odata fetch 'http://localhost:4004/odata/v4/catalog/$metadata' --out src/odata/catalog.xml --language en
```

```ts
// atscript.config.ts: odataPlugin({ services: [{ name: "catalog", metadata: "odata/catalog.xml" }] })
// src/main.ts (imports as in getting-started.md, plus:)
import * as catalog from "./odata/catalog.as";
import { model } from "./odata/catalog.model.gen";

const odata = createODataClientFactory({
  services: [{ baseUrl: "/odata/v4/catalog", model, types: catalog }],
});
setDefaultClientFactory(odata);
odata.connect().then(() => createApp(App).mount("#app"), showStartError);
// browser client: <AsTableRoot url="/odata/catalog/Books">; Vite proxy "/odata": "http://localhost:4004"
// Moost server: createODataSpace({ baseUrl, model, types: catalog, init: basicAuth({ user, password }) }),
//      provideDbSpace(space, "catalog"); @TableController(catalog.Books, "api/catalog/Books") … extends ODataTableController,
//      await space.connect() before app.init()
```

Add `--user`/`--password` or `--header "Authorization: …"` when the service needs a login. Full setup: [getting-started.md](getting-started.md).

## What the `.cds` model becomes (generated)

| In the `.cds` model                                    | In the generated `.as`                                                                                                                                                                             |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| entities the service exposes, `key`                    | one `@db.table` interface per entity set, `@meta.id`                                                                                                                                               |
| `cuid`                                                 | `@db.default.uuid`: a create may leave the key out                                                                                                                                                 |
| `@title`, `@Common.Label`; `String(n)`, `Decimal(p,s)` | `@meta.label`; `@expect.maxLength`, `@db.column.precision`                                                                                                                                         |
| `@readonly` elements, `@Core.Computed`, `managed`      | `@meta.readonly`, plus `@db.default.store` on scalars                                                                                                                                              |
| `@mandatory`; `@assert.range` on an integer, `Double`  | required (no `?`), a text also `@meta.required`; `@expect.min`/`.max`                                                                                                                              |
| `@assert.range` on a `Decimal`, `Int64`                | listed in the trailer (Atscript bounds check numbers only)                                                                                                                                         |
| `@Common.ValueList`                                    | `@ui.valueHelp` + `.fill` + `.column` ([value-helps.md](value-helps.md))                                                                                                                           |
| `@Common.Text` + `@UI.TextArrangement`                 | `@ui.valueLabel`; a single key's text, or an FK's through its association (`author.name`): `@ui.dict.label` on the target, else `@ui.valueHelp.label` on the FK ([value-helps.md](value-helps.md)) |
| associations, compositions                             | relations, loaded with `$with` ([relations.md](relations.md))                                                                                                                                      |
| `@odata.etag`                                          | the version token `__etag` ([writes.md](writes.md))                                                                                                                                                |

## Rules (step 1)

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                                                      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | An SAP CAP service gets the `standard` dialect by itself ([dialects.md](dialects.md)).                                                                                                                                                                                                                                                                                                                    |
| 2   | `@UI` annotations (line items, field groups, facets) are not read: lay out screens with `@ui.table.*` / `@ui.form.*` in `annotate` blocks.                                                                                                                                                                                                                                                                |
| 3   | The other `@assert.*` checks and handlers stay on the server; all checks run on every write; their `400` messages reach the form fields they name ([errors.md](errors.md)).                                                                                                                                                                                                                               |
| 4   | Draft-enabled entities (`@odata.draft.enabled`) are read-only (active entities only): keep editing them in the existing app ([limitations.md](limitations.md)). Actions and functions: db actions on both hosts — Moost server through generated bases, browser by itself (`client.action`, `odata.call`) ([operations.md](operations.md)); several rows as one `$batch` (grouping as in Fiori Elements). |
| 5   | Moost server: choose controller URLs you keep. In step 2 the controller behind the URL changes and the screens do not. With the browser client, step 2 changes each screen's URL.                                                                                                                                                                                                                         |
| 6   | Production, browser client: serve the app on the service's origin (same approuter or reverse proxy).                                                                                                                                                                                                                                                                                                      |

## Step 2: move an entity to Atscript DB

- **Only services the team owns** (SAP CAP or custom); standard SAP S/4HANA / Gateway services stay. No effort or time promises.
- **What moves together.** Relations between a moved table and a set still on the service are not supported: move related sets together and turn their navigations into FK relations. Re-point `@ui.valueHelp` that names a moved type at the new type (`annotate`). Actions/functions/handlers are rewritten as controller code; rows are copied (no automatic data move).
- **Model.** Copy the generated interface into your own `.as` file; remove the `@odata.*` lines, `@db.space` (it names the OData service: the copy would bind to that space; drop it for the default space or name your own), `__etag` (use an integer `@db.column.version` field instead) and `@db.default.store`; turn `@db.rel.store` navigations into foreign-key relations; add the defaults and the rest of the `.cds` model's validation. Keep the element names: screens, saved table presets and filters refer to fields by name.
- **Config.** While some services stay on SAP CAP: `db: { adapter, connection, exclude: ["src/odata/**"] }` in the Atscript config, else `asc db sync` creates tables for the OData types. Preview with `asc db sync --dry-run`.
- **The database SAP CAP already uses** (PostgreSQL, SQLite): name tables and columns as SAP CAP created them (`my_bookshop_Books`, `author_ID`) with `@db.table` / `@db.column`, check with `--dry-run`, skip destructive steps with `--safe`.
- **Controller.** Same URL, new base class: `@TableController(db.getTable(Book), "api/catalog/Books") export class BooksController extends AsDbController<typeof Book> {}`. One Moost app serves OData spaces and Atscript DB spaces side by side.
- **Not OData.** Atscript DB controllers serve Atscript DB's REST protocol. Consumers that need OData (SAP Fiori® elements apps, integrations) keep an OData service.

| `.cds` model / SAP CAP                           | Atscript                                                                                             |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `entity Books { … }`                             | `interface Books` with `@db.table`                                                                   |
| `cuid`                                           | `@meta.id` + `@db.default.uuid` on `ID: string.uuid`                                                 |
| `managed` `createdAt` / `modifiedAt`             | `number.timestamp.created` / `number.timestamp.updated`                                              |
| `managed` `createdBy` / `modifiedBy`             | set in the controller's `onWrite`                                                                    |
| `String(111)`, `Decimal(9,2)`, `Integer`         | `@expect.maxLength 111`; `decimal` + `@db.column.precision 9, 2`; `number.int`                       |
| `default 'new'`; `enum { … }`                    | `@db.default 'new'`; a union of literals                                                             |
| `Association to Authors`                         | `@db.rel.FK` on the foreign key + `@db.rel.to` on the navigation                                     |
| `Association to many … on … = $self`             | `@db.rel.from`                                                                                       |
| `Composition of many Items`                      | `@db.rel.from` + `@db.rel.onDelete 'cascade'` on the child's foreign key                             |
| `@mandatory`; `@assert.range` / `.format`        | no `?`, on a text also `@meta.required`; `@expect.min`/`.max` / `@expect.pattern`                    |
| `@assert.unique`                                 | `@db.index.unique`                                                                                   |
| `@readonly` entity                               | serve it with `@ReadableController`                                                                  |
| `as projection on`, `as select from`             | `@db.view` + `@db.view.for`                                                                          |
| a projection read and written (the read model)   | `@db.view.writable` on a view that `extends` the table                                               |
| `virtual` element filled in `after('READ', …)`   | `@db.compute.host` field of the view + the controller's `computeHost` (browser: `odata.computeHost`) |
| `before('CREATE' \| 'UPDATE')`; `before('READ')` | `onWrite`; `transformFilter`                                                                         |
| checks inside the transaction                    | `guardWrite`                                                                                         |
| actions, functions                               | controller actions or custom endpoints                                                               |
| `@requires`, `@restrict`                         | Aooth `@ArbacResource`, `@ArbacAction` (aoothjs skill)                                               |
| `cds deploy`                                     | `asc db sync`                                                                                        |

Step 3 (drop the runtime): every screen reads an Atscript DB endpoint, no consumer needs the OData API, authentication has a new home, `@sap/cds` and the `.cds` files are removed.

## References

| Domain      | File                             | When                                        |
| ----------- | -------------------------------- | ------------------------------------------- |
| Screens     | [screens.md](screens.md)         | The step 1 screens                          |
| Server      | [server.md](server.md)           | Controllers whose URLs survive step 2       |
| Limitations | [limitations.md](limitations.md) | Drafts, actions, what else stays in SAP CAP |

## See also

- https://odata.atscript.dev/from-cap/ (concept table, worked example) · Atscript DB tables, sync, controllers: https://db.atscript.dev (atscript-db skill)
