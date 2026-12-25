# Getting started

From a service's `$metadata` to a working screen, in the browser or behind a Moost server. Steps 1–3 are the same for both hosts.

## Requirements

- Node.js 22.12+ for builds and a Moost server.
- An OData v2 or v4 service whose `$metadata` you can read: once to save it, then at runtime (browser: the signed-in user; server: its technical user).
- Browser client only: the page and the service on one origin: the app uploaded into the SAP system as a BSP app ([deploy-bsp.md](deploy-bsp.md)), or a reverse proxy in front of both (most SAP® Gateway systems refuse CORS).

## Install

```bash
# every setup (models)
pnpm add @atscript/odata @atscript/core @atscript/typescript @atscript/db @atscript/ui @uniqu/core
pnpm add -D unplugin-atscript @unocss/reset

# browser client
pnpm add @atscript/odata-client @atscript/db-client @atscript/db @atscript/core @atscript/typescript @uniqu/core
# + Atscript UI per its installation guide (@atscript/ui, @atscript/ui-styles, vunor: ^0.7.0 with ui-styles 0.1.245+;
#   Vue 3: @atscript/vue-table, @atscript/vue-form; React 19: @atscript/react-table, @atscript/react-form, 0.1.245+,
#   which need atscript-db 0.1.248+ and atscript 0.2.58+)

# Moost server
pnpm add @atscript/moost-odata @atscript/db-odata @atscript/odata \
  @atscript/moost-db @atscript/db @atscript/core @atscript/typescript @uniqu/core \
  moost @moostjs/event-http @wooksjs/event-core @wooksjs/event-http @wooksjs/http-body
pnpm add -D @moostjs/vite @types/node
# + Atscript UI for the page; decorator options and vite.config.ts: server.md#build
```

The build-time packages (`-D` above) aside, everything is a runtime dependency: a Moost server loads `@atscript/core` (`nav`, through `@atscript/db`) and `@atscript/typescript` at run time, and both hosts use `@atscript/db` and `@atscript/ui`. Compile `.as` files with `unplugin-atscript` in the browser bundle and, for a Moost server, in its build too (atscript skill).

## Steps

From a service URL to working screens. Steps 1–3 and 5–6 are the same for both hosts.

| #   | Do                                                                                                                                                                                                                                     | Result / detail                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1   | `npx atscript-odata fetch '<root>/$metadata' --out src/odata/sales.xml --language EN` (credentials via `ODATA_USER`/`ODATA_PASSWORD`)                                                                                                  | `sales.xml` + manifest (language; value-help folder for RAP v4); commit them                              |
| 2   | Add `odataPlugin({ services: [{ name: "sales", metadata: "odata/sales.xml" }] })` next to `ts()`, `dbPlugin()`, `uiPlugin()` in `atscript.config.ts` (delete an `atscript.config.js`: it wins); saved from a browser: add `language`   | `metadata` is relative to `rootDir` ([generating-models.md](generating-models.md))                        |
| 3   | `npx asc -f dts` (or start the dev server); add `"prepare": "asc -f dts"`; read the trailer of `sales.as`                                                                                                                              | `src/odata/sales.as` + `src/odata/sales.model.gen.ts`                                                     |
| 4a  | Browser: `createODataClientFactory({ services: [{ baseUrl, model, types: sales }] })`, `setDefaultClientFactory`, mount after `odata.connect()`                                                                                        | `/odata/sales/OrderSet` resolves ([browser-client.md](browser-client.md))                                 |
| 4b  | Moost server: `createODataSpace({ baseUrl, model, types: sales, init })` + one controller per entity set, `await space.connect()`, then `valueHelpControllers(space, { prefix, own })` for the value-help targets, before `app.init()` | `/api/sales/OrderSet` with Atscript UI's default client ([server.md](server.md))                          |
| 5   | Labels, layout, missing value helps: `annotate` blocks in your own `.as`, imported once at startup                                                                                                                                     | [generating-models.md](generating-models.md#enrich-the-generated-types), [value-helps.md](value-helps.md) |
| 6   | Table + create/edit form over the entity set URL                                                                                                                                                                                       | [screens.md](screens.md); saves: [writes.md](writes.md), [errors.md](errors.md)                           |
| 7   | Server: its technical user in `init`; sessions are kept by the space                                                                                                                                                                   | [credentials-sessions.md](credentials-sessions.md)                                                        |

## Choosing the path

| #   | Path                                                                             | Pick it for                                                                                                                                                                                |
| --- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Browser client: page → OData service                                             | Quickest start; users already sign in to the service and their own authorizations apply. Needs one origin (BSP app, or reverse proxy); dev: Vite proxy                                     |
| 2   | Moost server: page → REST → your server → OData                                  | Own users, rules, hooks; one technical user; actions on all matching rows (`queryTarget`); columns computed with the server's credentials; scripts and jobs; service hidden                |
| 3   | Atscript DB: page → your server → Atscript DB for moved sets, OData for the rest | Services the team owns (SAP CAP or custom) only, one group of related sets at a time; data copied, operations and handlers rewritten; REST, not OData ([from-sap-cap.md](from-sap-cap.md)) |

| Need                                                        | Path 1                        | Path 2               |
| ----------------------------------------------------------- | ----------------------------- | -------------------- |
| No server code of your own                                  | yes (one origin still needed) | no                   |
| End user's own login at the service (SSO cookies)           | yes                           | no: technical user   |
| Own authorization, scopes, hooks on reads and writes        | no                            | yes (Moost DB hooks) |
| Operations as row and toolbar actions, typed calls          | yes (`odata.call`)            | yes                  |
| Action on all rows a filter matches; availability skips     | no (calls every given row)    | yes                  |
| Host-computed columns                                       | yes, as the signed-in user    | yes, as the server   |
| Your own Atscript DB tables next to the entity sets         | yes (`fallback`, your server) | yes, one server      |
| Service host, credentials and texts hidden from the browser | no                            | yes                  |

A technical user is architecture, not an SAP license saving: never present it as one.

### Switching

Generated models, `annotate` blocks and Atscript UI screens stay; the screens take each set's new URL. The code around them changes:

| Concern            | Path 1 (browser)                                     | Path 2 (Moost page)                                                               |
| ------------------ | ---------------------------------------------------- | --------------------------------------------------------------------------------- |
| Set URL            | `odata.urlOf(type)` (`/odata/<service>/<EntitySet>`) | your controller path (`/api/<service>/<EntitySet>`)                               |
| Typed reads/writes | `odata.client(type)`                                 | `new Client<typeof T>(url)` of `@atscript/db-client`                              |
| Operations in code | `odata.call(ops.X, { params, row })`                 | unbound: `operationsClient(url).call(ops.X, params)`; bound: the set's db actions |
| Computed columns   | `odata.computeHost(view, fn)`                        | the controller's `computeHost`                                                    |
| Views              | thin views only                                      | projection views (filtered too)                                                   |

2 → 3: same URL, `ODataTableController` → `AsDbController`; copy the generated interface and drop `@odata.*`, `@db.space`, `__etag`, `@db.default.store`; move related sets together ([from-sap-cap.md](from-sap-cap.md)).

## Rules

| #   | Rule                                                                                                                                                            |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Generated files are written by builds, never by the editor: after replacing a `$metadata` file run `asc` once (or restart the dev server).                      |
| 2   | A relative `rootDir` resolves against the config file's folder in every host (`asc`, bundler, editor); the plugin's `root` only for metadata outside `rootDir`. |
| 3   | Cross-cutting rules: [invariants.md](invariants.md).                                                                                                            |

## References

| Domain            | File                                         | When                                         |
| ----------------- | -------------------------------------------- | -------------------------------------------- |
| Generating models | [generating-models.md](generating-models.md) | Options of `fetch` and the plugin, the files |
| Browser client    | [browser-client.md](browser-client.md)       | Step 4a in detail                            |
| Server            | [server.md](server.md)                       | Step 4b in detail                            |
| Screens           | [screens.md](screens.md)                     | Step 6 in detail                             |
| From SAP CAP      | [from-sap-cap.md](from-sap-cap.md)           | The service is SAP CAP                       |

## See also

- https://odata.atscript.dev/guide/installation · https://odata.atscript.dev/guide/quick-start
