/**
 * A value-help document as `mergeValueHelps` takes it: the `$metadata` XML a
 * `Common.ValueListReferences` URL points to, or why it could not be read, with the HTTP status of
 * the answer (`0`: there was none).
 */
export type ValueHelpDocument = string | { error: string; status?: number };

/**
 * Whether a document could not be read for a reason that may be gone a moment later: no answer,
 * `408`, `429` or `5xx`. After a refusal (`401`, `403`), a `404` or an answer that is no XML the
 * same would come again.
 */
export function failedInPassing(document: ValueHelpDocument | undefined): boolean {
  if (typeof document !== "object" || document.status === undefined) return false;
  const { status } = document;
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

/** Where a value-list reference leads. */
export interface ValueHelpTarget {
  /**
   * The root of the value-help service relative to the root of the referencing service: the
   * reference without `/$metadata`.
   */
  path: string;
  /**
   * The name of the service in {@link ServiceModel.valueHelpServices}: the path without its
   * matrix parameters. SAP RAP writes a reference per property (`;ps='…';va='<property>'`) to
   * one service with the same entity sets, so the properties of one service share its key.
   */
  key: string;
}

/**
 * The value-help service a `Common.ValueListReferences` URL names, or `undefined` when it is no
 * URL of a `$metadata` document.
 */
export function valueHelpTarget(reference: string): ValueHelpTarget | undefined {
  const match = /^(.+?)\/\$metadata(?:\?.*)?$/.exec(reference.trim());
  if (!match) return undefined;
  const path = match[1]!;
  const key = path
    .split("/")
    .map((segment) => segment.split(";", 1)[0])
    .join("/");
  // The key is written into the generated types as it is.
  return /^[^\s'"`\\]+$/.test(key) ? { path, key } : undefined;
}
