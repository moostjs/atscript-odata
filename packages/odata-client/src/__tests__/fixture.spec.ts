import { readFileSync } from "node:fs";

import { afterAll, describe, expect, it } from "vite-plus/test";

import { buildRoasteryFixture, removeCompiled, ROASTERY_GENERATED } from "./compile";

afterAll(removeCompiled);

describe("the typed fixture of the type tests", () => {
  it("is what a build generates from its saved $metadata (regenerate it with the command in its atscript.config.ts)", async () => {
    const built = await buildRoasteryFixture();
    for (const file of ROASTERY_GENERATED) {
      const committed = readFileSync(new URL(`fixtures/roastery/${file}`, import.meta.url), "utf8");
      expect(committed, file).toBe(built[file]);
    }
  });
});
