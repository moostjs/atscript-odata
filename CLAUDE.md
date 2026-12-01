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

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, but it invokes Vite through `vp dev` and `vp build`.

## Vite+ Workflow

`vp` is a global binary that handles the full development lifecycle. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

### Start

- create - Create a new project from a template
- migrate - Migrate an existing project to Vite+
- config - Configure hooks and agent integration
- staged - Run linters on staged files
- install (`i`) - Install dependencies
- env - Manage Node.js versions

### Develop

- dev - Run the development server
- check - Run format, lint, and TypeScript type checks
- lint - Lint code
- fmt - Format code
- test - Run tests

### Execute

- run - Run monorepo tasks
- exec - Execute a command from local `node_modules/.bin`
- dlx - Execute a package binary without installing it as a dependency
- cache - Manage the task cache

### Build

- build - Build for production
- pack - Build libraries
- preview - Preview production build

### Manage Dependencies

Vite+ automatically detects and wraps the underlying package manager such as pnpm, npm, or Yarn through the `packageManager` field in `package.json` or package manager-specific lockfiles.

- add - Add packages to dependencies
- remove (`rm`, `un`, `uninstall`) - Remove packages from dependencies
- update (`up`) - Update packages to latest versions
- dedupe - Deduplicate dependencies
- outdated - Check for outdated packages
- list (`ls`) - List installed packages
- why (`explain`) - Show why a package is installed
- info (`view`, `show`) - View package information from the registry
- link (`ln`) / unlink - Manage local package links
- pm - Forward a command to the package manager

### Maintain

- upgrade - Update `vp` itself to the latest version

These commands map to their corresponding tools. For example, `vp dev --port 3000` runs Vite's dev server and works the same as Vite. `vp test` runs JavaScript tests through the bundled Vitest. The version of all tools can be checked using `vp --version`. This is useful when researching documentation, features, and bugs.

## Common Pitfalls

- **Using the package manager directly:** Do not use pnpm, npm, or Yarn directly. Vite+ can handle all package manager operations.
- **Always use Vite commands to run tools:** Don't attempt to run `vp vitest` or `vp oxlint`. They do not exist. Use `vp test` and `vp lint` instead.
- **Running scripts:** Vite+ built-in commands (`vp dev`, `vp build`, `vp test`, etc.) always run the Vite+ built-in tool, not any `package.json` script of the same name. To run a custom script that shares a name with a built-in command, use `vp run <script>`. For example, if you have a custom `dev` script that runs multiple services concurrently, run it with `vp run dev`, not `vp dev` (which always starts Vite's dev server).
- **Do not install Vitest, Oxlint, Oxfmt, or tsdown directly:** Vite+ wraps these tools. They must not be installed directly. You cannot upgrade these tools by installing their latest versions. Always use Vite+ commands.
- **Use Vite+ wrappers for one-off binaries:** Use `vp dlx` instead of package-manager-specific `dlx`/`npx` commands.
- **Import JavaScript modules from `vite-plus`:** Instead of importing from `vite` or `vitest`, all modules should be imported from the project's `vite-plus` dependency. For example, `import { defineConfig } from 'vite-plus';` or `import { expect, test, vi } from 'vite-plus/test';`. You must not install `vitest` to import test utilities.
- **Type-Aware Linting:** There is no need to install `oxlint-tsgolint`, `vp lint --type-aware` works out of the box.

## CI Integration

For GitHub Actions, consider using [`voidzero-dev/setup-vp`](https://github.com/voidzero-dev/setup-vp) to replace separate `actions/setup-node`, package-manager setup, cache, and install steps with a single action.

```yaml
- uses: voidzero-dev/setup-vp@v1
  with:
    cache: true
- run: vp check
- run: vp test
```

## Review Checklist for Agents

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to validate changes.
<!--VITE PLUS END-->
