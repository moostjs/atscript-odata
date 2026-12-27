import { defineConfig } from "vite-plus";

export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  fmt: {
    ignorePatterns: [
      "**/*.as.d.ts",
      "**/atscript.d.ts",
      "**/*.gen.ts",
      "**/dist/**",
      "**/fixtures/**",
    ],
  },
  lint: {
    ignorePatterns: ["**/*.as", "**/*.as.d.ts", "**/atscript.d.ts", "**/dist/**", "docs/**"],
    categories: {
      correctness: "error",
      suspicious: "warn",
      perf: "warn",
      style: "off",
      pedantic: "off",
      restriction: "off",
      nursery: "off",
    },
    options: { typeAware: true, typeCheck: true },
    rules: {
      "no-underscore-dangle": "off",
      "no-unsafe-type-assertion": "off",
      "no-await-in-loop": "off",
      "no-new": "off",
      "no-unnecessary-type-assertion": "off",
      "no-misused-spread": "off",
      "no-shadow": "off",
    },
    overrides: [
      {
        // `void rows[0]!.typo` under `@ts-expect-error` reads a value only for its type
        files: ["**/__tests__/**"],
        rules: { "no-meaningless-void-operator": "off" },
      },
    ],
  },
});
