---
outline: deep
---

# Migrating from SAP CAP

The SAP® Cloud Application Programming Model (SAP CAP) and Atscript are separate tools that both work model-first: one model defines and glues the database, the service and the UI. Atscript is MIT open source end to end and runs on PostgreSQL, MySQL, SQLite or MongoDB, on any Node.js host. This guide shows how to move an SAP CAP application there one step at a time, with a working application after every step.

## Why teams look at Atscript {#why-teams-look-at-it}

### SAP CAP's license {#the-license}

Since SAP CAP v9 (released May 2025), the SAP CAP components that are not published under an open-source license ship under the **SAP Developer License 3.2 CAP**. SAP's [license page for SAP CAP](https://cap.cloud.sap/docs/resources/cap-license) states that productive use is allowed for applications "operated on BTP or any other platform licensed from SAP", and that in other setups "CAP shall only be used for testing purposes and/or non-productive use". The page adds that the change is not retroactive.

The page also notes what did not change: "Many CAP components and CAP plugins are already open source (mostly with Apache License 2.0)", and productive use on SAP platforms comes with official SAP support. If you run on BTP or another SAP-licensed platform, the license may suit you well. If you want to run on infrastructure of your own choice without an SAP platform license, it is a reason to plan a path.

::: warning Not legal advice
The quotes above are from SAP's page at the time of writing. Read the license for your own setup, and ask your legal team where it matters.
:::

### Reasons besides the license {#other-reasons}

One language for the model and the code, the database you choose, and Vue screens you can restyle: [Why Atscript OData](/guide/why) has the rest.

Fair to say what SAP CAP and SAP Fiori® elements do well: SAP CAP is a mature framework with deep integration into SAP platforms, services and tooling, and Fiori elements renders complete, consistent SAP-style applications (list reports, object pages, draft handling) from annotations, with SAP's design system and accessibility work behind it. Atscript UI is a component library: it gives you forms, tables and value helps from the model, and you compose the screens. Choose by what you need.

## One model, every layer

In both, the data is described once, with annotations, and every layer reads that description. Each tool does it in its own language, with its own building blocks:

| Layer         | SAP CAP                                      | Atscript                                                                                             |
| ------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Model         | `.cds` entities, types, aspects, annotations | `.as` interfaces, types, annotations ([Atscript](https://atscript.dev))                              |
| Database      | `cds deploy`, CQL (`SELECT.from(…)`)         | `asc db sync`, the table API of [Atscript DB](https://db.atscript.dev)                               |
| Service       | `service … { entity … }`, OData              | Moost controllers per table, Atscript DB's REST protocol ([Moost DB](https://db.atscript.dev/http/)) |
| Logic         | `srv.before` / `on` / `after` handlers       | controller hooks: `onWrite`, `transformFilter`, `guardWrite`, …                                      |
| Authorization | `@requires`, `@restrict`                     | [Aooth](https://aooth.moost.org): roles, `@ArbacResource`, `@ArbacAction`                            |
| UI            | Fiori elements from `@UI` annotations        | [Atscript UI](https://ui.atscript.dev) from `@ui` and `@meta` annotations                            |

The [concept map](./concepts) pairs the details, annotation by annotation.

## The migration path, step by step {#the-path}

Each step leaves a working application, and each can be the last one.

1. **[The UI first](./ui-first).** Keep the SAP CAP service as it is. Generate Atscript models from its `$metadata` with Atscript OData, and build the new screens with Atscript UI, in the browser or behind a Moost server.
2. **[Move the services](./move-services).** Model the entities in `.as` files with Atscript DB, and serve them with Moost controllers on PostgreSQL, MySQL, SQLite or MongoDB, a service, or a group of related sets, at a time. The screens keep their components: they read an Atscript DB endpoint the way they read OData.
3. **Drop the SAP CAP runtime.** When the last service has moved, remove the SAP CAP dependencies. The stack is MIT open source and runs on any Node.js host with the database you choose. The checklist is at the end of [Move the services](./move-services#drop-the-sap-cap-runtime).

The [worked example](./example) takes a small bookshop through all three.

## What each page covers

- [Concept Map: SAP CAP to Atscript](./concepts): entities, keys, aspects, associations, annotations, services, handlers and deployment, side by side.
- [1. The UI First](./ui-first): Atscript UI over the SAP CAP service, through OData.
- [2. Move the Services](./move-services): from an SAP CAP service to Atscript DB and Moost, and then without SAP CAP.
- [Worked Example](./example): an entity of a `.cds` model, its Atscript model, the controller and the screen.
