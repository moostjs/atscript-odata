---
outline: deep
---

# Installation

Install the core and the Atscript toolchain once, then the packages of the host you choose. [Choose Your Path](./choose-your-path) helps you choose.

::: info Preview release
The packages are a preview (0.0.x): their APIs may still change between releases.
:::

## Requirements

- Node.js 22.12 or newer, for the build and for a [Moost server](./atscript-primer#moost).
- Atscript 0.2.53 or newer (`@atscript/core`, `@atscript/typescript`, `unplugin-atscript`), Atscript DB 0.1.244 or newer (`@atscript/db`, `@atscript/db-client`, `@atscript/moost-db`), Atscript UI 0.1.218 or newer and uniqu 0.6.1 or newer (`@uniqu/core`). With React: React 19 and the React packages of Atscript UI 0.1.245 or newer, which need Atscript 0.2.58 and Atscript DB 0.1.248 or newer. A Moost server needs Moost 0.7.27 and Wooks 0.8.17 or newer. The packages declare these as peer dependencies. Upgrade them in one step, and keep one version of `@wooksjs/event-core` in the lockfile (`pnpm why @wooksjs/event-core`): a server with two does not run.
- An OData v2 or v4 service whose `$metadata` you can read, once to save it and then at runtime: in the browser with the signed-in user, on the server with its technical user.
- For the browser client: the service reachable from the page's origin, directly or through a proxy. Most SAP® Gateway systems do not allow cross-origin calls.

## Packages every setup needs {#models-every-setup}

The generated [`.as` files](./atscript-primer#atscript) use annotations of `@atscript/db` and `@atscript/ui` (the `@db.*` and `@ui.*` [families](./atscript-primer#families)), so the build needs their plugins next to the OData one:

```bash
pnpm add @atscript/odata @atscript/core @atscript/typescript @atscript/db @atscript/ui @uniqu/core
pnpm add -D unplugin-atscript @unocss/reset
```

`@atscript/odata` brings the `atscript-odata` command that saves a service's `$metadata`, and the build plugin `@atscript/odata/plugin`. Its main entry is browser-safe; the plugin entry is Node only. Only `unplugin-atscript` and `@unocss/reset` (the CSS reset the entry of an Atscript UI app imports) are build-time: the rest are runtime dependencies. Both hosts use `@atscript/db` and `@atscript/ui`, and a Moost server loads `@atscript/core` (its `nav` entry, through `@atscript/db`) and `@atscript/typescript` from `node_modules` when it runs, so don't install them with `-D`.

Configure the plugins in `atscript.config.ts` as shown in [Generating Models](./generating-models#configure-the-plugin). It replaces an `atscript.config.js`, such as the one of the Atscript UI quick start: delete that file, or Atscript reads it instead and generates nothing. Compile `.as` files in your bundler with [`unplugin-atscript`](https://atscript.dev/packages/typescript/build-setup). The generated types write a decimal as `decimal`, which Atscript types as a string: don't declare it yourself (see [Type Safety](./type-safety#what-is-checked)).

## Packages for the browser client {#browser-client}

```bash
pnpm add @atscript/odata-client @atscript/db-client @atscript/db @atscript/core @atscript/typescript @uniqu/core
```

The screens come from Atscript UI, in Vue or React. Install it as its guide describes:

- [Vue 3](https://ui.atscript.dev/guide/installation): `@atscript/ui`, `@atscript/vue-table`, `@atscript/vue-form`, `@atscript/ui-styles` and `vunor`;
- [React 19](https://ui.atscript.dev/guide/installation-react): `@atscript/ui`, `@atscript/react-table`, `@atscript/react-form`, `@atscript/ui-styles` and `vunor`.

`@atscript/ui-styles` 0.1.245 or newer needs `vunor` 0.7.

Continue with [Browser Client](./browser-client).

## Packages for a Moost server {#moost-server}

The screens come from Atscript UI, as for the browser client. The server adds:

```bash
pnpm add @atscript/moost-odata @atscript/db-odata @atscript/odata \
  @atscript/moost-db @atscript/db @atscript/core @atscript/typescript @uniqu/core \
  moost @moostjs/event-http @wooksjs/event-core @wooksjs/event-http @wooksjs/http-body
pnpm add -D @moostjs/vite @types/node
```

The browser side of a Moost server is a plain Atscript DB client: `@atscript/db-client` and Atscript UI, no OData package.

### The server's build {#moost-server-build}

Moost reads its routes and injections from TypeScript decorators, so the `tsconfig` that includes the server's files needs these options. In a project made by `create-vite` that is `tsconfig.app.json`, which includes `src/`: keep the server under `src/server/`.

```json
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true,
    "useDefineForClassFields": false,
    "types": ["vite/client", "node"]
  }
}
```

Add them to the options the file has. Without them the server does not start, or starts and serves no route. [`@moostjs/vite`](https://moost.org/webapp/vite) runs the server inside Vite, next to the page: the [Quick Start](./quick-start#_5b-moost-server) has the `vite.config.ts` and the server. Continue with [Moost Server](./server).

## Generate the models on install {#generate-on-install}

The generated files are written by builds, never by the editor. Add a `prepare` script so a fresh checkout has them before the editor or the type checker asks for them:

```json
{
  "scripts": {
    "prepare": "asc -f dts"
  }
}
```

If you commit the generated files instead, commit both the `.as` file and the model module. See [When the files are generated](./generating-models#when-the-files-are-generated).

## Where to go next {#next}

- [Quick Start](./quick-start): one service, one table, one form.
- [API reference](/api/): every export of the four packages.
