import { encodePathSegment } from "../codec";
import type { ServiceModel } from "../edm/model";
import type { ODataRequest, ProtocolContext } from "../protocol";
import { planCreate, planDelete, planReplace, planUpdate, type WritePlan } from "../write/entity";
import { ODataWriteError } from "../write/errors";
import { planOperation, type OperationPlan } from "../write/operation";
import { writeEnv } from "../write/options";
import { entityPayload } from "../write/payload";
import { entityPath, openCollection } from "../write/target";
import type { DraftActions, DraftDescriptor, DraftHop } from "./descriptor";
import { activeKey } from "./keys";
import { draftMembers } from "./members";

/**
 * The requests of the draft steps, built on the engine's own builders (`planOperation`, the
 * entity builders). They send nothing. A key passed here is a wire key: `activeKey` addresses the
 * active entity, `draftKey` (or the key the service's answer gave) the draft.
 */

/** What every step is built for: the service model and the protocol. */
export interface StepContext {
  model: ServiceModel;
  ctx: ProtocolContext;
}

/** The actions of a root, which every draft step of its draft calls. */
function actionsOf(descriptor: DraftDescriptor): DraftActions {
  if (!descriptor.actions) {
    throw new Error(`${descriptor.root} declares no draft actions`);
  }
  return descriptor.actions;
}

/**
 * `Edit` on the root's active entity: `PreserveChanges=true` where the action declares it (an
 * existing draft is then reported, never overwritten), and `If-Match` the caller's version token
 * (`*` for a node's write, whose token is not the root's).
 */
export function editStep(
  root: DraftDescriptor,
  key: Record<string, unknown>,
  etag: string | undefined,
  { model, ctx }: StepContext,
): OperationPlan {
  const actions = actionsOf(root);
  return planOperation(
    {
      operation: actions.edit,
      ...(actions.preserveChanges ? { parameters: { PreserveChanges: true } } : {}),
      bound: { entitySet: root.root, key: activeKey(model, root.entityType, key) },
      ...(etag === undefined ? {} : { etag }),
    },
    model,
    ctx,
  );
}

/** A draft action bound to the root's draft (Prepare, Activate, Discard), `If-Match: *`. */
function onDraft(
  root: DraftDescriptor,
  operation: string,
  draft: Record<string, unknown>,
  { model, ctx }: StepContext,
): OperationPlan {
  return planOperation(
    { operation, bound: { entitySet: root.root, key: draft }, etag: "*" },
    model,
    ctx,
  );
}

/** `PreparationAction` on the root's draft; `undefined` where the root declares none. */
export function prepareStep(
  root: DraftDescriptor,
  draft: Record<string, unknown>,
  context: StepContext,
): OperationPlan | undefined {
  const { prepare } = actionsOf(root);
  return prepare === undefined ? undefined : onDraft(root, prepare, draft, context);
}

/** `ActivationAction` on the root's draft: its answer is the active entity. */
export function activateStep(
  root: DraftDescriptor,
  draft: Record<string, unknown>,
  context: StepContext,
): OperationPlan {
  return onDraft(root, actionsOf(root).activate, draft, context);
}

/**
 * Discards the root's draft: its `DiscardAction` where declared, else `DELETE` on the draft's key
 * (SAP CAP), `If-Match: *`. The `DELETE` is built without the set's write rules: they speak of the
 * active entities.
 */
export function discardStep(
  root: DraftDescriptor,
  draft: Record<string, unknown>,
  context: StepContext,
): ODataRequest {
  const { discard } = actionsOf(root);
  if (discard !== undefined) return onDraft(root, discard, draft, context).request;
  const env = writeEnv(context.model, context.ctx);
  const path = entityPath(openCollection(root.root, env), draft, env);
  return { method: "DELETE", path, headers: { "If-Match": "*" } };
}

/** `PATCH` (update) or `PUT` (replace) of a draft, `If-Match: *`. */
export function changeStep(
  set: string,
  draft: Record<string, unknown>,
  data: Record<string, unknown>,
  mode: "update" | "replace",
  { model, ctx }: StepContext,
): WritePlan {
  const spec = { entitySet: set, key: draft, data, etag: "*" };
  return mode === "replace" ? planReplace(spec, model, ctx) : planUpdate(spec, model, ctx);
}

/** `POST` of a new root to its set, without `IsActiveEntity`: the service creates a draft. */
export function createStep(
  set: string,
  data: Record<string, unknown>,
  { model, ctx }: StepContext,
): WritePlan {
  return planCreate({ entitySet: set, data }, model, ctx);
}

/**
 * `POST` of a new node row to its parent draft's collection navigation
 * (`Parent(…,IsActiveEntity=false)/Items`). The row's foreign key to the parent is left out: the
 * navigation sets it.
 */
export function createChildStep(
  node: DraftDescriptor,
  parentDraft: Record<string, unknown>,
  data: Record<string, unknown>,
  { model, ctx }: StepContext,
): WritePlan {
  const parent = node.parent;
  if (!parent) throw new Error(`${node.set} has no parent its rows are created under`);
  const env = writeEnv(model, ctx);
  const foreign = new Set(Object.values(parent.key));
  const row = Object.fromEntries(Object.entries(data).filter(([name]) => !foreign.has(name)));
  const dropped: string[] = [];
  const body = entityPayload(row, node.entityType, "create", env, "", dropped);
  const path = `${entityPath(openCollection(parent.set, env), parentDraft, env)}/${encodePathSegment(parent.navigation)}`;
  return {
    request: { method: "POST", path, body },
    target: { entityType: node.entityType, entitySet: node.set },
    dropped,
  };
}

/**
 * `DELETE` of an entity: a root's active entity with the caller's `If-Match`, a node's draft with
 * `*` (on activation the service deletes the active row).
 */
export function deleteStep(
  set: string,
  key: Record<string, unknown>,
  etag: string | undefined,
  { model, ctx }: StepContext,
): ODataRequest {
  return planDelete({ entitySet: set, key, ...(etag === undefined ? {} : { etag }) }, model, ctx)
    .request;
}

/**
 * Reads the app key of a node's root by navigation from an active entity of `set`:
 * `GET Items(…,IsActiveEntity=true)/_Order?$select=OrderId`, the hops joined.
 */
export function rootKeyStep(
  set: string,
  key: Record<string, unknown>,
  hops: readonly DraftHop[],
  { model, ctx }: StepContext,
): ODataRequest {
  const env = writeEnv(model, ctx);
  const collection = openCollection(set, env);
  const from = activeKey(model, collection.set.entityType, key);
  const last = hops.at(-1);
  const rootType = last ? model.entitySets[last.set]?.entityType : undefined;
  const select = (rootType === undefined ? undefined : draftMembers(model, rootType)?.key) ?? [];
  if (!last || select.length === 0) {
    throw new ODataWriteError("INVALID_BINDING", `${set} has no way to its draft root`, {
      path: set,
    });
  }
  const navigations = hops.map((hop) => encodePathSegment(hop.navigation)).join("/");
  return {
    method: "GET",
    path: `${entityPath(collection, from, env)}/${navigations}`,
    query: [["$select", select.join(",")]],
  };
}

/** Reads the `DraftAdministrativeData` of the root's active entity: who holds its draft, since when. */
export function administrationStep(
  root: DraftDescriptor,
  key: Record<string, unknown>,
  { model, ctx }: StepContext,
): ODataRequest {
  const env = writeEnv(model, ctx);
  const collection = openCollection(root.root, env);
  const path = entityPath(collection, activeKey(model, root.entityType, key), env);
  return { method: "GET", path: `${path}/DraftAdministrativeData` };
}
