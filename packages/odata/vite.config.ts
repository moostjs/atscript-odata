import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: ["src/index.ts", "src/plugin.ts", "src/cli.ts"],
    dts: true,
    format: ["esm", "cjs"],
    deps: { neverBundle: [/^@atscript\//, /^@uniqu\//] },
    inputOptions: {
      onwarn(warning, defaultHandler) {
        if (warning.code === "MIXED_EXPORTS") return;
        defaultHandler(warning);
      },
    },
  },
});
