import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: ["src/index.ts", "src/plugin.ts", "src/cli.ts"],
    dts: true,
    format: ["esm", "cjs"],
    // One file per module: an app's bundler then leaves what the package loads with `import()`
    // (`src/live/slow-path.ts`, the $metadata parser with it) out of the first chunk. In a shared
    // chunk it would come along with the engine.
    unbundle: true,
    deps: { neverBundle: [/^@atscript\//, /^@uniqu\//] },
    inputOptions: {
      onwarn(warning, defaultHandler) {
        if (warning.code === "MIXED_EXPORTS") return;
        defaultHandler(warning);
      },
    },
  },
});
