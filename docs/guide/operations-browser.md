---
outline: deep
---

# Operations in the Browser

The browser client offers the operations the live service has, and nothing has to be declared. An Atscript UI table shows the ones of its set as buttons; your code calls any of them, typed.

```ts
import { createODataClientFactory } from "@atscript/odata-client";
import * as sales from "./odata/sales.as";
import { model, ops } from "./odata/sales.model.gen";

export const odata = createODataClientFactory({
  services: [{ baseUrl: "/sap/opu/odata/sap/ZDEMO_ORDERS_SRV", model, types: sales }],
});

// Typed by the handle: its parameters, its result.
const { value: price } = await odata.call(ops.GetPrice, { params: { Material: "M-100" } });

// On a row as read: its key, and its __etag as If-Match.
const order = await odata.client(sales.Order).one("4500000001");
await odata.call(ops.OrderSet.ReleaseOrder, { row: order!, params: { Note: "ok" } });
```

## Actions in Atscript UI

An operation on rows shows on each row and on the selection, one on the table in the toolbar, with a form where it takes parameters. Atscript UI calls them through the client; the app writes nothing.

- **The label** is the service's, or yours: a [`@meta.label`](./annotations#meta-label) on the `<Name>Params` type in an [`annotate` block](./atscript-primer#how-atscript-odata-uses-it). Without one it is the operation's name.
- **To leave one out of the app**, name it in the plugin's `operations.exclude`. To keep it off one screen, use Atscript UI's `:row-actions` policy (`{ exclude: ["ReleaseOrder"] }`, or `include`).
- **The answer** is the one of a Moost server. Atscript UI shows its `message` and refreshes the table.
- **Several rows** go out as one `$batch`: see [Several Rows](./operations-rows). Every given row is sent, so `skipped` is always empty.
- **On a set with a version token**, an operation that writes first reads the tokens of the rows, and sends each as `If-Match`. A row it does not find is `404` `NOT_FOUND`; one that changed since is a `VersionMismatchError` with the current token.

::: tip See it live
On [Coffees](https://browser.demo.odata.atscript.dev/coffees) in the browser app: Retire and Stock value in a row's menu, Reprice all in the toolbar. On [Orders](https://browser.demo.odata.atscript.dev/orders), each order offers the actions its status allows. Code: [`ListScreen.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/screens/ListScreen.vue).
:::

### Availability

The service's availability (v2 `sap:applicable-path`, v4 `Core.OperationAvailable`) is passed on as a hint: Atscript UI offers a row action only where the service says it applies (`$actions` on its reads), and `availableActions(id)` answers it for one row. `null` or a missing value is unknown, and the action is offered. Nothing is filtered or refused by it: every call goes to the service, which decides.

### The client's members {#client-members}

| `Client` member                             | `ODataClient`                                                                                                                                                                               |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `meta().actions`                            | One per operation of the live service bound to the set's type: its local name (the key in `ops`), `rows` or `table`, `processor: "backend"`, the label, `inputForm` where it has parameters |
| `getActionForm(name)`                       | Its live `<Name>Params` type                                                                                                                                                                |
| `action(name, ids, input)`                  | Validates `input` against that type, reads the rows' tokens, calls the operation: several rows as one `$batch` by the live grouping                                                         |
| `availableActions(id)`                      | The row actions the service offers on one row: one read of the key and the availability paths                                                                                               |
| `$actions` on `query()`, `pages()`, `one()` | `$actions` on each row: the row actions the service offers on it                                                                                                                            |
| `actionOnQuery()`, `countActionTarget()`    | Reject: `ClientError` 400 `NOT_SUPPORTED`                                                                                                                                                   |

## Calling an operation

`odata.call(handle, input?, options?)` calls one by its handle of `ops`:

| `input`  | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `params` | The parameters, validated against the operation's live `<Name>Params` type: `ClientValidationError` before any call                                                                                                                                                                                                                                                                                                         |
| `row`    | An operation on rows: the row as read, its key and its `__etag`. On a call that writes (a v4 action, a v2 import that is not a `GET`) the token goes as `If-Match` (a `412` on it is a `VersionMismatchError`), and a row without one has the ETag read first (last-write-wins; a row that read does not find is `ClientError` 404 `NOT_FOUND`, never called); a function sends `If-Match: *` on a set with a version token |
| `extra`  | OData v2 only: parameters the import does not declare, sent untyped. Set them in code; OData v4 refuses them (`UNKNOWN_PARAMETER`)                                                                                                                                                                                                                                                                                          |

It answers `{ value, message?, messages?, details? }`, `value` what the operation returned. The handle types the call: a missing parameter, a missing `row`, or a `row` where none belongs is a compile error (see [Type Safety](./type-safety)).

| Option         | Meaning                                                                                                  |
| -------------- | -------------------------------------------------------------------------------------------------------- |
| `signal`       | Aborts the call                                                                                          |
| `locale`       | Sent as `Accept-Language`, so the service's messages come in it ([Locale](./browser-client#locale))      |
| `batch: false` | The call goes out alone, not in the `$batch` of the calls made at the same time ([Batching](./batching)) |

An operation only the live service has is called by its name, untyped:

```ts
await odata.callByName("Z_RECALC", { params: { Plant: "1000" } }); // the factory's only service
await odata.callByName("ZSALES.release", { entitySet: "Orders", row, params }); // a v4 bound one: its qualified name
await odata.callByName({ service: "sales", operation: "Z_RECALC" }, { params }); // with several services
```

`call()` refuses a name with an error that points to `callByName()`.

::: tip See it live
Bestsellers on the [Overview](https://browser.demo.odata.atscript.dev/) is an unbound function, `odata.call(ops.bestsellers, …)`; Receive beans… in a coffee's row menu on [Coffees](https://browser.demo.odata.atscript.dev/coffees) is an unbound action, `odata.call(ops.receiveBeans, …)` from a dialog typed by its parameters. Both in the browser app. Code: [`OverviewScreen.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/screens/OverviewScreen.vue) and [`src/routes.ts`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/routes.ts).
:::

## When the service changes {#when-the-service-changes-in-the-browser}

The browser runs on the live service as it is:

| The live service                              | In the browser                                                                                          |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Has an operation the build does not know      | Listed and callable: its action, form and availability come from the live `$metadata`; untyped          |
| Changed one (parameters, label, availability) | Follows the live service                                                                                |
| Dropped one                                   | Not listed; a typed handle of it fails when called: `ClientError` 400, `UNKNOWN_OPERATION` on the entry |
