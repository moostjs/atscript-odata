import type { ServiceModel } from "../edm/model";
import type { ODataRequest, ODataResponse, ProtocolContext } from "../protocol";
import { refusalOf, type EntitySetWrite } from "../query/describe";
import { outsideBatch } from "../service/batch";
import type { ODataRemoveResult, ODataWriteResult } from "../service/types";
import { failure } from "../transport/exchange";
import type { ODataSendInit } from "../transport/types";
import { draftDescriptor, type DraftDescriptor } from "./descriptor";
import {
  draftChange,
  draftCreate,
  draftRemove,
  type DraftFlowContext,
  type HoldTurn,
} from "./flows";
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
  /** The URL of a request, as the engine's transport sends it. */
  url: (request: ODataRequest) => string;
  /** The host's policy about own drafts; default `discard`. */
  leftovers?: DraftLeftovers;
  /** Where a discard that failed is logged; default `console.warn`. */
  warn?: (message: string) => void;
}

/**
 * How long a discard may take. It goes out with the call's session and headers but not its
 * signal: a call that aborted or ran out of time after Edit, or while Edit ran, still leaves no
 * draft behind.
 */
const DISCARD_TIMEOUT = 10_000;

/** The draft writes of a service engine with this model and protocol. */
export function draftWrites(options: DraftWritesOptions): DraftWrites {
  const { model, ctx, send, url, warn = console.warn } = options;
  // The writes of one root record, one after the other (see `DraftFlowContext.serialize`).
  const turns = new Map<string, Promise<unknown>>();
  function serialize<T>(
    signal: AbortSignal | undefined,
    root: string,
    key: Record<string, unknown>,
    first: ODataRequest,
    run: (hold: HoldTurn) => Promise<T>,
  ): Promise<T> {
    const values = Object.keys(key)
      .toSorted()
      .map((name) => [name, String(key[name]).toLowerCase()]);
    const id = `${root}${JSON.stringify(values)}`;
    const before = turns.get(id) ?? Promise.resolve();
    const held: Promise<unknown>[] = [];
    const result = waitTurn(before, signal, first).then(() => run((work) => held.push(work)));
    // The turn ends after the ones before it, also when its write gave up waiting, and after what
    // its write left running (a discard).
    const turn = before
      .then(() => result)
      .catch(() => undefined)
      .then(() => Promise.allSettled(held));
    turns.set(id, turn);
    void turn.then(() => turns.get(id) === turn && turns.delete(id));
    return result;
  }
  /**
   * Waits for `before` (which never rejects); a call whose signal aborts first stops waiting and
   * rejects as aborted, its `first` request never sent.
   */
  function waitTurn(
    before: Promise<unknown>,
    signal: AbortSignal | undefined,
    first: ODataRequest,
  ): Promise<unknown> {
    if (!signal) return before;
    return new Promise((resolve, reject) => {
      const onAbort = (): void =>
        reject(failure(signal.reason, signal, { method: first.method, url: url(first) }));
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
      void before.then(resolve).finally(() => signal.removeEventListener("abort", onAbort));
    });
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
          onDiscardFailure,
          serialize: (root, key, first, steps) => serialize(alone.signal, root, key, first, steps),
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
