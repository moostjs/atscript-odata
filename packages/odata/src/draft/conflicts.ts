import { structuredMembers } from "../codec/types";
import type { ServiceModel } from "../edm/model";
import type { ODataMessage, ODataResponse, ProtocolContext } from "../protocol";
import { hasMessageTarget } from "../service/messages";
import { copyError } from "../transport/batch";
import { isODataError, type ODataError } from "../transport/errors";
import { ODataWriteError } from "../write/errors";
import { parseEntityKey } from "../write/location";
import { draftDescriptor, type DraftDescriptor } from "./descriptor";
import { appKey } from "./keys";

/**
 * What the service's answers to the draft steps mean for the caller: a draft or lock that blocks
 * the write, and a draft another save took away while this one ran, become `ODataWriteError`
 * `DRAFT_LOCKED` (both hosts answer it `CONFLICT`, `409`), and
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

/** What a save is told whose draft another save of the same user replaced, activated or discarded. */
export const DRAFT_REPLACED_MESSAGE =
  "Another save of this record replaced this one's draft. Check the record and save again.";

/**
 * Whether a step on the draft Edit made says there is no such draft any more (`404`, `410`, or
 * `412` to its `If-Match: *`): on OData v4 all drafts of a row share one key, and another save of
 * the same user, sent by another engine, discarded or activated this one's.
 */
export function isDraftGone(error: unknown): boolean {
  if (!isODataError(error) || error.kind !== "http") return false;
  return error.status === 404 || error.status === 410 || error.status === 412;
}

/** What a service says of a missing draft when it says nothing more: the status in words. */
const BARE_STATUS = /^(HTTP \d+.*|Not Found|Gone|Precondition Failed)$/i;

/**
 * The text of an answer that names something else than the missing draft ("Supplier not found", a
 * check of the service refusing the save with `404`); `undefined` for the bare status, as SAP CAP
 * answers it for a draft that is gone, and for its draft codes (`DRAFT_NOT_EXISTING`).
 */
function ownText({ message, code }: ODataError): string | undefined {
  const text = message.trim();
  return BARE_STATUS.test(text) || code?.startsWith("DRAFT_") ? undefined : text;
}

/**
 * Whether the answer to a step says that the draft is gone and nothing else. After a step on the
 * root's draft a draft found there by the same key is another save's: it is not this one's to
 * discard.
 */
export function isDraftLost(error: unknown): boolean {
  return isODataError(error) && isDraftGone(error) && ownText(error) === undefined;
}

/**
 * The failure of a step after Edit: a draft that is gone ({@link isDraftGone}) is a conflict, not a
 * missing row. The write may be stored all the same: the other save can have activated it. What the
 * service said for itself follows in the message: the status alone does not tell whether it means the
 * draft.
 */
export function draftReplaced(error: unknown, entitySet: string): unknown {
  if (!isODataError(error) || !isDraftGone(error)) return error;
  const said = ownText(error);
  const message =
    said === undefined
      ? DRAFT_REPLACED_MESSAGE
      : `${DRAFT_REPLACED_MESSAGE} The service answered: ${said}`;
  return draftLocked(error, entitySet, message);
}

/**
 * The sets from the root down to the written set, and the navigations between them: for a child
 * of a child, `sets` `[Orders, Items, Lines]` and `down` `["Items", "Lines"]`; `undefined` where a
 * parent is not known.
 */
function chainOf(
  model: ServiceModel,
  written: DraftDescriptor,
): { sets: string[]; down: string[] } | undefined {
  const sets = [written.set];
  const down: string[] = [];
  for (let at: DraftDescriptor | undefined = written; at && at.kind === "node"; ) {
    if (!at.parent) return undefined;
    sets.unshift(at.parent.set);
    down.unshift(at.parent.navigation);
    at = draftDescriptor(model, at.parent.set);
  }
  return { sets, down };
}

/**
 * Whether a target segment (`checks(ID=…,IsActiveEntity=false)`) names the written row: its key
 * predicate holds the row's draft key (a new row's, as its `POST` answered it: its app key may
 * not be assigned yet), else its app key; a draft part the predicate leaves out is not compared.
 * A segment without a predicate, or a row whose keys are not known, is taken as the row; a
 * predicate that cannot be read is not.
 */
function namesRow(segment: string, { model, ctx, descriptor, key, draft }: WrittenRow): boolean {
  if (!(draft ?? key) || !segment.includes("(")) return true;
  const named = parseEntityKey(segment, descriptor.entityType, model, ctx);
  if (!named) return false;
  const same = ([name, value]: [string, unknown]) => keyText(named[name]) === keyText(value);
  if (draft) {
    const app = appKey(model, descriptor.entityType, draft);
    return Object.entries(draft).every(
      (part) => !(part[0] in app || part[0] in named) || same(part),
    );
  }
  return Object.entries(appKey(model, descriptor.entityType, key!)).every(same);
}

/** A key value as compared: its text, case aside (a GUID is written either way). */
const keyText = (value: unknown) => String(value).toLowerCase();

/** What the targets of a step's messages are taken to: the row the caller wrote, by its app key. */
export interface WrittenRow {
  model: ServiceModel;
  ctx: ProtocolContext;
  descriptor: DraftDescriptor;
  /** Its app key, when known (not before the service assigns it). */
  key?: Record<string, unknown>;
  /** A new row's draft key, as its `POST` answered it (draft parts included). */
  draft?: Record<string, unknown>;
}

/** The answers of a save's steps on the draft, in the order they came. */
export interface StepAnswers {
  /** Of the step on the written row's own draft: the change, the create, the delete. */
  own: ODataResponse;
  /** Of Prepare (where declared) and Activate, on the root's draft. */
  root: readonly ODataResponse[];
}

/**
 * What the draft steps of a save told, with the targets taken to the written row, each message once
 * (a service may repeat on Activate what it said before); `undefined` when they told nothing.
 */
export function savedMessages(answers: StepAnswers, row: WrittenRow): ODataMessage[] | undefined {
  const { descriptor } = row;
  // The row's own step starts its targets at the row, as a root's do.
  const itself: WrittenRow = {
    ...row,
    descriptor: { ...descriptor, kind: "root", root: descriptor.set },
  };
  const all = [
    ...retargetedMessages(answers.own.messages ?? [], itself),
    ...answers.root.flatMap((answer) => retargetedMessages(answer.messages ?? [], row)),
  ];
  const told = new Set<string>();
  const messages = all.filter(({ code, message, target }) => {
    const id = JSON.stringify([code, message, target]);
    return !told.has(id) && told.add(id);
  });
  return messages.length > 0 ? messages : undefined;
}

/** The messages of a step on the root's draft with their targets taken to the written row. */
export function retargetedMessages(
  messages: readonly ODataMessage[],
  row: WrittenRow,
): ODataMessage[] {
  const relative = relativeTo(row);
  return messages.map(({ target, additionalTargets, ...message }): ODataMessage => {
    const moved: ODataMessage = message;
    const to = relative(target);
    if (to !== undefined) moved.target = to;
    const others = (additionalTargets ?? [])
      .map(relative)
      .filter((other): other is string => other !== undefined);
    if (others.length > 0) moved.additionalTargets = others;
    return moved;
  });
}

/**
 * Takes a message target of a step on the root's draft to the written row: the binding
 * parameter (`$Parameter/_it/`, `in/`) dropped, or on OData v2 a leading segment naming the
 * root's set (`/Orders(…)/`) or a set between it and the written row's (`/OrderItems(…)/`), then
 * the navigations down from there to the written row's set. A leading segment naming the written
 * row's own set (`/OrderItems(…)/Field`) is the row itself. What is left names a field of that
 * row (`ProjectName`, `Address/City`); a target about anything else (the root's own field on a
 * node's write, another child, the draft as a whole) becomes no target: a message about the row.
 */
function relativeTo(row: WrittenRow): (target: string | undefined) => string | undefined {
  const { model, descriptor } = row;
  const binding = descriptor.actions?.bindingParameter;
  const chain = chainOf(model, descriptor);
  const navigations = new Set(
    Object.keys(structuredMembers(descriptor.entityType, "entity", model)?.navigations ?? {}),
  );
  const writtenRow = (segment: string) => namesRow(segment, row);
  return (target) => {
    if (!hasMessageTarget(target)) return target;
    const segments = target.trim().replace(/^\/+/, "").split("/");
    // The first segment without its key predicate (`_Items(…)`).
    const first = () => segments[0]?.replace(/\(.*\)$/, "");
    // A field of the row, not one of a related row further down.
    const field = () =>
      segments.length === 0 || navigations.has(first()!) ? undefined : segments.join("/");
    if (segments[0] === "$Parameter") segments.shift();
    // The level of the chain the target starts at: the root's, unless it names a set below it.
    let from = 0;
    if (segments[0] !== undefined && [binding, "_it", "in"].includes(segments[0])) segments.shift();
    else if (first() === descriptor.root) segments.shift();
    else if (first() === descriptor.set) return writtenRow(segments.shift()!) ? field() : undefined;
    else {
      // A set between the root and the written row's (`/OrderItems(…)/Schedules(…)/Field`).
      const level = chain?.sets.indexOf(first()!) ?? -1;
      if (level > 0) {
        from = level;
        segments.shift();
      }
    }
    if (!chain) return undefined;
    const down = chain.down.slice(from);
    for (const [index, navigation] of down.entries()) {
      if (first() !== navigation) return undefined;
      // The last navigation names the written row by its key: another row's message is the row's.
      if (index === down.length - 1 && !writtenRow(segments[0]!)) return undefined;
      segments.shift();
    }
    return field();
  };
}

/**
 * The error of a step on the root's draft (Prepare, Activate) with its message targets taken to
 * the row the caller wrote (see {@link relativeTo}). Any other error is returned as it is.
 */
export function retargeted<E>(error: E, row: WrittenRow): E | ODataError {
  if (!isODataError(error) || error.kind !== "http") return error;
  return copyError(error, {
    target: relativeTo(row)(error.target),
    details: retargetedMessages(error.details, row),
  });
}
