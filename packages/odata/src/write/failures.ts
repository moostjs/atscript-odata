import { ODataServiceError } from "../service/errors";
import { isODataError } from "../transport";

/**
 * A failed write a host handles on its own:
 *
 * - `not-found`: the entity (or the resource addressed) does not exist (`404`, `410`, or `412` to
 *   `If-Match: *`, which holds for any current entity)
 * - `changed`: the entity is not in the state the request's ETag names: someone changed it
 *   since it was read (`412 Precondition Failed` to an `If-Match` with an ETag)
 * - `etag-required`: the service takes this write only with an ETag and none was sent
 *   (`428 Precondition Required`, or a `412` to a request without `If-Match`): the service
 *   demands a precondition its metadata does not declare
 */
export type ODataWriteFailure = "not-found" | "changed" | "etag-required";

/**
 * The service refused a `$batch` changeset of several requests as a whole: one error for all of
 * them (`ODataError.changeset` with a `size` over 1), which names none of them. Nothing in the
 * changeset was applied.
 */
export function isChangesetFailure(error: unknown): boolean {
  return isODataError(error) && (error.changeset?.size ?? 0) > 1;
}

/**
 * Which of the {@link ODataWriteFailure}s an error is, judged by the HTTP status and, for a `412`,
 * the `If-Match` the request carried (`ODataError.request.ifMatch`): `*` holds for any current
 * entity, so its `412` says there is none (RFC 9110); without an If-Match there is no ETag that
 * could have changed, and the `412` says the service demands a precondition. Two errors are none
 * of them otherwise, since they say nothing about what one request addresses: a `404` of a
 * `$batch` request (`hint: "batch-unsupported"`: the service has no batch endpoint), and the error
 * of a changeset of several requests ({@link isChangesetFailure}): its `404`, or `412` to an ETag,
 * may be another request's, so a host neither reads it as its own row missing or changed nor
 * sends its write again alone, outside the changeset. A `412` to `*` or to no If-Match names no
 * ETag that changed, and reads alike in a changeset.
 */
export function writeFailureOf(error: unknown): ODataWriteFailure | undefined {
  if (!isODataError(error) || error.kind !== "http") return undefined;
  if (error.hint === "batch-unsupported") return undefined;
  if (error.status === 412) {
    // `?.`: an error of another copy of the package may have no `request`.
    const ifMatch = error.request?.ifMatch;
    if (ifMatch === undefined) return "etag-required";
    if (ifMatch === "*") return "not-found";
  }
  if (isChangesetFailure(error)) return undefined;
  switch (error.status) {
    case 404:
    case 410:
      return "not-found";
    case 412:
      return "changed";
    case 428:
      return "etag-required";
    default:
      return undefined;
  }
}

/** The service answered that what the request addresses does not exist. */
export function isNotFoundError(error: unknown): boolean {
  return writeFailureOf(error) === "not-found";
}

/**
 * The write failed on optimistic concurrency: the entity changed since it was read (`412`), or
 * the service wants an ETag and got none (`428`). Either way the caller's copy cannot be written
 * as it is: read again.
 */
export function isConcurrencyError(error: unknown): boolean {
  const failure = writeFailureOf(error);
  return failure === "changed" || failure === "etag-required";
}

/** How many times {@link retryWhileChanged} sends a write in all. */
const LAST_WRITE_ATTEMPTS = 3;

/**
 * Sends a last-write-wins write: `attempt` reads the entity's current ETag and sends the write
 * with it as `If-Match`, which the service requires on a set with optimistic concurrency. A `412`
 * to that ETag means the entity changed in the moment between that read and the write: `attempt`
 * runs again, three times in all. Only for an attempt that reads the ETag itself: nothing else
 * changes between two attempts. The `412` of the last attempt is thrown, which `dbFailureOf` answers as
 * atscript-db's `SERIALIZATION_FAILURE` (moost-db: `503`, retryable); any other failure is thrown
 * at once. Both hosts write so when the caller sends no version token. With one, a `412` is the
 * caller's version mismatch, and nothing is retried. Neither is the `412` of a changeset of
 * several requests ({@link isChangesetFailure}): the changeset is all or none.
 */
export async function retryWhileChanged<T>(attempt: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await attempt();
    } catch (error) {
      if (tries >= LAST_WRITE_ATTEMPTS || writeFailureOf(error) !== "changed") throw error;
    }
  }
}

/** Whether a write's answer says there was nothing to send (`ODataWriteResult.skipped`). */
const skipped = (result: unknown): boolean =>
  !!(result as { skipped?: unknown } | undefined)?.skipped;

/** Whether a write's answer says there was no entity to change (`ODataWriteResult.created`). */
const created = (result: unknown): boolean =>
  !!(result as { created?: unknown } | undefined)?.created;

/** What {@link changeByKey} did with the entity. */
export interface ODataKeyedChange {
  /**
   * The entity was there (and, written with the caller's `etag`, still had it): the write was
   * applied, or there was nothing to send.
   */
  matched: boolean;
  /** The write was applied: it was sent, and not skipped for want of anything to send. */
  modified: boolean;
  /**
   * The entity as the read after a skipped write with the caller's `etag` found it (`null`: not
   * there); absent when nothing was read after the write.
   */
  current?: { etag?: string } | null;
}

/**
 * Writes one entity by its key (an update, a replace, a delete) the way both hosts write one, and
 * tells whether it matched. `write(etag)` sends the write with `etag` as `If-Match` (none for
 * `undefined`) and resolves with what the engine answers (`skipped` when there was nothing to
 * send, `created` when the service had no such entity and made one).
 *
 * - With the caller's version token (`etag`): the write is sent with it, once; nothing is read
 *   first. A `412` (the entity changed) or a `404` (it is gone) matches nothing. Nothing to send:
 *   the token is compared with the entity's current one (`read`), which is returned as `current`.
 * - Without (last-write-wins): with `readEtag` (the set declares optimistic concurrency) the
 *   entity's current ETag is read right before the write and sent (`*` for an entity that comes
 *   without one: the set wants an If-Match); an entity not there matches nothing. A `412` in the
 *   moment between has the ETag read and the write sent again ({@link retryWhileChanged}); a
 *   write without `readEtag` is sent once. A `404` matches nothing, and so does a `412` to the `*`
 *   when one more read finds the entity gone; found, the service does not take `*`:
 *   `ODataServiceError` `IF_MATCH_REFUSED`. Nothing to send: matched when the read found the entity, else when `exists`
 *   (default: `read`) says it is there.
 * - A service that creates an entity it does not have (`created`: an upsert) had none to match: the
 *   write matches nothing, although the entity is there now. An `If-Match: *` would keep a service
 *   from creating it, but not every service takes one on a set without ETags (WCF Data Services
 *   answer it `400`).
 * - `conditional`: the entity has to meet conditions beside its key, which `read` checks: one that
 *   does not meet them is not there for it. It runs before the write in either case. Without a
 *   token the write carries the ETag of that read, so the entity cannot stop meeting them in
 *   between; one without an ETag is written right after the read. With a token the write
 *   carries the token, so an entity that changed still matches nothing by its `412`.
 *
 * Any other failure is thrown.
 *
 * @param options.read reads the entity: its ETag (`{}` when it has none), `undefined` when it is
 * not there
 */
export async function changeByKey(
  write: (etag: string | undefined) => Promise<unknown>,
  options: {
    read: () => Promise<{ etag?: string } | undefined>;
    etag?: string;
    readEtag?: boolean;
    conditional?: boolean;
    exists?: () => Promise<boolean>;
  },
): Promise<ODataKeyedChange> {
  const { read, etag: token, readEtag = false, conditional = false } = options;
  const missing: ODataKeyedChange = { matched: false, modified: false };
  if (token !== undefined) {
    if (conditional && !(await read())) return missing;
    let result: unknown;
    try {
      result = await write(token);
    } catch (error) {
      const failure = writeFailureOf(error);
      if (failure === "changed" || failure === "not-found") return missing;
      throw error;
    }
    if (!skipped(result)) return { matched: true, modified: true };
    // Nothing was sent, so the service checked nothing: the token is compared with the entity's.
    const current = (await read()) ?? null;
    return { matched: current?.etag === token, modified: false, current };
  }
  const exists = options.exists ?? (async () => (await read()) !== undefined);
  const readFirst = readEtag || conditional;
  const attempt = async (): Promise<ODataKeyedChange> => {
    let etag: string | undefined;
    if (readFirst) {
      const current = await read();
      if (!current) return missing;
      // An entity read without an ETag: `*` for the If-Match the set wants.
      etag = current.etag ?? (readEtag ? "*" : undefined);
    }
    let result: unknown;
    try {
      result = await write(etag);
    } catch (error) {
      if (writeFailureOf(error) !== "not-found") throw error;
      // Our `*` follows a read that found the entity: a `412` to it more likely says that the
      // service does not take `*` than that the entity went in between. One more read tells.
      if (etag === "*" && isODataError(error) && error.status === 412 && (await read())) {
        throw new ODataServiceError(
          "IF_MATCH_REFUSED",
          "The service answered If-Match: * with 412 although the entity is there: it does not " +
            "take * for any version and gives the entity no ETag to send instead; nothing was written",
          { cause: error },
        );
      }
      return missing;
    }
    if (created(result)) return missing;
    if (!skipped(result)) return { matched: true, modified: true };
    // Nothing was sent: the entity is there when it was just read, else it is asked.
    return { matched: readFirst || (await exists()), modified: false };
  };
  // Sent again only with an ETag read anew: without one, the same request would go again.
  return readFirst ? retryWhileChanged(attempt) : attempt();
}
