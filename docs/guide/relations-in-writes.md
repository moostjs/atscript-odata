---
outline: deep
---

# Relations in Writes

You save an order together with its items. In the browser that is one request for a new order; a Moost server writes the rows one after the other, and needs your permission in the model.

|                                                                       | Browser client                                                 | Moost server                                                          |
| --------------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------- |
| Related rows in an insert                                             | One OData deep insert, through a navigation with a foreign key | One write per row and entity set, as deep as `@db.depth.limit` allows |
| Related rows in an update or replace                                  | Refused: `INVALID_QUERY`, entry `UNSUPPORTED_DEEP_UPDATE`      | The same                                                              |
| A value in a [`@db.rel.store`](./annotations#db-rel-store) navigation | Refused: `NAV_STORE_WRITE`                                     | Refused: `NAV_STORE_WRITE`                                            |

## Allow them on a Moost server {#depth-limit}

A generated type allows no related rows. A request that carries some is refused with `400` `DEPTH_EXCEEDED` before anything is sent, also for a to-one relation that holds only its key: link a row by its foreign key instead (`"CustomerId": "C1"`). To allow them, raise [`@db.depth.limit`](./annotations#db-depth-limit) in an [`annotate` block](./atscript-primer#how-atscript-odata-uses-it) the server imports:

```atscript
// src/odata/sales-ui.as
import { Order } from './sales'

@db.depth.limit 1   // the order and its items, one level down
annotate Order {}   // on Order itself, no field entries
```

::: warning The limit opens the related sets to the caller
Whoever may write the order may then write every row its relations reach, one level down, and no hook of the related set's own controller runs: no scope, no `onWrite`, no `guardWrite`. Refuse the relations you don't want in the `onWrite` of the controller that takes the request.
:::

A to-one row in a table call of your own code needs no limit.

## What a nested write sends {#nested-writes}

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

**There is no rollback.** When a child fails, the parent and the children before it stay written. That includes a child the service does not take at all (its entity set allows no update, or the entry uses `$inc`), and a `409` for a child that changed in between. Read the parent with its children again before you repeat the write.
