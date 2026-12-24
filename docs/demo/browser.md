---
outline: deep
---

# Browser Client App

The page talks OData v4 to the service itself, with the browser client of Atscript OData. There is no server code of your own: the page and the service share one origin, through Vite's proxy in development and the host's proxy in production. The screens are Atscript UI tables and forms over the generated types. The app is written in Vue; [Browser App in React](./react) shows how the same parts look there.

[Open the app](https://browser.demo.odata.atscript.dev/) · [Source: atscript-odata-demo-browser](https://github.com/moostjs/atscript-odata-demo-browser)

## Run the browser app {#run-it}

```bash
git clone https://github.com/moostjs/atscript-odata-demo-browser
cd atscript-odata-demo-browser
pnpm install
pnpm dev
```

In development, Vite proxies the service path `/odata/v4/roastery` to the public service at `demo.odata.atscript.dev`, so there is nothing to set. For your own service, set `ODATA_URL` in the shell or in `.env.local`:

```bash
ODATA_URL=https://your-host/odata/v4/your-service pnpm dev
```

Its types must be regenerated too: see [On your own service](#on-your-own-service).

## The repo layout {#the-layout}

```text
atscript.config.ts      plugins; the OData service
vite.config.ts          the proxy to ODATA_URL
uno.config.ts           the theme: the palette, the app's shortcuts and its overrides of Atscript UI's
public/brand/           the wordmark and the brand's images
public/fonts/           the two fonts, self-hosted
src/
  generated/            GENERATED: $metadata, types, model
  model/roastery.ui.as  YOURS: annotate blocks
  model/coffee-row.as   YOURS: the Sold column, a view of Coffees
  odata.ts              YOURS: the client factory, and how Sold is computed
  main.ts               YOURS: mounts the app; its first screen waits for the live $metadata
  routes.ts, screens/   YOURS: the screens and their typed configs
  components/, lib/     YOURS: toolbar, form, cells, toasts, the dialog, the guard of unsaved edits
  components/forms/     YOURS: the custom form fields
  styles/app.css        YOURS: layout and type, the fonts' @font-face
```

Never edit `src/generated/`: `pnpm generate` and the build write it. Your changes go into `src/model/`.

## From `$metadata` to types

The `generate` script saves the service's `$metadata`:

```bash
atscript-odata fetch https://demo.odata.atscript.dev/odata/v4/roastery \
  --out src/generated/roastery.xml --language EN
```

The OData plugin in [`atscript.config.ts`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/atscript.config.ts) turns it into types on every build:

```ts
odataPlugin({
  services: [{ name: "roastery", metadata: "generated/roastery.xml" }],
}),
```

`src/generated/` then holds `roastery.xml`, the language it was read in (`roastery.value-helps.json`), `roastery.as` (an [Atscript](/guide/atscript-primer#atscript) interface per entity set and code list, with labels, value helps and texts) and `roastery.model.gen.ts` (the service model and the operation handles). See [Generating Models](/guide/generating-models).

The service sets an order's café only when the order is placed (`Core.Immutable`), so `roastery.as` marks `cafe_ID` [`@db.writable.create`](/guide/annotations#db-writable-create): a [new order](https://browser.demo.odata.atscript.dev/orders/new) lets you pick the café, and an order's page shows it read-only and leaves it out of the save. See [What the service maintains](/guide/writes#what-the-service-maintains-is-not-sent).

## Your UI hints

What the service does not say, the app adds in [`src/model/roastery.ui.as`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/model/roastery.ui.as): column widths, the form grid, hidden fields and the custom cells of fields. They are [`annotate` blocks](/guide/atscript-primer#how-atscript-odata-uses-it): annotations the app adds to the generated types from a file of its own, so a regeneration keeps them. The coffee's ID column, which shows its bag and its name:

```atscript
export annotate Coffee {
    @ui.form.hidden
    @ui.table.type 'text'
    @ui.table.selectWith 'origin_code'
    @ui.table.selectWith 'process_code'
    @ui.table.selectWith 'roastLevel'
    @ui.table.width '28ch'
    @ui.table.fill
    ID
    // …
}
```

- [`@ui.form.hidden`](/guide/annotations#ui-form-hidden): no ID in the coffee's form, since the service numbers new coffees.
- [`@ui.table.type 'text'`](/guide/annotations#ui-table-type): the ID shows as a plain value, not as a formatted number.
- [`@ui.table.selectWith`](/guide/annotations#ui-table-selectwith): each one reads a field along with the ID, even when that field's column is hidden. The bag is drawn from the origin, the process and the roast.
- [`@ui.table.width`](/guide/annotations#ui-table-width) and [`@ui.table.fill`](/guide/annotations#ui-table-fill): the column starts 28 characters wide and takes the spare width of a wide table.

The bag itself is drawn by [`ListScreen.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/screens/ListScreen.vue), in the table's `#cell-ID` slot, where every list shows a record's name as a link to it.

A cell that belongs to a field rather than to a screen is named in the same file. The Roast column shows five dots instead of a number:

```atscript
export annotate Coffee {
    @ui.table.component 'roast'  // a cell of the app's own
    roastLevel
}
```

[`@ui.table.component`](/guide/annotations#ui-table-component) `'roast'` names [`RoastCell.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/components/RoastCell.vue), which `ListScreen.vue` registers by that name and passes to `<AsTableRoot :components>`. An order's status pill, `StatusCell.vue`, works the same way. The cell types its `row` prop by the set's type, `Partial<Coffee>`: partial, since a page may not select every field. `export` lets [`coffee-row.as`](#a-column-the-page-adds) import `Coffee` from this file, hints included, so the Coffees list gets the cell too. See [Enrich the generated types](/guide/generating-models#enrich-the-generated-types) and [Atscript UI: custom cells](https://ui.atscript.dev/tables/custom-cells).

### Custom form fields

Five form fields are drawn by the app's own components: open [Coffee 17](https://browser.demo.odata.atscript.dev/coffees/17), or an item of [order 1096](https://browser.demo.odata.atscript.dev/orders/1096), a new order (the items of a confirmed one are read-only). Each is one line in `roastery.ui.as`, a [`@ui.form.component`](/guide/annotations#ui-form-component) that names the component:

```atscript
export annotate Coffee {
    @ui.form.component 'tags'   // a field of the app's own
    notes
}
```

The components are in [`src/components/forms/`](https://github.com/moostjs/atscript-odata-demo-browser/tree/main/src/components/forms). [`RecordForm.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/components/RecordForm.vue) registers them by those names and passes them to `<AsForm :components>`:

```ts
const components = {
  switch: SwitchField,
  "roast-scale": RoastScale,
  tags: TagsField,
  "cup-score": CupScore,
  quantity: QuantityStepper,
};
```

| Name            | Field                                 | Component             | Shows                                                                                             |
| --------------- | ------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------- |
| `'switch'`      | `Coffee.active`, On sale              | `SwitchField.vue`     | a switch                                                                                          |
| `'roast-scale'` | `Coffee.roastLevel`, Roast            | `RoastScale.vue`      | five steps, light to dark                                                                         |
| `'tags'`        | `Coffee.notes`, Tasting notes         | `TagsField.vue`       | a chip per note; what is saved is still one comma-separated string                                |
| `'cup-score'`   | `Coffee.score`, Cup score             | `CupScore.vue`        | the score and its SCA grade                                                                       |
| `'quantity'`    | `OrderItem.quantityKg`, Quantity (kg) | `QuantityStepper.vue` | a stepper, and the line total at the item's Price per kg, a sibling field read with `useAsData()` |

Each wraps its control in Atscript UI's `AsFieldShell`, so its label, error and change marker are those of every other field. Edited fields carry a Changed pill by their label: [`uno.config.ts`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/uno.config.ts) restyles Atscript UI's [change marker](https://ui.atscript.dev/forms/change-tracking#the-default-marker-and-how-to-restyle-it) by overriding its `as-default-field` shortcut. See [Atscript UI: customization](https://ui.atscript.dev/forms/customization) and [custom components](https://ui.atscript.dev/forms/custom-components).

### Your own look

The app is yours down to its brand: Roastery's look is a palette, two fonts and a few images, plus a handful of shortcut overrides, on the same Atscript UI components. The palette is in [`uno.config.ts`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/uno.config.ts):

```ts
presets: [
  ...asPresetVunor({
    baseRadius: "8px",
    palette: {
      // roast caramel, espresso, taupe; bag kraft, coffee cherry, leaf; crema
      colors: {
        primary: "#a5592a", neutral: "#3a2418", grey: "#76645a",
        secondary: "#c49b68", error: "#c0283a", good: "#3c7d46",
        warn: { color: "#e3a33a", flatness: 0.5 },
      },
      darkest: 0.16, // a deep espresso dark theme
      layersDepth: 0.1, // the page a shade below its panels
      // the surfaces keep the coffee's hue
      layerPalette: { desaturate: 0.5, saturate: { dark: 0.3 } },
    },
  }),
  presetVunorVue(), // the styles of @vunor/vue's components: the toasts
],
```

Vunor derives every surface from it, in light and dark: the app's own shortcuts, and Atscript UI's tables, forms, menus and dialogs. The rest is files:

- **Fonts:** IBM Plex Sans for the UI, which Atscript UI inherits, and Big Shoulders Stencil for titles and figures. Both are self-hosted in `public/fonts/` and declared in [`src/styles/app.css`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/styles/app.css).
- **Images:** [`public/brand/`](https://github.com/moostjs/atscript-odata-demo-browser/tree/main/public/brand) holds the wordmark, the latte cup and the paper of the Overview's banner, the latte art of the About dialog and the bean tile under the page; `public/favicon.svg` is the tab's icon.
- **Espresso bands:** the header, in [`AppHeader.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/components/AppHeader.vue), and the Overview's banner carry vunor's `dark` class, so they are dark in both themes.

Where a built-in style does not suit the brand, `uno.config.ts` overrides that Atscript UI shortcut: one variant key, with `!` to win over the built-in class, or `""` to drop the built-in classes of that key. The dialogs' backdrop is espresso in light and near-black in dark:

```ts
const app = defineShortcuts({
  // and the same for each other dialog's overlay
  "as-confirm-dialog-overlay": { "": "!bg-neutral-dark-0/58 dark:!bg-black/68" },
});
export default defineConfig({
  presets: [...asPresetVunor({ … }), presetVunorVue()],
  // the app's shortcuts last, so they win
  shortcuts: [vunorShortcuts(mergeVunorShortcuts([allShortcuts, app]))],
});
```

The Changed pill above is another: `""` drops the change marker's left rail. See [Atscript UI: styling](https://ui.atscript.dev/styling/), [the palette](https://ui.atscript.dev/styling/theme#brand-palette-swap) and [overriding a built-in shortcut](https://ui.atscript.dev/styling/shortcuts#overriding-a-built-in-as-shortcut).

## Wiring Atscript UI to the OData client {#the-wiring}

[`src/odata.ts`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/odata.ts) makes the OData client factory Atscript UI's source of data:

```ts
import "./model/roastery.ui.as"; // the app's annotate blocks, before the types are used

export const odata = createODataClientFactory({
  services: [{ baseUrl: "/odata/v4/roastery", model, types: roastery, fetch: serviceFetch }],
});
setDefaultClientFactory(odata);
```

A table or form is given `odata.urlOf(roastery.Coffee)`, `/odata/roastery/Coffees`: a name the factory answers, not a URL that is fetched. The calls go to `baseUrl`. In code, `odata.client(roastery.Order)` is the set's client, typed by the type. [`src/main.ts`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/main.ts) mounts the app at once, so the header shows while the live `$metadata` is read, and the router holds the first screen until it is there:

```ts
const connected = odata.connect().catch(() => (service.down = true));
const router = createRouter({ history: createWebHistory(), routes });
router.beforeEach(async () => void (await connected));
createApp(App).use(router).mount("#app");
```

When the service cannot be read, `App.vue` says so instead of showing a screen.

See [Browser Client](/guide/browser-client), [Typed clients](/guide/browser-client#typed-clients) and [Live Metadata](/guide/live-metadata).

## A column the page adds

Sold is not in the service: it is the kilograms of the coffee in the orders that were not cancelled. [`src/model/coffee-row.as`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/model/coffee-row.as) declares it on a view of Coffees, the same file as in the [Moost server app](./moost#a-column-the-server-adds):

```atscript
// Coffees as the screens read them: every field of the service's Coffee, plus Sold, which the service doesn't have:
// the kg of the coffee in the orders that weren't cancelled. The host serving the view fills it after each read: the
// Moost server's controller (computeHost) or the browser's client factory (odata.computeHost). Writes go to Coffees.
// Coffee comes from roastery.ui.as, which exports it with the app's hints, so they apply before CoffeeRow is used.
// https://db.atscript.dev/views/host-computed
import { Coffee } from './roastery.ui'

@db.view 'CoffeeRows'
@db.view.for Coffee
@db.view.writable
@db.space 'roastery'
export interface CoffeeRow extends Coffee {
    @meta.label 'Sold'
    @db.unit 'kg'
    @ui.table.width '11ch'
    @db.compute.host 'ID'
    soldKg?: number.int
}
```

- [`@db.view 'CoffeeRows'`](/guide/annotations#db-view) and [`@db.view.for Coffee`](/guide/annotations#db-view-for): a view named CoffeeRows that reads the Coffees entity set.
- [`@db.view.writable`](/guide/annotations#db-view-writable): reads go through the view and saves go to Coffees, which is why it `extends Coffee`.
- [`@db.space 'roastery'`](/guide/annotations#db-space): the service it belongs to. A view doesn't take it over from the type it extends.
- [`@db.compute.host 'ID'`](/guide/annotations#db-compute-host): Sold is not in the service, so the host fills it after each read, from the row's `ID`.
- [`@db.unit 'kg'`](/guide/annotations#db-unit), [`@meta.label`](/guide/annotations#meta-label) and `@ui.table.width`: the column is headed Sold, shows kg after the number and starts 11 characters wide.

[`src/odata.ts`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/odata.ts) computes it, after `setDefaultClientFactory(odata)`, with one `aggregate()` on OrderItems per page of rows. The body is the [Moost](/guide/atscript-primer#moost) app's `computeHost`; only the handle that reads OrderItems differs:

```ts
import { CoffeeRow } from "./model/coffee-row.as";

// Sold on Coffees (src/model/coffee-row.as), which the service doesn't have: the kg of the coffee in the orders that
// weren't cancelled, one aggregate() on OrderItems per page of rows. The Moost app fills it in its controller.
// https://odata.atscript.dev/guide/browser-client#computed-columns
odata.computeHost(CoffeeRow, async (rows, ctx) => {
  if (!ctx.fields.has("soldKg") || rows.length === 0) return;
  const sold = await odata.client(roastery.OrderItem).aggregate({
    filter: {
      coffee_ID: { $in: rows.map((row) => row.ID!) },
      order: { $some: { status_code: { $ne: "X" } } },
    },
    controls: {
      $groupBy: ["coffee_ID"],
      $select: ["coffee_ID", { $fn: "sum", $field: "quantityKg", $as: "kg" }],
    },
  });
  const kg = new Map(sold.map((group) => [group.coffee_ID, group.kg]));
  for (const row of rows) row.soldKg = kg.get(row.ID!) ?? 0;
});
```

The Coffees screen is given `odata.urlOf(CoffeeRow)`, `/odata/roastery/CoffeeRows`: its table reads the Coffees entity set and fills Sold, and its side sheet shows Sold read-only and saves to Coffees. The aggregate calls go out after each page read, as the signed-in user. See [Views and computed columns](/guide/browser-client#computed-columns).

## Calls made together go out together

The [Overview](https://browser.demo.odata.atscript.dev/) makes three `aggregate()` calls and calls the service's `bestsellers` function at once, so the four leave as one `$batch`: open the network tab to see it. From [`OverviewScreen.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/screens/OverviewScreen.vue):

```ts
const orders = odata.client(roastery.Order);
const overview = Promise.all([
  orders.aggregate({
    controls: { $groupBy: ["status_code", "statusName"], $select: ["status_code", "statusName", { $fn: "count", $field: "*", $as: "orders" }] },
  }),
  orders.aggregate({ … }), // revenue by month
  odata.client(roastery.Coffee).aggregate({ … }), // stock by origin
  odata.call(ops.bestsellers, { params: { weeks: 12, count: 5 } }),
]);
```

Each result is typed: the first call's rows have `status_code`, `statusName` and `orders`, and `bestsellers` answers `roastery.Coffee[]`. See [Batching](/guide/browser-client#batching) and [Aggregation](/guide/aggregation).

## Typed by the generated types

The app passes generated types where it can, so a misspelled field is a compile error. [`src/routes.ts`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/routes.ts) configures each list screen with a `ListConfig<R>`, its field names checked against the rows' type:

```ts
const coffees: ListConfig<CoffeeRow> = {
  path: "/coffees",
  type: CoffeeRow,
  title: "Coffees",
  name: "name",
  columns: [
    "ID",
    "origin_code",
    "process_code",
    "roastLevel",
    "score",
    "price",
    "stockKg",
    "soldKg",
  ],
  filters: ["origin_code", "process_code", "active"],
  // …
};
```

[`ListScreen.vue`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/screens/ListScreen.vue) gets the table's URL from the type, `odata.urlOf(props.screen.type)`: for Coffees, the view's. The form dialog of [`src/lib/dialog.ts`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/lib/dialog.ts) is typed by the form's type: its `submit` gets that type's values. See [Type Safety](/guide/type-safety).

## Operations

The service's bound operations appear with no code: Retire and Stock value in a coffee's row menu, Reprice all in the Coffees toolbar, and Confirm, Ship and Cancel order where an order's status allows them. Several selected rows go out as one `$batch`, each row in a changeset of its own, so a refused row fails alone.

Receive beans… is a row action of the app's own over the unbound action `receiveBeans`, in [`src/routes.ts`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/routes.ts). Its dialog is a form of the generated `receiveBeansParams`, and its submit calls the action by its handle, which checks the parameters:

```ts
openDialog({
  title: `Receive beans · ${row.name}`,
  submitText: "Receive",
  type: roastery.receiveBeansParams,
  data: { coffee: Number(row.ID) },
  async submit(params) {
    toast("good", "Receive beans", (await odata.call(ops.receiveBeans, { params })).message);
  },
});
```

See [Operations in the browser](/guide/operations#in-the-browser) and [Several rows](/guide/operations#several-rows).

## Run the app on your own service {#on-your-own-service}

1. Put its URL in the `generate` script of `package.json`, and run `pnpm generate`.
2. Set `ODATA_URL` to it.
3. In development that is all: Vite's proxy sends the page's `/odata/v4/roastery` to `ODATA_URL`, whatever its path. In production, have your web server do the same, or set `baseUrl` in `src/odata.ts` to the service's own path.
4. Write `annotate` blocks and screens for its types.

The page calls the service on its own origin, with the user's session: see [Reaching the service](/guide/browser-client#reaching-the-service). The [Quick Start](/guide/quick-start) builds the same setup from scratch.
