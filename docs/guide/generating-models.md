---
outline: deep
---

# Generating Models

A service's `$metadata` becomes Atscript types in two steps: save the document once with `atscript-odata fetch`, then let the build plugin of `@atscript/odata` generate a [`.as` file](./atscript-primer#atscript) (Atscript's model format) and a model module from it on every build. At runtime the hosts read the live `$metadata` and run on it ([Live Metadata](./live-metadata)); the saved file types your code.

```ts
// atscript.config.ts
odataPlugin({
  services: [{ name: "sales", metadata: "odata/sales.xml", language: "EN" }],
});
```

## Save the `$metadata`

The simplest way: open the service's `$metadata` URL in a browser where you are signed in and save the page. That works behind single sign-on; set the plugin's `language` to the language that browser session was in. The CLI does the same from a script, when the service accepts basic authentication or a header you pass, and also saves the value-help documents of an OData v4 service:

```bash
ODATA_USER=me ODATA_PASSWORD=… npx atscript-odata fetch \
  'https://my-gateway.example.com/sap/opu/odata/sap/ZDEMO_ORDERS_SRV/$metadata' \
  --out src/odata/sales.xml --query sap-client=100 --language EN
```

- **Language**: `--language EN` reads every document in that language (as `sap-language` and `Accept-Language`) and writes it into the manifest beside the file, where the plugin takes it as the service's `language`. Without it the CLI says so: the documents are in the language the service picked.
- **Credentials**: basic authentication from `ODATA_USER` / `ODATA_PASSWORD` (or `--user` / `--password`). A token goes in `--header "Authorization: Bearer …"`, which wins over basic authentication.
- **Extra headers and query options** for every call: `--header "Name: value"` and `--query name=value`, both repeatable.
- **Environment variables in the URL**: the command fills in `${NAME}` and `${NAME:-default}` itself, in any shell (Windows `cmd` too). A package script can follow the port of a local service: `atscript-odata fetch http://localhost:${PORT:-4004}/odata/v4/catalog --out src/odata/catalog.xml` reads from `PORT`, else from 4004. A variable that is not set and has no default is a usage error.
- **Value-help documents.** For an OData v4 service whose properties name their value lists by reference (`Common.ValueListReferences`, as RAP services of SAP S/4HANA® serve value helps), the command also reads the first referenced document of each property and saves it in `src/odata/sales.value-helps/`, with a manifest `src/odata/sales.value-helps.json` the plugin reads by itself. See [Value Helps](./value-helps#value-help-services).
- **Refresh** by running it again: files whose content did not change are not rewritten, documents of references that are gone are removed.
- **Exit code** `0` when everything was saved, `1` when something could not be read (the rest is saved, and a value-help document an earlier fetch saved for a failed reference is kept), `2` for a usage error.

The same is available as a function, `fetchODataMetadata({ url, out, headers, query, language })` of `@atscript/odata/plugin`. Every flag is listed in the [API reference](/api/odata-plugin#cli-atscript-odata-fetch).

However it was saved (a browser, the CLI, a colleague, a support ticket), the plugin only needs the file. Saved as the service sent it, it lets the hosts take the fast path at runtime; a copy reformatted beyond whitespace never does (see [Live Metadata](./live-metadata#connecting)).

::: tip Commit the metadata
The saved `$metadata` is the input of every build. Commit it with your code, so a build never depends on reaching the service, and a change of the service shows up as a diff.
:::

## Configure the plugin

The config is one file at the project root. If the project has an `atscript.config.js` (the Atscript UI quick start makes one), replace it with this `atscript.config.ts` and delete it: with both in place, Atscript reads the `.js` one and generates nothing, without an error.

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

The generated types use annotations of `@atscript/db` and `@atscript/ui` (the `@db.*` and `@ui.*` [families](./atscript-primer#families)): keep `dbPlugin()` and `uiPlugin()` in the list.

Use one `odataPlugin()` per config and list every service in it: Atscript reads the config of the first instance of a plugin only, so the `.as` files of a second one are not listed in `generated` (see [Enrich the generated types](#enrich-the-generated-types)). A second instance warns at the start of a build.

### Service options

| Option        | Default                             | Meaning                                                                                                                                                                                                                                  |
| ------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`        | required                            | The service's name in your app. Written as [`@db.space`](./annotations#db-space), the name a Moost server registers its space under; the browser client uses it as a URL segment. `default`, the space of your own database, is refused. |
| `metadata`    | required                            | Path of the saved `$metadata` document.                                                                                                                                                                                                  |
| `output`      | `metadata` with the extension `.as` | Path of the generated `.as` file. Keep it inside `rootDir`, or Atscript does not compile it.                                                                                                                                             |
| `model`       | `output` with `.model.gen.ts`       | Path of the model module, or `false` to write none.                                                                                                                                                                                      |
| `entitySets`  | all                                 | Generate only these entity sets and what their interfaces reference (types, relation and value-help targets). The model is cut alike.                                                                                                    |
| `valueHelps`  | the manifest beside `metadata`      | `{ [reference]: path }` of value-help documents saved by hand. An entry wins over the manifest's. See [Value Helps](./value-helps#value-help-services).                                                                                  |
| `language`    | the manifest's `language`           | The language the file was saved in: an SAP language code (`EN`) or a language tag (`en`). The hosts read the live `$metadata` in it. Without one, the `.as` file ends with a note. See [Live Metadata](./live-metadata#the-language).    |
| `operations`  | every operation                     | `{ exclude: [...] }`: operations left out of the types, the handles, the controllers and the model, by import, local or qualified name. See [Operations](#operations).                                                                   |
| `controllers` | off                                 | `true`, or `{ output?, writable? }`: also write the controllers module of a Moost server. Needs the model module. See [Operations](./operations#the-controllers-module).                                                                 |

### Plugin options

| Option     | Default                | Meaning                                                                                                           |
| ---------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `services` | `[]`                   | The services to generate.                                                                                         |
| `root`     | the Atscript `rootDir` | Absolute directory relative paths are taken from (`import.meta.dirname`, or a metadata folder outside `rootDir`). |

`entitySets` is the way to keep a browser bundle small: a large service yields a large model module, and a screen rarely needs every set.

## What is generated

Two files per service, next to the metadata unless `output` and `model` say otherwise, and with `controllers` a third, the [controllers module](./operations#the-controllers-module) of a Moost server.

::: tip See it live
The labels, columns, filters and pickers of [Coffees](https://browser.demo.odata.atscript.dev/coffees) in the browser app come from the generated types. Code: [`atscript.config.ts`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/atscript.config.ts) and [`src/generated/`](https://github.com/moostjs/atscript-odata-demo-browser/tree/main/src/generated).
:::

### The `.as` file

One exported interface per entity set, named after its entity type:

```atscript
@db.table 'OrderSet'          // reads and writes OrderSet
@db.space 'sales'             // your name for the service
@meta.label 'Sales Order'     // the type's label
export interface Order {
    @meta.id                  // the key
    @meta.label 'Order'       // from sap:label
    @meta.description 'Sales order number' // sap:quickinfo
    @meta.readonly            // the service computes it,
    @db.default.store         // so a create may leave it out
    @normalize.uppercase      // upper case only
    OrderId: string
    // …
}
```

Complex types become named interfaces, enumerations unions of string literals. The facts the service declares map onto annotations Atscript DB and Atscript UI already read. Each annotation links to its entry in [Annotations at a Glance](./annotations):

| In the `$metadata`                                                                                                                                                                                                         | In the generated type                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| entity set                                                                                                                                                                                                                 | an exported interface with [`@db.table`](./annotations#db-table) (the entity set) and [`@db.space`](./annotations#db-space) (the service name)                                                                                    |
| label of the type                                                                                                                                                                                                          | [`@meta.label`](./annotations#meta-label)                                                                                                                                                                                         |
| key property                                                                                                                                                                                                               | [`@meta.id`](./annotations#meta-id)                                                                                                                                                                                               |
| label (`sap:label`, `Common.Label`, else `Display.DisplayName`), heading, quick info of a property                                                                                                                         | [`@meta.label`](./annotations#meta-label) (the heading when there is no label), [`@meta.description`](./annotations#meta-description)                                                                                             |
| description of a property (`Core.Description`: SAP CAP's `@description` and doc comments)                                                                                                                                  | [`@meta.description`](./annotations#meta-description) where there is no quick info                                                                                                                                                |
| `MaxLength`                                                                                                                                                                                                                | [`@expect.maxLength`](./annotations#expect-maxlength)                                                                                                                                                                             |
| computed property                                                                                                                                                                                                          | [`@meta.readonly`](./annotations#meta-readonly); a scalar also [`@db.default.store`](./annotations#db-default-store) (the service fills it, so a create need not)                                                                 |
| a key no create sets (an OData v2 `sap:creatable="false"` alone): the service assigns it                                                                                                                                   | as a computed key: [`@meta.readonly`](./annotations#meta-readonly) and [`@db.default.store`](./annotations#db-default-store), so a create form doesn't ask for it                                                                 |
| a number an SAP service (Gateway, RAP) declares `Nullable="false"`, other than a key, a foreign key, a computed, a `Mandatory` property or one the entity set requires on create (`InsertRestrictions/RequiredProperties`) | still required, plus [`@db.default.store`](./annotations#db-default-store): SAP stores 0 when a create leaves it out, so a create form neither marks nor demands it; an edit form still refuses an empty value, as SAP does       |
| set on create only (`Core.Immutable`, an OData v2 `sap:updatable="false"` alone)                                                                                                                                           | [`@db.writable.create`](./annotations#db-writable-create): an edit form shows it read-only and never sends it                                                                                                                     |
| never set on create (an OData v2 `sap:creatable="false"` alone)                                                                                                                                                            | [`@db.writable.update`](./annotations#db-writable-update): a create form shows it read-only and never sends it; a scalar that is never null also [`@db.default.store`](./writes#what-the-service-maintains-is-not-sent)           |
| field control `Mandatory` (`Common.FieldControl`, SAP CAP's `@mandatory`)                                                                                                                                                  | a required property, without `?`; a text also [`@meta.required`](./annotations#meta-required), which refuses an empty one                                                                                                         |
| field control `ReadOnly` on a property that is no key                                                                                                                                                                      | as a computed property (SAP CAP ignores the value on input); a key stays writable                                                                                                                                                 |
| `Validation.Minimum`, `Validation.Maximum` of a number (SAP CAP's `@assert.range`)                                                                                                                                         | [`@expect.min`](./annotations#expect-min), [`@expect.max`](./annotations#expect-max) (exclusive: [`@expect.exclusiveMin`](./annotations#expect-exclusivemin), [`.exclusiveMax`](./annotations#expect-exclusivemax))               |
| a GUID the service fills in when left out (`Core.ComputedDefaultValue`)                                                                                                                                                    | [`@db.default.uuid`](./annotations#db-default-uuid)                                                                                                                                                                               |
| default value (`DefaultValue`)                                                                                                                                                                                             | [`@meta.default`](./annotations#meta-default): a new entity's form starts at it (not for a v2 `DateTime`)                                                                                                                         |
| upper case only                                                                                                                                                                                                            | [`@normalize.uppercase`](./annotations#normalize-uppercase) on a text; nothing on any other value                                                                                                                                 |
| digit sequence (`sap:display-format="NonNegative"`, `Common.IsDigitSequence`)                                                                                                                                              | [`@expect.pattern '^\d*$'`](./annotations#expect-pattern) on a text that is not computed: digits, or `""`, which services send for an unfilled one                                                                                |
| hidden (also field control `Hidden` or `Inapplicable`)                                                                                                                                                                     | [`@ui.table.exclude`](./annotations#ui-table-exclude) and [`@ui.form.hidden`](./annotations#ui-form-hidden)                                                                                                                       |
| multi-line text (`UI.MultiLineText`)                                                                                                                                                                                       | [`@ui.form.type 'textarea'`](./annotations#ui-form-type): the form's input only, the table column stays; a code with a value help or a foreign key keeps its picker                                                               |
| amount with its currency, quantity with its unit                                                                                                                                                                           | [`@db.amount.currency.ref`](./annotations#db-amount-currency-ref), [`@db.unit.ref`](./annotations#db-unit-ref)                                                                                                                    |
| precision and scale of a decimal                                                                                                                                                                                           | [`@db.column.precision`](./annotations#db-column-precision)                                                                                                                                                                       |
| optimistic concurrency of the entity set                                                                                                                                                                                   | a field `__etag: string` with [`@db.column.version`](./annotations#db-column-version) and [`@db.column.version.token`](./annotations#db-column-version-token)                                                                     |
| text of a code (`Common.Text`, `sap:text`) with its arrangement                                                                                                                                                            | [`@ui.valueLabel`](./annotations#ui-valuelabel) (see [Value Helps](./value-helps#texts-next-to-codes))                                                                                                                            |
| text of a code through its navigation to the type it is bound to (`author/name`, `to_Author/Name`)                                                                                                                         | [`@ui.dict.label`](./annotations#ui-dict-label) on that type's field, or [`@ui.valueHelp.label`](./annotations#ui-valuehelp-label) on the code (see [Value Helps](./value-helps#texts-through-a-navigation))                      |
| text of the single key, with its arrangement                                                                                                                                                                               | [`@ui.dict.label`](./annotations#ui-dict-label) on the text (see [Value Helps](./value-helps#dictionary-labels))                                                                                                                  |
| value list, fixed values                                                                                                                                                                                                   | [`@ui.valueHelp`](./annotations#ui-valuehelp) with [`.fill`](./annotations#ui-valuehelp-fill) and [`.column`](./annotations#ui-valuehelp-column); [`@ui.type 'select'`](./annotations#ui-type) (see [Value Helps](./value-helps)) |
| navigation                                                                                                                                                                                                                 | [`@db.rel.FK`](./annotations#db-rel-fk) with [`@db.rel.to`](./annotations#db-rel-to) / [`.from`](./annotations#db-rel-from), or [`@db.rel.store`](./annotations#db-rel-store) (see [Relations](./relations))                      |
| a draft-enabled set (`Common.DraftRoot`, `Common.DraftNode`)                                                                                                                                                               | the business key and fields only: no `IsActiveEntity`, no other draft field, relation or action, and no `DraftAdministrativeData` type (see [Draft-enabled Sets](./drafts))                                                       |

`@db.writable.create` and `.update` go on a property of an entity type: a scalar, a foreign key, a complex value or a collection. Never on a key (no update changes one) nor on a computed property (no write sets it), and not on a complex type's member, which the trailer lists. Both v2 flags `false` is a computed property. What a write does with them: [Writes and Concurrency](./writes#what-the-service-maintains-is-not-sent).

What the hosts need beyond the types (which fields can be sorted and filtered, which writes a set allows, whether it can count, search or aggregate) stays in the model module and reaches `/meta` from there.

An entity type served by several entity sets is emitted once as a plain interface, with one `@db.table` interface per set that extends it.

### Edm types

| Edm                                         | Atscript                                        | Note                                                                          |
| ------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------- |
| `String`                                    | `string`                                        |                                                                               |
| `Boolean`                                   | `boolean`                                       |                                                                               |
| `Byte`, `SByte`, `Int16`, `Int32`           | `number.int.uint8`, `.int8`, `.int16`, `.int32` |                                                                               |
| `Int64`                                     | `long`                                          | exact 64-bit integer, a string of its digits                                  |
| `Decimal`                                   | `decimal`                                       | a string on the wire, in your rows and in TypeScript                          |
| `Double`, `Single`                          | `number.double`, `number.single`                |                                                                               |
| `Guid`                                      | `string.uuid`                                   |                                                                               |
| `DateTime` (v2) with a date-only format     | `string.date`                                   | `YYYY-MM-DD`, read in UTC                                                     |
| `DateTime` (v2), otherwise                  | `number.timestamp`                              | epoch milliseconds; the value has no time zone                                |
| `DateTimeOffset`                            | `string.isoDate`                                |                                                                               |
| `Date` (v4)                                 | `string.date`                                   |                                                                               |
| `TimeOfDay` (v4), `Time` (v2)               | `string` with an `HH:MM:SS` pattern             |                                                                               |
| `Duration`                                  | `string` with an ISO 8601 duration pattern      |                                                                               |
| `Binary`                                    | `string`                                        | base64                                                                        |
| enumeration                                 | a union of the member names                     | a flags enumeration becomes `string`                                          |
| type definition (v4)                        | the type it is over                             | with its facets, labels, texts and bounds, unless the property states its own |
| complex type                                | a named interface                               |                                                                               |
| `Collection(T)`                             | `T[]`                                           |                                                                               |
| nullable                                    | an optional property (`?`)                      | unless its field control is `Mandatory`                                       |
| `Stream`, geography and geometry, `Untyped` | left out                                        | listed in the trailer                                                         |

The codecs convert between the wire form of each OData version and these values, both ways: your code sees the same row whether the service speaks v2 or v4.

### The model module

```ts
// src/odata/sales.model.gen.ts (generated)
import type { ServiceModel } from "@atscript/odata";

export const model: ServiceModel = JSON.parse('{"version":"v2", …}');
export default model;
```

It holds what the runtime layers work from: entity sets and their capabilities, keys, navigations, value lists, value-help services, operations. Its `model.build` records what the plugin built from: the service name, `entitySets`, `language` and a digest of each saved document. The hosts compare the live documents with it; you never write it. Hand it to a host together with the whole generated `.as` module, `{ baseUrl, model, types: sales }`, in a [browser registration](./browser-client) or a [space](./server).

When the live `$metadata` is the saved one, the app parses nothing at runtime. The module holds no raw vocabulary annotations, only the facts the layers read out of them.

### Operations

Every function import, action and function of the service gets an interface `<Name>Params` at the end of the `.as` file: its form, the parameters a caller gives. `<Name>` is the import name; for a bound OData v4 operation, the interface name of its entity type and its local name (`OrderRelease`).

```atscript
@meta.label 'Release'         // the operation's label
export interface ReleaseOrderParams {
    @meta.label 'Note'        // the parameter's label
    @expect.maxLength 40      // its MaxLength
    Note?: string             // `?`: nullable or optional
}
```

- **Plain interfaces**: the operation's label, and its parameters as entity properties are written (labels, lengths, precision, bounds, `?` for a nullable or optional parameter unless its field control is `Mandatory`). An operation called on rows leaves out the parameters the row's key fills.
- **The facts stay in the model module**: whether a row can take the operation (`available`), how several rows are grouped (`grouping`). The hosts take them from there.
- **The model module exports `ops`**, a typed handle per operation: unbound ones by import name (`ops.GetPrice`), bound ones under their entity set by local name (`ops.OrderSet.ReleaseOrder`). A handle names the operation and its form, and carries the parameter, result and row types.
- **Never generated**: draft lifecycle operations (a write runs them, see [Draft-enabled Sets](./drafts)), and one the service marks never available. `operations.exclude` leaves out more.

A Moost server serves them through the [controllers module](./operations), which the `controllers` option writes; the browser client lists and calls them by itself (see [Operations in the browser](./operations#in-the-browser)).

### The trailer: what the types cannot express

The `.as` file ends with a comment block that lists what the service declares about its data and operations and the types do not express, one line each, with the reason:

```atscript
// Not expressed in these types (9):
// - demo.shop.types.v1.Permission: enumeration members (a flags enumeration combines members in one value, which a union of literals cannot hold; emitted as string)
// - demo.shop.types.v1.PostalAddress/position: property (Edm.Geography has no Atscript type)
// - demo.shop.v1.Order/items: navigation (target demo.shop.v1.OrderItem has no entity set; @db.rel.* needs a @db.table interface on both ends)
// - demo.shop.v1.Order/status: value list (its values are in another service (../lookup/))
// - demo.shop.v1.Order/customer_id: text customer/name (the code has no foreign key or value help to read the text through)
// - demo.shop.v1.Order/payload: property (Edm.Untyped has no Atscript type)
// - demo.shop.v1.OrderItem/order: navigation (demo.shop.v1.OrderItem has no entity set; @db.rel.* needs a @db.table interface on both ends)
// - demo.shop.v1.Customer: media stream (media entities are emitted as plain entities; the stream is not exposed yet)
// - Me: singleton (singletons are not emitted yet)
```

What you typically find there:

- **Value lists the generator does not bind**: the lists after the first of a property, lists in another service (`CollectionRoot`), lists whose mapping is in a separate OData v2 annotation document, lists that would repeat a value. See [Value Helps](./value-helps#what-is-not-bound).
- **Properties without an Atscript type**: streams, geography and geometry, `Edm.Untyped`.
- **Navigations without exactly one target table**: to a type no entity set serves (a contained one, for example).
- **Names every JavaScript object has already** (`constructor`, `toString`, `valueOf`, …): a property, navigation or optional parameter named so is left out. A key property of such a name leaves out the entity set, a required parameter the operation.
- **Singletons and media streams**, which are not emitted yet.
- **Operations left out**: one whose types fall outside the selected entity sets, one the engine cannot call (a structured OData v2 parameter, a structured v4 function parameter, overloads bound alike), an availability path no row can be checked by.
- **Texts the generator cannot place**: a text two navigations away or through a to-many navigation, the text of a row that is not the code's dictionary (see [Texts through a navigation](./value-helps#texts-through-a-navigation)), a text next to a code whose value help does not fill it.
- **Bounds Atscript does not check**: `@expect.min` and `@expect.max` check numbers, so a bound of a `decimal`, a `long`, a date or an enum is listed, and so is one no JS number holds (`1e400`, `INF`). The constraints of a collection's items (bounds, a maximum length) are listed too. A computed property takes no bounds and is never required: the service fills it.
- **A parameter's field control other than `Mandatory` or `Optional`**, which an operation's form does not take.
- **A complex type's member set on create only or never on create**: Atscript DB takes [`@db.writable.*`](./annotations#db-writable-create) on a top-level field of a table only. The hosts still leave the member out of the writes that may not set it.

The layout annotations are not read, so they are not listed either: `UI.LineItem`, `UI.SelectionFields`, `UI.Facets` and `UI.FieldGroup` (only their `UI.DataFieldForAction` records are read, for an operation's label and grouping). Neither is a dynamic field control (a path; every OData v2 `sap:field-control` is one), which another property decides per entity. Your screens decide the layout.

Read the trailer after the first generation and after every metadata change. Each line is either something you can live with, or a hint for an `annotate` block of your own. A service without `language` gets one more line, a note that the hosts read the live `$metadata` in whatever language the service picks.

## When the files are generated

- **`asc` and bundler builds generate.** Every [`asc`](./atscript-primer#atscript) run, every bundler build, watch rebuild and dev server start regenerates before reading any `.as` file. A file is rewritten only when its content changes.
- **What fails the build**: a missing or unreadable metadata file, an unreadable value-help manifest, an unknown name in `entitySets`, `operations.exclude` or `controllers.writable`, `controllers` without the model module. A missing value-help document does not: the property stays without a value help and is listed in the trailer.
- **The editor does not generate.** It reads the files the last build left. After replacing a `$metadata` file, run `asc` once (or restart the dev server).
- **Generate on install** with `"prepare": "asc -f dts"`, so a fresh checkout has the files before the editor or the type checker needs them. If you commit the generated files instead, commit both.
- **One root for every host.** A relative `rootDir` resolves against the folder of `atscript.config.*`, and a missing one is that folder, in `asc`, the bundler and the editor alike: the service paths mean the same everywhere. Set the plugin's `root` only for metadata kept outside `rootDir`.

## Enrich the generated types

The generated files are overwritten. Labels, validation and UI hints of your own go into [`annotate` blocks](./atscript-primer#how-atscript-odata-uses-it) in a `.as` file of yours:

```atscript
// src/odata/sales-ui.as
import { Order } from './sales'   // the generated file

annotate Order {
    @meta.label 'Ordered on'      // a label of your own
    @ui.form.order 1              // first in the form
    OrderDate                     // the field both apply to

    // your own check: the pattern, its flags, the message
    @expect.pattern '^[^@]+@[^@]+$', '', 'Enter an e-mail address'
    ContactEmail
}
```

A block like this changes `Order` itself, for every host, and it stays on the live type at runtime (see [Live Metadata](./live-metadata#your-annotate-blocks)). Import the file with your blocks once at startup, before the first table, form or space is created (`import "./odata/sales-ui.as"` in `main.ts`, and in the server's entry).

Atscript warns when a `.as` file uses a type without loading the blocks that annotate it, since that file's build could miss them. The generated file cannot import yours, so the plugin lists it in Atscript's [`generated` config](https://atscript.dev/packages/typescript/configuration#generated). The generated file's own uses of `Order`, such as another generated type that references it, then don't trigger the warning that the block "applies only in builds including this file". A `.as` file of yours that uses `Order` without importing the file with your blocks, directly or not, still gets it.

Export the block, and such a file imports `Order` from yours instead. `export annotate Order { … }` applies the block and re-exports `Order` from your file. A `.as` file that imports `Order` from there gets the annotated type: the same `Order`, not a copy, and no such warning.

```atscript
// src/odata/sales-ui.as
export annotate Order {
    @meta.label 'Ordered on'
    OrderDate
}

// src/odata/order-row.as, another file of yours
import { Order } from './sales-ui'
```

With `as` (`export annotate Order as OrderForm`), the block still makes a copy, as below. See Atscript's [Export Rules](https://atscript.dev/packages/typescript/ad-hoc-annotations#export-rules).

For a type used by one screen only, a copy keeps the generated one as it is:

```atscript
export annotate Order as OrderForm {
    @meta.label 'Ordered on'
    OrderDate
}
```

A copy that annotates properties, like this one, goes into the `copies` of the host's registration or space, so it follows the live `Order`.

Annotation syntax and the rules of blocks are in [Atscript's documentation](https://atscript.dev/packages/typescript/ad-hoc-annotations), and blocks over generated types in [Enriching generated types](https://atscript.dev/packages/typescript/ad-hoc-annotations#enriching-generated-types).

::: tip See it live
The column widths, form grid and custom cells of [Coffees](https://browser.demo.odata.atscript.dev/coffees) in the browser app are `annotate` blocks. Code: [`src/model/roastery.ui.as`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/model/roastery.ui.as). It exports its `Coffee` block (`export annotate Coffee`), and [`src/model/coffee-row.as`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/model/coffee-row.as) imports `Coffee` from it.
:::

## Without a build step

A browser registration without `model` and `types` reads the `$metadata` at runtime and builds the types in memory (see [Browser Client](./browser-client#without-a-build-step)). The types built at runtime are the same as the compiled ones, but they cannot be imported, and the app waits for the document at start. `buildServiceTypes(model, { service })` of `@atscript/odata` builds them from a model at hand, for a tool or a host of your own.

## DOs and DON'Ts

- Commit the saved `$metadata` (and its value-help folder and manifest) — don't make a build depend on reaching the service.
- Regenerate by replacing the metadata file — don't edit the generated `.as` file or model module.
- Limit a browser app to the entity sets it shows with `entitySets` — don't ship the model of a whole service for two screens.
- Read the trailer after each metadata change — don't assume every value list or property made it into the types.
- Keep `dbPlugin()` and `uiPlugin()` in the config — the generated file does not compile without them.
- Set `language` for every service (or fetch with `--language`) — without it the labels follow whoever is signed in.
- Fetch again when the service changed (a Moost server's drift report says so; the browser says nothing) — the app runs on the live `$metadata`, but your code is typed against the saved file.

## See also

- [Live Metadata](./live-metadata): what the hosts do with the live `$metadata`.
- [`@atscript/odata/plugin` API](/api/odata-plugin): `odataPlugin`, `generateODataModels`, `fetchODataMetadata`.
- [Value Helps](./value-helps) and [Relations](./relations): the two mappings with the most rules.
- [Atscript build setup](https://atscript.dev/packages/typescript/build-setup): `unplugin-atscript` for Vite and other bundlers.
