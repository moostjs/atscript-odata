---
outline: deep
---

# Migrating from SAP CAP

The SAP® Cloud Application Programming Model (SAP CAP) and Atscript both work model-first: one model drives the database, the service and the screens. This guide moves an SAP CAP app to Atscript in three steps, with a working app after each one, following [an example repo](#the-example-repo) you can run. Our reasons are in [Why Atscript OData](/guide/why), next to [when SAP's own tools fit better](/guide/why#when-sap-tools-fit-better); you probably have your own.

## The three migration steps {#the-path}

1. **[A browser app served by SAP CAP](./browser-app).** Generate Atscript types from the service's `$metadata` and build the screens with Atscript UI. Nothing on the server changes.
2. **[A Moost server in front of SAP CAP](./moost-server).** The page talks to a server of yours, which calls SAP CAP as one technical user. Your users and rules go there.
3. **[Replace SAP CAP with Atscript DB](./atscript-db).** Copy the generated `.as` file, change a few lines to make it tables of your own, serve them at the same URLs, and drop SAP CAP.

You can stop after any step. A service of your own without SAP CAP moves the same way ([Path 3](/guide/choose-your-path#path-3)).

## Cloning and running the example repo {#the-example-repo}

[atscript-odata-from-cap](https://github.com/moostjs/atscript-odata-from-cap) is a small SAP CAP bookshop with one folder per step: [`1_atscript_spa`](https://github.com/moostjs/atscript-odata-from-cap/tree/main/1_atscript_spa), [`2_atscript_moost`](https://github.com/moostjs/atscript-odata-from-cap/tree/main/2_atscript_moost) and [`3_atscript_full`](https://github.com/moostjs/atscript-odata-from-cap/tree/main/3_atscript_full). The page is the same in all three: books with a search box, filters and each book's author and genre by name, a form with pickers, a Restock button, and a list of authors. You need Node.js 22.12+ and pnpm 10:

```bash
git clone https://github.com/moostjs/atscript-odata-from-cap
cd atscript-odata-from-cap
pnpm install    # once, at the root: it installs all three steps
cd 1_atscript_spa
pnpm dev
```

The repo's code is MIT. Steps 1 and 2 use `@sap/cds` for local development, under SAP's own license; step 3 has no SAP dependency.

## SAP CAP's license {#the-license}

Since SAP CAP v9 (May 2025), its components that are not open source ship under the **SAP Developer License 3.2 CAP**. [SAP's license page](https://cap.cloud.sap/docs/resources/cap-license) allows productive use for applications "operated on BTP or any other platform licensed from SAP"; in other setups, "CAP shall only be used for testing purposes and/or non-productive use". The change is not retroactive. The open-source SAP CAP components, and productive use on BTP and other SAP platforms, with SAP's support, are unaffected.

::: warning Not legal advice
The quotes are from SAP's page at the time of writing. Read the license for your own setup, and ask your legal team where it matters.
:::

## Looking up an SAP CAP concept in Atscript {#the-concept-map}

[Concept Map: SAP CAP to Atscript](./concepts) pairs what you write in SAP CAP with its Atscript counterpart, row by row. Keep it open for step 3.
