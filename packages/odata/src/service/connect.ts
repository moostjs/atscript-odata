import type { ServiceModel } from "../edm/model";
import {
  failedInPassing,
  valueHelpTarget,
  type ValueHelpDocument,
} from "../edm/value-help-document";
import { isODataError, type ODataSendInit } from "../transport";
import { resolveServiceRoot } from "../transport/url";
import { createODataService, transportOf } from "./service";
import type { ODataConnectOptions, ODataService } from "./types";

/** A service's `$metadata` and the value-help documents it references, as read from the service. */
export interface ServiceDocuments {
  /** The `$metadata` XML. */
  xml: string;
  /** The model parsed from it, without the value-help documents. */
  model: ServiceModel;
  /**
   * The documents of {@link valueHelpReferences}, by reference: the XML, or why it could not be
   * read; `undefined` for a reference that names no `$metadata` URL.
   */
  documents: Record<string, ValueHelpDocument | undefined>;
}

/**
 * Reads the `$metadata` of the service at `options.baseUrl`, in `options.language` when it names
 * one.
 *
 * @internal The hosts' live connection and {@link readServiceDocuments}.
 */
export function readMetadataDocument(
  options: ODataConnectOptions,
  init?: ODataSendInit,
): Promise<string> {
  return transportOf(options).fetchMetadata(init, options.language);
}

/**
 * Reads the value-help documents of `references` (as a `$metadata` writes them), each at its
 * reference resolved against the service root, all at once, with the same options and `init`.
 * Those with a passing failure (no answer, `408`, `429`, `5xx`: a busy service asked for dozens of
 * documents at once) are read once more after the others have answered. A document that cannot be
 * read is its reason; a reference that names no `$metadata` URL is `undefined`; only an aborted
 * `init.signal` rejects.
 *
 * @internal The hosts' live connection and {@link readServiceDocuments}.
 */
export async function readValueHelpDocuments(
  options: ODataConnectOptions,
  references: readonly string[],
  init?: ODataSendInit,
): Promise<Record<string, ValueHelpDocument | undefined>> {
  const { root } = transportOf(options);
  const read = async (reference: string): Promise<[string, ValueHelpDocument | undefined]> => {
    const target = valueHelpTarget(reference);
    if (!target) return [reference, undefined];
    const baseUrl = resolveServiceRoot(root, target.path);
    try {
      return [reference, await readMetadataDocument({ ...options, baseUrl }, init)];
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      return [reference, { error: reason, ...(isODataError(error) && { status: error.status }) }];
    }
  };
  const documents = Object.fromEntries(await Promise.all(references.map(read)));
  const again = references.filter((reference) => failedInPassing(documents[reference]));
  return { ...documents, ...Object.fromEntries(await Promise.all(again.map(read))) };
}

/**
 * Reads `$metadata` and the value-help documents it references (v4 `Common.ValueListReferences`,
 * the first of each property without a value list of its own; see `valueHelpReferences`), at
 * their URLs relative to the `$metadata` URL, all at once, with the same options and `init`, in
 * `options.language` when it names one. A document that cannot be read is its reason; only an
 * aborted `init.signal` rejects.
 *
 * @internal `connectODataService` and the build-time fetch helper.
 */
export async function readServiceDocuments(
  options: ODataConnectOptions,
  init?: ODataSendInit,
): Promise<ServiceDocuments> {
  const xml = await readMetadataDocument(options, init);
  const { parseMetadata, valueHelpReferences } = await import("../live/slow-path");
  const model = parseMetadata(xml, { onWarning: options.onWarning });
  const documents = await readValueHelpDocuments(options, valueHelpReferences(model), init);
  return { xml, model, documents };
}

/**
 * Creates the service engine for a service known only by its URL: reads `$metadata` through the
 * transport, parses it, and takes the OData version from the document.
 *
 * The value-help documents the `$metadata` references (v4 `Common.ValueListReferences`, the first
 * of each property without a value list of its own; see `valueHelpReferences`) are read too, at
 * their URLs relative to the `$metadata` URL, all at once, with the same options and `init`, and
 * merged into the model (`mergeValueHelps`). One that cannot be read leaves its properties
 * without a value list, with the reason in `valueListReferenceProblem`; it fails nothing, unless
 * `init.signal` aborts.
 *
 * @param init session, signal and headers of the `$metadata` calls
 * @throws ODataError when `$metadata` cannot be read; the parser's `Error` when the answer is not
 * an EDMX document.
 */
export async function connectODataService(
  options: ODataConnectOptions,
  init?: ODataSendInit,
): Promise<ODataService> {
  const { model, documents } = await readServiceDocuments(options, init);
  const { mergeValueHelps } = await import("../live/slow-path");
  return createODataService({ ...options, model: mergeValueHelps(model, documents) });
}
