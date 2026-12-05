---
outline: deep
---

# Draft-enabled Sets

Some services take changes only through drafts: a RAP service of an SAP® system, or an SAP CAP service with `@odata.draft.enabled`, marks such entity sets `Common.DraftRoot` and `Common.DraftNode`. On OData v4, Atscript OData writes to them like to any other set: insert, update, replace and delete, on the roots and on their child rows. Your code has no draft in it.

```ts
const orders = odata.client(sales.Order); // OrderSet is draft-enabled on the service
const order = await orders.one("4500000001"); // the saved row, by its business key
await orders.update({ ...order, Country: "FR" }); // one save
```

The service's draft steps run inside that one save:

```text:no-line-numbers
POST  OrderSet(OrderId='4500000001',IsActiveEntity=true)/<ns>.Edit       a draft of the saved row
PATCH OrderSet(OrderId='4500000001',IsActiveEntity=false)                the change, on the draft
POST  OrderSet(OrderId='4500000001',IsActiveEntity=false)/<ns>.Prepare
POST  OrderSet(OrderId='4500000001',IsActiveEntity=false)/<ns>.Activate  the draft becomes the saved row
```

If a step fails once the draft exists, the draft is discarded and you get that step's error. The browser client and a Moost server work the same way.

::: tip See it live
Orders and their items are draft-enabled on the demo service. Save an [order](https://browser.demo.odata.atscript.dev/orders/1091) in the browser app with the network tab open: the save goes out as Edit, `PATCH`, Prepare and Activate. The app's code has no draft in it. Code: [`RecordForm.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/components/RecordForm.vue).
:::

## What your app sees {#what-your-app-sees}

- **No draft in the models.** The generated types and `/meta` carry no `IsActiveEntity`, no other draft field, no draft relation and no draft action. The key is the business key: `one()`, `findById()` and a row's URL take it. A filter, sort or selection that names `IsActiveEntity` or another draft field (an untyped call) is refused as an unknown field.
- **Saved rows only.** Reads and counts never return a draft, yours or anyone's.
- **The usual writes in `crud`**, so Atscript UI offers New, Edit and Delete as on any other set.
- **A save's answer.** `insertedId` is the key the service gave the row, also when it numbers rows only on save; an update answers `{ matchedCount: 1, modifiedCount: 1 }`.

## What one save sends {#what-one-save-sends}

| Write            | On a root                                                  | On a child row                                                                             |
| ---------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| insert           | `POST` to the set (a new draft), then Prepare and Activate | Edit of its root, `POST` through the parent's draft, then Prepare and Activate of the root |
| update / replace | Edit, `PATCH` / `PUT` of the draft, Prepare, Activate      | Edit of its root, `PATCH` / `PUT` of the row's draft, Prepare and Activate of the root     |
| delete           | `DELETE` of the saved row                                  | Edit of its root, `DELETE` of the row's draft, Prepare and Activate of the root            |

- **Prepare** goes out only where the service declares it.
- **A child row's root** is found from the row, up its composition parents to the root (never through an association to another record).
- **A new child row names its parent** through its foreign key (an item's `OrderId`): the row is created through that parent's draft.
- **A root's version token** goes with Edit as `If-Match`, so a stale one is caught as on any set ([Version tokens](./writes#version-tokens)). A child row's write gets no version check (see [Limits](#limits)).

## Conflicts and errors {#conflicts}

| What happened                                    | Both hosts                                                                                                                        |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Someone else has a draft or a lock on the record | `409` `CONFLICT` with the service's message; its entry has the service's code, else `DRAFT_LOCKED`. Their draft is never touched. |
| The row changed since the caller's version token | `409` `VERSION_MISMATCH`, as on any set                                                                                           |
| Activate (or Prepare) refuses the save           | the service's messages at their fields, as any `400` ([Messages by field](./errors#messages-by-field))                            |
| Your own unsaved draft of the record             | see [Leftover drafts](#leftover-drafts)                                                                                           |

On a child row's write, a message about that row's field lands on that field. A message about the root or another row is a message about the written row.

## Leftover drafts {#leftover-drafts}

Every failed step discards its draft. Only a save that crashes midway (the process stops, the connection drops between Edit and Activate) can leave one behind, and the service then refuses the next save of that record.

- **On the Moost server** (a live space, `createODataSpace` with the service's URL), the next save or delete of that record discards the server's own leftover once it is more than 10 minutes old, then tries again, once. A younger one is a conflict with the service's message. The service sees only the server's technical user, who works in no other app. A space over an engine your app creates itself keeps that engine's policy: `report` by default, as in the browser.
- **In the browser**, the user is the person, and their own draft may be unsaved work in an SAP Fiori® app. So it's always a conflict: "You have an unsaved draft of this record in another app."
- **Another user's draft** is never touched, on either host.

Until a leftover is discarded, the service's own rules apply: SAP Fiori users can take the record over after the lock time, and on SAP CAP 10 other clients' plain writes (without the draft steps) are refused while any draft of the record exists.

## Limits {#limits}

- **No version check on child rows.** A child-row write opens its root's draft with `If-Match: *`: the caller's token is the child row's, not the root's.
- **Writes run one after another.** Several rows in one call (an array insert) go one by one, and a draft write never joins a `$batch` changeset: it runs alone once the batch has been answered, so it isn't atomic with the other writes in that batch. One engine also saves the writes of one record one after the other, so a double-click doesn't meet its own draft.
- **Several servers, one technical user.** Two Moost server instances that share the service's user and save the same record at the same time can still meet each other's draft: the second gets a conflict, or, more than 10 minutes into the first save, could discard its draft. Such a save fails with the service's error; nothing is written half.
- **No long-lived drafts.** Editing across requests, autosave, resuming later and shared work in progress are your app's design, not the library's ([drafts as app data](/from-cap/atscript-db#drafts)).
- **Some sets stay read-only:** roots the service creates only through a NewAction (their inserts), child rows with no way to their root, and inserts of child rows without a foreign key to their parent. Such a write is refused before any request, `400` `NOT_SUPPORTED` with the reason, and `crud` doesn't offer it.
- **Replace on SAP CAP.** A replace (`PUT`) on an SAP CAP draft set fails when the service turns on `cds.odata.put_as_replace` (SAP CAP answers `500`). Use update there.

## OData v2 draft sets {#odata-v2}

Draft-enabled sets of OData v2 services (SAP Gateway's BOPF drafts, RAP on OData v2) are still read-only: every write is refused before any request, `400` `NOT_SUPPORTED` with the reason, and `crud` lists none. Their generated models already leave the draft fields out. Support for v2 is planned.

## How it was tested {#verification}

- **SAP CAP (OData v4)** and **SAP's Fiori mock server** ([`@sap-ux/fe-mockserver-core`](https://www.npmjs.com/package/@sap-ux/fe-mockserver-core)) with RAP-shaped metadata, through the browser client and the Moost server.
- **RAP** is built to SAP's documented draft protocol and to what SAP's own clients (the UI5 OData V4 model, SAP Fiori elements) send, but it hasn't run on a live RAP system yet. If a save behaves differently on yours, please [open an issue](https://github.com/moostjs/atscript-odata/issues).

## Upgrading {#upgrading}

Regenerate your models (`asc -f dts`, or your build). Draft-enabled sets lose `IsActiveEntity`, `HasActiveEntity`, `HasDraftEntity` and the other draft fields, and the `DraftAdministrativeData` and `SiblingEntity` relations. Their key changes to the business key alone (`ID`, not `ID` and `IsActiveEntity`). Drop `IsActiveEntity` from your keys and filters.

## DOs and DON'Ts

- Write to a draft-enabled set as to any other — don't call Edit or Activate yourself: they aren't generated.
- Carry the row's `__etag` into a root's updates — a child row's write has no version check either way.
- Show a `409` `CONFLICT` as "someone is editing this record" — don't retry it in a loop: the draft belongs to someone.
- Give a new child row its parent's foreign key — the insert goes through that parent's draft.
- Use update rather than replace on SAP CAP draft sets — a `PUT` fails under `put_as_replace`.
- Model the drafts your business works with as app data — not as service drafts kept open ([how](/from-cap/atscript-db#drafts)).

## See also

- [Writes and Concurrency](./writes): what any write sends and refuses.
- [Errors](./errors): how a conflict reaches the form.
- [Limitations](./limitations).
