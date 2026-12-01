---
outline: deep
---

# Why Atscript OData

## Why we built this

We like model-driven UIs. You describe the data once, add annotations, and the screens follow: labels, value helps, checks. SAP Fiori® elements is built on that idea, and so is the model-first approach of the SAP® Cloud Application Programming Model (SAP CAP). It's a good idea.

What kept hurting was everything after it: making one field or one screen work a little differently, laying out screens our own way, getting types for the data, calling the service from plain code, and, for SAP CAP apps, the licence of the runtime underneath. Atscript OData keeps the model, and the screens become plain code you can change.

## What it is

Atscript OData reads the `$metadata` of your OData v2 or v4 service and generates typed [Atscript](https://atscript.dev) models from it. [Atscript UI](https://ui.atscript.dev) renders tables, forms and value helps from those models, as Vue components. The page talks to the service directly, or your own [Moost](https://moost.org) server sits in between. The service itself doesn't change ([Overview](./)).

Three things about Atscript's model you can check for yourself:

- annotations sit on the field they describe ([Enrich the generated types](./generating-models#enrich-the-generated-types));
- a typo in an annotation is a build error, shown in the editor as you type ([Atscript for VS Code](https://atscript.dev/packages/vscode/features));
- the model compiles to the TypeScript types your code imports ([Type Safety](./type-safety)).

## Four pain points in building OData apps {#four-pain-points}

The four from the home page, in more depth.

### Customization

**What hurts.** In SAP Fiori elements, a custom field or column is an app extension: you write it, and its display and behaviour are your app's responsibility ([SAP's docs](https://github.com/SAP-docs/sapui5/blob/main/docs/06_SAP_Fiori_Elements/extension-points-for-forms-on-the-object-page-4e49753.md)). A 2026 SAP Community post adds: "View extensions are custom code that must be maintained whenever the Fiori Elements framework is updated" ([SAP Community](https://community.sap.com/t5/technology-blog-posts-by-members/adding-a-custom-column-in-fiori-elements-list-report-object-page/ba-p/14414702)). To be fair, SAP has extension points for custom columns, sections, fields and actions in v2 and v4.

The look follows the same pattern. SAP's UI Theme Designer takes your colours and logo ([tutorial](https://developers.sap.com/tutorials/create-custom-theme.html)). Past that, it's custom CSS on UI5's own styles, and SAP warns: "the deeper such adaptations are, the more likely is it that they break with future SAPUI5 updates" ([CSS Styling Issues](https://ui5.sap.com/#/topic/9d87f925dfbb4e99b9e2963693aa00ef)). In the launchpad, where one UI5 version serves every app and the controls' CSS can change, SAP advises against overriding UI5's styles at all ([Walkthrough, step 14](https://ui5.sap.com/#/topic/723f4b2334e344c08269159797f6f796)).

**What we do instead.** Customization is a first-class citizen. One annotation names your component for a form field (`@ui.form.component`) or a table cell (`@ui.table.component`); the rest stays generated:

```atscript
annotate Coffee {
    @ui.form.component 'tags'
    notes
}
```

In the demo: four custom fields on [Coffee 17](https://browser.demo.odata.atscript.dev/coffees/17), one on the items of [order 1091](https://browser.demo.odata.atscript.dev/orders/1091), and two custom cells in the [Coffees](https://browser.demo.odata.atscript.dev/coffees) table ([how](/demo/browser#custom-form-fields)).

The look is yours too: the demo's brand is a palette, fonts, a few images and a handful of shortcut overrides ([Your own look](/demo/browser#your-own-look), [Atscript UI styling](https://ui.atscript.dev/styling/)).

**What we don't do.** No floorplans and no draft editing: Atscript UI gives you tables, forms and pickers, and you compose the screens. We don't ship the SAP Fiori look ([when SAP's tools fit better](#when-sap-tools-fit-better)).

### Own layout

**What hurts.** We've lived this more than once. An app starts in SAP Fiori elements, because that's quick, and goes live. Then real users bring real requirements, the template stops fitting, and the app gets rewritten as a freestyle app. Someone on SAP Community describes the same path ([a comment, 2025](https://community.sap.com/t5/enterprise-resource-planning-blog-posts-by-members/sap-fiori-elements-vs-freestyle-apps-when-to-use-what/ba-p/14100734)):

> "Consider a simple development going live as a Fiori Elements app, but new requirements turn out to be so complex that freestyle seems to be unavoidable. Developers have to re-write already tested and working parts, and management is frustrated."

In our experience, SAP Fiori elements works well for standard apps and for demos; with real users in a real business domain, we kept ending up rewriting. To be fair, SAP's Fiori elements team replied in the same thread that in v4 "there are options for developer efficiency AND flexibility": the flexible programming model lets you build custom pages from SAP's annotation-driven building blocks ([SAP's explorer](https://ui5.sap.com/test-resources/sap/fe/core/fpmExplorer/index.html)).

After a rewrite, SAP's smart controls (`sap.ui.comp`, OData v2 only) and the v4 building blocks still read value helps, texts and labels from the annotations (SAP's docs: [smart field](https://github.com/SAP-docs/sapui5/blob/main/docs/03_Get-Started/step-2-smart-field-with-value-help-3361e27.md), [sap.ui.comp](https://github.com/SAP-docs/sapui5/blob/main/docs/10_More_About_Controls/sap-ui-comp-0cbbeba.md), [building blocks](https://github.com/SAP-docs/sapui5/blob/main/docs/06_SAP_Fiori_Elements/building-blocks-24c1304.md)). With plain UI5 controls, or with React or Vue, you wire them up yourself.

**What we do instead.** Lay out screens your way from day one, in Vue, so there's no rewrite when requirements grow. Atscript UI's tables, forms and pickers still take value helps, texts, labels, fixed values, hidden fields, lengths, read-only fields, units and defaults from the generated model ([what the annotations become](./generating-models#what-is-generated)). [Order 1091](https://browser.demo.odata.atscript.dev/orders/1091) is a page of the app's own: pick a café, and the ship-to city follows from the service's value list.

**What we don't do.** The layout annotations aren't read: `UI.LineItem`, `UI.SelectionFields`, `UI.Facets` and `UI.FieldGroup` (except their action records), and `Common.FieldControl` isn't applied. Your screens decide the layout.

### Type safety

**What hurts.** You _can_ generate types for an OData service. Andreas Kunz (SAP) shows how with odata2ts ([SAP Community, 13 Apr 2023](https://community.sap.com/t5/technology-blog-posts-by-sap/ui5-and-typescript-how-to-generate-types-for-odata-services/ba-p/13569987)), SAP CAP has [cds-typer](https://cap.cloud.sap/docs/tools/cds-typer), and the SAP Cloud SDK [generates typed clients](https://sap.github.io/cloud-sdk/docs/js/features/odata/generate-client). But in a UI5 app, binding paths and filter fields are strings, so a misspelled field shows up only when the app runs.

**What we do instead.** Every entity set becomes a TypeScript type, regenerated from the _saved_ `$metadata` on each build. Filters, values and operations are typed, so the compiler catches a misspelled field, or a number where the service wants a decimal string ([Type Safety](./type-safety)).

**What we don't do.** Types reach where you write code, not further. Atscript UI components take a URL, and a filter on a host-computed column fails only at runtime ([what isn't checked](./type-safety#limitations)).

### OData Client

**What hurts.** With UI5's OData v4 model, a call that isn't bound to a control takes extra steps. A Stack Overflow question (2 Dec 2021):

> "How should I submit OData requests that should not necessarily be bound to the UI?" ([Stack Overflow](https://stackoverflow.com/questions/70204048))

The v2 model has `read` and `callFunction`. On a server, you need a separate client, such as the SAP Cloud SDK's generated one.

**What we do instead.** One set of types for your screens and your code. In the browser: `odata.client(type).query(…)`, `odata.call(handle, …)`. On Node, in a Moost server, a script or a job: `space.getTable(Type).findMany(…)`, `space.callOperation(…)` ([From scripts and jobs](./server#from-scripts-and-jobs)). And the plumbing, as UI5's own models do it:

- the CSRF token is fetched before the first write and reused;
- the row's ETag goes out as `If-Match`, so a save over someone else's change is refused;
- the service's messages are mapped to the fields they name;
- the browser client groups the calls made together into one `$batch`.

See [Writes](./writes#version-tokens), [Batching](./browser-client#batching) and [Messages by field](./errors#messages-by-field).

**What we don't do.** The server doesn't auto-batch: only a call with several rows goes out as a `$batch`. No JSON `$batch` ([Limitations](./limitations)).

## Three paths

Start small, and go further when you need to:

1. **Browser app.** Each user's own login. It runs in your SAP ABAP® system as a BSP app, or behind a reverse proxy. No drafts yet.
2. **Moost server.** Your own users and rules, actions on all matching rows, scripts and jobs. SAP's checks and change logs see one technical user.
3. **Open stack.** For services your team owns, such as SAP CAP apps: one group of related sets at a time, to PostgreSQL, MySQL, SQLite or MongoDB. It needs the Moost server of path 2.

[Choose Your Path](./choose-your-path) compares them.

## The licences, plainly

- **Ours:** MIT for every package: Atscript, Atscript DB, Atscript UI, Moost, vunor and the OData packages ([source on GitHub](https://github.com/moostjs/atscript-odata)).
- **SAP CAP's:** since v9 (May 2025), its components that aren't open source ship under the SAP Developer License 3.2 CAP. SAP presents it as clearer rules: productive use is allowed and supported on BTP or another platform licensed from SAP; elsewhere, it's for testing ([SAP's licence page](https://cap.cloud.sap/docs/resources/cap-license), [Migrating from SAP CAP](/from-cap/#the-license)). For some developers, that platform rule was a reason to leave:

  > "I lost interest on cap due to the last license changes" ([a comment on GitHub, 2025](https://github.com/cap-js/cds-dbs/issues/400#issuecomment-3480072411))

- **Your SAP system's:** nothing changes for your SAP S/4HANA® or SAP® Gateway licensing. A Moost server that calls the service as one technical user is a choice of architecture, not a licence saving, and SAP's checks and change logs then see that user.

This is not legal advice. Read the licences for your own setup.

## When SAP's own tools fit better {#when-sap-tools-fit-better}

Stay with SAP's tools when:

- **Your app fits the standard floorplans.** Fiori elements "generates a polished, standards-compliant UI in minutes" ([SAP Community, 2026](https://community.sap.com/t5/frontend-ui5-sap-fiori-blog-posts/use-fiori-elements-apps-as-views-in-sapui5/ba-p/14412125)), and an app expressed almost entirely through annotations "survives an S/4HANA upgrade with minimal rework" ([Rakesh Narayan](https://rakeshnarayan.com/articles/fiori-elements-vs-freestyle-sapui5-the-clean-core-trade-off/)).
- **You need draft editing.** We refuse writes to draft-enabled sets ([Limitations](./limitations)).
- **The app must live inside the SAP Fiori launchpad.** A URL tile or a direct link opens ours, outside the shell, without intent-based navigation and the user's launchpad settings ([Open it](./deploy-bsp#open-it)).
- **Key users adapt the app themselves.** SAP's apps take key-user changes and saved views without code ([SAPUI5 flexibility](https://github.com/SAP-docs/sapui5/blob/main/docs/04_Essentials/sapui5-flexibility-adapting-uis-made-easy-a8e55aa.md)).
- **You need vendor support** and long-term maintenance for the UI.
- **Your users expect the SAP look,** or you need what comes with it: "Navigation, responsiveness, accessibility, and behavior come built in." ([Software Unplugged](https://softwareunplugged.com/blog/sap-fiori-elements-explained-when-it-makes-sense-and-when-freestyle-fiori-is-the-better-choice))
- **You want the SAP look in Vue or React:** SAP's open-source [UI5 Web Components](https://ui5.github.io/webcomponents/) bring it.
- **Your team knows UI5 well,** and the app fits what UI5 does well.

## What it builds on

- [Atscript](https://atscript.dev): types, metadata and validation from one `.as` file.
- [Atscript DB](https://db.atscript.dev): tables on PostgreSQL, MySQL, SQLite or MongoDB, with schema sync and REST. Atscript OData is one of its adapters.
- [Atscript UI](https://ui.atscript.dev): forms, smart tables and value helps from the model, in Vue.
- [Moost](https://moost.org): a decorator-based Node.js framework, for your server and its controllers.

## Where it stands today

- **It's a preview.** The OData packages are 0.0.x, and their APIs may still change between releases.
- **No drafts, no floorplans,** and it doesn't run inside the launchpad shell.
- **No benchmarks.** We haven't measured speed against UI5, so we make no claims about it.
- **The live demo runs on a mock server,** SAP's open-source [`@sap-ux/fe-mockserver-core`](https://www.npmjs.com/package/@sap-ux/fe-mockserver-core), not on a real SAP system ([The service](/demo/#the-service)).

[Limitations](./limitations) has the full list. If something you need is missing, tell us in an [issue](https://github.com/moostjs/atscript-odata/issues).
