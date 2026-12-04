import type { ServiceModel } from "../edm/model";
import type { ODataRequest, ODataResponse, ProtocolContext } from "../protocol";
import { refusalOf } from "../query/describe";
import type { ODataRemoveResult, ODataWriteResult } from "../service/types";
import { draftDescriptor, type DraftWrite } from "./descriptor";
import { draftChange, draftCreate, draftRemove, type DraftFlowContext } from "./flows";
import { leftoverStrategy, type DraftLeftovers } from "./leftovers";

/**
 * Writes to draft-enabled entity sets: the service's draft steps run inside one ordinary save, so
 * an app never sees a draft (see `flows`). The service engine hands every write of such a set
 * here; everything about drafts lives in this folder.
 */

export {
  draftDescriptor,
  draftWriteFacts,
  type DraftActions,
  type DraftDescriptor,
  type DraftFlavour,
  type DraftHop,
  type DraftParent,
  type DraftWrite,
  type DraftWriteFacts,
} from "./descriptor";
export { activeKey, appKey, appKeyNames, draftKey } from "./keys";
export {
  OWN_DRAFT_MESSAGE,
  RECLAIM_AFTER,
  leftoverStrategy,
  type DraftAdministration,
  type DraftLeftoverStrategy,
  type DraftLeftovers,
  type LeftoverVerdict,
} from "./leftovers";
export {
  ACTIVE_KEY_VALUES,
  DRAFT_KEY,
  draftMembers,
  isDraftMember,
  isDraftOperation,
  type DraftMembers,
  type DraftRecords,
} from "./members";

/** Sends one request of a write, as the host's call sends it. */
export type DraftSend = (request: ODataRequest) => Promise<ODataResponse>;

/** The draft writes of one service engine. */
export interface DraftWrites {
  /** Whether the entity set is draft-enabled: every write of it goes through here. */
  has(entitySet: string): boolean;
  /** Throws the refusal of a write the set does not allow (`writeRefusal`), before anything is sent. */
  check(entitySet: string, write: DraftWrite): void;
  create(
    entitySet: string,
    data: Record<string, unknown>,
    send: DraftSend,
  ): Promise<ODataWriteResult>;
  change(
    entitySet: string,
    key: Record<string, unknown>,
    data: Record<string, unknown>,
    mode: "update" | "replace",
    etag: string | undefined,
    send: DraftSend,
  ): Promise<ODataWriteResult>;
  remove(
    entitySet: string,
    key: Record<string, unknown>,
    etag: string | undefined,
    send: DraftSend,
  ): Promise<ODataRemoveResult>;
}

export interface DraftWritesOptions {
  model: ServiceModel;
  ctx: ProtocolContext;
  /** The host's policy about own leftover drafts; default `report`. */
  leftovers?: DraftLeftovers;
  /** Where a discard that failed is logged; default `console.warn`. */
  warn?: (message: string) => void;
}

/** The draft writes of a service engine with this model and protocol. */
export function draftWrites(options: DraftWritesOptions): DraftWrites {
  const { model, ctx, warn = console.warn } = options;
  const leftovers = leftoverStrategy(options.leftovers);
  // A discard that failed: the service's own clean-up removes the draft later.
  const onDiscardFailure = (error: unknown) =>
    warn(`A draft could not be discarded; the service removes it later: ${String(error)}`);
  const descriptor = (entitySet: string) => draftDescriptor(model, entitySet)!;
  const context = (send: DraftSend): DraftFlowContext => ({
    model,
    ctx,
    send,
    leftovers,
    now: Date.now,
    onDiscardFailure,
  });
  return {
    has: (entitySet) => draftDescriptor(model, entitySet) !== undefined,
    check(entitySet, write) {
      const refusal = refusalOf(model, entitySet, write);
      if (refusal) throw refusal;
    },
    create: (entitySet, data, send) => draftCreate(context(send), descriptor(entitySet), data),
    change: (entitySet, key, data, mode, etag, send) =>
      draftChange(context(send), descriptor(entitySet), key, data, mode, etag),
    remove: (entitySet, key, etag, send) =>
      draftRemove(context(send), descriptor(entitySet), key, etag),
  };
}
