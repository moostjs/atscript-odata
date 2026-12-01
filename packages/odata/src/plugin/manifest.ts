import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * What `atscript-odata fetch` writes beside a saved `$metadata` file: the language the documents
 * were read in, when one was asked for (`--language`), and for each `Common.ValueListReferences`
 * URL as the `$metadata` writes it, the saved document, relative to the manifest's directory with
 * `/` separators.
 */
export interface TODataValueHelpManifest {
  language?: string;
  valueHelps: Record<string, string>;
}

/**
 * Where the value-help documents of a saved `$metadata` file go: `sales.xml` has its manifest in
 * `sales.value-helps.json` and its documents in `sales.value-helps/`.
 */
export function valueHelpPathsOf(metadata: string): { manifest: string; folder: string } {
  const base = metadata.replace(/\.[^./\\]*$/, "");
  return { manifest: `${base}.value-helps.json`, folder: `${base}.value-helps` };
}

/**
 * A manifest with the documents it names as absolute paths, by reference; `undefined` when the
 * file does not exist.
 *
 * @throws Error when the file cannot be read or is no manifest
 */
export function readValueHelpManifest(file: string): TODataValueHelpManifest | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return undefined;
    throw error;
  }
  const manifest = JSON.parse(text) as Partial<TODataValueHelpManifest> | null;
  const entries = manifest?.valueHelps ?? {};
  const language = manifest?.language;
  if (
    (language !== undefined && (typeof language !== "string" || language === "")) ||
    entries === null ||
    typeof entries !== "object" ||
    Array.isArray(entries) ||
    Object.values(entries).some((entry) => typeof entry !== "string")
  ) {
    throw new Error(
      'expected { "language"?: "<code>", "valueHelps": { "<reference>": "<file>" } }',
    );
  }
  const dir = path.dirname(file);
  const valueHelps = Object.fromEntries(
    Object.entries(entries).map(([reference, entry]) => [reference, path.resolve(dir, entry)]),
  );
  return language === undefined ? { valueHelps } : { language, valueHelps };
}
