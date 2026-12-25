---
outline: deep
description: Put a Moost server of your own between the page of the Quick Start and the OData service, in one Vite project, with Vue or React.
---

# Add a Moost Server

You put a small server of your own between the page and the OData service. The page then calls only your server, and the server calls the service, with its own login if the service needs one. That is the place for your own users and rules. [Choose Your Path](./choose-your-path) says when you want this.

This page goes on with the app of the [Quick Start](./quick-start), and uses the same public service.

## 1. Install the packages

```bash
npm install @atscript/moost-odata @atscript/db-odata @atscript/moost-db moost @moostjs/event-http @wooksjs/event-core @wooksjs/event-http @wooksjs/http-body
npm install -D @moostjs/vite @types/node
```

[Moost](./atscript-primer#moost) is the server framework. It reads its routes from TypeScript decorators, which need these options in `tsconfig.app.json`, next to the ones it has:

```json
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true,
    "useDefineForClassFields": false,
    "types": ["vite/client", "node"]
  }
}
```

Without them the server does not start, or starts and serves no route.

## 2. Write the server

A server declares one [controller](./atscript-primer#moost) for each entity set that the page uses:

```ts
// src/server/main.ts
import { createODataSpace } from "@atscript/db-odata";
import { ReadableController, TableController, provideDbSpace } from "@atscript/moost-db";
import { ODataReadableController, ODataTableController } from "@atscript/moost-odata";
import { MoostHttp } from "@moostjs/event-http";
import { Moost } from "moost";
import * as roastery from "../odata/roastery.as";
import { model } from "../odata/roastery.model.gen";

// the service as a space: a table for each entity set
const space = createODataSpace({
  baseUrl: "https://demo.odata.atscript.dev/odata/v4/roastery",
  model,
  types: roastery,
});
provideDbSpace(space, "roastery"); // the name in the types' @db.space

// read and write the cafés at /api/roastery/Cafes
@TableController(roastery.Cafe, "api/roastery/Cafes")
export class CafesController extends ODataTableController<typeof roastery.Cafe> {}

// read the countries, for the dropdown of the field Country
@ReadableController(roastery.Country, "api/roastery/Countries")
export class CountriesController extends ODataReadableController<typeof roastery.Country> {}

await space.connect(); // reads the live $metadata, before app.init()

const app = new Moost();
const http = new MoostHttp({ router: { disableDuplicatePath: true } }); // refuses a path declared twice
app.adapter(http);
app.registerControllers(CafesController, CountriesController);
await app.init();
await http.listen(); // Vite serves it
```

- **`@TableController`** and **`@ReadableController`** come from Moost DB, the HTTP side of Atscript DB. The first serves a table for reads and writes, the second for reads only.
- **`ODataTableController`** and **`ODataReadableController`** make that table your entity set, with only the writes that the service allows.
- **[`@db.space`](./annotations#db-space)** in the generated types is the name of the service. A controller finds its table by it, so `provideDbSpace` uses the same name.
- **A value help shows only when its target has a controller**, here the countries. For many of them, [`valueHelpControllers`](./value-help-controllers) declares the controllers for you.

## 3. Run it inside Vite

The plugin [`@moostjs/vite`](https://moost.org/webapp/vite#middleware-mode) runs the server in Vite's dev server and hands it every request under `/api`. The proxy of the Quick Start can go:

::: code-group

```ts [Vue]
// vite.config.ts
import { moostVite } from "@moostjs/vite";
import vue from "@vitejs/plugin-vue";
import atscript from "unplugin-atscript/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    atscript(),
    vue(),
    moostVite({ entry: "/src/server/main.ts", middleware: true, prefix: "/api" }),
  ],
});
```

```ts [React]
// vite.config.ts
import { moostVite } from "@moostjs/vite";
import react from "@vitejs/plugin-react";
import atscript from "unplugin-atscript/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    atscript(),
    react(),
    moostVite({ entry: "/src/server/main.ts", middleware: true, prefix: "/api" }),
  ],
});
```

:::

## 4. Point the page at your server

The page needs no OData package now: Atscript UI calls the URLs of your controllers by itself. Delete `src/odata.ts`, and take it out of the entry:

::: code-group

```ts [Vue]
// src/main.ts
import "@unocss/reset/tailwind.css";
import "@atscript/ui-styles/css/all";
import { createApp } from "vue";
import App from "./App.vue";

createApp(App).mount("#app");
```

```tsx [React]
// src/main.tsx
import "@unocss/reset/tailwind.css";
import "@atscript/ui-styles/css/all";
import { createRoot } from "react-dom/client";
import App from "./App";

createRoot(document.getElementById("root")!).render(<App />);
```

:::

The page asks the server for the type of the form. This type knows the URL of each value help, which the one you import in the page does not:

::: code-group

```vue [Vue]
<!-- src/App.vue -->
<script setup lang="ts">
import { deserializeServedType, getDefaultClientFactory, type FormDef } from "@atscript/ui";
import { AsForm, createAsFormDef, createDefaultTypes } from "@atscript/vue-form";
import { AsTableRoot, AsWindowTable, createDefaultCellTypes } from "@atscript/vue-table";
import { ref, shallowRef } from "vue";

const url = "/api/roastery/Cafes";
const client = getDefaultClientFactory()(url);
const cellTypes = createDefaultCellTypes();
const formTypes = createDefaultTypes();
const form = shallowRef<{ def: FormDef; formData: { value: unknown } }>();
const added = ref(0);

async function openForm() {
  const meta = await client.meta();
  form.value = createAsFormDef(deserializeServedType(meta.type), undefined, {
    metaFields: meta.fields,
    mode: "create",
  });
}

async function add(cafe: unknown) {
  await client.insert(cafe as Record<string, unknown>);
  form.value = undefined;
  added.value++; // reads the table again
}
</script>

<template>
  <AsTableRoot :key="added" :url="url" :types="cellTypes">
    <AsWindowTable :rows="10" />
  </AsTableRoot>
  <button type="button" class="btn" @click="openForm">New café</button>
  <AsForm v-if="form" :def="form.def" :form-data="form.formData" :types="formTypes" @submit="add" />
</template>
```

```tsx [React]
// src/App.tsx
import { AsForm, createAsFormDef, createDefaultTypes } from "@atscript/react-form";
import {
  AsTableRoot,
  AsWindowTable,
  createDefaultCellTypes,
  useTable,
} from "@atscript/react-table";
import { deserializeServedType, getDefaultClientFactory } from "@atscript/ui";
import { useState } from "react";

const url = "/api/roastery/Cafes";
const cellTypes = createDefaultCellTypes();
const formTypes = createDefaultTypes();

export default function App() {
  const table = useTable({ url });
  const [client] = useState(() => getDefaultClientFactory()(url));
  const [form, setForm] = useState<ReturnType<typeof createAsFormDef>>();

  async function openForm() {
    const meta = await client.meta();
    setForm(
      createAsFormDef(deserializeServedType(meta.type), undefined, {
        metaFields: meta.fields,
        mode: "create",
      }),
    );
  }

  async function add(cafe: unknown) {
    await client.insert(cafe as Record<string, unknown>);
    setForm(undefined);
    await table.query(); // reads the table again
  }

  return (
    <>
      <AsTableRoot table={table} types={cellTypes}>
        <AsWindowTable rows={10} />
      </AsTableRoot>
      <button type="button" className="btn" onClick={openForm}>
        New café
      </button>
      {form && <AsForm def={form.def} formData={form.formData} types={formTypes} onSubmit={add} />}
    </>
  );
}
```

:::

The same page works over the browser client too, with the URL of `odata.urlOf(Cafe)`.

## 5. Try it

```bash
npm run dev
```

The page looks as before. The network tab of the browser shows calls to `/api/roastery/Cafes` instead of OData. For production, `npx vite build` writes the page and the server, and `node dist/server/server.js` runs both.

## A service with a login {#login}

The server logs in with an account of its own. Put it into `.env.local`, which stays out of Git:

```bash
# .env.local
ODATA_USER=TECHNICAL_USER
ODATA_PASSWORD=your-password
```

A password with a `#` or a `$` [needs quotes](./deploy-bsp#develop-against-your-sap-system). Vite does not hand this file to the server by itself, so load it in `vite.config.ts`:

```ts
// vite.config.ts
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  Object.assign(process.env, loadEnv(mode, process.cwd(), "ODATA_"));
  return {
    plugins: [
      // … as above
    ],
  };
});
```

Then give the account to the space:

```ts
// src/server/main.ts
import { basicAuth } from "@atscript/moost-odata";

const space = createODataSpace({
  baseUrl: "https://my-gateway.example.com/sap/opu/odata/sap/ZDEMO_ORDERS_SRV",
  query: { "sap-client": "100" },
  model,
  types: sales,
  init: basicAuth({ user: process.env.ODATA_USER!, password: process.env.ODATA_PASSWORD! }),
});
```

In production, set both variables in the environment of the server. The service sees this one user, never the people who use the page: your server has to check those itself. See [Credentials and Sessions](./credentials-sessions).

## Next steps

- [Moost Server](./server): your own rules, hidden fields, computed columns.
- [Operations](./operations): the actions of the service on your server.
- [Errors](./errors#show-the-messages-on-a-form): the messages of the service at the fields of the form.
- [Moost Server App](/demo/moost): a complete app with this setup.
