---
outline: deep
---

# Why Atscript OData

## Why we built this

We like model-driven UIs: describe the data once, add annotations, and the screens follow. SAP Fiori® elements and the SAP® Cloud Application Programming Model (SAP CAP) are built on that idea, and it's a good one.

What kept hurting was everything after: a field or screen that has to work differently, our own layout, types for the data, calling the service from code, and, for SAP CAP apps, the runtime's license. Atscript OData keeps the model and turns the screens into plain code you can change.

## What Atscript OData is {#what-it-is}

Atscript OData turns the `$metadata` of your OData v2 or v4 service into typed [Atscript](https://atscript.dev) models, and [Atscript UI](https://ui.atscript.dev) renders tables, forms and value helps from them, in Vue or React. The page talks to the service directly or through your own [Moost](https://moost.org) server; the service doesn't change ([Overview](./)).

You can try everything on this page in the [live demo](https://browser.demo.odata.atscript.dev/), a Vue app: a coffee roaster's back office on a public OData v4 service ([about the demo](/demo/)).

New to Atscript and Moost? [Five minutes](./atscript-primer) gets you through both. Three things about Atscript's model you can check for yourself: annotations sit on the field they describe ([how](./generating-models#enrich-the-generated-types)), a typo in one is a build error right in your editor ([VS Code](https://atscript.dev/packages/vscode/features)), and the model compiles to the TypeScript types your code imports ([Type Safety](./type-safety)).

## Four pain points in building OData apps {#four-pain-points}

### Customization

**What hurts.** In SAP Fiori elements, a custom field or column is an app extension: you write it, and its display and behaviour are your app's responsibility ([SAP's docs](https://github.com/SAP-docs/sapui5/blob/main/docs/06_SAP_Fiori_Elements/extension-points-for-forms-on-the-object-page-4e49753.md)). To be fair, SAP has extension points for custom columns, sections, fields and actions in v2 and v4.

The look follows the same pattern. SAP's UI Theme Designer takes your colours and logo ([tutorial](https://developers.sap.com/tutorials/create-custom-theme.html)). Past that, it's custom CSS, and SAP warns: "the deeper such adaptations are, the more likely is it that they break with future SAPUI5 updates" ([CSS Styling Issues](https://ui5.sap.com/#/topic/9d87f925dfbb4e99b9e2963693aa00ef)). In the launchpad, SAP advises against overriding UI5's styles at all ([Walkthrough, step 14](https://ui5.sap.com/#/topic/723f4b2334e344c08269159797f6f796)).

**What we do instead.** Customization is a first-class citizen: one annotation puts your own component on a form field or a table cell, and the rest stays generated.

```atscript
annotate Coffee {
    @ui.form.component 'tags'   // your own component draws it
    notes
}
```

Try it in the live demo on [a coffee's page](https://browser.demo.odata.atscript.dev/coffees/17) and [the coffee list](https://browser.demo.odata.atscript.dev/coffees) ([how](/demo/browser#custom-form-fields)). The demo's coffee brand is just a palette, fonts, a few images and a few style overrides ([how](/demo/browser#your-own-look)).

**What we don't do.** No floorplans, no long-lived drafts, and not the SAP Fiori look: you compose the screens from tables, forms and pickers ([when SAP's tools fit better](#when-sap-tools-fit-better)).

### Own layout

**What hurts.** We've lived this more than once. An app starts in SAP Fiori elements, because that's quick, and goes live. Then real users bring real requirements, the template stops fitting, and the app gets rewritten as a freestyle app. Someone on SAP Community describes the same path ([a comment, 2025](https://community.sap.com/t5/enterprise-resource-planning-blog-posts-by-members/sap-fiori-elements-vs-freestyle-apps-when-to-use-what/ba-p/14100734)):

> "Consider a simple development going live as a Fiori Elements app, but new requirements turn out to be so complex that freestyle seems to be unavoidable. Developers have to re-write already tested and working parts, and management is frustrated."

In our experience, SAP Fiori elements works well for standard apps and for demos; with real users in a real business domain, we kept ending up rewriting. To be fair, SAP's Fiori elements team replied in the same thread that in v4 "there are options for developer efficiency AND flexibility": the flexible programming model builds custom pages from SAP's annotation-driven building blocks ([SAP's explorer](https://ui5.sap.com/test-resources/sap/fe/core/fpmExplorer/index.html)).

After a rewrite, SAP's [smart controls](https://github.com/SAP-docs/sapui5/blob/main/docs/03_Get-Started/step-2-smart-field-with-value-help-3361e27.md) ([v2 only](https://github.com/SAP-docs/sapui5/blob/main/docs/10_More_About_Controls/sap-ui-comp-0cbbeba.md)) and [building blocks](https://github.com/SAP-docs/sapui5/blob/main/docs/06_SAP_Fiori_Elements/building-blocks-24c1304.md) (v4) still read value helps, texts and labels from the annotations; with plain UI5 controls, React or Vue, you wire them up yourself.

**What we do instead.** Lay out your screens in Vue or React from day one, so growing requirements never force a rewrite. Tables, forms and pickers still read value helps, texts and labels from the annotations ([full list](./generating-models#what-is-generated)). Try it in the [live demo](https://browser.demo.odata.atscript.dev/orders/new): on a new order, pick a café, and its country and city fill in from the service's value list.

**What we don't do.** We don't read the layout annotations (`UI.LineItem`, `UI.SelectionFields`, `UI.Facets`, `UI.FieldGroup`, except their action records), and we don't apply a dynamic `Common.FieldControl`. Your screens decide the layout.

### Type safety

**What hurts.** You _can_ generate types: Andreas Kunz (SAP) shows how with odata2ts ([SAP Community, 13 Apr 2023](https://community.sap.com/t5/technology-blog-posts-by-sap/ui5-and-typescript-how-to-generate-types-for-odata-services/ba-p/13569987)), SAP CAP has [cds-typer](https://cap.cloud.sap/docs/tools/cds-typer), and the SAP Cloud SDK [generates typed clients](https://sap.github.io/cloud-sdk/docs/js/features/odata/generate-client). But in a UI5 app, binding paths and filter fields are strings, so a typo shows up only when the app runs.

**What we do instead.** Each entity set becomes a TypeScript type, regenerated from the _saved_ `$metadata` on every build. The compiler catches a misspelled field in a filter, or a number where the service wants a decimal string ([Type Safety](./type-safety)).

**What we don't do.** Types stop where your code stops: Atscript UI components take a URL, and a filter on a host-computed column fails only at runtime ([what isn't checked](./type-safety#limitations)).

### OData Client

**What hurts.** With UI5's OData v4 model, a call outside a binding takes extra steps. A Stack Overflow question (2 Dec 2021):

> "How should I submit OData requests that should not necessarily be bound to the UI?" ([Stack Overflow](https://stackoverflow.com/questions/70204048))

The v2 model has `read` and `callFunction`. On a server, you need a separate client, such as the SAP Cloud SDK's generated one.

**What we do instead.** One set of types for your screens and your code: `odata.client(type)` in the browser, `space.getTable(Type)` in Node, in a Moost server, a script or a job ([how](./server#from-scripts-and-jobs)). CSRF tokens, ETags, the service's messages on their fields and `$batch` are handled for you, as in UI5's models ([Writes](./writes#version-tokens), [Batching](./browser-client#batching), [Messages](./errors#messages-by-field)).

**What we don't do.** The server doesn't auto-batch, and there's no JSON `$batch` ([Limitations](./limitations)).

## Three ways to use Atscript OData {#three-paths}

Start small, and go further when you need to:

1. **Browser app.** Each user's own login, in your SAP ABAP® system as a BSP app or behind a reverse proxy.
2. **Moost server.** Your own users and rules, actions on all matching rows, scripts and jobs. SAP's checks and change logs see one technical user.
3. **Open stack.** For services your team owns, like SAP CAP apps: one group of related sets at a time, to PostgreSQL, MySQL, SQLite or MongoDB. Needs the Moost server.

[Choose Your Path](./choose-your-path) compares them.

## Drafts without a draft feature {#drafts}

Some services take changes only through drafts, as RAP, SAP Gateway's BOPF drafts and SAP CAP's `@odata.draft.enabled` do. Atscript OData runs their draft steps inside one ordinary save, on OData v4 and v2, so your app writes to them like to any other set and never sees a draft ([Draft-enabled Sets](./drafts)).

SAP Fiori elements for OData V4 edits through drafts, so on a service without them (many public SAP APIs have none) its Create and Edit take extra work. An Atscript UI app edits such a service directly, and a draft-enabled one too.

Atscript itself has no draft feature, on purpose:

- **Nothing to remove later.** Your code holds no draft concept, so when the backend moves to Atscript DB, the same insert or update goes straight to the database.
- **Business drafts are app data.** A business that really works with drafts (long forms, shared work in progress, approvals) models them as data of its own, a status field or a requests table, the same way before and after a migration ([how](/from-cap/atscript-db#drafts)).

## Licenses: ours and SAP CAP's {#the-licences-plainly}

- **Ours:** MIT, every package: Atscript, Atscript DB, Atscript UI, Moost, vunor and the OData packages ([GitHub](https://github.com/moostjs/atscript-odata)).
- **SAP CAP's:** since v9 (May 2025), its components that aren't open source ship under the SAP Developer License 3.2 CAP. SAP presents it as clearer rules: productive use is allowed and supported on BTP or another platform licensed from SAP; elsewhere, it's for testing ([SAP's license page](https://cap.cloud.sap/docs/resources/cap-license), [more](/from-cap/#the-license)). For some developers, that was a reason to leave:

  > "I lost interest on cap due to the last license changes" ([a comment on GitHub, 2025](https://github.com/cap-js/cds-dbs/issues/400#issuecomment-3480072411))

- **Your SAP system's:** nothing changes for your SAP S/4HANA® or SAP® Gateway licensing. One technical user is an architecture choice, not a license saving, and SAP's checks and change logs see that user.

This is not legal advice. Read the licenses for your own setup.

## When SAP's own tools fit better {#when-sap-tools-fit-better}

Stay with SAP's tools when:

- **Your app fits the standard floorplans.** An app expressed almost entirely through annotations "survives an S/4HANA upgrade with minimal rework" ([Rakesh Narayan](https://rakeshnarayan.com/articles/fiori-elements-vs-freestyle-sapui5-the-clean-core-trade-off/)).
- **Your users keep drafts open:** editing over several sessions, autosave, coming back later. We save a draft-enabled set in one go and keep no draft open ([Draft-enabled Sets](./drafts)).
- **The app must live in the SAP Fiori launchpad.** Ours opens from a tile or a link, outside the shell, without intent-based navigation or launchpad settings ([Open it](./deploy-bsp#open-it)).
- **Key users adapt the app themselves.** SAP's apps take key-user changes and saved views without code ([SAPUI5 flexibility](https://github.com/SAP-docs/sapui5/blob/main/docs/04_Essentials/sapui5-flexibility-adapting-uis-made-easy-a8e55aa.md)).
- **You need vendor support** and long-term maintenance for the UI.
- **Your users expect the SAP look** and what comes with it: "Navigation, responsiveness, accessibility, and behavior come built in." ([Software Unplugged](https://softwareunplugged.com/blog/sap-fiori-elements-explained-when-it-makes-sense-and-when-freestyle-fiori-is-the-better-choice))
- **You want the SAP look in Vue or React:** SAP's open-source [UI5 Web Components](https://ui5.github.io/webcomponents/) bring it.
- **Your team knows UI5 well** and the app fits it.

## What Atscript OData builds on {#what-it-builds-on}

- [Atscript](https://atscript.dev): types, metadata and validation from one `.as` file.
- [Atscript DB](https://db.atscript.dev): tables on PostgreSQL, MySQL, SQLite or MongoDB; Atscript OData is one of its adapters.
- [Atscript UI](https://ui.atscript.dev): forms, smart tables and value helps from the model, in Vue or React.
- [Moost](https://moost.org): a decorator-based Node.js framework for your server.

## What's missing today {#where-it-stands-today}

- **It's a preview.** The OData packages are 0.0.x; their APIs may still change.
- **No long-lived drafts, no floorplans,** no launchpad shell.
- **Drafts on RAP and on SAP Gateway's BOPF drafts** are built to SAP's documented protocol and SAP's own clients, and tested on SAP's Fiori mock server, not yet on a live system ([how it was tested](./drafts#verification)).
- **No benchmarks** against UI5, so no speed claims.
- **The live demo runs on a mock server,** SAP's open-source [`@sap-ux/fe-mockserver-core`](https://www.npmjs.com/package/@sap-ux/fe-mockserver-core), not a real SAP system ([The service](/demo/#the-service)).

[Limitations](./limitations) has the full list. Missing something? Tell us in an [issue](https://github.com/moostjs/atscript-odata/issues).
