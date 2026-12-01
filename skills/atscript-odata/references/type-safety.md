# Type safety

Pass the generated type (a value of the `.as` module) or the generated handle (`ops` of `*.model.gen.ts`); the call's generics check fields, values, rows, params and results. No per-entity code, no casts.

## Quick start

```ts
// browser
const orders = odata.client(sales.Order); // ODataClient<typeof sales.Order>
const url = odata.urlOf(sales.Order); // for Atscript UI's :url
const { value } = await odata.call(ops.GetPrice, { params: { Material: "M-100" } });

// Node: a Moost server, a script or a job (the space)
const rows = await space.getTable(sales.Order).findMany({ filter: { Status: "O" } });
const answer = await space.callOperation({
  operation: ops.GetPrice,
  params: { Material: "M-100" },
});

// Moost page (REST): db-client, typed the same
const client = <T extends TAtscriptAnnotatedType>(type: T) =>
  getDefaultClientFactory()<T>(
    `/api/sales/${type.metadata.get("db.table") ?? type.metadata.get("db.view")}`,
  ); // or new Client<typeof sales.Order>(url)
const salesOps = operationsClient("/api/sales/ops"); // @atscript/moost-odata/client
await salesOps.call(ops.GetPrice, { Material: "M-100" }); // params as the body, no `params` wrapper
```

```ts
// a writable view's client writes its entity set's type: no type arguments
const coffees = odata.client(CoffeeRow); // reads CoffeeRow, writes roastery.Coffee
// a query built at run time needs a cast; its rows are Record<string, unknown>
const groups = await odata.client(sales.Order).aggregate(query as never);
```

## Rules

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Get clients/tables/URLs from the type (`odata.client(T)`, `odata.urlOf(T)`, `space.getTable(T)`) — never a hand-spelled URL plus a cast.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| T2  | Operations by handle (`odata.call`, `space.callOperation`, `operationsClient().call`): params/row(s) required as the operation needs them, result typed. `callByName` / `callOperationByName` = untyped, live-only ops.                                                                                                                                                                                                                                                                                                                                                                                         |
| T3  | Checked on both hosts (browser client, db-client `Client<T>` on a Moost page, server tables): field names in filter/`$select`/`$sort`, `$with` names, value types (a number for a decimal is an error: pass `"10"`), operator fit, read rows, writes, keys, fields of a related type (`$some`, `$with` controls), operation handles/params/results, misspelled types.                                                                                                                                                                                                                                           |
| T4  | `aggregate()` is typed by its query on both hosts: `filter`, `$groupBy`, `$field`, `$fn`, `$sort` keys (grouped fields + aliases) and the rows. A misspelled `$sort` key reads `Type 'number' is not assignable to type 'never'`, without naming the key.                                                                                                                                                                                                                                                                                                                                                       |
| T5  | A query built at run time (a value typed `AggregateQuery`, a `$groupBy` typed `string[]`) does not compile: `aggregate(query as never)`, rows `Record<string, unknown>`. Write literal queries where possible.                                                                                                                                                                                                                                                                                                                                                                                                  |
| T6  | A literal `$select` narrows the rows: an unselected field is a compile error (`query`/`pages`/`one`; server `findMany`/`findOne`/other reads).                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| T7  | `decimal` is `string` (Atscript declares it): never `declare type decimal = string` (collides). An `Edm.Int64` is `long`, also `string` (exact digits): write/filter it as text; a number in a write is a compile and validation error. `sum`/`avg`/`min`/`max` of a decimal are typed `string` (decimal strings) → `Number(...)` before arithmetic. `sum` over a string field compiles; the call is refused at runtime.                                                                                                                                                                                        |
| T8  | Still compile: dates are strings (pass ISO strings, a `Date` is refused; `$regex` on a date compiles); misspelled `$` controls (`$sortt`) and `$having` keys.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| T9  | Atscript UI components take URLs and read `/meta` at runtime: not typed. Type the app's screen config instead: `ListConfig<R>` with `type: TAtscriptAnnotatedType & (new () => R)`, `columns: (keyof R)[]`, `urlOf(type)`.                                                                                                                                                                                                                                                                                                                                                                                      |
| T10 | Types = the saved `$metadata`; live-only fields/sets/operations are untyped until `atscript-odata fetch` + build.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| T11 | Second type argument = the **write model** (`odata.client<T, W>`, `ODataClient<T, W>`, `ClientLike<T, W, ODataClientCallOptions>`), default db-client's `WriteOf<T>`: a `@db.view.writable` view's entity set type, else `T`. So `odata.client(CoffeeRow)` writes `roastery.Coffee` (a view field in a write is a compile error); the explicit `<typeof CoffeeRow, typeof roastery.Coffee>` still compiles, not needed. Generic code that writes `InsertOf<T>`: declare `ODataClient<T, T>` (a generic `T` does not resolve `WriteOf<T>`). Never `Record<never, never>`: it compiles and leaves writes untyped. |
| T12 | A host-computed field (`@db.compute.host`) in a filter, `$sort`, `$groupBy` compiles; refused at runtime `ClientError` 400 `FIELD_HOST_COMPUTED`. Keep it out of `filters` of a screen config.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| T13 | `odata.computeHost(View, fn)`: `fn` is typed by the view (`rows: Partial<Row>[]`, `ctx.fields` of its keys): a misspelled field or a field the view lacks is a compile error.                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## References

| Domain         | File                                   | When                                                     |
| -------------- | -------------------------------------- | -------------------------------------------------------- |
| Browser client | [browser-client.md](browser-client.md) | `client(type)`/`urlOf(type)` throwing, routing, batching |
| Operations     | [operations.md](operations.md)         | `call` inputs, `callByName`, `operationsClient` errors   |
| Moost server   | [server.md](server.md)                 | `space.getTable`, `callOperation` in scripts and jobs    |

## See also

- https://odata.atscript.dev/guide/type-safety
- Demos (typed `ListConfig`): https://github.com/moostjs/atscript-odata-demo-browser (`src/routes.ts`), https://github.com/moostjs/atscript-odata-demo-moost (`src/ui/api.ts`)
