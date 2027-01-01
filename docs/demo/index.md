---
outline: deep
---

# Demo Apps

Three apps over one OData v4 service, the wholesale desk of a coffee roaster. In two of them the page calls the service itself, one written in Vue and one in React; the third has a server of its own in between. Each repo runs on its own.

The two Vue apps have the same screens: Overview, Coffees, Orders with a page per order, and Cafés. The React app has Coffees and Orders. The Moost app also has two sample users with rules of their own, which you switch between in its header.

Keep your OData service as it is, and the app is entirely yours, down to its brand. These three wear Roastery's: a palette, two fonts and a few images on the same Atscript UI components.

![The browser app's Overview: an espresso header with the Roastery wordmark, a banner with a latte, the Atscript logo in its foam, that introduces Atscript OData one slide at a time (here "Typed from $metadata": models, value helps and operations generated from the service, every filter, select and aggregate checked as you type), then the order pipeline, revenue by month and the bestsellers](/img/demo-overview.webp)

| App                   | The page talks to                                     | Links                                                                                                                                              |
| --------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser client, Vue   | the OData service, with the browser client            | [Live app](https://browser.demo.odata.atscript.dev/) · [Source](https://github.com/moostjs/atscript-odata-demo-browser) · [Walkthrough](./browser) |
| Browser client, React | the OData service, with the browser client            | [Live app](https://react.demo.odata.atscript.dev/) · [Source](https://github.com/moostjs/atscript-odata-demo-react) · [Walkthrough](./react)       |
| Moost server, Vue     | its own Moost server, in REST; the server talks OData | [Live app](https://moost.demo.odata.atscript.dev/) · [Source](https://github.com/moostjs/atscript-odata-demo-moost) · [Walkthrough](./moost)       |

In every repo, `src/generated/` holds the `.as` models the tools write from the service's `$metadata` (never edit it), and `src/model/` the app's own [`annotate` blocks](/guide/atscript-primer#how-atscript-odata-uses-it). The client factory of the two browser apps is `src/odata.ts`; the Moost app has its [Moost](/guide/atscript-primer#moost) server in `src/server/` and its page in `src/ui/`.

## Which demo app to read {#which-one-to-read}

Choose by the approach first, as [Choose Your Path](/guide/choose-your-path) describes it; Vue or React is only the framework of the page.

- **Path 1, a browser app:** the app of your framework, [Vue](./browser) or [React](./react). The React walkthrough covers what is React in the app, and links to the Vue one for what both share.
- **Path 2, a Moost server:** the [Moost app](./moost). For a page in React, read the server there and the page in the [React app](./react).

## What the apps show

Unless a row says otherwise, the links open the browser app in Vue. The same paths work in the Moost app, and those of Coffees, Orders and Sales in the React app too. The lists of the React app have no CSV export, and its own form fields are Roast, Cup score and Quantity. Coffee 17 and orders 1091 (confirmed) and 1096 (new) are there after every reset.

| Feature                          | Where                                                                                                                                                                                                       | Guide                                                                      |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| KPI tiles, charts and totals     | [Sales](https://browser.demo.odata.atscript.dev/sales): click a bar, and the whole page follows; the title of the first chart is a menu: revenue, orders or average order; the service adds up every number | [Charts, KPI Tiles and Totals](/guide/analytics)                           |
| Excel export and saved views     | [Sales](https://browser.demo.odata.atscript.dev/sales): **Export** writes the groups with their totals; the menu before the filters has views, and **Save as…** keeps your own in your browser              | [Excel Export and Saved Views](/guide/analytics#export-views)              |
| Grouped reads                    | [Overview](https://browser.demo.odata.atscript.dev/): the pipeline, revenue and stock charts                                                                                                                | [Aggregation](/guide/aggregation)                                          |
| Filters, search and the URL      | [Orders](https://browser.demo.odata.atscript.dev/orders): the filter bar; the URL keeps the filters                                                                                                         | [Atscript UI: filtering](https://ui.atscript.dev/tables/filtering)         |
| Code lists                       | [Orders](https://browser.demo.odata.atscript.dev/orders): the Status filter, a checklist of codes with their texts                                                                                          | [Fixed values](/guide/value-helps#fixed-values)                            |
| A picker narrowed by the form    | [Coffee 17](https://browser.demo.odata.atscript.dev/coffees/17): Region lists only the regions of its Origin                                                                                                | [Narrowing](/guide/value-helps#narrowing-by-the-form-s-values)             |
| A pick fills other fields        | [New order](https://browser.demo.odata.atscript.dev/orders/new): pick a Café, and the Ship-to country and city follow                                                                                       | [Filling other fields](/guide/value-helps#filling-other-fields)            |
| Set on create only               | [Order 1091](https://browser.demo.odata.atscript.dev/orders/1091): its Café is read-only, set when the order was placed; a [new order](https://browser.demo.odata.atscript.dev/orders/new) lets you pick it | [What the service maintains](/guide/maintained-fields)                     |
| Version tokens                   | [Coffee 17](https://browser.demo.odata.atscript.dev/coffees/17) in two tabs: save both                                                                                                                      | [Version tokens](/guide/version-tokens)                                    |
| The service's messages on fields | [Coffee 17](https://browser.demo.odata.atscript.dev/coffees/17): a price below cost                                                                                                                         | [Messages by field](/guide/errors#messages-by-field)                       |
| A 1:n relation                   | [Order 1091](https://browser.demo.odata.atscript.dev/orders/1091): its items                                                                                                                                | [Relations](/guide/relations)                                              |
| Operations on rows               | [Coffees](https://browser.demo.odata.atscript.dev/coffees): Retire, Stock value, Reprice all; [Orders](https://browser.demo.odata.atscript.dev/orders): Confirm, Ship, Cancel order                         | [Actions in Atscript UI](/guide/operations-browser#actions-in-atscript-ui) |
| Several rows at once             | [Orders](https://browser.demo.odata.atscript.dev/orders?status_code='C'): select some confirmed orders, then Ship                                                                                           | [Several rows](/guide/operations-rows)                                     |
| Cells of your own                | [Coffees](https://browser.demo.odata.atscript.dev/coffees): the bag and the roast dots; Orders: the status pill                                                                                             | [Atscript UI: custom cells](https://ui.atscript.dev/tables/custom-cells)   |
| Form fields of your own          | [Coffee 17](https://browser.demo.odata.atscript.dev/coffees/17): On sale, Roast, Tasting notes, Cup score; an item of [order 1096](https://browser.demo.odata.atscript.dev/orders/1096): its Quantity       | [Atscript UI: customization](https://ui.atscript.dev/forms/customization)  |
| Your own look                    | Every screen and dialog: Roastery's palette, fonts and images; see [Your own look](./browser#your-own-look)                                                                                                 | [Atscript UI: styling](https://ui.atscript.dev/styling/)                   |
| Scrolling, columns, CSV          | Any list: scroll the whole set, Columns, Export CSV                                                                                                                                                         | [Atscript UI: pagination](https://ui.atscript.dev/tables/pagination)       |
| Typed calls                      | [Overview](https://browser.demo.odata.atscript.dev/): its reads and the Bestsellers call, checked against the generated types and handles                                                                   | [Type Safety](/guide/type-safety)                                          |
| Users and rules of your own      | The [Moost server app](https://moost.demo.odata.atscript.dev/orders) only: switch to Lena in the header, and Orders lists only those that ship to Germany                                                   | [Two sample users](./moost#sample-users)                                   |

## The demo OData service {#the-service}

The [Roastery service](https://demo.odata.atscript.dev/) is OData v4 at `https://demo.odata.atscript.dev/odata/v4/roastery`, with a public [`$metadata`](https://demo.odata.atscript.dev/odata/v4/roastery/$metadata). Every visitor shares its data, which resets every 30 minutes. It is the open-source mock server [`@sap-ux/fe-mockserver-core`](https://www.npmjs.com/package/@sap-ux/fe-mockserver-core) (Apache-2.0) behind a guard that admits the requests the apps send. Its source is the [atscript-odata-demo-service](https://github.com/moostjs/atscript-odata-demo-service) repo.

Orders and their items are draft-enabled on the service, so every app's order saves go through drafts without the app code knowing ([Draft-enabled Sets](/guide/drafts)). Coffees and cafés have no drafts.

## Run the demo apps locally {#run-them-locally}

Each app runs with `pnpm install` and `pnpm dev` (Node 22.12 or newer, pnpm 10), against the public service. Each walkthrough's **Run it** has the details: [browser](./browser#run-it), [React](./react#run-it), [Moost](./moost#run-it).
