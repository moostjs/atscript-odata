# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## AI agents

The integrator-facing agent skill lives in [`skills/atscript-odata/`](skills/atscript-odata/SKILL.md) (router + `references/`, one reference per docs guide page). Keep it in step with `docs/` when a public API or behavior changes. This file is for contributor agents working inside the repo.

## Project Overview

Atscript OData is a monorepo that makes OData v2/v4 services (SAP S/4HANA, SAP Gateway and SAP RAP services, and standard OData) usable as a data source for the [Atscript](https://github.com/moostjs/atscript) ecosystem: a service's `$metadata` becomes Atscript types, and Atscript queries are translated to OData requests and back. It serves two hosts from one core: a browser client that looks like `@atscript/db-client`, and an `@atscript/db` adapter served through Moost.

## Architecture

```
@atscript/odata                 ← core (browser + Node): edm, emit, query, codec, transport; /plugin
    ├── @atscript/odata-client  ← browser client, db-client compatible
    └── @atscript/db-odata      ← BaseDbAdapter over the core
            └── @atscript/moost-odata  ← Moost helpers: controllers, auth hook, actions
```

- **`@atscript/odata`** — everything both hosts share. The main entry must stay browser-safe (no `node:` imports); Node-only code belongs in the `/plugin` entry.
- **`@atscript/odata-client`** — implements the client surface atscript-ui calls, against OData directly.
- **`@atscript/db-odata`** — the adapter. All atscript-db-facing logic lives here, not in the core.
- **`@atscript/moost-odata`** — Moost-specific wiring only.

Sibling repos this one depends on, checked out next to it: `../atscript` (language), `../atscript-db`, `../atscript-ui`, `../uniqu` (query representation). The prototype being ported is `../not-sap/packages/odata` (notsapodata).

## Common Commands

```bash
vp install                    # Install dependencies (always run first)
vp check                      # Format + lint + type-check
vp run test                   # Run all package tests
vp run build                  # Build all packages
vp run ready                  # Full validation: fmt + lint + test + build

# Single package
vp run --filter @atscript/odata test
vp pack --watch               # Watch-mode library build (from package dir)

# Docs
vp run docs:dev
vp run docs:build

# Release
vp run release                # Patch bump, ready, publish, commit, tag
```

## Testing

Tests use Vitest via Vite+. Import test utilities from `vite-plus/test`, **not** `vitest`:

```typescript
import { describe, it, expect, vi, beforeAll } from "vite-plus/test";
```

Test files live in `src/__tests__/` within each package as `*.spec.ts`; fixtures (EDMX documents, canned responses, `.as` models) in `src/__tests__/fixtures/`. Cross-package tests resolve a sibling package through its built `dist`, so rebuild a changed dependency before testing its dependant.

Fixtures are public or synthetic. Never commit `$metadata` or responses captured from a real system.

## Key Conventions

- **Imports**: Use `vite-plus` for all Vite/Vitest imports. Use `@atscript/*` package names in source (resolved via `tsconfig.base.json` path mappings during development).
- **No global state** in the core: caches, CSRF tokens and metadata hang off a service instance. `fetch` is injected.
- **Version-neutral model**: v2 and v4 differences are resolved in `edm/` (metadata), `query/` (request syntax) and `codec/` (wire values). Nothing above those layers branches on the OData version.
- **Fail closed**: an operation OData cannot express throws a clear error and is advertised as unsupported in metadata. No silent client-side emulation.
- **Generated files** (`*.as.d.ts`, `atscript.d.ts`) are auto-generated — do not hand-edit.
- **Naming**: the product is Atscript OData. SAP's trademark policy forbids "SAP" in our package, export, CLI and domain names and in logos; SAP appears only in text, as compatibility ("works with SAP S/4HANA, SAP Gateway…"). Identifiers that name SAP's own protocol vocabulary (the `sap` dialect preset, `sap:*` attributes, the `sap-message` header) keep it.
- **Commits**: one-line conventional messages (`feat(odata): …`, `fix(db-odata): …`), no body, no trailers.

<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Built-in Commands vs Scripts

`vp <name>` runs a built-in command. `vp run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `vp dev` and `vp run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `vp run <name>` when the project defines a script or task with that name.

## Imports

Import `defineConfig` from `vite-plus` in `vite.config.ts`. Import test APIs from `vite-plus/test`, for example `import { describe, expect, it } from 'vite-plus/test'`, not from `vitest`. A single `vite-plus` install provides them.

## Running Scripts

Run TypeScript and JavaScript files with `vpx <file>`, for example `vpx ./scripts/seed.ts --dry-run`. It handles enums, decorators, JSX, and tsconfig `paths`, so do not add `tsx` or `ts-node` to run scripts. `vpx --watch <file>` reruns the file when a file it uses changes, in place of `tsx watch`. `vp node <file>` runs plain Node.js.

## Tool Versions

Run `vp toolchain` to show versions and relationships in the active Vite+
release. Add a tool name to select part of the graph. For example, run
`vp toolchain vite`. Use `--global` to ignore the local `vite-plus` package. Use
`vp why <package>` to show the package-manager dependency graph.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->
