---
outline: deep
---

# Several Rows

A user selects several orders and releases them. The action goes out as one OData `$batch`: one round trip for all rows. What happens when one row fails is the operation's **grouping**:

| Grouping                 | The `$batch`                                                                                  | When a row fails                          |
| ------------------------ | --------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `isolated` (the default) | Each row's call in a changeset of its own; on OData v4 with `Prefer: odata.continue-on-error` | The other rows still run and stay applied |
| `changeSet`              | Every row's call in one changeset                                                             | The service applies none                  |

The build takes it from the `InvocationGrouping` of the `UI.DataFieldForAction` that names the operation (a `UI.LineItem` first). OData v2 metadata almost never states one, so there each row stands alone unless your Moost server [groups them](./operations-override#regroup). The browser client always follows the live service.

::: tip See it live
On [confirmed orders](https://moost.demo.odata.atscript.dev/orders?status_code='C') in the Moost server app, select several and Ship them: one `$batch`, and a row the service refuses fails alone. Code: [`roastery.controllers.gen.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/generated/roastery.controllers.gen.ts).
:::

## What it answers {#the-answer}

Moost DB's summary of an action, with one `value` per row in the order of the request:

```json
{
  "matched": 3,
  "processed": 2,
  "skipped": [],
  "failed": [
    {
      "id": { "OrderId": "4500000002" },
      "reason": "Order 4500000002 is blocked",
      "status": 400,
      "code": "INVALID_QUERY"
    }
  ],
  "value": [
    { "OrderId": "4500000001", "Status": "R" },
    null,
    { "OrderId": "4500000003", "Status": "R" }
  ],
  "message": "Order released",
  "messages": ["Order released"],
  "details": [{ "code": "ZSD/001", "message": "Order released", "id": { "OrderId": "4500000001" } }]
}
```

**Read `failed`**: a run with failed rows is a `201` too. Atscript UI shows `message` and refreshes the table; showing the failed rows is up to your `@action` handler, which receives the summary.

| Outcome                        | Answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every row ran                  | `201`, the summary, `failed: []`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `isolated`, some rows failed   | `201`, the summary: each failed row in `failed` with the service's message as `reason`, and the `status` and `code` a call on it alone is answered with; its `value` is `null`                                                                                                                                                                                                                                                                                                                                                  |
| `isolated`, every row failed   | The first row's error, as a call on it alone is answered, with the entries of every row at that row (`[0]`, `[1].Note`). One row: its own error, unchanged. Where the gate skipped rows, or on all matching rows: the summary, `processed: 0`, every row that ran in `failed`, as Moost DB's own targets answer                                                                                                                                                                                                                 |
| `changeSet`, refused           | Its one error, nothing applied: a `412` to the rows' tokens is `503` `SERIALIZATION_FAILURE`, a `404` (or a `412` to `*`) `409` `CONFLICT`, any other status as a single call, a `412` to no `If-Match` included (a set without a version token: the server's `502` `STORE_FAILED`, `PRECONDITION_REQUIRED`). A message that names a row is at that row's index in the request's ids (`[1]`), with its key as `params.id` (on all matching rows, which list no ids, at `""` with `params.id`); any other at `""`, the whole run |
| The `$batch` failed as a whole | As a single call's failure: nothing is known to have run                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

- **Skipped rows**, on a Moost server: the rows the service's availability says no to, and ids no row is found for, are listed in `skipped` and never sent. None left is a `409`. The browser client sends every row.
- **A changed row** (`412` on its `__etag`) is that row's `409` `VERSION_MISMATCH` in `failed`, `reason: "version_mismatch"`.
- **A message names its row** by the Content-ID of the request on OData v4, and on v2 by a target that is the row's key path (`/OrderSet('4500000002')`). SAP CAP's v2 adapter writes no such target: there every message is the whole run's.
- **One row** goes out as a plain call. A function goes out a part per row, whatever the grouping.

## How many rows {#how-many}

- **A Moost server** takes at most 50 ids (`400` beyond). "Select all matching" in Atscript UI runs the action on the rows a filter matches, at most 50: Moost DB's [`queryTarget`](https://db.atscript.dev/http/query-targets), which every generated action on rows has.
- **The browser client** checks no number: past `batch.maxParts` (100) it sends several `$batch` requests. It has no "all matching" (`actionOnQuery` rejects).

::: tip See it live
On [Orders](https://moost.demo.odata.atscript.dev/orders) in the Moost server app, select every loaded row: the table offers all orders the filter matches. Code: [`ListScreen.vue`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/ui/screens/ListScreen.vue).
:::

## Without `$batch` {#without-batch}

With `batch: false` (the space's, or the browser registration's), or on a service that has no `$batch`, `isolated` rows go one call after the other with the same answers. A `changeSet` run is refused before any call, `400` `NOT_SUPPORTED`: single calls cannot be applied all or none.

## Ids without a row read {#ids-without-a-row-load}

Where the rows are not read first on a set with a version token (see [Limitations](./operations#limitations)), their ETags are, in a `$batch` of their own. A `412` then is that row's `503` `SERIALIZATION_FAILURE`, not sent again, and a row that does not exist is that row's `404`, never sent. Under `changeSet` such a row refuses the run before the changeset goes out.
