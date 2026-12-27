import { defineConfig } from "vite-plus";

export default defineConfig({
  // The specs load generated controllers from `.tests-tmp`, which the tsconfig does not include:
  // Vite takes the decorator options from it only for the files it includes.
  oxc: { decorator: { legacy: true, emitDecoratorMetadata: true } },
  pack: {
    entry: ["src/index.ts", "src/client.ts"],
    dts: true,
    format: ["esm", "cjs"],
    deps: { neverBundle: [/^@atscript\//, /^@uniqu\//, /^@moostjs\//, /^@wooksjs\//, "moost"] },
  },
});
