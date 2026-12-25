---
outline: deep
---

# Version Tokens and CSRF

Two people open the same order, both change it, both save. With a version token the second save is refused, and the user can look at the new state first. An entity set that declares optimistic concurrency (`Core.OptimisticConcurrency`, or v2 `ConcurrencyMode="Fixed"`) has one: the ETag of the entity.

```atscript
@db.column.version          // the row's version,
@db.column.version.token    // a token the service hands out
__etag: string              // here: the entity's ETag
```

- [`@db.column.version`](./annotations#db-column-version) marks the field as the row's version, and [`@db.column.version.token`](./annotations#db-column-version-token) says that the service hands it out.
- **A row you read carries it**, also with a `$select`, unless the `$select` leaves it out ([the rule](./what-a-read-returns#select)). Related rows read through `$with` carry none: read a row by its key before you edit it.
- **It is never sent as data**, nor filtered or sorted by.

## With the token, conflicts are detected {#with-the-token}

Send the row back as you read it, or name the token in `$cas: { __etag }` (Atscript DB's compare-and-set). It goes out as `If-Match`. If someone changed the entity since, both hosts answer `409` `VERSION_MISMATCH` with the current token in `currentVersion` (`VersionMismatchError` in the browser), or `404` `NOT_FOUND` when it is gone. In an array write such a row counts `{ matchedCount: 0 }` instead.

A write moves the token, so read the row again before you save it a second time.

An Atscript UI edit form does it for you, when you build it with the `versionColumn` of `/meta`:

```ts
import { VersionMismatchError } from "@atscript/db-client";
import { createFormDef, deserializeServedType, getDefaultClientFactory } from "@atscript/ui";

const orders = getDefaultClientFactory()(url);
const meta = await orders.meta();
const def = createFormDef(deserializeServedType(meta.type), {
  metaFields: meta.fields,
  mode: "edit",
  versionColumn: meta.versionColumn,
});
const record = await orders.one(id);

async function save(data: unknown) {
  try {
    await orders.update(data as Record<string, unknown>);
  } catch (error) {
    if (error instanceof VersionMismatchError) {
      // Changed since it was opened: reload, or show the user what changed.
    } else throw error;
  }
}
```

The full pattern, with the reload, is in Atscript UI's [edit forms with optimistic concurrency](https://ui.atscript.dev/tables/edit-form-occ).

::: tip See it live
Open [coffee 17](https://browser.demo.odata.atscript.dev/coffees/17) in the browser app in two tabs and save both: the second save is refused, and the form reads the row again with your edits kept. Code: [`RecordForm.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/components/RecordForm.vue). In React: [`record-form.tsx`](https://github.com/moostjs/atscript-odata-demo-react/blob/main/src/components/record-form.tsx).
:::

## Without it, the last write wins {#without-the-token}

An update or replace without the token, and **every delete**, overwrites whatever changed since you read the row. The service still wants `If-Match`, so the host reads the current ETag right before the write and sends that.

| What happens then                                                              | Answer                                                                                                              |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| The entity changes between that read and the write                             | Read and sent again, three attempts in all, then `503` `SERIALIZATION_FAILURE`: try again                           |
| The entity comes without an ETag, and the service refuses `If-Match: *` for it | Gone: the write matches nothing. Still there: `502` `STORE_FAILED` on the server, a `TransportError` in the browser |
| The set declares no token, and the service still asks for one (`412`, `428`)   | The server: `502` `STORE_FAILED`, entry `PRECONDITION_REQUIRED`. The browser: the service's own `412` or `428`      |

A write to a set that declares no token reads nothing first and is sent once. A token in the row of an insert is not sent.

## CSRF tokens

Every write to an SAP® Gateway or RAP service needs a CSRF token. Atscript OData fetches it before the first write, reuses it for 15 minutes, and fetches a new one and tries once more when the service asks for it (`403` with `x-csrf-token: required`). There is nothing to do, as long as the call has a session, because the token belongs to the session cookie:

- **Browser client**: every call has a session, and the cookies are the browser's.
- **Moost server**: the space keeps a session for each login its calls send (see [Sessions](./credentials-sessions#sessions)). A write without credentials, or on a space with `sessions: false`, has none and is refused: `502` `STORE_FAILED`, with the remedy in the logged cause.

A service without CSRF protection costs no extra round trip per write: when the `HEAD` request for the token brings none, it is not asked again for 15 minutes; when it answers `404`, `405` or `501`, not for ten. Turn it off with `csrf: false` in the registration or the space, or change how long a token is reused with `csrf: { ttl }`.
