---
outline: deep
---

# Draft-enabled Sets

Some services take changes only through drafts: a RAP service of an SAP® system, an SAP Gateway service with BOPF drafts, or an SAP CAP service with `@odata.draft.enabled`, marks such entity sets `Common.DraftRoot` and `Common.DraftNode`. A child row's set without `Common.DraftNode` (the term is deprecated) is recognised too, by its draft key and its way to a draft root. Atscript OData writes to them like to any other set, on OData v4 and v2: insert, update, replace and delete, on the roots and on their child rows. Your code has no draft in it.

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

If a step fails once the draft exists, the draft is discarded and you get that step's error. A save that is aborted or times out fails at once and clears its draft in the background; the next save of that record waits for it. When that happens before Edit is answered, the draft can be cleared on OData v4 only (on v2 just the answer names it), and not under [`draftLeftovers: "report"`](#own-drafts): there it stays until your next save discards it or the service removes it. The browser client and a [Moost server](./atscript-primer#moost) work the same way.

::: tip See it live
Orders and their items are draft-enabled on the demo service. Save an [order](https://browser.demo.odata.atscript.dev/orders/1091) in the browser app with the network tab open: the save goes out as Edit, `PATCH`, Prepare and Activate. The app's code has no draft in it. Code: [`RecordForm.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/components/RecordForm.vue).
:::

## What your app sees {#what-your-app-sees}

- **No draft in the models.** The generated types and `/meta` (a set's description, which Atscript UI reads) carry no `IsActiveEntity`, no other draft field, no draft relation and no draft action. The key is the business key: `one()`, `findById()` and a row's URL take it. A filter, sort or selection that names `IsActiveEntity` or another draft field (an untyped call) is refused as an unknown field.
- **No draft machinery.** The draft machinery's own types and sets (`DraftAdministrativeData`, `I_DraftAdministrativeData`, the type of SAP CAP's draft messages, types only the draft actions return) aren't generated, and neither are the OData v2 fields that gate the draft actions (`Edit_ac`, RAP's `Prepare_ac`, a draft copy's `Copy_ac`). An `entitySets` selection that names such a set lists it in the [trailer](./generating-models#the-trailer-what-the-types-cannot-express).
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
- **SAP CAP with `cds.fiori.draft_new_action`** (its draft root names a NewAction): a new root is one plain `POST` that saves the row, the service's own checks included; no draft is made. Updates, deletes and child rows go through the draft as above. On OData v2 that root insert stays refused (see [Limits](#limits)).
- **A child row's root** is found from the row, up its composition parents to the root (never through an association to another record).
- **A new child row names its parent** through its foreign key (an item's `OrderId`): the row is created through that parent's draft.
- **A root's version token** goes with Edit as `If-Match`, so a stale one is caught as on any set ([Version tokens](./writes#version-tokens)). A child row's write gets no version check (see [Limits](#limits)).
- **OData v2** sends the same steps in v2's own way: see [OData v2 draft sets](#odata-v2).

## Conflicts and errors {#conflicts}

| What happened                                        | Both hosts                                                                                                                                                                            |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Someone else has a draft or a lock on the record     | `409` `CONFLICT` with the service's message; its entry has the service's code, else `DRAFT_LOCKED`, and messages for fields land at their fields. Their draft is never touched.       |
| Another save by the same user took this save's draft | `409` `CONFLICT` with the entry `DRAFT_LOCKED`: "Another save of this record replaced this one's draft. Check the record and save again." See [Two saves at once](#two-saves-at-once) |
| The row changed since the caller's version token     | `409` `VERSION_MISMATCH`, as on any set                                                                                                                                               |
| Activate (or Prepare) refuses the save               | the service's messages at their fields, as any `400` ([Messages by field](./errors#messages-by-field))                                                                                |
| Your own draft of the record                         | discarded, and the save goes through: see [Your own drafts](#own-drafts)                                                                                                              |

On a child row's write, a message about that row's field lands on that field. A message about the root or another row is a message about the written row.

## Your own drafts {#own-drafts}

When the service refuses a save (or a delete) because a draft of the record exists that the same user made, both hosts discard that draft and send the request again, once. You save what you sent, at any age of the draft.

- **That's any own draft:** one a save left behind when it crashed midway, and, in the browser, one the person left open in an SAP Fiori® app. Its unsaved changes are dropped.
- **Another user's draft** is never touched, on either host, also after its lock has run out: the save is a `409` `CONFLICT` with the service's message.
- **To keep the person's open work instead**, set `draftLeftovers: "report"` on the service: the browser client's registration, the Moost server's `createODataSpace`, or an engine you create. An own draft is then a conflict: "You have an unsaved draft of this record in another app."

## Two saves at once {#two-saves-at-once}

The service keeps one draft of a record per user. So when one user saves the same record twice at the same moment, the second save throws away the first one's draft. One engine saves the writes of one record one after the other, so a double-click is safe. It takes two engines: two browser tabs, or two instances of a Moost server that call the service with one technical user.

Then this can happen:

- **One of the two saves gets a `409` `CONFLICT`**: "Another save of this record replaced this one's draft. Check the record and save again." It can be the first or the second. If the service gave a reason of its own, it follows in the message ("The service answered: Supplier not found"): a service that refuses a save with a `404` looks the same from outside.
- **Its changes may be stored all the same**, saved along with the other's. That's why the message says to check: a new child row you simply send again can end up there twice.
- **Both can fail**, and nothing is stored: a save that the service refuses, or one of a child row, clears the draft it was working on, and that can be the other save's by then.
- **Both can succeed**, and the record holds the changes of both, or only the last one's where they changed the same field.

A version token on a root helps when one save is done before the other starts its Edit: the late one is a `409` `VERSION_MISMATCH`.

## Limits {#limits}

- **No version check on child rows.** A child-row write opens its root's draft with `If-Match: *` (on OData v2, with none where the root declares no version token): the caller's token is the child row's, not the root's.
- **One more read for a child row on OData v2.** Its draft is found through `SiblingEntity` first.
- **Writes run one after another.** Several rows in one call (an array insert) go one by one, and a draft write never joins a `$batch` changeset: it runs alone once the batch has been answered, so it isn't atomic with the other writes in that batch. One engine also saves the writes of one record one after the other, so a double-click doesn't meet its own draft.
- **Two saves of one record at the same time, by one user,** can meet each other's draft: see [Two saves at once](#two-saves-at-once).
- **No long-lived drafts.** Editing across requests, autosave, resuming later and shared work in progress are your app's design, not the library's ([drafts as app data](/from-cap/atscript-db#drafts)).
- **Some writes stay refused:** inserts of roots whose service names a NewAction, except SAP CAP on OData v4 (on v2, its metadata can't be told apart from an SAP system's); child rows with no way to their root; inserts of child rows without one foreign key to their parent; inserts of the one child row a parent holds (the service creates it); child rows whose composition parents lead to another root than the one they are activated through (`Common.DraftActivationVia`). Such a write is refused before any request, `400` `NOT_SUPPORTED` with the reason, and `crud` doesn't offer it.
- **SAP CAP over OData v2: no child-row inserts.** Its v2 metadata names no foreign key from a child row to its parent, so child rows can be changed and deleted there, not created. On OData v4 they can.
- **A new child row's key** comes from the service's answer. Where the service numbers the row only when the draft is saved, or gives a draft row a UUID of its own (SAP Gateway's `ActiveUUID` shape), the insert answers no key.
- **Warnings don't stop a save.** What the change, Prepare and Activate warn about comes back with the result as its messages, each once; no one is asked to confirm them.
- **Replace on SAP CAP.** A replace (`PUT`) on an SAP CAP draft set fails when the service turns on `cds.odata.put_as_replace` (SAP CAP answers `500`), on v4 and v2. Use update there. On other services a replace on a draft is untested.

## OData v2 draft sets {#odata-v2}

SAP Gateway's BOPF drafts, RAP on OData v2 and SAP CAP served as OData v2 take the same writes, with the same answers. On the wire, v2 differs in a few ways, all handled for you:

```text:no-line-numbers
POST  OrderSetEdit?OrderId='4500000001'&DraftUUID=guid'00000000-0000-0000-0000-000000000000'&IsActiveEntity=true&PreserveChanges=true
MERGE OrderSet(OrderId='4500000001',DraftUUID=guid'<the draft's>',IsActiveEntity=false)
POST  OrderSetPreparation?OrderId='4500000001'&DraftUUID=guid'<the draft's>'&IsActiveEntity=false
POST  OrderSetActivation?OrderId='4500000001'&DraftUUID=guid'<the draft's>'&IsActiveEntity=false
```

- **A draft can have a key of its own.** On BOPF drafts the draft gets a new `DraftUUID`, and the saved row carries the zero one. The draft's key is taken from the service's answer to Edit or to the `POST` of a new row. A child row's draft is found through its saved row's `SiblingEntity`, as SAP's own v2 apps find it.
- **The draft actions are function imports** named in the service's draft record, called with every key property in the URL. They declare `Content-Type: application/json`, as SAP's own v2 apps send them: SAP CAP's v2 adapter reads their parameters only then.
- **`If-Match: *`** goes with a step on the draft only where the set declares a version token; deleting a draft always sends it.
- **Your app's key** is still the business key: the `DraftUUID` and `IsActiveEntity` are added by the library, never by you.

## How it was tested {#verification}

- **SAP CAP**, on OData v4 and through its OData v2 adapter, through the engine, the browser client and the Moost server; with `cds.fiori.draft_new_action` through the engine and the Moost server.
- **SAP's Fiori mock server** ([`@sap-ux/fe-mockserver-core`](https://www.npmjs.com/package/@sap-ux/fe-mockserver-core)) with RAP-shaped OData v4 metadata, and with BOPF-shaped OData v2 metadata whose draft steps answer as SAP's own v2 mock does (a new `DraftUUID` on Edit).
- **RAP, BOPF drafts and RAP on OData v2** are built to SAP's documented draft protocol and to what SAP's own clients send (the UI5 OData V4 and V2 models, SAP Fiori elements), but they haven't run on a live system yet. If a save behaves differently on yours, please [open an issue](https://github.com/moostjs/atscript-odata/issues).

## DOs and DON'Ts

- Write to a draft-enabled set as to any other — don't call Edit or Activate yourself: they aren't generated.
- Carry the row's `__etag` into a root's updates — a child row's write has no version check either way.
- Show a `409` `CONFLICT` with the message it carries — don't retry it in a loop: the draft belongs to someone, or the changes are stored already.
- Set `draftLeftovers: "report"` where people keep drafts open in SAP Fiori apps and want them kept — by default a save drops the user's own open draft.
- Give a new child row its parent's foreign key — the insert goes through that parent's draft.
- Serve SAP CAP as OData v4 where you can — its v2 adapter's metadata lets child rows be changed but not created.
- Use update rather than replace on SAP CAP draft sets — a `PUT` fails under `put_as_replace`.
- Model the drafts your business works with as app data — not as service drafts kept open ([how](/from-cap/atscript-db#drafts)).

## See also

- [Writes and Concurrency](./writes): what any write sends and refuses.
- [Errors](./errors): how a conflict reaches the form.
- [Limitations](./limitations).
