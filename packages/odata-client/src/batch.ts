import type { TClientCallOptions } from "@atscript/db-client";
import {
  headersKey,
  type ODataBatch,
  type ODataCallInit,
  type ODataChangeset,
  type ODataSendInit,
  type ODataService,
  type ODataWriteInit,
} from "@atscript/odata";

/**
 * Calls of the OData clients of one registered service, grouped on purpose into one OData
 * `$batch`, from `odata.createBatch()`. A client call joins it with `{ batch }` (a read, or a
 * write in a changeset of its own) or `{ batch: changeset }` (a write in that changeset), and
 * returns its usual promise, which settles once the batch is sent, as the call alone would; a
 * write of a changeset the service refused rejects with the changeset's error (see
 * {@link ODataClientChangeset}). The reads given a batch go before its writes (a write validates
 * its payload first): do not read back a row written in the same batch.
 */
export interface ODataClientBatch {
  /**
   * A changeset of the batch: the writes given `{ batch: changeset }` are applied all or none. A
   * changeset the service refuses rejects each of them with the one error it answered.
   */
  changeset(): ODataClientChangeset;
  /**
   * Waits until every call given the batch has queued its request (after its validation, its
   * pre-read and the service's connection) or settled, then sends what was queued as one `$batch`
   * (several when they hold more than `batch.maxParts` requests; nothing when no call queued one).
   * Resolves, once every call has settled, with each call's outcome in the order the calls were
   * made: what it resolved with, or its error.
   *
   * @throws Error when the batch has been sent already; so does a call given it once it has gone
   * out.
   */
  send(): Promise<PromiseSettledResult<unknown>[]>;
}

/**
 * A changeset of an {@link ODataClientBatch}, from `batch.changeset()`: its writes are applied all
 * or none. When the service refuses it, nothing in it was applied, and every write in it rejects
 * with the one error of the changeset, never read as the write's own answer: a `404` or `410` is
 * `ClientError` 409 `CONFLICT` with the service's message (no write reads as `{ 0, 0 }` or
 * `NOT_FOUND`), a `412` is 503 `SERIALIZATION_FAILURE` (a row changed since it was read: read the
 * rows again and send the batch again; no write is sent again alone, none is a
 * `VersionMismatchError`), any other status what the write alone would get. The engine's error,
 * with its `changeset`, is the `cause`.
 *
 * A write to a draft-enabled set is not part of the all-or-none: its draft steps depend on each
 * other's answers, so it runs alone once the batch has been answered, after the draft writes
 * queued before it.
 */
export interface ODataClientChangeset {
  /** The batch the changeset is sent with. */
  readonly batch: ODataClientBatch;
}

/**
 * The per-call options of an `ODataClient`'s read and write methods: db-client's
 * `TClientCallOptions` and `batch`. A variable typed `ClientLike<T, W, ODataClientCallOptions>`
 * takes them; a plain `ClientLike<T>` or `Client<T>` does not.
 */
export interface ODataClientCallOptions extends TClientCallOptions {
  /**
   * How the call goes out. Default: auto-batched with the calls of the same pass. `false` sends it
   * alone. An {@link ODataClientBatch} queues it in that batch (a write in a changeset of its own),
   * an {@link ODataClientChangeset} queues a write in that changeset.
   */
  batch?: ODataClientBatch | ODataClientChangeset | false;
}

/** The engine methods a client call sends its own request through. */
export type CallEngine = Pick<
  ODataService,
  "read" | "readOne" | "count" | "aggregate" | "create" | "update" | "replace" | "remove"
>;

/**
 * A client call's place in a batch: held from its start, so `send` waits for it, until its
 * request is queued or it settles.
 */
export interface BatchTicket {
  /**
   * The methods the call sends its own request through: the batch's (or its changeset's), the
   * first time; `undefined` after, so what follows (a retry, a read after a failed write) goes
   * out alone.
   *
   * @throws TypeError when `service` is not the engine of the batch's service.
   */
  take(service: ODataService): CallEngine | undefined;
  /** The call no longer holds the batch back. */
  release(): void;
  /** Reports the call's promise to `send`. */
  track(promise: Promise<unknown>): void;
}

interface BatchState {
  /** The registered service the batch is of. */
  service: string;
  /** Its engine, once it is connected. */
  engine(): ODataService | undefined;
  /** The engine's batch, opened by the first call that queues a request. */
  batch?: ODataBatch;
  /** The engine's changeset of each changeset of the batch, opened by its first write. */
  changesets: Map<ODataClientChangeset, ODataChangeset>;
  /** The session and the headers of the `$batch` request: those of the first call queued. */
  init?: { send: ODataSendInit; key: string };
  holds: Set<Promise<void>>;
  calls: Promise<unknown>[];
  sending: boolean;
  /** The batch has gone out: no call joins it any more. */
  sealed: boolean;
}

const states = new WeakMap<object, { state: BatchState; changeset?: ODataClientChangeset }>();

const SENT = "This batch has been sent: give further calls a new one";

/**
 * A new batch of the registered service `service`.
 *
 * @param engine the service's engine, once it is connected
 */
export function createClientBatch(
  service: string,
  engine: () => ODataService | undefined,
): ODataClientBatch {
  const state: BatchState = {
    service,
    engine,
    changesets: new Map(),
    holds: new Set(),
    calls: [],
    sending: false,
    sealed: false,
  };

  async function dispatch(): Promise<PromiseSettledResult<unknown>[]> {
    while (state.holds.size > 0) await Promise.all(state.holds);
    state.sealed = true;
    if (state.batch) await state.batch.send(state.init?.send);
    return Promise.allSettled(state.calls);
  }

  const batch: ODataClientBatch = {
    changeset() {
      if (state.sealed) throw new Error(SENT);
      const changeset: ODataClientChangeset = { batch };
      states.set(changeset, { state, changeset });
      return changeset;
    },
    send() {
      if (state.sending) throw new Error("This batch has been sent already");
      state.sending = true;
      return dispatch();
    },
  };
  states.set(batch, { state });
  return batch;
}

/**
 * The ticket of a client call given `option` as its `batch`; `undefined` for none or `false`.
 *
 * @throws TypeError for a value that is no batch or changeset of `createBatch()`; Error for a
 * batch that has gone out.
 */
export function joinBatch(option: unknown): BatchTicket | undefined {
  if (option === undefined || option === false) return undefined;
  const found = typeof option === "object" && option !== null ? states.get(option) : undefined;
  if (!found) {
    throw new TypeError(
      "The `batch` option takes false, or a batch or changeset of odata.createBatch()",
    );
  }
  const { state, changeset } = found;
  if (state.sealed) throw new Error(SENT);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  state.holds.add(held);
  let taken = false;
  const ticket: BatchTicket = {
    release() {
      state.holds.delete(held);
      release();
    },
    track(promise) {
      // Reported by `send`; a caller that keeps only the batch's answer leaves it unhandled.
      promise.catch(() => undefined);
      state.calls.push(promise);
    },
    take(service) {
      if (taken) return undefined;
      taken = true;
      if (service !== state.engine()) {
        throw new TypeError(
          `A batch of service "${state.service}" carries calls of its own entity sets only: this client reads another service root (a value-help service, or another registered service)`,
        );
      }
      return queueing(state, changeset, () => ticket.release());
    },
  };
  return ticket;
}

/** The methods that queue a call's request in the batch, or in its changeset. */
function queueing(
  state: BatchState,
  changeset: ODataClientChangeset | undefined,
  queued: () => void,
): CallEngine {
  /** The call's options without what belongs to the `$batch` request, once that is checked. */
  function own<I extends ODataCallInit | ODataWriteInit>(
    init: I | undefined,
  ): Omit<I, "session" | "headers" | "batch"> {
    const { session, headers, batch: _batch, ...rest } = init ?? ({} as I);
    const key = headersKey(headers);
    if (!state.init) {
      const send: ODataSendInit = {};
      if (session) send.session = session;
      if (headers) send.headers = headers;
      state.init = { send, key };
    } else if (state.init.send.session !== session || state.init.key !== key) {
      throw new TypeError(
        "The calls of one batch go out as one HTTP request, with one session and one set of headers: this call's differ from the first one's (another session, locale or call headers)",
      );
    }
    return rest;
  }
  /** The engine's batch, or the engine's changeset of `changeset`, for a write. */
  function target(write: boolean): ODataBatch | ODataChangeset {
    state.batch ??= state.engine()!.batch();
    if (!changeset) return state.batch;
    if (!write) {
      throw new TypeError("A changeset holds writes only: give a read the batch itself");
    }
    let opened = state.changesets.get(changeset);
    if (!opened) {
      opened = state.batch.changeset();
      state.changesets.set(changeset, opened);
    }
    return opened;
  }
  /** Queues the request (the engine plans a call synchronously), then lets the batch go. */
  function run<R>(queue: () => Promise<R>): Promise<R> {
    try {
      return queue();
    } finally {
      queued();
    }
  }
  const read = () => target(false) as ODataBatch;
  return {
    read: (spec, init) => run(() => read().read(spec, own(init))),
    readOne: (spec, init) => run(() => read().readOne(spec, own(init))),
    count: (spec, init) => run(() => read().count(spec, own(init))),
    aggregate: (spec, init) => run(() => read().aggregate(spec, own(init))),
    create: (entitySet, data, init) => run(() => target(true).create(entitySet, data, own(init))),
    update: (entitySet, key, patch, init) =>
      run(() => target(true).update(entitySet, key, patch, own(init))),
    replace: (entitySet, key, data, init) =>
      run(() => target(true).replace(entitySet, key, data, own(init))),
    remove: (entitySet, key, init) => run(() => target(true).remove(entitySet, key, own(init))),
  };
}
