---
outline: deep
---

# Generating Models

You save the `$metadata` of your service once, and every build turns it into Atscript types and a model module. The saved file types your code; at runtime the app reads the live `$metadata` and follows it ([Live Metadata](./live-metadata)).

## Save the `$metadata`

Open the service's `$metadata` URL in a browser where you are signed in and save the page. That works behind single sign-on; set the plugin's `language` to the language of that browser session.

Or let the command do it, when the service accepts basic authentication or a header you pass. It also saves the value-help documents of an OData v4 service:

```bash
ODATA_USER=me ODATA_PASSWORD=… npx atscript-odata fetch \
  'https://my-gateway.example.com/sap/opu/odata/sap/ZDEMO_ORDERS_SRV/$metadata' \
  --out src/odata/sales.xml --query sap-client=100 --language EN
```

- **`--language EN`** reads the documents in that language, and the plugin takes it from there. Without it the labels are in the language the service picks.
- **The login** is `ODATA_USER` / `ODATA_PASSWORD` (or `--user` / `--password`). A token goes in `--header "Authorization: Bearer …"`, which wins.
- **`--header "Name: value"`** and **`--query name=value`** can be repeated.
- **`${NAME}` and `${NAME:-default}` in the URL** are filled in from the environment, in any shell: `http://localhost:${PORT:-4004}/odata/v4/catalog`. A variable that is not set and has no default is an error.
- **Value-help documents** (`Common.ValueListReferences`, as RAP services of SAP S/4HANA® serve value helps) go into `src/odata/sales.value-helps/`, with a manifest beside it that the plugin reads by itself. Of several references of a property, the first is read. See [Value Helps](./value-helps#value-help-services).
- **Run it again to refresh**: files whose content did not change are not rewritten, documents of references that are gone are removed.

All flags and exit codes: [API reference](/api/odata-plugin#cli-atscript-odata-fetch). The same as a function: [`fetchODataMetadata`](/api/odata-plugin#fetchodatametadata).

::: tip Commit it, unchanged
Commit the saved `$metadata`, its value-help folder and the manifest with your code: a build then never depends on reaching the service, and a change of the service shows as a diff. Don't reformat the file. The app starts faster when it equals the live document ([Live Metadata](./live-metadata#connecting)).
:::

## Configure the plugin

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
    odataPlugin({
      services: [
        { name: "sales", metadata: "odata/sales.xml", language: "EN" },
        {
          name: "masterData",
          metadata: "odata/master.xml",
          entitySets: ["CustomerSet", "PlantSet"],
          language: "EN",
        },
      ],
    }),
  ],
});
```

- **An `atscript.config.js` must go.** With both files in place, Atscript reads the `.js` one and generates nothing, without an error.
- **`dbPlugin()` and `uiPlugin()` stay in the list**: the generated types use their annotations. If your own `.as` files use functions (`@ui.form.fn.*`, `@ui.table.fn.*`, `@ui.form.validate`), add `uiFnsPlugin()` and install its resolver: see [Install the resolver](https://ui.atscript.dev/forms/dynamic-fields#install-the-resolver).
- **One `odataPlugin()`** holds all services. Atscript reads the config of the first instance only, and a second one warns at the start of a build.

The options you use most, per service:

| Option        | Meaning                                                                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`        | Required. The service's name in your app, written as [`@db.space`](./annotations#db-space). The browser client uses it in URLs. `default`, the space of your own database, is refused |
| `metadata`    | Required. Path of the saved document                                                                                                                                                  |
| `entitySets`  | Generate only these sets and what they reference. A large service makes a large bundle: name the sets that a browser app shows                                                        |
| `language`    | The language of a file you saved from a browser, `EN` for example. See [The language](./live-metadata#the-language)                                                                   |
| `operations`  | `{ exclude: [...] }`: [operations](./operations) to leave out                                                                                                                         |
| `controllers` | Also write the [controllers module](./operations-server#the-controllers-module) of a Moost server                                                                                     |

Paths of the generated files, value-help documents saved by hand, a root outside `rootDir`: [`TODataPluginOptions`](/api/odata-plugin#todatapluginoptions).

## When the files are generated

Every [`asc`](./atscript-primer#atscript) run, every bundler build, watch rebuild and dev server start generates the files, before any `.as` file is read. A file is rewritten only when its content changes. Never edit them.

- **The editor does not generate.** It reads the files the last build left. After replacing a `$metadata` file, run `npx asc -f dts` once, or restart the dev server.
- **After an install**, `"prepare": "asc -f dts"` in `package.json` writes them, before the editor or the type checker needs them. If you commit the generated files instead, commit all of them: the `.as` file, its `.as.d.ts`, `atscript.d.ts`, the model module and the controllers module.
- **What fails the build**: a missing or unreadable metadata file, an unreadable value-help manifest, an unknown name in `entitySets`, `operations.exclude` or `controllers.writable`, `controllers` without the model module. A missing value-help document does not: the field stays without a value help.
- **Read the list at the end of the `.as` file** after the first generation and after every change: it names what the types [cannot express](./what-is-generated#the-trailer-what-the-types-cannot-express).

When the service changed, fetch again. A Moost server's drift report tells you; the browser says nothing.

## Enrich the generated types

Your own labels, checks and UI hints go into [`annotate` blocks](./atscript-primer#how-atscript-odata-uses-it) in a `.as` file of yours, so the next build keeps them:

```atscript
// src/odata/sales-ui.as
import { Order } from './sales'   // the generated file

annotate Order {
    @meta.label 'Ordered on'      // a label of your own
    @ui.form.order 1              // first in the form
    OrderDate                     // the field both apply to

    // your own check: the pattern, its flags, the message
    @expect.pattern '^[^@]+@[^@]+$', '', 'Enter an e-mail address'
    ContactEmail
}
```

- [`@meta.label`](./annotations#meta-label) replaces the service's label, [`@ui.form.order`](./annotations#ui-form-order) puts the field first in the form, and [`@expect.pattern`](./annotations#expect-pattern) checks a text, with a message of your own.
- The block changes `Order` itself, in every table, form and server, and it stays on the live type (see [Your annotate blocks](./live-metadata#your-annotate-blocks)).
- **Import the file once at startup**, before the first table, form or space is created: `import "./odata/sales-ui.as"` in `main.ts`, and in the server's entry.

### Use the type in another `.as` file {#export-the-block}

Export the block, and import `Order` from your file, not from the generated one:

```atscript
// src/odata/sales-ui.as
export annotate Order {
    @meta.label 'Ordered on'
    OrderDate
}

// src/odata/order-row.as, another file of yours
import { Order } from './sales-ui'
```

It is the same `Order`, not a copy. A file that imports it from the generated file could miss your block in its own build, so Atscript warns there ("applies only in builds including this file"). The plugin lists the generated file in Atscript's [`generated` config](https://atscript.dev/packages/typescript/configuration#generated), so its own uses of `Order` give no warning.

### A copy for one screen {#a-copy}

```atscript
export annotate Order as OrderForm {
    @meta.label 'Ordered on'
    OrderDate
}
```

This leaves `Order` as it is. A copy that annotates properties goes into the `copies` of the host's registration or space, so it follows the live `Order`.

More about blocks in Atscript's docs: [annotate blocks](https://atscript.dev/packages/typescript/ad-hoc-annotations), [export rules](https://atscript.dev/packages/typescript/ad-hoc-annotations#export-rules), [enriching generated types](https://atscript.dev/packages/typescript/ad-hoc-annotations#enriching-generated-types).

::: tip See it live
The column widths, form grid and custom cells of [Coffees](https://browser.demo.odata.atscript.dev/coffees) in the browser app are `annotate` blocks. Code: [`src/model/roastery.ui.as`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/model/roastery.ui.as). It exports its `Coffee` block (`export annotate Coffee`), and [`src/model/coffee-row.as`](https://github.com/moostjs/atscript-odata-demo-browser/blob/main/src/model/coffee-row.as) imports `Coffee` from it.
:::

## Next steps

- [What Is Generated](./what-is-generated): which fact of the `$metadata` becomes which annotation, and the Edm types.
- [Live Metadata](./live-metadata): what the app does when the service changes.
- [Without a build step](./browser-client#without-a-build-step): types built in the browser, for tools and prototypes.
- [Atscript build setup](https://atscript.dev/packages/typescript/build-setup): `unplugin-atscript` for Vite and other bundlers.
