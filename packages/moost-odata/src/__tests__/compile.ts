import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "@atscript/core";
import { dbPlugin } from "@atscript/db/plugin";
import { planService, printAs, type ServiceModel } from "@atscript/odata";
import {
  generateODataModels,
  odataPlugin,
  type TODataGenerationResult,
  type TODataPluginService,
} from "@atscript/odata/plugin";
import { tsPlugin } from "@atscript/typescript";
import ts from "typescript";

/**
 * Generated modules import `@atscript/typescript/utils`, so they are written where Node resolves
 * it: inside the package's `node_modules`.
 */
const SCRATCH = path.resolve(import.meta.dirname, "../../node_modules/.moost-odata-tests");

const created: string[] = [];

export function removeCompiled(): void {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export interface CompiledService {
  /** The directory holding `model.as`, `model.as.js`, `model.as.d.ts` and `atscript.d.ts`. */
  dir: string;
  /** What an application imports as `import * as sales from "./model.as"`. */
  exports: Record<string, unknown>;
}

/**
 * Compiles the `.as` file the OData plugin generates for a service, as a build does: the module
 * and its type declarations. For a model without `@ui.*` annotations (the UI plugin is not a
 * dependency of this package).
 */
export async function compileService(
  model: ServiceModel,
  service: string,
): Promise<CompiledService> {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(path.join(SCRATCH, "t-"));
  created.push(dir);
  writeFileSync(path.join(dir, "model.as"), printAs(planService(model, { service })));
  const builder = await build({
    rootDir: dir,
    plugins: [tsPlugin({ moduleExtension: ".as.js" }), dbPlugin(), odataPlugin()],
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
  await builder.write({ format: "dts" });
  const exports = (await import(pathToFileURL(path.join(dir, "model.as.js")).href)) as Record<
    string,
    unknown
  >;
  return { dir, exports };
}

/**
 * Type-checks a program written next to a compiled service, with the options of this package's
 * tsconfig, and returns the errors as `line: message`.
 */
export function typeErrors(
  compiled: Pick<CompiledService, "dir">,
  source: string,
  options: ts.CompilerOptions = {},
): string[] {
  const file = path.join(compiled.dir, "check.ts");
  writeFileSync(file, source);
  const program = ts.createProgram([file, path.join(compiled.dir, "atscript.d.ts")], {
    ...options,
    noEmit: true,
    strict: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    experimentalDecorators: true,
    skipLibCheck: true,
    types: ["node"],
  });
  return ts.getPreEmitDiagnostics(program).map((diagnostic) => {
    const line =
      diagnostic.file && diagnostic.start !== undefined
        ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1
        : 0;
    const where = diagnostic.file ? path.basename(diagnostic.file.fileName) : "";
    return `${where}:${line}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`;
  });
}

/**
 * Generated controllers modules are TypeScript with decorators: they are written outside
 * `node_modules`, where the test runner transforms what it imports.
 */
const GENERATED = path.resolve(import.meta.dirname, "../../.tests-tmp");

/** The package's own entry: what a generated controllers module imports as `@atscript/moost-odata`. */
const OWN_INDEX = path.resolve(import.meta.dirname, "../index.ts");

export interface GeneratedService {
  dir: string;
  /** What an application imports as `import * as sales from "./sales.as"`. */
  types: Record<string, unknown>;
  /** The model module: `model` and `ops`. */
  module: { model: ServiceModel; ops: Record<string, any> };
  /** The controllers module: the generated bases. */
  controllers: Record<string, any>;
  /** The generation result of the service. */
  result: TODataGenerationResult;
  /** The modules of the application's own `.as` files, by name. */
  own: Record<string, Record<string, unknown>>;
}

/**
 * Generates the `.as` file, the model module and the controllers module of a service from its
 * `$metadata` with the OData plugin, compiles the `.as` file and loads the modules, as an
 * application's build and server do. `sources` are `.as` files of the application beside it, by
 * name (`{ rules: "import { Order } from './sales' …" }`): compiled with it, loaded after it.
 */
export async function generateService(
  xml: string,
  service: Omit<TODataPluginService, "metadata">,
  sources: Record<string, string> = {},
): Promise<GeneratedService> {
  mkdirSync(GENERATED, { recursive: true });
  const dir = mkdtempSync(path.join(GENERATED, "t-"));
  created.push(dir);
  const name = service.name;
  writeFileSync(path.join(dir, `${name}.xml`), xml);
  const [result] = generateODataModels({
    root: dir,
    services: [{ controllers: true, ...service, metadata: `${name}.xml` }],
  });
  for (const [file, text] of Object.entries(sources)) {
    writeFileSync(path.join(dir, `${file}.as`), text);
  }
  const builder = await build({
    rootDir: dir,
    plugins: [tsPlugin({ moduleExtension: ".as.js" }), dbPlugin(), odataPlugin()],
    unknownAnnotation: "error",
  });
  const load = (file: string): Promise<Record<string, unknown>> =>
    import(pathToFileURL(path.join(dir, `${file}.as.js`)).href);
  const errors = [...(await builder.diagnostics()).values()].flat();
  const error = errors.find((message) => Number(message.severity) === 1);
  if (error) throw new Error(`The models do not compile: ${error.message}`);
  await builder.write({ format: "js" });
  await builder.write({ format: "dts" });
  const types = await load(name);
  const own: GeneratedService["own"] = {};
  for (const file of Object.keys(sources)) own[file] = await load(file);
  const module = (await import(
    /* @vite-ignore */ path.join(dir, `${name}.model.gen.ts`)
  )) as GeneratedService["module"];
  let controllers: GeneratedService["controllers"] = {};
  if (result!.controllers) {
    const file = result!.controllers.output;
    const text = readFileSync(file, "utf8")
      .replace(`from "./${name}.as";`, `from "./${name}.as.js";`)
      .replace('from "@atscript/moost-odata";', `from ${JSON.stringify(OWN_INDEX)};`);
    writeFileSync(file, text);
    controllers = (await import(/* @vite-ignore */ file)) as GeneratedService["controllers"];
  }
  return { dir, types, module, controllers, result: result!, own };
}
