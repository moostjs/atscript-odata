# Aggregation

Atscript DB grouped reads (`$groupBy` + aggregate functions) become one OData v4 `$apply` request on both hosts, for sets the service declares `$apply` for.

## Quick start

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

Moost server over HTTP: `GET /api/fin/LineItems/query?CompanyCode=1000&$groupBy=CompanyCode,Currency&$select=CompanyCode,Currency,sum(Amount):total&$sort=-total&$limit=10`.

## Where it works

- OData **v4** sets with `Aggregation.ApplySupported` (on the set, its type or the container — RAP writes it on the container).
- **Never OData v2**: every grouped read of a v2 set is refused; v2 analytical sets (`sap:semantics="aggregate"`) are not supported.
- Sets without `$apply` list no `aggregateFns` in metadata → Atscript UI offers no grouping.

## Mapping

| Atscript DB                     | `$apply`                                                                    |
| ------------------------------- | --------------------------------------------------------------------------- |
| `filter`                        | `filter(...)` first; a to-one related row (`$some`) as its path, both hosts |
| `$groupBy`                      | `groupby((...), ...)`; `[]` = one row over all matches, also over none      |
| `{ $fn, $field, $as }`          | `aggregate(<field> with sum\|min\|max\|average\|countdistinct as <alias>)`  |
| `{ $fn: "count", $field: "*" }` | `$count as <alias>`                                                         |
| `$having`                       | `filter(...)` after grouping                                                |
| `$sort`/`$skip`/`$limit`        | `$orderby`/`$skip`/`$top` on groups                                         |
| `$count`                        | `$top=0&$count=true` → `[{ count }]` = number of groups                     |

Grouping without aggregates = distinct values. `$select` is a list: absent or `[]` = the `$groupBy` fields; a field map → `400`, and so is a read with neither a `$groupBy` field nor an aggregate (browser `NOT_SUPPORTED`, server `INVALID_QUERY`). Rows hold grouped fields (complex members nested) and aliases, typed by the query; decimals and longs are strings (`sum`/`min`/`max` of a decimal typed `decimal`; of an `Edm.Int64` its integer text, typed `long`; `avg` of either decimal text, typed `DecimalText`); counts are numbers. An aggregate over no value is `null`, a count `0`: in a `$groupBy: []` read matching no row, and for an optional field empty in a whole group. The row types carry that `| null` → `row.kg ?? 0` where a number is needed. An alias the service could mistake for a property is sent renamed and returned under yours.

## Functions

| Function                   | SAP S/4HANA® / Gateway service | Other services |
| -------------------------- | ------------------------------ | -------------- |
| `sum`, `avg`, `min`, `max` | yes                            | yes            |
| `count` (rows)             | no (service answers `501`)     | yes            |
| `countDistinct`            | no                             | yes            |
| `count` of a field         | no                             | no             |

Check `aggregateFns` in `meta()` / `/meta` before offering a function.

## Refused before any request

Both hosts `400`, same code, entry at the control or field:

| Refused                                                                                                                                                        | Code                           | Entry at    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ----------- |
| `first`/`last` with `$rowOrder`; a function the set does not offer (`count`, `countDistinct` on SAP; any on a set without `$apply` or on v2)                   | `AGG_FN_NOT_SUPPORTED`         | `$select`   |
| conditional aggregate (`$where`)                                                                                                                               | `AGG_WHERE_NOT_SUPPORTED`      | `$select`   |
| `countDistinct` of several fields                                                                                                                              | `AGG_FIELD_LIST_NOT_SUPPORTED` | `$select`   |
| expression                                                                                                                                                     | `AGG_EXPR_NOT_SUPPORTED`       | `$select`   |
| two levels (`$from`)                                                                                                                                           | `AGG_NESTED_NOT_SUPPORTED`     | `$from`     |
| grouping without a function on a set without `$apply`                                                                                                          | `NOT_SUPPORTED`                | `""`        |
| `$search` where `ApplySupported/Transformations` lacks `search` (`/meta`: `aggregateSearch: false`; never list it on SAP CAP: it ignores it before a grouping) | `AGG_SEARCH_NOT_SUPPORTED`     | `$search`   |
| `count` of a field                                                                                                                                             | `NOT_SUPPORTED`                | the field   |
| `first`/`last` without `$rowOrder`, or the reverse                                                                                                             | `INVALID_QUERY`                | `$rowOrder` |
| unknown function; `sum`/`avg` of a non-number                                                                                                                  | `INVALID_QUERY`                | `$select`   |

Also `INVALID_QUERY` on both: a plain `$select` field not in `$groupBy`; a `$having`/`$sort` key that is neither a `$groupBy` field nor an alias (entry at the key); a `$sort` direction other than `1` / `-1` (entry at `$sort`, in any read); `$regex` in `$having` on a number.

Hosts differ (`400` both):

| Refused                                                   | Browser `NOT_SUPPORTED` | Server `INVALID_QUERY`                                                |
| --------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------- |
| amount/quantity without its currency/unit in `$groupBy`   | at the amount           | at `$select`                                                          |
| path through a navigation, collection or structured value | at the path             | entry `NAVIGATION_PATH`, `FIELD_NOT_PERMITTED`, `FIELD_NESTED_OBJECT` |
| calendar bucket in `$select`                              | at `$select`            | at the date, entry `FIELD_NOT_PERMITTED`                              |
| neither group nor aggregate                               | at `$groupBy`           | at `$select`                                                          |

Left to the service (its `400` reaches the caller, `INVALID_QUERY` on the server): which properties may be grouped/aggregated, amounts compared in `$having` without currency.

## Key imports

```ts
import { planAggregate, aggregateSpecFromUniquery, aggregateFunctions } from "@atscript/odata"; // own host only
```

## References

| Domain      | File                             | When                               |
| ----------- | -------------------------------- | ---------------------------------- |
| Limitations | [limitations.md](limitations.md) | v2 analytics, unsupported features |
| Dialects    | [dialects.md](dialects.md)       | Why SAP services lack counts       |

## See also

- https://odata.atscript.dev/guide/aggregation · Atscript DB aggregation: https://db.atscript.dev/api/aggregation
