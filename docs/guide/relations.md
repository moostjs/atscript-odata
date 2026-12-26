---
outline: deep
---

# Relations

A navigation between two entity sets becomes an Atscript DB relation. Loading it with `$with`, Atscript DB's control for related rows, sends one OData request with `$expand`, on both hosts, and every row comes back with its related rows under the navigation's name.

```ts
// Moost server: an Atscript DB table; browser: an ODataClient (query, pages, one)
await orders.findMany({
  filter: { CustomerId: "C0001" },
  controls: {
    $select: ["OrderId", "OrderDate"],
    $with: [{ name: "Items", filter: { Product: "HT-1000" }, controls: { $select: ["ItemNo"] } }],
  },
});
// v4: Orders?$filter=CustomerId eq 'C0001'&$select=OrderId,OrderDate
//       &$expand=Items($filter=Product eq 'HT-1000';$select=ItemNo,OrderId)
```

Over HTTP it is the query syntax of Atscript DB: `GET /api/sales/OrderSet/query?$with=Items`. See [loading relations](https://db.atscript.dev/relations/loading) for the shape of `$with`.

::: tip See it live
The items of [order 1091](https://browser.demo.odata.atscript.dev/orders/1091) in the browser app are a table held to the order. Code: [`OrderScreen.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/screens/OrderScreen.vue).
:::

## Two kinds of relation

The generator decides per navigation:

**A foreign-key relation** when the service's referential constraint is a foreign key Atscript DB accepts: it covers the target's whole key, the foreign-key properties are primitive properties of the dependent type with matching types, and neither type takes part in an OData inheritance hierarchy. The properties get [`@db.rel.FK`](./annotations#db-rel-fk), the navigation [`@db.rel.to`](./annotations#db-rel-to) (to the principal) or [`@db.rel.from`](./annotations#db-rel-from) (to the dependents):

```atscript
export interface Order {
    // …
    @meta.label 'Items'
    @db.rel.from              // the items that point here
    Items?: OrderItem[]
}

export interface OrderItem {
    @meta.id                  // the key: OrderId and ItemNo
    @meta.label 'Order'
    @db.rel.FK                // a foreign key, typed as
    OrderId: Order.OrderId    // the order's key

    @meta.id
    ItemNo: string

    @db.rel.to                // the one order it points to
    Order?: Order
}
```

**A relation without a foreign key** ([`@db.rel.store`](./annotations#db-rel-store)) for every other navigation between two entity sets, the ones without any referential constraint included (the public Northwind v4 and TripPin services declare none). The service correlates the rows when it expands the navigation:

```atscript
@db.rel.store
Supplier?: Supplier
```

| Kind                   | Loads with `$with` | Gives a foreign-key value help and filter | Written with the row                             |
| ---------------------- | ------------------ | ----------------------------------------- | ------------------------------------------------ |
| `@db.rel.to` / `.from` | yes                | yes                                       | see [Relations in Writes](./relations-in-writes) |
| `@db.rel.store`        | yes                | no                                        | never: a value is refused                        |

A navigation without exactly one target table (to a type no entity set serves, such as a contained one) is not emitted and is listed in the trailer of the generated [`.as` file](./atscript-primer#atscript).

`/meta`, the description of a set that Atscript UI reads, lists the relations with their `direction`: `to` and `from` over a foreign key, `store` for one without.

## Rules of `$with`

- **Every part of an entry reaches the service**: the relation's filter (the caller's, and any a controller adds), its `$select`, its `$sort` and its nested `$with`. Nothing in an entry is dropped: what the service cannot express is refused.
- **A related row holds what its entry selects.** With a `$select` in the entry, the rows hold exactly the fields it names, at every depth, on both hosts. Where you use the key of the related rows, name it: `$select: ["OrderId", "ItemNo"]`. See [What a `$select` returns](./what-a-read-returns#select).
- **A filter that can never match** (an empty `$in`, for example a scope with no values for this user) leaves the relation out of the request on both hosts: every row has it empty, `[]` or `null`. Nothing like `$filter=false` is sent. On OData v2 a to-many relation with one is refused like any with a filter.
- **A filter on a to-one relation is a request of its own**, on OData v4 and v2. The OData standard does not say what `$filter` means in the expansion of a single row, and a service may ignore it. So the rows are read first, then the related entity set is asked which of their related rows match (`Customers?$filter=(Country eq 'DE' and (CustomerId eq 'C1' or CustomerId eq 'C2'))&$select=CustomerId`), in the same session and language. The others are `null`. More than 50 keys go as several such questions in one `$batch`. Without a related row there is no second request. If the service refuses it, for example because the user may not read that entity set, the whole read fails.
- **Rows with an owner.** On a Moost server, `$with` brings the related rows of the request's owner only, from every set that names its owner ([Rows that belong to an owner](./own-rules#row-owner)). It is such a filter, so the rules here hold for it.
- **The related entity set has to answer that**: one that cannot be read directly, or not be filtered by its key, refuses a filter on the relation before any request, `400` on both hosts. Read the relation without a filter there.
- **OData v2** has no options inside an expansion except the selection (written `Items/ItemNo` in the root `$select`). A filter on a to-many relation and a sort of any relation, a scope added by a controller included, are refused before any request with `400` `NOT_SUPPORTED` on both hosts (browser: a `ClientError`), never sent without them. Read the related entity set itself instead, filtered by its foreign key too: `OrderItems` with `{ OrderId: "1", SalesOrg: "1000" }`.
- **Related rows come whole.** A service may send only the first page of a row's related rows, with a link to the next one. Both hosts follow these links, at every depth, within the page limit of the read (`maxPages`, default 100 pages); past it the read fails.
- **Paging inside `$with` works in the browser on OData v4 only**: `$skip` and `$limit` in an entry become `$skip` and `$top` of the expansion (`$expand=Items($top=5)`). A Moost server refuses them, and so does the browser on OData v2, which has no words for it.
- **One service.** A relation is read only to an entity set of the same service.
- **No version token on related rows.** The ETag of an expanded entity is not read; read the row itself to get its token.

## Relations in writes

Related rows can be written with their parent, in one insert in the browser, level by level on a Moost server: see [Relations in Writes](./relations-in-writes).

## Filtering by a related row

The browser client filters by a related row on OData v4: `$some` and `$none` become `any()` (negated for `$none`) on a to-many navigation and a navigation path in `$filter` on a to-one, guarded by the related entity's presence (`(Customer ne null and Customer/Country eq 'NO')`, so a row without one never matches; `$none` is its negation). OData v2 has no `$some` or `$none`. There, and on v4, the browser client also takes a path through a to-one relation: `{ "Customer.City": "Boise" }` sends `$filter=Customer/City eq 'Boise'`. TypeScript does not know these paths: cast the filter.

The server filters a table call by a related row of a **to-one** navigation, on OData v4: `findMany`, `count` and `aggregate()` send the navigation path, in `$filter` or in the `filter()` of the `$apply`.

```ts
// Kilograms ordered per coffee, cancelled orders left out:
// OrderItems?$apply=filter((order ne null and order/status_code ne 'X'))/groupby((coffee_ID),aggregate(quantityKg with sum as kg))
const ordered = await space.getTable(roastery.OrderItem).aggregate({
  filter: { order: { $some: { status_code: { $ne: "X" } } } },
  controls: {
    $groupBy: ["coffee_ID"],
    $select: ["coffee_ID", { $fn: "sum", $field: "quantityKg", $as: "kg" }],
  },
});
```

A predicate on a to-many navigation is refused with `400` `REL_FILTER_NOT_SUPPORTED`: filter by the foreign key instead, or read the related set first. A dotted path (`{ "Customer.Country": "NO" }`) gets Atscript DB's message that it is a navigation path and to use `{ Customer: { $some: … } }`. Over HTTP, Moost DB answers `$some` in the URL with `RELATION_NOT_FILTERABLE` unless the relation is annotated [`@db.rel.filterable`](./annotations#db-rel-filterable) (in an `annotate` block of yours). See [Limitations](./limitations#host-differences).

## Entity sets reached only through a navigation

A set the service declares not addressable (OData v2 `sap:addressable="false"`) cannot be read on its own. Reach it through `$expand` from its parent, and do not give it a controller or a screen of its own. Reads through a navigation path (`OrderSet('1')/Items`) are not used.

## See also

- [Atscript DB relations](https://db.atscript.dev/relations/): the annotations and the `$with` model.
- [Value Helps](./value-helps): foreign keys give value helps the same way.
- [Limitations](./limitations).
