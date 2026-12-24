---
outline: deep
---

# Migrating from SAP CAP

The SAP® Cloud Application Programming Model (SAP CAP) and Atscript both work model-first: one model drives the database, the service and the screens. This guide moves an SAP CAP app to Atscript in three steps, with a working app after each one. It follows [an example repo](#the-example-repo), a small bookshop you can run.

Our reasons are in [Why Atscript OData](/guide/why), next to [when SAP's own tools fit better](/guide/why#when-sap-tools-fit-better). You probably have your own.

## How the migration from SAP CAP works {#how-it-works}

Your SAP CAP service already publishes its model. SAP CAP writes most of your `.cds` model into the service's `$metadata`: entities, keys, labels, lengths, value lists, associations and actions.

Atscript OData turns that `$metadata` into Atscript types, a [`.as` file](/guide/atscript-primer#atscript): an interface per entity set, with your labels, lengths and value lists as annotations. [Atscript UI](https://ui.atscript.dev) builds its tables, forms and pickers from those types, and they type your own calls too.

Then the backend changes under the page, one step at a time:

```text:no-line-numbers
 step 1:  browser ──OData──► SAP CAP ──► database
 step 2:  browser ──REST──► Moost server ──OData──► SAP CAP ──► database
 step 3:  browser ──REST──► Moost server ──► Atscript DB ──► SQLite
```

From step 2 on, the page calls the same URLs, such as `/api/catalog/Books`. So it barely changes: one file, `src/api.ts`, between steps 1 and 2, and nothing between steps 2 and 3. You can stop after any step.

## Before you start: what you need and what doesn't move {#before-you-start}

**You need:**

- An SAP CAP service whose `$metadata` you can reach. Running it locally is enough. A service with a login takes `--user` and `--password`, or `--header`, when you save it ([Save the `$metadata`](/guide/generating-models#save-the-metadata)).
- Node.js 22.12 or newer (the example repo uses pnpm 10), and Vue or React for the new page: Atscript UI has its tables and forms for both. The example repo uses Vue.

**What doesn't move:**

- **SAP CAP's drafts.** In steps 1 and 2, entities with `@odata.draft.enabled` save like any other: Atscript OData runs SAP CAP's draft steps inside each save, and the page never sees a draft ([Draft-enabled Sets](/guide/drafts)). Drafts kept open across visits stay with your SAP Fiori® apps. In step 3 there's no draft to move ([Drafts](./atscript-db#drafts)).
- **SAP Fiori® elements layouts.** `@UI.LineItem`, `@UI.FieldGroup` and the other layout annotations aren't read. You lay out the screens yourself.
- **Labels in each user's own language.** The labels come in the one language you saved the `$metadata` in ([Limitations](/guide/limitations#by-design)).
- **OData, after step 3.** Atscript DB serves its own REST protocol. An SAP Fiori elements app or an integration that reads your OData service still needs one, so keep those sets on SAP CAP, or stop at step 2.

## The three migration steps {#the-path}

For each step below: what you do, what you get, and when it's fine to stop. The step pages have the details.

### Step 1: a browser app on SAP CAP's service {#step-1}

Your SAP CAP project stays as it is. You add a Vue or React page next to it, typed from the service's `$metadata`, and SAP CAP serves the built page.

**What you do:**

1. Add Atscript's plugins to the project, with the OData plugin pointing at a saved `$metadata` ([`atscript.config.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/atscript.config.ts)).
2. With SAP CAP running, save its `$metadata` with `atscript-odata fetch`, and commit it (`pnpm generate` in the example). Each build turns it into `src/generated/catalog.as`. Never edit that file: fetch again when the service changes.
3. Put your own UI hints, like a column's width or a friendlier message, in [`annotate` blocks](/guide/atscript-primer#how-atscript-odata-uses-it) of a `.as` file of yours ([`catalog.ui.as`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/src/models/catalog.ui.as)).
4. Build the screens with Atscript UI. Each table or form takes a URL from `src/api.ts`, the only file that knows where the data is.
5. Build the page into `app/`. SAP CAP serves that folder at its root, so the page and the service share one origin: no proxy, no CORS. In development, Vite passes `/odata` on to SAP CAP.

The heart of it, from [`src/api.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/1_atscript_spa/src/api.ts):

```ts
export const odata = createODataClientFactory({
  services: [{ baseUrl: "/odata/v4/catalog", model, types: catalog }],
});
setDefaultClientFactory(odata);
export const urls = {
  books: odata.urlOf(catalog.Books),
  authors: odata.urlOf(catalog.Authors),
};
```

**What you get:**

- Tables, forms and pickers built from your SAP CAP model: labels from `@title`, required fields from `@mandatory`, ranges from `@assert.range`, pickers from the value lists, names next to codes from `@Common.Text` ([What the generated types carry](./browser-app#what-the-generated-types-carry)).
- A Restock button on each book, read from the bound action in the `$metadata`, with a form for its quantity. The page has no code for it. Its dialog names the book by its title, then its key, `Persuasion (b7e2d4a0-5c1f-4e8b-8a10-000000000003)`, from SAP CAP's `ID @Common.Text: title`.
- Each user's own login: the browser's session goes with every call, and SAP CAP authorizes each user as before.
- SAP CAP's checks and handlers still run on every save. The form shows their messages under the fields they name.

**Stop here** when SAP CAP stays your backend and you want a new UI on it. Nothing on the server changes, and your SAP Fiori apps keep working next to the new page. For rules of your own, or a service hidden from the browser, go on to step 2.

**Details:** [1. A browser app served by SAP CAP](./browser-app)

### Step 2: a Moost server in front of SAP CAP {#step-2}

The same SAP CAP project and the same page. The page now talks to a server of yours, built with [Moost](https://moost.org), a TypeScript server framework of classes and decorators ([in short](/guide/atscript-primer#moost)). The server calls SAP CAP as one technical user.

**What you do:**

1. Add a Moost server. In development the example runs it inside Vite; built, it runs on its own.
2. Connect it to SAP CAP with `createODataSpace` ([`space.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/server/space.ts)): each entity set becomes a table the server can serve. The technical user's credentials go there too (the example's service needs none).
3. Serve each entity set with a controller at `/api/catalog/<EntitySet>`. One line in the OData plugin's config, `controllers: { writable: ["Books"] }`, generates a base class that brings the `restock` action along.
4. In `src/api.ts`, drop the OData client and point the URLs at the server. No screen changes.

The new URLs, from [`controllers.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/server/controllers.ts) and [`src/api.ts`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/2_atscript_moost/src/api.ts):

```ts
// src/server/controllers.ts
// serve Books at /api/catalog/Books; the generated
// BooksBase brings the restock action
@TableController(catalog.Books, "api/catalog/Books")
export class BooksController extends BooksBase {}

// src/api.ts
export const urls = {
  books: "/api/catalog/Books",
  authors: "/api/catalog/Authors",
};
```

**What you get:**

- Your own users and rules. Users sign in at the server, with an auth interceptor or guards such as [Aooth](https://aooth.moost.org)'s. Rules go on the controllers, as hooks and guards.
- Writes checked against the types first: a missing price or a stock of -1 is refused before SAP CAP is called. SAP CAP's own rules still run, and their messages still reach the form fields.
- The service's address and credentials stay away from the browser.
- URLs that step 3 keeps.

**What it costs:** a Node.js server to run. And SAP CAP now sees one technical user, so its `@requires` and `@restrict` apply to that user: who may do what moves to your server.

**Stop here** when SAP CAP stays your backend, but you want your own users and rules in front of it.

**Details:** [2. A Moost server in front of SAP CAP](./moost-server)

### Step 3: Atscript DB in place of SAP CAP {#step-3}

The same page at the same URLs, with no SAP CAP behind them. The data moves into tables of your own with [Atscript DB](https://db.atscript.dev), and SAP CAP's handlers become controller code.

You don't write the model from scratch. The `.as` file generated in steps 1 and 2 already has the keys, labels, lengths, required fields, ranges, value helps and relations. You copy it and change a few lines.

**What you do:**

1. Copy the generated `catalog.as` into a file of yours, `src/models/bookshop.as`, and change a few lines to make it tables of your own. In the example, 12 of the copy's 104 lines of code went and 15 came, each marked `// was: …`:
   - no [`@db.space`](/guide/annotations#db-space) naming the OData service;
   - audit times that Atscript DB fills;
   - a version number in place of the ETag;
   - defaults that the database fills;
   - a full-text index for the search box;
   - the UI hints, moved in from `catalog.ui.as`.
2. Swap the OData plugin for a `db` entry in `atscript.config.ts`, and create the tables with `asc db sync`, which compares the models with the database and applies the difference. It takes the place of `cds deploy`.
3. Copy the data. Nothing moves the rows for you: the example loads SAP CAP's `db/data/*.csv`, or copies the rows of a running SAP CAP service with a one-off script.
4. Serve the tables with Atscript DB controllers at step 2's paths.
5. Move SAP CAP's handlers into controller hooks, the methods Moost DB calls around each read and write: the "one title per author" rule into `checkWrite`, the `managed` audit fields into `onWrite`, and `restock` into a db action.
6. Drop `@sap/*`, the `.cds` files and `srv/`.

Two of the changes, from [`bookshop.as`](https://github.com/moostjs/atscript-odata-from-cap/blob/main/3_atscript_full/src/models/bookshop.as):

```atscript
@db.table 'Books'
// was: @db.space 'catalog'
@meta.label 'Book'
export interface Books {
    // …
    @db.column.version
    // was: @db.column.version.token
    version: number.int // was: __etag: string
```

- [`@db.space`](/guide/annotations#db-space) named the OData service. Without it, the tables join Atscript DB's default space, your own database.
- [`@db.column.version`](/guide/annotations#db-column-version) now marks a number that Atscript DB counts up on every write. SAP CAP's ETag needed [`@db.column.version.token`](/guide/annotations#db-column-version-token), a token the service hands out.

**What you get:** no SAP CAP runtime and no `@sap/*` package, and the page is step 2's, file for file. The database is yours: SQLite here, while PostgreSQL, MySQL and MongoDB work the same way. `asc db sync` applies your schema changes, with `--dry-run` to preview them.

**What it costs:**

- You rewrite the handlers and actions, and you copy the data.
- Related entity sets move together: a relation can't cross from Atscript DB to a set still on SAP CAP.
- The search box finds whole words of the title. SAP CAP's also found part of a word and the author's name ([full-text index](./atscript-db#full-text-index)).
- Sign-in needs a new home. The example has no users, so `createdBy` and `modifiedBy` stay empty.

You don't have to move everything at once. Move one group of related sets, and leave the rest on SAP CAP behind the step 2 server.

**Details:** [3. Replace SAP CAP with Atscript DB](./atscript-db), and the [concept map](./concepts) for each SAP CAP construct.

## What stays the same through all three steps {#what-stays-the-same}

- **The screens and components.** `src/screens/`, `src/components/` and `src/lib/` are the same files in all three folders.
- **The types.** Steps 1 and 2 use the same generated file. Step 3 uses a copy of it, with the changes above.
- **The URLs, from step 2 on.** `src/api.ts` changes once, between steps 1 and 2.
- **The messages at the fields.** Until step 3 they come from SAP CAP's checks and handlers. In step 3 your controller sends the same message to the same field.
- **The Restock button and its form.** The page reads them from the backend's metadata in every step: `$metadata` in step 1, `/meta` after. Its dialog names the book by its title in every step too.

## Cloning and running the example repo {#the-example-repo}

[atscript-odata-from-cap](https://github.com/moostjs/atscript-odata-from-cap) is a small SAP CAP bookshop with one folder per step: [`1_atscript_spa`](https://github.com/moostjs/atscript-odata-from-cap/tree/main/1_atscript_spa), [`2_atscript_moost`](https://github.com/moostjs/atscript-odata-from-cap/tree/main/2_atscript_moost) and [`3_atscript_full`](https://github.com/moostjs/atscript-odata-from-cap/tree/main/3_atscript_full). You need Node.js 22.12+ and pnpm 10:

```bash
git clone https://github.com/moostjs/atscript-odata-from-cap
cd atscript-odata-from-cap
pnpm install    # once, at the root: it installs all three steps
cd 1_atscript_spa
pnpm dev        # SAP CAP on :4004, and the page on :5173
```

Open `http://localhost:5173`. The page is the same in all three steps: books with a search box, filters and each book's author and genre by name, a form with pickers, a Restock button, and a list of authors. Try saving a second book with the same title by the same author: SAP CAP's rule refuses it (in step 3, your controller's), and the form shows why under the title.

Each folder runs on its own. To switch steps, stop the dev server, `cd` into the next folder and start it:

| Folder             | Start it with                                               | What runs                                                           |
| ------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------- |
| `1_atscript_spa`   | `pnpm dev`                                                  | SAP CAP on :4004, the page on :5173                                 |
| `2_atscript_moost` | `pnpm dev`                                                  | SAP CAP on :4004, the page and the Moost server on :5173            |
| `3_atscript_full`  | `pnpm db:sync && pnpm seed` the first time, then `pnpm dev` | the page and the Moost server on :5173, the data in `./bookshop.db` |

`PORT` moves SAP CAP and `DEV_PORT` moves Vite. Each folder's README says how to build and start that step.

The repo's code is MIT. Steps 1 and 2 use `@sap/cds` for local development, under SAP's own license; step 3 has no SAP dependency.

## SAP CAP's license {#the-license}

Since SAP CAP v9 (May 2025), its components that are not open source ship under the **SAP Developer License 3.2 CAP**. [SAP's license page](https://cap.cloud.sap/docs/resources/cap-license) allows productive use for applications "operated on BTP or any other platform licensed from SAP"; in other setups, "CAP shall only be used for testing purposes and/or non-productive use". The change is not retroactive. The open-source SAP CAP components, and productive use on BTP and other SAP platforms, with SAP's support, are unaffected.

::: warning Not legal advice
The quotes are from SAP's page at the time of writing. Read the license for your own setup, and ask your legal team where it matters.
:::

## Looking up an SAP CAP concept in Atscript {#the-concept-map}

[Concept Map: SAP CAP to Atscript](./concepts) pairs what you write in SAP CAP with its Atscript counterpart, row by row. Keep it open for step 3.
