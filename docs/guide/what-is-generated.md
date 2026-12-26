---
outline: deep
---

# What Is Generated

A reference of what the OData plugin writes for a service named `sales`, next to the saved `$metadata`:

| File                       | Holds                                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `sales.as`                 | The types: an interface per entity set, with what the service declares as annotations                                                       |
| `sales.model.gen.ts`       | What the app needs to call the service, and `ops`, the handles of its operations                                                            |
| `sales.controllers.gen.ts` | With the option `controllers`: base classes for a Moost server ([Operations on a Moost Server](./operations-server#the-controllers-module)) |

How to generate them: [Generating Models](./generating-models).

## The `.as` file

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

Complex types become named interfaces, enumerations unions of string literals. An entity type served by several entity sets is emitted once as a plain interface, with one `@db.table` interface per set that extends it.

### Annotations from the `$metadata` {#annotations}

Each annotation links to its entry in [Annotations at a Glance](./annotations):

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
| never set on create (an OData v2 `sap:creatable="false"` alone)                                                                                                                                                            | [`@db.writable.update`](./annotations#db-writable-update): a create form shows it read-only and never sends it; a scalar that is never null also [`@db.default.store`](./maintained-fields)                                       |
| field control `Mandatory` (`Common.FieldControl`, SAP CAP's `@mandatory`)                                                                                                                                                  | a required property, without `?`; a text also [`@meta.required`](./annotations#meta-required), which refuses an empty one                                                                                                         |
| field control `ReadOnly` on a property that is no key                                                                                                                                                                      | as a computed property (SAP CAP ignores the value on input); a key stays writable                                                                                                                                                 |
| `Validation.Minimum`, `Validation.Maximum` of a number (SAP CAP's `@assert.range`)                                                                                                                                         | [`@expect.min`](./annotations#expect-min), [`@expect.max`](./annotations#expect-max) (exclusive: [`@expect.exclusiveMin`](./annotations#expect-exclusivemin), [`.exclusiveMax`](./annotations#expect-exclusivemax))               |
| a GUID the service fills in when left out (`Core.ComputedDefaultValue`)                                                                                                                                                    | [`@db.default.uuid`](./annotations#db-default-uuid)                                                                                                                                                                               |
| default value (`DefaultValue`)                                                                                                                                                                                             | [`@meta.default`](./annotations#meta-default): a new entity's form starts at it (not for a v2 `DateTime`)                                                                                                                         |
| upper case only                                                                                                                                                                                                            | [`@normalize.uppercase`](./annotations#normalize-uppercase) on a text; nothing on any other value                                                                                                                                 |
| digit sequence (`sap:display-format="NonNegative"`, `Common.IsDigitSequence`)                                                                                                                                              | [`@expect.pattern '^\d*$'`](./annotations#expect-pattern) on a text that is not computed: digits, or `""`, which services send for an unfilled one                                                                                |
| hidden (also field control `Hidden` or `Inapplicable`)                                                                                                                                                                     | [`@ui.table.exclude`](./annotations#ui-table-exclude) and [`@ui.form.hidden`](./annotations#ui-form-hidden)                                                                                                                       |
| label of an enumeration's member                                                                                                                                                                                           | [`@ui.literalLabel 'Member', 'Label'`](./annotations#ui-literal-label): forms, tables and filters show the label                                                                                                                  |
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

`@db.writable.create` and `.update` go on a property of an entity type: a scalar, a foreign key, a complex value or a collection. Never on a key nor on a computed property, and not on a complex type's member. What a write does with them: [What the Service Maintains](./maintained-fields).

Which fields can be sorted and filtered, which writes a set allows, whether it can count, search or aggregate is not in the types. It is in the model module, and reaches `/meta` from there.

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
| `DateTime` (v2) with a date-only format     | `string.day`                                    | a [day](#days), read in UTC                                                   |
| `DateTime` (v2), otherwise                  | `number.timestamp`                              | epoch milliseconds; the value has no time zone                                |
| `DateTimeOffset`                            | `string.isoDate`                                | a [moment](#days), with its time zone                                         |
| `Date` (v4)                                 | `string.day`                                    | a [day](#days)                                                                |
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

### Days and moments {#days}

An order date is a day: December 31 is December 31 in Berlin and in New York. The time of the last change is a moment: one instant, which clocks around the world show differently. OData has a type for each, and so does Atscript:

|                                 | A day: `string.day`                                                                         | A moment: `string.isoDate`                                           |
| ------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Comes from                      | `Edm.Date`; in OData v2 an `Edm.DateTime` with `sap:display-format="Date"`                  | `Edm.DateTimeOffset`                                                 |
| Value in your rows              | `"2026-12-31"`, on v2 and v4 alike                                                          | `"2026-12-31T09:30:00Z"` or `"…+01:00"`                              |
| Time zone                       | none: tables and forms show the same day to everybody                                       | part of the value: tables and forms show it in the user's time zone  |
| Checked by forms and each write | four digits, two and two, and the day must exist: `2026-02-31` and `31.12.2026` are refused | a date, a time and a time zone must be there: a day alone is refused |
| Filter for February             | `{ OrderDate: { $gte: "2026-02-01", $lt: "2026-03-01" } }`                                  | the same with two moments, such as `"2026-02-01T00:00:00+01:00"`     |

- **In TypeScript both are a `string`.** The compiler takes any text; the check runs with your data.
- **A refused day never reaches your service.** The form shows "Expected a real day such as 2026-12-31." at the field. A write from your code is refused with the same text and the code `DAY`, in the browser and on a Moost server, which answers `400`. In a filter the code is `INVALID_VALUE`.
- **A moment with such a day**, `2026-02-31T09:30:00Z`, passes the form. It is refused when the request is written, with `INVALID_VALUE`, and does not reach your service either.
- **Don't pass a day through JavaScript's `Date`.** `new Date("2026-12-31")` is midnight in UTC, so in New York it is still December 30. As texts, days compare and sort correctly.
- **An OData v2 `Edm.DateTime` without the date-only format** is neither: it has a time, but no time zone. It becomes a `number.timestamp`, milliseconds counted as if it were UTC.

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
// - demo.shop.v1.Customer: media stream (media entities are emitted as plain entities; the stream is not exposed)
// - Me: singleton (singletons are not emitted)
```

What you typically find there:

- **Value lists the generator does not bind**: the lists after the first of a property, lists in another service (`CollectionRoot`), lists whose mapping is in a separate OData v2 annotation document, lists that would repeat a value. See [Value Helps](./value-helps#what-is-not-bound).
- **Properties without an Atscript type**: streams, geography and geometry, `Edm.Untyped`.
- **Navigations without exactly one target table**: to a type no entity set serves (a contained one, for example).
- **Names every JavaScript object has already** (`constructor`, `toString`, `valueOf`, …): a property, navigation or optional parameter named so is left out. A key property of such a name leaves out the entity set, a required parameter the operation.
- **Singletons and media streams**, which are not emitted.
- **Operations left out**: one whose types fall outside the selected entity sets, one the engine cannot call (a structured OData v2 parameter, a structured v4 function parameter, overloads bound alike), an availability path no row can be checked by.
- **Texts the generator cannot place**: a text two navigations away or through a to-many navigation, the text of a row that is not the code's dictionary (see [Texts through a navigation](./value-helps#texts-through-a-navigation)), a text next to a code whose value help does not fill it.
- **Bounds Atscript does not check**: `@expect.min` and `@expect.max` check numbers, so a bound of a `decimal`, a `long`, a date or an enum is listed, and so is one no JS number holds (`1e400`, `INF`). The constraints of a collection's items (bounds, a maximum length) are listed too. A computed property takes no bounds and is never required: the service fills it.
- **A parameter's field control other than `Mandatory` or `Optional`**, which an operation's form does not take.
- **A complex type's member set on create only or never on create**: Atscript DB takes [`@db.writable.*`](./annotations#db-writable-create) on a top-level field of a table only. The hosts still leave the member out of the writes that may not set it.

The layout annotations are not read, so they are not listed either: `UI.LineItem`, `UI.SelectionFields`, `UI.Facets` and `UI.FieldGroup` (only their `UI.DataFieldForAction` records are read, for an operation's label and grouping). Neither is a dynamic field control (a path; every OData v2 `sap:field-control` is one), which another property decides per entity. Your screens decide the layout.

A service without `language` gets one more line, a note that the hosts read the live `$metadata` in whatever language the service picks. Each line is either something you can live with, or a hint for an [`annotate` block](./generating-models#enrich-the-generated-types) of your own.

## The model module

```ts
// src/odata/sales.model.gen.ts (generated)
import type { ServiceModel } from "@atscript/odata";

export const model: ServiceModel = JSON.parse('{"version":"v2", …}');
export default model;
```

It holds what the runtime layers work from: entity sets and their capabilities, keys, navigations, value lists, value-help services, operations. Its `model.build` records what the plugin built from: the service name, `entitySets`, `language` and a digest of each saved document. The hosts compare the live documents with it; you never write it. Hand it to a host together with the whole generated `.as` module, `{ baseUrl, model, types: sales }`, in a [browser registration](./browser-client) or a [space](./server).

When the live `$metadata` is the saved one, the app parses nothing at runtime. The module holds no raw vocabulary annotations, only the facts the layers read out of them.
