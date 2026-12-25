# Annotations

What each annotation in a generated `.as` file, or in an app's `annotate` blocks, means, and where it comes from. Docs: [Annotations at a Glance](https://odata.atscript.dev/guide/annotations); `.as`, `annotate` and Moost basics: [Atscript and Moost in Five Minutes](https://odata.atscript.dev/guide/atscript-primer).

## Quick start: reading an annotation

- **The family names the reader.** `@meta` / `@expect` / `@normalize`: Atscript core (validator, forms). `@ui`: Atscript UI. `@db`: Atscript DB, which both hosts map the service onto. `@odata`: Atscript OData itself.
- **Source column.** `gen` = the plugin writes it from that `$metadata` fact (full mapping: [generating-models.md](generating-models.md)). `app` = add it in an `annotate` block of your own `.as` file.

## `@meta`, `@expect`, `@normalize`

| Annotation                                                 | Means                                                                                   | Source                                                                                                  |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `@meta.label 'X'`                                          | Column header, form label; on an interface the form's title                             | gen: `sap:label`, `Common.Label`, `Display.DisplayName`, else heading; type: `UI.HeaderInfo` `TypeName` |
| `@meta.description 'X'`                                    | Help text under a field, header tooltip                                                 | gen: `sap:quickinfo` / `Common.QuickInfo`, else `Core.Description`                                      |
| `@meta.id`                                                 | Key (several = composite)                                                               | gen: `Key`                                                                                              |
| `@meta.readonly`                                           | Read-only in forms                                                                      | gen: computed (`Core.Computed`, field control `ReadOnly`, v2 creatable+updatable false)                 |
| `@meta.required`                                           | Text must not be blank                                                                  | gen: field control `Mandatory` on a text                                                                |
| `@meta.default 'X'`                                        | A new entity's form starts with it                                                      | gen: `DefaultValue`                                                                                     |
| `@expect.maxLength N`                                      | Longest text                                                                            | gen: `MaxLength`                                                                                        |
| `@expect.min` / `.max` / `.exclusiveMin` / `.exclusiveMax` | Number bounds                                                                           | gen: `Validation.Minimum` / `Maximum` (+ `Exclusive`)                                                   |
| `@expect.pattern 're'`                                     | Text matches the regex                                                                  | gen: digit sequence → `'^\d*$'`; app: own formats                                                       |
| `@expect.message 'X'`                                      | Message for a value of the wrong type                                                   | app                                                                                                     |
| `@normalize.uppercase`                                     | Upper-cases a text before validation (forms, Moost validation pipe, Atscript DB writes) | gen: `sap:display-format="UpperCase"`, `Common.IsUpperCase`                                             |

## `@ui`

| Annotation                                          | Means                                                                         | Source                                                                                 |
| --------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `@ui.table.width '28ch'`, `@ui.table.fill`          | Column's starting width; the column takes a wide table's spare width          | app                                                                                    |
| `@ui.table.type 'text'`                             | Built-in cell by name (`'text'`: a number shown as written, no grouping)      | app                                                                                    |
| `@ui.table.component 'x'`, `@ui.form.component 'x'` | Cell / field drawn by the app's component registered as `x`                   | app                                                                                    |
| `@ui.table.selectWith 'f'`                          | Fetch field `f` with this column (for a custom cell), even when `f` is hidden | app                                                                                    |
| `@ui.table.exclude`, `@ui.form.hidden`              | Never a column / not in forms                                                 | gen: `UI.Hidden`, v2 `sap:visible="false"`, field control `Hidden`/`Inapplicable`; app |
| `@ui.form.order N`                                  | Place in the form                                                             | app                                                                                    |
| `@ui.form.type 'textarea'`                          | Built-in input by name                                                        | gen: `UI.MultiLineText`                                                                |
| `@ui.valueHelp T, 'key', \`filter\``                | Picker over `T`; a pick stores `key`; filter may read form fields             | gen: `Common.ValueList` / `sap:value-list` ([value-helps.md](value-helps.md))          |
| `@ui.valueHelp.fill 'local', 'target'`              | A pick also copies `target` into `local`                                      | gen: other `Out` / `InOut` parameters                                                  |
| `@ui.valueHelp.column 'f'`                          | Picker dialog column                                                          | gen: properties the list names                                                         |
| `@ui.valueHelp.label 'f'`                           | Field of the bound row that labels this code                                  | gen: text through a navigation that isn't the target's label                           |
| `@ui.valueLabel 'f', arr?`                          | Code shown with sibling text: `Text (code)`                                   | gen: `Common.Text` / `sap:text` + `UI.TextArrangement`                                 |
| `@ui.dict.label`                                    | On the target's text field: every bound code shows it; pickers list by it     | gen: text of a single key, or through a navigation                                     |
| `@ui.dict.descr`                                    | Second text in the picker                                                     | app (never generated)                                                                  |
| `@ui.type 'select'`                                 | Dropdown in forms, checklist in filters                                       | gen: fixed values                                                                      |

## `@db`, `@odata`

| Annotation                                                         | Means                                                                                                                                                                  | Source                                                                                        |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `@db.table 'Set'`                                                  | The entity set the interface reads and writes                                                                                                                          | gen                                                                                           |
| `@db.space 'name'`                                                 | Service name: `provideDbSpace(space, name)`, browser URL segment                                                                                                       | gen: plugin `name`                                                                            |
| `@db.http.path '/x'`                                               | URL Atscript UI reads a type's rows from (pickers)                                                                                                                     | app: own table picked from in the browser                                                     |
| `@db.default.store`                                                | The service fills it when a create leaves it out; not demanded                                                                                                         | gen: computed, service-assigned key, SAP non-nullable number, non-nullable update-only scalar |
| `@db.default.uuid`                                                 | New UUID when a create leaves it out                                                                                                                                   | gen: `Core.ComputedDefaultValue` GUID                                                         |
| `@db.writable.create` / `.update`                                  | Create-only / never set on create; the other form shows it read-only, never sends it                                                                                   | gen: `Core.Immutable`, lone v2 `sap:updatable` / `sap:creatable` false                        |
| `@db.column.version` + `.version.token`                            | On `__etag`: the ETag, sent as `If-Match`, never as data                                                                                                               | gen: `Core.OptimisticConcurrency`, v2 `ConcurrencyMode="Fixed"`                               |
| `@db.column.precision p, s`                                        | Decimal digits / decimals                                                                                                                                              | gen: `Precision`, `Scale`                                                                     |
| `@db.amount.currency.ref 'f'`, `@db.unit.ref 'f'`, `@db.unit 'kg'` | Currency / unit from a sibling, or fixed                                                                                                                               | gen: `Measures.ISOCurrency` / `Measures.Unit` / v2 `sap:unit`; app: `@db.unit`                |
| `@db.rel.FK`, `@db.rel.to`, `@db.rel.from`                         | Foreign key (picker over the target), navigation to one / to many                                                                                                      | gen: referential constraint ([relations.md](relations.md))                                    |
| `@db.rel.store`                                                    | Navigation without FK: loads with `$with`, never written                                                                                                               | gen: navigation without a usable constraint                                                   |
| `@db.depth.limit N`                                                | Levels of related rows one write may carry                                                                                                                             | app, Moost server (generated types: none = 0)                                                 |
| `@db.view`, `.for`, `.writable`, `@db.compute.host`, `@db.ignore`  | A view over a set, its read model, host-filled fields, fields no read asks for or hands on and no write sends (`@db.ignore`; a query naming one → `400` unknown field) | app ([browser-client.md](browser-client.md#views-and-computed-columns))                       |
| `@db.patch.strategy 'merge'`                                       | An update of a complex value keeps the members it leaves out                                                                                                           | app (Moost server)                                                                            |
| `@odata.valueHelpService '…'`                                      | The set lives in a value-help service, read at its root                                                                                                                | gen: `Common.ValueListReferences`                                                             |

## Rules

| #   | Rule                                                                                                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Never edit the generated `.as` file; add or override in `annotate` blocks of your own file, loaded at startup (`export annotate` so other `.as` files import the annotated type from there).         |
| 2   | `@db.table.filterable`, `@db.column.filterable` / `.sortable`, `@db.rel.filterable`: the browser client ignores them; a Moost server applies them on top of the service's restrictions.              |
| 3   | Views: the browser serves thin views only (`extends` the set, `@db.compute.host` / `@db.ignore` fields); `@db.view.joins` / `.having` / `.materialized` and `@db.compute` are refused on both hosts. |
| 4   | Generated types set no `@db.depth.limit` (0): on a Moost server a write with related rows is refused (`DEPTH_EXCEEDED`) until an `annotate` block raises it; the browser's deep insert needs none.   |
| 5   | `@ui.dict.descr` is never generated.                                                                                                                                                                 |
| 6   | Not Atscript annotations: `@odata.draft.enabled`, `@odata.etag`, `@mandatory`, `@assert.*` (SAP CAP's CDS), `@odata.type`, `@odata.null` (OData JSON control information).                           |

## See also

- Docs: https://odata.atscript.dev/guide/annotations, https://odata.atscript.dev/guide/generating-models#the-as-file
- References: [generating-models.md](generating-models.md) (the `$metadata` mapping), [value-helps.md](value-helps.md), [relations.md](relations.md), [writes.md](writes.md)
- Full references: atscript skill (`@meta`, `@expect`, `@normalize`), atscript-ui skill (`@ui`), atscript-db skill (`@db`)
