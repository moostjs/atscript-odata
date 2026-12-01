import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: ["src/index.ts", "src/vite.ts"],
    dts: true,
    format: ["esm", "cjs"],
    deps: {
      neverBundle: [/^@atscript\//, /^@uniqu\//, /^@moostjs\//, /^@wooksjs\//, "moost", "vite"],
    },
  },
});
