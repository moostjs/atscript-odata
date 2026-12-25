---
outline: deep
---

# Computed Columns

You add a column the service does not have, such as the kilograms of a coffee sold. The model declares it, and a function of yours fills it after each read, in the browser or on your Moost server. Tables and forms then show it like any other column.

The column is a [host-computed field](https://db.atscript.dev/views/host-computed) of an Atscript DB view, an interface that reads another table's rows:

```atscript
// src/model/coffee-row.as
// roastery.ui.as exports the generated Coffee with the app's own hints
import { Coffee } from './roastery.ui'

@db.view 'CoffeeRows'
@db.view.for Coffee
@db.view.writable
@db.space 'roastery'
export interface CoffeeRow extends Coffee {
    @meta.label 'Sold'
    @db.unit 'kg'
    @ui.table.width '11ch'
    @db.compute.host 'ID'
    soldKg?: number.int
}
```

- [`@db.view 'CoffeeRows'`](./annotations#db-view) and [`@db.view.for Coffee`](./annotations#db-view-for): a view named CoffeeRows that reads the Coffees entity set.
- [`@db.view.writable`](./annotations#db-view-writable): writes go to Coffees, which is why the view `extends Coffee`.
- [`@db.space 'roastery'`](./annotations#db-space): the service the view belongs to. A view doesn't take it over from the type it extends.
- [`@db.compute.host 'ID'`](./annotations#db-compute-host): Sold is not in the service. Your function fills it, and the read selects each row's `ID` for it.
- [`@db.unit 'kg'`](./annotations#db-unit), [`@meta.label`](./annotations#meta-label) and [`@ui.table.width`](./annotations#ui-table-width): the column is headed Sold, shows kg after the number and starts 11 characters wide.

## Fill it in the browser {#in-the-browser}

Register the function with `odata.computeHost`, right after the factory: until then every call of the view fails.

```ts
// src/odata.ts, after the factory
import * as roastery from "./generated/roastery.as";
import { CoffeeRow } from "./model/coffee-row.as";

odata.computeHost(CoffeeRow, async (rows, ctx) => {
  if (!ctx.fields.has("soldKg") || rows.length === 0) return;
  const sold = await odata.client(roastery.OrderItem).aggregate({
    filter: {
      coffee_ID: { $in: rows.map((row) => row.ID!) },
      order: { $some: { status_code: { $ne: "X" } } },
    },
    controls: {
      $groupBy: ["coffee_ID"],
      $select: ["coffee_ID", { $fn: "sum", $field: "quantityKg", $as: "kg" }],
    },
  });
  const kg = new Map(sold.map((group) => [group.coffee_ID, group.kg]));
  for (const row of rows) row.soldKg = kg.get(row.ID!) ?? 0;
});

const url = odata.urlOf(CoffeeRow); // "/odata/roastery/CoffeeRows", for <AsTableRoot :url="url">
```

The filter and `controls` are Atscript DB's [query syntax](https://db.atscript.dev/http/query-syntax): `$in` matches any of the listed values, `$some` keeps the items whose order matches, here one not cancelled (`$ne: "X"`), and `$groupBy` with a `sum` adds up the kilograms per coffee ([Aggregation](./aggregation)).

The view's client reads Coffees, fills the column and writes back to Coffees. Your function runs as the signed-in user, in a second round trip after the page read. What it throws is the read's error: a user who may not read OrderItems gets no Coffees at all. To show an empty column instead, catch inside the function.

## Fill it on a Moost server {#on-a-moost-server}

A controller binds the view and implements [`computeHost`](https://db.atscript.dev/http/customization#computehost), with the same body:

```ts
import { TableController, type TDbComputeHostContext } from "@atscript/moost-db";
import { CoffeeRow } from "../model/coffee-row.as";

@TableController(CoffeeRow, "api/roastery/CoffeeRows")
export class CoffeesController extends CoffeesBase {
  protected override async computeHost(
    rows: Partial<CoffeeRow>[],
    ctx: TDbComputeHostContext<CoffeeRow>,
  ) {
    if (!ctx.fields.has("soldKg") || rows.length === 0) return;
    const sold = await space.getTable(roastery.OrderItem).aggregate({
      filter: {
        coffee_ID: { $in: rows.map((row) => row.ID!) },
        order: { $some: { status_code: { $ne: "X" } } },
      },
      controls: {
        $groupBy: ["coffee_ID"],
        $select: ["coffee_ID", { $fn: "sum", $field: "quantityKg", $as: "kg" }],
      },
    });
    const kg = new Map(sold.map((group) => [group.coffee_ID, group.kg]));
    for (const row of rows) row.soldKg = kg.get(row.ID!) ?? 0;
  }
}
```

- **The base** is the generated one of the entity set, or `ODataTableController<typeof roastery.Coffee>`. Its checks and its [db actions](./operations) work on the view's rows. A read-only view takes `@ReadableController(View)` over `ODataReadableController`.
- **Without `computeHost`** a controller of a view with such fields fails to start.
- **The view gets the set's route.** In [`valueHelpControllers`](./value-help-controllers)' `own`, this controller counts as one of Coffees: a picker of Coffees opens CoffeeRows, and a page reads Coffees through the view's client.
- **In a script**, `space.getView(CoffeeRow)` reads the view. Get it after `await space.connect()`, or it keeps the saved structure.

It runs with the server's credentials, not the user's.

::: tip See it live
Sold on Coffees, in the [browser app](https://browser.demo.odata.atscript.dev/coffees) and in the [Moost server app](https://moost.demo.odata.atscript.dev/coffees), is this column. Code: [`src/odata.ts`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/odata.ts) and [`src/server/controllers.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/server/controllers.ts).
:::

## What your function gets {#when-the-computation-runs}

- **`rows`** hold what the read selected, so each field may be missing.
- **`ctx.fields`** names the computed fields to fill: those the `$select` names, all of them without a `$select`. What you fill beyond them is taken out.
- **The inputs** of a requested field (`'ID'`) are always there, and are taken out again when the page did not select them. An input that is an object comes whole, also when `$select` names only a part of it.
- **It runs** after `query()`, `pages()` and `one()`, also on an empty page, and on the row an insert returns. It does not run for `count()`, `aggregate()`, the rows of `$with`, or a `one()` that finds nothing.
- **After an insert** the entity is created already: when your function throws on the returned row, the insert still answers `{ insertedId }`, without the row, and a warning is logged.

## Reads and writes through a view

- **Keys, the version token (`__etag`), relations and actions** are the entity set's.
- **A computed field can only be selected.** In a filter, `$sort`, `$groupBy`, `$having` or an aggregate it is refused before any request, `400` `FIELD_HOST_COMPUTED` with `params: { field, op }`. The compiler does not catch it (see [Type Safety](./type-safety#limitations)). `/meta` marks the field, so an Atscript UI table offers neither.
- **A `@db.view.writable` view writes to its entity set.** The view's own fields are dropped from a write, so a row read through the view can be written back as it is. Writes are typed by the entity set's type ([The write model](./type-safety#the-write-model)). Any other view refuses writes: `400` `NOT_SUPPORTED`.
- **A live service** that lost an input of the field also loses the field: naming it is an `UNKNOWN_FIELD`.
- **A member of a collection** cannot be left out in the browser (`{ "Addresses.City": 0 }`): `400`, as on the entity set.

## Which views {#which-views}

| View                                                                                                                                                                                                                                                 | Browser | Moost server              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------- |
| `extends` its entity set's type, adds `@db.compute.host` or [`@db.ignore`](./annotations#db-ignore) fields                                                                                                                                           | yes     | yes                       |
| has fewer fields than the entity set                                                                                                                                                                                                                 | no      | yes                       |
| [`@db.view.filter`](./annotations#db-view-filter)                                                                                                                                                                                                    | no      | yes, when it is read-only |
| [`@db.view 'Set'`](./annotations#db-view) without `@db.view.for`: reads the entity set it names                                                                                                                                                      | no      | yes                       |
| [`@db.view.joins`](./annotations#db-view-joins), [`@db.view.having`](./annotations#db-view-having), [`@db.view.materialized`](./annotations#db-view-materialized), a [`@db.compute`](./annotations#db-compute) column, a renamed field, an aggregate | no      | no                        |

In the browser the entity set is one of a registered service, not of a value-help service. A view without computed fields needs no function.

A Moost server refuses a view it cannot read when it is first got (at `app.init()` for its controller): `View "X": ODataAdapter has no native views, so the view is read through its entry table — that works for projection views only …`.

## The view's URL {#the-view-s-url}

In the browser it is `<prefix>/<service>/<view name>`, here `/odata/roastery/CoffeeRows`. The name is the `@db.view` argument, else the interface's name. The factory serves the view once `urlOf`, `client` or `computeHost` was called with its type, so get the URL from `urlOf(CoffeeRow)` and don't spell it.

**Copies of a view.** `export annotate CoffeeRow as CoffeeRowForm { … }` makes a copy with labels of its own, for a form for example. The copy is served as its view: `urlOf` and `client` give the view's URL and client, and one `computeHost` serves both. Read and write through the view's client.

If the service may differ from the saved `$metadata`, call `odata.urlOf(CoffeeRowForm)` once at startup, or the copy keeps the saved fields. A copy with a `@db.view` name of its own is a view of its own, with its own URL, client and computation.

## Errors in the browser {#view-errors}

Each is a plain `Error`, thrown before any request:

| Thrown by                                                                         | Message                                                                                                                                                                                        |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `urlOf`, `client`, `computeHost`; the first call of the view's client (live type) | `View "CoffeeRows" cannot be read in the browser: <why>. The browser reads a view that extends its entity set's type and adds @db.compute.host fields; serve other views from a Moost server.` |
| every call of the view's client, `meta()` included, until `computeHost`           | `"CoffeeRows" declares @db.compute.host fields (soldKg): register their computation with odata.computeHost(CoffeeRow, fn)`                                                                     |
| `computeHost`                                                                     | `not a view (no @db.view.for); …`, `"CoffeeRows" declares no @db.compute.host field`, `the view's computation is registered already`                                                           |
| `urlOf`, `client`, `computeHost`                                                  | `service "roastery" has an entity set "CoffeeRows"; give the view another name (@db.view)`, `service "roastery" serves another view named "CoffeeRows"`, `… is of value-help service …`        |

`<why>` names what the browser cannot read: `it joins "<Type>"`, `it has a @db.view.filter`, `it has a @db.view.having`, `it is @db.view.materialized`, `it lacks "<field>" of <Entity>`, `it declares "<field>" again`, `"<field>" is computed (@db.compute)`, or `"<field>" is no field of <Entity> and no @db.compute.host field`.

## Next steps

- [Aggregation](./aggregation): the grouped read these functions use.
- [Writable views](https://db.atscript.dev/views/writable-views) in Atscript DB.
