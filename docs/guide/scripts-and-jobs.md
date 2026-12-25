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

What the compiler checks in these calls, and what it does not: [Type Safety](./type-safety). All methods: [`ODataSpace`](/api/db-odata#odataspace).
