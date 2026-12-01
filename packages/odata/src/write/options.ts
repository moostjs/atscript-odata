import type { ServiceModel } from "../edm/model";
import type { ProtocolContext } from "../protocol";

export interface WriteRequestOptions {
  /**
   * Whether the service should answer a create, update or replace with the entity.
   *
   * - unset: nothing is asked. Both versions answer a create with the entity and an update with
   *   no content.
   * - `true`: v4 sends `Prefer: return=representation`. OData v2 has no way to ask: a create
   *   answers with the entity anyway, an update or replace never does.
   * - `false`: v4 sends `Prefer: return=minimal`; v2 has no way to ask.
   */
  returnEntity?: boolean;
}

export interface WriteEnv {
  model: ServiceModel;
  ctx: ProtocolContext;
  returnEntity: boolean | undefined;
}

export function writeEnv(
  model: ServiceModel,
  ctx: ProtocolContext,
  options: WriteRequestOptions = {},
): WriteEnv {
  return { model, ctx, returnEntity: options.returnEntity };
}
