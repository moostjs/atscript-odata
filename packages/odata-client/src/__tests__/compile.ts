import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "@atscript/core";
import { dbPlugin } from "@atscript/db/plugin";
import { planService, printAs, type ServiceModel } from "@atscript/odata";
import { odataPlugin } from "@atscript/odata/plugin";
import { tsPlugin } from "@atscript/typescript";
import uiPlugin from "@atscript/ui/plugin";

/**
 * Generated modules import `@atscript/typescript/utils`, so they are written where Node resolves
 * it: inside the package's `node_modules`.
 */
const SCRATCH = path.resolve(import.meta.dirname, "../../node_modules/.odata-client-tests");

const created: string[] = [];

export function removeCompiled(): void {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/**
 * The module the Atscript compiler produces from the `.as` file the OData plugin generates for a
 * service: what an application imports as `import * as sales from "./sales.as"`. `edit` changes the
 * text of the file before it is compiled.
 */
export async function compileService(
  model: ServiceModel,
  service: string,
  edit = (as: string) => as,
): Promise<Record<string, unknown>> {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(path.join(SCRATCH, "t-"));
  created.push(dir);
  writeFileSync(path.join(dir, "model.as"), edit(printAs(planService(model, { service }))));
  const builder = await build({
    rootDir: dir,
    plugins: [tsPlugin({ moduleExtension: ".as.js" }), dbPlugin(), uiPlugin(), odataPlugin()],
    unknownAnnotation: "error",
  });
  const errors: string[] = [];
  for (const [, messages] of await builder.diagnostics()) {
    for (const message of messages) {
      if (Number(message.severity) === 1) errors.push(message.message);
    }
  }
  if (errors.length > 0) throw new Error(`The generated model does not compile: ${errors[0]}`);
  await builder.write({ format: "js" });
  return (await import(pathToFileURL(path.join(dir, "model.as.js")).href)) as Record<
    string,
    unknown
  >;
}

/** What the OData plugin generates for a saved `$metadata`, as an application imports it. */
export interface GeneratedService {
  /** The `.as` module: `import * as sales from "./sales.as"`. */
  types: Record<string, unknown>;
  /** The model module's model, with its build record. */
  model: ServiceModel;
}

/**
 * Runs the OData plugin over a saved `$metadata` (`xml`) the way an application's build does, as
 * the service `service` saved in `language`, compiles the `.as` file and loads both modules
 * afresh.
 */
export async function generateService(
  xml: string,
  service: string,
  language?: string,
): Promise<GeneratedService> {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(path.join(SCRATCH, "g-"));
  created.push(dir);
  writeFileSync(path.join(dir, "svc.xml"), xml);
  const plugin = odataPlugin({
    services: [{ name: service, metadata: "svc.xml", ...(language ? { language } : {}) }],
  });
  const builder = await build({
    rootDir: dir,
    plugins: [tsPlugin({ moduleExtension: ".as.js" }), dbPlugin(), uiPlugin(), plugin],
    unknownAnnotation: "error",
  });
  await builder.write({ format: "js" });
  const types = (await import(pathToFileURL(path.join(dir, "svc.as.js")).href)) as Record<
    string,
    unknown
  >;
  // The model module is TypeScript: loaded from a copy outside node_modules, where Node strips
  // the types.
  const plain = mkdtempSync(path.join(tmpdir(), "odata-client-model-"));
  created.push(plain);
  const copy = path.join(plain, "model.gen.ts");
  copyFileSync(path.join(dir, "svc.model.gen.ts"), copy);
  const { model } = (await import(pathToFileURL(copy).href)) as { model: ServiceModel };
  return { types, model };
}

/** The files of the type tests' fixture (`fixtures/roastery`) a build generates. */
export const ROASTERY_GENERATED = [
  "roastery.as",
  "roastery.model.gen.ts",
  "roastery.as.d.ts",
  "coffee-row.as.d.ts",
  "metrics.as",
  "metrics.model.gen.ts",
  "metrics.as.d.ts",
  "atscript.d.ts",
] as const;

/**
 * What a build generates from the saved `$metadata` documents of the type tests' fixture and its
 * view (`coffee-row.as`), as its `atscript.config.ts` does: each of {@link ROASTERY_GENERATED} by
 * name.
 */
export async function buildRoasteryFixture(): Promise<Record<string, string>> {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(path.join(SCRATCH, "f-"));
  created.push(dir);
  for (const file of ["roastery.xml", "metrics.xml", "coffee-row.as"]) {
    copyFileSync(new URL(`fixtures/roastery/${file}`, import.meta.url), path.join(dir, file));
  }
  const plugin = odataPlugin({
    services: [
      { name: "roastery", metadata: "roastery.xml", language: "EN" },
      { name: "metrics", metadata: "metrics.xml" },
    ],
  });
  const builder = await build({
    rootDir: dir,
    plugins: [tsPlugin(), dbPlugin(), uiPlugin(), plugin],
  });
  await builder.write({ format: "dts" });
  return Object.fromEntries(
    ROASTERY_GENERATED.map((file) => [file, readFileSync(path.join(dir, file), "utf8")]),
  );
}
