---
outline: deep
---

# 2. Move the Services

In the second step an SAP CAP service's entities move to Atscript DB: an `.as` model, a database you choose, and Moost controllers that serve it. Move a service, or a group of related sets, at a time; the others keep running on SAP CAP, and the screens of step 1 keep working throughout.

```
 before:  screens ──► /api/catalog/Books ──► ODataTableController ──► SAP CAP ──► database
 after:   screens ──► /api/catalog/Books ──► AsDbController ────────────────────► PostgreSQL
```

## What moves together

- **Related sets move together.** A relation between a table on Atscript DB and an entity set still on SAP CAP is not supported: a relation stays within one service (see [Limitations](/guide/limitations#by-design)). Move a set with the sets it relates to, and turn their navigations into foreign-key relations.
- **Pickers follow the type.** A value help names the type it picks from. When that type moves, point the value helps that name it at your new type, in `annotate` blocks; a Moost server gives every type it serves its URL, both ways (see [Your own models next to OData sets](/guide/value-helps#your-own-models-next-to-odata-sets)).
- **Operations are rewritten.** The service's actions and functions become controller actions or endpoints of yours ([Move the logic](#move-the-logic)).
- **You copy the data.** Nothing moves the rows for you ([The data](#the-data)).

## Write the model

Model each entity as an `.as` interface with `@db.table`, following the [concept map](./concepts). Two shortcuts:

- **Start from the generated file of step 1.** `src/odata/catalog.as` already holds each entity with its keys, labels, lengths, precision, required fields, ranges and value helps. Copy an interface into a file of your own, then remove the `@odata.*` lines, `@db.space` (it names the SAP CAP service; without it the table joins Atscript DB's default space, or name your own [space](https://db.atscript.dev/sync/model-manifest#multi-database-apps-db-space) instead), the `__etag` version token (use an integer `@db.column.version` field for optimistic concurrency), and `@db.default.store`; turn `@db.rel.store` navigations into foreign-key relations; add the defaults and the rest of the validation your `.cds` model had.
- **Keep the field names** of the elements of your `.cds` model. The screens, saved table presets and filters refer to fields by name, so the same names keep them working.

The [worked example](./example) shows an entity of a `.cds` model and its Atscript model side by side.

## Choose the database

Configure the adapter in the Atscript config and create the tables with schema sync:

```ts
// atscript.config.ts
export default defineConfig({
  rootDir: "src",
  plugins: [
    ts(),
    dbPlugin(),
    uiPlugin(),
    odataPlugin({
      services: [
        /* the services still on SAP CAP */
      ],
    }),
  ],
  db: {
    adapter: "@atscript/db-postgres",
    connection: process.env.DATABASE_URL!,
    exclude: ["src/odata/**"], // the generated OData models are no tables of this database
  },
});
```

```bash
npx asc db sync --dry-run   # show the plan
npx asc db sync             # apply it
```

PostgreSQL, MySQL, SQLite and MongoDB are supported; see [Atscript DB setup](https://db.atscript.dev/guide/setup) and [schema sync](https://db.atscript.dev/sync/). While some services still run on SAP CAP, keep their generated files out of sync with `exclude`, as above.

### Moving the data {#the-data}

- **A new database.** Sync creates the tables; move the rows with your database's tools, or with a small script that reads each SAP CAP entity set through the OData service (Atscript OData's table API reads it like any table) and inserts into the new table.
- **The database SAP CAP already uses** (PostgreSQL or SQLite). Name the tables and columns as SAP CAP created them, with `@db.table` and `@db.column`, and check with `asc db sync --dry-run` that the plan changes nothing you do not want changed; `--safe` skips destructive steps. SAP CAP's default names are the qualified entity name with dots as underscores (`my_bookshop_Books`), and `<association>_<key>` for the foreign key of a managed association (`author_ID`); compare with what your database holds.

## Serve it with Moost

Replace the OData controller of step 1 with an Atscript DB one at the same URL:

```ts
import { DbSpace } from "@atscript/db";
import { PgDriver, PostgresAdapter } from "@atscript/db-postgres";
import { AsDbController, TableController } from "@atscript/moost-db";
import { Book } from "./models/bookshop.as";

const db = new DbSpace(
  () => new PostgresAdapter(new PgDriver({ connectionString: process.env.DATABASE_URL })),
);

@TableController(db.getTable(Book), "api/catalog/Books")
export class BooksController extends AsDbController<typeof Book> {}
```

The screens that read `/api/catalog/Books` do not change: they ask the same URL, and `/meta` now describes the new table. Screens that used the browser client get the new URL instead of `/odata/catalog/Books`; the client factory's `fallback` already gives every non-OData URL a plain Atscript DB client.

One Moost application can serve both kinds side by side: an OData space with OData controllers for the services still on SAP CAP, and an Atscript DB space for the moved ones.

## Move the logic

Handlers become overrides on the controller (or on a base class of your own, marked `@Inherit()`):

| SAP CAP                              | Moost DB                                                                     |
| ------------------------------------ | ---------------------------------------------------------------------------- |
| `before('CREATE' \| 'UPDATE', …)`    | `onWrite(action, data)`: change the body, or return an `HttpError` to refuse |
| `before('READ', …)` restricting rows | `transformFilter(filter)`                                                    |
| checks inside the transaction        | `guardWrite(ctx)`                                                            |
| `@assert.*`, `@mandatory`            | annotations in the model: `@expect.*`, `@meta.required`                      |
| actions and functions                | controller actions or custom endpoints                                       |

`@requires` and `@restrict` become [Aooth](https://aooth.moost.org) roles with `@ArbacResource` and `@ArbacAction` on the controllers. See [Moost DB customization](https://db.atscript.dev/http/customization) for every hook.

## Drop the SAP CAP runtime

When the last service has moved:

- [ ] Every screen reads an Atscript DB endpoint; the OData plugin config and the generated files of retired services are gone.
- [ ] No other consumer needs the OData API. Atscript DB serves its own REST protocol, not OData: an integration with SAP S/4HANA® or an SAP Fiori® elements app that reads the service needs an OData service of its own.
- [ ] Authentication has a new home: your identity provider, with [Aooth](https://aooth.moost.org) or the Moost authentication of your choice, in place of the SAP CAP setup.
- [ ] The data lives in the database Atscript DB syncs, and the deployment pipeline runs `asc db sync` instead of `cds deploy`.
- [ ] `@sap/cds` and its plugins, the `.cds` files and the SAP CAP build steps are removed.

The application is then an Atscript and Moost application on Node.js, with open-source dependencies, on the host and database you choose.

## See also

- [Worked Example](./example): one entity through all steps.
- [Atscript DB](https://db.atscript.dev): tables, relations, views, sync.
- [Moost DB controllers](https://db.atscript.dev/http/).
