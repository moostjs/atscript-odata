---
outline: deep
---

# Why Atscript OData

We like model-driven UIs: describe the data once, add annotations, and the screens follow. SAP Fiori® elements and the SAP® Cloud Application Programming Model (SAP CAP) are built on that idea, and it's a good one.

What kept hurting was everything after: a field that has to work differently, our own layout, types for the data, calling the service from code. <a id="what-it-is"></a>Atscript OData keeps the model and turns the screens into plain Vue or React code you can change. Your service doesn't change ([What Is Atscript OData](./)). Try it in the [live demo](https://browser.demo.odata.atscript.dev/), a coffee roaster's back office.

## Four pain points in building OData apps {#four-pain-points}

### Customization

In SAP Fiori elements, a custom field or column is an app extension that you write and maintain ([SAP's docs](https://github.com/SAP-docs/sapui5/blob/main/docs/06_SAP_Fiori_Elements/extension-points-for-forms-on-the-object-page-4e49753.md)). For the look there is the UI Theme Designer. Past that, SAP warns about custom CSS: "the deeper such adaptations are, the more likely is it that they break with future SAPUI5 updates" ([CSS Styling Issues](https://ui5.sap.com/#/topic/9d87f925dfbb4e99b9e2963693aa00ef)).

Here, one annotation puts your own component on a form field or a table cell, and the rest stays generated:

```atscript
annotate Coffee {
    @ui.form.component 'tags'   // your own component draws it
    notes
}
```

See it on [a coffee's page](https://browser.demo.odata.atscript.dev/coffees/17) ([how](/demo/browser#custom-form-fields)). The demo's whole brand is a palette, fonts and a few style overrides ([how](/demo/browser#your-own-look)).

### Own layout

An app starts in SAP Fiori elements, because that's quick. Then real users bring real requirements, the template stops fitting, and the app gets rewritten as a freestyle app. We've lived this more than once, and others describe it too ([SAP Community, 2025](https://community.sap.com/t5/enterprise-resource-planning-blog-posts-by-members/sap-fiori-elements-vs-freestyle-apps-when-to-use-what/ba-p/14100734)). To be fair, for OData v4 SAP offers building blocks for custom pages ([SAP's explorer](https://ui5.sap.com/test-resources/sap/fe/core/fpmExplorer/index.html)).

Here you lay out the screens in Vue or React from day one, and the tables, forms and pickers still read value helps, texts and labels from the annotations ([full list](./what-is-generated)). We don't read the layout annotations, such as `UI.LineItem` and `UI.Facets`: your screens decide.

### Type safety

You can generate types for OData today, for example with odata2ts ([SAP Community](https://community.sap.com/t5/technology-blog-posts-by-sap/ui5-and-typescript-how-to-generate-types-for-odata-services/ba-p/13569987)) or the [SAP Cloud SDK](https://sap.github.io/cloud-sdk/docs/js/features/odata/generate-client). But in a UI5 app, binding paths and filter fields are strings, so a typo shows only when the app runs.

Here, the compiler catches a misspelled field in a filter, or a number where the service wants a decimal string. It has limits too ([what isn't checked](./type-safety#limitations)).

### OData Client

With UI5's OData v4 model, a call outside a binding takes extra steps ([a question on Stack Overflow](https://stackoverflow.com/questions/70204048)). On a server, you need a separate client.

Here, one set of types serves your screens and your code: `odata.client(type)` in the browser, `space.getTable(Type)` in a server, a script or a job ([how](./scripts-and-jobs)). CSRF tokens, ETags, `$batch` and the service's messages at their fields are handled for you.

## When SAP's own tools fit better {#when-sap-tools-fit-better}

- **Your app fits the standard floorplans.** We have none: you compose the screens yourself.
- **Your users keep drafts open** over several sessions. <a id="drafts"></a>We save a draft-enabled set in one go and keep no draft open ([Draft-enabled Sets](./drafts)).
- **The app must live in the SAP Fiori launchpad.** Ours opens from a tile or a link, outside the shell ([Open it](./deploy-bsp#open-it)).
- **Key users adapt the app themselves**, without code ([SAPUI5 flexibility](https://github.com/SAP-docs/sapui5/blob/main/docs/04_Essentials/sapui5-flexibility-adapting-uis-made-easy-a8e55aa.md)).
- **You need vendor support** and long-term maintenance for the UI.
- **Your users expect the SAP look.** For that look in Vue or React, there are SAP's open-source [UI5 Web Components](https://ui5.github.io/webcomponents/).
- **Your team knows UI5 well** and the app fits it.

## Licenses {#the-licences-plainly}

- **Ours:** MIT, every package ([GitHub](https://github.com/moostjs/atscript-odata)).
- **SAP CAP's:** since v9, its components that aren't open source ship under the SAP Developer License 3.2 CAP. Productive use is allowed on BTP or another platform licensed from SAP; elsewhere it's for testing ([SAP's license page](https://cap.cloud.sap/docs/resources/cap-license), [more](/from-cap/#the-license)).
- **Your SAP system's:** nothing changes. One technical user is an architecture choice, not a license saving, and SAP's checks and change logs see that user.

This is not legal advice. Read the licenses for your own setup.

## What's missing today {#where-it-stands-today}

- **It's a preview.** The packages are 0.0.x, and their APIs may still change.
- **RAP and SAP Gateway's BOPF drafts** are tested on SAP's Fiori mock server, not on a live system ([how it was tested](./drafts#verification)).
- **The live demo runs on a mock server** too, not a real SAP system ([The service](/demo/#the-service)).

[Limitations](./limitations) has the full list. Missing something? Tell us in an [issue](https://github.com/moostjs/atscript-odata/issues).

## Next steps

- [Quick Start](./quick-start): a table and a form in five minutes.
- <a id="three-paths"></a>[Choose Your Path](./choose-your-path): in the browser, with a server of yours, or without the OData service in the end.
