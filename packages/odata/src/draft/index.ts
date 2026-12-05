import type { ServiceModel } from "../edm/model";
import type { ODataRequest, ODataResponse, ProtocolContext } from "../protocol";
import { refusalOf, type EntitySetWrite } from "../query/describe";
import { outsideBatch } from "../service/batch";
import type { ODataRemoveResult, ODataWriteResult } from "../service/types";
import type { ODataSendInit } from "../transport/types";
import { draftDescriptor, type DraftDescriptor } from "./descriptor";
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
  type DraftDescriptor,
  type DraftWriteFacts,
} from "./descriptor";
export { activeKey, appKey, appKeyNames, draftKey } from "./keys";
export {
  OWN_DRAFT_MESSAGE,
  RECLAIM_AFTER,
  leftoverStrategy,
  type DraftLeftoverStrategy,
  type DraftLeftovers,
} from "./leftovers";
export { draftMembers, isDraftMember, type DraftMembers } from "./members";

/** The draft writes of one service engine. */
export interface DraftWrites {
  /** Whether the entity set is draft-enabled: every write of it goes through here. */
  has(entitySet: string): boolean;
  create(
    entitySet: string,
    data: Record<string, unknown>,
    init: ODataSendInit,
  ): Promise<ODataWriteResult>;
  change(
    entitySet: string,
    key: Record<string, unknown>,
    data: Record<string, unknown>,
    mode: "update" | "replace",
    etag: string | undefined,
    init: ODataSendInit,
  ): Promise<ODataWriteResult>;
  remove(
    entitySet: string,
    key: Record<string, unknown>,
    etag: string | undefined,
    init: ODataSendInit,
  ): Promise<ODataRemoveResult>;
}

export interface DraftWritesOptions {
  model: ServiceModel;
  ctx: ProtocolContext;
  /** Sends one request, as the engine's transport does. */
  send: (request: ODataRequest, init: ODataSendInit) => Promise<ODataResponse>;
  /** The host's policy about own leftover drafts; default `report`. */
  leftovers?: DraftLeftovers;
  /** Where a discard that failed is logged; default `console.warn`. */
  warn?: (message: string) => void;
}

/**
 * How long a discard may take. It goes out with the call's session and headers but not its
 * signal: a call that aborted or ran out of time after Edit still leaves no draft behind.
 */
const DISCARD_TIMEOUT = 10_000;

/** The draft writes of a service engine with this model and protocol. */
export function draftWrites(options: DraftWritesOptions): DraftWrites {
  const { model, ctx, send, warn = console.warn } = options;
  // The writes of one root record, one after the other (see `DraftFlowContext.serialize`).
  const turns = new Map<string, Promise<unknown>>();
  function serialize<T>(root: string, key: Record<string, unknown>, run: () => Promise<T>) {
    const values = Object.keys(key)
      .toSorted()
      .map((name) => [name, String(key[name]).toLowerCase()]);
    const id = `${root}${JSON.stringify(values)}`;
    const result = (turns.get(id) ?? Promise.resolve()).then(run);
    const turn = result.catch(() => undefined);
    turns.set(id, turn);
    void turn.then(() => turns.get(id) === turn && turns.delete(id));
    return result;
  }
  const leftovers = leftoverStrategy(options.leftovers);
  // A discard that failed: the service's own clean-up removes the draft later.
  const onDiscardFailure = (error: unknown) =>
    warn(`A draft could not be discarded; the service removes it later: ${String(error)}`);

  /**
   * Runs the flow of a write: a write the set does not allow (`writeRefusal`) is refused before
   * anything is sent, also in a batch; the flow never joins one (its steps depend on each other's
   * answers).
   */
  function run<T>(
    entitySet: string,
    write: EntitySetWrite,
    init: ODataSendInit,
    flow: (context: DraftFlowContext, descriptor: DraftDescriptor) => Promise<T>,
  ): Promise<T> {
    const refusal = refusalOf(model, entitySet, write);
    if (refusal) throw refusal;
    const descriptor = draftDescriptor(model, entitySet)!;
    return outsideBatch(init, (alone) =>
      flow(
        {
          model,
          ctx,
          send: (request) => send(request, alone),
          sendDiscard: (request) => {
            const { signal: _signal, ...rest } = alone;
            return send(request, { ...rest, signal: AbortSignal.timeout(DISCARD_TIMEOUT) });
          },
          leftovers,
          now: Date.now,
          onDiscardFailure,
          serialize,
        },
        descriptor,
      ),
    );
  }

  return {
    has: (entitySet) => draftDescriptor(model, entitySet) !== undefined,
    create: (entitySet, data, init) =>
      run(entitySet, "insert", init, (context, descriptor) =>
        draftCreate(context, descriptor, data),
      ),
    change: (entitySet, key, data, mode, etag, init) =>
      run(entitySet, "update", init, (context, descriptor) =>
        draftChange(context, descriptor, key, data, mode, etag),
      ),
    remove: (entitySet, key, etag, init) =>
      run(entitySet, "delete", init, (context, descriptor) =>
        draftRemove(context, descriptor, key, etag),
      ),
  };
}
