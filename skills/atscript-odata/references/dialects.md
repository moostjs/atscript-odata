# Dialects and vendors

A dialect is a preset of wire choices that differ between services of the same OData version. Two exist, `sap` and `standard`; the core picks one from `$metadata`. Name one only when the guess is wrong.

## Quick start

```ts
createODataClientFactory({ services: [{ baseUrl, model, types: sales, dialect: "standard" }] });
// Moost server: createODataSpace({ baseUrl, model, types: sales, dialect: "standard", init })
```

## Recognition

| OData | Marked SAP (→ `sap`) when                                                                                                                        |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| v2    | declares the SAP data namespace (`sap:*` attributes) and has no SAP CAP marker (`Core.Links` to `cap.cloud.sap`, or public vocabulary addresses) |
| v4    | a schema namespace starts with `com.sap.gateway.`, or an `edmx:Include` alias starts with `SAP__`                                                |

SAP Gateway® and RAP → `sap`; SAP CAP (v4, and v2 via its adapter) and everything else → `standard`.

## What a preset decides

| Choice                                | `sap`                                                                | `standard`                        |
| ------------------------------------- | -------------------------------------------------------------------- | --------------------------------- |
| case-insensitive text filter (`/x/i`) | sent case-sensitive; term upper-cased for upper-case-only properties | both sides wrapped in `tolower()` |
| empty string                          | counts as no value (`$exists: false` → `p eq '' or p eq null`)       | a value                           |
| v2 numeric literals                   | bare (`10`, `1.5`)                                                   | suffixed (`10L`, `1.5M`)          |
| v4 search term                        | as typed (`AND`, `OR`, quotes are syntax)                            | one quoted phrase                 |
| v2 function import content type       | no `Content-Type` on a bodyless `POST` (operations only)             | `Content-Type: application/json`  |

No partial overrides: one preset per service.

## Rules

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A non-SAP service refusing `tolower` → name `sap`. An SAP service accepting it and needing case-insensitive matching → name `standard`.                                                                                                                                                                                                                                                                                                                                                |
| 2   | Regex filters: only `^literal`, `literal$`, `literal` (`startswith`, `endswith`, `substringof`/`contains`). Anything else is refused.                                                                                                                                                                                                                                                                                                                                                  |
| 3   | Version-driven, not dialect-driven: v2 typed literals (`guid'…'`, `datetime'…'`), `$inlinecount` vs `$count=true`, v2 `search` param only on `sap:searchable` sets, v4 `IEEE754Compatible=true`, version headers, CSRF `HEAD`, `sap-message(s)` headers read for every service; a v2 function import always called at the service root, key as parameters.                                                                                                                             |
| 4   | `sap-client` goes in the registration's / space's `query` so every call (CSRF fetch and `$metadata` included) carries it. The metadata reads' `sap-language` comes from the models' `language`, over one in `query`; a `sap-language` in `query` fixes the data calls' language too.                                                                                                                                                                                                   |
| 5   | `sap:pageable="false"` is advisory: `$top`/`$skip` sent anyway; a service ignoring them on page 1 is detected and the page cut.                                                                                                                                                                                                                                                                                                                                                        |
| 6   | Mandatory filters (`sap:requires-filter`, `RequiresFilter`) are advisory: reads go without; a service that insists answers `400` with its message.                                                                                                                                                                                                                                                                                                                                     |
| 7   | SAP services: no `count`/`countDistinct` in `$apply` ([aggregation.md](aggregation.md)); writes need a session, which the space of a Moost server keeps per credential ([invariants.md](invariants.md) #8).                                                                                                                                                                                                                                                                            |
| 8   | A v4 set is searchable unless `SearchRestrictions/Searchable` is false (SAP CAP serves `$search` undeclared). A v4 service that refuses `$search` and declares nothing (Northwind, WCF / Web API services): `search: false` in the space or the browser registration → searchable only where the metadata declares it (a `SearchRestrictions` record, `Searchable` not false); the rest `searchable: false` in `/meta`, search refused before any request. Runtime only; v2 unchanged. |

## Vendors

| Service            | OData  | Preset     | Notes                                                                    |
| ------------------ | ------ | ---------- | ------------------------------------------------------------------------ |
| SAP Gateway (SEGW) | v2     | `sap`      | Value lists in `$metadata`; separate annotation documents are not read   |
| SAP RAP            | v4     | `sap`      | Value-help services (`Common.ValueListReferences`); `$apply` aggregation |
| SAP CAP            | v4, v2 | `standard` | `cuid` keys → `@db.default.uuid`; see [from-sap-cap.md](from-sap-cap.md) |
| other              | v2, v4 | `standard` | any standard OData service                                               |

## Key imports

```ts
import { dialectFor, defaultDialectName, resolveDialect } from "@atscript/odata";
import type { ODataDialectName, ODataDialect } from "@atscript/odata";
```

## References

| Domain      | File                             | When                   |
| ----------- | -------------------------------- | ---------------------- |
| Limitations | [limitations.md](limitations.md) | What no preset changes |

## See also

- https://odata.atscript.dev/guide/dialects
