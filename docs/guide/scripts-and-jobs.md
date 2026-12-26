---
outline: deep
---

# Scripts and Jobs

A script or a job reads and writes the service through the same space as your server, without Moost:

```ts
import { createODataSpace } from "@atscript/db-odata";
import { basicAuth } from "@atscript/moost-odata";
import * as sales from "./odata/sales.as";
import { model } from "./odata/sales.model.gen";

const space = createODataSpace({
  baseUrl: "https://my-gateway.example.com/sap/opu/odata/sap/ZDEMO_ORDERS_SRV",
  query: { "sap-client": "100" },
  model,
  types: sales,
  init: basicAuth({ user: process.env.ODATA_USER!, password: process.env.ODATA_PASSWORD! }),
});
await space.connect();

const orders = space.getTable(sales.Order);
const open = await orders.findMany({
  filter: { Status: "O" },
  controls: { $sort: { OrderDate: -1 }, $limit: 100, $with: [{ name: "Items" }] },
});
await orders.updateOne({ OrderId: "4500000001", Status: "R" });
```

- **`findMany`** is Atscript DB's read: a filter, then controls for sorting, paging and `$with`, which loads related rows (OData's `$expand`, see [Relations](./relations)).
- **Every call** goes with `init`'s credentials and the session the space keeps for them, as a controller's would ([Credentials and Sessions](./credentials-sessions)).
- **A failure** is the same `DbError` a controller answers with ([Errors](./errors#server-answers)).

## Call an operation {#call-an-operation}

`space.callOperation()` runs an [operation](./operations) by its handle of `ops`:

```ts
import { ops } from "./odata/sales.model.gen";

// params required as the operation requires them; value typed as its result
const answer = await space.callOperation({
  operation: ops.GetPrice,
  params: { Material: "M-100" },
});
```

One only the live service has goes by its name, untyped, with `space.callOperationByName()`.

An operation on rows takes them in `rows`. On a set with an owner, see below.

What the compiler checks in these calls, and what it does not: [Type Safety](./type-safety). All methods: [`ODataSpace`](/api/db-odata#odataspace).

## Rows that belong to an owner {#row-owner}

On a set with [`@db.table.ownedBy`](./own-rules#row-owner), a script says whose rows it means. Without that, every read and write throws `OWNER_MISSING`, before any request:

```ts
import "./odata/sales-rules.as"; // before connect()

const mine = space.getTable(sales.Order).of("1000"); // the orders of organization 1000
await mine.findMany({ filter: { Status: "O" }, controls: {} });

const org = space.of({ SalesOrg: "1000" }); // the whole space for one owner
await org.getTable(sales.Order).updateOne({ OrderId: "4500000001", Status: "R" });

const every = space.getTable(sales.Order).ofAll(); // the orders of all, on purpose
```

An owner that is a text needs [`@db.column.collate 'binary'`](./own-rules#exact-owner) here too. Without it the first read or write of the table throws, before any request.

`space.callOperation()` does not know whose rows it is given, so it refuses `rows` of such a set with `OWNER_MISSING`. Read the rows of the owner, then call the operation through the adapter of `ofAll()`, which runs on every row you hand it:

```ts
import type { ODataAdapter } from "@atscript/db-odata";

const rows = await mine.findMany({ filter: { Status: "O" }, controls: {} });
const adapter = space.getTable(sales.Order).ofAll().dbAdapter as ODataAdapter;
await adapter.callOperation({ operation: ops.OrderSet.ReleaseOrder, rows });
```
