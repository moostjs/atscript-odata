---
name: atscript-odata
description: >-
  Use when an app reads or writes an OData v2/v4 service (SAP S/4HANA®, SAP
  Gateway, RAP, SAP CAP or any other) through Atscript: @atscript/odata,
  @atscript/odata-client, @atscript/db-odata, @atscript/moost-odata. Covers
  `atscript-odata fetch`, odataPlugin (entitySets), generated .as / *.model.gen.ts, annotate
  blocks, annotation meanings, live $metadata (drift, copies), connect(),
  createODataClientFactory, createODataSpace,
  @db.space + provideDbSpace, ODataReadableController/ODataTableController,
  valueHelpControllers, operations (controllers option, generated bases,
  odata.call), computed columns (views, computeHost), type safety (odata.client,
  operationsClient), screens, value helps (@ui.valueHelp,
  RAP VH sets), $with as $expand, writes (__etag, CSRF, draft sets),
  $batch, $apply, basicAuth/bearerAuth, sessions, STORE_* errors, dialects, limitations,
  SAP CAP migration, bspApp (BSP deploy). Out of scope: atscript-db (tables, moost-db hooks,
  query syntax), atscript-ui (components), atscript (.as
  syntax, asc).
---

# atscript-odata

Atscript OData turns the `$metadata` of an OData v2 or v4 service into typed Atscript models and serves the service to Atscript UI the way an Atscript DB backend is served. Works with services of SAP S/4HANA®, SAP® Gateway, ABAP® RAP and SAP CAP, and with any other OData v2/v4 service.

## Install

```bash
npx skills add moostjs/atscript-odata   # this skill
npx skills add moostjs/atscript-db      # sibling: tables, moost-db controllers and hooks, query syntax
npx skills add moostjs/atscript-ui      # sibling: tables, forms, value-help pickers
npx skills add moostjs/atscript         # sibling: .as syntax, annotate, asc, unplugin
```

| Setup                     | Packages                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Models (every setup)      | `pnpm add @atscript/odata @atscript/core @atscript/typescript @atscript/db @atscript/ui @uniqu/core` + `pnpm add -D unplugin-atscript @unocss/reset`                                                                                                                                                                                                            |
| Browser client            | `pnpm add @atscript/odata-client @atscript/db-client @atscript/db @atscript/core @atscript/typescript @uniqu/core` + Atscript UI                                                                                                                                                                                                                                |
| Deploy into an SAP system | Browser client packages; `bspApp()` of `@atscript/odata-client/vite` in `vite.config.ts` ([deploy-bsp.md](references/deploy-bsp.md))                                                                                                                                                                                                                            |
| Moost server              | `pnpm add @atscript/moost-odata @atscript/db-odata @atscript/odata @atscript/moost-db @atscript/db @atscript/core @atscript/typescript @uniqu/core moost @moostjs/event-http @wooksjs/event-core @wooksjs/event-http @wooksjs/http-body` + `pnpm add -D @moostjs/vite @types/node`; decorator options in the tsconfig ([server.md](references/server.md#build)) |

The browser side of a Moost server is a plain Atscript DB client (`@atscript/db-client` + Atscript UI): no OData package. Node 22.12+ for builds and the server. Minimum versions (peer dependencies): atscript 0.2.61 (`@atscript/core`, `@atscript/typescript`, `unplugin-atscript`), atscript-db 0.1.255 (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`), atscript-ui 0.1.218, uniqu 0.6.1 (`@uniqu/core`), moost 0.7.37, wooks 0.8.29. Upgrade the set in one step; one `@wooksjs/event-core` version in the lockfile, two break a server. Packages are a 0.0.x preview: APIs may change between releases.

## Packages

```
@atscript/odata                 core, browser + Node: metadata parser, service engine, query/write translation, codecs, transport
    │   /plugin (Node only)     Atscript build plugin, fetchODataMetadata; CLI `atscript-odata`
    ├── @atscript/odata-client  browser: ODataClient, a ClientLike of @atscript/db-client that calls OData directly
    └── @atscript/db-odata      Node: Atscript DB adapter, one table per entity set
            └── @atscript/moost-odata  Node: controller base classes, operations, credentials, sessions
```

Typed at build time, live at runtime: the saved `$metadata` gives the `.as` models and TS types; at runtime both hosts read the live `$metadata` and run on it, the generated classes becoming the live declarations ([live-metadata.md](references/live-metadata.md)).

Pick a path (the three paths, the needs table and what changes on a switch: [getting-started.md](references/getting-started.md#choosing-the-path)): **1. browser client** when users already sign in to the service and the page can share its origin (a BSP app inside the SAP system, or a reverse proxy); **2. Moost server** for your own users and rules, a technical user, actions on all matching rows, scripts and jobs, or keeping the service hidden (the service sees only the server's technical user); **3. Atscript DB** for a service the team owns (SAP CAP or custom), one group of related sets at a time behind the Moost server ([from-sap-cap.md](references/from-sap-cap.md)). Atscript UI screens keep working across a switch with each set's new URL (`/odata/<service>/<EntitySet>` vs your controller path); typed calls and operations change.

## Quick start

```bash
ODATA_USER=me ODATA_PASSWORD=… npx atscript-odata fetch \
  'https://my-gateway.example.com/sap/opu/odata/sap/ZDEMO_ORDERS_SRV/$metadata' \
  --out src/odata/sales.xml --query sap-client=100 --language EN
```

```ts
// atscript.config.ts
import { defineConfig } from "@atscript/core";
import ts from "@atscript/typescript";
import dbPlugin from "@atscript/db/plugin";
import uiPlugin from "@atscript/ui/plugin";
import odataPlugin from "@atscript/odata/plugin";

export default defineConfig({
  rootDir: "src",
  plugins: [
    ts(),
    dbPlugin(),
    uiPlugin(),
    odataPlugin({ services: [{ name: "sales", metadata: "odata/sales.xml" }] }),
  ],
});
```

Replace an existing `atscript.config.js` (the Atscript UI quick start makes one) with this file and delete it: `.js` wins over `.ts`, and nothing is generated, without an error.

`npx asc -f dts` (and every bundler build) writes `src/odata/sales.as` and `src/odata/sales.model.gen.ts`. Then, in the browser:

```ts
// src/main.ts
import { createODataClientFactory } from "@atscript/odata-client";
import { setDefaultClientFactory } from "@atscript/ui";
import { createApp } from "vue";
import App from "./App.vue";
import * as sales from "./odata/sales.as";
import { model } from "./odata/sales.model.gen";
import "@atscript/ui-styles/css/all"; // ready-made styles; with UnoCSS: https://ui.atscript.dev/guide/installation#unocss

const odata = createODataClientFactory({
  services: [
    {
      baseUrl: "/sap/opu/odata/sap/ZDEMO_ORDERS_SRV",
      query: { "sap-client": "100" },
      model,
      types: sales,
    },
  ],
});
setDefaultClientFactory(odata);
odata.connect().then(() => createApp(App).mount("#app"), showStartError); // showStartError: yours
```

React 19 (`src/main.tsx`): the same factory, mounted with `createRoot(document.getElementById("root")!).render(<App />)` (`createRoot` from `react-dom/client`).

A table is then `<AsTableRoot url="/odata/sales/OrderSet">`; the table + create/edit form component, in Vue and React, is in [screens.md](references/screens.md), the Moost server variant in [server.md](references/server.md). The whole path from a service URL to working screens, step by step: [getting-started.md](references/getting-started.md).

## Invariants

Cross-cutting rules (fail closed, live metadata and connecting first, factory order, technical user and sessions, version tokens, value-help targets) live in [invariants.md](references/invariants.md). Load it before writing any host code.

## Key imports

```ts
import { createODataSource, createSession } from "@atscript/odata"; // createODataService: tests/tools only
import type { ServiceModel, ODataService, ODataConnection, ODataDrift } from "@atscript/odata";
import odataPlugin, { fetchODataMetadata } from "@atscript/odata/plugin"; // Node only
import { createODataClientFactory, ODataClient } from "@atscript/odata-client";
import { bspApp } from "@atscript/odata-client/vite"; // vite.config.ts only: app deployed into an SAP system
import { createODataSpace, DEFAULT_SESSION_TTL, DEFAULT_MAX_SESSIONS } from "@atscript/db-odata";
import {
  ODataReadableController,
  ODataTableController,
  ODataOperation,
  ODataOperationsController,
  valueHelpControllers,
  basicAuth,
  bearerAuth,
  staticHeaders,
  callTimeout,
  combineAuth,
  currentIncomingRequest,
} from "@atscript/moost-odata";
import {
  setDefaultClientFactory,
  getDefaultClientFactory,
  deserializeServedType,
} from "@atscript/ui";
// Errors the app catches come from @atscript/db-client: ClientError, VersionMismatchError, TransportError
```

Each reference lists the rest of its domain's imports.

## References — load only what's needed

| Domain                | File                                                                                                                                       | When                                                                                                                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Invariants            | [invariants.md](references/invariants.md)                                                                                                  | Before any host code; when something "silently" does nothing                                                                                                                                                                                       |
| Getting started       | [getting-started.md](references/getting-started.md)                                                                                        | Installing, first setup, choosing a path (browser client, Moost server, a move to Atscript DB) and what changes on a switch, the whole path step by step                                                                                           |
| Generating models     | [generating-models.md](references/generating-models.md)                                                                                    | `atscript-odata fetch`, plugin options, generated files, trailer, `annotate`, runtime mode                                                                                                                                                         |
| Annotations           | [annotations.md](references/annotations.md)                                                                                                | What an annotation in a generated `.as` file or an `annotate` block means, where it comes from, which library reads it; SAP CAP / OData look-alikes                                                                                                |
| Live metadata         | [live-metadata.md](references/live-metadata.md)                                                                                            | `connect()`, `language`, fast/slow path, a changed service, server drift report, `copies`, live-type limits                                                                                                                                        |
| Value helps           | [value-helps.md](references/value-helps.md)                                                                                                | Reading or changing `@ui.valueHelp` / `.fill` / `@ui.valueLabel`, pickers, RAP VH services                                                                                                                                                         |
| Relations             | [relations.md](references/relations.md)                                                                                                    | Navigations, `$with` / `$expand`, nested writes                                                                                                                                                                                                    |
| Browser client        | [browser-client.md](references/browser-client.md)                                                                                          | `createODataClientFactory`, registrations, `connect()`, URL routing, CORS/proxy, locale; auto-batching, `batch: false`, `createBatch()` / changesets                                                                                               |
| Moost server          | [server.md](references/server.md)                                                                                                          | `createODataSpace`, `space.connect()`, controllers, `valueHelpControllers`, own base, `/meta`                                                                                                                                                      |
| Computed columns      | [browser-client.md](references/browser-client.md#views-and-computed-columns), [server.md](references/server.md#views-and-computed-columns) | A column the service lacks; a view (`@db.view.for`, `@db.view.writable`) over an entity set; `@db.compute.host` with `odata.computeHost` (browser) or `computeHost` (Moost server); `FIELD_HOST_COMPUTED`                                          |
| Operations            | [operations.md](references/operations.md)                                                                                                  | Function imports / actions: Moost server (`controllers` option, generated bases, overrides, verdicts); browser (`client.action`, `$actions`, `odata.call`); several rows (grouping, the summary answer)                                            |
| Type safety           | [type-safety.md](references/type-safety.md)                                                                                                | Typing calls by the generated types/handles; what the compiler does and doesn't check per host; `decimal` fields; a runtime-built `aggregate()` query; typed screen configs                                                                        |
| Screens               | [screens.md](references/screens.md)                                                                                                        | Tables, create/edit forms, pickers over an entity set; mixing in your own DB tables                                                                                                                                                                |
| Credentials, sessions | [credentials-sessions.md](references/credentials-sessions.md)                                                                              | `init` strategies (technical user), expiring tokens, `sessions: { ttl, max }`                                                                                                                                                                      |
| Writes, concurrency   | [writes.md](references/writes.md)                                                                                                          | insert/update/replace/remove, `preflight`, array insert as one `$batch` (`INSERTED` entries), `__etag`, `If-Match`, CSRF, refused writes                                                                                                           |
| Draft-enabled sets    | [drafts.md](references/drafts.md)                                                                                                          | `Common.DraftRoot`/`DraftNode`, RAP, SAP Gateway BOPF or SAP CAP `@odata.draft.enabled` sets (v4 and v2): writing them, `409` `CONFLICT` / `DRAFT_LOCKED`, own drafts (`draftLeftovers`), `DraftUUID`, missing `IsActiveEntity` after regenerating |
| Aggregation           | [aggregation.md](references/aggregation.md)                                                                                                | `$groupBy`, `aggregate()`, `$apply`, which functions a service offers                                                                                                                                                                              |
| Errors                | [errors.md](references/errors.md)                                                                                                          | Catching failures, messages by field on forms, server status codes                                                                                                                                                                                 |
| Dialects              | [dialects.md](references/dialects.md)                                                                                                      | `sap` vs `standard`, case-insensitive filters, `sap-client`, vendor quirks                                                                                                                                                                         |
| Limitations           | [limitations.md](references/limitations.md)                                                                                                | Before promising long-lived drafts, operations on several rows, atomic writes / `$batch` limits, v2 analytics, transactions; host differences                                                                                                      |
| From SAP CAP          | [from-sap-cap.md](references/from-sap-cap.md)                                                                                              | The service is SAP CAP; moving an SAP CAP app's screens, server or entities to Atscript; turning generated `.as` types into tables of your own                                                                                                     |

## See also

- Docs: https://odata.atscript.dev (guide, API reference at /api/, moving from SAP CAP at /from-cap/, with its example repo https://github.com/moostjs/atscript-odata-from-cap)
- npm: https://www.npmjs.com/package/@atscript/odata
- Working examples (walkthroughs at https://odata.atscript.dev/demo/):
  - Browser client in Vue: https://github.com/moostjs/atscript-odata-demo-browser (`src/odata.ts` the client factory and `odata.computeHost`; `src/generated/` tool output; `src/model/` `annotate` blocks and the `CoffeeRow` view)
  - Browser client in React: https://github.com/moostjs/atscript-odata-demo-react (`src/odata.ts` the client factory; `src/screens/`, `src/components/list-page.tsx` tables; `src/components/record-form.tsx`, `src/lib/forms.ts` forms, field messages, version conflict; `src/components/fields/` own form fields)
  - Moost server (Vue page): https://github.com/moostjs/atscript-odata-demo-moost (`src/generated/` tool output; `src/model/` `annotate` blocks and the `CoffeeRow` view; `src/server/` space, controllers, startup; `src/ui/` the page, `src/ui/api.ts` its typed clients and `operationsClient`)
  - The OData v4 service they use: https://github.com/moostjs/atscript-odata-demo-service
- Atscript DB: https://db.atscript.dev · Atscript UI: https://ui.atscript.dev · Moost: https://moost.org

---

SAP, SAP S/4HANA, SAP Gateway, ABAP and SAP CAP are trademarks or registered trademarks of SAP SE (or an SAP affiliate company) in Germany and other countries. Atscript OData is not affiliated with or endorsed by SAP SE.
