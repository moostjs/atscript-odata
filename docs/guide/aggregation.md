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
| `filter`                        | `filter(<filter>)` first                                                   |
| `$groupBy`                      | `groupby((<properties>), …)`                                               |
| `{ $fn, $field, $as }`          | `aggregate(<field> with sum\|min\|max\|average\|countdistinct as <alias>)` |
| `{ $fn: "count", $field: "*" }` | `$count as <alias>`                                                        |
| `$having`                       | `filter(<having>)` after the grouping                                      |
| `$sort`, `$skip`, `$limit`      | `$orderby`, `$skip`, `$top`, applied to the groups                         |
| `$count`                        | `$top=0&$count=true`: answers `[{ count }]`, the number of groups          |

- **A related row** of a to-one navigation filters the rows as in reads: `{ order: { $some: { status_code: { $ne: "X" } } } }` is `filter((order ne null and order/status_code ne 'X'))`, on both hosts. On a to-many navigation the server refuses it (`REL_FILTER_NOT_SUPPORTED`); see [Filtering by a related row](./relations#filtering-by-a-related-row).
- `$groupBy: []` is one row over every matching row, also when no row matches.
- **`$select` is a list.** Without one, or with an empty one, the rows hold the `$groupBy` fields. A field map (`{ Currency: 1 }`) is refused, and so is a read with neither a field to group by nor an aggregate.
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

On both hosts (browser: `ClientError` 400 `NOT_SUPPORTED`; server: `400` `NOT_SUPPORTED`), the error entry's `path` naming the field or control:

- a set without `$apply`, and every set on OData v2;
- `count` of a field;
- an amount or quantity aggregated without its currency or unit in `$groupBy`;
- a path through a navigation, a collection or a structured value;
- `$search` in a grouped read;
- calendar buckets, expressions, `first` / `last`, conditional aggregates, field lists and two-level aggregates.

As `400` `INVALID_QUERY`, on both hosts too:

- `sum` or `avg` of what is no number (a text, a boolean, a date), with the entry at `$select`;
- a plain `$select` field that is not in `$groupBy`;
- a `$having` or `$sort` key that is neither a `$groupBy` field nor an aggregate's alias, with the entry at the key;
- a `$sort` direction other than `1` or `-1`, with the entry at `$sort`, in any read;
- a text pattern (`$regex`) in `$having` on a number.

## Left to the service

Which properties a set lets you group by or aggregate is the service's knowledge, and so is an amount compared in `$having` without its currency. The hosts send such a request, and the service's `400` reaches the caller with its message (`INVALID_QUERY` on the server).

## DOs and DON'Ts

- Group an amount by its currency (and a quantity by its unit) — the hosts refuse the sum otherwise.
- Check `aggregateFns` of the metadata before offering a function — SAP services have no counts in `$apply`.
- Aggregate an OData v2 analytical service another way — it is not supported here.

## See also

- [Atscript DB aggregation](https://db.atscript.dev/api/aggregation): the query shape.
- [Limitations](./limitations).
- [Type Safety](./type-safety): what is checked in an `aggregate()`, on each host.
- [`planAggregate` and `aggregateSpecFromUniquery`](/api/odata#aggregation-planning): the planner for your own host.
