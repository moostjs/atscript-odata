# Draft-enabled sets

Sets marked `Common.DraftRoot` / `Common.DraftNode` (RAP, SAP CAP `@odata.draft.enabled`) take changes only through drafts. On OData v4 both hosts run the service's draft steps inside one ordinary write; the app never sees a draft. OData v2 draft sets stay read-only.

## Quick start

```ts
const orders = odata.client(sales.Order); // or getDefaultClientFactory()("/api/sales/OrderSet") on a Moost server
const order = await orders.one("4500000001"); // saved row, business key (no IsActiveEntity)
await orders.update({ ...order, Country: "FR" }); // Edit → PATCH draft → Prepare → Activate
```

Write exactly as to any set ([writes.md](writes.md)): same calls, same answers (`insertedId` from Activate's answer, so service-assigned keys work; `{ matchedCount: 1, modifiedCount: 1 }`).

## What one write sends

| Write            | Root                                                                        | Child (node) row                                                                  |
| ---------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| insert           | `POST` to the set (new draft), Prepare, Activate                            | Edit root, `POST` through the parent draft's navigation, Prepare + Activate root  |
| update / replace | Edit (caller's token as `If-Match`), `PATCH`/`PUT` draft, Prepare, Activate | Edit root (`If-Match: *`), `PATCH`/`PUT` the row's draft, Prepare + Activate root |
| delete           | plain `DELETE` of the saved row                                             | Edit root, `DELETE` the row's draft, Prepare + Activate root                      |

A step failing once the draft exists → draft discarded, that step's error reported. Prepare only where declared.

## Rules

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **No draft in the models.** Generated types and `/meta` have no `IsActiveEntity`, `HasActiveEntity`, `HasDraftEntity`, `DraftUUID`, draft timestamps, `DraftAdministrativeData` / `SiblingEntity` relations or draft actions. Key = business key (`one()`, `findById()`, URLs). Never put `IsActiveEntity` in a key, filter, sort or selection: the field is gone, and an untyped call naming it is refused as an unknown field.                                                                                                                                                |
| D2  | **Reads return saved rows only**, never a draft (anyone's).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| D3  | **Never call Edit / Activate / Prepare / Discard yourself**: they are not generated (no handle, no db action); the write runs them.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| D4  | **Conflict**: someone else's draft or lock → `409` `CONFLICT` on both hosts (browser `ClientError`), the service's message, entry code the service's (else `DRAFT_LOCKED`; engine: `ODataWriteError` `DRAFT_LOCKED`). Their draft is never touched. Show "someone is editing this record"; don't retry in a loop.                                                                                                                                                                                                                                                               |
| D5  | **Stale token on a root** → `409` `VERSION_MISMATCH` as usual. **Child-row writes get no version check** (root's Edit goes with `If-Match: *`).                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| D6  | **Activation (or Prepare) errors** land at their fields like any service `400`; on a child-row write a message about the root or another row is a message about the written row.                                                                                                                                                                                                                                                                                                                                                                                                |
| D7  | **Own leftover draft** (a save that crashed between Edit and Activate): Moost server (live space only; a space over an engine the app creates keeps the engine's policy, `report` by default) discards it on the next save or delete of that record once it is > 10 minutes old and tries again once; younger → conflict. Browser: always a conflict, "You have an unsaved draft of this record in another app." Until then the service's rules apply (SAP Fiori users can take over after the lock time; SAP CAP 10 refuses other clients' plain writes while a draft exists). |
| D8  | **One row at a time, never in a `$batch`**: array insert rows go one by one; a draft write given a batch or changeset (auto-batched or `createBatch()`) runs alone once the batch has been answered, in call order → no atomicity with the batch's other writes. One engine saves one record's writes one after the other (a double-click is safe); two server instances sharing one technical user can still meet each other's draft (a conflict, or a reclaim after 10 minutes).                                                                                              |
| D9  | **New child row needs its parent's foreign key** (an item's `OrderId`): it is created through that parent's draft.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| D10 | **Stay read-only** (`400` `NOT_SUPPORTED` with the reason, before any request; engine `DRAFT_NOT_SUPPORTED`; `crud` omits it): every OData v2 draft set (SAP Gateway BOPF drafts, RAP on v2; models already drop the draft fields; v2 planned, no date), inserts of roots created only through a NewAction, child rows with no way to their root, inserts of child rows without a foreign key to their parent.                                                                                                                                                                  |
| D11 | **Replace on SAP CAP**: `PUT` on a draft set fails (`500` from SAP CAP) when the service sets `cds.odata.put_as_replace` → use update.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| D12 | **No long-lived drafts** (editing across requests, autosave, resume, shared work in progress): that's the app's design. Business drafts = app data (a `status: 'draft' \| 'submitted' \| …` field, a requests table), same before and after a move to Atscript DB ([from-sap-cap.md](from-sap-cap.md)).                                                                                                                                                                                                                                                                         |
| D13 | **Verification**: tested on SAP CAP (v4) and SAP's Fiori mock server with RAP-shaped metadata, both hosts. RAP is built to SAP's documented draft protocol and what UI5 / SAP Fiori elements send, not yet run on a live RAP system: report differences as issues.                                                                                                                                                                                                                                                                                                              |
| D14 | **Upgrading** to the release with draft writes: regenerate models; draft sets lose their draft fields and their keys change to the business key.                                                                                                                                                                                                                                                                                                                                                                                                                                |

## Key imports

```ts
import { ClientError, VersionMismatchError } from "@atscript/db-client"; // 409 CONFLICT / VERSION_MISMATCH
import { describeEntitySet, writeRefusal, allowedWrites } from "@atscript/odata"; // draft, draftRefused
```

`describeEntitySet(...).draft` (`"root" | "node"`) marks a draft set; `.draftRefused` names the writes its steps can't carry, with why. Engine option `draftLeftovers` (`"report"` | `"reclaim"`) is set by the hosts (browser `report`, Moost live space `reclaim`), not by their options.

## References

| Domain  | File                                   | When                                                  |
| ------- | -------------------------------------- | ----------------------------------------------------- |
| Writes  | [writes.md](writes.md)                 | Version tokens, refusals, CSRF for any write          |
| Errors  | [errors.md](errors.md)                 | Showing a `409` or field messages on a form           |
| Browser | [browser-client.md](browser-client.md) | Batching rules a draft write skips                    |
| Limits  | [limitations.md](limitations.md)       | Before promising long-lived drafts or v2 draft writes |

## See also

- https://odata.atscript.dev/guide/drafts
