import { decodeEntity, decodeValue, keyProperties, readEntity } from "../codec";
import type { ODataMessage, ODataRequest, ODataResponse } from "../protocol";
import type { ODataRemoveResult, ODataWriteResult } from "../service/types";
import { ODataWriteError } from "../write/errors";
import { parseEntityKey } from "../write/location";
import type { WriteTarget } from "../write/entity";
import { readWriteResponse } from "../write/response";
import {
  draftLocked,
  isDraftConflict,
  retargeted,
  retargetedMessages,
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
 *   draft), Prepare, Activate; the key is read from Activate's answer (late numbering). Delete: a
 *   plain `DELETE` of the active entity.
 * - **Node**: Edit of its root (`If-Match` the root's `draftMatch`: the caller's token is the
 *   node's, not the root's), the node's draft changed, created (`POST` to the parent draft's
 *   navigation) or deleted, then Prepare and Activate of the root.
 * - A step on the draft carries `If-Match` as the descriptor's `draftMatch` says; a `DELETE` of a
 *   draft always `*`.
 * - A failure once a draft exists discards it (the root's `DiscardAction`, else `DELETE` on its
 *   key) and reports the failure; a discard that fails too is handed to `onDiscardFailure`.
 * - An Edit or a root's `DELETE` refused because a draft or a lock exists is judged by the host's
 *   leftover strategy: a conflict (`DRAFT_LOCKED`), or an own leftover discarded and the request
 *   sent again, once.
 *
 * The draft's key is taken from the service's answer to Edit or `POST` where it gives one. Where
 * none does (a child row's draft, a leftover), it is the business key with `IsActiveEntity=false`
 * where the descriptor says the key is the same (OData v4), else read from the active row's
 * `SiblingEntity` (OData v2, a key with `DraftUUID`), as SAP's own v2 clients find a draft.
 */

export interface DraftFlowContext extends steps.StepContext {
  /** Sends one request of the write. */
  send(request: ODataRequest): Promise<ODataResponse>;
  /**
   * Sends a discard: as `send`, but whatever became of the call (its signal aborted, its time
   * ran out), so no draft is left behind for that.
   */
  sendDiscard(request: ODataRequest): Promise<ODataResponse>;
  /** The host's policy about leftover drafts. */
  leftovers: DraftLeftoverStrategy;
  /** The time, in milliseconds since the epoch. */
  now(): number;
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
    run: () => Promise<T>,
  ): Promise<T>;
}

/** The descriptor of the draft root whose draft carries the write. */
function rootOf(context: DraftFlowContext, descriptor: DraftDescriptor): DraftDescriptor {
  return descriptor.kind === "root" ? descriptor : draftDescriptor(context.model, descriptor.root)!;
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
 * A row with no draft is `undefined`, or with `required` an `INVALID_KEY` error.
 */
async function draftOf(
  context: DraftFlowContext,
  written: DraftDescriptor,
  app: Record<string, unknown>,
  required: true,
): Promise<Record<string, unknown>>;
async function draftOf(
  context: DraftFlowContext,
  written: DraftDescriptor,
  app: Record<string, unknown>,
  required: false,
): Promise<Record<string, unknown> | undefined>;
async function draftOf(
  context: DraftFlowContext,
  written: DraftDescriptor,
  app: Record<string, unknown>,
  required: boolean,
): Promise<Record<string, unknown> | undefined> {
  const derived = derivedDraftKey(written, app);
  if (derived) return derived;
  let found: Record<string, unknown> | undefined;
  try {
    const answer = await context.send(steps.siblingStep(written, app, context));
    found = answerKey(context, answer, written.entityType);
  } catch (error) {
    if (required) throw error;
  }
  if (found || !required) return found;
  throw new ODataWriteError(
    "INVALID_KEY",
    `The ${written.set} row has no draft in its root's draft`,
    { path: written.set },
  );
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
    context.onDiscardFailure(error);
    return false;
  }
}

/**
 * Sends a request on the root's active entity (Edit, a root's `DELETE`). One a draft or lock
 * refuses is judged by the leftover strategy: an own leftover is discarded and the request sent
 * again, once; anything else is `DRAFT_LOCKED`.
 */
async function sendPastLeftover(
  context: DraftFlowContext,
  root: DraftDescriptor,
  key: Record<string, unknown>,
  request: ODataRequest,
  written: string,
): Promise<ODataResponse> {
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
    const verdict = context.leftovers.judge(administration, context.now());
    if (!verdict.reclaim) throw draftLocked(error, written, verdict.message);
    const leftover = await draftOf(context, root, key, false);
    if (!leftover || !(await discard(context, root, leftover))) throw draftLocked(error, written);
  }
  try {
    return await context.send(request);
  } catch (again) {
    throw isDraftConflict(again) ? draftLocked(again, written) : again;
  }
}

/** Edits the root's active entity (past an own leftover); resolves with the key of its draft. */
async function edit(
  context: DraftFlowContext,
  root: DraftDescriptor,
  key: Record<string, unknown>,
  etag: string | undefined,
  written: string,
): Promise<Record<string, unknown>> {
  const { request } = steps.editStep(root, key, etag, context);
  const edited = await sendPastLeftover(context, root, key, request, written);
  const draft =
    answerKey(context, edited, root.entityType) ?? (await draftOf(context, root, key, false));
  if (draft) return draft;
  throw new Error(
    `${root.set}: the service made a draft and named no key of it; it is left to the service's clean-up`,
  );
}

/**
 * Prepare (where declared) and Activate of the root's draft; resolves with Activate's answer.
 * The messages of a failure are taken to the written row (its app key, where known).
 */
async function activate(
  context: DraftFlowContext,
  root: DraftDescriptor,
  draft: Record<string, unknown>,
  written: DraftDescriptor,
  key?: Record<string, unknown>,
): Promise<ODataResponse> {
  try {
    const prepare = steps.prepareStep(root, draft, context);
    if (prepare) await context.send(prepare.request);
    return await context.send(steps.activateStep(root, draft, context).request);
  } catch (error) {
    throw retargeted(error, rowOf(context, written, key));
  }
}

/** The written row, for taking messages to it. */
function rowOf(
  context: DraftFlowContext,
  descriptor: DraftDescriptor,
  key: Record<string, unknown> | undefined,
): WrittenRow {
  const { model, ctx } = context;
  return key ? { model, ctx, descriptor, key } : { model, ctx, descriptor };
}

/**
 * Runs the steps on a draft that exists, up to Activate's answer; a failure discards it first.
 * What follows a successful Activate (reading its answer) is outside: the draft is gone then.
 */
async function onDraft<T>(
  context: DraftFlowContext,
  root: DraftDescriptor,
  draft: Record<string, unknown>,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    await discard(context, root, draft);
    throw error;
  }
}

/**
 * What a saved write answers: Activate's answer read (the row, its ETag, its key). An answer that
 * cannot be read still says the row was saved: the result then holds the key the request knew,
 * else the one Activate's `Location` names, and nothing is discarded.
 */
function saved(
  context: DraftFlowContext,
  activated: ODataResponse,
  written: DraftDescriptor,
  target: WriteTarget,
  known?: Record<string, unknown>,
): ODataWriteResult {
  const { model, ctx } = context;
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
  return withMessages(result, activated, rowOf(context, written, result.key ?? known));
}

/**
 * The messages of an answer, as a result carries them; those of an activation (`row`) with their
 * targets taken to the written row, as its errors' are.
 */
function withMessages<T extends { messages?: ODataMessage[] }>(
  result: T,
  response: ODataResponse,
  row?: WrittenRow,
): T {
  if (response.messages) {
    result.messages = row ? retargetedMessages(response.messages, row) : response.messages;
  }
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
    if (!hop.key || !Object.values(hop.key).every((at) => from[at] !== undefined)) break;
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
  const root = rootOf(context, descriptor);
  if (descriptor.kind === "root") {
    const planned = steps.createStep(descriptor.set, data, context);
    const created = await context.send(planned.request);
    const draft = answerKey(context, created, root.entityType);
    if (!draft) {
      throw new Error(
        `${descriptor.set}: the service created a draft and named no key of it; it is left to the service's clean-up`,
      );
    }
    const activated = await onDraft(context, root, draft, () =>
      activate(context, root, draft, descriptor),
    );
    return withDropped(saved(context, activated, descriptor, planned.target), planned.dropped);
  }

  const parentKey = parentKeyOf(descriptor, data);
  const parent = draftDescriptor(context.model, descriptor.parent!.set)!;
  // The payload is checked before any call.
  const { dropped } = steps.createChildStep(descriptor, draftKey(parentKey), data, context);
  const rootKey = await rootKeyOf(context, parent, parentKey);
  const first = steps.editStep(root, rootKey, root.draftMatch, context).request;
  return context.serialize(root.set, rootKey, first, async () => {
    const draft = await edit(context, root, rootKey, root.draftMatch, descriptor.set);
    const { key, activated } = await onDraft(context, root, draft, async () => {
      const parentDraft =
        parent.kind === "root" ? draft : await draftOf(context, parent, parentKey, true);
      const planned = steps.createChildStep(descriptor, parentDraft, data, context);
      const created = await context.send(planned.request);
      // The new row's key, unless a part the service assigns is still empty in its draft.
      const answered = answerKey(context, created, descriptor.entityType);
      const key = answered && assignedKey(context.model, descriptor.entityType, answered);
      return { key, activated: await activate(context, root, draft, descriptor, key) };
    });
    const result: ODataWriteResult = key ? { key } : {};
    const row = rowOf(context, descriptor, key);
    return withDropped(withMessages(result, activated, row), dropped);
  });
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
  const root = rootOf(context, descriptor);
  const app = appKey(context.model, descriptor.entityType, key);
  // The payload is checked before any call; one with nothing left to write sends nothing.
  const planned = steps.changeStep(descriptor, draftKey(app), data, mode, context);
  if (planned.nothingToSend) return { dropped: planned.dropped, skipped: true };

  if (descriptor.kind === "root") {
    const first = steps.editStep(root, app, etag, context).request;
    return context.serialize(root.set, app, first, async () => {
      const draft = await edit(context, root, app, etag, descriptor.set);
      const activated = await onDraft(context, root, draft, async () => {
        await context.send(steps.changeStep(descriptor, draft, data, mode, context).request);
        return activate(context, root, draft, descriptor);
      });
      return withDropped(
        saved(context, activated, descriptor, planned.target, app),
        planned.dropped,
      );
    });
  }
  const rootKey = await rootKeyOf(context, descriptor, app);
  const first = steps.editStep(root, rootKey, root.draftMatch, context).request;
  return context.serialize(root.set, rootKey, first, async () => {
    const draft = await edit(context, root, rootKey, root.draftMatch, descriptor.set);
    const activated = await onDraft(context, root, draft, async () => {
      const own = await draftOf(context, descriptor, app, true);
      await context.send(steps.changeStep(descriptor, own, data, mode, context).request);
      return activate(context, root, draft, descriptor, app);
    });
    const row = rowOf(context, descriptor, app);
    return withDropped(withMessages({}, activated, row), planned.dropped);
  });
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
    return context.serialize(descriptor.set, app, request, async () =>
      withMessages({}, await sendPastLeftover(context, descriptor, app, request, descriptor.set)),
    );
  }
  const root = rootOf(context, descriptor);
  const rootKey = await rootKeyOf(context, descriptor, app);
  const first = steps.editStep(root, rootKey, root.draftMatch, context).request;
  return context.serialize(root.set, rootKey, first, async () => {
    const draft = await edit(context, root, rootKey, root.draftMatch, descriptor.set);
    const activated = await onDraft(context, root, draft, async () => {
      const own = await draftOf(context, descriptor, app, true);
      await context.send(steps.deleteStep(descriptor.set, own, "*", context));
      return activate(context, root, draft, descriptor, app);
    });
    return withMessages({}, activated, rowOf(context, descriptor, app));
  });
}
