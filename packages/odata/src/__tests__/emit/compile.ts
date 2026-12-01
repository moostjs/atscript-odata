import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { build, type TAtscriptPlugin } from "@atscript/core";
import { dbPlugin } from "@atscript/db/plugin";
import { tsPlugin } from "@atscript/typescript";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import uiPlugin from "@atscript/ui/plugin";

import { odataPlugin } from "../../plugin";

/**
 * Generated modules import `@atscript/typescript/utils`, so they are written where Node resolves
 * it: inside the package's `node_modules`.
 */
const SCRATCH = path.resolve(import.meta.dirname, "../../../node_modules/.odata-tests");

const created: string[] = [];

/** A fresh directory generated modules can be loaded from. Removed by {@link removeTempDirs}. */
export function tempDir(): string {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(path.join(SCRATCH, "t-"));
  created.push(dir);
  return dir;
}

/**
 * A fresh directory outside any `node_modules`, for generated TypeScript that is loaded as it is:
 * Node does not strip types below `node_modules`. Removed by {@link removeTempDirs}.
 */
export function plainTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "odata-tests-"));
  created.push(dir);
  return dir;
}

export function removeTempDirs(): void {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export type Loaded = Record<string, TAtscriptAnnotatedType>;

export interface Compiled {
  dir: string;
  /** Errors (`E:`) and warnings (`W:`) of every document. */
  diagnostics: string[];
  /** Loads the generated module of one `.as` file (`model.as`). */
  load(file: string): Promise<Loaded>;
}

/** Compiles every `.as` file of `rootDir` with the TypeScript, db, ui and OData plugins. */
export async function compileDir(
  rootDir: string,
  sap: TAtscriptPlugin = odataPlugin(),
): Promise<Compiled> {
  const builder = await build({
    rootDir,
    // Generated modules import each other as files Node can load.
    plugins: [tsPlugin({ moduleExtension: ".as.js" }), dbPlugin(), uiPlugin(), sap],
    unknownAnnotation: "error",
  });
  const diagnostics: string[] = [];
  for (const [id, messages] of await builder.diagnostics()) {
    for (const m of messages) {
      diagnostics.push(
        `${Number(m.severity) === 1 ? "E" : "W"}: ${path.basename(id)}:${m.range.start.line + 1}: ${m.message}`,
      );
    }
  }
  let written = false;
  return {
    dir: rootDir,
    diagnostics,
    async load(file) {
      if (!written) {
        await builder.write({ format: "js" });
        written = true;
      }
      return (await import(pathToFileURL(path.join(rootDir, `${file}.js`)).href)) as Loaded;
    },
  };
}

/** Writes `.as` sources to a fresh directory and compiles them. */
export async function compileAs(files: Record<string, string>): Promise<Compiled> {
  const dir = tempDir();
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  return compileDir(dir);
}
