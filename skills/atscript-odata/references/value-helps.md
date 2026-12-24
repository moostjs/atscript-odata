# Value helps

`@ui.valueHelp`, `.fill`, `.column`, `.label`, `@ui.valueLabel`, `@ui.dict.label` and `@ui.type 'select'` are **Atscript UI's standard annotations**, read the same way for every backend. Nothing about them is OData-specific: the generator writes them from the service's value lists, and the host gives each target a URL. Hand-written models use the same annotations.

## Quick start: reading a generated binding

What the generator writes for an order's `SoldToParty` whose value list reads `CustomerSet`, takes the order's country as input and returns the customer's name:

```atscript
@ui.valueHelp Customer, 'CustomerId', `Country = Order.Country`
@ui.valueHelp.fill 'SoldToPartyName', 'CustomerName'
@ui.valueHelp.column 'CustomerId'
@ui.valueHelp.column 'CustomerName'
@ui.valueLabel 'SoldToPartyName'
SoldToParty: string
```

| Line                                                   | Meaning                                                                                                                                                                                                                             |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@ui.valueHelp Customer, 'CustomerId', …`              | Picker over the interface `Customer` (entity set `CustomerSet`); a pick stores the row's `CustomerId` in `SoldToParty`                                                                                                              |
| `` `Country = Order.Country` ``                        | Optional filter. `Country` is a field of `Customer`; `Order.Country` is a field of the form (`Order` = the interface declaring this field). Forms only; an empty `Country` drops the condition. Literals pin: `` `Active = true` `` |
| `@ui.valueHelp.fill 'SoldToPartyName', 'CustomerName'` | `'local', 'targetField'`: a pick writes the picked row's `CustomerName` (2nd, a field of `Customer`) into `SoldToPartyName` (1st, a sibling field of `Order`). Repeat per field                                                     |
| `@ui.valueHelp.column 'CustomerId'`                    | Picker dialog columns, in order                                                                                                                                                                                                     |
| `@ui.valueLabel 'SoldToPartyName'`                     | Show the code with its text from the sibling `SoldToPartyName` (cells, read-only fields, unfocused picker)                                                                                                                          |

Generated fills often read `'CustomerName', 'CustomerName'`: SAP services tend to name both sides alike, so the order's own `CustomerName` gets the picked customer's `CustomerName`. The host gives `Customer` a URL: browser — automatic via the client factory; Moost server — only if a controller serves `CustomerSet`, which `valueHelpControllers` declares ([invariants.md](invariants.md) #6, #7). Picker behavior (scoping, clearing, dropdowns, dialogs): atscript-ui skill, forms references.

## Mapping

| Value list (`Common.ValueList`, v2 `sap:value-list`)                               | Generated                                                                               |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `CollectionPath` + `Out`/`InOut` of the property itself                            | `@ui.valueHelp <SetType>, '<ValueListProperty>'`                                        |
| `In`/`InOut` of another property                                                   | filter condition `<ListProp> = <Host>.<LocalProp>` (forms only; filter bar lists all)   |
| `Constant`                                                                         | filter condition `<ListProp> = <literal>`                                               |
| `Out`/`InOut` of another property                                                  | `@ui.valueHelp.fill '<LocalProp>', '<ListProp>'`                                        |
| text of the picked field returned by the list                                      | `@ui.valueHelp.fill '<text prop>', '<that text>'`                                       |
| properties the list names                                                          | `@ui.valueHelp.column '<ListProp>'`, in order; none if it names only the bound one      |
| `ValueListWithFixedValues`, `sap:value-list="fixed-values"`                        | `@ui.type 'select'` (dropdown in forms, checklist in filters)                           |
| `Common.Text` / `sap:text` + `UI.TextArrangement`                                  | `@ui.valueLabel` (see below)                                                            |
| the same through the code's navigation (`to_Customer/Name`, SAP CAP `author.name`) | `@ui.dict.label` on the target's field, else `@ui.valueHelp.label` on the code (rule 8) |
| text of the list set's single key                                                  | `@ui.dict.label` on that text, with the key's arrangement (rule 9)                      |

| `UI.TextArrangement`  | Generated                          | Shown as    |
| --------------------- | ---------------------------------- | ----------- |
| `TextFirst` (default) | `@ui.valueLabel 'Name'`            | text (code) |
| `TextLast`            | `@ui.valueLabel 'Name', 'keyText'` | code (text) |
| `TextOnly`            | `@ui.valueLabel 'Name', 'text'`    | text        |
| `TextSeparate`        | nothing                            | the code    |

## Rules

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | One list per property: the unqualified one, else the first. Later lists are in the trailer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 2   | The list's entity set must be in the generated model: excluding it with `entitySets` binds nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 3   | Not bound (trailer line, never an error): list in another service (`CollectionRoot`); v2 mapping in a separate annotation document; list not naming the property as `Out`/`InOut`; list that would repeat a value (property not the whole key and the other key members neither pinned nor shown as columns); parameter paths through navigations or of another type.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 4   | On a code with a value help, `@ui.valueLabel` is written only when a pick fills the text, or when the service computes the code (`@meta.readonly`: in no form, never picked). The code still shows its dictionary's label (rule 9).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 5   | A fill target the service computes is filled too, and carries no `@expect.*`: a long picked text does not block the save. Clearing the field clears only fill targets still holding its last pick.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 6   | Fixed values keep the search picker instead of a dropdown when the rest of a composite key is pinned only by a host field or told apart only by columns.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 7   | Foreign keys (`@db.rel.FK`) get Atscript UI's foreign-key picker over the target set by the same URL mechanism.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 8   | Text through a navigation: mapped only when the code is bound (value help, else FK: the binding Atscript UI takes) to the navigation's target by its single key, over the navigation's entity set where the service binds one. Target without `@ui.dict.label` → its field gets one (arrangement: `TextLast` → `'keyText'`, `TextOnly` → `'text'`; first text in `$metadata` order wins); target labelled by another field or arrangement → `@ui.valueHelp.label '<field>'` on the code (`'textKey'` named when the dictionary's differs). `TextSeparate` → nothing. Trailer: two navigations, to-many, bound to another type (a `…VH` set) or set, code not the single key, code unbound, and a `@ui.valueHelp.label` needed on a code that is a key of its type (it passes to every FK referencing it). |
| 9   | `@ui.dict.label` labels every code bound to the set: cells, chips, export, filter chips, read-only fields, picker rows. The set's own table also names the rows an action runs on by it (action dialog chips, a confirm's `$1`), with its arrangement: default = label, then the full key (`Persuasion (b7e2d4a0-5c1f-4e8b-8a10-000000000003)`); `'text'` = label alone; key alone when the row isn't loaded or its text is empty. A code's own `@ui.valueLabel` wins where its row is at hand. Composite key → no label, codes show alone.                                                                                                                                                                                                                                                               |
| 10  | Atscript UI reads the texts per dictionary, 50 codes a read: codes `$in` under the binding's filter, `$select` key + label, `$limit` 2× the codes; both hosts send it as `$top` and follow server paging up to it. A read whose URL is over 4,096 chars (100 UUID codes; 50 usually stay below) goes as a one-part `$batch`, unless `$batch` is off or unsupported (then a GET, possibly `414`).                                                                                                                                                                                                                                                                                                                                                                                                          |

## Add or change one: `annotate`

Never edit the generated file. Add or override in your own `.as` file, imported once at startup ([generating-models.md](generating-models.md#enrich-the-generated-types)):

```atscript
// src/odata/sales-ui.as
import { Order } from './sales'
// a set of another service works: a value help is presentation only
import { Plant } from './master'

annotate Order {
    @ui.valueHelp Plant, 'PlantId', `Country = Order.Country`
    @ui.valueHelp.fill 'PlantName', 'Name'
    @ui.valueHelp.column 'PlantId'
    @ui.valueHelp.column 'Name'
    PlantId
}
```

| #   | Rule                                                                                                                                                                                                                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `.fill` and `.column` are replaced as a whole by the block that sets them. Retargeting a generated `@ui.valueHelp` keeps the generated fills and columns, and the compiler re-checks them against the new target: restate them, or drop them with `@annotate.reset 'ui.valueHelp.fill'` / `'ui.valueHelp.column'`. |
| 2   | Use a mutating `annotate Order { … }`: host references (`= Order.Country`) and fills are refused in an `annotate Order as X` copy.                                                                                                                                                                                 |
| 3   | The target must get a URL: an entity set registered with the browser factory or served by a controller of the server (any service), or one of your own tables (next section).                                                                                                                                      |

## Hand-written models next to OData sets

Your own `.as` models (an Atscript DB table, a form type) bind with the same annotations, to an OData type or the other way round:

```atscript
import { Customer } from './odata/sales'

@db.table 'deliveries'
export interface Delivery {
    @meta.id
    id: number

    // Moost server: the controller of CustomerSet gives Customer its URL
    @ui.valueHelp Customer, 'CustomerId'
    @ui.valueHelp.fill 'customerName', 'CustomerName'
    customerId: string

    customerName?: string
}
```

A picker needs its target's URL (`db.http.path`), which comes from the host that serves the target:

| Setup          | Rule                                                                                                                                                                                                                                                                               |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Moost server   | Preferred for mixing: OData controllers and your own Moost DB controllers in one app; every served target gets its URL, in both directions.                                                                                                                                        |
| Browser client | An OData type binding one of your tables: give that table a literal `@db.http.path` (`@db.http.path '/api/warehouses'` on `Warehouse`). Your own server's `/meta` knows no URL for an OData type, so a binding from your table to an OData set gets no picker: use a Moost server. |

## Value-help services (RAP v4)

Properties name their list by reference (`Common.ValueListReferences`, a relative URL of a separate service's `$metadata`).

- **Build time**: `atscript-odata fetch` saves the first reference per property into `<name>.value-helps/` + `<name>.value-helps.json`; the plugin reads the manifest. Hand-saved documents go in the service's `valueHelps: { "<reference exactly as in $metadata>": "odata/vh/country.xml" }` (wins over the manifest).
- Each targeted value-help set becomes an interface in the same `.as` file with `@odata.valueHelpService '<root>'`; sets reached by several references share it. A name clashing with a set of the main service gets a suffix and the same `@db.table`: a server controller declared by hand needs an explicit path (`valueHelpControllers` routes include the VH reference path).
- **Runtime**: the hosts read the documents the build recorded on every connect, with the live `$metadata`, in the models' language; a changed or newly readable one takes the slow path; one that fails in passing (no answer, `408`, `429`, `5xx`) is read once more, then taken as saved; any other unreadable one leaves its properties without a value help. RAP: one read per document per connect.
- The model module holds the value-help services: create the engine from it ([invariants.md](invariants.md) #2).
- Browser URL of a VH set: `/odata/<service>/<encoded VH service>/<EntitySet>`, written by the factory; reads at the VH service root with the main service's session. Server: `valueHelpControllers(space, { prefix: "api/vh", base, own })` serves every VH set, live-only ones included, at `<prefix>/<service>/<VH reference path without ..>/<EntitySet>` ([server.md](server.md#value-help-controllers)); one declared by hand (`@ReadableController(sales.CountryVH, "api/sales/vh/CountryVH")`) goes in `own`.

## Key imports

```ts
import { mergeValueHelps, valueHelpReferences, valueHelpTarget } from "@atscript/odata"; // same merge for a model of your own
import { AsRefPicker } from "@atscript/vue-table"; // or "@atscript/react-table": picker dialog for large lists (screens.md)
```

## References

| Domain            | File                                         | When                                       |
| ----------------- | -------------------------------------------- | ------------------------------------------ |
| Server            | [server.md](server.md)                       | `valueHelpControllers`, target controllers |
| Browser client    | [browser-client.md](browser-client.md)       | How the factory routes VH URLs             |
| Screens           | [screens.md](screens.md)                     | Forms that show the pickers; picker dialog |
| Generating models | [generating-models.md](generating-models.md) | `valueHelps` option, trailer, `annotate`   |

## See also

- https://odata.atscript.dev/guide/value-helps · Atscript UI pickers, fills, columns: https://ui.atscript.dev/forms/references (atscript-ui skill)
