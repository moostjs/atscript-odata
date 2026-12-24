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

| Kind                   | Loads with `$with` | Gives a foreign-key value help and filter | Written with the row              |
| ---------------------- | ------------------ | ----------------------------------------- | --------------------------------- |
| `@db.rel.to` / `.from` | yes                | yes                                       | see [below](#relations-in-writes) |
| `@db.rel.store`        | yes                | no                                        | never: a value is refused         |

A navigation without exactly one target table (to a type no entity set serves, such as a contained one) is not emitted and is listed in the trailer of the generated [`.as` file](./atscript-primer#atscript).

`/meta`, the description of a set that Atscript UI reads, lists the relations with their `direction`: `to` and `from` over a foreign key, `store` for one without.

## Rules of `$with`

- **Every part of an entry reaches the service**: the relation's filter (the caller's, and any a controller adds), its `$select`, its `$sort` and its nested `$with`. Nothing in an entry is dropped: what the service cannot express is refused.
- **A related row holds what its entry selects.** With a `$select` in the entry, the rows hold exactly the fields it names, at every depth, on both hosts. Where you use the key of the related rows, name it: `$select: ["OrderId", "ItemNo"]`. See [What a `$select` returns](./server#select).
- **A filter that can never match** (an empty `$in`, for example a scope with no values for this user) leaves the relation out of the request on both hosts: every row has it empty, `[]` or `null`. Nothing like `$filter=false` is sent. On OData v2 it is refused like any filtered relation.
- **OData v2** has no options inside an expansion except the selection (written `Items/ItemNo` in the root `$select`). A filter or a sort of a relation, a scope added by a controller included, is refused before any request with `400` `NOT_SUPPORTED` on both hosts (browser: a `ClientError`). It is never sent unscoped.
- **Related rows come whole.** A service may send only the first page of a row's related rows, with a link to the next one. Both hosts follow these links, at every depth, within the page limit of the read (`maxPages`, default 100 pages); past it the read fails.
- **Paging inside `$with` works in the browser on OData v4 only**: `$skip` and `$limit` in an entry become `$skip` and `$top` of the expansion (`$expand=Items($top=5)`). A Moost server refuses them, and so does the browser on OData v2, which has no words for it.
- **One service.** A relation is read only to an entity set of the same service.
- **No version token on related rows.** The ETag of an expanded entity is not read; read the row itself to get its token.

## Relations in writes

- **A value in a `@db.rel.store` navigation is refused** on every write (`NAV_STORE_WRITE`), on both hosts.
- **The browser client** creates the related entities of an insert with it, through a navigation with a foreign key, as one OData deep insert. Related entities in an update or replace are refused (`UNSUPPORTED_DEEP_UPDATE`).
- **The server** splits a nested write into one write per row and entity set, as Atscript DB does on every adapter: no OData deep insert, and no rollback ([below](#nested-writes)). Atscript DB takes a nested write only as deep as the type's [`@db.depth.limit`](./annotations#db-depth-limit) allows, and a generated type declares none (`0`): a request that carries related rows is refused with `400` `DEPTH_EXCEEDED` ("Nested write depth 1 exceeds declared @db.depth.limit 0 at 'Items'") before anything is sent. That holds for the rows of a to-many relation and for the one of a to-one (`{ "OrderId": "1", "Customer": { "City": "Oslo" } }`), even when it holds only its key: link a row by its foreign key (`"CustomerId": "C1"`). To allow related rows, raise the limit in an [`annotate` block](./atscript-primer#how-atscript-odata-uses-it) the server imports:

```atscript
// src/odata/sales-ui.as
import { Order } from './sales'

@db.depth.limit 1   // the order and its items, one level down
annotate Order {}   // on Order itself, no field entries
```

::: warning The limit opens the related sets to the caller
Whoever may write the order may then write every row its relations reach, one level down, and no hook of the related set's own controller runs: no scope, no `onWrite`, no `guardWrite`. Refuse the relations you don't want in the `onWrite` of the controller that takes the request.
:::

### What a nested write sends {#nested-writes}

A patch names what happens to the children, a replace (`PUT`) carries the list the parent has afterwards:

```ts
await orders.updateOne({
  OrderId: "1",
  Note: "Call first",
  Items: {
    $insert: [{ ItemNo: "30", Quantity: 1 }], // a new item
    $update: [{ OrderId: "1", ItemNo: "10", Quantity: 5 }], // the named fields of an item
    $remove: [{ OrderId: "1", ItemNo: "20" }], // delete an item
  }, // also $upsert (update or insert) and $replace (the whole list, as a PUT)
});
```

An `$update` and a `$remove` entry names the whole key of its child, here `OrderId` and `ItemNo`. A `PUT` without the list leaves the children as they are; one with an empty list removes them all.

The server writes the parent first, then each child, one request after the other. A child is written only while it belongs to this parent:

- An entry that names a child of another parent is refused with `409` `CONFLICT` before anything is written. So is an `$update` or `$remove` entry whose key itself names another parent (`OrderId: "2"` in a write of order 1), stored or not. In the other entries the server fills in the parent's key.
- Right before a child is updated, replaced or deleted, the server reads it by its key and foreign key, unless the foreign key is part of the key. One that went to another parent in between is not written: an update or replace answers `409`.

**There is no rollback.** When a child fails, the parent and the children before it stay written. That includes a child the service does not take at all (its entity set allows no update, or the entry uses `$inc`), and a `409` for a child that changed in between, although its message says that nothing was written. Read the parent with its children again before you repeat the write.

A to-one row in a table call of your own code needs no limit. The browser client needs none either: its deep insert is one OData request.

See [Writes and Concurrency](./writes) for the rest of the write rules.

## Filtering by a related row

The browser client filters by a related row on OData v4: `$some` and `$none` become `any()` (negated for `$none`) on a to-many navigation and a navigation path in `$filter` on a to-one, guarded by the related entity's presence (`(Customer ne null and Customer/Country eq 'NO')`, so a row without one never matches; `$none` is its negation). OData v2 has no such filter.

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

## DOs and DON'Ts

- Load related rows with `$with` — don't read them with a second query per row.
- Scope a relation in `validateControls` on the server, by conjoining the scope into the `$with` entry — `transformFilter` scopes only the controller's own rows. See [Moost Server](./server#your-own-base-class).
- On OData v2, keep relations unfiltered and unsorted, or filter the root by a to-one path instead — don't expect a scoped expansion.
- Read a row by its key to edit it — don't take the version token from an expanded row; it has none.

## See also

- [Atscript DB relations](https://db.atscript.dev/relations/): the annotations and the `$with` model.
- [Value Helps](./value-helps): foreign keys give value helps the same way.
- [Limitations](./limitations).
