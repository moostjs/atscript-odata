# Live metadata

Typed at build time, live at runtime. The saved `$metadata` gives the `.as` models and TS types; at runtime both hosts read the live `$metadata` (value-help documents included) and run on it. The generated module's own classes become the live declarations: every import is live once the host is connected.

## Quick start

```ts
// atscript.config.ts: name the language the file was saved in
odataPlugin({ services: [{ name: "sales", metadata: "odata/sales.xml", language: "EN" }] });

// browser: src/main.ts
const odata = createODataClientFactory({
  services: [{ baseUrl: "/sap/opu/odata/sap/ZDEMO_ORDERS_SRV", model, types: sales }],
});
setDefaultClientFactory(odata);
odata.connect().then(() => createApp(App).mount("#app"), showStartError);

// Moost server: src/server/main.ts
const space = createODataSpace({
  baseUrl,
  model,
  types: sales,
  init: basicAuth({ user, password }),
});
provideDbSpace(space, "sales"); // … @TableController(sales.Order, …) controllers …
await space.connect();
await app.init();
```

## Connect

| Live documents vs `model.build` digests                                                     | Path                                                                                                                                            |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| all equal, and every document the build could not read still cannot be read                 | **fast**: nothing parsed or rebuilt, compiled classes as they are                                                                               |
| the same, but value-help documents failed twice in passing (no answer, `408`, `429`, `5xx`) | **fast**: they count as unchanged, pickers kept; the server's drift report names them                                                           |
| anything else                                                                               | **slow**: parse + plan as at build time, rebuild the generated classes in place, replay the app's `annotate` changes; server only: report drift |

`model.build` (`service`, `entitySets?`, `selected` operations, `language?`, `metadata` digest, `valueHelps` digests, `null` = not saved) is written by the generator; never write it. Digests ignore line ends, a BOM and whitespace between tags.

## Browser: live as it is

The browser runs on whatever the live service has: no drift report, no diff against the saved model, nothing hidden, nothing logged. The registration has no `onDrift`; `factory.connect()` connections have no `drift`. The slow path's code (the `$metadata` parser) is a chunk of its own, loaded only when needed. Live-only properties, sets and writes show up in `meta()`, tables and forms. Code that uses a property the live service dropped fails at runtime (a read naming it: `ClientError` 400, entry `UNKNOWN_FIELD`). To find such code, re-fetch the `$metadata` and rebuild: `tsc` names the uses.

## Drift report (Moost server only)

`space.connect()` warns once through the space's `logger`, else `console.warn`. `onDrift(drift, message)` in `createODataSpace` replaces it; `space.connection.drift` holds it. Lists entity sets gone/added (VH sets as `<vh service>/<Set>`), sets allowing fewer writes, properties added/removed, changes (`Order.Name: expect.maxLength 40 → 60`), `annotate` changes not carried over, operations added/removed/incompatible (the server refuses the latter two `404` / `500`, see [operations.md](operations.md)), value-help documents that could not be read with the reason (`drift.unreadable`; also reported on the fast path). Label changes are NOT drift: labels are simply live. Own host: `createODataSource` computes drift only when given `onDrift`.

## Rules

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Set `language`** per service (plugin option, or `atscript-odata fetch --language EN`, which writes it into the manifest). Every metadata read asks for it as `sap-language` + `Accept-Language`. Unset: nothing sent, labels follow the caller, the `.as` ends with a note. Saved from a signed-in browser: set `language` to that session's language.                                                                                                                                                                                                                                                      |
| 2   | **Connect before use.** A type used before the connection is the saved one, and Atscript UI caches facts per type object: browser `await odata.connect()` before mount; server `await space.connect()` before `app.init()`.                                                                                                                                                                                                                                                                                                                                                                                   |
| 3   | **Pass the whole generated module** as `types` (`import * as sales`), after importing your `annotate` files.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 4   | **`annotate X as Y` copies that annotate properties** must be listed in `copies: [Y]` of the registration/space; a copy without property entries follows by itself.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 5   | **Own declarations that `extends` a generated interface or reference one of its properties** (`Order.OrderId`) keep the saved structure — **except a view** (`@db.view.for Order` + `extends Order`): on the slow path it follows the live `Order` (live-only properties appear, dropped ones go, inherited fields are the live ones, own host fields stay; an `annotate` change of an inherited field is written on the live field again). Browser: at connect / first serve. Moost server: in `space.getView` once connected → get views after `space.connect()`; one got before keeps the saved structure. |
| 6   | **One live version per generated module per process.** A second registration/space over the same module reading other documents throws. Tests: fresh module import per test file.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 7   | **RAP v4 cost**: one read per value-help document on every connect (every page load, every server start). A passing failure is read once more, then the saved document stands in; `401`/`403`/`404` leaves its fields without a value help.                                                                                                                                                                                                                                                                                                                                                                   |
| 8   | **Save with the CLI or the raw response.** A hand-saved file whose bytes differ beyond whitespace is always on the slow path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 9   | **The server reads once, at start**: restart it to pick up a changed service. A failed read rejects `space.connect()`: the app does not start. Browser: a failed read is not kept, the next call reads again.                                                                                                                                                                                                                                                                                                                                                                                                 |
| 10  | **`types` need the generated `model`** (its `model.build` records the build); a model without it (by hand, `parseMetadata`) is refused with `types`: generate both with `asc`.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 11  | **Gone/changed live**: browser: a set the live service lacks → `ClientError` 404 `NOT_FOUND`, a dropped property fails where code names it; nothing warns. Server: see [server.md](server.md) rules 11-12.                                                                                                                                                                                                                                                                                                                                                                                                    |
| 12  | **Server data calls** send `Accept-Language: <language>` (unless `init` sets one); browser data calls send Atscript UI's locale.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## Key imports

```ts
import { createODataClientFactory } from "@atscript/odata-client"; // browser host
import { createODataSpace } from "@atscript/db-odata"; // Moost server host
import { createODataSource, driftMessage, isNoDrift, metadataDigest } from "@atscript/odata"; // own host
import type { ODataConnection, ODataDrift, ServiceModelBuild } from "@atscript/odata";
```

## References

| Domain            | File                                         | When                                                    |
| ----------------- | -------------------------------------------- | ------------------------------------------------------- |
| Generating models | [generating-models.md](generating-models.md) | `language` option, `fetch --language`, the model module |
| Browser client    | [browser-client.md](browser-client.md)       | Registration options, `factory.connect()`, failures     |
| Server            | [server.md](server.md)                       | `space.connect()`, sets gone or no longer writable live |
| Errors            | [errors.md](errors.md)                       | What a failed `$metadata` read looks like on each host  |

## See also

- https://odata.atscript.dev/guide/live-metadata · https://odata.atscript.dev/api/odata#live-metadata
