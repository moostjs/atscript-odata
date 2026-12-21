import { copyFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, describe, expect, it } from "vite-plus/test";

import type { ServiceModel } from "../../edm/model";
import { parseMetadata } from "../../edm/parse";
import { valueHelpReferences } from "../../edm/value-help";
import { planService } from "../../emit/plan";
import { pruneModel } from "../../emit/prune-model";
import { metadataDigest } from "../../live/digest";
import { odataPlugin } from "../../plugin";
import { compileDir, plainTempDir, removeTempDirs, tempDir } from "../emit/compile";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures/metadata");

/**
 * The whole chain on real `$metadata` documents, with the real parser: the plugin generates the
 * `.as` file and Atscript compiles it with no diagnostics and loads the generated module; the
 * model module holds the parsed model less its raw annotations, and knows every generated table.
 */
describe("odataPlugin on the metadata fixtures", () => {
  afterAll(removeTempDirs);

  const files = readdirSync(FIXTURES).filter((file) => file.endsWith(".xml"));

  it("has fixtures", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)("%s", async (file) => {
    const root = tempDir();
    mkdirSync(path.join(root, "src"));
    copyFileSync(path.join(FIXTURES, file), path.join(root, "src", file));
    const plugin = odataPlugin({ services: [{ name: "fixture", metadata: file }] });

    const compiled = await compileDir(path.join(root, "src"), plugin);
    expect(compiled.diagnostics).toEqual([]);
    const types = await compiled.load(file.replace(/\.xml$/, ".as"));
    // (loaded from a copy outside node_modules, where Node strips the types of a .ts file)
    const copy = path.join(plainTempDir(), "model.gen.ts");
    copyFileSync(path.join(root, "src", file.replace(/\.xml$/, ".model.gen.ts")), copy);
    const { model } = (await import(/* @vite-ignore */ pathToFileURL(copy).href)) as {
      model: ServiceModel;
    };
    const xml = readFileSync(path.join(FIXTURES, file), "utf8");
    const parsed = parseMetadata(xml);
    const { build, ...rest } = model;
    expect(rest).toEqual(pruneModel(parsed));
    // What the hosts compare the live documents with, and plan them by.
    expect(build).toEqual({
      service: "fixture",
      selected: planService(parsed, { service: "fixture" }).operations,
      metadata: metadataDigest(xml),
      valueHelps: Object.fromEntries(valueHelpReferences(parsed).map((ref) => [ref, null])),
    });

    for (const type of Object.values(types)) {
      if (type.metadata.has("db.table" as never)) {
        expect(type.metadata.get("db.space" as never)).toBe("fixture");
        const set = type.metadata.get("db.table" as never) as string;
        // The types and the model agree on the entity sets.
        expect(Object.keys(model.entitySets)).toContain(set);
      }
    }
  });
});
