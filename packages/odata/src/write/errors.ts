import { isNamedError } from "../codec/errors";

/**
 * Why a write or an operation call cannot be turned into an OData request. Stable: hosts map
 * these to their own error envelope.
 *
 * - `UNKNOWN_*`: the name is not in the service model
 * - `NOT_INSERTABLE`, `NOT_UPDATABLE`, `NOT_DELETABLE`, `NOT_ADDRESSABLE`: the service model says
 *   the entity set does not allow it
 * - `DRAFT_NOT_SUPPORTED`: the entity set is draft-enabled, and its draft steps cannot carry the
 *   write (a root created through a NewAction, but SAP CAP's, a node with no way to its root)
 * - `DRAFT_LOCKED`: a draft or a lock of the service blocks the write of a draft-enabled set:
 *   another user's draft, or an own one under `draftLeftovers: "report"`. The message is the
 *   service's (or, for an own draft, its own); its `cause` the service's answer. Also a write whose
 *   draft another save of the same user replaced while it ran: check the record, it may be stored
 * - `UNSUPPORTED_DEEP_UPDATE`: an update or replace payload carries related entities
 * - `UNSUPPORTED_NAVIGATION`: the navigation cannot be written through (one inside a complex
 *   value)
 * - `UNSUPPORTED_PARAMETER`: the parameter cannot be sent the way this OData version or dialect
 *   sends parameters (a structured or collection value in a URL)
 * - `UNSUPPORTED_IN_CHANGESET`: a call queued in a `$batch` changeset is a read (a function, called
 *   with `GET`), which a changeset cannot hold
 * - `MISSING_PARAMETER`, `AMBIGUOUS_OPERATION`, `INVALID_BINDING`: the call does not single out
 *   an operation the model declares, or leaves a required parameter out
 * - `INVALID_VALUE`, `INVALID_KEY`: a value does not fit the type of its property, parameter or
 *   key
 * - `DECLARED_PARAMETER`: `extra` (`runOperation`) names a parameter the operation declares
 * - `OPERATION_GONE`: the live service no longer has the operation the build was made for (the
 *   verdicts of a live source created with `verdicts`; one it changed so that the build's calls no
 *   longer fit is a plain `Error`, a fault of the server's build)
 * - `CHANGESET_WITHOUT_BATCH`: an operation called on several rows as one changeset (grouping
 *   `changeSet`) with no `$batch` to send it in (`batch: false`, or a service whose `$metadata`
 *   says it has none): calls sent one after the other cannot be applied all or none
 */
export type ODataWriteErrorCode =
  | "UNKNOWN_ENTITY_SET"
  | "UNKNOWN_PROPERTY"
  | "UNKNOWN_NAVIGATION"
  | "UNKNOWN_OPERATION"
  | "UNKNOWN_PARAMETER"
  | "NOT_INSERTABLE"
  | "NOT_UPDATABLE"
  | "NOT_DELETABLE"
  | "NOT_ADDRESSABLE"
  | "DRAFT_NOT_SUPPORTED"
  | "DRAFT_LOCKED"
  | "UNSUPPORTED_DEEP_UPDATE"
  | "UNSUPPORTED_NAVIGATION"
  | "UNSUPPORTED_PARAMETER"
  | "UNSUPPORTED_IN_CHANGESET"
  | "MISSING_PARAMETER"
  | "AMBIGUOUS_OPERATION"
  | "INVALID_BINDING"
  | "INVALID_VALUE"
  | "INVALID_KEY"
  | "DECLARED_PARAMETER"
  | "OPERATION_GONE"
  | "CHANGESET_WITHOUT_BATCH";

export class ODataWriteError extends Error {
  override readonly name = "ODataWriteError";
  readonly code: ODataWriteErrorCode;
  /**
   * What the error is about, with `.` between segments: a property path in the payload as the
   * caller wrote it (`Items.0.Product`), a parameter, an entity set or an operation name.
   */
  readonly path?: string;

  constructor(
    code: ODataWriteErrorCode,
    message: string,
    details: { path?: string; cause?: unknown } = {},
  ) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.code = code;
    this.path = details.path;
  }
}

/** Also true for an `ODataWriteError` created by another copy of this package. */
export function isODataWriteError(value: unknown): value is ODataWriteError {
  if (value instanceof ODataWriteError) return true;
  return isNamedError(value, "ODataWriteError") && typeof value.code === "string";
}
