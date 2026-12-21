import { batchSupported } from "../edm/batch-support";
import type { ODataRequest, ODataResponse } from "../protocol";
import {
  isODataError,
  type ODataBatchItem,
  type ODataBatchOutcome,
  type ODataSendInit,
  type ODataTransport,
} from "../transport";
import { failure } from "../transport/exchange";
import { headersKey } from "../transport/headers";
import {
  BATCH_SLOT,
  type BatchSendInit,
  type BatchSlot,
  NO_ENDPOINT_FOR,
} from "../transport/types";
import { ODataWriteError } from "../write";
import type {
  ODataBatch,
  ODataCallInit,
  ODataChangeset,
  ODataOperationInit,
  ODataService,
  ODataWriteInit,
} from "./types";

/** The service methods a batch queues calls of. */
export type BatchEngine = Pick<
  ODataService,
  "read" | "readOne" | "count" | "aggregate" | "create" | "update" | "replace" | "remove" | "call"
>;

/** A request queued in a batch, and the call waiting for its answer. */
interface Entry {
  request: ODataRequest;
  /** The call's own signal. */
  signal?: AbortSignal;
  resolve(response: ODataResponse): void;
  reject(error: unknown): void;
}

/** One item of the `$batch`: a part of its own, or a changeset. */
interface Group {
  changeset: boolean;
  entries: Entry[];
  /**
   * The signal of a call of it that aborted before the batch went out: the whole group is left
   * out (a changeset is all or nothing), and a call that joins it later is refused.
   */
  aborted?: AbortSignal;
}

const SENT = "This batch has been sent: queue further calls in a new one";

/**
 * The transports whose service answered a `$batch` as having no batch endpoint (`404`, `405`,
 * `501`), and when: the one memory auto-batching ({@link autoBatched}) and {@link batchAvailable}
 * go by, so what either learned the other knows. It holds for ten minutes ({@link NO_ENDPOINT_FOR},
 * as the transport's memory of a service without a CSRF token endpoint), then a `$batch` is tried
 * again: one passing `404` does not turn `$batch` off for good.
 */
const withoutBatch = new WeakMap<ODataTransport, number>();

/**
 * The transports of the services created with `batch: false`: they make no `$batch` of their
 * own, for good. {@link knownWithoutBatch} reads it beside {@link withoutBatch}.
 */
const turnedOff = new WeakSet<ODataTransport>();

/** @internal The service of `transport` makes no `$batch` of its own: its option `batch: false`. */
export function turnBatchOff(transport: ODataTransport): void {
  turnedOff.add(transport);
}

/** @internal Whether `service` was created with `batch: false`. */
export function batchTurnedOff(service: ODataService): boolean {
  return turnedOff.has(service.transport);
}

/**
 * The longest URL a read goes out with as a GET; a longer one goes as a `$batch` of its one
 * request ({@link sendRead}), where the URL travels in the body. SAP documents 8,000 characters for
 * an OData V4 URL, and web servers and proxies commonly stop at a request line of 8 KB: half that
 * leaves room for what a proxy adds (a path prefix, `sap-client`).
 */
export const MAX_GET_URL = 4096;

/** The transports of the services that take `$batch`: their long reads go as one ({@link sendRead}). */
const longReadsBatched = new WeakSet<ODataTransport>();

/**
 * @internal The service of `transport` takes `$batch` (its model does not say otherwise, its
 * options do not turn it off): a read whose URL is longer than {@link MAX_GET_URL} goes as one.
 */
export function batchLongReads(transport: ODataTransport): void {
  longReadsBatched.add(transport);
}

/**
 * Sends a request alone, as `transport.send` does, but a GET whose URL is longer than
 * {@link MAX_GET_URL} goes as a `$batch` of its one request, where the service takes `$batch`:
 * SAP Gateway and the proxies in front of it refuse a longer request line (`414`), as a filter of
 * 100 UUID keys makes one. It resolves and rejects as the GET would. A `$batch` the service has no
 * endpoint for (`404`, `405`, `501`) marks it so, and the GET goes out as it is. A call made with
 * `batch: false` goes as a GET: the caller opted out. A request queued in a batch is the batch's:
 * its URL is in the body anyway.
 */
export async function sendRead(
  transport: ODataTransport,
  request: ODataRequest,
  init: ODataSendInit = {},
): Promise<ODataResponse> {
  const long =
    request.method === "GET" &&
    (init as { batch?: false }).batch !== false &&
    !(init as BatchSendInit)[BATCH_SLOT] &&
    longReadsBatched.has(transport) &&
    !knownWithoutBatch(transport) &&
    transport.url(request).length > MAX_GET_URL;
  if (!long) return transport.send(request, init);
  let outcome: ODataBatchOutcome;
  try {
    [[outcome]] = (await transport.sendBatch([{ request }], init)) as [[ODataBatchOutcome]];
  } catch (error) {
    if (!noBatchEndpoint(transport, error)) throw error;
    return transport.send(request, init);
  }
  if (outcome.ok) return outcome.response;
  throw outcome.error;
}

/**
 * Sends independent reads that follow a call's own request (the paging links of its expansions)
 * and resolves with their answers, in order: as one `$batch` where the service takes it, else one
 * after the other. Rejects with the first error among them. For a call queued in a batch, that
 * batch has been answered: they go with its options.
 */
export async function sendReads(
  transport: ODataTransport,
  requests: ODataRequest[],
  init: ODataSendInit = {},
): Promise<ODataResponse[]> {
  const own = (init as BatchSendInit)[BATCH_SLOT]?.followUp?.(init) ?? init;
  const together =
    requests.length > 1 &&
    (own as { batch?: false }).batch !== false &&
    longReadsBatched.has(transport) &&
    !knownWithoutBatch(transport);
  if (together) {
    try {
      const outcomes = await transport.sendBatch(
        requests.map((request) => ({ request })),
        own,
      );
      return outcomes.map(([outcome]) => {
        if (outcome!.ok) return outcome!.response;
        throw outcome!.error;
      });
    } catch (error) {
      if (!noBatchEndpoint(transport, error)) throw error;
    }
  }
  const responses: ODataResponse[] = [];
  for (const request of requests) responses.push(await sendRead(transport, request, own));
  return responses;
}

/**
 * Runs a call that never joins a batch (a draft write): with the `init` it was given, or, for a
 * call queued in a batch, alone once the batch has been answered (`BatchSlot.alone`).
 */
export function outsideBatch<T>(
  init: ODataSendInit,
  run: (init: ODataSendInit) => Promise<T>,
): Promise<T> {
  const slot = (init as BatchSendInit)[BATCH_SLOT];
  return slot?.alone ? slot.alone(run) : run(init);
}

/**
 * Whether `error` says the service of `transport` has no `$batch` endpoint; remembers it when it
 * does.
 */
function noBatchEndpoint(transport: ODataTransport, error: unknown): boolean {
  const unsupported = isODataError(error) && error.hint === "batch-unsupported";
  if (unsupported) withoutBatch.set(transport, Date.now());
  return unsupported;
}

/**
 * Whether the service of `transport` makes no `$batch`: created with `batch: false`, or it
 * answered a `$batch` as having no endpoint, lately.
 */
function knownWithoutBatch(transport: ODataTransport): boolean {
  if (turnedOff.has(transport)) return true;
  const since = withoutBatch.get(transport);
  if (since === undefined) return false;
  if (Date.now() - since < NO_ENDPOINT_FOR) return true;
  withoutBatch.delete(transport);
  return false;
}

/**
 * Creates a batch over the engine's methods. A call runs the method as it is, with a hidden
 * slot on its `init` (`BATCH_SLOT`): the transport hands the call's first request to the slot, which
 * queues it, and sends what follows (a paging link, a `/$count`) alone. The engine plans a call
 * synchronously, so its request is queued when the call is made.
 *
 * With `auto` it is a batch of the auto-batching queue (see {@link autoBatched}): a batch of one
 * request sends it alone, and one the service has no endpoint for (`hint: "batch-unsupported"`)
 * sends each request alone. Either way such an answer marks the transport as without `$batch`.
 */
export function createBatch(
  engine: BatchEngine,
  transport: ODataTransport,
  auto = false,
): ODataBatch {
  const groups: Group[] = [];
  /** The promise of every call made, in order: what `send` reports. */
  const calls: Promise<unknown>[] = [];
  const holds = new Set<Promise<void>>();
  let sendInit: ODataSendInit | undefined;
  let sending = false;
  /** Set once the `$batch` is built: nothing joins it any more. */
  let sealed = false;
  let dispatched!: () => void;
  /**
   * The calls run alone (`BatchSlot.alone`), one after the other in call order; the first waits
   * until the batch has been answered (or its lone requests have).
   */
  let aloneTurn: Promise<unknown> = new Promise<void>((resolve) => {
    dispatched = resolve;
  });

  function track<T>(run: () => Promise<T>): Promise<T> {
    if (sealed) throw new Error(SENT);
    const promise = run();
    // Reported by `send`; a caller that keeps only the batch's answer leaves it unhandled.
    promise.catch(() => undefined);
    calls.push(promise);
    return promise;
  }

  function aborted(request: ODataRequest, signal: AbortSignal): Error {
    return failure(signal.reason, signal, { method: request.method, url: transport.url(request) });
  }

  /** Leaves `group` out of the batch: every call in it rejects as aborted. */
  function abort(group: Group, signal: AbortSignal): void {
    group.aborted = signal;
    for (const entry of group.entries.splice(0)) entry.reject(aborted(entry.request, signal));
  }

  function enqueue(
    request: ODataRequest,
    group: Group | undefined,
    signal: AbortSignal | undefined,
  ): Promise<ODataResponse> {
    return new Promise<ODataResponse>((resolve, reject) => {
      if (sealed) return reject(new Error(SENT));
      if (group && request.method === "GET") {
        return reject(
          new ODataWriteError(
            "UNSUPPORTED_IN_CHANGESET",
            `"${request.path}" is a function, a read: a changeset holds writes and actions only. ` +
              "Queue the call on the batch itself.",
          ),
        );
      }
      const owner = group ?? newGroup(request.method !== "GET");
      if (owner.aborted) return reject(aborted(request, owner.aborted));
      const entry: Entry = signal
        ? { request, signal, resolve, reject }
        : { request, resolve, reject };
      owner.entries.push(entry);
      if (!signal) return;
      if (signal.aborted) return abort(owner, signal);
      const onAbort = (): void => {
        // Before the batch goes out its group is left out of it; after, only this call stops.
        if (sealed) entry.reject(aborted(request, signal));
        else abort(owner, signal);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      const done = (): void => signal.removeEventListener("abort", onAbort);
      entry.resolve = (response) => {
        done();
        resolve(response);
      };
      entry.reject = (error) => {
        done();
        reject(error);
      };
    });
  }

  function newGroup(changeset: boolean): Group {
    const group: Group = { changeset, entries: [] };
    groups.push(group);
    return group;
  }

  /** The `init` of a call: its own options, and the slot its requests go through. */
  function slotted<T extends object>(init: T | undefined, group: Group | undefined): T {
    const own = init as ODataSendInit | undefined;
    if (own?.session !== undefined || own?.headers !== undefined) {
      throw new TypeError(
        "A call queued in a batch takes no session or headers: they are those of send(), " +
          "which makes the one $batch request",
      );
    }
    let queued = false;
    const followUp = (sent: ODataSendInit): ODataSendInit => ({
      ...sendInit,
      signal: sent.signal ?? sendInit?.signal,
    });
    const slot: BatchSlot = (request, sent) => {
      if (queued) return sendRead(transport, request, followUp(sent));
      queued = true;
      return enqueue(request, group, sent.signal);
    };
    slot.followUp = followUp;
    slot.alone = <R>(run: (alone: ODataSendInit) => Promise<R>): Promise<R> => {
      queued = true;
      const result = aloneTurn.then(() =>
        run({ ...sendInit, signal: own?.signal ?? sendInit?.signal }),
      );
      aloneTurn = result.catch(() => undefined);
      return result;
    };
    const slotted: BatchSendInit = { ...init, [BATCH_SLOT]: slot };
    return slotted as T;
  }

  function writes(group: Group | undefined): ODataChangeset {
    return {
      create: (entitySet, data, init) =>
        track(() => engine.create(entitySet, data, slotted<ODataWriteInit>(init, group))),
      update: (entitySet, key, patch, init) =>
        track(() => engine.update(entitySet, key, patch, slotted<ODataWriteInit>(init, group))),
      replace: (entitySet, key, data, init) =>
        track(() => engine.replace(entitySet, key, data, slotted<ODataWriteInit>(init, group))),
      remove: (entitySet, key, init) =>
        track(() => engine.remove(entitySet, key, slotted<ODataWriteInit>(init, group))),
      call: (operation, parameters, init) =>
        track(() => engine.call(operation, parameters, slotted<ODataOperationInit>(init, group))),
    };
  }

  function hold(): () => void {
    if (sealed) throw new Error(SENT);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    holds.add(held);
    return () => {
      holds.delete(held);
      release();
    };
  }

  /** Resolves once every hold is released, or `signal` aborts. */
  function released(signal: AbortSignal | undefined): Promise<void> {
    return new Promise<void>((resolve) => {
      const done = (): void => {
        signal?.removeEventListener("abort", done);
        resolve();
      };
      signal?.addEventListener("abort", done, { once: true });
      void (async () => {
        while (holds.size > 0) await Promise.all(holds);
      })().then(done);
    });
  }

  async function dispatch(init: ODataSendInit): Promise<PromiseSettledResult<unknown>[]> {
    const { signal } = init;
    if (holds.size > 0 && !signal?.aborted) await released(signal);
    sealed = true;
    sendInit = init;
    const sent = groups.filter((group) => group.entries.length > 0);
    if (signal?.aborted) {
      // Nothing goes out: every call rejects as the `$batch` request would.
      const error = aborted({ method: "POST", path: "$batch" }, signal);
      for (const group of sent) for (const entry of group.entries) entry.reject(error);
    } else if (auto && sent.length === 1 && sent[0]!.entries.length === 1) {
      await alone(sent, init);
    } else if (sent.length > 0) {
      const items: ODataBatchItem[] = sent.map((group) => {
        const requests = group.entries.map((entry) => entry.request);
        return group.changeset ? { changeset: requests } : { request: requests[0]! };
      });
      try {
        const outcomes = await transport.sendBatch(items, init);
        sent.forEach((group, item) => {
          group.entries.forEach((entry, position) => {
            const outcome = outcomes[item]![position]!;
            if (outcome.ok) entry.resolve(outcome.response);
            else entry.reject(outcome.error);
          });
        });
      } catch (error) {
        // No `$batch` endpoint: what every batch of the service goes by, explicit ones too.
        const unsupported = noBatchEndpoint(transport, error);
        if (auto && unsupported) {
          await alone(sent, init);
        } else {
          for (const group of sent) for (const entry of group.entries) entry.reject(error);
        }
      }
    }
    // The calls that never join a batch (draft writes) start now, in call order.
    dispatched();
    return Promise.allSettled(calls);
  }

  /**
   * Sends every request of `groups` on its own, as the call would send it without a batch;
   * resolves once every one has been answered.
   */
  async function alone(groups: Group[], init: ODataSendInit): Promise<void> {
    const sends = groups.flatMap((group) =>
      group.entries.map((entry) => {
        const own = entry.signal ? { ...init, signal: entry.signal } : init;
        return sendRead(transport, entry.request, own).then(
          (response) => entry.resolve(response),
          (error: unknown) => entry.reject(error),
        );
      }),
    );
    await Promise.all(sends);
  }

  return {
    ...writes(undefined),
    read: (spec, init) => track(() => engine.read(spec, slotted<ODataCallInit>(init, undefined))),
    readOne: (spec, init) =>
      track(() => engine.readOne(spec, slotted<ODataCallInit>(init, undefined))),
    count: (spec, init) => track(() => engine.count(spec, slotted<ODataCallInit>(init, undefined))),
    aggregate: (spec, init) =>
      track(() => engine.aggregate(spec, slotted<ODataCallInit>(init, undefined))),
    changeset() {
      if (sealed) throw new Error(SENT);
      return writes(newGroup(true));
    },
    hold,
    send(init = {}) {
      if (sending) throw new Error("This batch has been sent already");
      sending = true;
      return dispatch(init);
    },
  };
}

/**
 * Whether independent calls of `service` can go out as one `$batch` (see {@link sendEach}): not
 * with `batch: false`, not on a service created with `batch: false`, not on one whose model says
 * it has no `$batch` ({@link batchSupported}), and not on one that answered a `$batch` `404`,
 * `405` or `501` in the last ten minutes.
 */
export function batchAvailable(service: ODataService, batch?: false): boolean {
  return batch !== false && batchSupported(service.model) && !knownWithoutBatch(service.transport);
}

/** The refusal of calls only a `$batch` sends together, on a service without one. */
function notTogether(cause?: unknown): ODataWriteError {
  return new ODataWriteError(
    "CHANGESET_WITHOUT_BATCH",
    "These calls go out only together, as one $batch, which the service does not take",
    cause === undefined ? {} : { cause },
  );
}

/**
 * Where a call of {@link sendEach} goes: queued on the batch, or sent alone with the run's `init`
 * and `batch: false` (never auto-batched).
 */
export type ODataEachTarget =
  | { batch: ODataBatch; init?: undefined }
  | { batch?: undefined; init: ODataSendInit & { batch: false } };

/**
 * Sends `count` independent calls of one service, each on its own, as a host sends the rows of
 * one request: an array insert, an operation on several rows. `call(index, target)` makes call
 * `index` on the target it is given, and resolves as that call does.
 *
 * - Where a `$batch` is available ({@link batchAvailable}), every call is made on one new batch, in
 *   index order, and the batch is sent with `init` (the session, the headers, the signal): a
 *   write queued on the batch itself is a changeset of its own, so its failure rolls nothing else
 *   back; on OData v4 the batch asks the service to continue past a failed part. A `$batch` that
 *   failed as a whole (no answer, refused) throws its error: nothing is known to have run. One
 *   the service has no endpoint for (`404`, `405`, `501`) marks the service so, and has the calls
 *   it carried made again one by one (a call refused before it was queued keeps its error), unless
 *   `resend` is `false` (calls that only a `$batch` can send together): then
 *   `CHANGESET_WITHOUT_BATCH` is thrown, its `cause` that answer.
 * - Without, the calls are made one after the other with `init` and `batch: false`, on past a
 *   failed one; with `resend: false` none is made, and `CHANGESET_WITHOUT_BATCH` (an
 *   `ODataWriteError`) is thrown.
 *
 * Resolves each call's outcome, in index order.
 */
export async function sendEach<T>(
  service: ODataService,
  count: number,
  call: (index: number, target: ODataEachTarget) => Promise<T>,
  init: ODataSendInit = {},
  options: { batch?: false; resend?: false } = {},
): Promise<PromiseSettledResult<T>[]> {
  const settled: PromiseSettledResult<T>[] = [];
  // The calls to make one by one, by index: all of them without a `$batch`.
  let alone = Array.from({ length: count }, (_, index) => index);
  if (batchAvailable(service, options.batch)) {
    const batch = service.batch();
    const outcomes = Promise.allSettled(alone.map((index) => call(index, { batch })));
    await batch.send(init);
    settled.push(...(await outcomes));
    const errors = settled.map((outcome) =>
      outcome.status === "rejected" ? (outcome.reason as unknown) : undefined,
    );
    // The calls a `$batch` without an endpoint did not carry; one refused before it was queued
    // keeps its own error.
    alone = alone.filter((index) => noBatchEndpoint(service.transport, errors[index]));
    if (alone.length === 0) {
      const [first] = errors;
      if (first !== undefined && errors.every((error) => error === first)) throw first;
      return settled;
    }
    if (options.resend === false) throw notTogether(errors[alone[0]!]);
  } else if (options.resend === false) {
    // Calls only a `$batch` sends together are never sent one by one, also when another run
    // learned in the meantime that the service has no `$batch`.
    throw notTogether();
  }
  const single = { ...init, batch: false as const };
  for (const index of alone) {
    try {
      settled[index] = { status: "fulfilled", value: await call(index, { init: single }) };
    } catch (reason) {
      settled[index] = { status: "rejected", reason };
    }
  }
  return settled;
}

/** What an auto-batched call is collected by: one `$batch` request carries one set of both. */
interface OpenQueue {
  session: ODataSendInit["session"];
  headers: string;
  batch: ODataBatch;
}

/**
 * The engine's methods with auto-batching (the service option `batch.auto`): a call made without
 * `batch: false` joins the open batch of its session and headers, which is opened by its first
 * call and sent on the next macrotask (`setTimeout(0)`), so every call of one synchronous pass
 * reaches it first. A batch of one call sends it alone. Once the service answers a `$batch` as
 * having no batch endpoint, its calls go out alone and none is collected, for ten minutes.
 */
export function autoBatched(engine: BatchEngine, transport: ODataTransport): BatchEngine {
  const open: OpenQueue[] = [];

  /**
   * Where a call goes, and with what options: the engine as it is, or the batch it joins with its
   * options but those of the `$batch` request (`session`, `headers`), which the batch's calls take.
   */
  function route<I extends ODataSendInit & { batch?: false }>(
    init: I | undefined,
  ): [BatchEngine, I | undefined] {
    if (knownWithoutBatch(transport) || init?.batch === false) return [engine, init];
    const { session, headers, batch: _batch, ...rest } = init ?? ({} as I);
    const key = headersKey(headers);
    let found = open.find((queued) => queued.session === session && queued.headers === key);
    if (!found) {
      const created: OpenQueue = {
        session,
        headers: key,
        batch: createBatch(engine, transport, true),
      };
      open.push(created);
      const sendInit: ODataSendInit = {};
      if (session) sendInit.session = session;
      if (headers) sendInit.headers = headers;
      setTimeout(() => {
        open.splice(open.indexOf(created), 1);
        void created.batch.send(sendInit);
      }, 0);
      found = created;
    }
    return [found.batch, rest as I];
  }

  return {
    read: (spec, init) => {
      const [to, options] = route(init);
      return to.read(spec, options);
    },
    readOne: (spec, init) => {
      const [to, options] = route(init);
      return to.readOne(spec, options);
    },
    count: (spec, init) => {
      const [to, options] = route(init);
      return to.count(spec, options);
    },
    aggregate: (spec, init) => {
      const [to, options] = route(init);
      return to.aggregate(spec, options);
    },
    create: (entitySet, data, init) => {
      const [to, options] = route(init);
      return to.create(entitySet, data, options);
    },
    update: (entitySet, key, patch, init) => {
      const [to, options] = route(init);
      return to.update(entitySet, key, patch, options);
    },
    replace: (entitySet, key, data, init) => {
      const [to, options] = route(init);
      return to.replace(entitySet, key, data, options);
    },
    remove: (entitySet, key, init) => {
      const [to, options] = route(init);
      return to.remove(entitySet, key, options);
    },
    call: (operation, parameters, init) => {
      const [to, options] = route(init);
      return to.call(operation, parameters, options);
    },
  };
}
