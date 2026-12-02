<p align="center">
  <img src="https://odata.atscript.dev/logo.svg" alt="Atscript" width="120" />
</p>

<h1 align="center">Atscript OData</h1>

<p align="center">
  OData v2/v4 services as a data source for <a href="https://github.com/moostjs/atscript">Atscript</a> — turn a service's <code>$metadata</code> into Atscript types and use it like an Atscript DB backend.
</p>

<p align="center">
  Works with SAP S/4HANA®, SAP® Gateway and SAP RAP services, and with any standard OData v2/v4 service.
</p>

> Preview release (0.0.x) — APIs may still change between releases.

Requires Atscript 0.2.32, Atscript DB 0.1.210, Atscript UI 0.1.206 and uniqu 0.3.0 or newer; installation:
[odata.atscript.dev/guide/installation](https://odata.atscript.dev/guide/installation).

## Packages

| Package                                           | Description                                                                               |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [`@atscript/odata`](packages/odata)               | Core — `$metadata` to Atscript types, query translation, OData transport; Atscript plugin |
| [`@atscript/odata-client`](packages/odata-client) | Browser client that talks OData directly and looks like an Atscript DB client             |
| [`@atscript/db-odata`](packages/db-odata)         | Atscript DB adapter that uses an OData service as the database                            |
| [`@atscript/moost-odata`](packages/moost-odata)   | Moost integration — serve OData services and their operations as Atscript DB controllers  |

## Architecture

```
@atscript/odata                 ← core: metadata, query translation, codecs, transport, plugin
    ├── @atscript/odata-client  ← browser: atscript-ui → OData, no Atscript server
    └── @atscript/db-odata      ← server: OData service as an @atscript/db adapter
            └── @atscript/moost-odata  ← Moost controllers, credentials, error mapping
```

Typed at build time, live at runtime: the saved `$metadata` gives the `.as` models and the
TypeScript types an app is built against; at runtime both hosts read the live `$metadata` (its
value-help documents included) and run on it. The generated classes become the live
declarations, so every import is live.

Two ways to use an OData service:

- **In the browser.** `@atscript/odata-client` exposes the client interface that
  [atscript-ui](https://ui.atscript.dev) consumes, backed by direct OData calls.
- **Through a Moost server.** `@atscript/db-odata` plugs the service into
  [atscript-db](https://db.atscript.dev), so the standard REST controllers re-serve it. The server
  signs its own users in and connects to the service as a technical user.

## Documentation

[odata.atscript.dev](https://odata.atscript.dev)

## AI agent skill

An integrator-facing skill for AI coding agents (Claude Code, Cursor, Codex and others) lives in [`skills/atscript-odata`](skills/atscript-odata/SKILL.md). It installs with:

```bash
npx skills add moostjs/atscript-odata
```

## Development

```bash
vp install        # install dependencies
vp run ready      # format, lint, test, build
vp run build      # build all packages
vp run test       # test all packages
vp run docs:dev   # docs site
```

## License

MIT

---

SAP, SAP S/4HANA and the other SAP products named here are trademarks or registered trademarks of SAP SE (or an SAP affiliate company) in Germany and other countries. Atscript OData is not affiliated with or endorsed by SAP SE.
