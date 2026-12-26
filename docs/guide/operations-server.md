---
outline: deep
---

# Operations on a Moost Server

The OData plugin writes base classes with one method per operation of the service. Your controllers extend them, and the service's actions are on your server: as buttons on the tables, and as routes. You declare, guard and register every controller yourself.

## The controllers module

```ts
// atscript.config.ts
odataPlugin({
  services: [
    {
      name: "sales",
      metadata: "odata/sales.xml",
      language: "EN",
      controllers: { writable: ["OrderSet"] },
    },
  ],
});
```

It is written to `<name>.controllers.gen.ts` beside the `.as` file, on every build. Never edit it. It holds:

- **A base per entity set with bound operations**, named `<EntitySet>Base`, a db action per operation. The bases of the sets in `writable` extend `ODataTableController`, the others `ODataReadableController`.
- **The operations base of the service**, `<Service>OperationsBase`: a `POST` route per unbound operation.

All options: [`TODataPluginService`](/api/odata-plugin#todatapluginservice).

## What you write

```ts
// src/server/main.ts
import { TableController, provideDbSpace } from "@atscript/moost-db";
import { Controller, Inherit } from "moost";
import * as sales from "../odata/sales.as";
import { OrderSetBase, SalesOperationsBase } from "../odata/sales.controllers.gen";

provideDbSpace(space, "sales");

// The operations bound to orders, as db actions of the OrderSet controller.
@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends OrderSetBase {}

// The unbound operations, one POST route each.
@Inherit()
@Controller("api/sales/ops")
export class SalesOperations extends SalesOperationsBase {}
```

- **A set's controller** extends its base, with Moost DB's `@TableController` or `@ReadableController`. The space is registered under the service's name with `provideDbSpace` (see [Moost Server](./server#the-space)).
- **The operations controller** extends the operations base with Moost's [`@Controller(path)`](https://moost.org/moost/controllers) and [`@Inherit()`](https://moost.org/moost/subclassing#controller-inheritance). Without `@Inherit()` its routes are not bound.
- **Guards** on your class (`@Authenticate`, `@ArbacResource`, an interceptor) cover every inherited route. The generated bases have none of their own. A guard refuses before anything of the operation runs.

::: tip See it live
Retire, Stock value and Reprice all on [Coffees](https://moost.demo.odata.atscript.dev/coffees) in the Moost server app come from the generated `CoffeesBase`. Code: [`src/server/controllers.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/server/controllers.ts).
:::

## A generated method {#a-generated-method}

```ts
@Post("actions/ReleaseOrder")
@DbAction("ReleaseOrder", {
  label: "Release",
  maxIds: 50,
  queryTarget: { maxRows: 50 },
  requiredFields: ["Release_ac", "__etag"],
  disabled: (rows) => rows.map((row) => row.Release_ac === false),
  onDisabledRows: "skip",
})
@ODataOperation(ops.OrderSet.ReleaseOrder, { grouping: "isolated" })
op_ReleaseOrder(
  @DbActionRows() rows: Pick<T.Order, "OrderId" | "__etag">[],
  @InputForm(T.ReleaseOrderParams) params: T.ReleaseOrderParams,
): Promise<ODataRowsAnswer<T.Order>> {
  return this.runOperation({ rows, params });
}
```

Everything on it is Moost DB's own [action machinery](https://db.atscript.dev/http/actions), with options from the metadata:

| Part                                                                                                                                      | What it is                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@Post`](https://moost.org/webapp/routing#http-method-decorators), [`@DbAction`](https://db.atscript.dev/http/actions#method-decorators) | Moost's HTTP route of the method, and Moost DB's mark that makes it a db action                                                                                                          |
| `label`                                                                                                                                   | The operation's label (`sap:label`, `Common.Label`, or that of a `UI.DataFieldForAction` naming it), else its name                                                                       |
| `requiredFields`, `disabled`                                                                                                              | The availability check: the service's own path (v2 `sap:applicable-path`, v4 `Core.OperationAvailable`). A row it says `false` to is skipped; `null` is unknown, and the service decides |
| `__etag`                                                                                                                                  | Read for an operation that writes, on a set with a [version token](./version-tokens), and sent as `If-Match`                                                                             |
| [`@DbActionRows()`](https://db.atscript.dev/http/actions#row-injection)                                                                   | Hands the method the rows, read by their ids. [`@DbActionIDs()`](https://db.atscript.dev/http/actions#dbactionid-dbactionids) stands there when nothing has to be read                   |
| [`@InputForm`](https://db.atscript.dev/http/actions#input-form)                                                                           | The form, when the operation has parameters                                                                                                                                              |
| `queryTarget`                                                                                                                             | "All matching rows" in Atscript UI: see [Several Rows](./operations-rows)                                                                                                                |
| [`@ODataOperation`](/api/moost-odata#odataoperation)                                                                                      | Ours: the operation's handle, and how several rows are grouped                                                                                                                           |

## An action of your own on one row {#own-action}

An action you write yourself can call an operation of the service too, and do more around it. This one releases an order and tells the customer:

```ts
import { DbAction, DbActionRow, TableController } from "@atscript/moost-db";
import { ODataOperation } from "@atscript/moost-odata";
import { Post } from "@moostjs/event-http";
import { ops } from "../odata/sales.model.gen";

@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends OrderSetBase {
  @Post("actions/releaseAndTell")
  @DbAction("releaseAndTell", {
    label: "Release and tell the customer",
    requiredFields: ["CustomerId", "__etag"],
  })
  @ODataOperation(ops.OrderSet.ReleaseOrder)
  async releaseAndTell(
    @DbActionRow() order: Pick<sales.Order, "OrderId" | "CustomerId" | "__etag">,
  ) {
    const answer = await this.runOperation({ rows: [order], params: { Note: "Released" } });
    await tellCustomer(order.CustomerId, order.OrderId);
    return answer;
  }
}
```

- **[`@ODataOperation`](/api/moost-odata#odataoperation)** says which operation `runOperation` calls. `tellCustomer()` is yours.
- **`@DbActionRow()`** hands over the one row: its key and what `requiredFields` names. With `__etag` among them, the operation runs only on the order as it was read.
- **The answer** is that of an action on rows, for one row: `{ matched: 1, processed: 1, …, value: [order] }` ([Several Rows](./operations-rows#the-answer)). When the service refuses, `runOperation` throws, so the customer is not told, and the caller gets the service's message.
- **For several rows** take `@DbActionRows()` and hand all of them to one `runOperation`. From an action on one row, more than one is refused with a `500`, before any call.

## Calling them

```
POST /api/sales/OrderSet/actions/ReleaseOrder   { "ids": [{ "OrderId": "4500000001" }], "input": { "Note": "ok" } }
POST /api/sales/OrderSet/actions/CopyOrder      { "input": { "SourceOrder": "4500000001" } }
POST /api/sales/ops/GetPrice                     { "Material": "M-100" }
```

Atscript UI and `client.action(name, ids, input)` of `@atscript/db-client` send the first two.

| Step              | What happens                                                                                                                                                                                                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Guards            | Yours first: a caller they refuse gets your `401` or `403`                                                                                                                                                                                                                          |
| The build's check | An operation the live service no longer fits is refused (see [below](#when-the-service-changes))                                                                                                                                                                                    |
| Rows              | At most 50 ids; with an availability path or a token, one read of the key, the availability path and `__etag`. With an availability path, rows it says no to and rows that do not exist are skipped, none left `409`; without one, a missing row is `404`                           |
| Form or body      | Validated against the live `<Name>Params` type: Moost DB's `400` with the field paths                                                                                                                                                                                               |
| The call          | One call with the server's credentials and session, several rows one `$batch` (see [Several rows](./operations-rows)); on a call that writes (a v4 action, a v2 import that is not a `GET`) each row's `__etag` the row load read as `If-Match`                                     |
| The answer        | On rows, Moost DB's action target summary with one `value` per row (see [Several rows](./operations-rows)); on the table and on the operations base `{ value, message?, messages?, details? }`. The service's messages as texts (`message` the leading one) and as sent (`details`) |

- **The service's messages** are reported by field, as a write's: at the parameter they name, the field of the form, or at the property of the entity (see [Operations in Errors](./errors#operations)).
- **When a row changed** between the read of its `__etag` and the call, the answer is `409` `VERSION_MISMATCH` with the current token, or `404` when it is gone. Nothing is sent again.
- **Without a row read** on a set with a version token (see [Limitations](./operations#limitations)), the server reads the ETag right before the call, and again after a `412`: three attempts, then `503` `SERIALIZATION_FAILURE`. A row it does not find is `404`, and its call is not sent.
- **A function, and an operation on the collection**, changes no row you could name, so it sends `If-Match: *` on a set with a version token ("the entity exists"), which SAP CAP asks for. A `412` to it is a `404`.
- **An entity in the answer** holds [what a read of its set returns](./what-a-read-returns#what-a-row-holds). The hooks of your controller do not run on it: to hide more, [override the method](./operations-override) and cut `value`. A collection whose items have a `@db.writeOnly` member comes without that member. Your own server code gets the entity whole from [`callOperation`](/api/db-odata#odataspace).
- **`details` holds no `longtextUrl`**, the link to a message's long text: the page could not reach it.
- **A collection the service answers in pages** is read to its end, at most `maxPages` pages (default 100).

### From a Moost page

The buttons need no code. An unbound operation is called with `operationsClient`, typed by the same handles; it ships no OData code to the browser:

```ts
import { operationsClient } from "@atscript/moost-odata/client";
import { ops } from "./odata/sales.model.gen";

const salesOps = operationsClient("/api/sales/ops"); // the path of your operations controller
const { value: price } = await salesOps.call(ops.GetPrice, { Material: "M-100" });
```

It answers `{ value, message?, messages?, details? }`, and a failure throws `ClientError` or `TransportError` of `@atscript/db-client`. A handle of a bound operation is refused: that one is an action of its table. Options and signatures: [`operationsClient`](/api/moost-odata#operationsclient).

::: tip See it live
The [Moost server app](https://moost.demo.odata.atscript.dev/) calls Bestsellers on its Overview, and Receive beans… on [Coffees](https://moost.demo.odata.atscript.dev/coffees), through `roasteryOps = operationsClient("/api/roastery/ops", …)`. Code: [`src/ui/api.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/ui/api.ts) and [`src/ui/routes.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/ui/routes.ts).
:::

## When the service changes

A Moost server holds the live service to its build. At start, every operation of the build is compared with the live `$metadata`:

| The live service                                                                                                                                            | Verdict      | The action or route                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ---------------------------------------------------------- |
| Has it as before; or changed its labels, facets, result or v2 method; added an optional parameter; changed its grouping                                     | fits         | runs, on the live metadata                                 |
| Removed it, or bound it to something else                                                                                                                   | gone         | `404` `NOT_FOUND`, Moost DB's body                         |
| Removed, retyped or made required a parameter; added a required one; changed or dropped its availability path; overloads it alike; marks it never available | incompatible | `500`, logged: "… the build no longer fits it: rebuild it" |

- **Refused after your guards, before anything else**: no row is read, no call sent.
- **Hidden**: such an action is not in `/meta`, so the button is gone.
- **Reported**: the [drift report](./live-metadata#drift-report) lists the operations added, removed and incompatible, with the reason (`ReleaseOrder: parameter Note Edm.String → Edm.Int32`).
- **An operation only the live service has** is reported, and served after a rebuild.
