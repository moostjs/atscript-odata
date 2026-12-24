---
outline: deep
---

# Overview

Atscript OData turns the `$metadata` of an OData v2 or v4 service into typed [Atscript](https://atscript.dev) models, and serves the service to [Atscript UI](https://ui.atscript.dev) the way an [Atscript DB](https://db.atscript.dev) backend is served. Tables, filters, value-help pickers and forms then work against the service you already run.

It works with services of SAP S/4HANA®, SAP® Gateway, the ABAP® RESTful Application Programming Model (RAP) and the SAP® Cloud Application Programming Model (SAP CAP), and with other standard OData v2 or v4 services, within the [Limitations](./limitations).

::: info Preview release
The packages are a preview (0.0.x): their APIs may still change between releases.
:::

## What Atscript OData does, and what it leaves to others {#what-it-does-and-what-it-leaves-to-others}

Atscript OData owns the OData side:

- reading `$metadata` (v2 and v4) into one version-neutral service model;
- generating `.as` models from it: entity sets, keys, labels, relations, value helps, texts, fixed values, version tokens (ETags);
- reading the live `$metadata` at runtime and running on it, the generated types included;
- translating Atscript DB queries and writes into OData requests, and the answers back;
- the transport: CSRF tokens, ETags, sessions, paging links, error bodies.

It does not render anything, and it does not run a database. Screens come from [Atscript UI](https://ui.atscript.dev); the server, when you have one, is [Moost](https://moost.org) with the controllers of [Atscript DB](https://db.atscript.dev/http/).

## Two hosts, one core: the browser client and the Moost server {#two-hosts-one-core}

```
                        ┌─ @atscript/odata-client ──────────────── browser ──────┐
  $metadata ─► @atscript/odata (models, query, codec, transport)                 ├─► Atscript UI
                        └─ @atscript/db-odata ─► @atscript/moost-odata ─ server ─┘
```

| Package                  | Runs in       | Role                                                                                  |
| ------------------------ | ------------- | ------------------------------------------------------------------------------------- |
| `@atscript/odata`        | browser, Node | The core: metadata parser, generator and build plugin, query engine, transport, CLI   |
| `@atscript/odata-client` | browser       | A client Atscript UI uses like the `Client` of `@atscript/db-client`, talking OData   |
| `@atscript/db-odata`     | Node          | An Atscript DB adapter: each entity set becomes a table                               |
| `@atscript/moost-odata`  | Node          | Base classes for the Moost controllers you declare, operations, credentials, sessions |

Both hosts share the core, so they build the same requests and agree on what a service can do. Their limits differ only where the host is the reason (see [Limitations](./limitations)).

## Which host to choose

The browser client talks OData to the service from the page, which needs the page and the service on one origin: inside your SAP system as a BSP app, or behind a reverse proxy. A Moost server of your own sits between the page and the service, with your own users and rules and one technical account toward the service. [Choose Your Path](./choose-your-path) compares the two, adds a third path for services your team owns, and says what changes when you switch.

## The common case: a table over your service {#the-80-path}

Generate the models once, register the service, connect, and point a table at it:

::: code-group

```ts [Vue]
// src/main.ts (browser client)
import { createODataClientFactory } from "@atscript/odata-client";
import { setDefaultClientFactory } from "@atscript/ui";
import { createApp } from "vue";
import App from "./App.vue";
import * as sales from "./odata/sales.as";
import { model } from "./odata/sales.model.gen";
import "@unocss/reset/tailwind.css";
import "virtual:uno.css";

const odata = createODataClientFactory({
  services: [{ baseUrl: "/sap/opu/odata/sap/ZDEMO_ORDERS_SRV", model, types: sales }],
});
setDefaultClientFactory(odata);
odata.connect().then(() => createApp(App).mount("#app"), showStartError); // showStartError: yours
```

```tsx [React]
// src/main.tsx (browser client)
import { createODataClientFactory } from "@atscript/odata-client";
import { setDefaultClientFactory } from "@atscript/ui";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import * as sales from "./odata/sales.as";
import { model } from "./odata/sales.model.gen";
import "@unocss/reset/tailwind.css";
import "virtual:uno.css";

const odata = createODataClientFactory({
  services: [{ baseUrl: "/sap/opu/odata/sap/ZDEMO_ORDERS_SRV", model, types: sales }],
});
setDefaultClientFactory(odata);
odata.connect().then(
  () => createRoot(document.getElementById("root")!).render(<App />),
  showStartError, // yours
);
```

:::

::: code-group

```vue [Vue]
<AsTableRoot url="/odata/sales/OrderSet" :types="cellTypes">
  <AsTable />
</AsTableRoot>
```

```tsx [React]
<AsTableRoot url="/odata/sales/OrderSet" types={cellTypes}>
  <AsTable />
</AsTableRoot>
```

:::

The [Quick Start](./quick-start) walks through it, and through the same screen behind a Moost server.

## What each page covers

**Getting started**

- [Why Atscript OData](./why): the pains we answer, what we don't do, and where it stands today.
- [Choose Your Path](./choose-your-path): a browser app, your Moost server in front, or a move to Atscript DB, and what changes when you switch.
- [Atscript and Moost in Five Minutes](./atscript-primer): `.as` files, annotations, `annotate` blocks and Moost, for readers who know OData.
- [Installation](./installation): the packages of each setup, and the toolchain.
- [Quick Start](./quick-start): from `$metadata` to a table and a form, in the browser and behind a Moost server.
- [Demo Apps](/demo/): a browser app in Vue and in React, and a Moost server app, over one OData v4 service, with a walkthrough of each repo.
- [AI Agent Skill](./agent-skill): the skill that walks a coding agent through the same path.

**Models**

- [Generating Models](./generating-models): `atscript-odata fetch`, the build plugin and its options, what is generated, and what is listed as not expressed.
- [Live Metadata](./live-metadata): the live `$metadata` at runtime, the language, the browser on a changed service, the Moost server's drift report, and the limits.
- [Value Helps](./value-helps): value lists, value-help services, fills, texts, columns and dropdowns.
- [Relations](./relations): navigations as relations, `$with` as `$expand`.

**Hosts**

- [Browser Client](./browser-client): the client factory, connecting, runtime mode, sessions and locale.
- [Deploy into an SAP system (BSP)](./deploy-bsp): the `bspApp()` Vite plugin, hash routes, the upload, developing against the system.
- [Moost Server](./server): the space, connecting before `app.init()`, declaring the controllers, value-help targets, your own base class.
- [Type Safety](./type-safety): what the compiler checks when you pass the generated types and handles, per host, typed screen configs, and what it does not check.
- [Credentials and Sessions](./credentials-sessions): the server's technical user, the strategies, and the sessions the space keeps.

**Reading and writing**

- [Writes and Concurrency](./writes): what a write sends, version tokens, CSRF.
- [Draft-enabled Sets](./drafts): what a save of a draft-enabled set does, conflicts, the user's own open draft, and the limits.
- [Operations](./operations): function imports and actions on a Moost server (the generated bases) and in the browser (db actions of the sets, `odata.call`), and what happens when the service changes them.
- [Aggregation](./aggregation): grouped reads as `$apply`.
- [Errors](./errors): what each host throws or answers, and why.

**Reference**

- [Annotations at a Glance](./annotations): every annotation these docs use, what it does, where it comes from.
- [Dialects and Vendors](./dialects): the `sap` and `standard` presets, and how a service is recognized.
- [Limitations](./limitations): what is not supported, by design or not yet.

## Conventions used across these pages

- **Typed at build time, live at runtime.** The saved `$metadata` gives the models and the TypeScript types; at runtime the hosts read the live `$metadata` and run on it, and the generated classes become the live declarations. See [Live Metadata](./live-metadata).
- **Service name.** The name you give a service in the plugin (`sales`). It is written into every generated type as [`@db.space`](./annotations#db-space), the name a Moost server registers the service's space under (`provideDbSpace(space, "sales")`); the hosts take it from the model module, and it is the URL segment of the browser client.
- **An SAP service** is one whose `$metadata` came from SAP Gateway or RAP. The core recognizes it by itself and picks the `sap` dialect for it; SAP CAP and every other service get `standard`. See [Dialects and Vendors](./dialects).
- **Version token.** An entity set with optimistic concurrency gets a field `__etag` in its type that carries the entity's ETag. It is never sent to the service as data.
- **Fail closed.** What OData or the service cannot do is refused with a clear error before any request, and left out of `/meta` where `/meta` can say so. Nothing is emulated in silence.
- **Examples** use a synthetic Gateway v2 service `ZDEMO_ORDERS_SRV` with the entity sets `OrderSet`, `OrderItemSet` and `CustomerSet`, generated as the interfaces `Order`, `OrderItem` and `Customer` of `src/odata/sales.as`.
