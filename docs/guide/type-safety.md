---
outline: deep
---

# Type Safety

Pass the generated type, or the generated handle of an operation, and the generics of the call do the rest: field names, values, rows, parameters and results are checked against the service's `$metadata`. Nothing is generated per entity set, and nothing is typed by hand.

```ts
const orders = odata.client(roastery.Order); // ODataClient<typeof roastery.Order>

await orders.query({ filter: { status_cod: "X" } });
// 'status_cod' does not exist in type 'FilterExpr<{ ID: number; … }>'
await odata.call(ops.bestsellers, { params: { weeks: 12 } });
// Property 'count' is missing in type '{ weeks: number; }' but required in type 'bestsellersParams'
```

The examples on this page are the [demo apps'](/demo/) code, over the Roastery service: `roastery` is the generated module `roastery.as` (an [Atscript model](./atscript-primer#atscript), imported like any module), and `ops` the operation handles of `roastery.model.gen.ts` (see [What Is Generated](./what-is-generated)).

## What you pass

- **A type** of the `.as` module, `roastery.Order`, is a TypeScript interface and a value at once. Pass the value to get a client, a table or a URL; the type comes with it.
- **A handle** of `ops`, `ops.bestsellers` or `ops.Orders.confirm`, carries the operation's parameters, its result, and the row it is called on.
- **A string** is untyped, on purpose: a URL, an operation by name (`callByName`). Use one only where there is no type: an operation only the live service has, or an Atscript UI component, which takes a URL.

## In the browser

```ts
import * as roastery from "./generated/roastery.as";
import { ops } from "./generated/roastery.model.gen";

const stages = await odata.client(roastery.Order).aggregate({
  controls: {
    $groupBy: ["status_code", "statusName"],
    $select: ["status_code", "statusName", { $fn: "count", $field: "*", $as: "orders" }],
  },
}); // rows: status_code, statusName and orders, a number

const best = await odata.call(ops.bestsellers, { params: { weeks: 12, count: 5 } });
best.value; // roastery.Coffee[]

const url = odata.urlOf(roastery.Coffee); // the URL Atscript UI components take
```

`odata.client(type)` and `odata.urlOf(type)` are described in [Typed clients](./browser-client#typed-clients); `odata.call(handle, input)` and its untyped twin `odata.callByName(name, input)` in [Calling an operation](./operations-browser#calling-an-operation).

### The write model

A client's second type parameter types its writes (`insert`, `update`, `replace`, `remove`), as db-client's [`Client<T, W>`](https://db.atscript.dev/http/client-types#write-model). It defaults to db-client's `WriteOf<T>`: for a [`@db.view.writable`](./annotations#db-view-writable) [view](./computed-columns), which reads as the view and writes to its entity set, the entity set's type; for any other type, the type itself. So a view's client needs no type arguments:

```ts
import { CoffeeRow } from "./model/coffee-row.as";

const coffees = odata.client(CoffeeRow); // reads CoffeeRow, writes roastery.Coffee
const rows = await coffees.query({ controls: { $select: ["ID", "name", "soldKg"] } }); // rows: ID, name, soldKg
await coffees.update({ ID: 1, soldKg: 2 }); // compile error: soldKg is the view's, not a field of Coffee
```

The explicit `odata.client<typeof CoffeeRow, typeof roastery.Coffee>(CoffeeRow)` compiles too, but is not needed. In generic code a `T` does not resolve `WriteOf<T>`: a function that writes an `InsertOf<T>` through a client takes an `ODataClient<T, T>`.

## On Node: a Moost server, a script or a job

In a [Moost server](./atscript-primer#moost), a script or a job, the calls go through the space (Atscript DB's set of tables over the service), typed the same way ([From scripts and jobs](./scripts-and-jobs)):

```ts
const coffees = await space.getTable(roastery.Coffee).findMany({
  filter: { active: true },
  controls: { $select: ["ID", "name"], $sort: { name: 1 } },
});

const answer = await space.callOperation({
  operation: ops.bestsellers,
  params: { weeks: 12, count: 5 },
});
answer?.value; // roastery.Coffee[]
```

The tables of `space.getTable(type)` are Atscript DB tables, typed by the type. `space.callOperation()` takes a handle, `params` and `rows` as the operation needs them; `space.callOperationByName()` a name, untyped.

## On a Moost page

The page talks REST to your server, through `@atscript/db-client`, whose `Client<T>` is typed the same way. The Moost demo gets its clients from Atscript UI's factory, typed by the type it is given, and calls the operations routes with `operationsClient`:

```ts
// src/ui/api.ts, shortened
import { operationsClient } from "@atscript/moost-odata/client";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { getDefaultClientFactory } from "@atscript/ui";

/** An entity set's or a view's URL, from its type's @db.table or @db.view: its controller on the server. */
export const urlOf = (type: TAtscriptAnnotatedType) =>
  `/api/roastery/${type.metadata.get("db.table") ?? type.metadata.get("db.view")}`;
export const client = <T extends TAtscriptAnnotatedType>(type: T) => getDefaultClientFactory()<T>(urlOf(type));
export const roasteryOps = operationsClient("/api/roastery/ops");

// a screen
await client(roastery.Order).aggregate({ … }); // checked as in the browser
await roasteryOps.call(ops.bestsellers, { weeks: 12, count: 5 }); // the parameters, without `params`
```

`type.metadata` holds a type's annotations at runtime: here its [`@db.table`](./annotations#db-table) or [`@db.view`](./annotations#db-view), the entity set's or the view's name. `urlOf` holds only while each controller is mounted at `/api/roastery/<entity set>`, or `/api/roastery/<view name>` for a view, as the demo's are. Without Atscript UI, `new Client<typeof roastery.Order>("/api/roastery/Orders")` is typed the same. See [From a Moost page](./operations-server#from-a-moost-page).

## What is checked

| Mistake                                                                                    | Browser client, Moost page                     | Moost server (`space.getTable`) |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------- | ------------------------------- |
| A field name in `filter`, `$select` or `$sort`; a relation name in `$with`                 | checked                                        | checked                         |
| A value of the wrong type (a number for a decimal too); an operator the field's type lacks | checked                                        | checked                         |
| `aggregate()`: its `filter`, `$groupBy`, `$field`, `$fn`, `$sort`, the rows                | checked                                        | checked                         |
| `sum` or `avg` over a field that holds no number (a text, a date)                          | checked                                        | checked                         |
| A misspelled control keyword (`$sortt`, `$selec`), in a `$with` entry's controls too       | checked                                        | checked                         |
| A field of the rows read, one a literal `$select` leaves out too                           | checked                                        | checked                         |
| A field or value of a write; a key                                                         | checked                                        | checked                         |
| A field of a related type (inside `$some`, `$with`)                                        | checked                                        | checked                         |
| A field of a view written through its client                                               | checked: the writes are the entity set's type  | —                               |
| An operation: its handle, parameters, row, result                                          | checked: `odata.call`, `operationsClient.call` | checked: `callOperation`        |
| A misspelled type or handle                                                                | checked                                        | checked                         |

The editor completes what is checked: field names in a filter, the operators that fit a field's type, the handles of `ops`.

A literal `$select` narrows the rows to the fields it names: in `query`, `pages` and `one` of the browser client, in `findMany`, `findOne` and the other reads of a server's table. What [comes along with it](./what-a-read-returns#select) (the key, a currency, `__etag`) is in the row, but in its type only when you name it. The rows of `aggregate()` are its grouped fields and aliases. An aggregate that can be `null` is typed `| null`: every one but a count in a `$groupBy: []` read, and those of an optional field (see [Aggregation](./aggregation#what-is-sent)). A query built at run time (a value typed `AggregateQuery`, a `$groupBy` typed `string[]`) does not compile as it is: cast it, `aggregate(query as never)`, and its rows are `Record<string, unknown>`.

::: tip `decimal` and `long` fields
An `Edm.Decimal` is a `decimal` and an `Edm.Int64` a `long`: both are strings, as they are on the wire and in your rows (a long's digits stay exact beyond 2^53). Pass one as a string in a filter or a write (`{ price: { $gte: "10" } }`, `{ views: { $gte: "9007199254740993" } }`): a number is a compile error, and a write of a long refuses one at runtime too. Any string is assignable to them; a type-only mark tells them from a plain `string`, which is how `sum` and `avg` take a decimal or a long but no text. The `sum`, `min` and `max` of a decimal are decimal strings too, typed `decimal`, and the `avg` of a decimal or a long is one typed `DecimalText`, which `@atscript/db-client` and `@atscript/db` export (see [Aggregation](./aggregation#what-is-sent)): convert one (`Number(row.revenue)`) before doing arithmetic.
:::

## Typed screen configs

Atscript UI's tables and forms take a URL and read `/meta` at runtime, so a component cannot be typed by the set it shows. Type your app's configuration instead. The Vue demos configure each list screen with a `ListConfig<R>`, whose field names are checked against `R`, the type of its rows:

```ts
// src/routes.ts
export interface ListConfig<R = Record<string, unknown>> {
  path: string;
  /** The entity set's type (a type whose rows are R), which gives its URL. */
  type: TAtscriptAnnotatedType & (new () => R);
  title: string;
  name: keyof R;
  columns: (keyof R)[];
  filters: (keyof R)[];
}

const coffees: ListConfig<CoffeeRow> = {
  path: "/coffees",
  type: CoffeeRow,
  title: "Coffees",
  name: "name",
  columns: [
    "ID",
    "origin_code",
    "process_code",
    "roastLevel",
    "score",
    "price",
    "stockKg",
    "soldKg",
  ],
  filters: ["origin_code", "process_code", "active"],
};

// in the list screen, which gets a ListConfig as `screen`
const url = odata.urlOf(screen.type); // Vue: <AsTableRoot :url="url" …>, React: <AsTableRoot url={url} …>
```

A misspelled column is a compile error, and `type` takes `CoffeeRow` only. A computed column is a field of the view's type: both Vue demos' Coffees are a `ListConfig<CoffeeRow>`, the [view](./computed-columns) that adds `soldKg` to `roastery.Coffee`. Keep `soldKg` out of `filters` ([why](#limitations)).

::: tip See it live
The demo apps are typed this way: `pnpm check` type-checks them. Code: the browser app's [`OverviewScreen.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/screens/OverviewScreen.vue) and [`src/routes.ts`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/routes.ts); the Moost server app's [`src/ui/api.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/ui/api.ts) and [`src/server/controllers.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/server/controllers.ts). In React, a screen types its own columns, filters and cells: [`orders-screen.tsx`](https://github.com/moostjs/atscript-odata-demo-react/blob/main/src/screens/orders-screen.tsx).
:::

## Limitations

These compile, by design:

| What compiles                                                    | Why                                                                                                   | Instead                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$regex` on a date field                                         | dates are strings in Atscript, so a date field takes what a string field takes (and refuses a `Date`) | pass dates as ISO strings                                                                                                                                                                                                                                   |
| A misspelled key of `$having`                                    | the types do not check `$having` against the aggregate's aliases                                      | —                                                                                                                                                                                                                                                           |
| An operation by name: `callByName`, `callOperationByName`        | for operations only the live service has                                                              | call by the handle of `ops`                                                                                                                                                                                                                                 |
| A field or set only the live service has                         | the types are the saved `$metadata`'s                                                                 | `pnpm generate` (`atscript-odata fetch`), then build                                                                                                                                                                                                        |
| Atscript UI tables, forms and action bars; `client.action(name)` | they take a URL and read `/meta` and the actions at runtime                                           | type your config ([above](#typed-screen-configs)); get URLs with `urlOf(type)`                                                                                                                                                                              |
| A field of a related row its entry's `$select` leaves out        | the rows of a `$with` are typed whole, whatever the entry selects; the field is `undefined`           | read only the fields the entry selects                                                                                                                                                                                                                      |
| A nullable field read as if it always had a value                | rows type it `string \| undefined`, the service sends `null`                                          | test with `== null`; a default in a destructuring does not catch `null`                                                                                                                                                                                     |
| `$inc`, `$insert` and the like, an `update()` without its key    | the write types are Atscript DB's, whose databases take more than OData does                          | refused at runtime before any request (browser: `ClientError` 400; server: `DbError`, a `400` over HTTP). Send the new value, the whole array, the key. On a server, `$insert` and the other array operators work: the whole array is read and written back |
| A filter, sort or grouping on a host-computed field              | the generated types mark no field as host-computed                                                    | refused at runtime on both hosts: `400` `FIELD_HOST_COMPUTED`                                                                                                                                                                                               |

Also: a misspelled key of an aggregate's `$sort` is a compile error, but the message does not name it: `Type 'number' is not assignable to type 'never'`.

## DOs and DON'Ts

- Get clients and URLs from the generated type (`odata.client(roastery.Order)`, `space.getTable(roastery.Order)`) — don't spell a URL and cast the client.
- Call an operation of the build by its handle (`odata.call(ops.bestsellers, …)`) — keep `callByName` for operations only the live service has.
- Pass a decimal as a string (`"10"`) — don't declare `decimal` yourself: Atscript declares it.
- Type the configuration your screens read (`ListConfig<R>`) — the components take URLs, the config can take types.
- Write aggregate queries as literals, so the rows are typed — cast only a query built at run time (`aggregate(query as never)`).
- Regenerate when the service changed — the types know the saved `$metadata` only.

## See also

- [Browser Client: typed clients](./browser-client#typed-clients)
- [Operations in the Browser](./operations-browser#calling-an-operation), [from a Moost page](./operations-server#from-a-moost-page)
- [Scripts and Jobs](./scripts-and-jobs)
- [Aggregation](./aggregation): the rows of `aggregate()`
- [Atscript DB: queries and filters](https://db.atscript.dev/api/queries)
