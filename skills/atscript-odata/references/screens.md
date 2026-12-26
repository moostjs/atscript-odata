# Screens

Atscript UI renders an entity set's table, filters, pickers and forms from one URL. Components and their options belong to the atscript-ui skills (`atscript-ui-tables`, `atscript-ui-forms`); this page is the OData glue: which URL, which metadata, which form options. The same component serves both hosts.

## Quick start

```vue
<!-- src/EntityScreen.vue: <EntityScreen url="/odata/sales/OrderSet" /> or url="/api/sales/OrderSet" (Moost server) -->
<script setup lang="ts">
import { deserializeServedType, getDefaultClientFactory, type FormDef } from "@atscript/ui";
import { AsForm, createAsFormDef, createDefaultTypes } from "@atscript/vue-form";
import { AsFilters, AsTable, AsTableRoot, createDefaultCellTypes } from "@atscript/vue-table";
import { ref, shallowRef } from "vue";

const props = defineProps<{ url: string }>();
const cellTypes = createDefaultCellTypes();
const formTypes = createDefaultTypes();
const client = getDefaultClientFactory()(props.url);
const form = shallowRef<{ def: FormDef; formData: { value: unknown } }>();
const listVersion = ref(0);

async function openCreate() {
  const meta = await client.meta(); // the served type: value-help targets carry their URLs
  form.value = createAsFormDef(deserializeServedType(meta.type), undefined, {
    metaFields: meta.fields,
    versionColumn: meta.versionColumn, // the __etag token is no form field
    mode: "create",
  });
}

async function create(data: unknown) {
  await client.insert(data as Record<string, unknown>); // errors: errors.md "show on a form"
  form.value = undefined;
  listVersion.value++; // remount the table so it reads the new row
}
</script>

<template>
  <AsTableRoot :key="listVersion" :url="url" :types="cellTypes" :limit="20">
    <AsFilters />
    <AsTable />
  </AsTableRoot>
  <button type="button" @click="openCreate">New</button>
  <AsForm
    v-if="form"
    :def="form.def"
    :form-data="form.formData"
    :types="formTypes"
    @submit="create"
  />
</template>
```

```tsx
// React: src/entity-screen.tsx
import { AsForm, createAsFormDef, createDefaultTypes } from "@atscript/react-form";
import {
  AsFilters,
  AsTable,
  AsTableRoot,
  createDefaultCellTypes,
  useTable,
} from "@atscript/react-table";
import { deserializeServedType, getDefaultClientFactory } from "@atscript/ui";
import { useState } from "react";

const cellTypes = createDefaultCellTypes(); // outside the component: one map for the app
const formTypes = createDefaultTypes();

export function EntityScreen({ url }: { url: string }) {
  const table = useTable({ url, limit: 20 });
  const [client] = useState(() => getDefaultClientFactory()(url));
  const [form, setForm] = useState<ReturnType<typeof createAsFormDef>>();

  async function openCreate() {
    const { type, fields: metaFields, versionColumn } = await client.meta();
    const options = { metaFields, versionColumn, mode: "create" } as const;
    setForm(createAsFormDef(deserializeServedType(type), undefined, options));
  }
  async function create(data: unknown) {
    await client.insert(data as Record<string, unknown>);
    setForm(undefined);
    await table.query(); // reads the new row
  }

  return (
    <>
      <AsTableRoot table={table} types={cellTypes}>
        <AsFilters />
        <AsTable />
      </AsTableRoot>
      <button type="button" onClick={openCreate}>
        New
      </button>
      {form && <AsForm {...form} types={formTypes} onSubmit={create} />}
    </>
  );
}
```

## Vue and React

The factory, the URLs, `client.meta()` and the form options are the same. The code below and in the other references is Vue where it shows a component; in React these differ:

| What                       | Vue 3                                                                                                                                              | React 19                                                                                                                              |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Packages                   | `@atscript/vue-table`, `@atscript/vue-form`                                                                                                        | `@atscript/react-table`, `@atscript/react-form` (0.1.245+)                                                                            |
| Same names in both         | `AsTableRoot`, `AsTable`, `AsWindowTable`, `AsFilters`, `AsRefPicker`, `AsForm`, `createAsFormDef`, `createDefaultTypes`, `createDefaultCellTypes` | the same                                                                                                                              |
| Form props and events      | `:form-data`, `:errors`, `@submit`                                                                                                                 | `formData`, `errors`, `onSubmit`                                                                                                      |
| Fields of the filter bar   | `v-model:filter-fields`                                                                                                                            | `defaultFilterFields`, or `filterFields` + `onFilterFieldsChange`                                                                     |
| Read the rows after a save | another `:key` on `AsTableRoot`                                                                                                                    | `table.query()` of `useTable()`                                                                                                       |
| Form definition            | `createAsFormDef()` in `setup`                                                                                                                     | `useAsFormDef(type, { data, mode, metaFields, versionColumn })`; `createAsFormDef()` only in a handler or effect, its result in state |
| Entry                      | `createApp(App).mount("#app")`                                                                                                                     | `createRoot(document.getElementById("root")!).render(<App />)`                                                                        |
| Vite plugins of the page   | `vue()`, `Components({ resolvers: [AsResolver()] })`                                                                                               | `react()`                                                                                                                             |
| Hash routes (BSP)          | `createWebHashHistory(import.meta.env.BASE_URL)`                                                                                                   | `createHashRouter(routes)`                                                                                                            |

React's rules of rendering (what must stay the same between renders): atscript-ui skill, `react`.

## The URL of an entity set

| Setup                    | URL                                                                                                          | Who answers                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Browser client           | `/odata/<service>/<EntitySet>`                                                                               | `ODataClient` of the factory registered in `main.ts`; calls go to `baseUrl`                    |
| Moost server             | the controller path (`/api/sales/OrderSet`)                                                                  | Atscript UI's default db-client; dev: Vite `server.proxy` `"/api": "http://localhost:3000"`    |
| Your own table           | its Moost DB controller path                                                                                 | browser client: the factory's `fallback` (a db-client `Client`); Moost server: the same app    |
| A view (computed column) | browser: `odata.urlOf(CoffeeRow)` (`/odata/<service>/<view name>`); Moost server: the view's controller path | the view's client / controller: reads the entity set, fills the host fields, writes to the set |

## Edit form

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
const record = await orders.one(id); // by key: carries __etag
// Vue: <AsForm :def="def" :form-data="{ value: record }" :types="formTypes" @submit="save" />
// React: useAsFormDef(type, { data: record, mode: "edit", metaFields, versionColumn }), then <AsForm … onSubmit={save} />

async function save(data: unknown) {
  try {
    await orders.update(data as Record<string, unknown>); // sent with If-Match
  } catch (error) {
    if (error instanceof VersionMismatchError)
      reload(); // changed since it was opened
    else throw error;
  }
}
```

Full pattern with the reload: atscript-ui-tables skill, `edit-form-occ`.

## Rules

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Build forms from `client.meta()` (`deserializeServedType(meta.type)`): the served type carries the URL of every picker target on both hosts. Behind a Moost server the browser's compiled types carry none.                                                                                                                                                                                                                                                        |
| 2   | Pass `versionColumn: meta.versionColumn` in both modes: `__etag` stays out of the fields but goes out with the update ([writes.md](writes.md#version-tokens)).                                                                                                                                                                                                                                                                                                     |
| 3   | Load the record to edit with `one(id)`, never from a `$with` expansion (no token there).                                                                                                                                                                                                                                                                                                                                                                           |
| 4   | Offer New / Edit / Delete only when `meta.crud.insert` / `.update` / `.remove` is set: read-only and navigation-only sets list none (draft sets list their writes: [drafts.md](drafts.md)). Tables hide sorts and filters the service refuses by themselves.                                                                                                                                                                                                       |
| 5   | Create forms show computed fields read-only and do not require them (`@db.default.store`); the key the service assigns comes back as `insertedId`. Pass `mode: "edit"` on an edit form: a create-only property (`@db.writable.create`) is then read-only and never sent, as an update-only one (`@db.writable.update`) is on a create form.                                                                                                                        |
| 6   | Service refusals arrive as `ClientError` entries by field path: map them to the `errors` of `AsForm` ([errors.md](errors.md)).                                                                                                                                                                                                                                                                                                                                     |
| 7   | Large value lists: use `types = { ...createDefaultTypes(), ref: AsRefPicker }` (`AsRefPicker` from `@atscript/vue-table` or `@atscript/react-table`) for a picker dialog with the binding's `@ui.valueHelp.column`s.                                                                                                                                                                                                                                               |
| 8   | Offer grouping only where `meta.aggregateFns` lists functions ([aggregation.md](aggregation.md)).                                                                                                                                                                                                                                                                                                                                                                  |
| 9   | Labels are those of the fetched `$metadata`. Your own labels, order and visibility (`@meta.label`, `@ui.form.*`, `@ui.table.*`) go in `annotate` blocks imported before the first screen ([invariants.md](invariants.md) #3).                                                                                                                                                                                                                                      |
| 10  | Browser client: a `401` means "sign in again" (expired service session or SSO redirect). Moost server: a `401` or login page of the service is the server's own credentials failing and arrives as `502` `STORE_FAILED` ([errors.md](errors.md)); a `401` there comes from your server's own auth.                                                                                                                                                                 |
| 11  | A column the service lacks: point the screen at a `@db.view.writable` view with a `@db.compute.host` field ([browser-client.md](browser-client.md#views-and-computed-columns), [server.md](server.md#views-and-computed-columns)); type its config `ListConfig<CoffeeRow>`. Forms from `meta()` show the host field read-only and save to the entity set; the table offers no sort or filter on it. Browser: get the URL from `odata.urlOf(View)`, never spell it. |

## Mixing in your own tables

- Browser client: every URL outside `/odata/` goes to the factory's `fallback`, by default a db-client `Client` for your own Moost DB backend.
- Moost server: one Moost app serves OData controllers and your own Moost DB controllers side by side.
- Pickers between the two: [value-helps.md](value-helps.md#hand-written-models-next-to-odata-sets).

## Key imports

```ts
// React: @atscript/react-form and @atscript/react-table export the same names
import {
  createFormDef,
  deserializeServedType,
  getDefaultClientFactory,
  type FormDef,
} from "@atscript/ui";
import { AsForm, createAsFormDef, createDefaultTypes } from "@atscript/vue-form";
import {
  AsFilters,
  AsRefPicker,
  AsTable,
  AsTableRoot,
  createDefaultCellTypes,
} from "@atscript/vue-table";
import { ClientError, VersionMismatchError } from "@atscript/db-client";
```

## References

| Domain         | File                                                           | When                                                  |
| -------------- | -------------------------------------------------------------- | ----------------------------------------------------- |
| Browser client | [browser-client.md](browser-client.md)                         | Registering the factory the URLs resolve through      |
| Server         | [server.md](server.md)                                         | Declaring the controllers behind the URLs             |
| Value helps    | [value-helps.md](value-helps.md)                               | What the pickers in the form show and fill            |
| Writes         | [writes.md](writes.md)                                         | What a save sends, refused writes                     |
| Errors         | [errors.md](errors.md)                                         | Putting service messages on the form                  |
| Aggregation    | [aggregation.md](aggregation.md#charts-kpi-tiles-totals-table) | A page with charts, KPI tiles and a table with totals |

## See also

- https://odata.atscript.dev/guide/quick-start · Atscript UI: https://ui.atscript.dev (atscript-ui skills)
