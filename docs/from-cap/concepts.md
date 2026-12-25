---
outline: deep
---

# Concept Map: SAP CAP to Atscript

This page maps what you write in the SAP® Cloud Application Programming Model (SAP CAP) to the [Atscript](/guide/atscript-primer) way of doing the same thing, with links to where each Atscript side is documented. The two are separate tools with their own building blocks: each row pairs things that do the same job. In the [example repo](/from-cap/#the-example-repo), [step 3](./atscript-db#the-model) shows them together in one model, a copy of the file generated in steps 1 and 2.

## SAP CAP concepts and their Atscript counterparts {#the-table}

| SAP CAP                                                     | Atscript                                                                                                                                                                                                       |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `entity Books { … }`                                        | `interface Books` with [`@db.table`](/guide/annotations#db-table)                                                                                                                                              |
| `key ID`                                                    | [`@meta.id`](/guide/annotations#meta-id)                                                                                                                                                                       |
| `cuid`                                                      | [`@meta.id`](/guide/annotations#meta-id) with [`@db.default.uuid`](/guide/annotations#db-default-uuid) on an `ID: string.uuid`                                                                                 |
| `managed` (`createdAt`, `modifiedAt`)                       | `number.timestamp.created`, `number.timestamp.updated`                                                                                                                                                         |
| `managed` (`createdBy`, `modifiedBy`)                       | set in the controller's `onWrite` hook                                                                                                                                                                         |
| `String(111)`                                               | `string` with [`@expect.maxLength 111`](/guide/annotations#expect-maxlength)                                                                                                                                   |
| `Decimal(9,2)`                                              | `decimal` with [`@db.column.precision 9, 2`](/guide/annotations#db-column-precision)                                                                                                                           |
| `Integer`                                                   | `number.int`                                                                                                                                                                                                   |
| `status : String default 'new'`                             | [`@db.default 'new'`](/guide/annotations#db-default)                                                                                                                                                           |
| `enum { … }`                                                | a union of literals: `'new' \| 'done'`                                                                                                                                                                         |
| `Association to Authors`                                    | [`@db.rel.FK`](/guide/annotations#db-rel-fk) on the foreign key + [`@db.rel.to`](/guide/annotations#db-rel-to) on the navigation                                                                               |
| `Association to many Books on books.author = $self`         | [`@db.rel.from`](/guide/annotations#db-rel-from) on the navigation                                                                                                                                             |
| `Composition of many Items`                                 | [`@db.rel.from`](/guide/annotations#db-rel-from), with [`@db.rel.onDelete 'cascade'`](/guide/annotations#db-rel-ondelete) on the child's foreign key                                                           |
| `@title`, `@Common.Label`                                   | [`@meta.label`](/guide/annotations#meta-label)                                                                                                                                                                 |
| `@description`, doc comments                                | [`@meta.description`](/guide/annotations#meta-description)                                                                                                                                                     |
| `@mandatory`                                                | a field without `?`; on a text also [`@meta.required`](/guide/annotations#meta-required)                                                                                                                       |
| `@assert.range`                                             | [`@expect.min`](/guide/annotations#expect-min) / [`@expect.max`](/guide/annotations#expect-max)                                                                                                                |
| `@assert.format`                                            | [`@expect.pattern`](/guide/annotations#expect-pattern)                                                                                                                                                         |
| `@readonly` on an element                                   | [`@meta.readonly`](/guide/annotations#meta-readonly)                                                                                                                                                           |
| `@readonly` on an entity                                    | serve it with a `@ReadableController`                                                                                                                                                                          |
| `@assert.unique`                                            | [`@db.index.unique`](/guide/annotations#db-index-unique)                                                                                                                                                       |
| `@odata.etag`                                               | [`@db.column.version`](/guide/annotations#db-column-version)                                                                                                                                                   |
| `as projection on`, `as select from`                        | [`@db.view`](/guide/annotations#db-view), [`@db.view.for`](/guide/annotations#db-view-for)                                                                                                                     |
| a projection the app reads and writes (its read model)      | [`@db.view.writable`](/guide/annotations#db-view-writable) on a view that `extends` the table                                                                                                                  |
| a `virtual` element filled in an `after('READ', …)` handler | a [`@db.compute.host`](/guide/annotations#db-compute-host) field of a view, filled in the controller's `computeHost`                                                                                           |
| `@Common.ValueList`                                         | [`@ui.valueHelp`](/guide/annotations#ui-valuehelp) (or a foreign key: its target becomes the picker)                                                                                                           |
| `@Common.Text`, `@UI.TextArrangement`                       | [`@ui.valueLabel`](/guide/annotations#ui-valuelabel); the text of a single key, or a foreign key's through its association (`author.name`): [`@ui.dict.label`](/guide/annotations#ui-dict-label) on the target |
| `@UI.LineItem`, `@UI.FieldGroup`                            | [`@ui.table.*`](/guide/annotations#ui-tables), [`@ui.form.*`](/guide/annotations#ui-forms)                                                                                                                     |
| `service CatalogService { … }`                              | [Moost](/guide/atscript-primer#moost) controllers: `@TableController` (read and write), `@ReadableController` (read only)                                                                                      |
| `srv.before(…)`, `srv.on(…)`                                | controller hooks: `onWrite`, `transformFilter`, `guardWrite`, `checkWrite`                                                                                                                                     |
| `@restrict`, `@requires`                                    | [Aooth](#authorization): `@ArbacResource`, `@ArbacAction`                                                                                                                                                      |
| `cds deploy`                                                | [`asc db sync`](#deployment)                                                                                                                                                                                   |
| `@odata.draft.enabled`                                      | nothing: drafts your business works with are app data, such as a status field ([Drafts](./atscript-db#drafts))                                                                                                 |
| `SELECT.from(Books).where(…)` (CQL)                         | `table.findMany({ filter, controls })`                                                                                                                                                                         |

## Model

In Atscript, an entity is an exported interface with `@db.table`; its fields carry the database, validation and UI annotations together. What the SAP CAP aspects `cuid` and `managed` add is written as field types and annotations:

```atscript
@db.table 'books'             // entity Books
export interface Book {
    @meta.id                  // key
    @db.default.uuid          // cuid: a new row gets a UUID
    ID: string.uuid

    @meta.label 'Title'       // @title
    @meta.required            // @mandatory: not blank
    @expect.maxLength 111     // String(111)
    title: string

    createdAt?: number.timestamp.created  // managed
    modifiedAt?: number.timestamp.updated // managed
}
```

`number.timestamp.created` is filled on insert, `number.timestamp.updated` on every update. Reusable parts of a model are plain interfaces and types, combined with `extends` or `&` where SAP CAP uses aspects with `:`.

See [Atscript interfaces and types](https://atscript.dev/packages/typescript/interfaces-types), [Atscript DB tables](https://db.atscript.dev/api/tables) and [defaults](https://db.atscript.dev/api/defaults).

## Associations and compositions

In Atscript, the counterpart of a managed association is a foreign key and a navigation, declared separately:

```atscript
@db.rel.FK
author_ID?: Author.ID     // the foreign key, typed as the target's key

@db.rel.to
author?: Author           // the navigation to the principal
```

The other side lists the dependents with [`@db.rel.from`](/guide/annotations#db-rel-from) (`books?: Book[]`). A composition maps to the same `@db.rel.from` with [`@db.rel.onDelete 'cascade'`](/guide/annotations#db-rel-ondelete) on the child's foreign key, so deleting the parent deletes its children. Related rows are loaded with `$with`, and written together with deep inserts and patches. See [Atscript DB relations](https://db.atscript.dev/relations/).

## Validation

`@meta.required`, `@expect.min` / `@expect.max`, `@expect.maxLength` and `@expect.pattern` are checked by the same validator in the browser (Atscript UI forms, db-client's preflight) and on the server (every write of Atscript DB). A failure answers `400` with an entry per field, which Atscript UI shows on the field. See [Atscript validation](https://atscript.dev/packages/typescript/validation).

## Views and projections

A projection that renames or picks columns, or a `select from` with joins, maps to an Atscript DB view: `@db.view` with `@db.view.for` (the entry table), [`@db.view.joins`](/guide/annotations#db-view-joins), [`@db.view.filter`](/guide/annotations#db-view-filter). A projection that only restricts what a service exposes is often simpler as a controller over the table itself. [Limit the rows](https://db.atscript.dev/http/row-access) with `transformFilter`, and with `guardWrite` for updates. [Hide the columns](https://db.atscript.dev/http/field-access) with `hasField` and `transformProjection` together: `hasField` alone refuses a request that names the column, but the rows still hold it. See [Atscript DB views](https://db.atscript.dev/views/).

A projection that a service reads and writes, with `virtual` elements its handlers fill after each read, maps to a [writable view](https://db.atscript.dev/views/writable-views): it `extends` the table and declares each such element as a [host-computed field](https://db.atscript.dev/views/host-computed) (`@db.compute.host`), which the controller fills in `computeHost`. One controller then reads through the view and writes to the table. Over an OData service the same view works on both hosts: see [Views and computed columns](/guide/computed-columns).

## UI annotations

The `@UI` vocabulary describes SAP Fiori® elements floorplans; Atscript UI reads annotations of its own from the `.as` model:

- labels and descriptions: `@meta.label`, `@meta.description`;
- table columns and their order: [`@ui.table.*`](/guide/annotations#ui-tables); form fields, order, groups and placeholders: [`@ui.form.*`](/guide/annotations#ui-forms);
- value helps: `@ui.valueHelp` with `.fill` and `.column`, and every foreign key; texts next to codes: `@ui.valueLabel`; the text of a dictionary's rows, which every code bound to it shows and a picker lists a row by: `@ui.dict.label`; fixed values: [`@ui.type 'select'`](/guide/annotations#ui-type).

See [Atscript UI form annotations](https://ui.atscript.dev/forms/annotations) and [table annotations](https://ui.atscript.dev/tables/annotations).

## Services and handlers

An SAP CAP service exposes entities over OData. In Atscript each table gets a Moost controller, which serves the REST protocol of Atscript DB (`/query`, `/pages`, `/one`, `/meta` and the writes); Atscript UI and `@atscript/db-client` speak it. Handlers become overrides on the controller class:

| SAP CAP handler                                | Moost DB hook                                                                                                        |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `before('CREATE' \| 'UPDATE', …)`              | `onWrite(action, data)`: change or reject the body                                                                   |
| `before('READ', …)` adding a where             | `transformFilter(filter)`: scope the rows                                                                            |
| `after('READ', …)` filling a `virtual` element | `computeHost(rows, ctx)` on a view that declares the field with `@db.compute.host`                                   |
| validation inside the transaction              | `guardWrite(ctx)` before the write, `checkWrite(ctx)` after it                                                       |
| `on('someAction', …)`                          | a db action (`@DbAction`): a controller method Atscript UI shows as a button on the rows; or an endpoint of your own |

See [Moost DB customization](https://db.atscript.dev/http/customization) and [actions](https://db.atscript.dev/http/actions).

::: info OData is not served
Atscript DB controllers serve Atscript DB's own REST protocol, not OData. Atscript UI and your own apps use it through `@atscript/db-client`; a consumer that needs OData (an integration with SAP S/4HANA®, an SAP Fiori elements app) keeps talking to an SAP CAP or other OData service.
:::

## Authorization

`@requires` and `@restrict` become roles and privileges of [Aooth](https://aooth.moost.org): `@ArbacResource` and `@ArbacAction` on controllers, with scopes that narrow the rows a role sees. See [Aooth's authorization guide](https://aooth.moost.org/arbac/).

## Deployment

`cds deploy` becomes `asc db sync`: it compares the models with the live database and applies the difference, with `--dry-run` to preview and `--safe` to skip destructive steps. See [Atscript DB schema sync](https://db.atscript.dev/sync/).
