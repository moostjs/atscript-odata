import { encodePathSegment } from "../codec";
import { structuredMembers } from "../codec/types";
import type { ServiceModel } from "../edm/model";
import type { ODataRequest, ProtocolContext } from "../protocol";
import { planCreate, planDelete, planReplace, planUpdate, type WritePlan } from "../write/entity";
import { ODataWriteError } from "../write/errors";
import { planOperation, type OperationPlan } from "../write/operation";
import { writeEnv } from "../write/options";
import { entityPayload } from "../write/payload";
import { entityPath, openCollection } from "../write/target";
import type { DraftActions, DraftDescriptor, DraftHop } from "./descriptor";
import { draftMembers } from "./members";

/**
 * The requests of the draft steps, built on the engine's own builders (`planOperation`, the
 * entity builders). They send nothing. An app key addresses the active entity (the key builders
 * fill in `IsActiveEntity=true`); `draftKey` (or the key the service's answer gave) the draft.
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

/** The path of an entity of `set`, built without the set's write rules. */
function pathOf(set: string, key: Record<string, unknown>, { model, ctx }: StepContext): string {
  const env = writeEnv(model, ctx);
  return entityPath(openCollection(set, env), key, env);
}

/**
 * The protocol of a draft step's call: an OData v2 function import (`POST`, its parameters in the
 * URL, no body) declares `Content-Type: application/json` under every dialect
 * (`v2OperationContentType`), as SAP's own v2 DraftController sends it: SAP CAP's v2 adapter
 * reads the URL parameters only then, and without `PreserveChanges` an Edit takes over another
 * user's expired draft.
 */
function declaringJson(ctx: ProtocolContext): ProtocolContext {
  return { ...ctx, dialect: { ...ctx.dialect, v2OperationContentType: true } };
}

/**
 * `Edit` on the root's active entity: `PreserveChanges=true` where the action declares it (an
 * existing draft is then reported, never overwritten), and `If-Match` the caller's version token
 * (the root's `draftMatch` for a node's write, whose token is not the root's).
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
      bound: { entitySet: root.root, key },
      etag,
    },
    model,
    declaringJson(ctx),
  );
}

/**
 * A draft action bound to the root's draft (Prepare, Activate, Discard), `If-Match` the root's
 * `draftMatch`.
 */
function actionOnDraft(
  root: DraftDescriptor,
  operation: string,
  draft: Record<string, unknown>,
  { model, ctx }: StepContext,
): OperationPlan {
  return planOperation(
    { operation, bound: { entitySet: root.root, key: draft }, etag: root.draftMatch },
    model,
    declaringJson(ctx),
  );
}

/** `PreparationAction` on the root's draft; `undefined` where the root declares none. */
export function prepareStep(
  root: DraftDescriptor,
  draft: Record<string, unknown>,
  context: StepContext,
): OperationPlan | undefined {
  const { prepare } = actionsOf(root);
  return prepare === undefined ? undefined : actionOnDraft(root, prepare, draft, context);
}

/** `ActivationAction` on the root's draft: its answer is the active entity. */
export function activateStep(
  root: DraftDescriptor,
  draft: Record<string, unknown>,
  context: StepContext,
): OperationPlan {
  return actionOnDraft(root, actionsOf(root).activate, draft, context);
}

/**
 * Discards the root's draft: its `DiscardAction` where declared, else `DELETE` on the draft's key
 * (SAP CAP, SADL), `If-Match: *`. The `DELETE` is built without the set's write rules: they speak
 * of the active entities.
 */
export function discardStep(
  root: DraftDescriptor,
  draft: Record<string, unknown>,
  context: StepContext,
): ODataRequest {
  const { discard } = actionsOf(root);
  if (discard !== undefined) return actionOnDraft(root, discard, draft, context).request;
  return {
    method: "DELETE",
    path: pathOf(root.root, draft, context),
    headers: { "If-Match": "*" },
  };
}

/** `PATCH` (`MERGE` on v2: update) or `PUT` (replace) of a draft, `If-Match` the set's `draftMatch`. */
export function changeStep(
  written: DraftDescriptor,
  draft: Record<string, unknown>,
  data: Record<string, unknown>,
  mode: "update" | "replace",
  { model, ctx }: StepContext,
): WritePlan {
  const spec = { entitySet: written.set, key: draft, data, etag: written.draftMatch };
  return mode === "replace" ? planReplace(spec, model, ctx) : planUpdate(spec, model, ctx);
}

/**
 * `POST` of a new root to its set, without `IsActiveEntity`: the service creates a draft, or
 * saves the row (`DraftDescriptor.insert`).
 */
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
  context: StepContext,
): WritePlan {
  const parent = node.parent;
  if (!parent) throw new Error(`${node.set} has no parent its rows are created under`);
  const env = writeEnv(context.model, context.ctx);
  const foreign = new Set(Object.values(parent.key));
  const row = Object.fromEntries(Object.entries(data).filter(([name]) => !foreign.has(name)));
  const dropped: string[] = [];
  const body = entityPayload(row, node.entityType, "create", env, "", dropped);
  const path = `${pathOf(parent.set, parentDraft, context)}/${encodePathSegment(parent.navigation)}`;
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
  return planDelete({ entitySet: set, key, etag }, model, ctx).request;
}

/**
 * Reads the app key of a node's root by navigation from an active entity of `set`:
 * `GET Items(…,IsActiveEntity=true)/_Order?$select=OrderId`, the hops joined.
 */
export function rootKeyStep(
  set: string,
  key: Record<string, unknown>,
  hops: readonly DraftHop[],
  context: StepContext,
): ODataRequest {
  const { model } = context;
  const last = hops.at(-1);
  const rootType = last ? model.entitySets[last.set]?.entityType : undefined;
  const select = (rootType === undefined ? undefined : draftMembers(model, rootType)?.key) ?? [];
  if (select.length === 0 || hops.some((hop) => hop.navigation === undefined)) {
    throw new ODataWriteError("INVALID_BINDING", `${set} has no way to its draft root`, {
      path: set,
    });
  }
  const navigations = hops.map((hop) => encodePathSegment(hop.navigation!)).join("/");
  return {
    method: "GET",
    path: `${pathOf(set, key, context)}/${navigations}`,
    query: [["$select", select.join(",")]],
  };
}

/**
 * Reads the draft of an active row by its `SiblingEntity`, where its key is its own (OData v2):
 * `GET Items(…,IsActiveEntity=true)/SiblingEntity?$select=<its key properties>`.
 */
export function siblingStep(
  written: DraftDescriptor,
  key: Record<string, unknown>,
  context: StepContext,
): ODataRequest {
  const select = structuredMembers(written.entityType, "entity", context.model)?.key ?? [];
  return {
    method: "GET",
    path: `${pathOf(written.set, key, context)}/SiblingEntity`,
    query: [["$select", select.join(",")]],
  };
}

/** Reads the saved row of `written` by its app key, for whether it exists: its key alone. */
export function activeRowStep(
  written: DraftDescriptor,
  key: Record<string, unknown>,
  context: StepContext,
): ODataRequest {
  const select = Object.keys(key).join(",");
  return { method: "GET", path: pathOf(written.set, key, context), query: [["$select", select]] };
}

/** Reads the `DraftAdministrativeData` of the root's active entity: who holds its draft, since when. */
export function administrationStep(
  root: DraftDescriptor,
  key: Record<string, unknown>,
  context: StepContext,
): ODataRequest {
  return { method: "GET", path: `${pathOf(root.root, key, context)}/DraftAdministrativeData` };
}
