---
outline: deep
---

# Errors

Both hosts report failures in the vocabulary of Atscript DB, so an app handles an OData service and an Atscript DB backend with the same code. In the browser that is the error classes of `@atscript/db-client`; behind a [Moost server](./atscript-primer#moost) it is Moost DB's error envelope `{ message, statusCode, code, errors }`, which db-client turns into the same classes. What the engine refuses, a `400` or `409` of the service, and a service that fails, times out or throttles go through one mapping (`dbFailureOf` of `@atscript/odata`), which gives the server its `DbError` and the browser the `ClientError` that server answer becomes: both hosts answer with the same status, code and entries.

```ts
import { ClientError, TransportError, VersionMismatchError } from "@atscript/db-client";

try {
  await orders.update(patch);
} catch (error) {
  if (error instanceof VersionMismatchError) reload();
  else if (error instanceof ClientError) showOnForm(error.errors, error.message);
  else if (error instanceof TransportError) showOffline();
  else throw error;
}
```

## At a glance

| What happened                                                                                                                                                              | Browser client                                                                                                       | Server answer                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| A read OData cannot express, or the service forbids                                                                                                                        | `ClientError` 400 `INVALID_QUERY`, the field's code on the entry                                                     | `400`, the same entry (see below)                                                                       |
| The count of a set that cannot count (`count()`, `$count`)                                                                                                                 | `ClientError` 400 `INVALID_QUERY`, entry `NOT_COUNTABLE`                                                             | `400` `INVALID_QUERY`, the same entry                                                                   |
| A grouped read OData cannot express, or the set does not offer                                                                                                             | `ClientError` 400, the code by the case: [Aggregation](./aggregation#refused-before-any-request)                     | `400`, the same code but for [four cases](./aggregation#refusals-by-host)                               |
| An operation not supported (geo; query targets of actions in the browser)                                                                                                  | `ClientError` 400 `NOT_SUPPORTED`                                                                                    | `400` `NOT_SUPPORTED`                                                                                   |
| A filter or sort of a relation on OData v2                                                                                                                                 | `ClientError` 400 `NOT_SUPPORTED`                                                                                    | `400` `NOT_SUPPORTED`                                                                                   |
| A write the set does not allow                                                                                                                                             | `ClientError` 400 `NOT_SUPPORTED`                                                                                    | `400` `NOT_SUPPORTED`                                                                                   |
| A view's [host-computed field](./annotations#db-compute-host) in a filter (an aggregate's `$where` too), `$sort`, `$groupBy`, `$having`, an aggregate or a calendar bucket | `ClientError` 400 `FIELD_HOST_COMPUTED`, `params: { field, op }`                                                     | `400` `FIELD_HOST_COMPUTED` (Moost DB's check)                                                          |
| A write through a view that is not [`@db.view.writable`](./annotations#db-view-writable)                                                                                   | `ClientError` 400 `NOT_SUPPORTED`                                                                                    | Moost DB's own: the view has no write routes                                                            |
| An update, replace or delete in a table marked [`@db.table.appendOnly`](./annotations#db-table-append-only)                                                                | `ClientError` 400 `INSERT_ONLY`                                                                                      | `400` `INSERT_ONLY`                                                                                     |
| A create-only property in an update or replace, an update-only one in a create                                                                                             | not refused: left out of the request                                                                                 | dropped; `400` `FIELD_NOT_WRITABLE`, `params: { field, write }`, on a space with `unwritable: "reject"` |
| A payload the type rejects                                                                                                                                                 | `ClientValidationError` (400, before any request)                                                                    | `400` with field paths                                                                                  |
| The service answers `400` (a rejected value or filter)                                                                                                                     | `ClientError` 400 `INVALID_QUERY`, the service's messages by field                                                   | `400` `INVALID_QUERY`, the same messages                                                                |
| The service answers `409`                                                                                                                                                  | `ClientError` 409 `CONFLICT`, its messages by field                                                                  | `409` `CONFLICT`, the same messages                                                                     |
| A draft or a lock blocks a write to a draft-enabled set, or another save took its draft ([Conflicts](./drafts#conflicts))                                                  | `ClientError` 409 `CONFLICT`, the service's message, its code on the entry (else `DRAFT_LOCKED`)                     | `409` `CONFLICT`, the same body                                                                         |
| The entity changed since the caller's version token                                                                                                                        | `VersionMismatchError` (409, `currentVersion`)                                                                       | `409` `VERSION_MISMATCH`, the same body                                                                 |
| A write without a token met a change three times in a row                                                                                                                  | `ClientError` 503 `SERIALIZATION_FAILURE`                                                                            | `503` `SERIALIZATION_FAILURE`                                                                           |
| A write to a set without a version token refused `412` / `428` (a precondition the metadata does not declare)                                                              | `ClientError` with the service's `412` / `428`                                                                       | `502` `STORE_FAILED`, entry `PRECONDITION_REQUIRED`                                                     |
| An array insert with refused rows (the others created)                                                                                                                     | `ClientError` with the first refused row's status and code, every refused row at `[i]`, `INSERTED` entries           | the same status and body                                                                                |
| A write of a changeset the service refused with `404` (or `412` to `*`) / `412` to an ETag (nothing in it applied)                                                         | `ClientError` 409 `CONFLICT` / 503 `SERIALIZATION_FAILURE`, for every write in it; a `412` to no `If-Match` as alone | the same, for an action on rows applied all or none                                                     |
| An explicit batch to a service without `$batch`                                                                                                                            | `ClientError` 400 `NOT_SUPPORTED`, every call                                                                        | —                                                                                                       |
| A missing entity on remove (or update with a token), or a `412` to `If-Match: *` on a row                                                                                  | `ClientError` 404 `NOT_FOUND`                                                                                        | `404` `NOT_FOUND`                                                                                       |
| The service fails (another `5xx`)                                                                                                                                          | `ClientError` 502 `STORE_FAILED`, a wait the service named in `params.retryAfter`                                    | `502` `STORE_FAILED`, the same entry                                                                    |
| The service does not allow the method (`405`, a replace it does not take) or does not implement it (`501`)                                                                 | `ClientError` 400 `NOT_SUPPORTED`, the service's message                                                             | `400` `NOT_SUPPORTED`, the same message                                                                 |
| The request is too large for the service or a proxy in front of it (`413`, `414`, `431`)                                                                                   | `ClientError` 400 `NOT_SUPPORTED`: send a smaller one                                                                | `400` `NOT_SUPPORTED`, the same message                                                                 |
| The service's gateway times out (`504`)                                                                                                                                    | `ClientError` 504 `STORE_TIMEOUT`                                                                                    | `504` `STORE_TIMEOUT`                                                                                   |
| The service throttles (`429`)                                                                                                                                              | `ClientError` 429 `STORE_THROTTLED`, the wait in `params.retryAfter`                                                 | `429` `STORE_THROTTLED`, `Retry-After`                                                                  |
| The service sends a login page instead of data, or redirects a write                                                                                                       | `ClientError` 401 `UNEXPECTED_CONTENT`                                                                               | `502` `STORE_FAILED`                                                                                    |
| The service refuses the credentials (`401`, `403`)                                                                                                                         | `ClientError` with that status                                                                                       | `502` `STORE_FAILED`                                                                                    |
| A read needs more pages than `maxPages`                                                                                                                                    | `ClientError` 400 `INVALID_QUERY` on `$limit`                                                                        | `400` `INVALID_QUERY` on `$limit`                                                                       |
| Network failure, an unreadable answer                                                                                                                                      | `TransportError`                                                                                                     | `502` `STORE_FAILED`                                                                                    |
| A call aborted or timed out (`callTimeout`)                                                                                                                                | `TransportError` (`aborted`)                                                                                         | `504` `STORE_TIMEOUT`                                                                                   |
| The live `$metadata` cannot be read                                                                                                                                        | every call of the service's clients rejects as a data call would; the next call reads again                          | `space.connect()` rejects: the app does not start                                                       |
| An entity set the live service no longer has                                                                                                                               | `ClientError` 404 `NOT_FOUND`                                                                                        | `404` `NOT_FOUND` on every endpoint (OData bases)                                                       |

A field a read may not use (unknown, not filterable, not sortable) is often refused on the server by Moost DB's own checks, before the adapter: the entry is the same (`UNKNOWN_FIELD`, `FIELD_NOT_PERMITTED` with `params`), while the envelope's `code` is the entry's and the message is Moost DB's wording. Branch on the entries' `code`, which both hosts share.

`NOT_COUNTABLE` means the service says it does not count this entity set (`sap:countable="false"`, `Capabilities.CountRestrictions`); it is refused before any request. Read a page instead: `pages()` and `/pages` work on such a set, with the count known so far (see [Limitations](./limitations#by-design)).

Where the two hosts differ, they do on purpose: the browser calls the service with the user's own session, so a refused credential, a login page or a lost connection is the user's to act on; the server calls it with its own credentials, so the same events are a fault behind the server.

## Messages by field

A `400` or `409` of the service is its answer to what the caller sent, worded for the caller, and it reaches the caller on both hosts by one rule (`messageEntries` of `@atscript/odata`), the same on OData v2 and v4:

- the service's leading message is the error's `message` (a `405` or `501` without an OData error, for example an empty body or a page of the web server, says which method the service refused); it is an entry of `errors` when its target names a field, and else, when it carries a code (an SAP® message id) no detail repeats, an entry at `""` with that code;
- every message with a target is an entry at the field path its target maps to (`/OrderSet('1')/NetAmount` → `NetAmount`, `Items(ItemNo='10')/Quantity` → `Items.Quantity`), with the service's code;
- a detail without a target is an entry at `""`, unless it repeats the leading message;
- a pseudo target such as `/#TRANSIENT#` (written by SAP® Gateway and the v2 adapter of SAP CAP) counts as none;
- SAP Gateway's own remark "An exception was raised" (code `/IWBEP/CX_…`) is left out when it comes with a real message;
- warnings and notes sent along with an error are left out.

::: tip See it live
Open [coffee 17](https://browser.demo.odata.atscript.dev/coffees/17) in the browser app, set Price per kg below the cost and save: the service's message lands on that field. Code: [`RecordForm.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/components/RecordForm.vue). In React: `useSend` in [`forms.ts`](https://github.com/moostjs/atscript-odata-demo-react/blob/main/src/lib/forms.ts).
:::

### Show the messages on a form

`AsForm` takes a map of messages by field path; its rules are in [Form errors](https://ui.atscript.dev/forms/errors#external-errors). A message without a path goes to a banner, the first one if there are several: it is the service's leading message.

::: code-group

```vue [Vue]
<script setup lang="ts">
import { ClientError } from "@atscript/db-client";
import type { ClientLike, FormDef } from "@atscript/ui";
import { AsForm, createDefaultTypes } from "@atscript/vue-form";
import { ref } from "vue";

const { client, def, formData } = defineProps<{
  client: ClientLike;
  def: FormDef;
  formData: { value: unknown };
}>();
const formTypes = createDefaultTypes();

const errors = ref<Record<string, string>>({});
const banner = ref<string>();

async function save(data: unknown) {
  errors.value = {};
  banner.value = undefined;
  try {
    await client.insert(data as Record<string, unknown>);
  } catch (error) {
    if (!(error instanceof ClientError)) throw error;
    for (const entry of error.errors) {
      if (entry.path) errors.value[entry.path] = entry.message;
      else banner.value ??= entry.message;
    }
    banner.value ??= error.message;
  }
}
</script>

<template>
  <p v-if="banner" role="alert">{{ banner }}</p>
  <AsForm :def="def" :form-data="formData" :types="formTypes" :errors="errors" @submit="save" />
</template>
```

```tsx [React]
import { ClientError } from "@atscript/db-client";
import { AsForm, createDefaultTypes } from "@atscript/react-form";
import type { ClientLike, FormDef } from "@atscript/ui";
import { useState } from "react";

const formTypes = createDefaultTypes();

interface Props {
  client: ClientLike;
  def: FormDef;
  formData: { value: unknown };
}

export function CreateForm({ client, def, formData }: Props) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<string>();

  async function save(data: unknown) {
    setErrors({});
    setBanner(undefined);
    try {
      await client.insert(data as Record<string, unknown>);
    } catch (error) {
      if (!(error instanceof ClientError)) throw error;
      const fields = error.errors.filter((entry) => entry.path);
      const first = error.errors.find((entry) => !entry.path);
      setErrors(Object.fromEntries(fields.map((entry) => [entry.path, entry.message])));
      setBanner(first?.message ?? error.message);
    }
  }

  return (
    <>
      {banner && <p role="alert">{banner}</p>}
      <AsForm def={def} formData={formData} types={formTypes} errors={errors} onSubmit={save} />
    </>
  );
}
```

:::

A `ClientValidationError` (the preflight before a write) is a `ClientError` too, with `preflight: true`; the form usually catches the same problems first.

## Browser client

`ODataClient` throws only the classes of `@atscript/db-client`:

- **`ClientError`** for what the client or the engine refuses before any request, and for what the service answers. What the engine refuses and the service's `400`, `405`, `409`, `413`, `414`, `429`, `431` and `5xx` carry the status, code and entries a Moost server answers: `INVALID_QUERY` with Moost DB's code on the entry (`UNKNOWN_FIELD`, `FIELD_NOT_PERMITTED` with `params`, `UNKNOWN_RELATION` at `$with`) or the engine's (`UNSUPPORTED_REGEX`, `INVALID_VALUE`, …), `NOT_SUPPORTED` (also a `405` or `501` of the service, with its message, and a request too large for it), `CONFLICT`, `STORE_FAILED`, `STORE_TIMEOUT`, `STORE_THROTTLED` (for all three, the service's `Retry-After` as `params.retryAfter` on the entry, in seconds). The client's own pre-checks answer `400` `NOT_SUPPORTED` with a code of their own on the entry (`UNSUPPORTED_FIELD_OPERATOR`, `UNSUPPORTED_ARRAY_OPERATOR`; the full list is in the [API reference](/api/odata-client#odataclienterrorcode)); any other answer of the service (`401`, `403`, `404`, …) keeps its status, code and messages.
- **`VersionMismatchError`** for a write whose version token is stale: the body Moost DB answers, with the entity's current token as `currentVersion` (see [Version Tokens and CSRF](./version-tokens)).
- **`TransportError`** for a network failure, an aborted call, or a success answer that cannot be read.

A login page answered instead of data (a single sign-on redirect after the session expired) is a `401`: send the user to sign in again. A write is never sent on to another address: a redirect answering it (status `3xx`, hidden by the browser) is the same `401`, since `fetch` would otherwise repeat it as a `GET` and take that answer for the write's. A redirect to another origin that carries no CORS headers is a network error instead (a `TransportError`): the browser checks CORS on the `3xx` first, as the Fetch standard says. The `401` holds for a same-origin call and for a redirect that carries CORS headers. The live `$metadata` read fails the same way: `connect()` and every call of the service's clients reject with the error a data call would get, and the next call reads again, so a user who signed in again needs no reload.

## Server answers

The adapter of `@atscript/db-odata` reports every failure as a `DbError` (`toDbError`), which Moost DB answers by its own rules on any controller over the space: the OData bases, Moost DB's own classes, the ARBAC controllers of Aooth. What the caller can fix is `INVALID_QUERY` and `NOT_SUPPORTED` (`400`) or `CONFLICT` (`409`); a call the service did not serve is one of Atscript DB's store-failure codes:

| The service                                                                                                                      | Answer | `code`                                        |
| -------------------------------------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------- |
| `5xx` but `501` and `504`, no answer, `401` / `403` (the server's credentials), a login page, a redirected write, another status | `502`  | `STORE_FAILED`                                |
| a write refused for want of a session                                                                                            | `502`  | `STORE_FAILED`                                |
| a precondition its metadata does not declare (`428`, `412` to no `If-Match`)                                                     | `502`  | `STORE_FAILED`, entry `PRECONDITION_REQUIRED` |
| timed out, or the call was aborted; `504`                                                                                        | `504`  | `STORE_TIMEOUT`                               |
| `429`                                                                                                                            | `429`  | `STORE_THROTTLED`                             |

- **Refused credentials are the server's**: the server calls the service with its own technical user (see [Credentials and Sessions](./credentials-sessions#refused-credentials)), so a `401` or `403` of the service is a fault of the server's configuration, hence `502`. A login page in place of data is too.
- **A write without a session** is one made without credentials, or by a space created with `sessions: false` (see [Sessions](./credentials-sessions#sessions)).
- **A wait the service names** (its `Retry-After`: seconds, or an HTTP date turned into seconds) is `params.retryAfter` on the entry, for a service in maintenance (`503`, answered `502`) as for one that throttles (`429`). Only the `429` sends the header `Retry-After` too.
- **A request too large** (`413` for the body, `414` for the URL, `431` for the headers) is a `400` `NOT_SUPPORTED`: the same request never passes, a smaller one may. Name fewer keys in one filter, or send less data in one write.
- **The message** is generic (`The data service failed to answer the request`, …) and Moost's translator renders it by `code` when the app has one. What the service said is not in the body: its texts can name internal objects, hosts and users.
- **Every `5xx` is logged** by Moost DB (topic `moost-db`) with the service's error as the cause: its status, code, message, the URL called and, for a write without a session, the remedy. A `503` is logged as a warning, every other `5xx` as an error.
- **A set gone live** is refused by the OData bases on every endpoint, `/meta` included, with Moost DB's `404` `NOT_FOUND`; under Moost DB's own classes every call of it is a `500` (see [Moost Server](./server#sets-gone-or-changed-live)).
- **`400` and `409` of the service are not store failures**: their messages do reach the caller, as `INVALID_QUERY` and `CONFLICT` with the entries described [above](#messages-by-field). A service that puts internals into these texts needs an interceptor of your own in front.

## Operations

An [operation](./operations) answers what the service says as every call does (the table above), and adds these (several rows: see [Several rows](./operations-rows)):

| What happened                                                              | Browser client                                                                                                                                                                                                                                                                                                                                                      | Moost server                                                                                                                                                                                                        |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The parameters do not fit the operation type                               | `ClientValidationError` (400, before any call), the field paths                                                                                                                                                                                                                                                                                                     | `400`, Moost DB's validation envelope, the same entries                                                                                                                                                             |
| Several rows, some failed (`isolated`)                                     | The summary (`failed`: each row's `reason`, `status`, `code`), not an error                                                                                                                                                                                                                                                                                         | `201`, the same summary; a row failed with a `5xx` is logged, once per distinct answer                                                                                                                              |
| Several rows, every row failed (`isolated`)                                | The first row's error, every row's entries at `[i]` (`[1]`, `[1].Note`); where the gate skipped rows, or on all matching rows (the server only), the summary with `processed: 0`                                                                                                                                                                                    | The same status and body                                                                                                                                                                                            |
| Several rows applied all or none (`changeSet`), refused                    | One error, nothing applied: `412` to the rows' tokens → 503 `SERIALIZATION_FAILURE`, `404` (or `412` to `*`) → 409 `CONFLICT`, a `412` to no `If-Match` (a set without a version token) as a single call's; a message that names a row at `[i]`, `i` its index in the request's ids, with `params.id`                                                               | The same status and body                                                                                                                                                                                            |
| Several rows all or none without `$batch` (`batch: false`)                 | `ClientError` 400 `NOT_SUPPORTED`, before any call                                                                                                                                                                                                                                                                                                                  | `400` `NOT_SUPPORTED`, before any call                                                                                                                                                                              |
| The row changed after its token was read (the service answers `412` on it) | `VersionMismatchError` (409) with the current token, or `404`; of several rows, that row's `failed` entry (`VERSION_MISMATCH`)                                                                                                                                                                                                                                      | `409` `VERSION_MISMATCH`, the same body, or `404`; of several rows, the same entry                                                                                                                                  |
| A row that does not exist                                                  | `ClientError` 404 `NOT_FOUND`: from the token read or the ETag read before the call (a call that writes, on a set with a version token), its call not sent; also where the service answers the call of one row `404`. Of several rows, that row's `failed` entry; under `changeSet` the run is refused, as a refused changeset (`409` `CONFLICT`, the row at `[i]`) | The same; where the row load reads the rows, `404` before any call. On an action with an availability gate the row counts as unavailable: `409` when it is the only one, else it is in `skipped` and the others run |
| More than 50 ids; every row unavailable                                    | Not checked: the service answers                                                                                                                                                                                                                                                                                                                                    | `400`; `409` (Moost DB's action gate)                                                                                                                                                                               |
| The engine refuses the call (`MISSING_PARAMETER`, `INVALID_VALUE`, …)      | `ClientError` 400 `INVALID_QUERY`, the engine's code on the entry                                                                                                                                                                                                                                                                                                   | `400` `INVALID_QUERY`, the same entry                                                                                                                                                                               |
| The live service no longer has the operation                               | `ClientError` 400 `INVALID_QUERY`, `UNKNOWN_OPERATION` on the entry                                                                                                                                                                                                                                                                                                 | `404` `NOT_FOUND`, after your guards, before any call                                                                                                                                                               |
| The live service changed it so that the build no longer fits               | Follows the live service                                                                                                                                                                                                                                                                                                                                            | `500`, logged, after your guards, before any call                                                                                                                                                                   |
| An action the client does not list                                         | `ActionNotFoundError`, before any call                                                                                                                                                                                                                                                                                                                              | No such route                                                                                                                                                                                                       |

A row whose token met a change (`412`) is that row's `409` `VERSION_MISMATCH` under `isolated`, while under `changeSet` the answer is the changeset's `503` `SERIALIZATION_FAILURE`, the row the service names at `[i]` with `params.id`: the service rolled the whole run back, so every row is to be read and sent again, not that one alone.

## DOs and DON'Ts

- Branch on `instanceof ClientError` / `VersionMismatchError` / `TransportError` — the same code serves both hosts and Atscript DB backends.
- Put `error.errors` on the form by `path`, and the rest in a banner — don't show only `error.message`.
- Treat a `401` of the browser client as "sign in again" — it is what an expired session with the service looks like.
- Treat a `502` `STORE_FAILED` of the server as a fault behind the server — the caller cannot fix it by signing in; read the server's log for the cause.
- Offer a retry on `503` `SERIALIZATION_FAILURE`, and after `params.retryAfter` where an entry has it — don't retry a `502` in a loop.
- Read `failed` of an action's summary on several rows — a run whose rows go out each on its own succeeds when one of them ran.

## See also

- [`@atscript/odata-client` errors](/api/odata-client#toclienterror), [`@atscript/db-odata` errors](/api/db-odata#todberror) and [the shared mapping](/api/odata-errors#dbfailureof).
- [Atscript DB store-failure answers](https://db.atscript.dev/adapters/creating-adapters#store-failures).
- [Atscript UI form validation](https://ui.atscript.dev/forms/validation).
