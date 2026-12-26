---
outline: deep
---

# Aggregation

Grouped reads of Atscript DB (`$groupBy` with aggregate functions) become one OData v4 `$apply` request, on both hosts, for an entity set the service declares `$apply` for. The browser client's `aggregate()`, a [Moost server](./atscript-primer#moost) table's `aggregate()` and Moost DB's `/query?$groupBy=…` send the same request.

```ts
await odata.client(fin.LineItem).aggregate({
  filter: { CompanyCode: "1000" },
  controls: {
    $groupBy: ["CompanyCode", "Currency"],
    $select: ["CompanyCode", "Currency", { $fn: "sum", $field: "Amount", $as: "total" }],
    $sort: { total: -1 },
    $limit: 10,
  },
});
// LineItems?$apply=filter(CompanyCode eq '1000')/groupby((CompanyCode,Currency),
//   aggregate(Amount with sum as total))&$orderby=total desc&$top=10
// → [{ CompanyCode: "1000", Currency: "EUR", total: "1500.25" }, …]
```

For a page with charts, KPI tiles and a table with subtotals you write no such call: see [Charts, KPI Tiles and Totals](./analytics).

Over HTTP: `GET /api/fin/LineItems/query?CompanyCode=1000&$groupBy=CompanyCode,Currency&$select=CompanyCode,Currency,sum(Amount):total&$sort=-total&$limit=10`. The query shape is Atscript DB's; see [its aggregation reference](https://db.atscript.dev/api/aggregation).

::: tip See it live
The charts on the [Overview](https://browser.demo.odata.atscript.dev/) of the browser app are three `aggregate()` calls of `odata.client(roastery.Order)` and `odata.client(roastery.Coffee)`, their rows typed by what they group and select. Code: [`OverviewScreen.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/screens/OverviewScreen.vue).
:::

## Where it works

- **OData v4**, on an entity set that declares `Aggregation.ApplySupported`, on the set, its type or the entity container (RAP writes it on the container).
- **Not OData v2.** An analytical set (`sap:semantics="aggregate"`) aggregates by the dimensions and measures of a `$select`, with no function to choose; it is not supported, and every grouped read of a v2 set is refused.

A set without `$apply` lists no aggregate functions in its metadata, so Atscript UI offers no grouping there.

## What is sent

| Atscript DB                     | `$apply`                                                                   |
| ------------------------------- | -------------------------------------------------------------------------- |
| `$search`                       | `search(<text>)` first, where the service lists it                         |
| `filter`                        | `filter(<filter>)`, before the grouping                                    |
| `$groupBy`                      | `groupby((<properties>), …)`                                               |
| `{ $fn, $field, $as }`          | `aggregate(<field> with sum\|min\|max\|average\|countdistinct as <alias>)` |
| `{ $fn: "count", $field: "*" }` | `$count as <alias>`                                                        |
| `$having`                       | `filter(<having>)` after the grouping                                      |
| `$sort`, `$skip`, `$limit`      | `$orderby`, `$skip`, `$top`, applied to the groups                         |
| `$count`                        | `$top=0&$count=true`: answers `[{ count }]`, the number of groups          |

- **A related row** of a to-one navigation filters the rows as in reads: `{ order: { $some: { status_code: { $ne: "X" } } } }` is `filter((order ne null and order/status_code ne 'X'))`, on both hosts. On a to-many navigation the server refuses it (`REL_FILTER_NOT_SUPPORTED`); see [Filtering by a related row](./relations#filtering-by-a-related-row).
- **Totals of the rows a search finds** need a service that lists `search` in the `Transformations` of its `ApplySupported`. No SAP service we know does. Everywhere else a `$search` in a grouped read is refused, and `/meta` of a set that has both, but not together, says `aggregateSearch: false`. Filter the rows instead. A text with parentheses is refused in a grouped read (`INVALID_QUERY`).
- **On SAP CAP do not list `search`.** CAP 10.2 takes it, leaves it out when a grouping follows, and answers the totals of all rows.
- `$groupBy: []` is one row over every matching row, also when no row matches.
- **`$select` is a list.** Without one, or with an empty one, the rows hold the `$groupBy` fields. A field map (`{ Currency: 1 }`) is refused, and so is a read with neither a field to group by nor an aggregate ([the codes](#refusals-by-host)).
- A grouping without aggregates gives the distinct values of the fields (what Atscript UI's distinct-values filter asks for).
- **Rows** hold the grouped fields (a member of a complex property nested, as in reads) and every aggregate under its alias, decimals and longs as strings: the `sum`, `min` and `max` of a decimal are decimal strings, typed `decimal`; those of an `Edm.Int64` (a `long`) are its integer text, typed `long`; the `avg` of either is a decimal string, typed `DecimalText`. Convert one with `Number(…)` or `BigInt(…)` before doing arithmetic. Counts are numbers. The rows are typed by the query: see [Type Safety](./type-safety#what-is-checked).
- An alias the service could take for a property (RAP refuses those as "already used") is sent under another name and comes back under yours.

An aggregate over no value is `null`, and a count is `0`. That happens in a `$groupBy: []` read that matches no row, and in a group where an optional property is empty in every row. The row types say where it can happen, so give a default where you need a number:

```ts
const [all] = await odata.client(roastery.OrderItem).aggregate({
  filter: { coffee_ID: 7 },
  controls: {
    $groupBy: [],
    $select: [
      { $fn: "count", $field: "*", $as: "lines" },
      { $fn: "sum", $field: "quantityKg", $as: "kg" },
    ],
  },
});
// → [{ lines: 0, kg: null }] when no line matches
const kg = all?.kg ?? 0; // all.kg is number | null, all.lines a number
```

## Functions

An SAP® service here is one an SAP S/4HANA® or SAP® Gateway system produced (see [Dialects and Vendors](./dialects)).

| Function                   | SAP service | Other services |
| -------------------------- | ----------- | -------------- |
| `sum`, `avg`, `min`, `max` | yes         | yes            |
| `count` (rows)             | no          | yes            |
| `countDistinct`            | no          | yes            |
| `count` of a field         | no          | no             |

SAP services answer `$count` and `countdistinct` inside `$apply` with `501`, so the hosts do not offer them there. The metadata lists the functions a set offers in `aggregateFns`.

## Refused before any request

Both hosts answer `400`, before any request, with the same code. The error entry's `path` names the control or the field:

| Refused                                                                                                                        | Code                           | Entry at    |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ | ----------- |
| `first` or `last` with `$rowOrder`                                                                                             | `AGG_FN_NOT_SUPPORTED`         | `$select`   |
| A function the set does not offer: `count` and `countDistinct` on an SAP service, any on a set without `$apply` or on OData v2 | `AGG_FN_NOT_SUPPORTED`         | `$select`   |
| A condition (`$where`) in an aggregate                                                                                         | `AGG_WHERE_NOT_SUPPORTED`      | `$select`   |
| `countDistinct` of several fields                                                                                              | `AGG_FIELD_LIST_NOT_SUPPORTED` | `$select`   |
| An expression                                                                                                                  | `AGG_EXPR_NOT_SUPPORTED`       | `$select`   |
| Two levels (`$from`)                                                                                                           | `AGG_NESTED_NOT_SUPPORTED`     | `$from`     |
| A grouping without a function, on a set without `$apply`                                                                       | `NOT_SUPPORTED`                | `""`        |
| `count` of a field                                                                                                             | `NOT_SUPPORTED`                | the field   |
| `$search` in a grouped read, where the service does not list `search`                                                          | `AGG_SEARCH_NOT_SUPPORTED`     | `$search`   |
| `first` or `last` without `$rowOrder`, or a `$rowOrder` without them                                                           | `INVALID_QUERY`                | `$rowOrder` |
| A function Atscript DB does not know                                                                                           | `INVALID_QUERY`                | `$select`   |
| `sum` or `avg` of what is no number (a text, a boolean, a date)                                                                | `INVALID_QUERY`                | `$select`   |

These are `INVALID_QUERY` on both hosts too:

- a plain `$select` field that is not in `$groupBy`;
- a `$having` or `$sort` key that is neither a `$groupBy` field nor an aggregate's alias, with the entry at the key;
- a `$sort` direction other than `1` or `-1`, with the entry at `$sort`, in any read;
- a text pattern (`$regex`) in `$having` on a number.

### Where the hosts differ {#refusals-by-host}

On a Moost server, Moost DB checks these before the OData adapter is asked, so the code is another one. The status is `400` on both:

| Refused                                                          | Browser: `NOT_SUPPORTED` | Moost server: `INVALID_QUERY`                                           |
| ---------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------- |
| An amount or quantity without its currency or unit in `$groupBy` | at the amount            | at `$select`                                                            |
| A path through a navigation, a collection or a structured value  | at the path              | entry `NAVIGATION_PATH`, `FIELD_NOT_PERMITTED` or `FIELD_NESTED_OBJECT` |
| A calendar bucket in `$select`                                   | at `$select`             | at the date, entry `FIELD_NOT_PERMITTED`                                |
| Neither a group nor an aggregate                                 | at `$groupBy`            | at `$select`                                                            |

## Left to the service

Which properties a set lets you group by or aggregate is the service's knowledge, and so is an amount compared in `$having` without its currency. The hosts send such a request, and the service's `400` reaches the caller with its message (`INVALID_QUERY` on the server).

## DOs and DON'Ts

- Group an amount by its currency (and a quantity by its unit) — the hosts refuse the sum otherwise.
- Check `aggregateFns` of the metadata before offering a function — SAP services have no counts in `$apply`.
- Aggregate an OData v2 analytical service another way — it is not supported here.

## See also

- [Charts, KPI Tiles and Totals](./analytics): a finished page over these requests, for Vue and React.
- [Atscript DB aggregation](https://db.atscript.dev/api/aggregation): the query shape.
- [Limitations](./limitations).
- [Type Safety](./type-safety): what is checked in an `aggregate()`, on each host.
- [`planAggregate` and `aggregateSpecFromUniquery`](/api/odata-building-blocks#aggregation-planning): the planner for your own host.
