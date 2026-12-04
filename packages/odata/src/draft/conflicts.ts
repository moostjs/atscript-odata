import type { ServiceModel } from "../edm/model";
import { typeChain } from "../edm/names";
import type { ODataMessage } from "../protocol";
import { hasMessageTarget } from "../service/messages";
import { isODataError, ODataError } from "../transport/errors";
import { ODataWriteError } from "../write/errors";
import { draftDescriptor, type DraftDescriptor } from "./descriptor";

/**
 * What the service's answers to the draft steps mean for the caller: a draft or lock that blocks
 * the write becomes `ODataWriteError` `DRAFT_LOCKED` (both hosts answer it `CONFLICT`, `409`), and
 * the targets of an activation's messages are taken to the row the caller wrote, so the existing
 * message mapping (`messageEntries`) puts them at its fields.
 */

/**
 * Whether the service refused a draft step because a draft or a lock exists: `409` (SAP CAP's
 * `DRAFT_ALREADY_EXISTS`, `ENTITY_LOCKED`), `423` (which Fiori elements reads as `409`), or a `403`
 * with SAP CAP's draft codes (`DRAFT_LOCKED_BY_ANOTHER_USER`,
 * `DRAFT_ACTIVE_DELETE_FORBIDDEN_DRAFT_EXISTS`). A `403` otherwise (Edit not allowed on the row,
 * no authorization) stays the service's refusal.
 */
export function isDraftConflict(error: unknown): error is ODataError {
  if (!isODataError(error) || error.kind !== "http") return false;
  if (error.status === 409 || error.status === 423) return true;
  return error.status === 403 && (error.code ?? "").startsWith("DRAFT_");
}

/**
 * The refusal of a write that a draft or a lock blocks: `DRAFT_LOCKED`, with the service's message
 * ("locked by user X") unless `message` replaces it, and the service's answer as its `cause`.
 */
export function draftLocked(
  error: ODataError,
  entitySet: string,
  message?: string,
): ODataWriteError {
  return new ODataWriteError("DRAFT_LOCKED", message ?? error.message, {
    path: entitySet,
    cause: error,
  });
}

/**
 * The navigations from the root down to the written set: `[]` for the root, `["Items"]` for its
 * child, `["Items", "Lines"]` below; `undefined` where a parent is not known.
 */
function pathFromRoot(model: ServiceModel, written: DraftDescriptor): string[] | undefined {
  const path: string[] = [];
  for (let at: DraftDescriptor | undefined = written; at && at.kind === "node"; ) {
    if (!at.parent) return undefined;
    path.unshift(at.parent.navigation);
    at = draftDescriptor(model, at.parent.set);
  }
  return path;
}

/**
 * A message target of a step on the root's draft, taken to the written row: the binding
 * parameter (`$Parameter/_it/`, `in/`) dropped, then the navigations down to the written row's
 * set. What is left names a field of that row (`ProjectName`, `Address/City`); a target about
 * anything else (the root's own field on a node's write, another child, the draft as a whole)
 * becomes no target: a message about the row.
 */
function relativeTarget(
  target: string | undefined,
  binding: string | undefined,
  down: readonly string[] | undefined,
  navigations: ReadonlySet<string>,
): string | undefined {
  if (!hasMessageTarget(target)) return target;
  const segments = target.trim().replace(/^\/+/, "").split("/");
  if (segments[0] === "$Parameter") segments.shift();
  if (segments[0] !== undefined && [binding, "_it", "in"].includes(segments[0])) segments.shift();
  if (!down) return undefined;
  for (const navigation of down) {
    if (segments[0]?.replace(/\(.*\)$/, "") !== navigation) return undefined;
    segments.shift();
  }
  if (segments.length === 0) return undefined;
  // A field of the row, not one of a related row further down.
  const first = segments[0]!;
  return navigations.has(first.replace(/\(.*\)$/, "")) ? undefined : segments.join("/");
}

/**
 * The error of a step on the root's draft (Prepare, Activate) with its message targets taken to
 * the row the caller wrote (see {@link relativeTarget}). Any other error is returned as it is.
 */
export function retargeted(error: unknown, model: ServiceModel, written: DraftDescriptor): unknown {
  if (!isODataError(error) || error.kind !== "http") return error;
  const binding = written.actions?.bindingParameter;
  const down = pathFromRoot(model, written);
  const navigations = new Set(
    typeChain(model.entityTypes, written.entityType).flatMap((type) =>
      Object.keys(type.navigations),
    ),
  );
  const relative = (target: string | undefined) =>
    relativeTarget(target, binding, down, navigations);
  const details = error.details.map((detail): ODataMessage => {
    const moved: ODataMessage = { ...detail };
    const target = relative(detail.target);
    if (target === undefined) delete moved.target;
    else moved.target = target;
    if (detail.additionalTargets) {
      const others = detail.additionalTargets
        .map(relative)
        .filter((other): other is string => other !== undefined);
      if (others.length > 0) moved.additionalTargets = others;
      else delete moved.additionalTargets;
    }
    return moved;
  });
  return new ODataError({
    kind: error.kind,
    message: error.message,
    status: error.status,
    request: error.request,
    ...(error.code === undefined ? {} : { code: error.code }),
    ...(relative(error.target) === undefined ? {} : { target: relative(error.target) }),
    ...(error.severity === undefined ? {} : { severity: error.severity }),
    details,
    body: error.body,
    headers: error.headers,
    ...(error.hint ? { hint: error.hint } : {}),
    ...(error.changeset ? { changeset: error.changeset } : {}),
    ...(error.contentId === undefined ? {} : { contentId: error.contentId }),
    ...(error.cause === undefined ? {} : { cause: error.cause }),
  });
}
