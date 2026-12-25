---
outline: deep
---

# Value Helps

A property with a value list in the `$metadata` gets the matching Atscript UI value help: a searchable picker in forms and in the filter bar, narrowed by the form's values, filling the fields the list returns, with the columns the list names. Fixed values become dropdowns, and a code shows its text. Nothing is configured by hand: the generator writes the [annotations](./atscript-primer#families), both hosts serve them.

```atscript
@meta.label 'Sold-to Party'
@ui.valueHelp Customer, 'CustomerId', `Country = Order.Country`
@ui.valueHelp.fill 'SoldToPartyName', 'CustomerName'
@ui.valueHelp.column 'CustomerId'
@ui.valueHelp.column 'CustomerName'
@ui.valueHelp.column 'Country'
@ui.valueHelp.column 'City'
@ui.valueLabel 'SoldToPartyName'
SoldToParty: string
```

This is what the generator writes for the `SoldToParty` of a sales order whose value list reads `CustomerSet`, takes the order's country as an input, returns the customer's name, and shows four columns:

- [`@ui.valueHelp Customer, 'CustomerId', …`](./annotations#ui-valuehelp): the picker lists customers, and a pick stores the row's `CustomerId` in `SoldToParty`. In a form, the condition lists only the customers of the order's `Country`.
- [`@ui.valueHelp.fill 'SoldToPartyName', 'CustomerName'`](./annotations#ui-valuehelp-fill): a pick also writes the picked customer's `CustomerName` into the order's `SoldToPartyName`. The first argument is the field of this model that gets written, the second the field of the picked row.
- [`@ui.valueHelp.column`](./annotations#ui-valuehelp-column): the columns of the picker dialog, in order.
- [`@ui.valueLabel 'SoldToPartyName'`](./annotations#ui-valuelabel): table cells and read-only fields show the name with the code.
- [`@meta.label`](./annotations#meta-label): the field's label, from the service.

::: info Standard Atscript UI annotations
These are Atscript UI's own value-help annotations, not an OData extension: a model you write by hand for Atscript DB uses exactly the same ones, and its screens behave the same. See [A pick fills other fields](https://ui.atscript.dev/forms/reference-bindings#a-pick-fills-other-fields-ui-valuehelp-fill) in the Atscript UI guide.
:::

## From value list to annotations

The generator reads `Common.ValueList` (v4, and the v2 `Annotations` blocks inside the `$metadata`) and the v2 `sap:value-list` attribute. A property with several lists gets the unqualified one, else the first.

| In the value list                                                               | In the generated type                                                                                                                                                                       |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CollectionPath`, and the `Out` / `InOut` parameter of the property itself      | [`@ui.valueHelp <EntitySet type>, '<ValueListProperty>'`](./annotations#ui-valuehelp)                                                                                                       |
| `In` / `InOut` of another property                                              | a condition `<ValueListProperty> = <Host>.<LocalDataProperty>` in the binding's filter                                                                                                      |
| `Constant`                                                                      | a condition `<ValueListProperty> = <literal>` in the binding's filter                                                                                                                       |
| `Out` / `InOut` of another property                                             | [`@ui.valueHelp.fill '<LocalDataProperty>', '<ValueListProperty>'`](./annotations#ui-valuehelp-fill)                                                                                        |
| the text of the picked field, when the list returns it                          | [`@ui.valueHelp.fill '<the property's text>', '<that text>'`](./annotations#ui-valuehelp-fill)                                                                                              |
| the properties the list names (not `Constant`)                                  | [`@ui.valueHelp.column '<ValueListProperty>'`](./annotations#ui-valuehelp-column), in order; none when it names only the bound one                                                          |
| `ValueListWithFixedValues`, `sap:value-list="fixed-values"`                     | [`@ui.type 'select'`](./annotations#ui-type)                                                                                                                                                |
| `Common.Text`, `sap:text`, with `UI.TextArrangement`                            | [`@ui.valueLabel '<text property>'`](./annotations#ui-valuelabel) (see [Texts next to codes](#texts-next-to-codes))                                                                         |
| the same, through the code's navigation to the list's type (`to_Customer/Name`) | [`@ui.dict.label`](./annotations#ui-dict-label) on that field, or [`@ui.valueHelp.label`](./annotations#ui-valuehelp-label) (see [Texts through a navigation](#texts-through-a-navigation)) |
| the text of the list entity set's single key                                    | [`@ui.dict.label`](./annotations#ui-dict-label) on that text, with the key's arrangement (see [Dictionary labels](#dictionary-labels))                                                      |

The list's entity set must be part of the generated model: a list over a set you left out with `entitySets` binds nothing. The binding names the set's interface (`Customer`); the host resolves it to a URL.

### Narrowing by the form's values

An `In` parameter becomes a condition on a field of the host interface: `Country = Order.Country` narrows the customers to the order's country. Atscript UI reads the host field by name in every form the binding reaches, and only in forms: a table's filter bar lists every value.

::: tip See it live
Open [coffee 17](https://browser.demo.odata.atscript.dev/coffees/17) in the browser app: the Region picker lists only the regions of its Origin. Code: [`src/generated/roastery.as`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/generated/roastery.as).
:::

### Filling other fields

A pick writes the list's `Out` and `InOut` parameters into the form, one `@ui.valueHelp.fill '<field of this model>', '<field of the picked row>'` each. SAP® services often give a property the same name on both sides of the parameter, so generated models commonly read `@ui.valueHelp.fill 'CustomerName', 'CustomerName'`: the picked customer's `CustomerName` is written into the order's own `CustomerName`. A text the service computes (a read-only field) is filled too, so the form shows the name at once, before the save. Clearing the field clears only the fill targets that still hold its last pick.

A property the service computes carries no length or format constraint (`@expect.*`) in the generated type: a picked text longer than the declared `MaxLength` does not block the save.

::: tip See it live
Open a [new order](https://browser.demo.odata.atscript.dev/orders/new) in the browser app and pick a Café: the Ship-to country and city follow. Code: [`src/generated/roastery.as`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/generated/roastery.as).
:::

### Columns

The properties the list names become the picker's columns, in the list's order. A list over a composite key that names the other key members as columns shows them next to each row, so rows with the same code tell apart.

### Fixed values

A list flagged as fixed values becomes `@ui.type 'select'`: a dropdown in forms that loads the list once, and a checklist in the filter bar. A dropdown commits a value, not a row, and shows no columns: where the rest of a composite key is pinned only by a host field or told apart only by columns, the generator keeps the search picker instead.

## Texts next to codes

`Common.Text` (v4) or `sap:text` (v2) names the property that holds a code's text. With a string property next to the code, the code gets `@ui.valueLabel`, and Atscript UI shows the text with the code in table cells and read-only fields:

| `UI.TextArrangement`  | Generated                                  | Shown as    |
| --------------------- | ------------------------------------------ | ----------- |
| `TextFirst` (default) | `@ui.valueLabel 'CustomerName'`            | text (code) |
| `TextLast`            | `@ui.valueLabel 'CustomerName', 'keyText'` | code (text) |
| `TextOnly`            | `@ui.valueLabel 'CustomerName', 'text'`    | text        |
| `TextSeparate`        | nothing                                    | the code    |

On a code with a value help, `@ui.valueLabel` is written only when a pick fills the text: otherwise the text would go stale after a pick. A code the service computes ([`@meta.readonly`](./annotations#meta-readonly)) gets it either way: it is in no form, so it is never picked. A code bound to a set whose key has a text still shows that text, as its [dictionary label](#dictionary-labels).

::: tip See it live
The Status filter on [Orders](https://browser.demo.odata.atscript.dev/orders) in the browser app is a checklist of the service's statuses, each with its text. Code: [`src/generated/roastery.as`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/generated/roastery.as).
:::

### Texts through a navigation

SAP CAP writes the text of a foreign key through its association (`author_ID @Common.Text: author.name`, `Path="author/name"` in the `$metadata`), and SAP Gateway services often through a navigation (`sap:text="to_Supplier/SupplierName"`). Such a text belongs to the row the code names: its dictionary row. When the code is bound to the navigation's target by its single key, through its value help or else its foreign key (the binding Atscript UI takes), and over the entity set the navigation leads to, the text becomes the target's dictionary label, [`@ui.dict.label`](./annotations#ui-dict-label):

```atscript
@db.table 'Categories'        // the entity set
export interface Category {
    @meta.id                  // the key
    ID: number.int.int32

    @ui.dict.label            // names every category code
    name?: string
}

@db.table 'Items'
export interface Item {
    // …
    @db.rel.FK                // holds a Category's key
    category_ID?: Category.ID // shows `Laptops (2)`
}
```

- **The target has no `@ui.dict.label` yet**: its field gets one, with the arrangement (`TextLast` → `'keyText'`, `TextOnly` → `'text'`). The first text that names a type labels it, in the order of the `$metadata`.
- **The target's label is another field**, or the same field with another arrangement: the code gets [`@ui.valueHelp.label '<field>'`](./annotations#ui-valuehelp-label), with the arrangement where it differs from the dictionary's (`'textKey'` for the default).
- **`TextSeparate`**: nothing, as for a text next to the code.

Listed in the trailer instead: a text two navigations away (`to_Supplier/to_Plant/Name`), one through a to-many navigation, one of a code bound to another type than the navigation's target (a value help over a `…VH` set next to a navigation to the master data) or to another entity set of it, of a code that is not the target's single key, of a code bound to nothing, and one that needs `@ui.valueHelp.label` on a code that is a key of its own type, which would pass to every foreign key that references the key.

## Dictionary labels

An entity type whose single key has a text (`Common.Text`, `sap:text`) in a string property of the same type gets `@ui.dict.label` on that text, with the key's arrangement: `TextLast` → `'keyText'`, `TextOnly` → `'text'`, else the default `textKey`. Every code bound to the set, by a foreign key or a value help, shows with it: in table cells, array chips, the export, filter chips and read-only fields, as `Brisk Hammer (17)`. The pickers list the rows by it too: `Brisk Hammer`, not the first string property (`SKU-0001`). A code's own `@ui.valueLabel` (a text its row holds) still wins where the row is at hand. See Atscript UI's [A code with its text](https://ui.atscript.dev/forms/reference-texts#a-code-with-its-text-ui-dict-label).

The set's own table names the rows an action runs on by the label too, in the action dialog's chips and a confirm's `$1`, with the same arrangement as a cell: by default the label, then the row's key. The Restock dialog of the [SAP CAP example](/from-cap/browser-app#the-restock-action) shows `Persuasion (b7e2d4a0-5c1f-4e8b-8a10-000000000003)`; `@ui.dict.label 'text'` on its `title` would show the title alone. A row that isn't loaded, or whose label is empty, shows its key.

A single key without such a text gets a label only from a [navigation text](#texts-through-a-navigation) that names the type; a composite key gets none. Without one, the codes show alone, and the pickers fall back to the first string property that is not a key. No [`@ui.dict.descr`](./annotations#ui-dict-descr) is generated.

Atscript UI reads the texts of a page's codes with one read per dictionary and 50 codes: the codes `$in`, under the binding's filter, with the key and the label, and a `$limit` of twice the codes. Both hosts send it as `$top` and follow the service's paging up to it. A read whose URL would be longer than 4,096 characters goes out as a `$batch` of its one request (see [Batching](./batching)): 50 UUID codes usually stay below that, 100 do not.

## What is not bound

Each of these leaves the property without a value help (or without that part of it) and is listed at the end of the `.as` file:

- a list whose entity set is in another service (`CollectionRoot`), or whose mapping is in an OData v2 annotation document outside the `$metadata`;
- the lists after the first of a property;
- a list that does not name the property in an `Out` or `InOut` parameter;
- a list that would show a value more than once: the property is not the list's whole key, and another key member is neither pinned (by a constant, or a host field the pick writes back) nor named as a column;
- a parameter whose local property is not a single primitive property next to the bound one (a path such as `to_Header/Country`), or of another type than the list property, and a constant that does not read as a value of the list property's type.

A missing value help is never an error. Where you need one the generator cannot write, add `@ui.valueHelp` in an `annotate` block of your own (see [Enrich the generated types](./generating-models#enrich-the-generated-types)).

## Value-help services

On RAP v4 services of SAP S/4HANA® a property names its value list by reference: `Common.ValueListReferences` holds the URL of the `$metadata` of a separate value-help service, relative to the service's own, such as

```
../../../../srvd_f4/sap/zdemo_customer_vh/0001;ps='srvd-zdemo_vh_orders-0001';va='…customerid'/$metadata
```

### At build time

`atscript-odata fetch` reads the document of each property's first reference and saves it next to the metadata with a manifest:

```
src/odata/sales.xml
src/odata/sales.value-helps.json
src/odata/sales.value-helps/zdemo_customer_vh.customerid.xml
src/odata/sales.value-helps/zdemo_country_vh.country.xml
…
```

The plugin reads the manifest beside a service's `metadata` file by itself. Documents saved some other way are named by reference, exactly as the `$metadata` writes it, in the `valueHelps` option; an entry there wins over the manifest's:

```ts
odataPlugin({
  services: [
    {
      name: "sales",
      metadata: "odata/sales.xml",
      valueHelps: {
        "../../../../srvd_f4/sap/zdemo_country_vh/0001;ps='…';va='…country'/$metadata":
          "odata/vh/country.xml",
      },
    },
  ],
});
```

A property then gets the value help of its first reference's document, by the same rules as a list in the service's own `$metadata`. Each value-help entity set a binding targets becomes an interface of the same `.as` file, marked with its service by [`@odata.valueHelpService`](./annotations#odata-valuehelpservice): the hosts read it at that service's root. Its [`@db.table`](./annotations#db-table) is the set, and [`@db.space`](./annotations#db-space) the name of the service that refers to it:

```atscript
@db.table 'ZDEMO_CUSTOMER_VH'
@db.space 'sales'
@odata.valueHelpService '../../../../srvd_f4/sap/zdemo_customer_vh/0001'
@meta.label 'Customers'
export interface ZDEMO_CUSTOMER_VHType {
    @meta.id                      // the key
    @meta.label 'Customer'        // its label
    @expect.maxLength 10          // and MaxLength
    Customer: string
    // …
}
```

Properties whose references lead to one value-help service share its interface. Only the sets a binding targets are emitted. Until a reference has a document, the trailer lists it with the reference to copy.

The model module holds the value-help services and their roots, and the digest of each document. **Hand the model module to the host**: a model parsed from the `$metadata` alone has no value-help services.

### At runtime

The hosts read the value-help documents the build recorded on every connect, together with the `$metadata`, in the same language and with the same options and credentials (see [Live Metadata](./live-metadata#connecting)). A document that changed, or one the build could not read that reads now, takes the slow path. A document that fails for a passing reason (no answer, `408`, `429`, `5xx`) is read once more; if it fails again, the saved one is used as unchanged. Any other document that cannot be read leaves its properties without a value help; it fails nothing. On a RAP service that is one read per document on every connect.

## Where the picker reads from

A binding names an interface; the host gives that interface a URL ([`db.http.path`](./annotations#db-http-path)), and Atscript UI reads the picker's rows there.

- **Browser client.** Connecting a service gives every entity set type of it its URL, value-help service sets included (`/odata/sales/<encoded value-help service>/<EntitySet>`, which reads the set at the value-help service's root with the session of the service). Nothing to declare. See [Browser Client](./browser-client).
- **Moost server.** Moost DB gives a type the URL of the one [controller](./atscript-primer#moost) that serves it. **A value help appears when its target entity set has a controller**. `valueHelpControllers(space, { prefix, base, own })` declares them from the live types after `space.connect()`: every value-help service set, or with `own` every target of the types your controllers serve, value-help sets only the live service has included. A target nobody serves gets no URL, and the field gets no picker, without a warning. See [Value-help controllers](./value-help-controllers).

Foreign keys work the same way: a property with [`@db.rel.FK`](./annotations#db-rel-fk) (see [Relations](./relations)) gets Atscript UI's foreign-key picker over the target set, served by the same URL.

What the user types goes to the service's `$search` where the set is searchable. On any other set Atscript UI looks for rows whose label, description or text key begins with it; a numeric key has to be typed completely.

## Your own models next to OData sets

A model of your own (an Atscript DB table of your database, a form type) binds a value help with the same annotations, to an OData type or the other way round:

```atscript
// src/models/delivery.as
import { Customer } from '../odata/sales'  // generated

@db.table 'deliveries'          // a table of your own
export interface Delivery {
    @meta.id
    id: number

    @ui.valueHelp Customer, 'CustomerId'   // pick a customer
    @ui.valueHelp.fill 'customerName', 'CustomerName'
    customerId: string

    customerName?: string       // filled by the pick
}
```

The picker needs its target's URL, from the host that serves the target:

- **Moost server**: the easier setup for mixing. Your own controllers and the OData controllers run in one application, and Moost DB gives every type it serves its URL, in both directions: `Delivery` picks from `CustomerSet`'s controller, an OData type from your table's.
- **Browser client**: the factory gives the OData types their URLs. For an OData type that binds one of your tables, give that table a literal URL, [`@db.http.path '/api/warehouses'`](./annotations#db-http-path) on `Warehouse`, since nothing in the browser serves it. The other direction needs a server: your own server's `/meta` knows no URL for an OData type, so a binding from your table to an OData set gets no picker in the browser.

## DOs and DON'Ts

- Serve every entity set a value help targets (server: `valueHelpControllers`; the browser factory registers them) — don't expect a picker over a set nobody serves.
- Hand the generated model module to the host — don't parse the `$metadata` alone when the service uses value-help services.
- Keep the value-help folder and manifest next to the metadata file, and commit them — don't rename the saved documents by hand.
- Check the trailer for value lists that were not bound — don't assume the second list of a property is used.
- Let the read role of a value help's set read its key and label field — don't expect texts for codes the user cannot look up.
- Add a missing value help with an `annotate` block — don't edit the generated file.

## See also

- [Atscript UI: references and value help](https://ui.atscript.dev/forms/references): how the picker, fills and columns behave.
- [Generating Models](./generating-models): the plugin options and the trailer.
- [`mergeValueHelps`](/api/odata-building-blocks#mergevaluehelps), [`valueHelpReferences`](/api/odata-building-blocks#valuehelpreferences): the same merge for a model of your own.
