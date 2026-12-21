import { existsSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import path from "node:path";

import { valueHelpTarget } from "../edm/value-help-document";
import { readServiceDocuments } from "../service/connect";
import type { ODataServiceTransportOptions } from "../service/types";
import { toQueryPairs } from "../transport/url";
import { writeIfChanged } from "./generate";
import { readValueHelpManifest, valueHelpPathsOf, type TODataValueHelpManifest } from "./manifest";

/** What `fetchODataMetadata` reads and where it saves it. */
export interface TODataFetchOptions extends Omit<ODataServiceTransportOptions, "baseUrl"> {
  /**
   * URL of the service's `$metadata` (`https://host/…/0001/$metadata`), or of its root. Its query
   * (`?sap-client=100`) is sent with every call, value-help documents included; `query` wins over
   * an option of the same name.
   */
  url: string;
  /**
   * Path of the file the `$metadata` is saved to, relative to the working directory. The
   * value-help documents go beside it: `sales.xml` gets `sales.value-helps.json` (the manifest
   * the OData plugin reads) and `sales.value-helps/`.
   */
  out: string;
  /**
   * The language to read the documents in, sent as `sap-language` and `Accept-Language` with every
   * read, and written to the manifest, where the OData plugin takes it as the service's
   * `language`.
   */
  language?: string;
  signal?: AbortSignal;
}

/** What `fetchODataMetadata` saved. Paths are absolute. */
export interface TODataFetchResult {
  /** The saved `$metadata`. */
  metadata: string;
  /** The manifest, when it lists a value-help document. */
  manifest?: string;
  /** The saved value-help documents, by reference, in manifest order. */
  valueHelps: { reference: string; file: string }[];
  /**
   * The referenced documents that could not be read, and why; `kept` names the document an
   * earlier fetch saved for the reference, which stays in the manifest.
   */
  failed: { reference: string; error: string; kept?: string }[];
  /** Documents of an earlier fetch that the service no longer references, removed. */
  removed: string[];
}

/** The service root of a `$metadata` URL, and its query options. */
function splitUrl(url: string): { baseUrl: string; query: [string, string][] } {
  const clean = url.trim().split("#", 1)[0]!;
  const start = clean.indexOf("?");
  const location = start >= 0 ? clean.slice(0, start) : clean;
  const query = start >= 0 ? [...new URLSearchParams(clean.slice(start + 1))] : [];
  return { baseUrl: location.replace(/\/+$/, "").replace(/\/\$metadata$/i, ""), query };
}

/**
 * A readable file name for a reference's document: the value-help service (the last segment of
 * its path that is no version) and, for an SAP RAP reference, the property it is for (the end of
 * its `va` parameter): `…/srvd_f4/sap/country_vh/0001;ps='…';va='….et-order.country'/$metadata`
 * → `country_vh.country`.
 */
function fileStem(reference: string): string {
  const key = valueHelpTarget(reference)?.key ?? reference;
  const segments = key.split("/").filter((segment) => !["", ".", ".."].includes(segment));
  const service = segments.toReversed().find((segment) => !/^\d+$/.test(segment)) ?? "value-help";
  const property = /;va='([^']*)'/.exec(reference)?.[1]?.split(".").at(-1);
  return (property ? `${service}.${property}` : service).replace(/[^A-Za-z0-9._-]+/g, "_");
}

/**
 * The documents of the manifest an earlier fetch wrote, by reference, that are still in its
 * folder; none when it is missing or unreadable.
 */
function previousFiles(manifest: string, folder: string): Map<string, string> {
  let entries: Record<string, string> = {};
  try {
    entries = readValueHelpManifest(manifest)?.valueHelps ?? {};
  } catch {
    // not a manifest of ours
  }
  return new Map(
    Object.entries(entries).filter(([, file]) => path.dirname(file) === folder && existsSync(file)),
  );
}

/**
 * Saves a service's `$metadata` for build-time generation, with every value-help document it
 * references (OData v4 `Common.ValueListReferences`, as SAP RAP serves value helps) and a manifest
 * the OData plugin reads by itself, so the service needs no `valueHelps` option.
 *
 * The documents are read as `connectODataService` reads them: each at its reference resolved
 * against the `$metadata` URL, all at once, with the same options (`headers`, `query`, …).
 * Files are named after the value-help service and the property (`country_vh.country.xml`,
 * `-2` and on for a name taken), the manifest lists them by reference, sorted, and a file is
 * rewritten only when its content changes: fetching again gives the same files. Documents of an
 * earlier fetch that are no longer referenced are removed.
 *
 * A value-help document that cannot be read is reported in `failed`; the one an earlier fetch
 * saved for its reference stays, with its manifest entry, else the reference is left out of the
 * manifest. The others are saved.
 *
 * @throws ODataError when `$metadata` cannot be read; the parser's `Error` when it is no EDMX
 * document. Nothing is written then.
 */
export async function fetchODataMetadata(options: TODataFetchOptions): Promise<TODataFetchResult> {
  const { url, out, signal, language, ...transport } = options;
  const { baseUrl, query } = splitUrl(url);
  const own = toQueryPairs(transport.query);
  const names = new Set(own.map(([name]) => name));
  const { xml, documents } = await readServiceDocuments(
    {
      ...transport,
      baseUrl,
      query: [...query.filter(([name]) => !names.has(name)), ...own],
      ...(language ? { language } : {}),
    },
    signal ? { signal } : undefined,
  );

  const metadata = path.resolve(out);
  const { manifest, folder } = valueHelpPathsOf(metadata);
  const previous = previousFiles(manifest, folder);
  writeIfChanged(metadata, xml);

  const result: TODataFetchResult = { metadata, valueHelps: [], failed: [], removed: [] };
  const entries: TODataValueHelpManifest["valueHelps"] = {};
  const relative = (file: string) =>
    path.relative(path.dirname(manifest), file).split(path.sep).join("/");
  const kept = new Set<string>();
  // The document kept for a reference that fails keeps its name: no other one is saved over it.
  const taken = new Set<string>();
  for (const [reference, file] of previous) {
    // Only for a reference still there whose read failed; one that is gone loses its document.
    if (!Object.hasOwn(documents, reference) || typeof documents[reference] === "string") continue;
    kept.add(file);
    taken.add(path.basename(file, ".xml").toLowerCase());
  }
  for (const reference of Object.keys(documents).toSorted()) {
    // Named in order whether or not they are read, so a failed read renames nothing.
    const stem = fileStem(reference);
    let name = stem;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem}-${n}`;
    taken.add(name.toLowerCase());

    const document = documents[reference];
    if (typeof document !== "string") {
      const error = document?.error ?? "the reference is no URL of a $metadata document";
      const before = previous.get(reference);
      if (before === undefined) {
        result.failed.push({ reference, error });
      } else {
        result.failed.push({ reference, error, kept: before });
        entries[reference] = relative(before);
      }
      continue;
    }
    const file = path.join(folder, `${name}.xml`);
    writeIfChanged(file, document);
    kept.add(file);
    result.valueHelps.push({ reference, file });
    entries[reference] = relative(file);
  }

  if (Object.keys(entries).length > 0 || language) {
    const content: TODataValueHelpManifest = language
      ? { language, valueHelps: entries }
      : { valueHelps: entries };
    writeIfChanged(manifest, `${JSON.stringify(content, null, 2)}\n`);
    result.manifest = manifest;
  } else {
    rmSync(manifest, { force: true });
  }
  for (const file of new Set(previous.values())) {
    if (kept.has(file)) continue;
    rmSync(file, { force: true });
    result.removed.push(file);
  }
  try {
    if (readdirSync(folder).length === 0) rmdirSync(folder);
  } catch {
    // no folder
  }
  return result;
}
