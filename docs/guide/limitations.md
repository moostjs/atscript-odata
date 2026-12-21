---
outline: deep
---

# Limitations

Where OData and Atscript disagree, the limitation is explicit: an operation that cannot be expressed is refused with a clear error before any request, and left out of `/meta` (the description of a set that Atscript UI reads) where `/meta` can say so. Nothing is emulated in silence. This page lists what is not supported, why, and what to do instead.

## Not supported yet

On the list for later, without a date: JSON `$batch`, OData v2 analytical services, parameterized entity sets, OData deep insert through the server, value lists from OData v2 annotation documents, singletons and media streams.

## By design

**Writes**

- **No transactions.** Multi-row and nested writes cannot roll back; the rows written before a failure stay.
- **Last write wins without the version token**, and for every delete. The ETag the host reads right before such a write only satisfies the service's `If-Match` requirement. See [Writes and Concurrency](./writes#version-tokens).
- **No writes by filter**, no field operators (`$inc`, `$mul`), no integer versions.
- **A computed complex value or collection** that the type requires has to be sent on create (it is then dropped): only scalars get [`@db.default.store`](./annotations#db-default-store).
- **On an SAP® service, a create form still asks for a non-nullable date, time, GUID or foreign key.** Only a number is left to the service, which stores 0: a date's initial value can't be read back from a non-nullable property, and a foreign key of 0 points nowhere.
- **`Capabilities.InsertRestrictions/RequiredProperties`** keeps a number it lists required on create. It makes no other field required.
- **A complex type's member set on create only or never on create** carries no annotation (Atscript DB takes [`@db.writable.*`](./annotations#db-writable-create) on a top-level field only), so a form offers it in both modes; the hosts drop a change the service would refuse without notice, also on a space with `unwritable: "reject"`. A property of the entity itself is marked (see [Writes](./writes#what-the-service-maintains-is-not-sent)).
- **Per-set lists of what a create or an update may not set** (`Capabilities.InsertRestrictions/NonInsertableProperties`, `UpdateRestrictions/NonUpdatableProperties`) are not read: only the property's own facts are.

**Draft-enabled sets**

- **No version check on a child row's write**, **one row at a time** and never in a `$batch` changeset, **no long-lived drafts** (editing across requests, autosave, resume), a few writes that stay refused (on SAP CAP over OData v2, child-row inserts), warnings that don't stop a save, and no replace on SAP CAP under `cds.odata.put_as_replace`. See [Limits](./drafts#limits).
- **Drafts on RAP and on SAP® Gateway's BOPF drafts** (OData v4 and v2) are built to SAP's documented protocol and SAP's own clients, and tested on SAP's Fiori mock server, not yet on a live system ([How it was tested](./drafts#verification)).

**`$batch`**

- **Multipart only**, on OData v2 and v4: no JSON batch.
- **Nothing is atomic beyond an explicit changeset**, or an action on several rows grouped `changeSet`. The writes of one pass, auto-batched, are each a changeset of their own; so are the rows of an array insert and of an action grouped `isolated`, the default: a failed row leaves the others applied. See [Several rows at once](./writes#several-rows-at-once) and [Several rows](./operations#several-rows).
- **Dependent requests are never in one batch**: a write's pre-read goes out before it, a paging link or a read after a `412` after it.
- **A call aborted after its batch went out** stops waiting, but its part still runs.
- **The browser's network tab** shows `$batch` requests; `batch: false` sends a call alone. See [Batching](./browser-client#batching).
- **A read too long for a GET** (over 4,096 characters) goes as a `$batch`; to a service without one (`batch: false`, `Capabilities.BatchSupported` false, no endpoint) it goes as a GET, which a service may refuse with `414`.

**Reads**

- **Free-form regular expressions** cannot be translated: only `^literal`, `literal$` and `literal`.
- **Case-insensitive matching** depends on the service accepting `tolower` (the `standard` dialect); see [Dialects](./dialects#text-filters-on-sap-services).
- **Mandatory filters are advisory.** Reads are sent without them, and a service that needs one answers `400` with its message. Atscript UI has no notion of a mandatory filter yet.
- **No filter on a collection-valued property** (`Collection(...)`, an array in the model), and no `$size` (an array's length) on any field. Both are refused before any request: `400` with the entry `UNSUPPORTED_FILTER` in the browser, `FIELD_NOT_PERMITTED` on a Moost server. Nothing is sent as `any()` or `/$count`.
- **Undeclared properties** (open types, dynamic properties) cannot be used.
- **Reads through a navigation path** (`OrderSet('1')/Items`) are not used; a set that is not addressable is reached through `$expand` from its parent.
- **No search excerpts.** OData's `$search` returns rows, not the passages that matched, so Atscript DB's `$snippet` is refused: `400` `NOT_SUPPORTED` on a Moost server, `400` with the entry `UNSUPPORTED_CONTROL` in the browser.
- **Search is the service's own.** A search term is never translated to Atscript DB's search syntax: `|` between alternatives and prefix search over integer fields mean nothing to the service. SAP Gateway and RAP services get the term as typed, so their own syntax applies (`OR`, `AND`, `NOT`, quotes); other OData v4 services, SAP CAP included, get it as one quoted phrase, so a `|` is searched as plain text; OData v2 sends it as typed in SAP Gateway's `search` parameter. See [Dialects](./dialects#what-a-preset-decides).

**Relations**

- **OData v2** has no filter or sort inside an expansion: such a `$with` entry (Atscript DB's way to load related rows, sent as `$expand`) is refused, never sent unscoped.
- **No paging inside `$with`**, and **no version token** on related rows.
- **A relation links entity sets of one service.** Nothing checks this across spaces: a table reads the type a relation points to in its own space. So an OData set's navigation still expands from the service after its target moved to Atscript DB, and an Atscript DB type whose relation points to a generated OData type reads the table of that name in your database, not the service. Related sets move together ([What moves together](/from-cap/atscript-db#what-moves-together)).
- **Navigations of types in an OData inheritance hierarchy** are relations without foreign keys ([`@db.rel.store`](./annotations#db-rel-store)): they load, but give no foreign-key value help.

**Aggregation**

- **OData v4 `$apply` only**, on a set that declares it. OData v2 analytical sets (`sap:semantics="aggregate"`) are not aggregated.
- **No `count` / `countDistinct` on an SAP S/4HANA® or SAP® Gateway service**; no calendar buckets, expressions, `first` / `last`, conditional aggregates, field lists or two-level aggregates on either host. See [Aggregation](./aggregation).

**Views**

- **The browser serves thin views only**: a view that `extends` an entity set's type and adds [`@db.compute.host`](./annotations#db-compute-host) fields, which the host fills after each read. Joined, filtered ([`@db.view.filter`](./annotations#db-view-filter), [`@db.view.having`](./annotations#db-view-having)) and materialized views, [`@db.compute`](./annotations#db-compute) columns and renamed fields are refused: serve such a view from a [Moost server](./atscript-primer#moost), which reads projection views (filtered ones included) through their entity set. See [Views and computed columns](./browser-client#computed-columns).
- **A host-computed field is selectable only.** Filtering, sorting or grouping by one fails at runtime, `400` `FIELD_HOST_COMPUTED`, on both hosts; the compiler does not catch it.
- **A browser computation runs as the user**, with a second round trip after the page read: a user who may not read what it reads gets the read's error (see [When the computation runs](./browser-client#when-the-computation-runs)).

**Models**

- **One language for the labels**: the one the file was saved in, which the hosts ask for when they read the live `$metadata`. Labels in each user's own language are not supported.
- **Live types have limits**: a type used before the connection is the saved one, your own `extends` (a view's of its entity excepted) and property references keep the saved structure, one generated module holds one live version per process, and a RAP service costs one read per value-help document on every connect. See [Live Metadata](./live-metadata#limits).
- **The server reads the live `$metadata` once**, at start: restart it to pick up a changed service.
- **One value list per property**: the first (unqualified first). Lists in another service, in OData v2 annotation documents outside the `$metadata`, and after the first reference of a value-help service, are not bound. See [Value Helps](./value-helps#what-is-not-bound).
- **Not emitted**: singletons, media streams, `Edm.Stream`, geography and geometry, `Edm.Untyped`; navigations without exactly one target entity set. Each is listed in the trailer of the generated [`.as` file](./atscript-primer#atscript).
- **Layout annotations are not read**: `UI.LineItem`, `UI.SelectionFields`, `UI.Facets` and `UI.FieldGroup` (except their `UI.DataFieldForAction` records, for an operation's label and grouping). They are not listed in the trailer: your screens decide the layout. See [The trailer](./generating-models#the-trailer-what-the-types-cannot-express).
- **Only a static field control applies**: `Mandatory` makes a property or parameter required, `ReadOnly` makes a property that is no key computed (read-only, and left out of writes, as SAP CAP takes it), `Hidden` and `Inapplicable` hide it. A dynamic field control (every OData v2 `sap:field-control`) is UI state per entity: it is left to your screens and the service, and not listed in the trailer.
- **`Mandatory` is an input rule**: forms require the field, but a read may still return an empty value from older rows; the type doesn't cover that.
- **Bounds only on numbers**: `Validation.Minimum` and `Validation.Maximum` become [`@expect.min`](./annotations#expect-min) and [`@expect.max`](./annotations#expect-max) on a number. A bound of a `decimal`, a `long`, a date or an enum, or one no JS number holds, is listed in the trailer, and the rest of the `Validation` vocabulary (patterns, allowed values) is neither applied nor listed.
- **Presets only**: a service uses the `sap` or the `standard` dialect as a whole, no single switches.

**Hosts**

- **The browser client needs same-origin access or a proxy.** SAP systems rarely allow cross-origin calls.
- **The fetch helper** authenticates with basic authentication or headers only (no OAuth flow or client certificate; put a token in `--header`), and a self-signed certificate needs Node's `NODE_EXTRA_CA_CERTS`.

## Host differences

The two hosts agree on everything the core decides: requests, write rules, message mapping, and most refusals. They differ where the host is the reason:

| Topic                                                                                          | Browser client                                                                                                                                                                                                                                                | Server                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reads in `/meta`                                                                               | exactly what the set supports (counting, aggregation)                                                                                                                                                                                                         | every query control of Moost DB, `groupable` also where the set cannot aggregate, no flag for a set that cannot count                                                                                                                                                                                           |
| `/pages` without `$sort`                                                                       | ordered by the sortable key properties                                                                                                                                                                                                                        | ordered by the key; refused when the service cannot sort by it                                                                                                                                                                                                                                                  |
| A filter restriction of the service (`sap:filter-restriction`, `FilterExpressionRestrictions`) | sent as asked, the service decides; `/meta` lists the operators it allows, which Atscript UI offers                                                                                                                                                           | an operator the restriction leaves out is refused before the call: `400`, entry `FIELD_NOT_PERMITTED`                                                                                                                                                                                                           |
| A filter, `$sort` or grouping by an [`@db.ignore`](./annotations#db-ignore) field              | sent; no row holds the field, and a `$select` of it is refused                                                                                                                                                                                                | refused as an unknown field                                                                                                                                                                                                                                                                                     |
| Partial array operators (`$insert`, …)                                                         | refused; send the whole array                                                                                                                                                                                                                                 | emulated by a read and a write of the whole array, last-write-wins                                                                                                                                                                                                                                              |
| Related entities in an insert                                                                  | one OData deep insert, through a foreign-key navigation                                                                                                                                                                                                       | one write per row and table                                                                                                                                                                                                                                                                                     |
| A property a write may not set ([`@db.writable.*`](./annotations#db-writable-create))          | left out of the request                                                                                                                                                                                                                                       | dropped by Atscript DB; with `unwritable: "reject"`, `400` `FIELD_NOT_WRITABLE`                                                                                                                                                                                                                                 |
| Error of an array update or replace                                                            | names the failed row                                                                                                                                                                                                                                          | names no row                                                                                                                                                                                                                                                                                                    |
| Credentials                                                                                    | the browser's session with the service                                                                                                                                                                                                                        | the server's own, a technical user (see [Credentials and Sessions](./credentials-sessions))                                                                                                                                                                                                                     |
| An entity set gone live                                                                        | `ClientError` 404 `NOT_FOUND`                                                                                                                                                                                                                                 | `404` `NOT_FOUND` on every endpoint of its OData controller; `500` under Moost DB's own classes                                                                                                                                                                                                                 |
| Calls made at once                                                                             | auto-batched: one `$batch` per pass, service and session                                                                                                                                                                                                      | each request's calls go out as it makes them: no auto-batching                                                                                                                                                                                                                                                  |
| Filters by a related row                                                                       | `$some` / `$none` on OData v4: `any()` for a to-many navigation, a navigation path in `$filter` for a to-one; none on v2                                                                                                                                      | a table call on OData v4: a to-one navigation's path, in `$filter` and in `aggregate()`'s `$apply`; a to-many navigation refused, `400` `REL_FILTER_NOT_SUPPORTED`. Over HTTP Moost DB answers `$some` `RELATION_NOT_FILTERABLE` unless the relation is [`@db.rel.filterable`](./annotations#db-rel-filterable) |
| Atscript DB's filter and sort opt-ins                                                          | [`@db.table.filterable 'manual'`](./annotations#db-table-filterable), [`@db.column.filterable`](./annotations#db-column-filterable) / [`.sortable`](./annotations#db-column-sortable) and `@db.rel.filterable` are ignored: the service's restrictions decide | Moost DB honours them, on top of the service's restrictions                                                                                                                                                                                                                                                     |
| Views                                                                                          | thin views only; computed with the user's authorizations                                                                                                                                                                                                      | projection views read through their entity set; computed in `computeHost` with the server's credentials                                                                                                                                                                                                         |
| A foreign key to a set a view serves                                                           | the picker reads the entity set: its [`db.http.path`](./annotations#db-http-path) stays the set's URL                                                                                                                                                         | the picker opens the writable view's controller, which Moost DB publishes as the set's `db.http.path`                                                                                                                                                                                                           |

::: tip See it live
Open the network tab on the Overview: the [browser app](https://browser.demo.odata.atscript.dev/) sends one `$batch`, the page of the [Moost server app](https://moost.demo.odata.atscript.dev/) four REST calls. On [Orders](https://moost.demo.odata.atscript.dev/orders), only the Moost app offers all matching rows. Code: [`src/odata.ts`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/odata.ts); [`src/ui/api.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/ui/api.ts).
:::

## See also

- [Errors](./errors): what each refusal looks like.
- [Type Safety](./type-safety#limitations): the mistakes the compiler does not catch.
- [Dialects and Vendors](./dialects).
