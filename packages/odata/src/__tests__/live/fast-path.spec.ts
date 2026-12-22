import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

const SRC = path.resolve(import.meta.dirname, "../..");

/** The modules `file` loads with it: its imports and re-exports of values, not `import()`. */
function staticImports(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const found = text.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+"(\.[^"]+)";/gm);
  return [...found].map(([, target]) => {
    const base = path.resolve(path.dirname(file), target!);
    return existsSync(`${base}.ts`) ? `${base}.ts` : path.join(base, "index.ts");
  });
}

/** Every module of the package that loads with the given ones, relative to `src`. */
function loadedWith(...entries: string[]): Set<string> {
  const seen = new Set<string>();
  const queue = entries.map((entry) => path.join(SRC, entry));
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    const name = path.relative(SRC, file).split(path.sep).join("/");
    if (seen.has(name)) continue;
    seen.add(name);
    queue.push(...staticImports(file));
  }
  return seen;
}

describe("the fast path", () => {
  it("loads nothing of the slow one: not the parser, the value-help merge, the builder, the drift", () => {
    const loaded = loadedWith(
      "live/source.ts",
      "operations/run.ts",
      "service/index.ts",
      "declared.ts",
    );
    expect(loaded).toContain("query/read.ts");
    const slow = [
      "live/slow-path.ts",
      "live/rebuild.ts",
      "live/rebase.ts",
      "live/overlay.ts",
      "live/drift.ts",
      "live/findings.ts",
      "edm/parse.ts",
      "edm/xml.ts",
      "edm/value-help.ts",
      "emit/build-types.ts",
      "operations/verdict.ts",
    ];
    expect(slow.filter((name) => loaded.has(name))).toEqual([]);
    // The list is of modules that exist, and that load with the slow path.
    expect([...loadedWith("live/slow-path.ts")]).toEqual(expect.arrayContaining(slow));
  });
});
