---
outline: deep
---

# Migrating from SAP CAP

The SAP® Cloud Application Programming Model (SAP CAP) and Atscript both work model-first: one model drives the database, the service and the screens. This guide moves an SAP CAP app to Atscript in three steps, with a working app after each one, and it follows [an example repo](#the-example-repo) you can clone and run. If you're on this page, you probably have your own reasons. Ours are in [Why Atscript OData](/guide/why), next to [when SAP's own tools fit better](/guide/why#when-sap-tools-fit-better).

## SAP CAP's license {#the-license}

Since SAP CAP v9 (released May 2025), the SAP CAP components that are not published under an open-source license ship under the **SAP Developer License 3.2 CAP**. SAP's [license page for SAP CAP](https://cap.cloud.sap/docs/resources/cap-license) states that productive use is allowed for applications "operated on BTP or any other platform licensed from SAP", and that in other setups "CAP shall only be used for testing purposes and/or non-productive use". The page adds that the change is not retroactive.

The page also notes what did not change: "Many CAP components and CAP plugins are already open source (mostly with Apache License 2.0)", and productive use on SAP platforms comes with official SAP support. If you run on BTP or another SAP-licensed platform, the license may suit you well.

::: warning Not legal advice
The quotes above are from SAP's page at the time of writing. Read the license for your own setup, and ask your legal team where it matters.
:::

## The three migration steps {#the-path}

1. **[A browser app served by SAP CAP](./browser-app).** Generate Atscript types from the service's `$metadata`, and build the screens with Atscript UI. The page talks OData to SAP CAP, which also serves it. Nothing on the server changes.
2. **[A Moost server in front of SAP CAP](./moost-server).** The page talks to a Moost server of yours, and the server calls SAP CAP as one technical user. Your own users and rules go there. On the page, one file changes.
3. **[Replace SAP CAP with Atscript DB](./atscript-db).** Copy the generated `.as` file and change a few lines: it becomes tables of your own. Serve them at the same URLs, move the data and the handlers, and drop SAP CAP.

Each step leaves a working app, and you can stop after any of them. A service of your own without SAP CAP moves the same way, minus the SAP CAP parts ([Path 3: move to the open stack](/guide/choose-your-path#path-3)).

## Cloning and running the example repo {#the-example-repo}

[atscript-odata-from-cap](https://github.com/moostjs/atscript-odata-from-cap) is a small SAP CAP bookshop: books, authors, a code list of genres, one rule and one action. Each step is a folder, and each folder runs on its own. The page is the same in all three: a table of books with filters and sorting, a form with a genre dropdown, an author picker and the server's messages at the fields, a Restock button on each book, and a list of authors.

| Folder                                                                                              | The page talks to                          | SAP CAP                   |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------- |
| [`1_atscript_spa`](https://github.com/moostjs/atscript-odata-from-cap/tree/main/1_atscript_spa)     | SAP CAP's OData service, from the browser  | runs, and serves the page |
| [`2_atscript_moost`](https://github.com/moostjs/atscript-odata-from-cap/tree/main/2_atscript_moost) | a Moost server, which calls SAP CAP        | runs, behind the server   |
| [`3_atscript_full`](https://github.com/moostjs/atscript-odata-from-cap/tree/main/3_atscript_full)   | the same Moost server URLs, on Atscript DB | gone                      |

You need Node.js 22.12 or newer and pnpm 10:

```bash
git clone https://github.com/moostjs/atscript-odata-from-cap
cd atscript-odata-from-cap
pnpm install    # once, at the root: it installs all three steps
cd 1_atscript_spa
pnpm dev
```

Then open the URL Vite prints. Each step's page says how to run its folder. SAP CAP listens on 4004 (`PORT` moves it), Vite on 5173 (`DEV_PORT`).

The repo's code is MIT licensed. Steps 1 and 2 use `@sap/cds` for local development, under SAP's own license; step 3 has no SAP dependency ([the repo's README](https://github.com/moostjs/atscript-odata-from-cap#license)).

## Looking up an SAP CAP concept in Atscript {#the-concept-map}

[Concept Map: SAP CAP to Atscript](./concepts) pairs what you write in SAP CAP (entities, aspects, associations, annotations, handlers, `cds deploy`) with its Atscript counterpart, row by row. Keep it open for step 3.
