import { isNamedError } from "../codec/errors";

/**
 * - `PAGE_LIMIT`: the service was still sending paging links when `maxPages` pages had been read
 * - `PAGING_LINK`: a paging link is not a way forward in the service: it names a path outside the
 *   service root, no resource at all, or the page that was just read
 * - `IF_MATCH_REFUSED`: a write by key sent `If-Match: *` (its read found the entity without an
 *   ETag) and the service answered `412`, while a read finds the entity still there: the service
 *   does not take `*` for any version. Nothing was written; the `412` is the `cause`
 */
export type ODataServiceErrorCode = "PAGE_LIMIT" | "PAGING_LINK" | "IF_MATCH_REFUSED";

/**
 * A call the service engine gave up on: a read past its page limit or along a paging link that
 * leads nowhere, a write the service refuses whatever is sent. Query and HTTP failures keep their
 * own error classes.
 */
export class ODataServiceError extends Error {
  override readonly name = "ODataServiceError";
  readonly code: ODataServiceErrorCode;
  /** The paging link the error is about, as the service sent it. */
  readonly link?: string;

  constructor(
    code: ODataServiceErrorCode,
    message: string,
    details: { link?: string; cause?: unknown } = {},
  ) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.code = code;
    this.link = details.link;
  }
}

/** Also true for an `ODataServiceError` created by another copy of this package. */
export function isODataServiceError(value: unknown): value is ODataServiceError {
  if (value instanceof ODataServiceError) return true;
  return isNamedError(value, "ODataServiceError") && typeof value.code === "string";
}
