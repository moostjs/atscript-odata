import type { TAtscriptPlugin } from "@atscript/core";

import { odataAnnotations } from "./plugin/annotations";
import {
  generateODataModels,
  generatedAsFiles,
  type TODataGenerationCache,
  type TODataPluginService,
} from "./plugin/generate";

export {
  generateODataModels,
  type TODataGenerateOptions,
  type TODataGenerationCache,
  type TODataGenerationResult,
  type TODataPluginService,
} from "./plugin/generate";
export { odataAnnotations } from "./plugin/annotations";
export {
  fetchODataMetadata,
  type TODataFetchOptions,
  type TODataFetchResult,
} from "./plugin/fetch";
export type { TODataValueHelpManifest } from "./plugin/manifest";

/** Options of the OData Atscript plugin. */
export interface TODataPluginOptions {
  /**
   * Absolute directory the relative paths of the services are taken from, instead of the Atscript
   * `rootDir`. Useful when the metadata is kept outside `rootDir`, or to be independent of where
   * a host resolves a relative `rootDir` from (`import.meta.dirname` of the config file).
   */
  root?: string;
  /** The services to generate models for. */
  services?: TODataPluginService[];
}

/**
 * Atscript plugin for OData.
 *
 * - Declares the `@odata.*` annotations the generated models use.
 * - Lists the `.as` files it generates in the config's `generated`. Use one `odataPlugin` per
 *   config and list every service in it: Atscript reads the config of the first instance only
 *   (a second one warns at the start of a build).
 * - Generates, per configured service, one `.as` file from its saved `$metadata` document and
 *   beside it a TypeScript module holding the service model the runtime layers work from.
 *
 * Generation runs in the `buildStart` hook: at the start of every build of the `asc` CLI, of
 * `build()` and of the bundler plugin (each build, watch rebuild and dev server start), before
 * any `.as` file is looked for or read. A file is written only when its content changes, and a
 * metadata file that has not changed since the last run is not read again. A problem (a missing
 * or unreadable metadata file, an unknown entity set, colliding paths) fails the build.
 *
 * The language server does not run the hook: the editor reads the files a build left on disk.
 * After replacing a `$metadata` file, run `asc` (or restart the dev server) once.
 *
 * @example
 * ```ts
 * // atscript.config.ts
 * export default defineConfig({
 *   rootDir: "src",
 *   plugins: [
 *     ts(),
 *     dbPlugin(),
 *     uiPlugin(),
 *     // src/odata/sales.xml → src/odata/sales.as and src/odata/sales.model.gen.ts
 *     odataPlugin({ services: [{ name: "sales", metadata: "odata/sales.xml" }] }),
 *   ],
 * });
 * ```
 */
export const odataPlugin: (options?: TODataPluginOptions) => TAtscriptPlugin = (options = {}) => {
  const cache: TODataGenerationCache = new Map();
  let warned = false;
  const plugin: TAtscriptPlugin = {
    name: "odata",
    config() {
      return {
        annotations: odataAnnotations(),
        // The generated `.as` files cannot import the app's files: their own uses of a type the
        // app enriches in an `annotate` block do not count for Atscript's warning that a file
        // uses the type without importing the block.
        generated: generatedAsFiles(options),
      };
    },
    // Synchronous on purpose: two runs of one process cannot interleave, so a run always sees
    // the files and the cache as the previous one left them. Runs of other processes are kept
    // apart by the atomic writes.
    buildStart(config) {
      // Atscript runs the `config` hook of the first plugin of a name only: the `generated` of a
      // second instance is lost.
      const instances = config.plugins?.filter((p) => p.name === "odata") ?? [];
      if (!warned && instances.length > 1 && instances[1] === plugin) {
        warned = true;
        console.warn(
          `@atscript/odata: the Atscript config has ${instances.length} odataPlugin() instances. Atscript reads the config of the first one only, so the .as files of the others are not listed in "generated", and their uses of a type you enrich in an annotate block warn. List every service in one odataPlugin().`,
        );
      }
      generateODataModels(
        { root: options.root ?? config.rootDir, services: options.services },
        cache,
      );
    },
  };
  return plugin;
};

export default odataPlugin;
