---
outline: deep
---

# What Is Atscript OData

Atscript OData lets you build Vue and React apps on an OData service, version 2 or 4. It reads the `$metadata`, the document in which a service describes its data, and writes TypeScript types from it. [Atscript UI](https://ui.atscript.dev) then draws tables, filters, forms and value helps from these types. Your service stays as it is.

It works with SAP S/4HANA®, SAP® Gateway, the ABAP® RESTful Application Programming Model (RAP) and the SAP® Cloud Application Programming Model (SAP CAP), and with other standard OData services. [Limitations](./limitations) says what it does not support.

::: info Preview release
The packages are a preview (0.0.x): their APIs may still change between releases.
:::

## A table over your service {#the-80-path}

Generate the types once, and tell Atscript UI where the service is:

```ts
// src/odata.ts
import { createODataClientFactory } from "@atscript/odata-client";
import { setDefaultClientFactory } from "@atscript/ui";
import * as sales from "./odata/sales.as"; // generated
import { model } from "./odata/sales.model.gen"; // generated

export const odata = createODataClientFactory({
  services: [{ baseUrl: "/sap/opu/odata/sap/ZDEMO_ORDERS_SRV", model, types: sales }],
});
setDefaultClientFactory(odata);
```

After `await odata.connect()`, this is a table over the orders of the service, with its labels, sorting, filters and value helps:

::: code-group

```vue [Vue]
<AsTableRoot :url="odata.urlOf(sales.Order)" :types="cellTypes">
  <AsTable />
</AsTableRoot>
```

```tsx [React]
<AsTableRoot url={odata.urlOf(sales.Order)} types={cellTypes}>
  <AsTable />
</AsTableRoot>
```

:::

The [Quick Start](./quick-start) builds a page like this from an empty folder.

## Two ways to run it {#two-hosts-one-core}

- **In the browser.** The page talks OData to the service itself, with the login of the user. The page and the service need one origin: inside your SAP system as a BSP application, or behind a reverse proxy. See [Browser Client](./browser-client).
- **On a server of yours.** The page talks to your [Moost](./atscript-primer#moost) server, and the server talks OData to the service, with one technical account. Your own users and rules go there. See [Moost Server](./server).

[Choose Your Path](./choose-your-path) compares the two, and adds a third for services that your team owns.

| Package                  | Runs in       | What it does                                                                        |
| ------------------------ | ------------- | ----------------------------------------------------------------------------------- |
| `@atscript/odata`        | browser, Node | Reads the `$metadata`, generates the types, builds the requests, reads the answers  |
| `@atscript/odata-client` | browser       | The clients that Atscript UI and your code call the service with                    |
| `@atscript/db-odata`     | Node          | Makes each entity set a table of [Atscript DB](https://db.atscript.dev/guide/)      |
| `@atscript/moost-odata`  | Node          | Base classes for the controllers of your Moost server, operations, logins, sessions |

Both ways use the same core, so they send the same requests. Where they differ is in [Host differences](./limitations#host-differences).

## What it does, and what it leaves to others {#what-it-does-and-what-it-leaves-to-others}

Atscript OData does the OData part:

- it generates types from the `$metadata`: entity sets, keys, labels, relations, value helps, texts and version tokens (ETags);
- it reads the `$metadata` again when the app runs, so the app follows the running service;
- it turns queries and writes into OData requests, and the answers into rows;
- it lets an OData v4 service add up the numbers for [charts, KPI tiles and totals](./analytics);
- it takes care of CSRF tokens, ETags, sessions, paging links and error messages.

It draws nothing, and it has no database. The screens come from [Atscript UI](https://ui.atscript.dev/guide/what). A server of yours is a [Moost](https://moost.org/moost/what) app with the REST controllers of [Atscript DB](https://db.atscript.dev/http/). The types are written in [Atscript](https://atscript.dev/packages/typescript/what).

## Next steps

- [Quick Start](./quick-start): from an empty folder to a table and a form in five minutes.
- [Core Concepts](./atscript-primer): the words that these docs use.
- [Why Atscript OData](./why): the problems it solves, and when SAP's own tools fit better.
- [Demo Apps](/demo/): complete apps in Vue and React over a public service.
