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

Grouping without aggregates = distinct values. `$select` is a list: absent or `[]` = the `$groupBy` fields; a field map → `400`, and so is a read with neither a `$groupBy` field nor an aggregate. Rows hold grouped fields (complex members nested) and aliases, typed by the query; decimals and longs are strings (`sum`/`min`/`max` of a decimal typed `decimal`; of an `Edm.Int64` its integer text, typed `long`; `avg` of either decimal text, typed `DecimalText`); counts are numbers. An aggregate over no value is `null`, a count `0`: in a `$groupBy: []` read matching no row, and for an optional field empty in a whole group. The row types carry that `| null` → `row.kg ?? 0` where a number is needed. An alias the service could mistake for a property is sent renamed and returned under yours.

## Functions

| Function                   | SAP S/4HANA® / Gateway service | Other services |
| -------------------------- | ------------------------------ | -------------- |
| `sum`, `avg`, `min`, `max` | yes                            | yes            |
| `count` (rows)             | no (service answers `501`)     | yes            |
| `countDistinct`            | no                             | yes            |
| `count` of a field         | no                             | no             |

Check `aggregateFns` in `meta()` / `/meta` before offering a function.

## Refused before any request

Browser `ClientError` 400 `NOT_SUPPORTED`; server `400` `NOT_SUPPORTED`; entry `path` names the field/control:

- set without `$apply`; any v2 set;
- `count` of a field;
- an amount/quantity aggregated without its currency/unit in `$groupBy`;
- paths through navigations, collections or structured values;
- `$search` in a grouped read;
- calendar buckets, expressions, `first`/`last`, conditional aggregates, field lists, two-level aggregates.

Also refused on both hosts, `400` `INVALID_QUERY`: `sum`/`avg` of a non-number (entry at `$select`); a plain `$select` field not in `$groupBy`; a `$having`/`$sort` key that is neither a `$groupBy` field nor an alias (entry at the key); a `$sort` direction other than `1` / `-1` (entry at `$sort`, in any read); `$regex` in `$having` on a number.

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
