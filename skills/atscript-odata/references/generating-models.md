# Generating models

Save a service's `$metadata` once with `atscript-odata fetch`; the build plugin of `@atscript/odata` generates a `.as` file and a model module from it on every build.

## Quick start

```bash
ODATA_USER=me ODATA_PASSWORD=… npx atscript-odata fetch \
  'https://host/sap/opu/odata/sap/ZDEMO_ORDERS_SRV/$metadata' \
  --out src/odata/sales.xml --query sap-client=100 --language EN
```

```ts
// atscript.config.ts
import { defineConfig } from "@atscript/core";
import ts from "@atscript/typescript";
import dbPlugin from "@atscript/db/plugin";
import uiPlugin from "@atscript/ui/plugin";
import odataPlugin from "@atscript/odata/plugin";

export default defineConfig({
  rootDir: "src",
  plugins: [
    ts(),
    dbPlugin(),
    uiPlugin(),
    odataPlugin({
      services: [
        { name: "sales", metadata: "odata/sales.xml", language: "EN" },
        {
          name: "masterData",
          metadata: "odata/master.xml",
          entitySets: ["CustomerSet", "PlantSet"],
          language: "EN",
        },
      ],
    }),
  ],
});
```

One config file per project: replace an existing `atscript.config.js` (the Atscript UI quick start makes one) and delete it: `.js` wins over `.ts`, and nothing is generated, without an error. `language` may be left out where the CLI saved the file with `--language`: the manifest holds it.

## `atscript-odata fetch`

| Flag                     | Meaning                                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `--out <file>`           | Required. Where to save `$metadata`                                                                                   |
| `--user` / `--password`  | Basic auth; default `$ODATA_USER` / `$ODATA_PASSWORD`                                                                 |
| `--header "Name: value"` | Repeatable; an `Authorization` header wins over basic auth (bearer tokens go here)                                    |
| `--language EN`          | Language of every document (`sap-language`, `Accept-Language`); written into the manifest as the service's `language` |
| `--query name=value`     | Repeatable; for every call (`sap-client=100`)                                                                         |

- The URL may hold `${NAME}` / `${NAME:-default}`, filled in from the environment by the command itself (any shell, Windows `cmd` too): `atscript-odata fetch http://localhost:${PORT:-4004}/odata/v4/catalog --out src/odata/catalog.xml`. Unset without a default: usage error.
- Also saves, for OData v4 `Common.ValueListReferences` (RAP), the first referenced document per property into `<out>.value-helps/` plus the manifest `<out>.value-helps.json`; the plugin reads the manifest by itself.
- Re-run to refresh: unchanged files are not rewritten; documents of vanished references are removed.
- Exit `0` all saved, `1` something unreadable (rest saved), `2` usage error.
- No OAuth flow or client certificate; a self-signed certificate needs `NODE_EXTRA_CA_CERTS`.
- Same as a function: `fetchODataMetadata({ url, out, headers, query, language })` from `@atscript/odata/plugin`.
- A `$metadata` saved any other way works just as well.

## Plugin options

| Service option | Default                    | Meaning                                                                                                                                  |
| -------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `name`         | required                   | Service name; written as `@db.space` (the server's `provideDbSpace` name); browser URL segment; not `default`                            |
| `metadata`     | required                   | Path of the saved `$metadata`                                                                                                            |
| `output`       | `metadata` with `.as`      | Generated `.as` path; must be inside `rootDir`                                                                                           |
| `model`        | `output` + `.model.gen.ts` | Model module path, or `false` for none                                                                                                   |
| `entitySets`   | all                        | Only these sets plus what they reference; shrinks the browser bundle                                                                     |
| `valueHelps`   | manifest beside `metadata` | `{ [reference]: path }` for value-help documents saved by hand; wins over the manifest                                                   |
| `language`     | the manifest's `language`  | Language the file was saved in (`EN`, or `en`); every metadata read asks for it. Set it ([live-metadata.md](live-metadata.md) #1)        |
| `operations`   | all                        | `{ exclude: [...] }`: operations left out of types, `ops`, controllers and model (import, local or qualified name)                       |
| `controllers`  | off                        | `true` / `{ output?, writable? }`: also `<name>.controllers.gen.ts`, the Moost server's operation bases ([operations.md](operations.md)) |

Plugin-level: `services` (default `[]`), `root` (default Atscript `rootDir`; absolute base for relative paths).

## What is generated

- **`<name>.as`**: one exported interface per entity set (`@db.table` = the entity set, `@db.space` = the service name), named after the entity type; complex types → interfaces; enums → string-literal unions (flags enums → `string`). A type served by several sets → one plain interface + one `@db.table` interface per set extending it.
- **`<name>.model.gen.ts`**: `export const model: ServiceModel` — capabilities, keys, navigations, value lists, value-help services, operations, and `model.build` (service, `entitySets`, `language`, digests of the saved documents; the hosts compare the live documents with it — never write it). Hand it to the host with the whole `.as` module (`{ baseUrl, model, types: sales }`).
- **Operations**: each gets `<Name>Params` (a plain interface: label + parameters; rows ops leave out the key-filled params; v4 bound: `<EntityType><LocalName>Params`); `model.gen.ts` exports `ops` handles (`ops.GetPrice`, `ops.OrderSet.ReleaseOrder`); draft lifecycle and never-available ones are not generated. Draft-enabled sets: no draft fields/relations, business key only ([drafts.md](drafts.md)). With `controllers`: [operations.md](operations.md).
- A service without `language` gets a trailer note: the hosts read the live `$metadata` in whatever language the service picks.

| `$metadata`                                                                                                                                                                 | Generated                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| key property                                                                                                                                                                | `@meta.id`                                                                                                                                        |
| label (`sap:label`, `Common.Label`, else `Display.DisplayName`) / heading / quick info                                                                                      | `@meta.label` (the heading when no label), `@meta.description`                                                                                    |
| `Core.Description` (SAP CAP `@description`, doc comments)                                                                                                                   | `@meta.description` when no quick info                                                                                                            |
| `MaxLength`                                                                                                                                                                 | `@expect.maxLength`                                                                                                                               |
| computed property                                                                                                                                                           | `@meta.readonly`; scalars also `@db.default.store` (not required on create)                                                                       |
| key with a lone v2 `sap:creatable="false"` (the service assigns it)                                                                                                         | as a computed key: `@meta.readonly` + `@db.default.store`; no writable flag                                                                       |
| number an SAP service (Gateway, RAP) declares `Nullable="false"`; not a key, FK, computed, `Mandatory` or in `InsertRestrictions/RequiredProperties` (update-only ones too) | still required + `@db.default.store`: SAP stores 0 when a create leaves it out; create form doesn't mark/demand it; edit form still refuses empty |
| set on create only (`Core.Immutable`, lone v2 `sap:updatable="false"`)                                                                                                      | `@db.writable.create`: edit form read-only, never sends it                                                                                        |
| never set on create (lone v2 `sap:creatable="false"`)                                                                                                                       | `@db.writable.update`: create form read-only, never sends it; an SAP non-nullable number keeps `@db.default.store`                                |
| field control `Mandatory` (`Common.FieldControl`; SAP CAP `@mandatory`)                                                                                                     | required (no `?`); a text also `@meta.required` (not empty)                                                                                       |
| field control `ReadOnly` on a non-key                                                                                                                                       | computed (as SAP CAP); a key stays writable                                                                                                       |
| `Validation.Minimum` / `.Maximum` of a number (SAP CAP `@assert.range`)                                                                                                     | `@expect.min` / `.max` (exclusive: `@expect.exclusiveMin` / `.exclusiveMax`)                                                                      |
| `Core.ComputedDefaultValue` GUID (SAP CAP `cuid`)                                                                                                                           | `@db.default.uuid`                                                                                                                                |
| `DefaultValue`                                                                                                                                                              | `@meta.default` (a new entity's form starts at it; not on a v2 `DateTime`)                                                                        |
| upper case only                                                                                                                                                             | `@normalize.uppercase` on a text; dropped on any other value (not in the trailer)                                                                 |
| digit sequence (`sap:display-format="NonNegative"`, `Common.IsDigitSequence`)                                                                                               | `@expect.pattern '^\d*$'` (message `Digits only.`) on a non-computed text; `""` passes (services send it)                                         |
| hidden (also field control `Hidden` / `Inapplicable`)                                                                                                                       | `@ui.table.exclude` + `@ui.form.hidden`                                                                                                           |
| `UI.MultiLineText`                                                                                                                                                          | `@ui.form.type 'textarea'` (form only; the table column stays; not on a code with a value help or FK)                                             |
| amount + currency, quantity + unit                                                                                                                                          | `@db.amount.currency.ref`, `@db.unit.ref`                                                                                                         |
| decimal precision/scale                                                                                                                                                     | `@db.column.precision`                                                                                                                            |
| optimistic concurrency                                                                                                                                                      | `__etag: string` with `@db.column.version` + `@db.column.version.token`                                                                           |
| text of a code / through its navigation / of the single key                                                                                                                 | `@ui.valueLabel` / `@ui.dict.label` or `@ui.valueHelp.label` / `@ui.dict.label` ([value-helps.md](value-helps.md))                                |
| value list, fixed values                                                                                                                                                    | `@ui.valueHelp` + `.fill` + `.column`; `@ui.type 'select'`                                                                                        |
| navigation                                                                                                                                                                  | `@db.rel.FK` + `@db.rel.to`/`.from`, or `@db.rel.store` ([relations.md](relations.md))                                                            |

`@db.writable.create` / `.update`: entity-type properties only (scalar, FK, top-level complex value, collection); never a key or a computed property (both v2 flags false = computed).

Edm traps: `Int64` → `long`, a **string** of its digits (exact int64; write and filter it as text); `Decimal` → `decimal`, a **string** in rows; v2 `DateTime` → `number.timestamp` (epoch ms, no zone) or `string.date` with a date-only format; `DateTimeOffset` → `string.isoDate`; `Time`/`TimeOfDay` → `string` (`HH:MM:SS`); `Binary` → base64 `string`; nullable → optional `?` (unless field control `Mandatory`). A v4 type definition → its underlying type, with its facets, labels, texts and bounds unless the property states its own. `Stream`, geo types and `Untyped` are left out.

## The trailer

The `.as` file ends with `// Not expressed in these types (N):`, one line per thing the service declares about its data and operations that the types cannot hold: unbound value lists, properties without an Atscript type, navigations without exactly one target table, members named like `Object.prototype`'s (`constructor`, `toString`; a key so named drops the entity set, a required parameter the operation), singletons, media streams, unplaceable texts (two navigations away, to-many, not the code's dictionary, a text next to a code whose value help does not fill it), operations left out, bounds of a `decimal`, `long`, date or enum or beyond a JS number (`1e400`, `INF`), a collection item's constraints, a parameter's field control other than `Mandatory` or `Optional`, a complex type's member set on create/update only (`@db.writable.*` takes top-level fields only). A computed property takes no bounds and is never required (not listed). Read it after the first generation and after every metadata change.

Not read and not listed: the layout annotations `UI.LineItem`, `UI.SelectionFields`, `UI.Facets`, `UI.FieldGroup` (only their `UI.DataFieldForAction` records: an operation's label and grouping), a dynamic field control (a path; every v2 `sap:field-control`: UI state per entity), and the rest of the `Validation` vocabulary. Layout = your screens (`@ui.*` annotate blocks, your Vue or React code).

## Enrich the generated types

```atscript
// src/odata/sales-ui.as — changes Order for every host
import { Order } from './sales'

annotate Order {
    @meta.label 'Ordered on'
    @ui.form.order 1
    OrderDate

    @expect.pattern '^[^@]+@[^@]+$', '', 'Enter an e-mail address'
    ContactEmail
}
```

Import `./odata/sales-ui.as` once at startup (browser and server entry) before the first table/form/space. The plugin lists its generated `.as` files in Atscript's `generated` config (https://atscript.dev/packages/typescript/configuration#generated), so a use of `Order` inside them (another generated type referencing it) does not trigger "applies only in builds including this file"; an own `.as` file using `Order` without importing the block's file (directly or not) still does. Fix: `export annotate Order { … }` applies the block and re-exports the same `Order` (not a copy); own `.as` files `import { Order } from './sales-ui'` → annotated type, no warning (demo: `roastery.ui.as` `export annotate Coffee`, `coffee-row.as` imports `Coffee` from `./roastery.ui`). For one screen only, `export annotate Order as OrderForm { … }` still makes a copy. Annotation vocabularies: `@meta.*` / `@expect.*` (atscript skill), `@ui.*` (atscript-ui skill); adding or changing a value help: [value-helps.md](value-helps.md#add-or-change-one-annotate). Validation added here is checked before any request (form, browser preflight, server table); the service still validates on its own.

## Without a build step

A browser registration without `model`/`types` (`{ name, baseUrl, entitySets, language }`) builds the types from the live `$metadata`; take them from `(await odata.connect()).sales.types` ([browser-client.md](browser-client.md#runtime-mode-no-generated-models)). `buildServiceTypes(model, { service })` of `@atscript/odata` builds them from a model at hand (tools, own hosts). Types cannot be imported, the app waits at start. Fine for tools and prototypes.

## Rules

| #   | Rule                                                                                                                                                                                                                                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Build fails on: missing/unreadable metadata, unreadable value-help manifest, unknown name in `entitySets`, `operations.exclude` or `controllers.writable`; `controllers` without the model module (`model: false`). A missing value-help document does not fail (trailer line). |
| 2   | The editor never generates; it reads what the last build left.                                                                                                                                                                                                                  |
| 3   | A relative `rootDir` resolves against the config file's folder (a missing one is that folder) in `asc`, the bundler and the editor alike; the plugin's `root` is for metadata outside `rootDir`.                                                                                |
| 4   | Use `entitySets` in browser apps; a whole service's model module can be large.                                                                                                                                                                                                  |
| 5   | Generated files, model module, commit policy: [invariants.md](invariants.md) #2–#4, #13.                                                                                                                                                                                        |
| 6   | One `odataPlugin()` per config, every service in it: Atscript runs only the first instance's `config` hook, so a second instance's `.as` files miss `generated` (their uses of an enriched type warn). A second instance warns at build start.                                  |

## References

| Domain      | File                             | When                                       |
| ----------- | -------------------------------- | ------------------------------------------ |
| Value helps | [value-helps.md](value-helps.md) | A trailer line about a value list; pickers |
| Relations   | [relations.md](relations.md)     | A trailer line about a navigation          |

## See also

- https://odata.atscript.dev/guide/generating-models · https://odata.atscript.dev/api/odata-plugin
