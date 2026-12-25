---
outline: deep
---

# Migrating from SAP CAP

The SAP® Cloud Application Programming Model (SAP CAP) and Atscript both work model-first: one model drives the database, the service and the screens. This guide moves an SAP CAP app to Atscript in three steps, with a working app after each one. It follows [an example repo](#the-example-repo), a small bookshop you can run.

Our reasons are in [Why Atscript OData](/guide/why), next to [when SAP's own tools fit better](/guide/why#when-sap-tools-fit-better).

## How it works {#how-it-works}

SAP CAP writes most of your `.cds` model into the service's `$metadata`: entities, keys, labels, lengths, value lists, associations and actions. Atscript OData turns that into Atscript types ([a `.as` file](/guide/atscript-primer#atscript)), and [Atscript UI](https://ui.atscript.dev/guide/what) builds tables, forms and pickers from them. Then the backend changes under the page, one step at a time:

```text:no-line-numbers
 step 1:  browser ──OData──► SAP CAP ──► database
 step 2:  browser ──REST──► Moost server ──OData──► SAP CAP ──► database
 step 3:  browser ──REST──► Moost server ──► Atscript DB ──► SQLite
```

## The three steps {#the-path}

| Step                                                                       | What you do                                                                                                                     | What you get                                                                                                                                           | Stop here when                                            |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| <a id="step-1"></a>[1. A browser app on SAP CAP's service](./browser-app)  | Save the `$metadata`, build the screens with Atscript UI, and let SAP CAP serve the page from `app/`                            | A new UI from your model, each user's own login, and SAP CAP's checks and actions as before                                                            | SAP CAP stays your backend, and you only want a new UI    |
| <a id="step-2"></a>[2. A Moost server in front of SAP CAP](./moost-server) | Add a [Moost](/guide/atscript-primer#moost) server with a controller per entity set. On the page one file changes, `src/api.ts` | Your own users and rules, and a service hidden from the browser. SAP CAP sees one technical user, so its `@requires` and `@restrict` apply to that one | SAP CAP stays, but you want your own rules in front of it |
| <a id="step-3"></a>[3. Atscript DB in place of SAP CAP](./atscript-db)     | Copy the generated types and change a few lines, copy the data, move the handlers into controller hooks                         | Tables of your own, no `@sap/*` package. The page stays as it is, at the same URLs                                                                     | —                                                         |

You don't have to move everything in step 3. Move one group of related sets, and leave the rest on SAP CAP behind the server: a relation can't cross between the two ([What moves together](./atscript-db#what-moves-together)).

<a id="what-stays-the-same"></a>The screens and components are the same files in all three steps.

## Before you start {#before-you-start}

You need an SAP CAP service whose `$metadata` you can reach (running it locally is enough), Node.js 22.12 or newer, and Vue or React for the new page. The example repo uses Vue.

**What doesn't move:**

- **SAP CAP's drafts.** In steps 1 and 2, entities with `@odata.draft.enabled` save like any other, and the page never sees a draft ([Draft-enabled Sets](/guide/drafts)). In step 3 there's no draft to move ([Drafts](./atscript-db#drafts)).
- **SAP Fiori® elements layouts.** `@UI.LineItem`, `@UI.FieldGroup` and the other layout annotations aren't read. You lay out the screens yourself.
- **Labels in each user's own language.** They come in the one language you saved the `$metadata` in ([Limitations](/guide/limitations#by-design)).
- **OData, after step 3.** Atscript DB serves its own REST protocol. For an SAP Fiori elements app or an integration that reads your OData service, keep those sets on SAP CAP, or stop at step 2.
- **Users and search, in step 3.** Sign-in needs a new home, and the search box works in another way ([full-text index](./atscript-db#full-text-index)).

## Run the example repo {#the-example-repo}

[atscript-odata-from-cap](https://github.com/moostjs/atscript-odata-from-cap) has one folder per step. You need Node.js 22.12+ and pnpm 10:

```bash
git clone https://github.com/moostjs/atscript-odata-from-cap
cd atscript-odata-from-cap
pnpm install    # once, at the root: it installs all three steps
cd 1_atscript_spa
pnpm dev        # SAP CAP on :4004, and the page on :5173
```

Open `http://localhost:5173`: books with a search box, filters, a form with pickers and a Restock button, the same page in all three steps. Save a second book with the same title by the same author: SAP CAP's rule refuses it (in step 3, your controller's), and the form shows why under the title.

| Folder             | Start it with                                               | What runs                                                           |
| ------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------- |
| `1_atscript_spa`   | `pnpm dev`                                                  | SAP CAP on :4004, the page on :5173                                 |
| `2_atscript_moost` | `pnpm dev`                                                  | SAP CAP on :4004, the page and the Moost server on :5173            |
| `3_atscript_full`  | `pnpm db:sync && pnpm seed` the first time, then `pnpm dev` | the page and the Moost server on :5173, the data in `./bookshop.db` |

`PORT` moves SAP CAP and `DEV_PORT` moves Vite. In step 2, set `CAP_URL` too when you move SAP CAP: the Moost server looks for it at `http://localhost:4004/odata/v4/catalog`. For the built server of steps 2 and 3 (`pnpm start`), `PORT` is the server's own port, 3000 by default. Each folder's README says how to build and start that step.

The repo's code is MIT. Steps 1 and 2 use `@sap/cds` for local development, under SAP's own license; step 3 has no SAP dependency.

## SAP CAP's license {#the-license}

Since SAP CAP v9 (May 2025), its components that are not open source ship under the **SAP Developer License 3.2 CAP**. [SAP's license page](https://cap.cloud.sap/docs/resources/cap-license) allows productive use for applications "operated on BTP or any other platform licensed from SAP"; in other setups, "CAP shall only be used for testing purposes and/or non-productive use". The change is not retroactive. The open-source SAP CAP components, and productive use on BTP and other SAP platforms, with SAP's support, are unaffected.

::: warning Not legal advice
The quotes are from SAP's page at the time of writing. Read the license for your own setup, and ask your legal team where it matters.
:::

## Look up an SAP CAP concept {#the-concept-map}

[Concept Map: SAP CAP to Atscript](./concepts) pairs what you write in SAP CAP with its Atscript counterpart, row by row. Keep it open for step 3.
