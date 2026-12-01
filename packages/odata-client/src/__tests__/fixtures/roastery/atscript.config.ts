// The typed fixture of the type tests (`*.test-d.ts` of the hosts): the public demo service's saved
// $metadata, a synthetic one of 64-bit counters (`metrics.xml`, Edm.Int64), and what an
// application's build generates from them. Regenerate after an emitter change,
// from the repo root, with @atscript/odata built:
//   packages/odata-client/node_modules/.bin/asc -c packages/odata-client/src/__tests__/fixtures/roastery/atscript.config.ts -f dts
import { defineConfig } from "@atscript/core";
import dbPlugin from "@atscript/db/plugin";
import odataPlugin from "@atscript/odata/plugin";
import ts from "@atscript/typescript";
import uiPlugin from "@atscript/ui/plugin";

export default defineConfig({
  rootDir: ".",
  plugins: [
    ts(),
    dbPlugin(),
    uiPlugin(),
    odataPlugin({
      services: [
        { name: "roastery", metadata: "roastery.xml", language: "EN" },
        { name: "metrics", metadata: "metrics.xml" },
      ],
    }),
  ],
});
