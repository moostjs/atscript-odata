---
outline: deep
---

# What a Read Returns

A row holds what its type declares, and with a `$select` what you name. A few fields come along on their own, so that a row can be shown and saved.

## What a `$select` returns {#select}

One rule on both hosts, the browser client and a Moost server: **a row of the read itself is complete enough to show and save, everything else is what you name.**

A `$select` that names fields also returns:

- the key;
- the currency or unit of an amount or quantity it names: the field that [`@db.amount.currency.ref`](./annotations#db-amount-currency-ref) or [`@db.unit.ref`](./annotations#db-unit-ref) of the amount points to;
- the [version token](./version-tokens) `__etag`, so a save of the row is checked for conflicts.

A `$select` that leaves out the currency or `__etag` (`{ currency_code: 0 }`, or `-currency_code` in a URL) is followed. The key always comes. What a service sends beyond the `$select` is left out.

Both ways in one `$select` are refused with `400`. The rows of a `$with` entry hold exactly the fields the entry's `$select` names. Name the key and the currency there yourself where you use them:

```ts
const items = await orderItems.query({
  controls: {
    $select: ["quantityKg", "unitPrice"], // also ID, currency_code, __etag
    $with: [{ name: "coffee", controls: { $select: ["ID", "price", "currency_code"] } }],
  },
});
```

On a Moost server:

- a table call of your own code (`space.getTable(X).findMany(…)`) adds nothing: it returns the fields its `$select` names;
- a currency or `__etag` that is hidden (`@db.writeOnly`, `hasField`) is not added;
- they are added before `transformProjection` runs, so a hook that returns a list of its own names them itself.

## What a row never holds {#what-a-row-holds}

- **A property the service sends but its `$metadata` does not declare** (an open type).
- **A field marked [`@db.ignore`](./annotations#db-ignore).** It is not asked for, a write [leaves it out](./writes#complex-values), and naming it in a query is refused as an unknown field.
- **A field marked [`@db.writeOnly`](https://db.atscript.dev/http/crud#write-only)**, over HTTP from a Moost server: callers may set it, never read it. The browser client returns it (see [Host differences](./limitations#host-differences)).
- **An optional complex value with nothing left to show**, because all its fields are hidden or empty: your code finds `undefined`, never `null`, so nobody can tell that a hidden value is there. A required one stays, as `{}`.

This holds for related rows, nested objects, value-help routes and the row an insert returns. An [operation](./operations-server#calling-them) that returns entities answers them cut the same way on a Moost server.

A type of your own with fewer properties than its entity set reads only those: the request names them in `$select`.

To hide a field from some users only, see [Your Own Rules](./own-rules#hide-fields).

## What `/meta` says

`/meta` describes a set, and Atscript UI builds its screens from it. On a Moost server:

- **Writes**: `crud` lists exactly the writes the set allows.
- **Filters**: `filterOps` lists the operators the service allows on each field. A request for anything else is refused with `400` before the service is called.
- **Reads**: `groupable` fields and the grouping controls are there only when the set can aggregate. The other query controls of Moost DB are all listed, also ones this set cannot answer: `$count` on a set that cannot count (its `/pages` work, with the count known so far). Such a request answers `400`. A mandatory filter is not marked.
- **`/pages` without `$sort`** is ordered by the key, and refused on a set whose key the service cannot sort by.
- **A view's** inherited fields have the entity set's capabilities, and each [computed field](./computed-columns) is `{ sortable: false, filterable: false, hostComputed: true, readOnly: true }`.

The browser client's `meta()` says more for the same set: see [Limitations](./limitations#host-differences).
