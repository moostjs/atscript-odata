---
outline: deep
---

# Change a Generated Operation

The generated bases follow the service. To give an action another label, a guard of its own, or to leave it out, override its method in your controller, where a method's own decorators [win over the base's](https://moost.org/moost/subclassing#overriding-decorated-methods):

```ts
@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends OrderSetBase {
  // Another guard on one action, kept beside the class's: route, action and form stay.
  @Authenticate(approvers)
  override op_ReleaseOrder(...args: Parameters<OrderSetBase["op_ReleaseOrder"]>) {
    audit(args[0]);
    return super.op_ReleaseOrder(...args);
  }

  // Not served: no route, not in /meta.
  @Inherit(false)
  override op_CopyOrder(): never {
    throw new Error("not served");
  }
}

@Inherit()
@Controller("api/sales/ops")
export class SalesOperations extends SalesOperationsBase {
  // OData v2: a parameter the import does not declare, set in code.
  override op_GetPrice(params: sales.GetPriceParams) {
    return this.runOperation<string>({ params, extra: { Context: "SD" } });
  }
}
```

An override without decorators keeps the route, the action and the form of the base.

- **Leave one out for good** with `operations.exclude` in the plugin, or `@Inherit(false)` as above. Hide one per user with Moost DB's [`allowedActions`](https://db.atscript.dev/http/meta-hooks#allowedactions) or [`applyMetaOverlay`](https://db.atscript.dev/http/meta-hooks#applymetaoverlay). Icon and intent go through `buildActions`.
- **`extra`** (OData v2 only) sends parameters the import does not declare, untyped. Set them in code: never pass on what a request sent.
- **An override of `prepareRequest`** calls `await super.prepareRequest(ctx)` first: the check of the build's operations runs there. One that forgets still gets the operation refused, but after the rows were read.

## Another label or availability {#relabel}

Put an `@DbAction` with the same name on the override and write only what changes. The rest comes from the base. Another label:

```ts
@DbAction("ReleaseOrder", { label: "Release for delivery" })
override op_ReleaseOrder(...args: Parameters<OrderSetBase["op_ReleaseOrder"]>) {
  return super.op_ReleaseOrder(...args);
}
```

An availability rule of your own is `disabled`, with the fields it reads in `requiredFields`. Here only open orders can be released, and the service's own condition stays:

```ts
import { DbAction, perRow } from "@atscript/moost-db";

@DbAction<typeof sales.Order, ["Release_ac", "Status"]>("ReleaseOrder", {
  requiredFields: ["Release_ac", "Status"],
  disabled: perRow((order) => order.Release_ac === false || order.Status !== "O"),
})
override op_ReleaseOrder(...args: Parameters<OrderSetBase["op_ReleaseOrder"]>) {
  return super.op_ReleaseOrder(...args);
}
```

- **One rule counts: the last one given.** Your `disabled` replaces the base's, so repeat its condition if it should stay. Without a `disabled` of your own, the base's rule stays.
- **`requiredFields` add up.** Name what your rule reads; what the base's method needs, such as `__etag`, is still read.
- **To switch something off, write it:** `disabled: perRow(() => false)` or `queryTarget: false`.

More on this in Atscript DB: [Change an action in a subclass](https://db.atscript.dev/http/action-reference#overrides).

## All rows or none {#regroup}

**Regroup** with `@ODataOperation(handle, { grouping: "changeSet" })` on the override. The usual case is an OData v2 service, whose metadata states no grouping:

```ts
@ODataOperation(ops.OrderSet.ReleaseOrder, { grouping: "changeSet" })
override op_ReleaseOrder(...args: Parameters<OrderSetBase["op_ReleaseOrder"]>) {
  return super.op_ReleaseOrder(...args);
}
```

## A button over an unbound operation

An unbound operation has no button of its own. To offer one on a row or in the toolbar, add a db action to your table controller that calls it:

```ts
import { DbAction, DbActionRow, InputForm, TableController } from "@atscript/moost-db";
import { ODataOperation } from "@atscript/moost-odata";
import { Post } from "@moostjs/event-http";
import { ops } from "../odata/sales.model.gen";

@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends OrderSetBase {
  @Post("actions/recalc")
  @DbAction("recalc", { label: "Recalculate" })
  @ODataOperation(ops.RecalcOrder)
  recalc(
    @DbActionRow() row: Pick<sales.Order, "OrderId">,
    @InputForm(RecalcForm) form: RecalcForm,
  ) {
    return this.runOperation({ params: { ...form, OrderId: row.OrderId } });
  }
}
```

`RecalcForm` is an `.as` interface of your own: the form without the key. The row holds the key only: `@DbActionRow()` loads the id columns and what `requiredFields` names. For a toolbar button, leave out `@DbActionRow()` and take `@InputForm(sales.RecalcOrderParams)`. The call is unbound, so it sends no `If-Match`.
