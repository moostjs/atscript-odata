import type { ServiceModel } from "../edm/model";
import type { ODataRequest, ProtocolContext } from "../protocol";
import { writeRefusal, type EntitySetWrite } from "../query/describe";
import { writeEnv, type WriteEnv, type WriteRequestOptions } from "./options";
import { entityPayload, type WriteMode } from "./payload";
import { entityPath, openCollection, type WriteCollection } from "./target";

/** A create: `POST` to an entity set. */
export interface CreateSpec {
  /** The entity set to create in. */
  entitySet: string;
  /**
   * The entity, with Atscript-side values. A navigation member holds related entities to create
   * with it (deep insert).
   */
  data: Record<string, unknown>;
}

/** An update (partial) or a replace (whole entity) of one entity. */
export interface UpdateSpec {
  entitySet: string;
  /** All key properties, Atscript-side values. */
  key: Record<string, unknown>;
  /** The properties to set (update), or the whole entity (replace). No navigation members. */
  data: Record<string, unknown>;
  /**
   * The ETag the entity had when it was read, sent as `If-Match`; `*` to overwrite whatever is
   * there. Without it no `If-Match` is sent, also when the entity set declares optimistic
   * concurrency: the service then answers for itself (`428` or `412`, see `writeFailureOf`).
   */
  etag?: string;
}

export type DeleteSpec = Omit<UpdateSpec, "data">;

/** What a write addresses. */
export interface WriteTarget {
  /** Qualified name of the entity type; empty when the model does not know it. */
  entityType: string;
  /** The entity set whose capabilities applied. */
  entitySet: string;
}

/** Everything one write comes down to. */
export interface WritePlan {
  request: ODataRequest;
  target: WriteTarget;
  /**
   * Payload members left out of the request because they may not be written (computed, immutable
   * on an update or replace, update-only on a create), as paths in the caller's payload with `.`
   * between segments (`ChangedAt`, `Items.0.ItemNo`).
   */
  dropped: string[];
  /**
   * An update or replace whose payload had members and every one of them was dropped: there is
   * nothing to write. The request is what would go out all the same (an empty body); the service
   * engine sends none.
   */
  nothingToSend?: true;
}

/**
 * Refuses a write the entity set does not allow, by `writeRefusal`. It is given the facts it
 * judges by, as `describeEntitySet` states them, not the whole description, which would resolve
 * every key property and navigation of the set on each write.
 */
function gate(collection: WriteCollection, write: EntitySetWrite, env: WriteEnv): void {
  const { set } = collection;
  const { addressable, draft, insertable, updatable, deletable } = set.capabilities;
  const parameters = env.model.entityTypes[set.entityType]?.parameters === true;
  const refusal = writeRefusal(
    { name: set.name, addressable, draft, parameters, insertable, updatable, deletable },
    write,
  );
  if (refusal) throw refusal;
}

function targetOf(collection: WriteCollection): WriteTarget {
  return { entityType: collection.members?.name ?? "", entitySet: collection.set.name };
}

function headersOf(etag: string | undefined, env: WriteEnv, body: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  if (etag !== undefined && etag !== "") headers["If-Match"] = etag;
  if (body && env.ctx.version === "v4" && env.returnEntity !== undefined) {
    headers.Prefer = env.returnEntity ? "return=representation" : "return=minimal";
  }
  return headers;
}

function requestOf(
  method: ODataRequest["method"],
  path: string,
  headers: Record<string, string>,
  body?: Record<string, unknown>,
): ODataRequest {
  const request: ODataRequest = { method, path };
  if (Object.keys(headers).length > 0) request.headers = headers;
  if (body) request.body = body;
  return request;
}

/**
 * Plans a create: `POST` of the entity to its entity set. Related entities in the payload are created with it (deep insert), whatever
 * their own entity set says about creating.
 *
 * @throws ODataWriteError when the model refuses the write or the payload does not fit.
 */
export function planCreate(
  spec: CreateSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): WritePlan {
  const env = writeEnv(model, ctx, options);
  const collection = openCollection(spec.entitySet, env);
  gate(collection, "insert", env);
  const target = targetOf(collection);
  const dropped: string[] = [];
  const body = entityPayload(spec.data, target.entityType, "create", env, "", dropped);
  return {
    request: requestOf("POST", collection.path, headersOf(undefined, env, true), body),
    target,
    dropped,
  };
}

function planChange(
  spec: UpdateSpec,
  mode: Exclude<WriteMode, "create">,
  env: WriteEnv,
): WritePlan {
  const collection = openCollection(spec.entitySet, env);
  gate(collection, "update", env);
  const target = targetOf(collection);
  const dropped: string[] = [];
  const body = entityPayload(spec.data, target.entityType, mode, env, "", dropped);
  const method = mode === "replace" ? "PUT" : env.ctx.version === "v2" ? "MERGE" : "PATCH";
  const plan: WritePlan = {
    request: requestOf(
      method,
      entityPath(collection, spec.key, env),
      headersOf(spec.etag, env, true),
      body,
    ),
    target,
    dropped,
  };
  // Every member dropped: control information (`@odata.type`) alone is nothing to send.
  const empty = Object.keys(body).every((name) => name.startsWith("@"));
  if (dropped.length > 0 && empty) plan.nothingToSend = true;
  return plan;
}

/**
 * Plans a partial update: only the properties in the payload change. `MERGE` on v2 (the
 * transport may tunnel it through `POST`), `PATCH` on v4.
 *
 * @throws ODataWriteError when the model refuses the write or the payload does not fit.
 */
export function planUpdate(
  spec: UpdateSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): WritePlan {
  return planChange(spec, "update", writeEnv(model, ctx, options));
}

/**
 * Plans a replace: `PUT` of the whole entity; what the payload leaves out goes back to its
 * default. Read-only properties are left out all the same.
 *
 * @throws ODataWriteError when the model refuses the write or the payload does not fit.
 */
export function planReplace(
  spec: UpdateSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): WritePlan {
  return planChange(spec, "replace", writeEnv(model, ctx, options));
}

/**
 * Plans a delete of one entity.
 *
 * @throws ODataWriteError when the model refuses the write or the key does not fit.
 */
export function planDelete(
  spec: DeleteSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): WritePlan {
  const env = writeEnv(model, ctx, options);
  const collection = openCollection(spec.entitySet, env);
  gate(collection, "delete", env);
  return {
    request: requestOf(
      "DELETE",
      entityPath(collection, spec.key, env),
      headersOf(spec.etag, env, false),
    ),
    target: targetOf(collection),
    dropped: [],
  };
}

/** The request of {@link planCreate}. */
export function buildCreateRequest(
  spec: CreateSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): ODataRequest {
  return planCreate(spec, model, ctx, options).request;
}

/** The request of {@link planUpdate}. */
export function buildUpdateRequest(
  spec: UpdateSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): ODataRequest {
  return planUpdate(spec, model, ctx, options).request;
}

/** The request of {@link planReplace}. */
export function buildReplaceRequest(
  spec: UpdateSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): ODataRequest {
  return planReplace(spec, model, ctx, options).request;
}

/** The request of {@link planDelete}. */
export function buildDeleteRequest(
  spec: DeleteSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): ODataRequest {
  return planDelete(spec, model, ctx, options).request;
}
