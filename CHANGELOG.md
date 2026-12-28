# Changelog

## 0.0.37 (2026-12-28)

A page of the browser client notices that the OData service is gone, and that it is back. Peer dependencies stay as in 0.0.36. Built and tested on Atscript 0.2.67, Atscript DB 0.1.265, Atscript UI 0.1.253, uniqu 0.6.3, Moost 0.7.45 and Wooks 0.8.35.

### Fixed

- Browser client: the first `meta()` after `invalidateMeta()` asks the service whether it is there, with one `HEAD` of its root for all clients that ask at the same moment. It was answered in the browser without a request. Atscript UI asks in this way, from 0.1.254 on, whether a lost connection is back: with the browser client it always heard yes, so the page did not notice that the service was gone. Any answer of the service will do, also a `401` or `404`; without one `meta()` rejects with a `TransportError`, and for a `502`, `503` or `504` with the `ClientError` a read would get. **What it costs:** nothing on a normal page load, and one small request per service on the first load after `resetMetaCache()` of Atscript UI, for example at sign-out. **What to do:** upgrade. If a proxy or gateway of yours lists the requests it lets through, allow `HEAD` on the root of the service: a write with a CSRF token needs it already.

## 0.0.36 (2026-12-27)

A write can leave out the fields your service does not know, a page learns how long a busy or closed service asks it to wait, and a request too large for the service says so. Peer dependencies stay as in 0.0.35. Built and tested on Atscript 0.2.67, Atscript DB 0.1.263, Atscript UI 0.1.253, uniqu 0.6.3, Moost 0.7.45 and Wooks 0.8.35.

### Added

- Browser client: `@expect.unknownProps 'strip'` of Atscript works as on a Moost server. Put it on a generated type in an `annotate` block, and `insert`, `update`, `replace` and `preflight` leave the fields out that the type does not declare, in nested objects and related rows that have the annotation too. Before, such a row was refused before any request, and without the annotation it still is. The annotation needs Atscript 0.2.67. Use it with Atscript DB 0.1.263: with 0.1.262 the fields are left out of the write too, but also deleted from the object you pass. See [Annotations](https://odata.atscript.dev/guide/annotations#expect-unknown-props).
- Both hosts: when the service fails and names a wait (`Retry-After`), such as a `503` in maintenance, the entry of the `502` `STORE_FAILED` or `504` `STORE_TIMEOUT` has it as `params.retryAfter`, in seconds. Only the entry of a `429` had it. A Moost server sends the header `Retry-After` with a `429` only, as before.
- `@atscript/moost-odata/client`: when your server, or a proxy in front of it, answers a call of `operationsClient` with `429` or `503` and a `Retry-After`, the `ClientError` has the wait in `errors[0].params.retryAfter`, as the `Client` of Atscript DB has it.
- Docs: [Reads without a network](https://odata.atscript.dev/guide/server#offline) says how a page in front of a Moost server keeps rows on the user's device with `@db.http.offline` of Atscript DB 0.1.263, and what it shows when the service fails.

### Changed

- Both hosts: a request the service, or a proxy in front of it, refuses as too large (`413` for the body, `414` for the address, `431` for the headers) is `400` `NOT_SUPPORTED` with the message "The request is too large for the data service; send a smaller one". A Moost server answered `502` `STORE_FAILED` and logged it as an error, and the browser client passed on the service's status and message. The same request never passes, so do not repeat it. **What to do:** if your code checks for `413`, `414` or `431` in the browser, or for the `502` of a server, check for `NOT_SUPPORTED`; if your users meet it, name fewer keys in one filter or send less data in one write.

### Fixed

- Both hosts: the input of an operation or an action whose parameter type has `@expect.unknownProps 'strip'` is no longer changed in the object you pass. The unknown fields were deleted from it; now they are left out of a copy.
- `@atscript/moost-odata/client`: an error answer whose body is JSON but no object (a text, a list, `null`) gives a `ClientError` with the status text as its message. The body was taken as it was, and the error had no message.

## 0.0.35 (2026-12-27)

A day without a time, such as an order date, is a `string.day`: `yyyy-mm-dd`, and only days that exist. Forms and writes refuse February 31 before your service sees it. Your next build generates the models with it. Peer dependencies raised: Atscript UI 0.1.251 and Atscript DB 0.1.262. Built and tested on Atscript 0.2.63, Atscript DB 0.1.262, Atscript UI 0.1.251, uniqu 0.6.2, Moost 0.7.41 and Wooks 0.8.32.

### Breaking (preview)

- Generated and live types: an `Edm.Date`, and an OData v2 `DateTime` with a date-only format, is `string.day` and no longer `string.date`: in properties, complex types, collections, and the parameters and results of operations. The `@expect.pattern` the generator wrote above an `Edm.Date` is gone; the type itself holds the check. **What changes:** the form and the validation of a write refuse a day that does not exist, such as `2026-02-31`, in lists too. Before, they took it, and it was refused only when the request was written (`INVALID_VALUE`): none reached a service. The same goes for an OData v2 day written in another way, such as `31-12-2026`. A refused day has the text "Expected a real day such as 2026-12-31." and the code `DAY`; before, it was `PATTERN` or `DATE`. In TypeScript the value stays a `string`, and rows are read as before. [The docs](https://odata.atscript.dev/guide/what-is-generated#days) say what a day is and how it differs from a moment (`string.isoDate`). **What to do:** build again, and compare the generated files if you commit them. If your code checks the code or the text of a refused day, or the tag `date` of a generated field, change it to `day`.
- A model generated with 0.0.34 or older, on a server that got the upgrade without a new build, keeps working while its days stay days, with the check of days it was generated with. A day that the service has since turned into a date with a time refuses every value there; a Moost server's drift report names the field. **What to do:** build again with the upgrade.
- The list at the end of a generated `.as` file has no line about the "date format" of a list of days any more: `string.day[]` checks its entries.

### Changed

- Peer dependencies: Atscript DB 0.1.262 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`) and Atscript UI 0.1.251 (`@atscript/ui`), the first that knows `string.day`. An older Atscript UI takes a day for any text: its tables filter the column as a text. **What to do:** upgrade the packages of Atscript UI in the same step. The others stay as in 0.0.34.
- Moost server: `/meta` marks no field as `groupable`, and lists no control for grouping, when the service cannot total the entity set. The browser client's metadata always said so.

### Fixed

- `@atscript/db-odata`: `updateMany` with a field operator (`$inc`, `$dec`, `$mul`) is refused as `updateOne` refuses it: `NOT_SUPPORTED` with the entry `UNSUPPORTED_FIELD_OPERATOR` at the field. The error said only that a write by filter is not possible. Atscript DB 0.1.262 sends the patch of one row this way too, when the field has a limit (`@expect.min`, `@expect.max`): with it, a `PATCH` to a Moost server names the field as before.

## 0.0.34 (2026-12-26)

A server starts again when its service has dropped an entity set: only that set answers `404`. The rows a text search finds can be totaled where the service can do it, and `/meta` says where it cannot. Peer dependency raised: Atscript DB 0.1.261. Built and tested on Atscript 0.2.63, Atscript DB 0.1.261, Atscript UI 0.1.250, uniqu 0.6.2, Moost 0.7.40 and Wooks 0.8.31.

### Added

- Both hosts: a grouped read with a `$search` is sent, as `search()` in the `$apply`, when the service lists `search` in its `ApplySupported`. See [Aggregation](https://odata.atscript.dev/guide/aggregation#what-is-sent), also for a warning about SAP CAP.
- `@atscript/db-odata`: `deleteMany` takes a list of keys as `$in` (`{ OrderId: { $in: [...] } }`), with or without conditions beside it, as it takes an `$or`. It was refused with `NOT_SUPPORTED`.

### Changed

- Both hosts: a `$search` in a grouped read of a set whose service does not list `search` for `$apply` is refused with `AGG_SEARCH_NOT_SUPPORTED`, the code Atscript DB has for it, in place of `NOT_SUPPORTED`. The status stays `400`, the entry stays at `$search`, and no request is sent. The metadata says `aggregateSearch: false` for a set that can search and total, but not both at once. **What to do:** if your code compares the code, change it there.
- `@atscript/odata`: the generated class of an entity set the live service no longer has keeps its saved name, fields and annotations, and so do your copies and views of it. It was emptied when only the set was gone and its entity type was not. The drift report lists the set, and no longer the changes of its fields or your annotations on it.
- Peer dependencies: Atscript DB 0.1.261 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`). With it `rowOwner()` may return `{ SalesOrg: … }` for a set with one owner field too. The others stay as in 0.0.33.

### Fixed

- Moost server: when the live service no longer had an entity set, the app did not start if the set's controller was bound by its type, as our quick start does it (`@TableController(sales.Order, …)`): `The OData service has no entity set "Order"`. Now the server starts, that controller and those of its views answer `404`, and the other sets are served, as [the docs](https://odata.atscript.dev/guide/server#sets-gone-or-changed-live) say. **Who was affected:** a server whose service dropped a set but kept its entity type. A controller bound by a table (`space.getTable(sales.Order)`) worked. **What to do:** upgrade.
- Browser client: `odata.client(type)` and `odata.urlOf(type)` threw after the connection when the live service had dropped the type's entity set. The client now answers every call with `404` `NOT_FOUND`, as the one made from the URL does. A view of the set too.

## 0.0.33 (2026-12-26)

A Moost server can keep each request to the rows of one owner: name the field that says whose a row is, and write no hook for it. And a filter on a to-one relation holds whatever the service does with it: if your server limits the rows of `$with`, read the security section first. The peer dependencies are raised. Built and tested on Atscript 0.2.63, Atscript DB 0.1.260, Atscript UI 0.1.250, uniqu 0.6.2, Moost 0.7.39 and Wooks 0.8.30.

### Security

- Both hosts: a filter on a to-one relation in `$with` was sent inside `$expand`, and a service that ignores it there answered with a related row that the filter excludes. The OData standard does not say what `$filter` means in the expansion of a single row. **What was exposed:** a row of another organization, for example the customer of an order, although the relation was limited. The rows themselves were always filtered. **Who was affected:** a Moost server that limits the rows of `$with`, as `scopeRelations` of our guide [Your Own Rules](https://odata.atscript.dev/guide/own-rules#your-own-base-class) does, over an OData v4 service that ignores such a filter. SAP CAP applies it; for others, SAP Gateway and RAP included, we do not know. In the browser client the same filter could show a related row that does not match. **Not affected:** relations to many, OData v2 (such a `$with` was refused) and a server without a filter on `$with`. **Affected versions:** up to 0.0.32. **What to do:** upgrade; your code stays as it is. The related entity set is now asked which of the related rows match, and the others are `null`. **What it costs:** one more round trip for a read with such a filter, and none when no row has a related one. **What can fail now:** the read, when the caller may not read that entity set itself or it cannot be filtered by its key.

### Breaking (preview)

- Peer dependencies: Atscript 0.2.63 (`@atscript/core`, `@atscript/typescript`, and `unplugin-atscript` in the build), Atscript DB 0.1.259 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`), uniqu 0.6.2, and on a Moost server Moost 0.7.38 (`moost`, `@moostjs/event-http`) and Wooks 0.8.30. Atscript UI 0.1.218 stays. **What to do:** upgrade them in one step.

### Added

- Moost server: the owner of a row, `@db.table.ownedBy` of Atscript DB, works over OData v4 and v2. Put it on a generated type in an `annotate` block, and let `rowOwner()` of the controller say whose rows a request is for: reads, related rows, writes, foreign keys and the generated operations on rows stay with that owner. Before, every request to such a table was a `500`. A text that names the owner needs `@db.column.collate 'binary'`, your word that the service compares it exactly; without it the app does not start. How to check your service, and what the annotation cannot see: [Rows that belong to an owner](https://odata.atscript.dev/guide/own-rules#row-owner). In the browser client it protects nothing.
- `@atscript/db-odata`: `deleteMany` takes conditions beside its list of keys (`{ $or: [key, key], SalesOrg: "1000" }`) and checks them for each row. It was refused with `NOT_SUPPORTED`.
- Moost server: with Atscript DB 0.1.260, a query too long for an address, such as a filter of 600 order numbers, reaches your server as a `POST` and is answered as the `GET` would be. The service gets it as a `$batch`. With `batch: false` it gets one long `GET`, which it may refuse.
- OData v2: a filter on a to-one relation in `$with` works, on both hosts. It was refused with `400` `NOT_SUPPORTED`. One on a to-many relation still is, and the message names the way out.

### Fixed

- Moost server: `runOperation({ rows: [row] })` or `{ ids: [id] }` in an action of your own on one row (`@DbActionRow()`, `@DbActionID()`) called the service and then answered `500`, although the operation had run: a user who tried again ran it twice. It now answers as an action on rows does, with `matched: 1`. Several rows from such an action are refused before the service is called. **Who was affected:** only actions that you wrote yourself in this way; the generated ones take rows. **What to do:** upgrade. If you have such an action, check whether an operation ran more than once.

### Changed

- `@atscript/odata`: `planRead` lists the filters on to-one expansions in `related`, and its request holds them no longer. `buildReadRequest` refuses such a read (`UNSUPPORTED_EXPAND`). **What to do:** if you send planned requests yourself, ask the entity set of `related` too, or read through `createODataService`.
- `space.callOperation` and `callOperationByName` refuse `rows` of a set with `@db.table.ownedBy` (`OWNER_MISSING`), as the space does not know whose they are. The message shows the call that runs on the rows of any owner.

## 0.0.32 (2026-12-26)

A Moost server compiles again with Atscript DB 0.1.258 and later. Peer dependencies stay as in 0.0.31. Built and tested on Atscript 0.2.63, Atscript DB 0.1.259, Atscript UI 0.1.250, uniqu 0.6.2, Moost 0.7.39 and Wooks 0.8.30.

### Fixed

- Moost server: with Atscript DB 0.1.258 or later, TypeScript refused `provideDbSpace(space, "…")` with "Type 'ODataSpace' is not assignable to type 'DbSpace'", and so every other place that takes a `DbSpace`. Only the type check failed, the server ran as before. `getView` of an OData space now has the type that your version of Atscript DB gives it. **What to do:** upgrade `@atscript/db-odata` and `@atscript/moost-odata`, and take out a cast that you added for this.

### Known limit

- Atscript DB has, since 0.1.258, an annotation for the owner of a row, `@db.table.ownedBy`: it does not work yet on the tables of a Moost server over OData (requests answer `500`), and it protects nothing in the browser client. See [Limitations](https://odata.atscript.dev/guide/limitations).

## 0.0.31 (2026-12-26)

An override of a generated operation keeps the check, the form and the limits of its base. If you override an `op_…` method on a Moost server and put a decorator on it, read the security section first. The packages' own code is as in 0.0.30: the fixes are in Atscript DB and Moost, whose floors this release raises. Built and tested on Atscript 0.2.61, Atscript DB 0.1.255, Atscript UI 0.1.249, uniqu 0.6.1, Moost 0.7.37 and Wooks 0.8.29.

### Security

- Moost server: an override of a generated operation on rows lost the check of its rows when it had an `@DbAction` of its own, as our guide showed it for another label (`@DbAction("ReleaseOrder", { label: "…" })` over `op_ReleaseOrder`). **What was exposed:** a caller who may call the action could run it on rows that the service, or a rule of your own, marks as not available: no `disabled` was checked, neither the base's nor one on the override. The limit of 50 rows per request was gone too. Guards and the row scope (`transformFilter`) still held, and the service still applied its own checks. **Who was affected:** every override with an `@DbAction` of its own, whatever the types of its parameters. One without a decorator, or with a guard alone, kept the check. **Affected versions:** the fault is in Atscript DB up to 0.1.254, so what counts is its version, not ours. **What to do:** upgrade Atscript DB to 0.1.255, which this release asks for, and look at your overrides with a `disabled` of their own: it is checked now and replaces the base's, so repeat the base's condition if it should stay. `requiredFields` add up, and what you leave out comes from the base: [Another label or availability](https://odata.atscript.dev/guide/operations-override#relabel).
- Moost server: an override of a generated operation on rows dropped the form without a word when it had a decorator of its own (a guard, a label, `@DbAction`) and took `...args`. **What happened:** the operation was called without the values the user had entered, and a wrong form was answered with success, not with `400`. No unchecked value reached your method or the service: the form was missing in both. **Who was not affected:** an override without a decorator of its own, one that names its parameters (`rows, params`), and an operation that is not called on rows (`<Service>OperationsBase`), whose wrong body was a `400` in every case. **Affected versions:** the fault is in Moost up to 0.7.36. **What to do:** upgrade Moost to 0.7.37, which this release asks for: a right form reaches the operation, a wrong one is a `400`. If an operation ran through such an override, check whether its values are missing in the service.

### Breaking (preview)

- Peer dependencies: Atscript DB 0.1.255 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`), and on a Moost server Moost 0.7.37 (`moost`, `@moostjs/event-http`). Atscript 0.2.61, Atscript UI 0.1.218, uniqu 0.6.1 and Wooks 0.8.29 stay. **What to do:** upgrade them in one step. The schema of your database does not change.

### Fixed

- Docs: the guide said that the base's `disabled` still runs next to one of your own. One rule counts, the last one given.

## 0.0.30 (2026-12-26)

Fixes that a review of the docs found, and the same error code on both hosts for the same mistake in an aggregation or a `$cas`. If you copied the row scope from the guide [On a Moost server](https://odata.atscript.dev/guide/server), read "What to do" below: a caller could get rows they did not ask for. Peer dependencies stay as in 0.0.29. Built and tested on Atscript 0.2.61, Atscript DB 0.1.253, Atscript UI 0.1.248, uniqu 0.6.1, Moost 0.7.36 and Wooks 0.8.29.

### Breaking (preview)

- Browser client: a grouped read that OData cannot express is refused with the code a Moost server answers, no longer with `NOT_SUPPORTED` for all: `first`, `last` and any function the entity set does not offer `AGG_FN_NOT_SUPPORTED` (so also an aggregate on a set that cannot aggregate, such as every set on OData v2), a condition (`$where`) `AGG_WHERE_NOT_SUPPORTED`, `countDistinct` of several fields `AGG_FIELD_LIST_NOT_SUPPORTED`, an expression `AGG_EXPR_NOT_SUPPORTED`, two levels (`$from`) `AGG_NESTED_NOT_SUPPORTED`. `first` or `last` without `$rowOrder`, a `$rowOrder` without them and an unknown function are `INVALID_QUERY`. The status is `400` as before, and the other refusals stay `NOT_SUPPORTED`. **What to do:** if your code compares `body.code` with `NOT_SUPPORTED` after `aggregate()`, check for these codes, or for `status === 400`. `ODataQueryError` of `@atscript/odata` keeps its code `UNSUPPORTED_AGGREGATE` and says why in `reason`.
- Browser client: a `$cas` that is not the version token is `400` `INVALID_QUERY` with the path and the words of a Moost server: at `$cas.<field>` for another field or a number, at `$cas` for a set without a token and for a version other than the one the row carries. It was `NOT_SUPPORTED` with `CAS_NOT_SUPPORTED` on the entry. On an insert `$cas` is an unknown property (`ClientValidationError`, `UNEXPECTED_PROPERTY`). The adapter of `@atscript/db-odata` refuses a version number, which only a direct call can give it, with `INVALID_QUERY` too. **What to do:** replace checks for `CAS_NOT_SUPPORTED`; the code is gone, also from the type `ODataClientErrorCode`.

### Changed

- The list at the end of a generated `.as` file words two reasons without "yet": "singletons are not emitted" and "the stream is not exposed". The next generation of your models changes these lines, nothing else. The error of `geoSearch` and `geoPages` in the browser client lost the word too.

### Fixed

- Browser client: an entity set that the live service no longer has answers `404` `NOT_FOUND` after `connect()` too. Its URL went to the `fallback` client, which asked the page's own host for it, so a table over such a set showed an error about HTML. The URL of an entity set of a live service never goes to the `fallback` now, and `resolve` names its entity set. A service registered with fixed types is as before.
- Both hosts: the messages of an operation on several rows applied as one changeset (`changeSet`) carry their row's key as `id`, as those of an `isolated` run do. A message that names another row of the run by its key path has that row's key; one that names an entity the run was not called on has none.
- Types: a call by name takes the row of a typed client or table as it is: `callByName` in the browser, `callOperationByName` on a server. It was a compile error, and needed `row: { ...order }`.
- Moost server: the error of a write refused for want of a session names the options of `createODataSpace` that give it one (`sessions`, `init`, `headers`).
- Docs: the row scope of the guide replaced the caller's own filter by the scoped field. A request for the orders of organization 2000 was answered with those of 1000, the caller's own; no foreign row was shown. **What to do:** if your `transformFilter` spreads the filter (`{ ...filter, SalesOrg: … }`), combine the two: `{ $and: [filter, { SalesOrg: … }] }`.

## 0.0.29 (2026-12-25)

A hidden value inside an optional complex value no longer shows that it is there, and `@db.table.appendOnly` holds in the browser client too. If your server hides fields, read the security section first. The peer dependencies are raised. Built and tested on Atscript 0.2.61, Atscript DB 0.1.253, Atscript UI 0.1.248, uniqu 0.6.1, Moost 0.7.36 and Wooks 0.8.29.

### Security

- Moost server: a reader could tell that a hidden value was there, though not the value itself. **Who was affected:** a server that marks every member of an optional complex value `@db.writeOnly`, or hides them all. A row whose service held a value in them was answered with `{}`, one without a value with `null` or without the property. Such a complex value is now missing in the row in every case: rows, related rows and the entities an operation returns. For `@db.ignore` the browser client does the same in rows and related rows; it hands on the answer of an operation as it is. A required complex value stays, as `{}`. **Affected versions:** up to 0.0.28. **What to do:** upgrade together with Atscript DB 0.1.253, which this release asks for: it has the rule for the rows of a Moost server, this release the one for the answers of operations and for `@db.ignore`. Code that compares such a value with `null` finds `undefined` now.

### Breaking (preview)

- Peer dependencies: Atscript DB 0.1.253 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`) and what it asks for: Atscript 0.2.61 (`@atscript/core`, `@atscript/typescript`), and on a Moost server Moost 0.7.36 (`moost`, `@moostjs/event-http`) and Wooks 0.8.29 (`@wooksjs/event-core`, `@wooksjs/event-http`, `@wooksjs/http-body`). Atscript UI 0.1.218 and uniqu 0.6.1 stay. **What to do:** upgrade them in one step, and check that the lockfile holds one version of `@wooksjs/event-core` (`pnpm why @wooksjs/event-core`): two crash the server.

### Added

- Browser client: [`@db.table.appendOnly`](https://odata.atscript.dev/guide/annotations#db-table-append-only), for a table whose rows are added and never changed, such as a ledger. An update, a replace and a remove are refused with `400` `INSERT_ONLY` before any call, also through a writable view and in a batch, and `crud` in the metadata lists `insert` only. A Moost server refuses the same. The operations of the service still run.
- `@atscript/odata`: `declaredFields` also answers `veiled`, the optional nested objects that hold a hidden field; `dropHidden` takes a third argument for rows that are written.

### Fixed

- Browser client: a `$select` that excludes a complex value and a member of it is answered without the value on OData v2 and for collections, no longer refused. An unknown member next to its excluded parent is refused on v4 too.

## 0.0.28 (2026-12-25)

Three fixes: lists in your `annotate` blocks stay whole on live types, a required property that no create sends no longer blocks a create, and a wrong sort direction is refused. Peer dependencies stay as in 0.0.26. Built and tested on Atscript 0.2.58, Atscript DB 0.1.249, Atscript UI 0.1.245, uniqu 0.6.1, Moost 0.7.34 and Wooks 0.8.27.

### Changed

- A single value that is never null and never set on create (an OData v2 `sap:creatable="false"` alone, `Nullable="false"`, no key) is generated with `@db.default.store` next to `@db.writable.update`: no create sends it, so the service fills it. A create is no longer asked for a value it can't send, and the compiler of Atscript DB 0.1.248 and newer no longer warns about the property. **What to do:** generate your models again. **What changes:** a full replace may leave such a property out, and the `PUT` then resets it, as it resets everything it leaves out; before, the replace was refused.
- A `$sort` direction other than `1` or `-1`, such as `"desc"`, is refused: `400` `INVALID_QUERY` in the browser client, `INVALID_VALUE` from the engine, in reads, related rows and aggregates. Before, everything but `-1` sorted ascending without notice. Typed code can't write one; check queries that you build from text.

### Fixed

- Live types lost entries of a list. **Who was affected:** an app whose `annotate` block writes a list that the type already has, such as `@ui.form.attr`, `@ui.form.options` or `@ui.valueHelp.column`, repeating some entries and adding others. When the service's live `$metadata` differed from the generated model, only the added entries were left. The list is now the one your block writes.

## 0.0.27 (2026-12-24)

A request the service does not allow, a full replace for example, is answered as not supported and no longer as a failure of the service. Peer dependencies stay as in 0.0.26. Built and tested on Atscript 0.2.54, Atscript DB 0.1.244, Atscript UI 0.1.242, uniqu 0.6.1, Moost 0.7.27 and Wooks 0.8.17.

### Fixed

- A request whose method the service does not allow (`405`), for example a full replace (`PUT`) on a service that takes only `PATCH`, is `400` `NOT_SUPPORTED` with the service's message on both hosts, as a `501` is. A Moost server answered `502` `STORE_FAILED` ("The data service failed to answer the request"), as if the service were down. **What changes in the browser client:** the `ClientError` had `status` 405. If your code checks for that, check for `status === 400` and `body.code === "NOT_SUPPORTED"`; the service's error, with its own status, is the `cause`.
- Both hosts: a `405` or `501` without a message of the service itself (an empty body, a page or text of the web server) names the refused method: "The service does not allow PUT on this resource (HTTP 405)". Before, the caller read "HTTP 405" or the web server's text, which stays in the `body` of the `ODataError`.

## 0.0.26 (2026-12-24)

Nested writes of a Moost server reach the children a parent already has. If your server hides fields, read the security section first. Built and tested on Atscript 0.2.54, Atscript DB 0.1.244, Atscript UI 0.1.242, uniqu 0.6.1, Moost 0.7.27 and Wooks 0.8.17.

### Security

- Moost server: a view without a key answered fields that the server hides. **Who is affected:** a server that hides fields with `hasField` in a view without a key, where the view has a host-computed field (`@db.compute.host`) that names no inputs, for a caller who may see none of the view's other fields. A `$select` of that host field alone returned the whole rows, hidden fields included. It is refused with `400` now, and nothing is sent to the service. **Affected versions:** seen with Atscript DB 0.1.243, the only version tested for it. The fault is in Atscript DB, so what counts is its version, not ours; 0.1.244 fixes it. **What to do:** upgrade Atscript DB to 0.1.244, which this release asks for. `hasField` refuses only the fields a request names; if you hide fields with it, leave them out of the rows too: [Hide a field from some users](https://odata.atscript.dev/guide/server#hide-fields).

### Breaking (preview)

- Peer dependencies: Atscript DB 0.1.244 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`) and what it asks for: Atscript 0.2.53 (`@atscript/core`, `@atscript/typescript`), and on a Moost server Moost 0.7.27 (`moost`, `@moostjs/event-http`) and Wooks 0.8.17 (`@wooksjs/event-core`, `@wooksjs/event-http`, `@wooksjs/http-body`). Atscript UI 0.1.218 and uniqu 0.6.1 stay. **What to do:** upgrade them in one step, and check that the lockfile holds one version of `@wooksjs/event-core` (`pnpm why @wooksjs/event-core`): two crash the server. With Atscript UI, skip 0.1.241. Do not stay on Atscript DB 0.1.243. We saw two faults there over OData, both gone in 0.1.244; older versions were not tested for them:
  - Where the foreign key is part of the child's key, a nested `$update` whose key names another parent, with no such row stored, wrote this parent's own child with the same rest of the key (order 2, item 20 in a write of order 1 wrote item 20 of order 1).
  - In the same case, a nested `$remove` that names another parent's child deletes this parent's own. Our releases up to 0.0.25 refused every nested `$remove`, so it takes this version of `@atscript/db-odata` on Atscript DB 0.1.243.

### Fixed

- Moost server: a write that carries related rows failed on children that already exist, after the parent was written: it answered `400` `NOT_SUPPORTED`, with the change of the parent saved. The children are written now, each only while it belongs to this parent. An entry that names a child of another parent is refused with `409` `CONFLICT` before anything is written, in `$remove` too. **Who was affected:** a server that raises `@db.depth.limit` on a type with a to-many relation, or makes such a write in a table call. Every write that drops a child failed: `$remove`, and `$replace` or a `PUT` whose list leaves one out. Where the foreign key is not part of the child's key, `$update`, `$upsert` and the kept children of `$replace` and of a `PUT` failed too. All versions up to 0.0.25. What such a write sends, and what stays written when a child fails: [Relations in writes](https://odata.atscript.dev/guide/relations#nested-writes).
- Moost server: under a role with `allowedFields`, a `PUT` emptied the fields the role may not write. It is refused with `400` now; a `PATCH` changes only the allowed fields.
- Moost server: `/meta` lists a table with a `@db.writeOnly` field as not searchable. Its `$search` was refused before too, but Atscript UI showed the search box.

### Changed

- `@atscript/db-odata`, the calls of its adapter (`ODataAdapter`), which Atscript DB makes: `updateOne` and `replaceOne` take a filter with conditions beside the whole key, as `deleteOne` does: an entity that does not meet them is not written. The `updateOne` and `replaceOne` of a table take a row, no filter. `deleteMany`, of the adapter and of a table, takes a filter that names each row by its whole key and deletes them one by one.

### Added

- `@atscript/odata`: `changeByKey` has the option `conditional`, for a write whose entity has to meet conditions beside its key.

## 0.0.25 (2026-12-24)

A security fix for Moost servers that hide fields. With it, a related row holds exactly the fields its `$select` names, on both hosts. Built and tested on Atscript 0.2.51, Atscript DB 0.1.242, Atscript UI 0.1.240, uniqu 0.6.1, Moost 0.7.26 and Wooks 0.8.16.

### Security

- Moost server: the key of a related row was answered although the server hides it. **Who is affected:** a server with our controllers over a `@atscript/db-odata` space that hides the key of a related type with `hasField` (`Shipper.ShipperID`). A caller who named another field of the relation (`$with=Shipper($select=CompanyName)`) got the hidden key with it. A key marked `@db.writeOnly` was answered too, also without a `$select`; that takes a hand-written type that does not mark its key with `@meta.id`, since Atscript DB refuses the two together. Only the value of that key was returned, no other hidden field. **Affected versions:** all up to 0.0.24. **What to do:** upgrade. In every version, this one included, `hasField` refuses only the fields a request names: a `$with` entry without a `$select`, or with one that leaves other fields out, returns whole related rows, hidden fields included. If you hide fields with `hasField`, leave them out of the rows too: [Hide a field from some users](https://odata.atscript.dev/guide/server#hide-fields). The key of the rows of the read itself is always returned, by design ([row identification](https://db.atscript.dev/http/customization#hasfield)). In the browser client nothing can be hidden from the user, who reads the service directly.

### Breaking (preview)

- Both hosts and table calls: a related row no longer carries a key its `$select` did not name, for example `$with: [{ name: "coffee", controls: { $select: ["name"] } }]`. **What to do:** where the app uses the key of related rows (a list key, a link, a save), name it in the entry: `$select: ["ID", "name"]`. An entry without a `$select` still returns whole rows, and the rows of the read itself still carry their key.

### Changed

- Browser client: a read with a `$select` leaves out what the service sends unasked, as a Moost server does: a field SAP CAP makes its ETag from (`modifiedAt`), and on OData v2 the other members of an object of which the `$select` names a part (`["Address.City"]`).
- Browser client: a view with a host field that reads a collection refuses a `$select` that leaves a member out of that collection (`{ "Addresses.City": 0 }`), as the entity set does. It cut the rows before.

### Added

- `@atscript/odata`: `rowShapeOf` and `shapeRows`, which cut the rows of a read to its `$select`. Both hosts use them.

## 0.0.24 (2026-12-23)

One rule for what a `$select` returns, on both hosts. A row of the read itself is complete enough to show and save: with the fields you name come the key, the currency or unit of a named amount, and the version token `__etag`. A related row (`$with`) holds its key and the fields you name. The rule in the docs: [What a `$select` returns](https://odata.atscript.dev/guide/server#select). Built and tested on Atscript 0.2.51, Atscript DB 0.1.240, Atscript UI 0.1.240, uniqu 0.6.1, Moost 0.7.26 and Wooks 0.8.16.

### Breaking (preview)

- Peer dependencies: Atscript DB 0.1.240 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`). The others stay.
- Browser client: an amount named in the `$select` of a `$with` entry comes without its currency or unit, as from a Moost server. **What to do:** where you show such an amount, name the currency next to it: `$with: [{ name: "coffee", controls: { $select: ["price", "currency_code"] } }]`. The rows of the read itself need no change.
- `@atscript/odata`, only if you call the engine yourself (`service.read`, `readOne`, `plan`, `url`, `planRead`, `buildReadRequest`): it selects what `select` names, and the key. It no longer adds the currency or unit of an amount. **What to do:** name it, `select: ["price", "currency_code"]`. `readSpecFromUniquery` adds it for the rows of the query, not for those of a `$with` entry, when you pass it the `model`.
- `@atscript/odata`: the option that switched this off is gone. **What to do:** delete `read: { selectUnits: … }` from the settings of a service and from the options of a call, also where `init` of a space, `call` of the browser client or `combineAuth` returns it. With it go the type `ReadRequestOptions`, the last parameter of `planRead`, `buildReadRequest` and `buildCountRequest`, and the second one of `service.plan` and `service.url`.

### Changed

- Moost server: a row read with a `$select` that names fields carries the version token `__etag` too, unless the server hides it, as in the browser client. Saved as it was read, it is checked for conflicts: read it again before you save it a second time, or the second save is a `409` (in an array, a row that `matchedCount` leaves out). An update without the token stays unchecked. This comes with Atscript DB 0.1.240.
- Browser client: a `$select` that leaves out the version token (`{ __etag: 0 }`) gets rows without it, as from a Moost server.

## 0.0.23 (2026-12-23)

A Moost server no longer makes up a missing key on a replace, and a `$select` that leaves out a currency is followed. Built and tested on Atscript 0.2.51, Atscript DB 0.1.239, Atscript UI 0.1.240, uniqu 0.6.1, Moost 0.7.26 and Wooks 0.8.16.

### Breaking (preview)

- Peer dependencies: Atscript DB 0.1.239 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`). The others stay.

### Changed

- Browser client: a `$select` that leaves out a currency or unit (`{ currency: 0 }`) gets rows without it, as on a Moost server, at the top level, inside an object and in `$with`. It came back with the amount. A `$select` that names the amount still brings its currency.

### Fixed

- Moost server and table calls of `@atscript/db-odata`: a replace (`PUT`, `replaceOne`) that lacked its key could store a new entity. When the missing key, or the missing part of a composite key, was a GUID the service can generate (`@db.default.uuid`), the table layer made one up, sent the row under it and answered as if it had replaced a row; a service that creates on `PUT` then stored a new entity. It is refused now (over HTTP with `400`) and nothing is sent, as for every other key. The flaw is in Atscript DB up to 0.1.238, and upgrading `@atscript/db` to 0.1.239 closes it; this release requires that version. If you can't take this release yet, upgrade the Atscript DB packages: 0.0.22 accepts 0.1.239. The browser client was not affected.
- Browser client: a view with a host field that reads the currency of an `Edm.Double` amount returned the amount without it. The model has no annotation for such an amount, which the view went by.
- A `$select` of an object and a part of it (`["Address", "Address.City"]`) asks the service for the object only. A view with a host field that reads the object sent both too.
- Docs: a Moost server returns the version token `__etag` with a `$select` of named fields only when it names `__etag` too; the docs said every row carries it. **If you save rows read that way, add `__etag` to the `$select`**: without it a save overwrites what someone else changed since ([Version tokens](https://odata.atscript.dev/guide/writes#version-tokens)). The browser client always returns it.

## 0.0.22 (2026-12-23)

A security fix for Moost servers, and the two hosts refuse a wrong grouped read and a wrong `$select` alike. Built and tested on Atscript 0.2.50, Atscript DB 0.1.238, Atscript UI 0.1.240, uniqu 0.6.1, Moost 0.7.26 and Wooks 0.8.16.

### Security

- Moost server: a read of an amount or quantity could return its currency or unit although the server hides that field. It took a property with `@db.amount.currency.ref` or `@db.unit.ref` and a referenced field hidden by `@db.writeOnly`, by a `transformProjection` hook or by `hasField`: `$select=price` then returned the hidden currency too, on `/query`, `/pages` and `/one`. With a `transformProjection` hook that names the fields to read, a read without `$select` returned it as well. No other field was affected, and neither were related rows inside `$with`. The flaw is in Atscript DB up to 0.1.237, and **upgrading `@atscript/db` and `@atscript/moost-db` to 0.1.238 is what closes it**; this release requires that version. If you can't take this release yet, upgrade those two: 0.0.21 accepts them. The browser client was not affected: it reads with the user's own session.

### Breaking (preview)

- Peer dependencies: Atscript DB 0.1.238 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`) and what it asks for: Atscript 0.2.50 (`@atscript/core`, `@atscript/typescript`), and on a Moost server Moost 0.7.26 (`moost`, `@moostjs/event-http`) and Wooks 0.8.16 (`@wooksjs/event-core`, `@wooksjs/event-http`, `@wooksjs/http-body`). Atscript UI 0.1.218 and uniqu 0.6.1 stay.
- Moost server, with Atscript DB 0.1.238: a `transformProjection` hook that names an amount itself, for example in a default list of columns, names its currency or unit too. Nothing adds it after the hook.

### Changed

- Browser client: a `$select` map that both includes and excludes fields (`{ Name: 1, Phone: 0 }`) is refused with `400` `INVALID_QUERY`, as on a Moost server. It read the included fields.
- Browser client: an empty `$select` (`[]` or `{}`) reads every field, as on a Moost server. It read only the key.
- `sum` or `avg` of a property that is no number is refused with `INVALID_QUERY` at `$select`, in the words of Atscript DB. It was `NOT_SUPPORTED` at the field.

### Fixed

- A `$having` on a property that is not in `$groupBy` says so; the message claimed that the type had no such property. Another member of a grouped complex value (`Address.Country` with `Address.City` grouped) went to the service and is refused. A `$sort` by such a property gets the same message.
- Browser client: a view with a host field that reads an object (`@db.compute.host 'Address'`) returned the whole object for a `$select` of a part of it (`["Address.City", "card"]`). It returns the part (on OData v2, which selects an object as a whole only, still the object); the computation still gets the whole object. A `null` object is left out when the `$select` asks for no part of it, and a host field that holds the object itself stays whole.
- Browser client: a view with a host field that reads a currency or unit (`@db.compute.host 'currency'`) returned a selected amount without it, and one that reads an amount returned that amount's currency unasked. Besides the host fields, the rows hold what the entity set returns for the same `$select`.
- A text pattern on a number says that OData cannot match one; a Moost server's message named an internal operator of Atscript DB.

## 0.0.21 (2026-12-22)

A security fix. Built and tested on Atscript 0.2.48, Atscript DB 0.1.234, Atscript UI 0.1.236, uniqu 0.6.1, Moost 0.7.25 and Wooks 0.8.15.

### Security

- Moost server: a request could read fields it must not see. A crafted `$select` that named a field and excluded others (`$select=Phone,-CompanyName`) returned `@db.writeOnly` fields, on `/query`, `/pages` and `/one`, and of related rows inside `$with`. A `$select` of write-only fields only returned the fields a `transformProjection` hook hides. The flaw is in Atscript DB up to 0.1.231, and **upgrading `@atscript/db` and `@atscript/moost-db` to 0.1.232 is what closes it**; this release requires that version. If you can't take this release yet, upgrade those two: 0.0.20 accepts them. The browser client was not affected: it reads with the user's own session.
- Moost server: a `transformProjection` hook that answered its `$select` map with `true` and `false` instead of `1` and `0` had every field read, write-only ones included. The map is now read as Atscript DB reads it, in your own table calls too. This one was in `@atscript/db-odata` and is fixed here.
- Moost server: one short URL with a repeated `$select` could use up the server's memory. It is refused with `400`. The flaw is in `@uniqu/url` up to 0.6.0 and closed in 0.6.1, which `@atscript/moost-db` 0.1.232 asks for.

### Breaking (preview)

- Peer dependencies: Atscript DB 0.1.232 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`) and uniqu 0.6.1 (`@uniqu/core`). The others stay.
- Moost server, with Atscript DB 0.1.232: a `$select` that both names and excludes fields is refused with `400`. One of write-only or hidden fields only answers the key, or a `400` on a view without one. An exclusion of every field is refused for related rows and on such a view; elsewhere it answers the key. A grouped read's `$select` is a list, and a read with neither a `$groupBy` field nor an aggregate is refused with `INVALID_QUERY`. A controller whose row key is `@db.writeOnly` does not start.

## 0.0.20 (2026-12-22)

A full review of the packages: data that was missing or shown when it should not be, saves that reported the wrong result, and a browser client about 32 KB (gzip) lighter in an app's first download (the whole client: 151 KB before, 120 KB after). Built and tested on Atscript 0.2.48, Atscript DB 0.1.231, Atscript UI 0.1.233, Moost 0.7.25 and Wooks 0.8.15.

### Security

- A read answers only what its type declares. An external view or an interface of your own with fewer properties than its entity set, and a type with an `@db.ignore` field, returned the other properties when the request had no `$select`. Related rows and value helps included; the browser client leaves `@db.ignore` fields out too.
- Moost server: the entities an operation returns come without their `@db.writeOnly`, `@db.ignore` and undeclared fields.
- `createODataSpace({ headers: () => … })`: calls with different credentials no longer share a session and a CSRF token. The same for the browser client in a server process that serves several users: calls whose `headers` are computed, and clients whose `call.headers` hold credentials, share no cookies, no token and no `$batch` unless you give a session. Credentials from `init` were never affected.
- Moost server: a scope or filter condition without a value (`{ SalesOrg: undefined }`, a user without an organization) beside the key is refused with `400`. It was dropped, and the row was read or deleted unscoped.
- Moost server: a write request that carries a related to-one row (`{ ID: 1, coffee: { name: "…" } }`) is refused with `400` `DEPTH_EXCEEDED` unless the type declares `@db.depth.limit`, as one with to-many rows is. It changed the related row without any rule of that row's own controller (Atscript DB 0.1.231). Link a row by its foreign key.
- Docs: the `SalesTable` recipe, which limits a user to their own rows, had two gaps. It now covers updates and replaces (`guardWrite`; without it, an update could change another organization's row and move it into the user's own) and the related rows at every level of `$with`. **If you copied it, copy it again** ([Your own base class](https://odata.atscript.dev/guide/server#your-own-base-class)): upgrading alone does not fix your copy.

### Breaking (preview)

- Peer dependencies: uniqu 0.6.0 (`@uniqu/core`), Atscript 0.2.48 (`@atscript/core`, `@atscript/typescript`), Atscript DB 0.1.231 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`), and on a Moost server Moost 0.7.25 (`moost`, `@moostjs/event-http`) and Wooks 0.8.15 (`@wooksjs/event-core`, `@wooksjs/event-http`, `@wooksjs/http-body`). Atscript UI 0.1.218 stays. Build your models with `unplugin-atscript` 0.2.48 and regenerate them.
- Moost server, with Atscript DB 0.1.231: a request nests `$with` at most four levels, a create or replace without a required foreign key is refused with `400` (mark a key the service fills with `@db.default.store`), and a filter value with a comma needs quotes in the URL (`name='a,b'`). With Wooks 0.8.15, `cookie(name)` of `currentIncomingRequest()` is case-sensitive.
- Moost server: properties a service sends without declaring them (open types), and navigations nobody asked for, are left out of rows. An operation's `details` carry no `longtextUrl`.
- The space's `headers` function takes no argument and is called once per table operation, not per HTTP call.
- A `baseUrl` with a query string is refused: pass the options in `query`.
- A read whose related rows take more pages than `maxPages` fails with `PAGE_LIMIT`, where it returned a part of them.
- An OData v4 function call sends a nullable parameter you leave out as `null`, unless it is `Core.OptionalParameter` or a collection.
- An update or replace the service answers by creating the row (SAP CAP's `put_as_upsert`) counts as `{ matchedCount: 0 }`.
- With `entitySets`, a type outside the selection no longer labels a dictionary in it (`@ui.dict.label`).

### Added

- `pages()` and `/pages` on a set that cannot count, on both hosts, with the count known so far, so its tables and pickers work; `count()` stays refused.
- Labels, texts and bounds of an OData v4 type definition reach the properties and parameters that use it.
- `ODataDrift.unreadable`: value-help documents that could not be read, with the reason.
- `ODataClientOptions.connect` receives the `signal` of the call that connects.
- `@atscript/odata`: `completePatch`, `pageRead`, `runResult`, `declaredFields`, `declaredSelect`, `keepDeclared`, `dropHidden`, `hidesFields`, `credentialHeaders`, `ODataWriteResult.created`, `ServiceModel.declarations`, `ServiceModelBuild.selected`, `DecodedEntity.partial`, `ODataTransport.headersPerCall`.

### Changed

- The `$metadata` parser and the rest of what only a changed service or a missing model needs load on demand. Regenerate your models to spare the browser the planning at start, too; older ones keep working.
- A CSRF token is reused for 15 minutes by default (was 3).
- The metadata and validator of a set are built once for all its clients; types with a base type decode faster.

### Fixed

Reads

- Related rows a service sends in pages (`Nav@odata.nextLink`, `__next`) are read to their end, at every depth, on both hosts; the first page looked like all of them. The same for operations that return a collection.
- `$select: { "Address.City": 0 }` leaves the member out in the browser too; an unknown excluded name is refused.
- Moost server: a type with a `@db.writeOnly` member inside a collection of complex values can be read; over HTTP the whole collection is left out.
- Moost server: a `$select` of members inside a collection of complex values asks the service for the collection and cuts its items to them.
- Browser client: a filter, sort, grouping or aggregate by an `@db.ignore` field is refused as an unknown field, as on a Moost server.

Writes

- Browser client: emptying an optional member of a complex value is stored; it was reported as saved and kept its old value.
- Moost server: `DELETE` works on a controller that overrides `transformFilter`; every one was refused with `400`. The same for a scope through a relation (`{ order: { $some: { … } } }`), on OData v4. A row outside the scope answers `404`; one inside is deleted with the ETag it was read with, so it can't leave the scope in between.
- Moost server: an update no longer erases a `@db.writeOnly` member of a complex value that it leaves out.
- `@db.ignore` fields are dropped from every write, inside complex values too.
- `null` for a collection is sent as the empty collection, in an action's parameters too.
- OData v2: an `Edm.DateTimeOffset` given with an offset is written as its instant; SAP CAP's v2 adapter stored it shifted.
- A calendar date given as a number or a bare digit string (`20240131`) is refused, not read as a day in 1970. Pass `YYYY-MM-DD` or a `Date`. An `Edm.Int64` given as a number beyond 2^53 is refused, as in a filter.
- An update whose values are all `undefined` writes nothing.
- A CSRF token fetch that hangs no longer blocks the later writes of the session.
- Array insert on a service without `$batch`: one row refused before sending no longer keeps the others from being sent.

Drafts and errors

- When two saves of one record by the same user meet, the one that loses its draft gets a `409` that says so, instead of "nothing matched" or a `404`. The service's own text is kept ([Two saves at once](https://odata.atscript.dev/guide/drafts#two-saves-at-once)).
- A save whose draft another save replaced no longer deletes that other save's draft.
- A save aborted or timed out while Edit runs no longer leaves a draft that locks out other users (OData v4); the caller gets the error at once, and the draft is cleared in the background.
- A `409` keeps its field messages, and warnings of the change and of Prepare come back with the save.
- SAP Gateway's "An exception was raised" no longer hides the real message.

Metadata

- An entity set named in `entitySets` that the live service dropped no longer makes `connect()` fail: the set answers `404` and the drift report names it.
- With `entitySets`, your `annotate` changes and the drift report are right when a type has several entity sets.
- A value-help document the service is too busy to answer is read once more, then taken as saved: the picker stays.
- A service that says it has no `$batch` gets none when the app runs on the generated model.
- A `$metadata` read that hangs no longer blocks every later call: it is cancelled once all waiting calls have given up by their `signal`, and the next call reads again.
- One caller's abort no longer rejects `connect()` for the others; a call aborted while the service connects is answered at once.
- A property, navigation or parameter named like a member every JavaScript object has (`constructor`, `toString`) is left out and listed in the trailer.
- Capabilities of SAP value-help services that write `SAP__capabilties` are read.
- `odata.call(ops.X.y, { row: { ID: 1 } })` compiles without `__etag` (after regenerating).

## 0.0.19 (2026-12-17)

Built and tested on Atscript 0.2.47, Atscript DB 0.1.230, Atscript UI 0.1.232 and Moost 0.7.24. uniqu 0.5 adds `$size` (an array's length) and types a filter on an array field by its elements. Neither reaches the service: `$size` is refused on every field, and a collection-valued property (`Collection(...)`) stays non-filterable, on both hosts and before any call: nothing is turned into `/$count` or `any()` ([Limitations](https://odata.atscript.dev/guide/limitations#by-design)).

### Breaking (preview)

- Peer dependencies: uniqu 0.5.0 (`@uniqu/core`), Atscript 0.2.47 (`@atscript/core`, `@atscript/typescript`) and Atscript DB 0.1.230 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`). Atscript UI 0.1.218, Moost 0.7.21 and Wooks 0.8.14 stay. Build your models with `unplugin-atscript` 0.2.47.

### Fixed

- A list given as a field's filter value (`{ Status: ["O", "C"] }`, which uniqu's types no longer accept) is refused with `INVALID_VALUE` and a pointer to `$in` in the browser, as on a Moost server, instead of as an unknown operator `"0"`. A collection-valued property keeps its own refusal.

## 0.0.18 (2026-12-14)

Built and tested on Atscript 0.2.45, Atscript DB 0.1.226, Atscript UI 0.1.226 and Moost 0.7.23; the peer floors are unchanged.

### Fixed

- The browser client's `meta()` leaves `@db.ignore` fields out of `fields`, children included, as a Moost server's `/meta` does, so a view's fields are the same on both hosts; `type` still carries them.

## 0.0.17 (2026-12-07)

Ecosystem round 34: Atscript 0.2.43, Atscript DB 0.1.221, Atscript UI 0.1.218, Moost 0.7.21 and Wooks 0.8.14; uniqu stays. Atscript DB's search excerpts (`$snippet`) are refused on both hosts, as OData's `$search` returns no matched passages ([Limitations](https://odata.atscript.dev/guide/limitations#by-design)).

### Added

- `preflight(data, mode)` on the browser client, as on Atscript DB's client: the checks `insert()` (`"insert"`), `update()` (`"patch"`) or `replace()` (`"replace"`) runs before it sends anything, run without sending. It throws what the write would throw, with the same entries and paths (a write the set or a read-only view refuses, a `$cas` the set cannot compare, what OData cannot express, a payload the type rejects), and returns the payload as the write sends it. Unlike Atscript DB's client, the version token is not in that payload: the write sends it as `If-Match`. See [Checking a write without sending it](https://odata.atscript.dev/guide/writes#preflight).

### Breaking (preview)

- Peer dependencies: Atscript 0.2.43 (`@atscript/core`, `@atscript/typescript`), Atscript DB 0.1.221 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`), Atscript UI 0.1.218 (`@atscript/ui`), Moost 0.7.21 (`moost`, `@moostjs/event-http`) and Wooks 0.8.14 (`@wooksjs/event-core`, `@wooksjs/event-http`, `@wooksjs/http-body`). Atscript DB 0.1.221's client is the one with `preflight`, and its packages ask for the rest of this round. uniqu 0.4.0 (`@uniqu/core`) stays. Build your models with `unplugin-atscript` 0.2.43.

## 0.0.16 (2026-12-05)

### Added

- A draft-enabled set's child rows are recognised without `Common.DraftNode`, which is deprecated and which some services leave out: a set keyed by `IsActiveEntity`, with draft navigations (`SiblingEntity` or `DraftAdministrativeData`), is a draft node when a navigation of a draft root (or of such a node) leads to it, or its `Common.DraftActivationVia` names a draft root. A set that only looks drafted (no `IsActiveEntity` key, no draft navigations) never is one. Its writes then go through its root's draft, as with the term.
- A build-time model saved by 0.0.15 or earlier recognises child rows without `Common.DraftNode` only after it is regenerated (`asc -f dts`, or your build).
- SAP CAP with `cds.fiori.draft_new_action`: its draft root names a NewAction, and a plain `POST` to the set saves the new row itself. On OData v4 an insert of such a root is now that one `POST` (the service's own checks run, no draft is made, the key comes from its answer); updates, deletes and child rows still go through the draft. A NewAction anywhere else (an SAP system, SAP CAP on OData v2) still refuses the root's insert with the reason.

## 0.0.15 (2026-12-05)

### Changed (breaking)

- Own drafts are discarded at once on both hosts. When a save (or a delete) of a draft-enabled set meets a draft of the record that the same user made, the draft is discarded, whatever its age, and the request sent again, once: the save goes through with what was sent. That includes, in the browser, a draft the person left open in an SAP Fiori® app, whose unsaved changes are dropped. Another user's draft is still a conflict and never touched.
- `draftLeftovers` takes `"discard"` (the default) or `"report"` (an own draft is a conflict, "You have an unsaved draft of this record in another app."), on the engine, the Moost server's `createODataSpace` and the browser client's registration. `"reclaim"` and its ten minutes are gone.

## 0.0.14 (2026-12-05)

Writes to draft-enabled sets work on OData v2 too: SAP® Gateway services with BOPF drafts, RAP on OData v2, and SAP CAP served through its OData v2 adapter. The app saves like it does anywhere else; the library runs the service's draft steps inside that one save, as on OData v4. Ecosystem round 29 (performance only): Atscript 0.2.36, Atscript DB 0.1.215, Atscript UI 0.1.212, Moost 0.7.15 and Wooks 0.8.10; uniqu stays.

### Added

- An insert, update, replace or delete of a draft-enabled OData v2 set runs the service's draft steps: Edit, `MERGE` (or `PUT`) of the draft, Preparation, Activation; an insert `POST`s a new draft, a root's delete is a plain `DELETE`. The draft actions are the function imports the set's draft record names, called with every key property in the URL.
- A draft with a key of its own (SAP Gateway's BOPF drafts mint a `DraftUUID`; the saved row carries the zero one) is addressed by the key the service's answer to Edit or `POST` names. A child row's draft, and a leftover draft to discard, is found through its saved row's `SiblingEntity`, as SAP's own v2 apps find it. The same holds for the OData v4 sets whose key has a `DraftUUID`.
- An activation message with an absolute OData v2 target (`/OrderSet(…)/Field`, `/OrderItemSet(…)/Field`) arrives at the written row's field.
- Child rows with no navigation back to their parent, where the parent's referential constraint names it by the row's own key, and the one child row a parent holds (a to-one composition: changed and deleted, not created) are written through their root's draft.

### Changed

- Every OData v2 draft import (Edit, Preparation, Activation, a DiscardAction) declares `Content-Type: application/json`, under the `sap` dialect too, as SAP's own v2 apps send them. Without it SAP CAP's v2 adapter drops `PreserveChanges`, and an Edit took over another user's expired draft. Other v2 function imports are sent as before.
- A step on an OData v2 draft carries `If-Match: *` only where the set declares a version token, as SAP's own v2 apps send it; deleting a draft always does. OData v4 is unchanged.
- **Generated models leave out the draft machinery's own types and sets (regenerate):** `DraftAdministrativeData` (and `I_DraftAdministrativeData`), the type of SAP CAP's draft messages, and the types only the draft operations return or take (RAP-on-v2's `DummyFunctionImportResult` stays where a business action returns it, SAP Gateway's `DraftValidationResult`). A selection that names such a set lists it as skipped. A model module shipped without a selection leaves those complex and enumeration types out too.
- The property that gates a draft step the set's draft record names (its v2 `sap:applicable-path`, as RAP-on-v2's `Prepare_ac`, or `Copy_ac` of a copy the record lists among its new actions) is draft machinery: no longer in the generated types, the rows or `/meta`. A business action's gate (an `…Activate_ac` beside SAP Gateway's `…Activation`) stays a field.
- A draft child row whose route up its composition parents ends at another draft root than the ones its `Common.DraftActivationVia` names is refused with the reason (a name of a set that is no draft root is not read).
- A draft-enabled set whose draft actions take a parameter the draft steps cannot fill refuses its inserts and updates with the reason.
- A code the service computes (`@meta.readonly`, a key it assigns included) with a value help or a foreign key now shows its label (its text, `@ui.valueLabel`) even when a pick would not fill the text: it is in no form, so its text never goes stale. Atscript UI 0.1.212 no longer warns there. Regenerate to get them.

### Fixed

- A Moost server reclaims an old own draft on OData v2 too: the draft's last change in OData v2's `/Date(…)/` form is read.
- A new child row of a draft type whose draft rows have a UUID of their own (SAP Gateway's `ActiveUUID` shape) answers no key, never its draft's.
- An activation message whose absolute target starts at a set between the draft root and the written row (`/LegSet(…)/to_Stop(…)/Name`) arrives at the field; on an insert whose key the service has yet to assign, a message about another new row no longer lands on the new row's field.
- An OData v2 draft set that declares optimistic concurrency without naming its properties gets `If-Match: *` on its draft steps.
- A child row's key that lacks a part its route to the root is read from answers `MISSING_KEY`, as any write's missing key part does.

### Breaking (preview)

- Peer dependencies: Atscript 0.2.36 (`@atscript/core`, `@atscript/typescript`), Atscript DB 0.1.215 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`), Atscript UI 0.1.212 (`@atscript/ui`), Moost 0.7.15 (`moost`, `@moostjs/event-http`) and Wooks 0.8.10 (`@wooksjs/event-core`, `@wooksjs/event-http`, `@wooksjs/http-body`): the round Atscript UI 0.1.212 belongs to. uniqu 0.4.0 (`@uniqu/core`) stays. Build your models with `unplugin-atscript` 0.2.36.

## 0.0.13 (2026-12-05)

Writes to draft-enabled sets work on OData v4. A service with drafts (SAP RAP v4, or SAP CAP's `@odata.draft.enabled`) takes writes only through its draft steps, so the library runs them inside one ordinary save: Edit, the change on the draft, Prepare, Activate. The app saves like it does anywhere else and never sees a draft: the generated types, `/meta` and the rows carry no `IsActiveEntity` or other draft field, and the key is the business key. SAP CAP is verified against SAP CAP 10.2.2 (a replace of a draft fails there when the service sets `put_as_replace`, which SAP CAP's own `PUT` on a draft does not survive; an update works); RAP v4 is built to SAP's documented draft protocol and to what SAP's own clients (the UI5 V4 model, Fiori elements) send, and tested against SAP's Fiori mock server with RAP-shaped metadata, not against a live RAP system. OData v2 draft sets stay read-only. See [Draft-enabled Sets](https://odata.atscript.dev/guide/drafts).

### Added

- An insert, update, replace or delete of a draft-enabled OData v4 set runs the service's draft steps. Update: Edit of the active row (with `PreserveChanges=true` where declared, and the caller's version token), `PATCH` of the draft, Prepare, Activate. Insert: `POST` to the set, Prepare, Activate; the key is the one Activate answers, so late numbering is covered. Delete: a plain `DELETE` of the active row. A node (child) row is written through its root's draft: the root is found up the node's composition parents, a new row is posted to its parent draft's navigation. A failure once a draft exists discards it (the root's `DiscardAction`, else `DELETE` of the draft) and reports the failure.
- An activation's messages arrive at the written row's fields (`$Parameter/_it/ProjectName` → `ProjectName`); one about another row or the draft as a whole is a message about the row.
- A draft or lock that blocks a write (another user's draft, a lock) is `409` `CONFLICT` with the service's message on both hosts (`ODataWriteError` `DRAFT_LOCKED` in the engine). Another user's draft is never touched.
- An own draft left behind: a Moost server (a live space) discards one last changed more than ten minutes ago and edits (or deletes) again, once; a younger one is a conflict. The browser client reports every own draft as a conflict: "You have an unsaved draft of this record in another app." (`draftLeftovers` of the engine, `"report"` by default.)
- `warn` (a setting of the engine): where it logs a draft it could not discard after a failed write; `console.warn` by default. A Moost server's live space passes its logger.
- A draft write never joins a `$batch` changeset: it runs alone once the batch has been answered, and the rows of one call (an insert of several rows) one after the other. One engine saves the writes of one record one after the other, so a double-click does not meet its own draft; a write waiting for its turn still stops when its signal aborts, having sent nothing.
- `EntitySetDescription.draftRefused`: the writes of a draft-enabled set its draft steps cannot carry, each with why (every write on OData v2). `writeRefusal` and `allowedWrites` go by it, and refuse every write of a draft-enabled set whose description does not have it.

### Changed

- **Generated models of draft-enabled sets change (breaking, regenerate).** They lose the draft machinery: `IsActiveEntity`, `HasActiveEntity`, `HasDraftEntity`, the draft timestamps, `DraftUUID`, `ActiveUUID`, `ParentDraftUUID`, `RootDraftUUID`, SAP CAP's `DraftMessages`, the v2 draft controls, and the `DraftAdministrativeData` and `SiblingEntity` relations. The key is the business key alone (`ID`, not `ID` and `IsActiveEntity`), so `/meta`'s `primaryKeys`, `findById` and `one()` take it; the engine adds `IsActiveEntity=true` to every key it sends (and the zero `DraftUUID` on SADL). A filter, sort, selection or expansion naming `IsActiveEntity` or another draft field is refused as an unknown field (`UNKNOWN_PROPERTY`), also in an untyped call; a list read still asks for the active rows. A composition between draft-enabled sets becomes a relation over its foreign key, and value helps, key texts and navigation texts of a draft-enabled type go by the business key.
- Rows decoded from a draft-enabled set no longer carry the draft machinery, on the engine's own API too.
- RAP's `SAP__Messages` (the property `Common.Messages` names) is the service's: read-only, and optional in the types, so an insert no longer demands it. A computed collection or complex value is optional in the types.
- OData v2 draft sets keep refusing every write (`400` `NOT_SUPPORTED`), with the reason in the message.
- An OData v4 create answered with its key alone (`204` and a `Location`, as a new node row of a draft-enabled set is) is read once after the save when a row is asked for: the browser client's `insert(row, { returning: true })` now answers with the row, where it had none. This holds for any set, draft-enabled or not.

## 0.0.12 (2026-12-04)

Forms and a Moost server now know which fields a service sets on create only and which it never sets on create. The generator writes Atscript DB 0.1.213's `@db.writable.create` and `@db.writable.update` for them: an edit form shows a create-only field read-only, a create form an update-only one, and neither sends it. A Moost server drops such a field from a write that may not set it, or refuses the write if you ask it to. A replace no longer demands a create-only field. Typed calls catch two more mistakes: a misspelled control keyword (`$sortt`) and `sum` or `avg` over a field that holds no number. Ecosystem round 27: Atscript 0.2.35, Atscript DB 0.1.213, Atscript UI 0.1.210 and uniqu 0.4.0; Moost 0.7.14 and Wooks 0.8.9 stay.

### Added

- A property set on create only (`Core.Immutable`, or an OData v2 `sap:updatable="false"` alone) gets `@db.writable.create`; one never set on create (an OData v2 `sap:creatable="false"` alone) gets `@db.writable.update`. Both v2 flags `false` stays a computed property. On a property of an entity type only (a scalar, a foreign key, a complex value or a collection), never on a key or a computed property; a complex type's member gets neither (Atscript DB takes them on a top-level field of a table only) and is listed in the trailer. The types built at runtime from the live `$metadata` carry them the same way, and the browser client's `/meta` serves them as Moost DB does: in `type`, with no `readOnly` in `fields`. A change of either flag in the live `$metadata` is in the drift report. See [The `.as` file](https://odata.atscript.dev/guide/generating-models#the-as-file).
- Atscript UI 0.1.209 forms follow them: a create form shows an update-only field read-only and never sends it, an edit form (`mode: "edit"`) does the same with a create-only one.
- `createODataSpace` takes Atscript DB's `unwritable` option. `"strip"` (the default) drops a create-only property from an update or replace and an update-only one from a create, and writes the rest; `"reject"` refuses such a write with `400` `FIELD_NOT_WRITABLE`, one entry per property, `params: { field, write }`. In the browser the client refuses nothing: the property is left out of the request without notice, as before (the engine's own `ODataWriteResult.dropped` names it). On a Moost server, an update made only of such properties that carries the row's version token is refused `400` `NOT_SUPPORTED`, as Atscript DB takes the empty rest for a versioned touch; the browser answers it `{ matchedCount: 1, modifiedCount: 0 }`. See [Writes and Concurrency](https://odata.atscript.dev/guide/writes#what-the-service-maintains-is-not-sent).
- Typed calls on both hosts refuse a misspelled control keyword (`$sortt`, `$selec`) and `sum` or `avg` over a field that holds no number (a text, a date): uniqu 0.4.0 closes the typed controls, and Atscript 0.2.35 marks `decimal` and `long`.

### Changed

- A replace no longer demands a non-nullable create-only property: the `PUT` leaves it out, and the service keeps its value.
- A key no create sets (an OData v2 `sap:creatable="false"` alone) is the service's to assign: it is generated as a computed key, `@meta.readonly` and `@db.default.store`, so a create form no longer asks for it.
- A decimal or a long, and the `sum`, `avg`, `min` and `max` of one, is typed `decimal` or `long`: a string with a type-only mark, so any string is still assignable to it.

### Breaking (preview)

- Peer dependencies: Atscript 0.2.35 (`@atscript/core`, `@atscript/typescript`), Atscript DB 0.1.213 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`), Atscript UI 0.1.210 (`@atscript/ui`) and uniqu 0.4.0 (`@uniqu/core`). The generated flags need Atscript DB 0.1.213 and Atscript 0.2.35; the forms that follow them need Atscript UI 0.1.209, and 0.1.210 fixes a regression there. Build your models with `unplugin-atscript` 0.2.35 and regenerate the generated OData files after the upgrade (`asc -f dts`, or your build).
- A form no longer sends a create-only field on edit nor an update-only one on create, and shows them read-only there. Tests that fill such a field in the other mode change.
- A typed query with an unknown control keyword, or with `sum` or `avg` over a text field, no longer compiles. Generic code over any table's query passes Atscript DB's `DbReadQuery<any, any>`, not uniqu's `Uniquery<any, any>`; see Atscript DB's [upgrade notes](https://db.atscript.dev/guide/upgrading).

## 0.0.11 (2026-12-04)

A create form over an SAP® service no longer demands the numbers SAP fills in itself. On SAP Gateway and RAP, `Nullable="false"` means "never null on the wire", not "the user must enter it" (that is `Mandatory`): a create that leaves such a number out gets 0. The generator now says so in the types, and forms follow.

### Changed

- A number an SAP service (SAP Gateway or RAP, OData v2 or v4) declares `Nullable="false"` gets `@db.default.store`, unless it is a key, a foreign key, a computed or a `Mandatory` property, or one an entity set of its type requires on create (`Capabilities.InsertRestrictions/RequiredProperties`, as RAP declares `mandatory:create`). That covers `Edm.Byte`, `SByte`, `Int16`, `Int32`, `Int64`, `Decimal`, `Double` and `Single`, of an entity type. It stays required in the type, since a read always carries it, and writable: no `@meta.readonly`. A create form (Atscript UI 0.1.206 and later) neither marks nor demands it and leaves it out of the request when empty; the browser client's preflight and a Moost server's validation let an insert leave it out too, and SAP stores 0. A value given is sent. A replace that leaves it out sets it to 0, as a PUT resets what it leaves out. An edit form still refuses an empty value, as SAP refuses `null`. SAP CAP and other services are unchanged. A create form still asks for a non-nullable date, time, GUID or foreign key (see [Limitations](https://odata.atscript.dev/guide/limitations#by-design)). The service model holds the list of `RequiredProperties` as `requiredOnInsert` of the entity set's capabilities; it makes no other field required. See [The `.as` file](https://odata.atscript.dev/guide/generating-models#the-as-file). Regenerate the generated OData files after the upgrade (`asc -f dts`, or your build).

## 0.0.10 (2026-12-03)

More of what a service says about a field reaches the generated types: a numeric text takes digits only, a long text gets a multi-line input in forms, and SAP CAP's `@description` and doc comments become field descriptions. The trailer loses a line that said nothing: upper case on a value that is no text.

### Added

- A digit sequence (v2 `sap:display-format="NonNegative"`, v4 `Common.IsDigitSequence`: SAP's numeric text) gets `@expect.pattern '^\d*$'` with the message `Digits only.`, on a text property the service does not compute, a key too. `""`, which services send for an unfilled one, passes. On a collection, the trailer lists it with the items' other constraints. Operation parameters get none. See [The `.as` file](https://odata.atscript.dev/guide/generating-models#the-as-file).
- `UI.MultiLineText` on a text property becomes `@ui.form.type 'textarea'`: a form shows a multi-line input, a table keeps its text column. A code with a value help or a foreign key keeps its picker.
- `Core.Description` on a property (SAP CAP writes its `@description` and doc comments so) becomes `@meta.description` where the property has no quick info (`Common.QuickInfo`, `sap:quickinfo`), which wins. The service model holds the two as `description` and `multiLineText`.

### Changed

- Upper case only (`sap:display-format="UpperCase"`, `Common.IsUpperCase`) on a value that is no text, such as a boolean, a GUID or a number, is dropped without a trailer line. SAP writes the flag onto every field of a domain without lower case, so it says nothing about such a value. A text keeps `@normalize.uppercase`.

### Breaking (preview)

- A write of anything but digits to a digit sequence (`"12a"`, `" 12"`) fails validation before any request: a form shows `Digits only.`, and the browser client and a Moost server answer `400`. Regenerate the generated OData files after the upgrade (`asc -f dts`, or your build).

## 0.0.9 (2026-12-03)

A code bound to a dictionary shows its text: Atscript UI 0.1.207 shows every foreign key and value-help code with the `@ui.dict.label` of its dictionary, in table cells, chips, the export, filter chips and read-only fields, and the generator now writes that label from what SAP services declare, also a text read through a navigation (SAP CAP's `author_ID @Common.Text: author.name`). A read too long for a GET, as the lookup of those texts can be, goes as a `$batch`. Atscript 0.2.33: an app that enriches the generated types in its own `annotate` blocks no longer gets a warning for each use of them inside the generated files. `atscript-odata fetch` takes environment variables in its URL. Ecosystem round 25: Atscript 0.2.33, Atscript DB 0.1.211 and Atscript UI 0.1.207; Moost 0.7.14, Wooks 0.8.9 and uniqu 0.3.0 stay.

### Added

- The generator maps the text of a code read through its to-one navigation (`Common.Text` with the path `author/name`, SAP CAP's `author_ID @Common.Text: author.name`; v2 `sap:text="to_Author/Name"`) when the code is bound to the navigation's target by its single key, through its value help, else its foreign key (as Atscript UI takes them), over the entity set the navigation leads to: the text is the target's dictionary label. A target without `@ui.dict.label` gets it on that field, with the arrangement of `UI.TextArrangement` (`TextLast` → `'keyText'`, `TextOnly` → `'text'`); a target labelled by another field, or with another arrangement, leaves it to the code: `@ui.valueHelp.label '<field>'`. A text two navigations away, through a to-many navigation, of a code bound to another type than the navigation's target or to another entity set of it, of a code that is not the target's single key, or of a code bound to nothing stays in the trailer, and so does one that needs `@ui.valueHelp.label` on a code that is a key of its own type: the label would pass to every foreign key that references the key. See [Texts through a navigation](https://odata.atscript.dev/guide/value-helps#texts-through-a-navigation).
- A read whose URL is longer than 4,096 characters goes out as a `$batch` of its one request, on both hosts, alone or auto-batched, the paging links it follows too: SAP Gateway and the proxies in front of it refuse long request lines (SAP documents 8,000 characters for an OData V4 URL). Atscript UI's lookup of the texts of 100 UUID codes makes about 7,300 characters on v4 and 7,900 on v2. It answers as the GET would. With `batch: false` (the service's or the call's), on a service whose `$metadata` says `Capabilities.BatchSupported` is false, or within ten minutes of a `$batch` answered `404`, `405` or `501`, the read goes as a GET.
- `atscript-odata fetch` fills in `${NAME}` and `${NAME:-default}` in its URL from the environment, in any shell (Windows `cmd` too), so a package script can follow the port of a local service: `atscript-odata fetch http://localhost:${PORT:-4004}/odata/v4/catalog --out src/odata/catalog.xml`. A variable that is not set and has no default is a usage error (exit `2`).

### Changed

- The `@ui.dict.label` of a key's text carries the key's arrangement: `TextLast` → `'keyText'`, `TextOnly` → `'text'`, else none (`textKey`). It was written without one, which Atscript UI did not read before 0.1.207.
- `odataPlugin` lists the `.as` file of each service in the Atscript config's `generated` (new in Atscript 0.2.33). A generated file cannot import yours, so its own uses of a type you enrich in an `annotate` block (another generated type that references it, as `Authors.books: Books[]` uses `Books`) no longer warn that the block "applies only in builds including this file". A `.as` file of yours that uses the type without importing the file with your blocks still warns. Import that file once at startup, as before. A path with glob characters (`[`, `{`, `*`, …) is listed escaped, so it matches its file only. Use one `odataPlugin()` per config and list every service in it: Atscript reads the config of a plugin's first instance only, and a second instance warns at the start of a build.

### Breaking (preview)

- Peer dependencies: Atscript 0.2.33 (`@atscript/typescript`; `@atscript/core`, an optional peer of `@atscript/odata`), Atscript DB 0.1.211 (`@atscript/db`, optional for `@atscript/odata`; `@atscript/db-client` of `@atscript/odata-client`, optional for `@atscript/moost-odata`; `@atscript/moost-db` of `@atscript/moost-odata`), Atscript UI 0.1.207 (`@atscript/ui`, an optional peer of `@atscript/odata` only) and uniqu 0.3.0 (`@uniqu/core`); Moost 0.7.14 and Wooks 0.8.9 for `@atscript/moost-odata`. Build your models with `unplugin-atscript` 0.2.33 and regenerate the generated OData files after the upgrade (`asc -f dts`, or your build). Atscript UI 0.1.207 changes the API of custom form controls and custom table code (`displayText()` for the `valueLabel` prop, `formatCellText` for `formatCellValue`, `resolveExportValue(column, row, opts)`, `provideTableContext` without `clientFactory`, `useAsValueHelp` without `labelIsFkValue`): see its [upgrade notes](https://ui.atscript.dev/guide/installation). The OData packages use none of them.
- Codes bound to an entity set whose key has a text now show that text, as Atscript UI 0.1.207 shows a dictionary label: a table that showed `C0001` shows `Acme Corp (C0001)`, or `Acme Corp` where the key's text is `TextOnly`; a read-only dropdown (fixed values) shows its code so too, and over a set without a key text the code alone, where it showed the option's text. A table or form reads the `/meta` of each dictionary whose codes it shows, then one lookup per dictionary and page, with the user's rights on that set: give the roles that see the codes read access to the set's key and text. Tests that expect bare codes in cells, chips, the export or filter chips change.

## 0.0.8 (2026-12-02)

Two constraints SAP CAP writes into its `$metadata`, `@mandatory` and `@assert.range`, reach the generated types: a form checks them before it sends, and a model copied into Atscript DB tables keeps them. OData v2 services change too: many of SAP's carry a static `Common.FieldControl` in their vocabulary annotations, which now applies as well. Ecosystem round 24: Atscript 0.2.32, Atscript DB 0.1.210, Atscript UI 0.1.206, Moost 0.7.14 and Wooks 0.8.9.

### Added

- The generator applies a static `Common.FieldControl`. `Mandatory` (SAP CAP's `@mandatory`; also the code `7`) makes a property or an operation parameter required: no `?`, and a text field also gets `@meta.required`, which refuses an empty or blank text. A boolean or a number is only made non-optional (on a boolean, `@meta.required` would demand `true`). `ReadOnly` (`1`) makes a property that is no key computed, as SAP CAP takes it (it ignores the value on input): `@meta.readonly`, on a scalar `@db.default.store`, no `@expect` checks, never required, and the engine leaves it out of writes; a key stays writable; `Hidden` and `Inapplicable` hide it as `UI.Hidden` does (`@ui.table.exclude`, `@ui.form.hidden`). A computed property is never made required: the service fills it. A dynamic field control (a path, as every OData v2 `sap:field-control` is) is UI state per entity: it is not applied, and not listed in the trailer.
- `Validation.Minimum` and `Validation.Maximum` (SAP CAP's `@assert.range`) become `@expect.min` and `@expect.max` on a number property or parameter, and `@expect.exclusiveMin` / `@expect.exclusiveMax` with `Validation.Exclusive`. A bound no narrower than the range an integer type checks already (`Edm.Byte`: 0 to 255) is left out. In the service model a property or parameter holds them as `minimum` and `maximum` (`ValueBound`), and a parameter its `fieldControl`. Drop the `annotate` lines you wrote for these by hand.

### Changed

- A create form leaves a field the service fills unset, and does not demand it: Atscript UI 0.1.206 makes every `@db.default*` field optional on a create form. That covers the generated `@db.default.store` of a property the service computes (now also a static `ReadOnly`, which may be `Nullable="false"`) and the `@db.default.uuid` of a GUID key it generates.
- The trailer of a generated `.as` file lists the bounds the types cannot hold, of a `decimal`, a `long`, a date, an enum or a collection's items, or beyond a JS number (`1e400`, `INF`); the other constraints of a collection parameter's items (a maximum length), as a collection property's were; and a parameter's field control other than `Mandatory` or `Optional`. Before, bounds were dropped without a line.

### Breaking (preview)

- Peer dependencies: Atscript 0.2.32 (`@atscript/typescript`; `@atscript/core`, an optional peer of `@atscript/odata`), Atscript DB 0.1.210 (`@atscript/db`, optional for `@atscript/odata`; `@atscript/db-client` of `@atscript/odata-client`, optional for `@atscript/moost-odata`; `@atscript/moost-db` of `@atscript/moost-odata`), Atscript UI 0.1.206 (`@atscript/ui`, an optional peer of `@atscript/odata` only) and uniqu 0.3.0 (`@uniqu/core`); Moost 0.7.14 and Wooks 0.8.9 for `@atscript/moost-odata`. Build your models with `unplugin-atscript` 0.2.32 and regenerate the generated OData files after the upgrade (`asc -f dts`, or your build).
- A nullable property or parameter whose field control is `Mandatory` is no longer optional in its type. Code that builds such a row or call without it no longer compiles, and a write or call without it fails validation (`400`) before any request; a text one also refuses `""`. `ODataService.call` refuses a call without such a parameter with `MISSING_PARAMETER`, and the operation verdicts and the drift report count a parameter whose field control becomes `Mandatory` as made required. Regenerate (`asc -f dts`, or your build) and fill the field.
- A property that is no key with a static `ReadOnly` field control is computed: the engine no longer sends it in a create or an update, and its type drops its `@expect` checks. Before, it was written like any property.

## 0.0.7 (2026-12-01)

Ecosystem round 23: exact numbers, the `long` type and read-only fields in `/meta`, as Atscript DB 0.1.209 has them on both hosts, and the business forms of Atscript UI 0.1.205.

### Forms

- Forms over the generated types are business forms, Atscript UI's new default: an optional scalar field (a nullable property) is a plain input, with no × and no "Not set". Emptied on an edit form built with `mode: "edit"`, text holds `""`, a checkbox `false`, and a number, a date or a picked value `null`, so an update clears it. For the old tri-state, opt in to the `technical` mode for the app, a form or a field (see Atscript UI's [Optional fields](https://ui.atscript.dev/forms/validation#optional-fields)).
- A create form starts at the service's `DefaultValue`: the generator writes it as `@meta.default` (see Added).
- Read-only fields come from `/meta`'s `fields[path].readOnly` on both hosts (a view's host fields): pass `metaFields: meta.fields` to the form and Atscript UI keeps them out of what it sends. A property the service computes is read-only through the `@meta.readonly` the generator writes, as before.
- Letters typed into the value-help picker of an entity set with a numeric key and no free-text search no longer fail with a `400`: Atscript UI compares the key only with text that can be a value of it.

### Breaking (preview)

- Peer dependencies: Atscript 0.2.31 (`@atscript/typescript`; `@atscript/core`, an optional peer of `@atscript/odata`), Atscript DB 0.1.209 (`@atscript/db`, optional for `@atscript/odata`; `@atscript/db-client` of `@atscript/odata-client`, optional for `@atscript/moost-odata`; `@atscript/moost-db` of `@atscript/moost-odata`), Atscript UI 0.1.205 (`@atscript/ui`, an optional peer of `@atscript/odata` only) and uniqu 0.3.0 (`@uniqu/core`). Build your models with `unplugin-atscript` 0.2.31 and regenerate your `.as.d.ts` files and the generated OData files after the upgrade (`asc -f dts`, or your build). Upgrade a browser app with its server: a served type can carry `designType: "long"`, which an older `@atscript/typescript` runtime refuses.
- **`Edm.Int64` is now a `long`: a string, not a number.** The generated type of an Int64 property is `long` (it was `number.int.int64`), typed `string` in TypeScript and validated as the canonical text of a signed 64-bit integer. Rows read it as text on both hosts (`"9007199254740993"`, exact beyond 2^53; a service that sends a JSON number gets it written out as text). Write it as text: a number in an insert or update is a compile error and a validation error (`400`). Filter it by text too: the types take a string. At run time a safe-integer number still works on both hosts, as in Atscript DB, and a JS number beyond 2^53 (already rounded) is refused with `400` (`INVALID_QUERY`) on both: the browser client sent it rounded. `sum`, `min` and `max` of an Int64 are long text, its `avg` is decimal text; `count` stays a number. Code that did arithmetic on such a field converts it (`BigInt(value)`, or `Number(value)` within 2^53). An enumeration whose `UnderlyingType` is `Edm.Int64` is unchanged (its members by name). A complex type or enumeration the service names `long` is generated as `long_`, since `long` is an Atscript keyword now.
- **`/meta` marks read-only fields in `fields`, not in the type.** As Atscript DB 0.1.209 serves it, `fields[path].readOnly: true` marks a field that is not in the write model; in an OData `/meta` that is a view's host field (`@db.compute.host`), on both hosts. The served type no longer carries an injected `@meta.readonly` on a writable view's own fields: read `fields[path].readOnly`. A property the service computes (`Core.Computed`, v2 `sap:creatable` / `sap:updatable` false) keeps the `@meta.readonly` the generator writes into the type, and gets no `fields[path].readOnly`: a write sends no value for it either way.
- **A numeric string compared with a number field is that number, and numeric text no JS number holds is refused.** `{ score: "5" }` filters as `score eq 5` on both hosts, as before on the browser client; `{ score: "1e400" }` (and `"Infinity"`, hex) is a `400` (`INVALID_QUERY`) on both hosts, where the browser client sent `INF`.

### Added

- `@atscript/odata-client/vite`: `bspApp()`, a Vite plugin that builds a browser-client app for the BSP repository of an SAP ABAP system, so its `dist/` uploads as it is with `/UI5/UI5_REPOSITORY_LOAD` and the app runs on the host of the OData services, with the user's own logon. It sets `base` from the app's name, writes `.Ui5RepositoryBinaryFiles`, fails the build on a file type the upload would skip, and in the dev server forwards `/sap/opu` and `/sap/public` to `SAP_HOST`, signed in with `SAP_COOKIE` or `SAP_USER` / `SAP_PASSWORD` from `.env.local`. `vite` is a new optional peer dependency. See [Deploy into an SAP system (BSP)](https://odata.atscript.dev/guide/deploy-bsp).
- The generator writes the `DefaultValue` of a property as `@meta.default`, so a form for a new entity starts at the service's default (Atscript reads a string field's text as it is and any other as JSON: `3`, `true`). Not for a v2 `DateTime`, a complex value or a collection. Drop the `@meta.default` lines you wrote by hand for those defaults.
- `long` aggregates and filters are tested on both hosts: a `$having` comparand of an Int64 alias is written as an integer literal, exact at every digit (`{ total: { $gte: "9007199254740993" } }` → `filter(total ge 9007199254740993)`).

### Fixed

- `@atscript/odata-client`: an action on several rows of an entity set whose key has an `Edm.Decimal` part matched the rows it read by the key's text, so `"1.5"` did not find the service's `"1.50"` (`404`). It compares a decimal by value now, also one typed by a type definition over `Edm.Decimal`.

### Known limitations

- A `$having` comparand of a `sum` of an Int64 outside the int64 range is refused (`400`) on both hosts; Atscript DB itself takes any integer there.

## 0.0.6 (2026-12-01)

Ecosystem round 22: the calls of both hosts are typed as Atscript DB 0.1.208 types them.

### Breaking (preview)

- Peer dependencies: Atscript 0.2.30 (`@atscript/typescript`; `@atscript/core`, an optional peer of `@atscript/odata`), Atscript DB 0.1.208 (`@atscript/db`, optional for `@atscript/odata`; `@atscript/db-client` of `@atscript/odata-client`, optional for `@atscript/moost-odata`; `@atscript/moost-db` of `@atscript/moost-odata`), Atscript UI 0.1.204 (`@atscript/ui`, an optional peer of `@atscript/odata` only) and uniqu 0.2.3 (`@uniqu/core`); Moost 0.7.13 and Wooks 0.8.8 are unchanged. These are hard floors: the browser client builds on db-client's `WriteOf` and its new `aggregate()` signature, and on the view helpers of `@atscript/db/meta`. Build your models with `unplugin-atscript` 0.2.30 and regenerate your `.as.d.ts` files after the upgrade (`asc -f dts`, or your build).
- `@atscript/odata-client`: **a writable view's client writes its entity set's type by default.** The second type parameter (the write model) of `ODataClient`, of the factory call (`odata<T, W>(url)`) and of `odata.client<T, W>(type)` defaults to db-client's `WriteOf<T>` instead of `T`: the table of a `@db.view.writable` view (Atscript 0.2.30 writes it into the view's class as `static __write`), else `T` itself. So `odata.client(CoffeeRow).update({ ID: 1, soldKg: 2 })` no longer compiles, since `soldKg` is no field of `Coffee`. The explicit `odata.client<typeof CoffeeRow, typeof Coffee>(CoffeeRow)` still compiles but is no longer needed. Generic code that writes an `InsertOf<T>` through an `ODataClient<T>` (or a `ClientLike<T>`) no longer compiles, because a generic `T` does not resolve `WriteOf<T>`: declare the client `ODataClient<T, T>`.
- Upstream, `decimal` fields are now typed `string` (Atscript 0.2.30; they were `any`). A number in a decimal filter or write payload is now a compile error: write `"10"`, which the runtime accepts like a number. Remove your own `declare type decimal = string` (the demos kept it in `env.d.ts`): it now collides with the compiler's declaration.
- Upstream, `aggregate()` is typed by its query on both hosts: the browser client's (db-client 0.1.207) and a Moost server's `space.getTable(T).aggregate()` (Atscript DB 0.1.207). A misspelled field in the filter, `$groupBy`, an aggregate's `$field` or a `$sort` key is a compile error. A query built at run time (a value typed `AggregateQuery`, or a `$groupBy` typed `string[]`) needs a cast, `aggregate(query as never)`, and its rows are then `Record<string, unknown>`.
- The `sum` and `avg` of a decimal are typed `string` in the aggregate rows (they were typed `number`). The value always was a decimal string, so code that did arithmetic on it was already wrong: convert it with `Number(…)` or a decimal library.
- Upstream, a literal `$select` narrows the rows to the selected fields (and the `$with` relations): in `query`, `pages` and `one` of the browser client, and in `findMany`, `findOne` and the other reads of a server's table. Reading an unselected field is a compile error, and so is passing the rows where full rows are expected, such as a function that takes `Order[]` (`TS2345`). Type the consumer by the fields it reads (`Pick<Order, "ID" | "status_code">[]`), or select every field it needs.

### Added

- Upstream type checks that now apply to your calls on both hosts. A relation filter (`{ items: { $some: { … } } }`) and the `controls` of a `$with` entry are typed by the related type. The browser client's `aggregate()` types its filter and checks its `$sort` keys against the grouped fields and aliases. A server's `aggregate()` types its rows from `$select`, as the client's always did.
- Decimal aggregates are tested on both hosts. `sum`, `avg`, `min` and `max` of an `Edm.Decimal` answer decimal strings, as Atscript DB 0.1.207+ answers them on every adapter and as reads answer decimals. On OData v4 every request asks for decimals as strings (`IEEE754Compatible=true`); a decimal the service still sends as a JSON number arrives as its decimal string, without exponent notation. A `$having` comparand of a decimal alias, a numeric string included, is sent as a decimal literal (`{ total: { $gte: "1000.5" } }` → `filter(total ge 1000.5)`). No runtime change.

### Fixed

- `@atscript/odata-client`: an `annotate … as` copy of a view (`export annotate CoffeeRow as CoffeeRowForm { … }`) that declares no view of its own is served as its view, as a copy of an entity set's type is served as its entity set: `odata.urlOf(copy)` and `odata.client(copy)` give the view's URL and client (typed and described by the view), and `odata.computeHost(copy, fn)` registers the view's computation. A copy that declares a view of its own (its own `@db.view` name, or another `@db.view.filter`, `.joins`, `.having`, `.materialized` or `.writable`) is that view: served at its own URL with its own client and computation when it is thin, refused like any other view when not. Before, a copy that labelled an inherited field was refused as no thin view (`it declares "name" again`), and any other copy could not be used next to its view (`serves another view named …`).
- `@atscript/odata`: on the slow path, `ODataConnection.rebase` makes an `annotate … as` copy of a view follow the live entity set: the view is rebased and the copy is made a copy of it again, its own annotations kept. A `db.http.path` a host wrote on the copy itself stays (also for the `copies` of a generated declaration). Before, a copy that annotated fields kept the compiled fields, and the fields it annotated kept their compiled structure. The browser factory rebases each copy it served; on a Moost server, `ODataSpace.getView(copy)` does.

### Changed

- A create form leaves a field the service fills unset, and does not demand it: Atscript UI 0.1.206 makes every `@db.default*` field optional on a create form. That covers the generated `@db.default.store` of a property the service computes (now also a static `ReadOnly`, which may be `Nullable="false"`) and the `@db.default.uuid` of a GUID key it generates.
- `@atscript/odata-client`: `ODataClientView.own` lists the fields a write through the view drops, taken from `@atscript/db/meta`'s `writableViewReadOnlyFields`. It is empty for a view that is not `@db.view.writable`, which takes no writes. Before, it listed the view's own fields for any view.

### Known limitations

- A filter, sort or grouping on a view's `@db.compute.host` field still fails at run time (`400 FIELD_HOST_COMPUTED`), not at compile time. Atscript DB decided against a compile-time check.
- Still not caught at compile time: a misspelled `$having` alias, a misspelled control keyword (`$sortt`), `sum` over a string field (the call is refused at run time), and an operation called by its name (`callByName`). A misspelled aggregate `$sort` key reads `Type 'number' is not assignable to type 'never'`, without naming the key.

## 0.0.5 (2026-12-01)

Views and computed columns on both hosts, and the write model of the clients.

### Breaking (preview)

- `@atscript/odata-client`: the second type parameter of `ODataClient`, of the factory call (`odata<T, W>(url)`) and of `odata.client<T, W>(type)` is now the write model, as in db-client 0.1.205's `ClientLike<T, W, O>`: `insert`, `update`, `replace` and `remove` are typed by `W`, reads by `T`, and `W` defaults to `T`. Replace `ClientLike<T, Record<never, never>, ODataClientCallOptions>`, which the docs showed for typing `batch`, with `ClientLike<T, T, ODataClientCallOptions>`. **The old form still compiles but leaves the writes untyped**, so no error points it out: search your code for `Record<never, never>`.
- Peer dependencies: Atscript 0.2.29 (`@atscript/core`, `@atscript/typescript`, `unplugin-atscript`), Atscript DB 0.1.206 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`) and Atscript UI 0.1.203; Moost 0.7.13 and Wooks 0.8.8 are unchanged. `@atscript/db-odata` needs `@atscript/db` 0.1.206: it does not compile against 0.1.204.
- Upstream, Atscript DB 0.1.205 removed `@DbDecorations`: a column your server adds is now a `@db.compute.host` field of a view of the table, filled in the controller's `computeHost`. `/meta.decorations` and `fields[].decoration` are gone, and `FIELD_DISPLAY_ONLY` is now `FIELD_HOST_COMPUTED`. See [Migrating from `@DbDecorations`](https://db.atscript.dev/http/customization#migrating-from-dbdecorations) and [Views and computed columns](https://odata.atscript.dev/guide/server#computed-columns).

### Added

- `@atscript/odata-client`: thin views in the browser (a view that `extends` an entity set's type and adds `@db.compute.host` fields). `odata.urlOf(View)` and `odata.client(View)` serve it at `<prefix>/<service>/<view name>`, and `resolve()` names it in `view`. `odata.computeHost(View, fn)` registers the computation of its host fields, run after `query`, `pages`, `one` and an insert's returned row, with moost-db's `computeHost` signature: the `$select` is planned, the inputs read only for it are taken out again (the key stays on every row), so is every host field the read does not serve, a host field in a filter (an aggregate's `$where` too), a sort, a grouped read or a calendar bucket is refused `400` `FIELD_HOST_COMPUTED` (an aggregate's alias names no field), and `meta()` lists host fields as moost-db does. A computation that fails on an insert's returned row leaves the insert standing: no `row`, a `console.warn`. A `@db.view.writable` view writes to its entity set without the view's own fields; any other view refuses writes `400` `NOT_SUPPORTED`. Joined, filtered and other views are refused with a pointer to the Moost server. New: `ODataClientView`, `ODataClientTarget.view`, `BuildMetaOptions.view`, the error code `FIELD_HOST_COMPUTED`.
- `@atscript/db-odata`: `ODataAdapter.supportsNativeViews()` is `false`, so Atscript DB reads a managed projection view through its entity set, selecting the view's columns, and refuses other managed views with its own message. `ODataSpace.getView` makes an owned view follow the live entity set first.
- `@atscript/moost-odata`: a controller bound to a view (a writable view's combined controller over a generated base included) keeps the OData bases' checks (`crud` pruning, `404` for a set gone live, refused operations) and the generated db actions, which run on the view's rows. In `valueHelpControllers`' `own`, a writable view's controller counts as one of its entity set.
- `@atscript/odata`: `ODataConnection.rebase(view)`: on the slow path an app's own view of a generated declaration follows the live declaration, and an `annotate` change of an inherited field is written on the live field again.

### Docs

- "Views and computed columns" in the Browser Client and Moost Server guides; the demos' Sold column on Coffees replaces the Moost demo's Ordered.

## 0.0.4 (2026-11-30)

Type safety: calls are typed by the generated types and handles you pass in.

### Breaking (preview)

- `@atscript/odata-client`: `odata.call()` takes a handle of the model module's `ops` only, and the handle types it: `params` is required when the operation has a required parameter, `row` when it is called on rows (and refused on any other), so `odata.call(ops.X)` without required parameters, which compiled in 0.0.3, no longer does. Call an operation by its name (one only the live service has) with `odata.callByName(name, input?, opts?)`; `call("name")` rejects with an error pointing there.
- `@atscript/db-odata`: `ODataSpace.callOperation()` and `ODataAdapter.callOperation()` take a handle only (typed: `params` and `rows` required as the operation needs them); by name: `callOperationByName()`.

### Added

- `@atscript/odata-client`: `odata.client(type)` and `odata.urlOf(type)`: the URL the factory serves the type at (before a live service is connected, read from the type's `@db.space`, `@db.table` and `@odata.valueHelpService`); the factory call is generic (`odata<typeof sales.Order>(url)`).
- `@atscript/moost-odata/client`: `operationsClient(baseUrl, { fetch?, headers? })`, a browser-safe caller of the operations routes, typed by the handles.
- `@atscript/db-odata`: reads, counts and `aggregate()` filter by a related row of a to-one navigation (`{ order: { $some: { status_code: { $ne: "X" } } } }` → `(order ne null and order/status_code ne 'X')`); a to-many one is refused `REL_FILTER_NOT_SUPPORTED`.
- `@atscript/odata`: a filter by a related row of a to-one navigation is guarded by the entity's presence, `(nav ne null and nav/… )`, in both hosts, so a row without one never matches `$some` (OData compares a missing value as `null`, and `null ne 'X'` holds); `$none` is its negation, as `$not` of `$some`.
- `@atscript/odata`: the generated files name the saved `$metadata` they come from and how it is refreshed.
- Type tests of every host in the gate.

### Docs

- `@atscript/core` and `@atscript/typescript` are runtime dependencies; only `unplugin-atscript` is a dev dependency.
