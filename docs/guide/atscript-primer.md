---
outline: deep
---

# Core Concepts

You know OData: `$metadata`, entity sets, vocabulary terms like `Common.Label`, maybe SAP® Gateway, SAP CAP or SAP Fiori® elements. Atscript OData builds on two tools you may not have met: Atscript for the models, and Moost for a server of your own when you want one. This page explains just enough of both to read the rest of these docs, and the [words](#words) they use.

## Atscript: models in `.as` files {#atscript}

[Atscript](https://atscript.dev/packages/typescript/what) is a small language for data models. A `.as` file holds interfaces, written much like TypeScript's:

```atscript
@meta.label 'Sales Order'       // annotates the interface
export interface Order {
    @meta.id                    // these two annotate OrderId
    @meta.label 'Order'
    OrderId: string

    NetAmount?: decimal         // `?`: may be left out
    Items?: OrderItem[]         // a list of OrderItem rows
}
```

- **An `interface`** lists fields and their types. Next to `string`, `number` and `boolean`, Atscript has more precise types, such as `decimal` (exact, held as a string), `number.int.int32`, `string.uuid` and `string.day` ([a day](./what-is-generated#days) such as `2026-12-31`). [Edm types](./what-is-generated#edm-types) shows which Edm type becomes which.
- **An annotation** (`@family.name value`) gives the field or interface below it a meaning. It plays the part of an OData vocabulary term (`Common.Label` becomes [`@meta.label`](./annotations#meta-label)), but it sits right on the field it describes.
- **The compiler** turns a `.as` file into TypeScript types (a `.as.d.ts` file, which `asc -f dts` writes) and a JavaScript module that keeps the annotations at runtime and validates data against them. In a Vite app, `unplugin-atscript` compiles them as you go. Your code imports a `.as` file like any module: `import { Order } from "./odata/sales.as"`.
- **Plugins** in `atscript.config.ts` declare the annotations a project can use, so a misspelled one is a build error, right in your editor.

## How Atscript OData uses it {#how-atscript-odata-uses-it}

The build plugin of Atscript OData reads your saved `$metadata` and writes a `.as` file: an interface per entity set, with what the service declares turned into annotations (labels, lengths, keys, value lists, navigations). [What Is Generated](./what-is-generated#the-as-file) has the full mapping.

That file is rewritten on every build, so don't edit it. Your own hints go into **`annotate` blocks** in a `.as` file of yours:

```atscript
// src/odata/sales-ui.as: yours
import { Order } from './sales'  // the generated file

annotate Order {
    @ui.table.width '12ch'       // a 12-character column
    @ui.form.hidden              // kept out of forms
    CustomerName                 // the field both apply to
}
```

- **`annotate Order { … }`** adds annotations to the generated `Order` itself. Each entry names a field, with its annotations above it. Every table, form and server sees them, and a regeneration keeps them: they live in your file.
- **Load the file once at startup** (`import "./odata/sales-ui.as"` in `main.ts`), before the first table or form uses `Order`.
- **`export annotate Order { … }`** does the same and also exports `Order` from your file. Your other `.as` files then import `Order` from there (`import { Order } from './sales-ui'`), and the import itself loads your hints. Without it, such a file would import the bare type from the generated file, and the compiler warns that its build may miss your block.
- **`annotate Order as OrderForm { … }`** makes a copy for one screen and leaves `Order` as it is.

More in [Enrich the generated types](./generating-models#enrich-the-generated-types) and Atscript's [annotate blocks](https://atscript.dev/packages/typescript/ad-hoc-annotations).

## Words these docs use {#words}

- **Host**: the program that talks OData to your service. It is either the page in the browser ([Browser Client](./browser-client)) or a server of yours ([Moost Server](./server)).
- **Service name**: the name you give a service in `atscript.config.ts`, such as `sales`. It is written into every generated type as [`@db.space`](./annotations#db-space). In the browser it is also a part of the address of each entity set, such as `/odata/sales/OrderSet`.
- **Model module**: the generated file `sales.model.gen.ts`. It holds what a host needs to know about the service at runtime.
- **Connect**: at start, the host reads the `$metadata` of the running service and updates the generated types to it. So your code is typed by the saved file, and the app runs on the live one ([Live Metadata](./live-metadata)).
- **Value help**: a list to pick a value from, such as the customers for the field "Customer" ([Value Helps](./value-helps)).
- **Version token**: the field `__etag` of a row. The service changes it with every save, so a save can tell that somebody else was faster ([Version tokens](./version-tokens)).
- **`/meta`**: the description of an entity set that Atscript UI reads: its fields, and what can be sorted, filtered and written.
- **SAP service**: one whose `$metadata` came from SAP Gateway or RAP. It gets the `sap` dialect by itself; SAP CAP and every other service get `standard` ([Dialects and Vendors](./dialects)).
- **Refused before any request**: what OData or your service cannot do is refused with a clear error, and nothing is sent. Where `/meta` can say it, Atscript UI does not offer it either.

The examples use an invented SAP Gateway service, `ZDEMO_ORDERS_SRV`, with the entity sets `OrderSet`, `OrderItemSet` and `CustomerSet`. Their generated types are `Order`, `OrderItem` and `Customer` in `src/odata/sales.as`. Examples with coffees and cafés use the public service of the [demo apps](/demo/).

## The annotation families {#families}

The first word of an annotation says which library reads it:

| Family         | Says                                                                                    | Read by                                                           |
| -------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `@meta.*`      | what a field means: label, description, key, required, read-only, default               | every library                                                     |
| `@expect.*`    | validation rules                                                                        | Atscript's validator: in forms, before a write, on a Moost server |
| `@normalize.*` | how input is cleaned up before it is checked                                            | Atscript UI forms, the Moost validation pipe, Atscript DB writes  |
| `@ui.*`        | how tables and forms show it: columns, inputs, value helps, your own components         | Atscript UI                                                       |
| `@db.*`        | how data is read and written: the entity set, keys, relations, write rules, the version | Atscript DB, which Atscript OData maps your service onto          |
| `@odata.*`     | OData facts that have no counterpart in the other families                              | Atscript OData                                                    |

Every annotation these docs use is explained in [Annotations at a Glance](./annotations).

## Moost: a server of your own {#moost}

[Moost](https://moost.org) is a TypeScript server framework built on classes and decorators, a bit like NestJS without the modules. In the **Moost server** setup, your app has its own server: the page calls it, and it talks OData to your SAP system with a technical user. The browser client needs no server: [Choose Your Path](./choose-your-path) compares the two.

```ts
// serve the entity set of sales.Order at /api/sales/OrderSet
@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends ODataTableController<typeof sales.Order> {}
```

- **A controller** is a class whose decorators tell Moost what it serves. `@TableController` comes from Moost DB, the HTTP side of Atscript DB: it serves one table as REST endpoints (`/query`, `/pages`, `/one`, `/meta` and the writes), which Atscript UI calls. `ODataTableController` is the base class Atscript OData adds, so that table is your entity set.
- **A space** (`DbSpace`) is Atscript DB's set of tables over one data source. `createODataSpace()` makes one over your service, a table per entity set, and `provideDbSpace(space, "sales")` registers it under the name the generated types carry in [`@db.space 'sales'`](./annotations#db-space). That's how `@TableController(sales.Order, …)` finds its table.

More in [Moost Server](./server), and in Moost's own [What is Moost?](https://moost.org/moost/what)

## Atscript DB and Atscript UI {#db-and-ui}

- **[Atscript DB](https://db.atscript.dev/guide/)** turns `.as` models into tables on PostgreSQL, MySQL, SQLite or MongoDB, behind one API. Atscript OData plugs in as one more adapter, so your entity sets behave like its tables.
- **[Atscript UI](https://ui.atscript.dev/guide/)** draws tables, forms and value-help pickers from a model's annotations, in Vue or React, over any Atscript DB backend, your OData service included.

## Where to read more {#read-more}

- [atscript.dev](https://atscript.dev/packages/typescript/quick-start): the language, annotations, `annotate`, the compiler.
- [moost.org](https://moost.org/moost/what): controllers, decorators, dependency injection.
- [db.atscript.dev](https://db.atscript.dev/guide/): tables, relations, views, the REST controllers.
- [ui.atscript.dev](https://ui.atscript.dev/guide/the-as-file): tables, forms, value helps, custom cells.
