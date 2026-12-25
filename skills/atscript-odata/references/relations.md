# Relations

A navigation between two entity sets becomes an Atscript DB relation. Loading it with `$with` sends one OData request with `$expand`, on both hosts.

## Quick start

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

HTTP (Moost server): `GET /api/sales/OrderSet/query?$with=Items` — Atscript DB query syntax (atscript-db skill).

## Two kinds

| Generated                                    | When                                                                                                                   | `$with` | FK picker + filter | Written with the row |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------- | ------------------ | -------------------- |
| `@db.rel.FK` + `@db.rel.to` / `@db.rel.from` | referential constraint covers the target's whole key, FK props primitive with matching types, no inheritance hierarchy | yes     | yes                | see below            |
| `@db.rel.store`                              | every other navigation between two entity sets (incl. ones without a referential constraint)                           | yes     | no                 | refused              |

Navigations without exactly one target set (contained types) are not emitted (trailer). `/meta.relations[].direction`: `to`, `from`, or `store`.

## Rules of `$with`

| #   | Rule                                                                                                                                                                                                                                                                                          |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Every part of an entry reaches the service: filter (caller's and any a controller adds), `$select`, `$sort`, nested `$with`. What cannot be expressed is refused, never dropped.                                                                                                              |
| 2   | With a `$select` in the entry, related rows hold exactly the fields it names, at every depth, on both hosts → name their key where you use it. Without one they come whole. All of a row's related rows are read (the service's paging links are followed, within `maxPages`), on both hosts. |
| 3   | A relation filter that can never match (empty `$in`, e.g. a scope with no values) leaves the expansion out: every row gets `[]`/`null`. On v2 it is refused like any filtered relation.                                                                                                       |
| 4   | **OData v2**: only selection inside an expansion. A relation filter or sort — including a controller-added scope — is refused `400` `NOT_SUPPORTED` (browser `ClientError`), never sent unscoped.                                                                                             |
| 5   | `$skip` / `$limit` inside an entry: browser on v4 only (`$expand=Items($top=5)`); refused on v2 and by the server.                                                                                                                                                                            |
| 6   | Same service only ([invariants.md](invariants.md) #12).                                                                                                                                                                                                                                       |
| 7   | Expanded rows carry no `__etag`: read the row by key before editing.                                                                                                                                                                                                                          |
| 8   | Server: `transformFilter` scopes only the controller's own rows. Scope relations in `validateControls` by AND-ing into each `$with` entry ([server.md](server.md#your-own-base-class)).                                                                                                       |
| 9   | Sets with `sap:addressable="false"` are reached only through `$expand` from the parent: no controller, no screen of their own. Navigation-path reads (`OrderSet('1')/Items`) are not used.                                                                                                    |

## Filtering by a related row

Browser, v2 and v4: a dotted path through a to-one relation (`{ "Customer.City": "Boise" }` → `Customer/City eq 'Boise'`; TypeScript does not know it: cast the filter). Browser, v4 only: `$some`/`$none` → `any()` (to-many), a navigation path in `$filter` (to-one), guarded `(Nav ne null and Nav/x …)`; `$none` = `not (…)`. Server, v4: a table call (`findMany`, `count`, `aggregate()`) takes `$some`/`$none` on a **to-one** navigation → its path in `$filter` or in the `$apply` `filter()` (`space.getTable(OrderItem).aggregate({ filter: { order: { $some: { status_code: { $ne: "X" } } } }, … })` → `filter((order ne null and order/status_code ne 'X'))/groupby(…)`); a to-many one → `400` `REL_FILTER_NOT_SUPPORTED` (filter by the FK instead); v2 → refused too: filter by the FK. Over HTTP Moost DB answers `$some` `RELATION_NOT_FILTERABLE` unless the relation is `@db.rel.filterable` (your `annotate`); then scope it in `transformRelationFilter`, or a caller can learn about related rows outside the scope. Atscript DB answers a dotted path (`Customer.Country`) with its "use `$some`" hint.

## Relations in writes

| Host           | Behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| both           | A value in a `@db.rel.store` navigation is refused (`NAV_STORE_WRITE`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| browser client | Insert creates related entities through an FK navigation as one OData deep insert; related entities in update/replace → `UNSUPPORTED_DEEP_UPDATE`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Server         | Nested writes are split into one write per row and set (Atscript DB behavior): no deep insert, no rollback. Generated types declare no `@db.depth.limit` (`0`) → any related row in a `POST`/`PUT`/`PATCH` body, to-many or to-one, key-only too → `400` `DEPTH_EXCEEDED` at the relation, nothing sent; link by the foreign key. An `annotate` raises it: `@db.depth.limit 1` before `annotate Order {}`; the related set's own controller hooks (scope, `onWrite`, `guardWrite`) still do not run. A to-one row in your own table call needs no limit. To-many patches take `$insert`, `$update`, `$upsert`, `$remove`, `$replace` (an `$update` / `$remove` entry names the child's whole key); a `PUT` carries the whole list; without it the children stay as they are, `[]` removes them all. Order: parent, then child by child. An entry naming a child of another parent → `409` `CONFLICT`, nothing written; an `$update` / `$remove` key that itself names another parent too, stored or not (the others get the parent's key). A child that fails later, or whose set does not allow the write, leaves the parent and earlier children written: read again before repeating |

## References

| Domain | File                   | When                        |
| ------ | ---------------------- | --------------------------- |
| Writes | [writes.md](writes.md) | The rest of the write rules |
| Server | [server.md](server.md) | Scoping relations per user  |

## See also

- https://odata.atscript.dev/guide/relations · Atscript DB `$with`: https://db.atscript.dev/relations/loading
