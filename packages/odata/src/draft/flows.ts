import { decodeEntity, decodeValue, keyProperties, ODataValueError, readEntity } from "../codec";
import type { ODataMessage, ODataRequest, ODataResponse } from "../protocol";
import { isODataError, type ODataError } from "../transport/errors";
import type { ODataRemoveResult, ODataWriteResult } from "../service/types";
import { ODataWriteError } from "../write/errors";
import { isNotFoundError } from "../write/failures";
import { parseEntityKey } from "../write/location";
import type { WriteTarget } from "../write/entity";
import { readWriteResponse } from "../write/response";
import {
  draftLocked,
  draftReplaced,
  isDraftConflict,
  isDraftGone,
  isDraftLost,
  retargeted,
  savedMessages,
  type StepAnswers,
  type WrittenRow,
} from "./conflicts";
import { draftDescriptor, type DraftDescriptor } from "./descriptor";
import { appKey, assignedKey, derivedDraftKey, draftKey } from "./keys";
import {
  readAdministration,
  type DraftAdministration,
  type DraftLeftoverStrategy,
} from "./leftovers";
import { DRAFT_KEY } from "./members";
import * as steps from "./steps";

/**
 * The sequences of a write to a draft-enabled set: the service's draft steps inside one save.
 * They send through `send` and know nothing of hosts, transports or batches.
 *
 * - **Root**, update or replace: Edit (`PreserveChanges=true`, the caller's `If-Match`), `PATCH`
 *   (v2 `MERGE`) or `PUT` of the draft, Prepare, Activate. Insert: `POST` to the set (a new
 *   draft), Prepare, Activate; the key is read from Activate's answer (late numbering). Where the
 *   `POST` saves the row itself (`DraftDescriptor.insert` `active`), it alone, its answer read as
 *   on a set without drafts; an answer that names a draft goes on to Prepare and Activate. Delete:
 *   a plain `DELETE` of the active entity.
 * - **Node**: Edit of its root (`If-Match` the root's `draftMatch`: the caller's token is the
 *   node's, not the root's), the node's draft changed, created (`POST` to the parent draft's
 *   navigation) or deleted, then Prepare and Activate of the root.
 * - A step on the draft carries `If-Match` as the descriptor's `draftMatch` says; a `DELETE` of a
 *   draft always `*`.
 * - A failure once a draft exists discards it (the root's `DiscardAction`, else `DELETE` on its
 *   key), unless a step on the root's draft found none (`isDraftLost`), and reports the failure; a discard that fails too is handed to `onDiscardFailure`. So does
 *   an Edit whose answer never came, where own drafts are discarded and the draft's key is known.
 * - An Edit or a root's `DELETE` refused because a draft or a lock exists is judged by the host's
 *   strategy: an own draft discarded and the request sent again, once (`discard`, the default),
 *   else a conflict (`DRAFT_LOCKED`); another user's draft is always a conflict.
 * - A step after Edit that finds no draft (`draftReplaced`) is a conflict too: another save of the
 *   same user replaced it. Only a node's step may also mean the row itself is gone: the saved row is
 *   then read, once.
 *
 * The draft's key is taken from the service's answer to Edit or `POST` where it gives one. Where
 * none does (a child row's draft, an own draft to discard), it is the business key with `IsActiveEntity=false`
 * where the descriptor says the key is the same (OData v4), else read from the active row's
 * `SiblingEntity` (OData v2, a key with `DraftUUID`), as SAP's own v2 clients find a draft.
 */

/** Keeps the record's turn until the work is done, without the caller waiting for it. */
export type HoldTurn = (work: Promise<unknown>) => void;

export interface DraftFlowContext extends steps.StepContext {
  /** Sends one request of the write. */
  send(request: ODataRequest): Promise<ODataResponse>;
  /**
   * Sends a discard: as `send`, but whatever became of the call (its signal aborted, its time
   * ran out), so no draft is left behind for that.
   */
  sendDiscard(request: ODataRequest): Promise<ODataResponse>;
  /** The host's policy about own drafts. */
  leftovers: DraftLeftoverStrategy;
  /** Told about a discard that failed; the write's own error is what the caller gets. */
  onDiscardFailure(error: unknown): void;
  /**
   * Runs the steps on the draft of one root record (from Edit to Activate or the discard) after
   * the ones before them on the same record, so two saves of one row (a double-click) do not
   * meet each other's draft. `first` is the request they send first: a call whose signal aborts
   * while it waits for its turn rejects as aborted with it, having sent nothing.
   */
  serialize<T>(
    root: string,
    key: Record<string, unknown>,
    first: ODataRequest,
    run: (hold: HoldTurn) => Promise<T>,
  ): Promise<T>;
}

/**
 * The key of the draft an answer is about (Edit's, a `POST`'s, `SiblingEntity`'s): the key
 * properties of the returned entity, else its `Location`. `undefined` when it tells none, or one
 * that is no draft. The properties count, not `__metadata.uri`, which a v2 service may leave
 * stale.
 */
function answerKey(
  context: DraftFlowContext,
  response: ODataResponse,
  entityType: string,
): Record<string, unknown> | undefined {
  const { model, ctx } = context;
  let key: Record<string, unknown> | undefined;
  try {
    const wire = readEntity(response.body, ctx);
    const properties = keyProperties(entityType, model);
    if (wire && properties.every(({ name }) => wire[name] !== undefined && wire[name] !== null)) {
      key = Object.fromEntries(
        properties.map((property) => [
          property.name,
          decodeValue(wire[property.name], property, ctx, model),
        ]),
      );
    }
  } catch {
    // A body that tells no key: the headers may.
  }
  const location = response.headers.location || response.headers["odata-entityid"];
  key ??= location ? parseEntityKey(location, entityType, model, ctx) : undefined;
  return key?.[DRAFT_KEY] === false ? key : undefined;
}

/**
 * The key of the draft of a row of `written` (by its app key), once the root's Edit made it: the
 * app key's own where the descriptor says so, else read from the active row's `SiblingEntity`.
 * A row with no draft is an `INVALID_KEY` error.
 */
async function draftOf(
  context: DraftFlowContext,
  written: DraftDescriptor,
  app: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const derived = derivedDraftKey(written, app);
  if (derived) return derived;
  const answer = await context.send(steps.siblingStep(written, app, context));
  const found = answerKey(context, answer, written.entityType);
  if (found) return found;
  const message = `The ${written.set} row has no draft in its root's draft`;
  throw new ODataWriteError("INVALID_KEY", message, { path: written.set });
}

/**
 * Discards the root's draft; resolves with whether it was. A failure is told, never thrown: the
 * write's own error counts.
 */
async function discard(
  context: DraftFlowContext,
  root: DraftDescriptor,
  draft: Record<string, unknown>,
): Promise<boolean> {
  try {
    await context.sendDiscard(steps.discardStep(root, draft, context));
    return true;
  } catch (error) {
    // No draft left to discard: nothing failed.
    if (isDraftGone(error)) return true;
    context.onDiscardFailure(error);
    return false;
  }
}

/**
 * Sends a request on the root's active entity (Edit, a root's `DELETE`). One a draft or lock
 * refuses is judged by the host's strategy: an own draft is discarded and the request sent again,
 * once (`discard`); anything else, and a second refusal, is `DRAFT_LOCKED`.
 */
async function sendPastLeftover(
  context: DraftFlowContext,
  root: DraftDescriptor,
  key: Record<string, unknown>,
  request: ODataRequest,
  written: string,
): Promise<ODataResponse> {
  // The refusal is about the root: its messages are taken to the written row, as Activate's are.
  const row = rowOf(context, draftDescriptor(context.model, written)!, {});
  const locked = (error: ODataError, message?: string) =>
    draftLocked(retargeted(error, row), written, message);
  try {
    return await context.send(request);
  } catch (error) {
    if (!isDraftConflict(error)) throw error;
    let administration: DraftAdministration | undefined;
    try {
      const answer = await context.send(steps.administrationStep(root, key, context));
      administration = readAdministration(readEntity(answer.body, context.ctx));
    } catch {
      // Unread: the strategy judges without it.
    }
    const verdict = context.leftovers.judge(administration);
    if (!verdict.discard) throw locked(error, verdict.message);
    const own = await draftOf(context, root, key).catch(() => undefined);
    if (!own || !(await discard(context, root, own))) throw locked(error);
  }
  try {
    return await context.send(request);
  } catch (again) {
    throw isDraftConflict(again) ? locked(again) : again;
  }
}

/**
 * After an Edit whose answer never came (aborted, timed out, the connection lost): the service may
 * have made the draft all the same, which would lock out everyone else. Discards it where the host
 * discards own drafts and the draft's key is known without the answer; whether there was one, and
 * whether this went through, is nobody's concern. A call that ended before Edit went out (while
 * the CSRF token was fetched: the error names that request) made no draft. The caller hears of its
 * failure at once; the record's next save waits (`hold`).
 */
function discardUnanswered(
  context: DraftFlowContext,
  root: DraftDescriptor,
  key: Record<string, unknown>,
  { request, error, hold }: { request: ODataRequest; error: unknown; hold: HoldTurn },
): void {
  if (!isODataError(error) || (error.kind !== "aborted" && error.kind !== "network")) return;
  if (error.request?.method !== request.method) return;
  const draft = derivedDraftKey(root, key);
  if (!draft || !context.leftovers.judge({ createdByMe: true }).discard) return;
  hold(context.sendDiscard(steps.discardStep(root, draft, context)).catch(() => undefined));
}

/** Sends Edit of the root's active entity (past an own draft); resolves with its draft's key. */
async function edit(
  context: DraftFlowContext,
  root: DraftDescriptor,
  key: Record<string, unknown>,
  request: ODataRequest,
  { written, hold }: { written: string; hold: HoldTurn },
): Promise<Record<string, unknown>> {
  const edited = await sendPastLeftover(context, root, key, request, written).catch(
    (error: unknown) => {
      discardUnanswered(context, root, key, { request, error, hold });
      throw error;
    },
  );
  const draft =
    answerKey(context, edited, root.entityType) ??
    (await draftOf(context, root, key).catch(() => undefined));
  if (draft) return draft;
  throw new Error(
    `${root.set}: the service made a draft and named no key of it; it is left to the service's clean-up`,
  );
}

/** What is known of the written row's keys: its app key, a new row's draft key. */
type RowKeys = Pick<WrittenRow, "key" | "draft">;

/**
 * Prepare (where declared) and Activate of the root's draft; resolves with their answers, Activate's
 * last.
 * The messages of a failure are taken to the written row (by its keys, where known).
 */
async function activate(
  context: DraftFlowContext,
  root: DraftDescriptor,
  draft: Record<string, unknown>,
  written: DraftDescriptor,
  keys: RowKeys = {},
): Promise<ODataResponse[]> {
  try {
    const answers: ODataResponse[] = [];
    const prepare = steps.prepareStep(root, draft, context);
    if (prepare) answers.push(await context.send(prepare.request));
    answers.push(await context.send(steps.activateStep(root, draft, context).request));
    return answers;
  } catch (error) {
    throw retargeted(error, rowOf(context, written, keys));
  }
}

/** The written row, for taking messages to it. */
function rowOf(
  context: DraftFlowContext,
  descriptor: DraftDescriptor,
  { key, draft }: RowKeys,
): WrittenRow {
  const { model, ctx } = context;
  return { model, ctx, descriptor, ...(key ? { key } : {}), ...(draft ? { draft } : {}) };
}

/**
 * Clears the root's draft after a failed step on it, before the caller hears of the failure; one
 * whose call was aborted hears of it at once, and only the record's turn waits (`hold`).
 */
async function clearDraft(
  context: DraftFlowContext,
  root: DraftDescriptor,
  draft: Record<string, unknown>,
  { error, hold }: { error: unknown; hold: HoldTurn },
): Promise<void> {
  const cleared = discard(context, root, draft);
  if (isODataError(error) && error.kind === "aborted") hold(cleared);
  else await cleared;
}

/** A saved row, by its app key. */
interface SavedRow {
  descriptor: DraftDescriptor;
  key: Record<string, unknown>;
}

/**
 * The failure of a write's step on the draft of `row`. The root's draft was just made, so finding
 * none means it was replaced; a node's may be missing because the row itself is, which the saved row
 * tells: gone, the service's answer stays (the write matches nothing).
 */
async function stepFailure(
  context: DraftFlowContext,
  error: unknown,
  row: SavedRow,
  written: string,
): Promise<unknown> {
  if (row.descriptor.kind === "node" && isDraftGone(error)) {
    try {
      await context.send(steps.activeRowStep(row.descriptor, row.key, context));
    } catch (unread) {
      if (isNotFoundError(unread)) return error;
    }
  }
  return draftReplaced(error, written);
}

/** The step of a write on its root's draft, and the saved row the step addresses. */
interface DraftStep {
  row: SavedRow;
  /** Sends the step; resolves with its answer and what it knows of the written row's keys. */
  send(draft: Record<string, unknown>): Promise<{ keys: RowKeys; own: ODataResponse }>;
}

/**
 * Runs a write in its root's draft, in the root record's turn: Edit (`If-Match` the caller's
 * `etag` on a root; on a node the root's `draftMatch`, the caller's token being the node's),
 * `step` on the draft, Prepare and Activate. The result is the written row's keys, as far as the
 * step knows them, and the steps' answers.
 */
async function inRootDraft(
  context: DraftFlowContext,
  written: DraftDescriptor,
  rootKey: Record<string, unknown>,
  etag: string | undefined,
  step: DraftStep,
): Promise<{ keys: RowKeys; answers: StepAnswers }> {
  const node = written.kind === "node";
  const root = node ? draftDescriptor(context.model, written.root)! : written;
  const { request } = steps.editStep(root, rootKey, node ? root.draftMatch : etag, context);
  return context.serialize(root.set, rootKey, request, async (hold) => {
    const draft = await edit(context, root, rootKey, request, { written: written.set, hold });
    // The row whose draft the step under way addresses: Prepare and Activate the root's.
    let at = step.row;
    // What follows a successful Activate (reading its answer) is outside: the draft is gone then.
    try {
      const { keys, own } = await step.send(draft);
      at = { descriptor: root, key: rootKey };
      const activated = await activate(context, root, draft, written, keys);
      return { keys, answers: { own, root: activated } };
    } catch (error) {
      const failure = await stepFailure(context, error, at, written.set);
      if (at.descriptor.kind === "node" || !isDraftLost(error)) {
        await clearDraft(context, root, draft, { error, hold });
      }
      throw failure;
    }
  });
}

/**
 * What a saved write answers: Activate's answer read (the row, its ETag, its key). An answer that
 * cannot be read still says the row was saved: the result then holds the key the request knew,
 * else the one Activate's `Location` names, and nothing is discarded.
 */
function saved(
  context: DraftFlowContext,
  answers: StepAnswers,
  written: DraftDescriptor,
  target: WriteTarget,
  known?: Record<string, unknown>,
): ODataWriteResult {
  const { model, ctx } = context;
  const activated = answers.root.at(-1)!;
  let result: ODataWriteResult;
  try {
    result = readWriteResponse(activated, target, model, ctx);
  } catch {
    result = {};
    const location = activated.headers.location || activated.headers["odata-entityid"];
    const named = location ? parseEntityKey(location, target.entityType, model, ctx) : undefined;
    const key = known ?? (named && appKey(model, target.entityType, named));
    if (key) result.key = key;
  }
  const key = result.key ?? known;
  return withMessages(result, answers, rowOf(context, written, key ? { key } : {}));
}

/** The result with what the draft steps of the save told (`savedMessages`). */
function withMessages<T extends { messages?: ODataMessage[] }>(
  result: T,
  answers: StepAnswers,
  row: WrittenRow,
): T {
  const messages = savedMessages(answers, row);
  if (messages) result.messages = messages;
  return result;
}

function withDropped(result: ODataWriteResult, dropped: string[]): ODataWriteResult {
  if (dropped.length > 0) result.dropped = dropped;
  return result;
}

/**
 * The app key of a node's root, from the node's app key: by the referential constraints of the
 * route where the keys hold them, else read (`GET Node(…)/_Root?$select=…`) for the rest of it.
 */
async function rootKeyOf(
  context: DraftFlowContext,
  node: DraftDescriptor,
  key: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  let set = node.set;
  let values = key;
  let index = 0;
  for (const hop of node.route) {
    const from = values;
    const missing = Object.values(hop.key ?? {}).find((at) => from[at] === undefined);
    // A hop without a navigation is read from the node's own key: a part of it was not given.
    if (hop.navigation === undefined && missing !== undefined) {
      throw new ODataValueError("MISSING_KEY", `Key property "${missing}" is not provided`, {
        property: missing,
      });
    }
    if (!hop.key || missing !== undefined) break;
    values = Object.fromEntries(Object.entries(hop.key).map(([name, at]) => [name, from[at]]));
    set = hop.set;
    index++;
  }
  if (index === node.route.length) return values;
  const answer = await context.send(
    steps.rootKeyStep(set, values, node.route.slice(index), context),
  );
  const wire = readEntity(answer.body, context.ctx);
  if (!wire) {
    throw new ODataWriteError("INVALID_KEY", `The ${node.set} row belongs to no ${node.root} row`, {
      path: node.set,
    });
  }
  const rootType = context.model.entitySets[node.root]!.entityType;
  const { data } = decodeEntity(wire, rootType, context.model, context.ctx);
  return appKey(context.model, rootType, data);
}

/** The parent's app key from a new node row's own foreign key. */
function parentKeyOf(
  node: DraftDescriptor,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const parent = node.parent!;
  const key: Record<string, unknown> = {};
  for (const [name, at] of Object.entries(parent.key)) {
    const value = data[at];
    if (value === undefined || value === null) {
      throw new ODataWriteError(
        "INVALID_VALUE",
        `"${at}" is required: it names the ${parent.set} row a new ${node.set} row belongs to`,
        { path: at },
      );
    }
    key[name] = value;
  }
  return key;
}

// ---------------------------------------------------------------------------------------------
// Writes

/** Creates an entity of a draft-enabled set. */
export async function draftCreate(
  context: DraftFlowContext,
  descriptor: DraftDescriptor,
  data: Record<string, unknown>,
): Promise<ODataWriteResult> {
  if (descriptor.kind === "root") {
    const planned = steps.createStep(descriptor.set, data, context);
    const created = await context.send(planned.request);
    const draft = answerKey(context, created, descriptor.entityType);
    if (descriptor.insert === "active" && !draft) {
      // The service saved the row itself: its answer is read as on a set without drafts.
      const { model, ctx } = context;
      return withDropped(readWriteResponse(created, planned.target, model, ctx), planned.dropped);
    }
    // A new draft, also where the service declares a NewAction but its POST still drafts (an
    // older SAP CAP): Prepare and Activate save it.
    if (!draft) {
      throw new Error(
        `${descriptor.set}: the service created a draft and named no key of it; it is left to the service's clean-up`,
      );
    }
    const activated = await activate(context, descriptor, draft, descriptor).catch(
      async (error: unknown) => {
        // A new row has no turn to keep: no other save knows its key.
        await clearDraft(context, descriptor, draft, { error, hold: () => undefined });
        throw error;
      },
    );
    const answers = { own: created, root: activated };
    return withDropped(saved(context, answers, descriptor, planned.target), planned.dropped);
  }

  const parentKey = parentKeyOf(descriptor, data);
  const parent = draftDescriptor(context.model, descriptor.parent!.set)!;
  // The payload is checked before any call.
  const { dropped } = steps.createChildStep(descriptor, draftKey(parentKey), data, context);
  const rootKey = await rootKeyOf(context, parent, parentKey);
  const insert = async (draft: Record<string, unknown>) => {
    const parentDraft = parent.kind === "root" ? draft : await draftOf(context, parent, parentKey);
    const planned = steps.createChildStep(descriptor, parentDraft, data, context);
    const created = await context.send(planned.request);
    // The new row's key, unless a part the service assigns is still empty in its draft; its
    // draft key tells its messages from another new row's.
    const own = answerKey(context, created, descriptor.entityType);
    const key = own && assignedKey(context.model, descriptor.entityType, own);
    return { keys: { ...(key ? { key } : {}), ...(own ? { draft: own } : {}) }, own: created };
  };
  const { keys, answers } = await inRootDraft(context, descriptor, rootKey, undefined, {
    row: { descriptor: parent, key: parentKey },
    send: insert,
  });
  const result: ODataWriteResult = keys.key ? { key: keys.key } : {};
  return withDropped(withMessages(result, answers, rowOf(context, descriptor, keys)), dropped);
}

/** Updates (`update`) or replaces (`replace`) an entity of a draft-enabled set. */
export async function draftChange(
  context: DraftFlowContext,
  descriptor: DraftDescriptor,
  key: Record<string, unknown>,
  data: Record<string, unknown>,
  mode: "update" | "replace",
  etag: string | undefined,
): Promise<ODataWriteResult> {
  const app = appKey(context.model, descriptor.entityType, key);
  const change = (draft: Record<string, unknown>) =>
    steps.changeStep(descriptor, draft, data, mode, context);
  // The payload is checked before any call; one with nothing left to write sends nothing.
  const planned = change(draftKey(app));
  if (planned.nothingToSend) return { dropped: planned.dropped, skipped: true };

  const row = { descriptor, key: app };
  if (descriptor.kind === "root") {
    const { answers } = await inRootDraft(context, descriptor, app, etag, {
      row,
      send: async (draft) => ({
        keys: { key: app },
        own: await context.send(change(draft).request),
      }),
    });
    return withDropped(saved(context, answers, descriptor, planned.target, app), planned.dropped);
  }
  const rootKey = await rootKeyOf(context, descriptor, app);
  const { answers } = await inRootDraft(context, descriptor, rootKey, etag, {
    row,
    send: async () => ({
      keys: { key: app },
      own: await context.send(change(await draftOf(context, descriptor, app)).request),
    }),
  });
  const result = withMessages({}, answers, rowOf(context, descriptor, { key: app }));
  return withDropped(result, planned.dropped);
}

/** Deletes an entity of a draft-enabled set. */
export async function draftRemove(
  context: DraftFlowContext,
  descriptor: DraftDescriptor,
  key: Record<string, unknown>,
  etag: string | undefined,
): Promise<ODataRemoveResult> {
  const app = appKey(context.model, descriptor.entityType, key);
  if (descriptor.kind === "root") {
    const request = steps.deleteStep(descriptor.set, app, etag, context);
    return context.serialize(descriptor.set, app, request, async () => {
      const answer = await sendPastLeftover(context, descriptor, app, request, descriptor.set);
      return answer.messages ? { messages: answer.messages } : {};
    });
  }
  const rootKey = await rootKeyOf(context, descriptor, app);
  const { answers } = await inRootDraft(context, descriptor, rootKey, etag, {
    row: { descriptor, key: app },
    send: async () => {
      const draft = await draftOf(context, descriptor, app);
      const own = await context.send(steps.deleteStep(descriptor.set, draft, "*", context));
      return { keys: { key: app }, own };
    },
  });
  return withMessages({}, answers, rowOf(context, descriptor, { key: app }));
}
