---
outline: deep
---

# Operations

A service can offer more than reading and writing: "release this order", "copy it", "get a price". OData calls these actions, functions and function imports. Atscript OData finds them in the service's metadata. The ones that belong to an entity set become buttons on its table in Atscript UI, with a form for their parameters. The others you call from code, with typed parameters and a typed result.

## In the browser {#browser}

Nothing to declare: an Atscript UI table shows the operations of its set. In code, `odata.call` calls one by its handle in `ops`, which the generated model module exports:

```ts
import { odata } from "./odata";
import { ops } from "./odata/sales.model.gen";

const { value: price } = await odata.call(ops.GetPrice, { params: { Material: "M-100" } });
```

More in [Operations in the Browser](./operations-browser).

## On a Moost server {#server}

Ask the OData plugin for the controllers module (`controllers: true` in `atscript.config.ts`). It writes base classes that your controllers extend:

```ts
@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends OrderSetBase {}
```

The table of `OrderSet` then shows the operations of an order as buttons, and an unbound one is a route: `POST /api/sales/ops/GetPrice`. More in [Operations on a Moost Server](./operations-server).

## What becomes what

A **db action** is Moost DB's word for a named operation of a table, which `/meta` lists and Atscript UI shows as a button.

| In the service                                                                                                             | On the Moost server                                                                                    | In the browser                                |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| An OData v4 action or function bound to an entity; an OData v2 import with `sap:action-for` whose parameters cover the key | A db action on **rows** of each set of the type: the row's key fills the call, the form holds the rest | The same db action, on the set's client       |
| An OData v4 action or function bound to the collection; a v2 `sap:action-for` import that does not cover the key           | A db action on the **table**, the whole parameter list as its form                                     | The same db action, on the set's client       |
| An unbound function import, action import or function import                                                               | A **route** of the service's operations base: `POST`, the parameters as the JSON body, no UI           | `odata.call(ops.GetPrice, { params })`, no UI |
| A draft lifecycle operation (a write runs it: see [Draft-enabled Sets](./drafts)); one the service marks never available   | Nothing                                                                                                | Nothing                                       |

Each operation has a generated `<Name>Params` type, its form, and a typed handle in `ops` (see [What Is Generated](./what-is-generated#operations)).

## Limitations

- No value help on parameters, no confirmation text (`Common.IsActionCritical`), and no question before the rows of a run that are skipped.
- An availability path no row can be checked by (one of a v2 import on the table, one that names no Boolean) is listed in the trailer of the generated file and not used.
- Few OData v2 imports carry a label: the others show their name. [Give them one](./operations-override).
- A set whose reads must filter on a property outside its key (`sap:required-in-filter`, `Capabilities.FilterRestrictions.RequiredProperties`) cannot have its rows read by key: on a Moost server its actions get no availability check, and read the ETag right before the call.
- SAP® Gateway on OData v2 refuses a changeset of more than one operation unless the service's DPC redefines `CHANGESET_BEGIN`. A run applied all or none can then be refused there as a whole.

## Next steps

- [Operations on a Moost Server](./operations-server): what the module holds, how a call runs.
- [Operations in the Browser](./operations-browser): buttons, forms and typed calls.
- [Several Rows](./operations-rows): what one action on a selection sends and answers.
- [Change a Generated Operation](./operations-override): label, guard, grouping, leaving one out.
