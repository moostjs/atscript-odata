---
outline: deep
---

# Your Own Rules

On a Moost server you decide which rows and fields a user gets. The rules go into the hooks of [Moost DB](https://db.atscript.dev/http/customization)'s controllers, methods that you override. Put them in a base class of your own when several entity sets share them.

## Limit the rows {#your-own-base-class}

::: tip One field says whose a row is?
Then an annotation does it, without hooks: [Rows that belong to an owner](#row-owner).
:::

This base class keeps every controller that extends it to the caller's sales organization:

```ts
import type { FilterExpr, TDbWriteAction } from "@atscript/db";
import { notFoundError, type TDbControlsType, type TDbWriteGuardContext } from "@atscript/moost-db";
import { ODataTableController } from "@atscript/moost-odata";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import type { WithRelation } from "@uniqu/core";
import { Inherit } from "moost";

@Inherit()
export class SalesTable<T extends TAtscriptAnnotatedType> extends ODataTableController<T> {
  // Scope the controller's own rows: reads, deletes and actions.
  protected override transformFilter(filter: FilterExpr): FilterExpr {
    return { $and: [filter, { SalesOrg: currentSalesOrg() }] };
  }

  // Stamp every write: no row is created in, or moved to, another sales organization.
  protected override onWrite(action: TDbWriteAction, data: unknown): unknown {
    const stamp = (row: object) => ({ ...row, SalesOrg: currentSalesOrg() });
    return Array.isArray(data) ? data.map(stamp) : stamp(data as object);
  }

  // Scope the rows an update or a replace changes: transformFilter does not reach them.
  protected override async guardWrite(ctx: TDbWriteGuardContext<any>) {
    if (ctx.action === "insert" || ctx.action === "insertMany") return;
    // A row without its key has no filter: the table refuses it.
    const rows = ctx.rows.map((_, i) => ctx.filterFor(i)).filter((filter) => filter !== null);
    if (rows.length === 0) return;
    const filter = this.transformFilter({ $or: rows });
    const inScope = await this.table.findMany({ filter, controls: {} } as never);
    if (inScope.length < rows.length) throw notFoundError();
  }

  // Scope the related rows $with reads: transformFilter does not reach them.
  protected override validateControls(controls: Record<string, unknown>, type: TDbControlsType) {
    const error = super.validateControls(controls, type);
    if (error) return error;
    scopeRelations(controls.$with);
    return undefined;
  }
}

/** Adds the scope to every relation of $with, and to the relations inside it. */
function scopeRelations(relations: unknown): void {
  for (const relation of (relations ?? []) as WithRelation[]) {
    const scope = { SalesOrg: currentSalesOrg() };
    relation.filter = relation.filter ? { $and: [scope, relation.filter] } : scope;
    scopeRelations(relation.controls?.$with);
  }
}

@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends SalesTable<typeof sales.Order> {}
```

[`@Inherit()`](https://moost.org/moost/subclassing#controller-inheritance) is required: Moost hands routes down only through classes marked with it. `currentSalesOrg()` is yours. What the scope does to a row outside it:

| Request                           | Answer                                                                                                          |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `/query`, `/pages`                | the row is left out                                                                                             |
| `/one`, `DELETE`, update, replace | `404` `NOT_FOUND`, as for a row that does not exist; an array update or replace with one such row sends nothing |
| an action on ids                  | Moost DB's answer to an id of no row: `409`, or the row is skipped (`onDisabledRows: "skip"`)                   |
| an action on all matching rows    | runs on the matching rows of the scope only                                                                     |

- **You need all four hooks.** `transformFilter` does not reach updates: without `guardWrite`, an update of a row outside the scope would stamp it, and so move it into the caller's scope. It does not reach the rows of `$with` either: that is `validateControls`.
- **Relations nest**, so the scope is added at every level. A related set without the property needs a scope of its own, chosen by `relation.name`. A to-one relation is checked against its entity set after the read: a related row outside the scope is `null`, whatever the service does with the expansion. On OData v2, which has no filter inside an expansion, a scoped `$with` of a to-many relation is refused with `400` `NOT_SUPPORTED`, never answered unscoped.
- **Read-only sets** need an `ODataReadableController` subclass with the same read hooks.
- **Related rows inside a write** never meet the hooks of their own controller. A generated type refuses them (`400` `DEPTH_EXCEEDED`), so the scope holds. Before you raise [`@db.depth.limit`](./relations-in-writes), check the related rows in the hooks of the controller that takes them.
- **Filters by a related row** (`$some`, `$none`) are refused over HTTP until you mark the relation [`@db.rel.filterable`](./annotations#db-rel-filterable). Then scope them in [`transformRelationFilter`](https://db.atscript.dev/http/row-access#transformrelationfilter), or a caller can learn about related rows outside the scope.
- **A row that leaves the scope while a request runs**: a delete sends the ETag of its scoped read as `If-Match`, so such a row is not deleted. A set without ETags, and an update without the row's version token, leave that moment open.
- **An override of `prepareRequest`** calls `await super.prepareRequest(ctx)` first: the OData bases check there that the set and its operations still exist.

More about these hooks: [row access](https://db.atscript.dev/http/row-access).

### Rows limited by their parent {#child-rows}

On OData v4 the scope may go through a to-one relation. `guardWrite` asks with the same scope, so it holds for these rows as it is; what it cannot see is the parent a new or changed row names:

```ts
@TableController(sales.OrderItem, "api/sales/OrderItemSet")
export class OrderItemSetController extends SalesTable<typeof sales.OrderItem> {
  // The items of the caller's orders.
  protected override transformFilter(filter: FilterExpr): FilterExpr {
    return { $and: [filter, { Order: { $some: { SalesOrg: currentSalesOrg() } } }] };
  }

  // An item holds no SalesOrg to stamp.
  protected override onWrite(action: TDbWriteAction, data: unknown): unknown {
    return data;
  }

  // The rows themselves, and the orders they are put under.
  protected override async guardWrite(ctx: TDbWriteGuardContext<any>) {
    await super.guardWrite(ctx);
    const named = ctx.rows.map((row) => row.OrderId).filter((id) => id !== undefined);
    const orders = [...new Set(named)];
    if (orders.length === 0) return;
    const filter = { OrderId: { $in: orders }, SalesOrg: currentSalesOrg() };
    const found = await space.getTable(sales.Order).findMany({ filter, controls: {} });
    if (found.length < orders.length) throw notFoundError();
  }
}
```

A scope through a to-many relation, and any on OData v2, is refused with `400` `REL_FILTER_NOT_SUPPORTED` on every request, never dropped.

::: tip See it live
The [Moost server app](https://moost.demo.odata.atscript.dev/orders) has two sample users: switch to Lena, sales Germany, in the header, and Orders and Cafés keep to her country. Code: [`src/server/rules.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/server/rules.ts). More in [Two sample users](/demo/moost#sample-users).
:::

## Rows that belong to an owner {#row-owner}

In many services one field of every row says whose it is: the sales organization, the company code, the customer. Name that field with [`@db.table.ownedBy`](./annotations#db-table-owned-by), and Moost DB keeps each request to the rows of one owner. You write no hook for it. The annotation goes into an [`annotate` block](./atscript-primer#how-atscript-odata-uses-it), one for each set that has the field:

```atscript
// src/odata/sales-rules.as
import { Order } from './sales'   // the generated file

@db.table.ownedBy 'SalesOrg'      // the field that says whose a row is
annotate Order {
    @db.column.collate 'binary'   // your word: the service compares it exactly
    SalesOrg
}
```

The controller says whose rows a request is for:

```ts
import "./odata/sales-rules.as"; // before the controllers and space.connect()

@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends OrderSetBase {
  protected override rowOwner() {
    return currentSalesOrg();
  }
}
```

`currentSalesOrg()` is yours. What a caller of organization 1000 gets:

| Request                                   | Answer                                                                                                                                                |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| any read, count or search                 | the rows of 1000 only, whatever the filter says                                                                                                       |
| `$with`, a filter by a related row        | related rows of 1000 only, from every set that has the annotation; a to-one relation to another owner's row is `null`                                 |
| a create                                  | `SalesOrg` is filled in, also in the related rows of a nested write; another value is `400` `OWNER_MISMATCH`                                          |
| an update, a replace                      | another owner's row stays as it is: `matchedCount: 0`, or `404` when the request carries the row's version token                                      |
| `DELETE`                                  | `404` for another owner's row                                                                                                                         |
| a foreign key to another owner's row      | `400` `FK_VIOLATION`, as for a key that names no row                                                                                                  |
| an [operation on rows](./operations-rows) | Moost DB's answer to an id of no row: `409`, or the row is skipped. An override that hands on a row that was not asked for gets `404` before the call |

- **The app does not start** when a controller of such a set has no `rowOwner()`, or when the field is a text without `@db.column.collate 'binary'`. The field must be required: `Nullable="false"` in `$metadata`.
- **All rows, on purpose:** return `ALL_OWNERS` of `@atscript/moost-db`, for a page of the people who run the app.
- **A set without the field** gives all its rows, and [your own base class](#your-own-base-class) limits it. Its controller still needs a `rowOwner()` when `$with` reaches sets that have an owner. It returns an object then: `{ SalesOrg: currentSalesOrg() }`. That form works for a set with the field too, so one base class can serve both kinds. The names must be exactly the owner fields: another one is `500` `OWNER_INVALID`. Without it the server starts, and a request with such a `$with` is `500` `OWNER_MISSING`, logged, before the service is asked.
- **[Value-help controllers](./value-help-controllers)** of such a set need a `base` with a `rowOwner()`.
- **A [view](./computed-columns)** has the owner of the set it reads, when it shows the field.

### Does your service compare exactly? {#exact-owner}

`$metadata` does not say how a service compares texts. One that ignores case takes `ACME` for `acme`, and one owner would read and change the rows of the other. So Atscript OData asks for your word, `@db.column.collate 'binary'`. Check it first, with an owner that exists. Ask for it in the other case, then without its leading zeros:

```
…/OrderSet?$filter=SalesOrg eq 'acme'&$top=1     (the owner is ACME)
…/OrderSet?$filter=SalesOrg eq '42'&$top=1       (the owner is 0042)
```

Both must answer no row. If one does answer a row, use the annotation only when no two of your owners are the same for the service.

### What it costs, and what it cannot see {#row-owner-limits}

- **A write reads the row first**, by its key and its owner: one more request on a set without ETags. When the row gets another owner between the two, a set with ETags does not write it. A set without them does not notice.
- **A to-one `$with`** asks the related set in one more request (see [Relations](./relations)). On OData v2, `$with` of a to-many relation is refused with `400` `NOT_SUPPORTED`, never answered with the rows of others.
- **An operation without rows**, unbound or on the whole set, names no row to check: the service alone decides what it touches. Guard such an action, or leave it out.
- **In the browser client the annotation protects nothing**: the user talks to the service, and only the service can limit the rows.

An owner of several fields, and the rest about owners: [The owner of a row](https://db.atscript.dev/api/row-owner) in Atscript DB's docs. A script says whose rows it means with `of()`: [Scripts and Jobs](./scripts-and-jobs#row-owner).

## Hide a field from some users {#hide-fields}

[`hasField`](https://db.atscript.dev/http/customization#hasfield) refuses a request that names a hidden field. It does not cut the rows: a read without a `$select` still returns the field. So pair it with [`transformProjection`](https://db.atscript.dev/http/customization#transformprojection) for the rows of the read, and with `validateControls` for the related rows:

```ts
import type { AtscriptDbReadable } from "@atscript/db";
import type { TDbControlsType } from "@atscript/moost-db";
import { ODataTableController } from "@atscript/moost-odata";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import type { UniqueryControls, WithRelation } from "@uniqu/core";
import { Inherit } from "moost";

type Select = UniqueryControls["$select"];

@Inherit()
export class SalesTable<T extends TAtscriptAnnotatedType> extends ODataTableController<T> {
  // Refuse a request that names a hidden field: "CreditLimit", or "Customer.CreditLimit" in $with.
  protected override hasField(path: string): boolean {
    return super.hasField(path) && !hiddenFields().includes(path.split(".").at(-1)!);
  }

  // Leave the hidden fields out of the rows of the read.
  protected override transformProjection(select?: Select): Select {
    return this.withoutHidden(select, this.readable);
  }

  // Leave them out of the related rows.
  protected override validateControls(controls: Record<string, unknown>, type: TDbControlsType) {
    const error = super.validateControls(controls, type);
    if (error) return error;
    this.hideInRelations(controls.$with, this.readable);
    return undefined;
  }

  /** The $select without the fields of the table that hasField hides. */
  private withoutHidden(select: Select, table: AtscriptDbReadable, at = ""): Select {
    // A list stays as it is: hasField refuses one that names a hidden field.
    if (Array.isArray(select) && select.length > 0) return select;
    const fields = table.fieldDescriptors.filter((field) => !field.ignored);
    const hidden = fields.filter((field) => !this.hasField(at + field.path));
    return { ...select, ...Object.fromEntries(hidden.map((field) => [field.path, 0])) } as Select;
  }

  /** Does so for every relation of $with, and for the relations inside it. */
  private hideInRelations(relations: unknown, table: AtscriptDbReadable, at = ""): void {
    for (const relation of (relations ?? []) as WithRelation[]) {
      const target = table.relatedTable(relation.name) as AtscriptDbReadable | undefined;
      if (!target) continue; // an unknown relation is refused after this hook
      const path = `${at}${relation.name}.`;
      relation.controls ??= {};
      relation.controls.$select = this.withoutHidden(relation.controls.$select, target, path);
      this.hideInRelations(relation.controls.$with, target, path);
    }
  }
}
```

`hiddenFields()` is yours: the names of the fields the current user may not see, `["CreditLimit"]` for example. Name whole fields, not parts of an object. If your `validateControls` also scopes the related rows, do both in it.

- **A field no user may read** needs none of this: mark it [`@db.writeOnly`](https://db.atscript.dev/http/crud#write-only).
- **The key** of the rows of the read is always returned; the key of a related row can be hidden.
- **`/meta` still lists the field**, unless you [take it out there](https://db.atscript.dev/http/customization#applymetaoverlay).
- **The answer of an operation** does not pass these hooks: see [Calling an operation](./operations-server#calling-them).
- **The service's search is off** for a table with a hidden or `@db.writeOnly` field, since the service does not say which fields it searches: `$search` is `400`, and the search box is gone. On a set the service cannot search, Moost DB's own search over fields you mark [`@db.column.searchable`](https://db.atscript.dev/http/advanced#search-fallback) stays, without the hidden ones.
- **When only [computed fields](./computed-columns) are left**, the rows hold those and the key. A view without a key refuses the request with `400`.

## Roles and privileges with Aooth {#moost-db-s-own-classes-and-aooth-s-arbac-controllers}

[Aooth](https://aooth.moost.org/arbac/) is the ecosystem's library for sign-in and roles. Its `@ArbacResource` and `@ArbacAction` sit on the OData controllers as on any other. Its row and field scopes come with its own controller classes (`AsArbacDbReadableController`, `AsArbacDbController`), and they work over an OData table too.

Such a class, like Moost DB's plain `AsDbController`, does not have what the OData bases add:

- `$search` on a set the service cannot search answers every row, unsearched;
- `/meta` lists writes the set does not allow (each is still refused, `400` `NOT_SUPPORTED`);
- a set the live service dropped answers `500` (logged), not `404`;
- the generated operations, whose bases extend the OData bases.

Three helpers add the first three back, in a base of your own:

```ts
import type { FilterExpr } from "@atscript/db";
import type { TDbRequestContext } from "@atscript/moost-db";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { AsArbacDbController } from "@aooth/arbac-moost";
import { allowedCrud, refuseGoneEntitySet, refuseUnappliedSearch } from "@atscript/moost-odata";
import { Inherit } from "moost";

@Inherit()
export class SalesArbacTable<T extends TAtscriptAnnotatedType> extends AsArbacDbController<T> {
  protected override async prepareRequest(ctx: TDbRequestContext) {
    refuseGoneEntitySet(this.readable); // a set gone live: 404, as the bases answer it
    await super.prepareRequest(ctx); // ARBAC's own check
  }

  protected override applySearchFallback(
    filter: FilterExpr | undefined,
    controls: Record<string, unknown>,
  ) {
    const applied = super.applySearchFallback(filter, controls);
    refuseUnappliedSearch(this.readable, filter, controls, applied); // 400 on $search
    return applied;
  }

  protected override buildCrud() {
    return allowedCrud(super.buildCrud(), this.readable); // only the writes the set allows
  }
}
```

Each does nothing for a table of another adapter. Over Moost DB's own classes, call `super.prepareRequest?.(ctx)`: they have none.

## Next steps

- [What a Read Returns](./what-a-read-returns): what is in a row before your rules.
- [Moost DB customization](https://db.atscript.dev/http/customization): every hook.
