---
outline: deep
---

# Charts, KPI Tiles and Totals

How much did we sell, in which country, in which month? One page of [Atscript UI](https://ui.atscript.dev) answers it over your OData service: KPI tiles with the large numbers, charts, and a table with groups and subtotals. The service adds up every number, over all rows that match the filters. The page never loads all rows to count them itself.

- **KPI tiles**: revenue, number of orders, average order, each compared with the period before.
- **Charts**: bars, a donut or a pie. A click on a bar filters the whole page.
- **A table with totals**: open a country to see its months, and a month to see its orders. The user can choose other groups and totals.
- **To take along**: an Excel file with the groups and their totals, and views that users save under a name.

It works in Vue and React, and on [both hosts](./#two-hosts-one-core): in the browser, and with a Moost server in between.

::: tip See it live
Sales in the demo apps is such a page: click a country, and the tiles, the other charts and the table follow. It runs in the [browser app in Vue](https://browser.demo.odata.atscript.dev/sales), the [one in React](https://react.demo.odata.atscript.dev/sales) and the [Moost server app](https://moost.demo.odata.atscript.dev/sales). Code: [`SalesScreen.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/screens/SalesScreen.vue), [`sales-screen.tsx`](https://github.com/moostjs/atscript-odata-demo-react/blob/main/src/screens/sales-screen.tsx).
:::

## What the service must offer {#service}

- **OData v4, with `$apply` for the entity set.** `$apply` is OData's request for groups and sums. The `$metadata` says that a set takes it, with the annotation `Aggregation.ApplySupported`. SAP® RAP services usually have it for all their sets. In SAP CAP you add it to an entity, as `@Aggregation.ApplySupported`.
- **The currency of an amount**, as a field of the same row (`Measures.ISOCurrency`). Euros and dollars are never added up. The same goes for a quantity and its unit (`Measures.Unit`).
- **Everything in one entity set.** A field of a related row can filter, but not make groups: to see items by country, the item needs the country.

Without `$apply`, and on OData v2, there are no totals. [Aggregation](./aggregation#where-it-works) has the details.

## 1. Mark the fields {#marks}

The example goes on with the app of the [Quick Start](./quick-start), and its orders. First say which fields make groups and which are added up, in an [`annotate` block](./generating-models#enrich-the-generated-types), the place for your own hints on a generated type:

```atscript
// src/odata/roastery-ui.as
import { Order } from './roastery'

annotate Order {
    @db.column.dimension
    country_code

    @db.column.dimension
    cafe_ID

    @db.column.dimension
    orderMonth

    @db.column.dimension
    currency_code

    @db.column.measure
    total
}
```

- **[`@db.column.dimension`](./annotations#db-column-dimension)**: the user can group by this field.
- **[`@db.column.measure`](./annotations#db-column-measure)**: this number can be added up.
- **Mark the currency too.** `total` has its currency in `currency_code`. The generator read that from the service and wrote it as [`@db.amount.currency.ref`](./annotations#db-amount-currency-ref). Without the mark, no total of the amount is offered.

**The generator does not write these marks.** Which numbers are worth a total is your choice, and a first mark changes the whole set: from then on, the page offers only marked fields, and a Moost server refuses to group by any other.

Load the file once, before the types are used. In the browser, that is the first line of `src/odata.ts`:

```ts
import "./odata/roastery-ui.as";
```

On a Moost server, import it at the top of the server's entry instead. The page gets the marks from the server.

## 2. Build the page {#page}

::: code-group

```vue [Vue]
<!-- src/SalesPage.vue -->
<script setup lang="ts">
import {
  AsAnalyticalTable,
  AsChart,
  AsFilters,
  AsKpis,
  AsTableRoot,
  type KpiTile,
  type TableGroupingInput,
} from "@atscript/vue-table";
import { odata } from "./odata";
import { Order } from "./odata/roastery.as";

const grouping: TableGroupingInput = { by: ["country_code", "orderMonth"] };
const tiles: KpiTile[] = [
  { total: "total", label: "Revenue" },
  { total: { fn: "count", field: "*" }, label: "Orders" },
  { total: { fn: "avg", field: "total" }, label: "Average order" },
];
</script>

<template>
  <AsTableRoot
    :url="odata.urlOf(Order)"
    :grouping="grouping"
    :filter-fields="['orderDate', 'country_code']"
    :query-rows="false"
  >
    <main style="display: grid; gap: 1rem; padding: 1rem">
      <AsFilters />
      <AsKpis compare="before" date="orderDate" :tiles="tiles" />
      <AsChart by="country_code" total="total" label="Revenue by country" />
      <AsChart by="cafe_ID" total="total" :limit="5" label="Best cafés" />
      <AsAnalyticalTable label="Sales by country and month" />
    </main>
  </AsTableRoot>
</template>
```

```tsx [React]
// src/SalesPage.tsx
import {
  AsAnalyticalTable,
  AsChart,
  AsFilters,
  AsKpis,
  AsTableRoot,
  type KpiTile,
  type TableGroupingInput,
} from "@atscript/react-table";
import { odata } from "./odata";
import { Order } from "./odata/roastery.as";

const GROUPING: TableGroupingInput = { by: ["country_code", "orderMonth"] };
const TILES: KpiTile[] = [
  { total: "total", label: "Revenue" },
  { total: { fn: "count", field: "*" }, label: "Orders" },
  { total: { fn: "avg", field: "total" }, label: "Average order" },
];

export default function SalesPage() {
  return (
    <AsTableRoot
      url={odata.urlOf(Order)}
      defaultGrouping={GROUPING}
      defaultFilterFields={["orderDate", "country_code"]}
      queryRows={false}
    >
      <main style={{ display: "grid", gap: "1rem", padding: "1rem" }}>
        <AsFilters />
        <AsKpis compare="before" date="orderDate" tiles={TILES} />
        <AsChart by="country_code" total="total" label="Revenue by country" />
        <AsChart by="cafe_ID" total="total" limit={5} label="Best cafés" />
        <AsAnalyticalTable label="Sales by country and month" />
      </main>
    </AsTableRoot>
  );
}
```

:::

Show it in place of the app's first page: import `./SalesPage.vue` in `src/main.ts`, or `./SalesPage` in `src/main.tsx`. With a [Moost server](./moost-quick-start) only the address is another one, `url="/api/roastery/Orders"`. The server then needs a controller for `Orders`, and one for each list that gives names, here `Countries` and `Cafes`.

- **`<AsTableRoot>` holds the filters.** All parts inside follow them.
- **`grouping`** has the levels of the table, from the outside to the inside.
- **`compare`** says what the tiles compare with: `"before"` is the period before, so this month with last month, `"year"` is the same days last year, and `false` is nothing. This month is compared up to today only: December 1 to 27 with November 1 to 27.
- **`date`** names the field that the periods are read from, because an order has more than one date. It can be an `Edm.Date`, compared by whole days, or an `Edm.DateTimeOffset`, compared to the minute. It needs no mark.
- **The user chooses the period**, in the filter "Ordered on". While none is chosen, the tiles show the numbers of all time without a change, and the line above them says "Choose a period to compare it with an earlier one." Your page can also [open with a period](https://ui.atscript.dev/tables/kpis#page).
- **`queryRows`** is `false`, because this page shows no single rows. The orders behind a group load when the user opens it.
- **A chart by month** takes `{ field: "orderMonth", period: "month" }` for `by`. The month is a text in the service, `2026-12`, and `period` says what it is: the chart shows columns in the order of time and writes "December 2026".
- **The user asks a chart another question** when you name what it may show: with `name="main"`, `byChoices` and `totalChoices` the title of the chart is a menu. Its words are the labels of the fields, or yours: `{ total: "total", label: "Revenue" }` makes the title "Revenue by month". Each choice is one more total from the service. See [charts](https://ui.atscript.dev/tables/charts#choices).
- **The orders of a group** open in a dialog. With `groupRows="inside"` (Vue: `group-rows="inside"`) the first ones open in the table, right under their group. What a click on an order does, you decide with [`onMainAction`](https://ui.atscript.dev/tables/totals#rows-inside) (Vue: `@main-action`), for example open the page of the order.
- **Without a connection** the page keeps its numbers, says "Offline, data from 14:05" and loads again when the service is back. You write nothing for that.

All options are in the docs of Atscript UI: [totals](https://ui.atscript.dev/tables/totals), [charts](https://ui.atscript.dev/tables/charts), [KPI tiles](https://ui.atscript.dev/tables/kpis). A page that counts only some rows, for example no cancelled orders, takes a [fixed filter](https://ui.atscript.dev/tables/forced-scope).

## 3. Excel export and saved views {#export-views}

Both come with Atscript UI and work over an OData service without changes to it. The export is one line, the saved views need a place to be kept. Put the button and the menu next to the filters:

::: code-group

```vue-html [Vue]
<AsPresetPicker />
<AsFilters />
<AsExportButton format="xlsx" content="groups" filename="sales" totals filters />
```

```tsx [React]
<AsPresetPicker />
<AsFilters />
<AsExportButton format="xlsx" content="groups" filename="sales" totals filters />
```

:::

**[`<AsExportButton>`](https://ui.atscript.dev/tables/export)** writes an Excel file with the groups, their totals and the filters. In its dialog the user can take the single orders instead, or both. The file has all levels of the table, also those that are closed on the page, so each group with groups in it is one more request to the service. Three levels in the demo, country, café and month, are 36 requests. The browser client puts them into a few `$batch` calls. On a Moost server, let your [request limit](https://aooth.moost.org/moost/rate-limit-bundled) leave room for them; a read that meets the limit is asked again by itself, three times at most.

**[`<AsPresetPicker>`](https://ui.atscript.dev/tables/presets)** is a menu of views: filters, columns and groups under a name. Some are yours, such as "This month", and users can save their own. Give `<AsTableRoot>` a `preset` that says where the saved ones are kept. An OData service has no place for them, so choose one:

- **On a Moost server of yours**, in a table of your own database, so that users have them on every device: [the endpoint](https://ui.atscript.dev/tables/server-presets). A browser app can use it too, since the client sends each address that is not OData [to your own server](./browser-client).
- **In the user's browser**, without a server. The demo apps do that. The views then stay in that one browser, and Safari deletes them when the user has not come back for a while: [what your users should know](https://ui.atscript.dev/tables/browser-presets).

::: code-group

```ts [Vue]
const preset = { app: "my-app", tableKey: "sales", store: browserPresets() }; // <AsTableRoot :preset="preset">
```

```tsx [React]
const PRESET = { app: "my-app", tableKey: "sales", store: browserPresets() }; // <AsTableRoot preset={PRESET}>
```

:::

## What goes over the wire {#wire}

Each part asks for its own totals, and the browser client sends calls made together as one [`$batch`](./batching). This is the request of the chart "Revenue by country", decoded and with line breaks:

```http
GET Orders?$apply=filter((currency_code eq 'EUR' and IsActiveEntity eq true))
    /groupby((country_code,currency_code),aggregate(total with sum as sum_total))
  &$orderby=sum_total desc,country_code asc,currency_code asc
  &$top=12
```

```json
{
  "value": [
    { "country_code": "DE", "currency_code": "EUR", "sum_total": 20962 },
    { "country_code": "FR", "currency_code": "EUR", "sum_total": 16951 }
  ]
}
```

The answer is cut here after two countries. `IsActiveEntity eq true` leaves out the [drafts](./drafts) of this service. The names, "DE (Germany)", come from the value help of the field. For the bar "Others" a second request adds up all other countries.

## Limits, and what to do {#limits}

| What does not work                                                                                                                                                                                                                                                  | What to do                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Groups by month or quarter of a date.** `$apply` needs `compute` for that, which hardly any service offers. For the same reason the tiles have no small line of the last months.                                                                                  | Let the service have a field with the month, as `orderMonth` is here (`2026-12`).                                                                                          |
| **Groups by a time** (`Edm.DateTimeOffset`). Each moment would be a group of its own, so it is not offered.                                                                                                                                                         | Group by a field with the [day](./what-is-generated#days) (`Edm.Date`) or the month.                                                                                       |
| **A comparison by any other field.** A month kept as text, as `orderMonth` is, is no date for the tiles. A date that the service filters only by single values (`FilterExpressionRestrictions`) has no periods. The tiles then show their numbers without a change. | Name an `Edm.Date` or `Edm.DateTimeOffset` of the same set as `date`. Without one, set `compare` to `false`: a [target](https://ui.atscript.dev/tables/kpis#target) works. |
| **The number of rows on an SAP service** (SAP S/4HANA® or SAP® Gateway). It refuses to count inside `$apply`, so the tile "Orders" and the column "Rows" are left out.                                                                                              | Take [sums, averages, smallest and largest values](./aggregation#functions). If the service has a field that is 1 in each row, mark it as a measure.                       |
| **Totals of a search.** Nearly no service can search and add up in one request. The page then asks for no totals while there is a search text. It says "There are no totals while you search.", with a button "Clear search" that keeps the filters.                | Give this page filters and no search field.                                                                                                                                |

**Rows that your server hides are not in the numbers.** A Moost server that [limits the rows](./own-rules#your-own-base-class) of a user limits the totals as well. That is right, but a fixed target of a KPI tile does not know it: a user who may see only Germany reads "17% of the target". Return no target for such a user.

## Next steps

- [Aggregation](./aggregation): the same totals in your own code, with typed rows.
- [Your Own Rules](./own-rules): who sees which rows on a Moost server.
- [Your own totals](https://ui.atscript.dev/tables/own-totals) and [your own charts](https://ui.atscript.dev/tables/own-charts) in Atscript UI.
