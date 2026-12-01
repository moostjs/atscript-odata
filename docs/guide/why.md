---
outline: deep
---

# Why Atscript OData

## Why we built this

We like model-driven UIs. You describe the data once, add annotations, and the screens follow: labels, value helps, checks. SAP Fiori® elements is built on that idea, and so is the model-first approach of the SAP Cloud Application Programming Model® (SAP CAP). It's a good idea.

What kept hurting was everything after it: making one screen a little different, making the app look like our company, getting types for the data, and the licence of the runtime underneath. Atscript OData is how we answer that. We keep the model, and the screens become plain code you can change.

Three things about Atscript's model are easy to check:

- annotations sit on the field they describe ([Enrich the generated types](./generating-models#enrich-the-generated-types));
- a typo in an annotation is a build error, shown in the editor as you type ([Atscript for VS Code](https://atscript.dev/packages/vscode/features));
- the model compiles to the TypeScript types your code imports ([Type Safety](./type-safety)).

## What it is

Atscript OData reads the `$metadata` of your OData v2 or v4 service and generates typed [Atscript](https://atscript.dev) models from it. [Atscript UI](https://ui.atscript.dev) renders tables, forms and value helps from those models, as Vue components. The page talks to the service directly, or your own [Moost](https://moost.org) server sits in between. The service itself doesn't change ([Overview](./)).

## Four things that hurt, and what we do instead

### Leaving the happy path

**What hurts.** Template apps are quick while the app fits the template. Step outside it, and the bill comes:

> "Developers have to re-write already tested and working parts, and management is frustrated." ([SAP Community, 2025](https://community.sap.com/t5/enterprise-resource-planning-blog-posts-by-members/sap-fiori-elements-vs-freestyle-apps-when-to-use-what/ba-p/14100734))

SAP says it plainly too: "with SAP Fiori elements, you gain efficiency but give up some flexibility" ([SAP Community, 2021](https://community.sap.com/t5/technology-blog-posts-by-sap/questions-from-sap-teched-2021-session-on-sap-fiori-elements-iis108/ba-p/13508025)). To be fair, SAP has narrowed the gap: its flexible programming model takes your own controls in extension points, though it "is only supported with Fiori Elements v4" ([overview](https://btp.udina.de/development/fe/flexible-programming-model.html)).

**What we do instead.** Screens are built from the model, out of Vue components. When one field has to look or work differently, one annotation names your component for it, and the rest of the form stays generated:

```atscript
annotate Coffee {
    @ui.form.component 'tags'
    notes
}
```

Five fields of [Coffee 17](https://browser.demo.odata.atscript.dev/coffees/17) in the demo work this way ([how](/demo/browser#custom-form-fields)).

**What we don't do.** There are no floorplans and no draft editing. Atscript UI gives you tables, forms and pickers; you put the screens together.

### Your look and your components

**What hurts.**

> "I always found it really difficult to make the dreams of designers work with SAPUI5." ([Hacker News, 2020](https://news.ycombinator.com/item?id=22807700))

Inside the launchpad there's a rule on top: "SAP Fiori launchpad apps should not override styles" (SAP's guidance, quoted on [Stack Overflow](https://stackoverflow.com/questions/61653435)). That keeps apps consistent, and it also keeps them looking like SAP.

**What we do instead.** The screens take your palette and your fonts. Where a built-in style doesn't fit, you override that one style. Our demo is a coffee roaster's back office in the roaster's own brand: a palette, two fonts and a few images on the same components ([Your own look](/demo/browser#your-own-look), [Atscript UI styling](https://ui.atscript.dev/styling/)).

**What we don't do.** We don't ship the SAP Fiori look. If your users expect it, see [when SAP's own tools fit better](#when-sap-tools-fit-better).

### Types and the OData plumbing

**What hurts.** In a 2023 post on typing OData services, SAP's Andreas Kunz pointed to two third-party generators, and noted that they disagree: "Date-related OData types are represented as string in odata2ts, but as Date in cds2types." ([SAP Community](https://community.sap.com/t5/technology-blog-posts-by-sap/ui5-and-typescript-how-to-generate-types-for-odata-services/ba-p/13569987)) Calls outside a screen's bindings are awkward too:

> "How should I submit OData requests that should not necessarily be bound to the UI?" ([Stack Overflow, 2021](https://stackoverflow.com/questions/70204048))

**What we do instead.** Every entity set becomes a TypeScript type, regenerated from `$metadata` on each build. Misspell a field in a filter, or pass a number where the service wants a decimal string, and the compiler stops you. A call outside a screen is a typed function: `odata.client(type).query(…)`, `odata.call(handle, …)` ([Type Safety](./type-safety)). The client does the plumbing: it fetches the CSRF token once and reuses it, sends the ETag as `If-Match` with each write, groups a screen's calls into one `$batch`, and puts the service's messages on the form fields they name ([Writes](./writes), [Batching](./browser-client#batching), [Messages by field](./errors#messages-by-field)). What the generator can't express is listed at the end of the generated file ([the trailer](./generating-models#the-trailer-what-the-types-cannot-express)). Nothing is dropped quietly.

**What we don't do.** Types reach where you write code, not further: Atscript UI components take a URL, and a filter on a host-computed column fails only at runtime ([what isn't checked](./type-safety#limitations)). Some OData features aren't supported yet, such as JSON `$batch`, OData v2 analytical sets and singletons ([Limitations](./limitations)).

### Licensing and lock-in

**What hurts.** The runtime under your app comes with terms you don't control. Since v9, SAP CAP's core packages ship under a new licence, and some developers walked away:

> "I lost interest on cap due to the last license changes" ([GitHub, 2025](https://github.com/cap-js/cds-dbs/issues/400))

The questions aren't new. This one is from 2023:

> "So is it impossible to commercially deploy applications for partners because of this license?" ([SAP Community](https://community.sap.com/t5/technology-q-a/develop-commercial-cap-services-impossible-because-of-approuter-license/qaq-p/12741936))

**What we do instead.** Every package we build on is MIT-licensed and open source: Atscript, Atscript DB, Atscript UI, Moost and the OData packages. Your screens don't depend on SAP's UI stack. For an SAP CAP app your team owns, there's a documented path to move off it ([path 3](./choose-your-path#path-3)).

**What we don't do.** Nothing changes for your SAP S/4HANA® or SAP Gateway® licensing. A Moost server that calls the service as one technical user is a choice of architecture, not a way to save SAP user licences. Your SAP licensing still applies.

## Three paths

You don't have to decide everything on day one. Start small and go further when you need to:

1. **A browser app on your service.** The quickest start. Your Vue app talks OData with each user's own login. You host it inside your SAP system as a BSP app, or behind a reverse proxy.
2. **Your Moost server in front.** Your own users and rules, one technical account toward the service, actions on all matching rows, scripts and jobs.
3. **Move to the open stack.** For services your team owns, such as SAP CAP apps: one group of related collections at a time, to Atscript DB on PostgreSQL, MySQL, SQLite or MongoDB.

[Choose Your Path](./choose-your-path) compares them and says what changes when you switch.

## The licences, plainly

- **Ours:** MIT, every package. See [npm](https://www.npmjs.com/package/@atscript/odata) and the [source on GitHub](https://github.com/moostjs/atscript-odata).
- **SAP CAP's:** since v9, its components that are not published under an open-source licence ship under the SAP Developer License 3.2 CAP. SAP's [licence page](https://cap.cloud.sap/docs/resources/cap-license) states that productive use is allowed for applications "operated on BTP or any other platform licensed from SAP". [Migrating from SAP CAP](/from-cap/#the-license) quotes the rest, including what didn't change.

This is not legal advice. Read the licence for your own setup.

## When SAP's own tools fit better {#when-sap-tools-fit-better}

Stay with SAP's tools when:

- **Your app fits the standard floorplans.** Fiori elements "generates a polished, standards-compliant UI in minutes" ([SAP Community, 2026](https://community.sap.com/t5/frontend-ui5-sap-fiori-blog-posts/use-fiori-elements-apps-as-views-in-sapui5/ba-p/14412125)), and an app expressed through annotations "survives an S/4HANA upgrade with minimal rework" ([Rakesh Narayan](https://rakeshnarayan.com/articles/fiori-elements-vs-freestyle-sapui5-the-clean-core-trade-off/)).
- **You need draft editing.** We refuse writes to draft-enabled sets ([Limitations](./limitations)).
- **The app must live inside the SAP Fiori launchpad.** Ours runs outside the launchpad shell; a URL tile or a direct link opens it ([Open it](./deploy-bsp#open-it)).
- **Your users expect the SAP look,** or you need what comes with it: "Navigation, responsiveness, accessibility, and behavior come built in." ([Software Unplugged](https://softwareunplugged.com/blog/sap-fiori-elements-explained-when-it-makes-sense-and-when-freestyle-fiori-is-the-better-choice))
- **Your team knows UI5 well,** and the app fits what UI5 does well.

## What it builds on

All of these are MIT-licensed:

- [Atscript](https://atscript.dev): types, metadata and validation from one `.as` file.
- [Atscript DB](https://db.atscript.dev): tables on PostgreSQL, MySQL, SQLite or MongoDB, with schema sync and REST. Atscript OData is one of its adapters.
- [Atscript UI](https://ui.atscript.dev): forms, smart tables and value helps from the model, in Vue.
- [Moost](https://moost.org): a decorator-based Node.js framework, for your server and its controllers.

## Where it stands today

- **It's a preview.** The packages are 0.0.x, and their APIs may still change between releases.
- **No drafts, no floorplans,** and it doesn't run inside the launchpad shell.
- **No benchmarks.** We haven't measured speed against UI5, so we make no claims about it.
- **The live demo runs on a mock server,** SAP's open-source [`@sap-ux/fe-mockserver-core`](https://www.npmjs.com/package/@sap-ux/fe-mockserver-core), not on a real SAP system ([The service](/demo/#the-service)).

[Limitations](./limitations) has the full list. If something you need is missing, tell us in an [issue](https://github.com/moostjs/atscript-odata/issues).
