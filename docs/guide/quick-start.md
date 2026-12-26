---
outline: deep
description: From an empty folder to a table and a form over a live OData service in five minutes, with Vue or React.
---

# Quick Start

You build a page that lists the cafés of a public OData service and adds new ones. It takes about five minutes and needs no server and no login. For a service of your own, change its address.

You need Node.js 22.12 or newer.

## 1. Create an app

::: code-group

```bash [Vue]
npm create vite@latest my-cafes -- --template vue-ts --no-interactive
cd my-cafes
npm install @atscript/odata @atscript/odata-client @atscript/db @atscript/db-client @atscript/core @atscript/typescript @uniqu/core
npm install @atscript/ui @atscript/ui-styles @atscript/vue-form @atscript/vue-table @unocss/reset
npm install -D unplugin-atscript
```

```bash [React]
npm create vite@latest my-cafes -- --template react-ts --no-interactive
cd my-cafes
npm install @atscript/odata @atscript/odata-client @atscript/db @atscript/db-client @atscript/core @atscript/typescript @uniqu/core
npm install @atscript/ui @atscript/ui-styles @atscript/react-form @atscript/react-table @unocss/reset
npm install -D unplugin-atscript
```

:::

The first line of packages reads the service, the second draws the screens.

## 2. Save the `$metadata`

An OData service describes its data in a document, the `$metadata`. Save it into your project:

```bash
npx atscript-odata fetch https://demo.odata.atscript.dev/odata/v4/roastery --out src/odata/roastery.xml --language EN
```

`--language` names the language of the labels. How to save the document of a service behind a login: [Save the `$metadata`](./generating-models#save-the-metadata).

## 3. Generate the types

Create this file next to `package.json`:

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
    odataPlugin({ services: [{ name: "roastery", metadata: "odata/roastery.xml" }] }),
  ],
});
```

Then run the compiler:

```bash
npx asc -f dts
```

It writes `src/odata/roastery.as`, with one type for each list of the service, called an entity set. Have a look at `Cafe` in it: labels, lengths and dropdown lists (value helps) come from the service, and stand there as [annotations](./annotations), the lines that start with `@`. Next to it is `roastery.model.gen.ts`, which tells the app how to call the service. The command prints only the `.d.ts` files that it writes with them. Do not edit these files, each build writes them again.

## 4. Send the calls to the service

<a id="_5a-browser-client"></a>A browser calls only its own address, unless the service allows more. In development, Vite passes the calls on:

::: code-group

```ts [Vue]
// vite.config.ts
import vue from "@vitejs/plugin-vue";
import atscript from "unplugin-atscript/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [atscript(), vue()],
  server: {
    proxy: { "/odata/v4": { target: "https://demo.odata.atscript.dev", changeOrigin: true } },
  },
});
```

```ts [React]
// vite.config.ts
import react from "@vitejs/plugin-react";
import atscript from "unplugin-atscript/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [atscript(), react()],
  server: {
    proxy: { "/odata/v4": { target: "https://demo.odata.atscript.dev", changeOrigin: true } },
  },
});
```

:::

Tell Atscript UI where its data comes from:

```ts
// src/odata.ts
import { createODataClientFactory } from "@atscript/odata-client";
import { setDefaultClientFactory } from "@atscript/ui";
import * as roastery from "./odata/roastery.as";
import { model } from "./odata/roastery.model.gen";

export const odata = createODataClientFactory({
  services: [{ baseUrl: "/odata/v4/roastery", model, types: roastery }],
});
setDefaultClientFactory(odata);
```

## 5. Show a table and a form

Replace these two files:

::: code-group

```vue [Vue]
<!-- src/App.vue -->
<script setup lang="ts">
import {
  AsForm,
  type AsFormExposed,
  createAsFormDef,
  createDefaultTypes,
} from "@atscript/vue-form";
import { AsTableRoot, AsWindowTable, createDefaultCellTypes } from "@atscript/vue-table";
import { ref } from "vue";
import { odata } from "./odata";
import { Cafe } from "./odata/roastery.as";

const cafes = odata.client(Cafe);
const { def, formData } = createAsFormDef(Cafe, undefined, { mode: "create" });
const formTypes = createDefaultTypes();
const cellTypes = createDefaultCellTypes();
const form = ref<AsFormExposed>(); // the form's methods, such as reset()
const added = ref(0);

async function add(cafe: Cafe) {
  await cafes.insert(cafe);
  added.value++; // reads the table again
  await form.value?.reset(); // empties the form
}
</script>

<template>
  <main style="padding: 1rem">
    <AsTableRoot :key="added" :url="odata.urlOf(Cafe)" :types="cellTypes">
      <AsWindowTable :rows="10" />
    </AsTableRoot>
    <AsForm ref="form" :def="def" :form-data="formData" :types="formTypes" @submit="add" />
  </main>
</template>
```

```tsx [React]
// src/App.tsx
import { AsForm, createDefaultTypes, useAsForm, useAsFormDef } from "@atscript/react-form";
import {
  AsTableRoot,
  AsWindowTable,
  createDefaultCellTypes,
  useTable,
} from "@atscript/react-table";
import { odata } from "./odata";
import { Cafe } from "./odata/roastery.as";

const cafes = odata.client(Cafe);
const formTypes = createDefaultTypes();
const cellTypes = createDefaultCellTypes();

export default function App() {
  const table = useTable({ url: odata.urlOf(Cafe) });
  const { def, formData } = useAsFormDef(Cafe, { mode: "create" });
  const form = useAsForm({ def, formData, onSubmit: add });

  async function add(cafe: Cafe) {
    await cafes.insert(cafe);
    await form.reset(); // empties the form
    await table.query(); // reads the table again
  }

  return (
    <main style={{ padding: "1rem" }}>
      <AsTableRoot table={table} types={cellTypes}>
        <AsWindowTable rows={10} />
      </AsTableRoot>
      <AsForm form={form} types={formTypes} />
    </main>
  );
}
```

:::

::: code-group

```ts [Vue]
// src/main.ts
import "@unocss/reset/tailwind.css";
import "@atscript/ui-styles/css/all";
import { createApp } from "vue";
import App from "./App.vue";
import { odata } from "./odata";

odata.connect().then(() => createApp(App).mount("#app"));
```

```tsx [React]
// src/main.tsx
import "@unocss/reset/tailwind.css";
import "@atscript/ui-styles/css/all";
import { createRoot } from "react-dom/client";
import App from "./App";
import { odata } from "./odata";

odata.connect().then(() => createRoot(document.getElementById("root")!).render(<App />));
```

:::

`connect()` reads the `$metadata` of the running service, so the page follows a change there without a new build.

The styles and the sample component of the template are not used any more and can go: `src/style.css` and `src/components/HelloWorld.vue` in Vue, `src/App.css` and `src/index.css` in React.

## 6. Try it

```bash
npm run dev
```

Open the address it prints. The table lists the cafés of the service, with a menu to sort and filter in each column. Press **Submit** under the empty form: "Must not be empty" shows at Name and Country, because the service requires them. Fill in both and submit again. The form is empty again, and your café is the last row: scroll the table down to see it. All visitors share this service, and it forgets the changes every 30 minutes.

## Next steps

- [Core Concepts](./atscript-primer): the words that these docs use.
- <a id="_5b-moost-server"></a>[Add a Moost Server](./moost-quick-start): the same page behind a server of your own.
- [Generating Models](./generating-models#enrich-the-generated-types): your own labels, column widths and rules.
- [Charts, KPI Tiles and Totals](./analytics): a sales page over the orders of this service.
- [Choose Your Path](./choose-your-path): a page alone, or a server of your own between the page and the service.
- [Reaching the service](./browser-client#reaching-the-service): a service with a login, such as SAP® Gateway.
