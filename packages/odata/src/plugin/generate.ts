import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { answersTo } from "../edm/operations";
import { parseMetadata, type ParseWarning } from "../edm/parse";
import { mergeValueHelps, valueHelpReferences } from "../edm/value-help";
import type { ValueHelpDocument } from "../edm/value-help-document";
import { planService } from "../emit/plan";
import { printAs } from "../emit/print-as";
import { printControllersModule, type PrintedControllers } from "../emit/print-controllers";
import { printModelModule } from "../emit/print-model";
import { pruneByPlan } from "../emit/prune-model";
import type { SkippedItem } from "../emit/types";
import { digestOf, metadataDigest } from "../live/digest";
import { readValueHelpManifest, valueHelpPathsOf } from "./manifest";

/** One OData service to generate Atscript models for. */
export interface TODataPluginService {
  /**
   * Name of the service in your application. It is written as `@db.space` on every entity set
   * interface (the name a Moost server registers the space under, `provideDbSpace(space, name)`)
   * and is the URL segment of the browser client. `default`, the space of the application's own
   * database, is refused.
   */
  name: string;
  /**
   * Path of the saved `$metadata` document (EDMX). A relative path, here and in `output` and
   * `model`, is taken from the Atscript `rootDir`, or from `root` when the plugin has one.
   */
  metadata: string;
  /**
   * Path of the generated `.as` file. Defaults to the metadata path with the extension replaced
   * by `.as`. It must be inside the Atscript `rootDir` to be compiled.
   */
  output?: string;
  /**
   * Limits generation to these entity sets and everything their interfaces reference (base,
   * complex and enumeration types, foreign key and navigation targets, value help targets).
   */
  entitySets?: string[];
  /**
   * The generated TypeScript module holding the service model (`export const model: ServiceModel`,
   * also the default export): what the query, codec and service layers need at runtime, so an
   * application ships neither the `$metadata` XML nor a parser. A path; by default next to the
   * `.as` file, as `<name>.model.gen.ts`. `false` writes none.
   *
   * The model is limited to `entitySets` the same way the types are.
   */
  model?: string | false;
  /**
   * Saved value-help documents (OData v4 `Common.ValueListReferences`, as SAP RAP serves value
   * helps): for each reference URL as the `$metadata` writes it, the path of the saved
   * `$metadata` document it points to. A property with references takes its value help from the
   * document of its first one; the types get the value-help entity sets it binds, and the model
   * module their models and roots. A reference with no document here, or with one that is
   * missing, unreadable or holds no mapping for the property, leaves the property without a
   * value help and is listed at the end of the `.as` file; it fails nothing.
   *
   * Not needed for documents saved by `atscript-odata fetch`: their manifest beside the metadata
   * file (`sales.xml` → `sales.value-helps.json`) is read by itself. An entry here wins over the
   * manifest's entry for the same reference.
   */
  valueHelps?: Record<string, string>;
  /**
   * The language the `$metadata` (and its value-help documents) was saved in, as the service
   * takes it: an SAP language code (`EN`, `DE`) or a language tag (`en`). The hosts read the live
   * `$metadata` in it (`sap-language` and `Accept-Language`), so its labels stay in this language
   * and the saved documents match the live ones. Default: the one `atscript-odata fetch
   * --language` wrote to the manifest. Without one, the live documents come in whatever language
   * the service picks for the caller.
   */
  language?: string;
  /**
   * Operations (function imports, functions, actions) to leave out of the `.as` types, the
   * model module's `ops` handles and its model: their import, local or qualified names. Draft
   * lifecycle operations are always left out. A name the service does not have fails the build.
   */
  operations?: { exclude?: string[] };
  /**
   * Writes the controllers module (`<name>.controllers.gen.ts` beside the `.as` file) for a Moost
   * server: a base class per entity set with operations bound to its type (their moost-db db
   * actions) and, when the service has unbound operations, the service's operations base (one
   * POST route each). Applications extend these classes, never edit them. Needs the model module
   * (`model` not `false`). Off by default.
   *
   * - `output`: the path of the module; default `<output without .as>.controllers.gen.ts`.
   * - `writable`: entity sets whose base extends `ODataTableController` (the write routes too);
   *   every other base extends `ODataReadableController`, so no write route appears that you did
   *   not choose. A name the service does not have fails the build.
   */
  controllers?: boolean | { output?: string; writable?: string[] };
}

export interface TODataGenerateOptions {
  /**
   * Absolute directory the relative paths of the services are taken from. Required unless every
   * path is absolute.
   */
  root?: string;
  services?: TODataPluginService[];
}

/** What generation did for one service. */
export interface TODataGenerationResult {
  service: string;
  /** Absolute path of the metadata document. */
  metadata: string;
  /** Absolute path of the generated `.as` file. */
  output: string;
  /** Whether the file was written: `false` when it already held the same content. */
  written: boolean;
  /** The model module, unless the service switched it off. */
  model?: {
    /** Absolute path of the generated TypeScript module. */
    output: string;
    /** Whether the module was written: `false` when it already held the same content. */
    written: boolean;
  };
  /** The controllers module, when the service asks for one (`controllers`). */
  controllers?: {
    /** Absolute path of the generated TypeScript module. */
    output: string;
    /** Whether the module was written: `false` when it already held the same content. */
    written: boolean;
    /** Every db action of the set bases: a regeneration that adds routes shows here. */
    actions: { entitySet: string; route: string; operation: string; level: "rows" | "table" }[];
    /** Every route of the operations base. */
    operations: { route: string; operation: string }[];
  };
  /** What the service model holds that the generated types do not express. */
  skipped: SkippedItem[];
  /** What the metadata parser tolerated instead of failing on. */
  warnings: ParseWarning[];
}

interface ResolvedService {
  options: TODataPluginService;
  metadata: string;
  output: string;
  /** Path of the model module, when one is written. */
  model?: string;
  /** The controllers module, when one is written. */
  controllers?: { output: string; writable: string[] };
  /** Absolute path of each value-help document, by reference. */
  valueHelps: [reference: string, file: string][];
  /** The language the documents were saved in: the option, else the manifest's. */
  language?: string;
}

/** Remembers, per output file, the metadata it was last generated from. */
export type TODataGenerationCache = Map<string, { stamp: string; result: TODataGenerationResult }>;

/** The `.as` file of a service as its options give it: relative to the root, or absolute. */
function asFileOf(service: TODataPluginService): string {
  return service.output ?? service.metadata.replace(/\.[^./\\]*$/, "").concat(".as");
}

/**
 * A path as a glob that matches it literally: Atscript reads `generated` with minimatch. A
 * backslash escapes where paths take `/` only; on Windows, where `\` separates, a character class
 * (a brace pair with a comma inside then still expands).
 */
function literalGlob(file: string): string {
  return path.sep === "\\"
    ? file.replace(/[?*()[\]{}]/g, "[$&]")
    : file.replace(/[?*()[\]{}\\]/g, "\\$&");
}

/**
 * The `.as` files generation writes, for the Atscript config's `generated`: absolute with a
 * `root`, else as the services give them (a relative path is taken from the Atscript `rootDir`,
 * as there), each escaped to match itself only. Never throws: a broken service fails the build
 * later, in generation.
 */
export function generatedAsFiles(options: TODataGenerateOptions): string[] {
  const { root, services = [] } = options;
  return services
    .filter((service) => service.output || service.metadata)
    .map((service) =>
      literalGlob(root === undefined ? asFileOf(service) : path.resolve(root, asFileOf(service))),
    );
}

function resolveServices(options: TODataGenerateOptions): ResolvedService[] {
  const { root, services = [] } = options;
  if (root !== undefined && !path.isAbsolute(root)) {
    throw new Error(
      `@atscript/odata: "root" must be an absolute path, got "${root}". Pass a directory such as import.meta.dirname of your Atscript config, or leave it out to use the Atscript rootDir.`,
    );
  }
  const resolve = (file: string, service: TODataPluginService) => {
    if (path.isAbsolute(file)) return path.normalize(file);
    if (root === undefined) {
      throw new Error(
        `@atscript/odata: service "${service.name}" uses the relative path "${file}", which needs a "root" to be taken from`,
      );
    }
    return path.resolve(root, file);
  };

  const outputs = new Map<string, string>();
  return services.map((service) => {
    if (!service.name) throw new Error('@atscript/odata: every service needs a "name"');
    if (service.name === "default") {
      // `@db.space 'default'` would put the service's types into the app's own default space.
      throw new Error(
        '@atscript/odata: a service cannot be named "default": its types carry the name as @db.space, and "default" is the space of the application\'s own database; choose another name',
      );
    }
    if (!service.metadata) {
      throw new Error(`@atscript/odata: service "${service.name}" needs a "metadata" path`);
    }
    const metadata = resolve(service.metadata, service);
    const output = resolve(asFileOf(service), service);
    if (!output.endsWith(".as")) {
      throw new Error(
        `@atscript/odata: the output of service "${service.name}" must be a .as file, got "${output}"`,
      );
    }
    if (output === metadata) {
      throw new Error(
        `@atscript/odata: service "${service.name}" would overwrite its metadata file "${metadata}"; set "output"`,
      );
    }
    const model =
      service.model === false
        ? undefined
        : resolve(service.model ?? output.replace(/\.as$/, ".model.gen.ts"), service);
    if (model === metadata || model === output) {
      throw new Error(
        `@atscript/odata: the model module of service "${service.name}" would overwrite "${model}"; set "model" to another path`,
      );
    }
    let controllers: ResolvedService["controllers"];
    if (service.controllers) {
      if (model === undefined) {
        throw new Error(
          `@atscript/odata: service "${service.name}" asks for \`controllers\`, which import the model module's operation handles: leave \`model\` on`,
        );
      }
      const own = typeof service.controllers === "object" ? service.controllers : {};
      const file = resolve(own.output ?? output.replace(/\.as$/, ".controllers.gen.ts"), service);
      if (file === metadata || file === output || file === model) {
        throw new Error(
          `@atscript/odata: the controllers module of service "${service.name}" would overwrite "${file}"; set \`controllers.output\` to another path`,
        );
      }
      controllers = { output: file, writable: own.writable ?? [] };
    }
    for (const [file, option] of [
      [output, "output"],
      [model, "model"],
      [controllers?.output, "controllers.output"],
    ] as const) {
      if (file === undefined) continue;
      const other = outputs.get(file);
      if (other !== undefined) {
        throw new Error(
          `@atscript/odata: services "${other}" and "${service.name}" both write "${file}"; give one of them another "${option}"`,
        );
      }
      outputs.set(file, service.name);
    }
    let saved: ReturnType<typeof readValueHelpManifest>;
    const { manifest } = valueHelpPathsOf(metadata);
    try {
      saved = readValueHelpManifest(manifest);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `@atscript/odata: the value-help manifest of service "${service.name}" cannot be read: ${manifest}: ${reason}`,
        { cause: error },
      );
    }
    const explicit = Object.entries(service.valueHelps ?? {}).map(
      ([reference, file]) => [reference, resolve(file, service)] as [string, string],
    );
    const valueHelps = Object.entries({ ...saved?.valueHelps, ...Object.fromEntries(explicit) });
    const language = (service.language ?? saved?.language) || undefined;
    return { options: service, metadata, output, model, controllers, valueHelps, language };
  });
}

function writeAtomic(target: string, content: string): void {
  mkdirSync(path.dirname(target), { recursive: true });
  // Unique per call: two generations may run at once in one process (several bundler compilers).
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, content);
    renameSync(tmp, target);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

/** How a module at `from` imports the file `to`: relative, `/` between segments. */
function importPath(from: string, to: string): string {
  const relative = path.relative(path.dirname(from), to).split(path.sep).join("/");
  return relative.startsWith(".") ? relative : `./${relative}`;
}

/** Writes `content` unless the file already holds it. Says whether it wrote. */
export function writeIfChanged(target: string, content: string): boolean {
  let existing: string | undefined;
  try {
    existing = readFileSync(target, "utf8");
  } catch {
    // not generated yet
  }
  if (existing === content) return false;
  writeAtomic(target, content);
  return true;
}

/** The saved value-help documents by reference; one that cannot be read says why. */
function readValueHelps(
  files: [reference: string, file: string][],
): Record<string, ValueHelpDocument> {
  const documents: Record<string, ValueHelpDocument> = {};
  for (const [reference, file] of files) {
    try {
      documents[reference] = readFileSync(file, "utf8");
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      documents[reference] = { error: `${file}: ${reason}` };
    }
  }
  return documents;
}

/** The modification time and size of a file, which the cache compares; `null` when it is missing. */
function fileStamp(file: string): [mtime: number, size: number] | null {
  try {
    const { mtimeMs, size } = statSync(file);
    return [mtimeMs, size];
  } catch {
    return null;
  }
}

/** The trailer's note for a service that names no language. */
const NO_LANGUAGE =
  "No `language` is set for this service: the hosts read the live $metadata in whatever language the service picks for each caller. Set the language this file was saved in (`language` of the service in the OData plugin).";

function generateService(
  service: ResolvedService,
  cache?: TODataGenerationCache,
): TODataGenerationResult {
  const { options, metadata, output } = service;
  const own = fileStamp(metadata);
  if (!own) {
    throw new Error(
      `@atscript/odata: metadata file of service "${options.name}" not found: ${metadata}`,
    );
  }
  const stamp = JSON.stringify([
    metadata,
    ...own,
    options.name,
    options.entitySets,
    options.operations,
    service.model,
    service.controllers,
    service.language,
    service.valueHelps.map(([reference, file]) => [reference, file, fileStamp(file)]),
  ]);
  const cached = cache?.get(output);
  if (
    cached?.stamp === stamp &&
    existsSync(output) &&
    (service.model === undefined || existsSync(service.model)) &&
    (service.controllers === undefined || existsSync(service.controllers.output))
  ) {
    const { result } = cached;
    return {
      ...result,
      written: false,
      ...(result.model ? { model: { ...result.model, written: false } } : {}),
      ...(result.controllers ? { controllers: { ...result.controllers, written: false } } : {}),
    };
  }

  const warnings: ParseWarning[] = [];
  let content: string;
  let modelModule: string | undefined;
  let controllersModule: PrintedControllers | undefined;
  let skipped: SkippedItem[];
  try {
    const xml = readFileSync(metadata, "utf8");
    const parsed = parseMetadata(xml, { onWarning: (warning) => warnings.push(warning) });
    const documents = readValueHelps(service.valueHelps);
    const model = mergeValueHelps(parsed, documents);
    const exclude = options.operations?.exclude;
    for (const name of exclude ?? []) {
      if (!model.operations.some((op) => answersTo(op, name))) {
        throw new Error(
          `Operation "${name}" of \`operations.exclude\` is not part of service "${options.name}"`,
        );
      }
    }
    for (const name of service.controllers?.writable ?? []) {
      if (!Object.hasOwn(model.entitySets, name)) {
        throw new Error(
          `Entity set "${name}" of \`controllers.writable\` is not part of service "${options.name}"`,
        );
      }
    }
    // The plan's options, which the build record keeps.
    const selection = {
      service: options.name,
      ...(options.entitySets ? { entitySets: options.entitySets } : {}),
      ...(exclude ? { operations: { exclude } } : {}),
    };
    const plan = planService(model, selection);
    content = printAs(plan, {
      notes: service.language ? [] : [NO_LANGUAGE],
      source: importPath(output, metadata),
    });
    skipped = plan.skipped;
    if (service.model !== undefined) {
      const pruned = pruneByPlan(model, plan, selection.entitySets);
      pruned.build = {
        ...selection,
        selected: plan.operations,
        ...(service.language ? { language: service.language } : {}),
        metadata: metadataDigest(xml),
        valueHelps: Object.fromEntries(
          valueHelpReferences(parsed).map((reference) => [
            reference,
            digestOf(documents[reference]),
          ]),
        ),
      };
      modelModule = printModelModule(pruned, options.name, {
        plan,
        types: importPath(service.model, output),
        source: importPath(service.model, metadata),
      });
      if (service.controllers) {
        const from = service.controllers.output;
        controllersModule = printControllersModule(plan, model, {
          types: importPath(from, output),
          model: importPath(from, service.model).replace(/\.ts$/, ""),
          writable: service.controllers.writable,
          source: importPath(from, metadata),
        });
      }
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `@atscript/odata: cannot generate models of service "${options.name}" from ${metadata}: ${reason}`,
      { cause: error },
    );
  }

  const result: TODataGenerationResult = {
    service: options.name,
    metadata,
    output,
    written: writeIfChanged(output, content),
    ...(service.model !== undefined && modelModule !== undefined
      ? { model: { output: service.model, written: writeIfChanged(service.model, modelModule) } }
      : {}),
    ...(service.controllers && controllersModule
      ? {
          controllers: {
            output: service.controllers.output,
            written: writeIfChanged(service.controllers.output, controllersModule.text),
            actions: controllersModule.actions,
            operations: controllersModule.operations,
          },
        }
      : {}),
    skipped,
    warnings,
  };
  cache?.set(output, { stamp, result });
  return result;
}

/**
 * Generates the `.as` file and the model module of every configured service from its saved
 * `$metadata`. A file is written only when its content changes, so watchers see no event for an
 * unchanged model.
 *
 * With a `cache`, a service whose metadata file has not changed since the cache last saw it is
 * not read again.
 */
export function generateODataModels(
  options: TODataGenerateOptions,
  cache?: TODataGenerationCache,
): TODataGenerationResult[] {
  return resolveServices(options).map((service) => generateService(service, cache));
}
