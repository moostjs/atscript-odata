---
outline: deep
---

# Batching

The browser client sends the calls made at the same time as one request, an OData `$batch`: the value lists of a filter bar, the figures of an overview page. You write nothing for it. You can also group calls yourself, for writes that must be applied all together or not at all.

```ts
// One POST $batch, three parts: the page, the customers and the items.
const [page, customers, items] = await Promise.all([
  odata.client(sales.Order).pages({ filter: { Status: "O" } }, 1, 20),
  odata.client(sales.Customer).query({}),
  odata.client(sales.OrderItem).query({}),
]);
```

The calls made in one synchronous pass go out together on the next macrotask.

- **Each call answers what it would alone**: its rows, `null` for a missing entity, its own `ClientError`. A read is a part of its own and each write a changeset of its own, so a write that fails rolls back no other call.
- **One `$batch` per service root, session and headers.** On SAP® Gateway a page and its value lists share one. A RAP service reads its value helps from value-help services, each at its own root, so each gets a batch of its own.
- **A single call goes out as a plain request**, and so does what a call sends after its first answer: a paging link, the `/$count` of a read answered without its count, the read of a row after a `412`. Only the paging links of several rows' related rows go together, in a `$batch` of their own.
- **A read whose URL is longer than 4,096 characters** goes out as a `$batch` of its one request, since SAP Gateway and the proxies in front of it refuse long request lines. It answers as the GET would.
- **A write validates its payload first**, and reads the row before it where it carries no `__etag` (see [Version Tokens](./version-tokens)): it joins the pass in which it is ready.
- **A write to a draft-enabled set never joins a batch**, also not one you make: it runs alone after it, and is not atomic with the other writes ([Draft-enabled Sets](./drafts#limits)).
- **A call of several rows makes its own `$batch`**: an array `insert` ([Several rows at once](./writes#several-rows-at-once)) and an action on several rows ([Several Rows](./operations-rows)).
- The first `$batch` of a session fetches the CSRF token, since it is a write; the token is then reused for 15 minutes.

::: tip See it live
Open the network tab on the [Overview](https://browser.demo.odata.atscript.dev/) of the browser app: three grouped reads and a function call go out as one `$batch`. Code: [`OverviewScreen.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/screens/OverviewScreen.vue) (the calls) and [`src/odata.ts`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/odata.ts) (the factory).
:::

## Writes applied all or none {#grouping-calls}

`odata.createBatch()` (name the service when several are registered) collects the calls you give it. The writes of one `batch.changeset()` are applied all or none:

```ts
// first, second: rows read before, with their __etag
const batch = odata.createBatch();
const changes = batch.changeset();
const orders = odata.client(sales.Order);
const released = orders.update({ ...first, Status: "R" }, { batch: changes });
const closed = orders.update({ ...second, Status: "C" }, { batch: changes });
const page = orders.pages({ filter: { Status: "O" } }, 1, 20, { batch });
const results = await batch.send(); // one PromiseSettledResult per call, in call order
```

- Each call returns its usual promise, which settles once the batch is sent. `send()` waits until every call has its request ready: its validation, the connection, and a pre-read it needs, which goes out alone before the batch.
- **A refused changeset applied nothing**, and every write in it rejects with its one error: `ClientError` 503 `SERIALIZATION_FAILURE` for a `412` (a row changed since it was read: read the rows again and send the batch again), 409 `CONFLICT` for a `404`, for any other status what the write alone would get. No write answers `{ matchedCount: 0 }`, `NOT_FOUND` or a `VersionMismatchError`, and none is sent again alone.
- **Reads go before the writes** of the batch: don't read back a row written in the same batch.
- **Refused with a `TypeError`** before any call: a read in a changeset, an array `insert`, `update` or `replace`, a set of a value-help service (another root), a call whose session or headers differ from the first one's (another locale).
- **A batch is sent once**: a second `send()`, or a call given it afterwards, throws.
- **A service without `$batch`** rejects every call of the batch with `ClientError` 400 `NOT_SUPPORTED`: a batch you make is never sent again call by call.

`batch` is an option of the OData client. A variable typed `ClientLike<T>`, which is what Atscript UI's factories return, does not take it. Name the options as the third type parameter:

```ts
import type { ClientLike } from "@atscript/db-client";
import type { ODataClientCallOptions } from "@atscript/odata-client";

const orders: ClientLike<typeof sales.Order, typeof sales.Order, ODataClientCallOptions> =
  getDefaultClientFactory()<typeof sales.Order>(odata.urlOf(sales.Order));
```

Signatures: [`createBatch`](/api/odata-client#odataclientfactory), [`ODataClientBatch`](/api/odata-client#odataclientbatch), [`ODataClientCallOptions`](/api/odata-client#odataclientcalloptions).

## Turn it off {#opt-outs}

| For       | How                                                                                                                                                                                                             |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| one call  | `client.query(q, { batch: false })`                                                                                                                                                                             |
| a service | `services: [{ baseUrl, model, types: sales, batch: false }]`; rows of a call of several rows then go one by one. `{ maxParts }` instead caps the requests of one `$batch` (default 100; more go out as several) |

It is off by itself for a service whose `$metadata` says `Capabilities.BatchSupported` is false. When a service answers a `$batch` `404`, `405` or `501`, its calls are sent again one by one (but for an action whose rows are applied all or none, which is refused, `400` `NOT_SUPPORTED`), and calls go out unbatched for the next ten minutes.

The browser's network tab shows `$batch` requests instead of single ones: turn it off while you debug, not for good. A read too long for a GET then goes as a GET all the same.

A Moost server batches only the rows of one call: see [The space](./server#the-space).
