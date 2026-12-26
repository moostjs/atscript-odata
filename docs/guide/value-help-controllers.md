---
outline: deep
---

# Value-help Controllers

A value help on a Moost server needs a controller for the list it reads. `valueHelpControllers` declares these controllers for you, so you don't write one per country list.

```ts
import { ArbacResource } from "@aooth/arbac-moost";
import { TableController } from "@atscript/moost-db";
import {
  ODataReadableController,
  ODataTableController,
  valueHelpControllers,
} from "@atscript/moost-odata";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { Inherit } from "moost";

@TableController(sales.Order, "api/sales/OrderSet")
export class OrderSetController extends ODataTableController<typeof sales.Order> {}

@Inherit() // required: Moost passes routes down only through classes marked @Inherit()
@ArbacResource("sales.valueHelp") // your guard: one grant for every value-help route
export class SalesValueHelp<T extends TAtscriptAnnotatedType> extends ODataReadableController<T> {}

await space.connect();

const own = [OrderSetController];
app.registerControllers(
  ...own,
  ...valueHelpControllers(space, { prefix: "api/vh", base: SalesValueHelp, own }),
);
await app.init();
```

Call it after `await space.connect()` and before `app.init()`, and register what it returns next to your own controllers.

| Option   | Meaning                                                                                                                           |
| -------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `prefix` | The route prefix of every value-help route                                                                                        |
| `base`   | The class each controller extends: `ODataReadableController` (default), or a subclass of your own, each class marked `@Inherit()` |
| `own`    | Your own controller classes: serve the value-help targets of their types, and never a set they serve already                      |

::: tip See it live
The Origin and Process dropdowns and the Region picker of [coffee 17](https://moost.demo.odata.atscript.dev/coffees/17) in the Moost server app read code lists that `valueHelpControllers` serves. Code: [`src/server/main.ts`](https://github.com/moostjs/atscript-odata-demo-moost/blob/main/src/server/main.ts).
:::

## When a picker shows {#value-help-targets}

**A value help appears when its target entity set has a controller.** A set nobody serves gives the field no picker, and nothing warns.

Atscript UI finds the target of a foreign key or of a [`@ui.valueHelp`](./annotations#ui-valuehelp) through the [`db.http.path`](./annotations#db-http-path) of the target type, the URL its picker reads. Moost DB sets it at start to the URL of the controller that serves the type, provided exactly one does, at a path without parameters. Of several controllers for one type, mark one `canonical: true`.

## Which sets get one {#which-sets}

- **Without `own`**: every set of the service's [value-help services](./value-helps#value-help-services) (OData v4 `Common.ValueListReferences`, as RAP services of SAP S/4HANA® serve value helps). A value list over a set of the service itself is not served.
- **With `own`**: every `@ui.valueHelp` target of the types your controllers serve, in the service or in a value-help service, except the sets one of your controllers serves. This is the way for an OData v2 service, whose value lists are sets of the service itself.

| Target                        | Route                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| a set of the service          | `<prefix>/<service>/<EntitySet>`: `/api/vh/sales/CustomerSet`                                                             |
| a set of a value-help service | `<prefix>/<service>/<value-help service>/<EntitySet>`: `/api/vh/sales/srvd_f4/sap/zdemo_country_vh/0001/ZDEMO_COUNTRY_VH` |

You never write these URLs: `/meta` carries them to Atscript UI, the application's `globalPrefix` included. The controllers are read-only: a write answers `404`, and `$with` and relational filters are refused with `400` `INVALID_QUERY`.

## Who may read them

- **The service sees the technical user.** Every read is made with the space's `init`, never as the end user. A view the service restricts per user answers what the technical user may read.
- **Your guards are the only check per user**: the guards and hooks of `base`, and the application's global interceptors. An application with neither opens these routes to anyone who reaches the server, with every row and field the technical user may read in each served set.
- **A set whose rows belong to an owner** ([`@db.table.ownedBy`](./own-rules#row-owner)) is served when `base` has a `rowOwner()`; without one the app does not start. The one base serves every list, so let it name the field: `return { SalesOrg: currentSalesOrg() }`.
- **Aooth**: a global `arbacAuthorizeInterceptor` checks the resource and the action. The resource is the base's `@ArbacResource`, else the generated class name, which can repeat across services: set it on the base. ARBAC row and field scopes do not apply, as for every controller that extends the OData bases; rules per set go into the base's hooks (`transformFilter`, reading `this.boundType`).

## Declare one by hand {#declaring-one-by-hand}

For a path or hooks of its own, declare the controller yourself and pass it in `own`; the helper then leaves its set alone:

```ts
@ReadableController(sales.CountryVH, "api/sales/vh/CountryVH")
export class CountryVHController extends ODataReadableController<typeof sales.CountryVH> {}
```

You also need one for the target of a foreign key ([`@db.rel.FK`](./annotations#db-rel-fk)) and for an `annotate … as` copy that a `@ui.valueHelp` points to: the helper serves only the direct `@ui.valueHelp` targets among the live types of the space.

## What goes wrong {#limits}

- **Pass every controller of the space in `own`.** One left out, over a set the helper serves too, gives that set two routes: Moost DB warns, publishes no path, and the picker is gone.
- **Sets are fixed at start.** A new list needs a restart. A value-help document the service refuses or does not have at start (`401`, `403`, `404`) leaves its fields without a value help; one that fails because the service is busy is read once more, then taken as saved. The [drift report](./live-metadata#drift-report) names both.
- **A set whose route would hold a character outside `[A-Za-z0-9_.~-]`** gets no route, with a warning on the console.

`valueHelpControllers` throws when:

- the space is not connected yet, or was made from a `service` of your own, which has no types;
- `base` is not an `ODataReadableController`, or a class between the two has no `@Inherit()`; the message names the class;
- a route is made twice: by a second call with the same `prefix` and another base, or by two value-help services whose references differ only by `.` or `..` segments.

Bases are compared by class name, so that a dev server can reload the app. If a function of yours makes the bases, give each a name of its own.

::: warning Refuse duplicate paths
Create the HTTP adapter with `new MoostHttp({ router: { disableDuplicatePath: true } })`. Otherwise the router keeps both handlers of a path, and the second one answers a request that the guard of the first one refused. Two spaces of the same service name and prefix make such duplicates, and the helper cannot see them: give each space a name of its own.
:::

## Next steps

- [Value Helps](./value-helps): what the pickers show and fill.
- [`valueHelpControllers`](/api/moost-odata#valuehelpcontrollers) in the API reference.
