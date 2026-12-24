---
outline: deep
---

# Moost Server App

The page talks only to its own [Moost](/guide/atscript-primer#moost) server, in Atscript DB's REST protocol, which Atscript UI speaks. The server talks OData v4 to the service, as one technical user. Your rules and hooks sit on the server, and no OData code ships to the browser. Page and server are one Vite project.

[Open the app](https://moost.demo.odata.atscript.dev/) · [Source: atscript-odata-demo-moost](https://github.com/moostjs/atscript-odata-demo-moost)

## Run the Moost server app {#run-it}

```bash
git clone https://github.com/moostjs/atscript-odata-demo-moost
cd atscript-odata-demo-moost
pnpm install
pnpm dev
```

Vite serves the page and runs the Moost server in the same process, under `/api`. The server uses the public service at `demo.odata.atscript.dev`, so there is nothing to set. For your own service, put its URL and the server's credentials in `.env.local`:

```bash
ODATA_URL=https://your-host/odata/v4/your-service
ODATA_USER=
ODATA_PASSWORD=
```

Its types must be regenerated and its controllers declared too: see [On your own service](#on-your-own-service).

## The repo layout {#the-layout}

```text
atscript.config.ts        plugins; the service and its controllers
vite.config.ts            Vite, with Moost's plugin
uno.config.ts             the theme: the palette, the app's shortcuts and its overrides of Atscript UI's
public/brand/             the wordmark and the brand's images
public/fonts/             the two fonts, self-hosted
src/
  generated/              GENERATED: $metadata, types, controller bases
  model/roastery.ui.as    YOURS: annotate blocks
  model/coffee-row.as     YOURS: the Sold column, a view of Coffees
  server/space.ts         YOURS: the service as a DB space
  server/controllers.ts   YOURS: a controller per entity set
  server/users.ts         YOURS: the two sample users
  server/rules.ts         YOURS: what each may see and do
  server/limits.ts        YOURS: request and write limits per visitor
  server/logger.ts        YOURS: one line per warning or error
  server/main.ts          YOURS: connect, register, start
  ui/api.ts               YOURS: the page's clients and calls
  ui/                     YOURS: the screens
  ui/components/forms/    YOURS: the custom form fields
  ui/styles/app.css       YOURS: layout and type, the fonts' @font-face
```

Never edit `src/generated/`: `pnpm generate` and the build write it. The server is `src/server/`, the page `src/ui/`; both read the generated types.

## From `$metadata` to types and controllers

`pnpm generate` saves the `$metadata` as in the [browser app](./browser#from-metadata-to-types), and the build turns it into [`.as` types](/guide/atscript-primer#atscript). Here the service in [`atscript.config.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/atscript.config.ts) also asks for controllers:

```ts
{
  name: "roastery",
  metadata: "generated/roastery.xml",
  controllers: {
    writable: ["Coffees", "Cafes", "Orders", "OrderItems"],
  },
},
```

So the build also writes [`roastery.controllers.gen.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/generated/roastery.controllers.gen.ts): `CoffeesBase` and `OrdersBase` with the bound actions as db actions, and `RoasteryOperationsBase` with the unbound operations as routes. See [The controllers module](/guide/operations#the-controllers-module).

## The space

[`src/server/space.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/server/space.ts) makes the service an Atscript DB [space](/guide/atscript-primer#moost), each entity set a table:

```ts
export const space = createODataSpace({
  baseUrl: ODATA_URL ?? "https://demo.odata.atscript.dev/…",
  model,
  types: roastery,
  init: ODATA_USER ? basicAuth({ … }) : undefined,
});
provideDbSpace(space, "roastery"); // the types' @db.space
```

With `ODATA_USER` set, the server calls the service with basic auth, as `ODATA_USER` with `ODATA_PASSWORD`: the service sees that one user, never the people using the page. `"roastery"` is the [`@db.space`](/guide/annotations#db-space) the generated types carry, so a controller of a generated type finds its table in this space. See [The space](/guide/server#the-space) and [Credentials and Sessions](/guide/credentials-sessions).

An order's café is set only when the order is placed, as in the [browser app](./browser#from-metadata-to-types): the order's page shows it read-only and never sends it, and the space would drop it from an update anyway, since `unwritable` defaults to `"strip"`. See [What the service maintains](/guide/writes#what-the-service-maintains-is-not-sent).

## The controllers

[`src/server/controllers.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/server/controllers.ts) declares a controller per entity set the page writes. Coffees and Orders extend their generated bases, Cafés and OrderItems `ODataTableController`, and the unbound operations get one of their own. `forUser()` adds the rules of the [two sample users](#sample-users) to a base:

```ts
@TableController(roastery.Order, "api/roastery/Orders")
export class OrdersController extends forUser(OrdersBase, { rows: inCountry }) {}

@Inherit()
@Controller("api/roastery/ops")
export class OperationsController extends RoasteryOperationsBase {
  @Inherit()
  override op_receiveBeans(params: roastery.receiveBeansParams) {
    managersOnly();
    return super.op_receiveBeans(params);
  }
}
```

- `@TableController(type, path)` is Moost DB's decorator: it serves the table of that type at the path, for reads and writes. `OrdersBase` adds the service's bound actions.
- `@Controller(path)` is Moost's own decorator for a plain set of routes: here a POST route per unbound operation.
- `@Inherit()` lets a class take over the routes of the base it extends, and an overridden method the route of the base's; without it, they are not bound. See [Moost: subclassing](https://moost.org/moost/subclassing#controller-inheritance).

The code lists the forms and filters pick from get read-only controllers from `valueHelpControllers`, in `main.ts`: a value help appears only when its target has a controller. See [Moost Server](/guide/server) and [Value-help controllers](/guide/server#value-help-controllers).

## A column the server adds

Sold is not in the service: it is the kilograms of the coffee in the orders that were not cancelled. [`src/model/coffee-row.as`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/model/coffee-row.as) declares it on a view of Coffees, the same file as in the [browser app](./browser#a-column-the-page-adds):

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
- [`@db.view.writable`](/guide/annotations#db-view-writable): `CoffeeRow` is the read model of Coffees. The controller reads through it and writes to the entity set, which is why it `extends Coffee`.
- [`@db.space 'roastery'`](/guide/annotations#db-space): binds the view to the space, since interface annotations do not travel through `extends`.
- [`@db.compute.host 'ID'`](/guide/annotations#db-compute-host): Sold is not in the service, so the controller fills it after each read.
- [`@db.unit 'kg'`](/guide/annotations#db-unit), [`@meta.label`](/guide/annotations#meta-label) and [`@ui.table.width`](/guide/annotations#ui-table-width): the column is headed Sold, shows kg after the number and starts 11 characters wide.

The Coffees controller binds the view, extends the generated `CoffeesBase` (with the [users' rules](#sample-users)), and fills Sold in [`computeHost`](https://db.atscript.dev/http/customization#computehost), the method Moost DB calls after each read of a view with host-computed fields. It makes one `aggregate()` on OrderItems per page of rows:

```ts
import { TableController, type TDbComputeHostContext } from "@atscript/moost-db";
import { CoffeeRow } from "../model/coffee-row.as";

/** Coffees as the page reads them (CoffeeRow): reads through the view, writes to the Coffees entity set.
 *  https://odata.atscript.dev/guide/server#computed-columns */
@TableController(CoffeeRow, "api/roastery/CoffeeRows")
export class CoffeesController extends forUser(CoffeesBase, {
  managers: ["insert", "replace", "update", "remove", "action"],
}) {
  // Sold: one aggregate() on OrderItems per page of rows. The browser app fills it with the same body (src/odata.ts).
  protected override async computeHost(
    rows: Partial<CoffeeRow>[],
    ctx: TDbComputeHostContext<CoffeeRow>,
  ) {
    if (!ctx.fields.has("soldKg") || rows.length === 0) return;
    const sold = await space.getTable(roastery.OrderItem).aggregate({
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
  }
}
```

- The `'ID'` of `@db.compute.host` is its input: the read selects each row's `ID` whenever Sold is asked for, and takes it out again when the page did not select it.
- The filter is Atscript DB's [query syntax](https://db.atscript.dev/http/query-syntax): `$in` matches any of the page's coffees, and `order: { $some: { status_code: { $ne: "X" } } }` reads an item only when its order is not cancelled, a filter by a related row (see [Relations](/guide/relations#filtering-by-a-related-row)).
- The base's actions (Retire, Stock value) still work on the view's rows, which are the entity set's: see [Views and computed columns](/guide/server#computed-columns).
- A filter or sort on Sold is refused `400` `FIELD_HOST_COMPUTED`; the table offers neither, since `/meta`, the description of the table Atscript UI reads, marks it.

## Two sample users {#sample-users}

The menu in the header switches between two users of the same page:

- **Marco, manager** (the default) sees and does everything.
- **Lena, sales Germany** works with the cafés in Germany, the orders that ship there and their items. She creates and edits them, and confirms, ships and cancels the orders. Deleting a café and changing coffees are a manager's job: coffees are read-only for her, without their actions. Sold and the bestsellers count every country's orders for both.

The service knows neither of them, only the server's one technical user. The rules are yours, in [`src/server/rules.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/server/rules.ts): `forUser(Base, { rows, managers })` returns the controller's base with hooks of [Moost DB](https://db.atscript.dev/http/customization) added. `rows` is the filter for what sales works with, `managers` the requests only a manager may make:

- `prepareRequest` refuses Lena what only a manager may do, and `transformFilter` narrows the rows of reads, actions and deletes.
- `validateControls` narrows the related rows of `$with`, and `guardWrite` checks the rows an update changes and the café or order a write names.
- `applyMetaOverlay` makes `/meta` say the same, so Atscript UI shows Lena no button for a manager's job.

There is no sign-in: a cookie names the user, so anyone may be anyone. In a real app, `currentUser()` in [`src/server/users.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/server/users.ts) is where you return the signed-in user, for example with [Aooth's auth guard](https://aooth.moost.org/moost/auth-guard). For the pattern step by step, see [Your own base class](/guide/server#your-own-base-class).

## Server startup {#startup}

[`src/server/main.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/server/main.ts) connects to the service first, trying for 30 seconds, then registers the controllers, then calls `app.init()`, which creates them:

```ts
app.registerControllers(
  ...own,
  OperationsController,
  MeController, // GET /api/me: the current user, for the header
  ...valueHelpControllers(space, { prefix: "api", own }),
);
await app.init();
```

Each visitor has a budget of requests and a smaller one of writes, set in [`src/server/limits.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/server/limits.ts) with [Aooth's rate limits](https://aooth.moost.org/moost/rate-limit). See [Connecting](/guide/server#connecting).

## Pointing the page at the server {#the-page}

[`src/ui/api.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/ui/api.ts) points Atscript UI at the server through its [client factory](https://ui.atscript.dev/api/ui#client-factory), the function that hands Atscript UI a client per URL, and gives the screens typed clients and the operations routes:

```ts
// a plain Atscript DB client per URL, toward the server
setDefaultClientFactory((url, options) => new Client(url, { ...options, fetch: serviceFetch }));

/** An entity set's or a view's URL, from its type's @db.table or @db.view: its controller on the server. */
export const urlOf = (type: TAtscriptAnnotatedType) =>
  `/api/roastery/${type.metadata.get("db.table") ?? type.metadata.get("db.view")}`;

/** An entity set's client, typed by its type. */
export const client = <T extends TAtscriptAnnotatedType>(type: T) =>
  getDefaultClientFactory()<T>(urlOf(type));

/** The unbound operations, POST routes of the server's operations controller. */
export const roasteryOps = operationsClient("/api/roastery/ops", { fetch: serviceFetch });
```

The Overview reads with `client(roastery.Order).aggregate(…)` and calls `roasteryOps.call(ops.bestsellers, { weeks: 12, count: 5 })`; the Receive beans… dialog calls `roasteryOps.call(ops.receiveBeans, params)`. Both are checked against the generated types and handles, as in the browser app, and the page ships no OData code: `operationsClient` comes from `@atscript/moost-odata/client`, which is `fetch` only. The list screens take `urlOf(screen.type)`, and the Coffees screen is a `ListConfig<CoffeeRow>` of `type: CoffeeRow`, so its `soldKg` column is checked too, and its URL is `/api/roastery/CoffeeRows`. That route is the only one for Coffees, so the Overview's stock by origin reads `client(CoffeeRow).aggregate(…)` where the browser app reads `client(roastery.Coffee)`. The screens are otherwise the browser app's. With React the server stays the same, and the page is built like the [browser app in React](./react), over the client factory above. See [From a Moost page](/guide/operations#from-a-moost-page) and [Type Safety](/guide/type-safety).

The forms' custom fields are the browser app's too: the same [`@ui.form.component`](/guide/annotations#ui-form-component) lines in the [`annotate` blocks](/guide/atscript-primer#how-atscript-odata-uses-it) of `src/model/roastery.ui.as`, the components in [`src/ui/components/forms/`](https://github.com/moostjs/atscript-odata-demo-moost/tree/main/src/ui/components/forms), registered in [`RecordForm.vue`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/ui/components/RecordForm.vue), and the Changed pill in `uno.config.ts`. See [Custom form fields](./browser#custom-form-fields).

The look is the browser app's too: the same palette in `uno.config.ts`, the same fonts and images in `public/`, with the fonts declared in [`src/ui/styles/app.css`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/ui/styles/app.css). See [Your own look](./browser#your-own-look).

## What the server adds

- **All matching rows.** On [Orders](https://moost.demo.odata.atscript.dev/orders), select every loaded row: the table offers all orders the filter matches, and the server runs the action on that query.
- **Availability.** Rows an action does not apply to, as the service says, are skipped and not sent.
- **Columns computed with the server's credentials**, such as Sold on [Coffees](https://moost.demo.odata.atscript.dev/coffees). The browser app computes the same column as the signed-in user.

See [What differs from the Moost server](/guide/operations#what-differs-from-the-moost-server) and [Host differences](/guide/limitations#host-differences).

## Run the app on your own service {#on-your-own-service}

1. Put its URL in the `generate` script of `package.json`, and run `pnpm generate`.
2. Set `ODATA_URL` to it, and `ODATA_USER` and `ODATA_PASSWORD` to the server's credentials.
3. List the entity sets the server writes in `writable` of `atscript.config.ts`, and declare their controllers in `src/server/controllers.ts`.
4. Write `annotate` blocks and screens for its types.
