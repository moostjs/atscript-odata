import {
  ActionNotFoundError,
  type AtscriptClientShape,
  type ClientLike,
  type ClientValidator,
  type MetaResponse,
  type MetaStore,
  type PageResult,
  type TDbAvailableActions,
  type TDbUpdateResult,
  type WriteOf,
} from "@atscript/db-client";
import {
  aggregateSpecFromUniquery,
  changeByKey,
  completePatch,
  copied,
  createSession,
  demandsOtherFilter,
  formatKey,
  keyProperties,
  ODataQueryError,
  readSpecFromUniquery,
  rowShapeOf,
  shapeRows,
  describeEntitySet,
  metadataDigest,
  pageRead,
  runParameters,
  sendEach,
  credentialHeaders,
  withLocale,
  type EntitySetDescription,
  type ODataCallInit,
  type ODataOperationConnection,
  type ODataReadResult,
  type ODataRunInput,
  type ODataService,
  type ODataSession,
  type ODataWriteInit,
  type ODataWriteResult,
  type ReadSpec,
  type WriteRequestOptions,
} from "@atscript/odata";
import { exactKey } from "@atscript/db/meta";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import type { Uniquery } from "@uniqu/core";

import {
  atRow,
  mixedSelect,
  notFound,
  toClientError,
  unlessAborted,
  unsupportedOperation,
  versionMismatch,
  type ODataClientErrorContext,
} from "./errors";
import { askService, moment } from "./ask-service";
import { joinBatch, type BatchTicket, type CallEngine, type ODataClientCallOptions } from "./batch";
import { ignoredFields, type IgnoredFields } from "./ignored";
import { buildMeta } from "./meta";
import { callOperation, offered, rowsAnswer, setActions, type SetAction } from "./operations";
import { unknownFields, type UnknownFields } from "./unknown-fields";
import {
  hostRead,
  refuseHostFields,
  selectWithout,
  withoutOwn,
  type ODataClientView,
} from "./views";
import {
  insertedIdOf,
  insertedRows,
  isPlainObject,
  keyOf,
  membersOf,
  payloadKey,
  withoutKey,
  refusalOf,
  typeRefusal,
  versionOf,
  versionTokenOf,
  writableRow,
  type WriteOperation,
} from "./writes";

/** Rows `query()` returns when the query sets no `$limit`, as moost-db's `/query` does. */
export const DEFAULT_QUERY_LIMIT = 1000;

/** The engine and the type a client reads through, once they are known. */
export interface ODataClientTarget {
  service: ODataService;
  type: TAtscriptAnnotatedType;
  /** The service's operations, whose ones bound to the set's type are the client's actions. */
  operations?: ODataOperationConnection;
  /** When `type` is a view of the entity set: what reading and writing through it takes. */
  view?: ODataClientView;
}

export interface ODataClientOptions {
  /**
   * The OData service the entity set belongs to. With `connect` instead, the service and the type
   * are taken from what it resolves with, before the client's first call.
   */
  service?: ODataService;
  /** Entity set name, as in the service model. */
  entitySet: string;
  /** The annotated type of the entity set: compiled from the generated `.as`, or built at runtime. */
  type?: TAtscriptAnnotatedType;
  /**
   * With `service` and `type`: the service's operations, the connection of its live source (or
   * anything with the engine, the operation types and, off the fast path, the plan). The
   * operations bound to the set's type are the client's db actions. Without it the client has
   * none. The client factory passes it.
   */
  operations?: ODataOperationConnection;
  /**
   * Resolves with the service and the type when they are not known yet (a live registration of
   * the client factory, which reads the `$metadata` first). Asked before every call until it
   * resolves; a rejection is the call's. `signal` is the call's own: once it aborts, the call no
   * longer waits (nothing else of the call is handed over: what it resolves with is shared).
   */
  connect?: (init: { signal?: AbortSignal }) => Promise<ODataClientTarget>;
  /**
   * The URL atscript-ui knows this entity set by. Nothing is fetched from it: it names the client
   * in errors. Default: the type's `db.http.path`, else the entity set name.
   */
  url?: string;
  /**
   * Sent as `Accept-Language` with every OData call, so texts the service translates (text
   * properties, error messages) come back in that language. A function is read per call. The
   * metadata is not affected: its labels are those of the type.
   */
  locale?: string | (() => string | undefined);
  /**
   * Rows `query()` returns when the query sets no `$limit`. Default {@link DEFAULT_QUERY_LIMIT};
   * `0` reads everything the service returns (within the service's `maxPages`).
   */
  queryLimit?: number;
  /**
   * Applied to every OData call of this client: session, headers, page limit. Without
   * a `session` the calls are made with the one session the clients of the service share (see
   * {@link ODataClient}): the service's own, else one per service, so a CSRF token is fetched once
   * and reused. In a server process, a service that computes its `headers` per call and a client
   * whose `headers` here hold credentials use only the service's own: a session stands for one
   * user, so pass one per user here.
   */
  call?: ODataCallInit;
}

type Controls = Record<string, unknown>;

type Row = Record<string, unknown>;

/** The modes of db-client's write preflight: `insert`, `update` (`patch`) and `replace`. */
type PreflightMode = "insert" | "patch" | "replace";

/** One row of a write, checked: what is sent, and for an update or replace by which key and token. */
interface PreparedRow {
  /** The row as it is sent: an update's key goes into the URL, the rest into the body. */
  row: Row;
  /** The key of the entity an update or replace writes. */
  key?: Row;
  /** The version token an update or replace row carried, sent as `If-Match`. */
  version?: string;
}

/**
 * How many rows of an action one read of their version tokens names: services limit how many
 * conditions a filter may have (Microsoft's OData library 100 nodes by default).
 */
const TOKEN_ROWS = 50;

/** Controls a table sends that mean nothing to a read here; they are accepted and ignored. */
const IGNORED_CONTROLS = ["$actions"];

/**
 * The metadata of a settled target, shared by its clients: the factory makes a client per call,
 * and building, serializing and digesting it for each would cost every write several
 * milliseconds.
 */
interface SharedMeta {
  target: ODataClientTarget;
  entitySet: string;
  url: string;
  meta?: Promise<MetaResponse>;
  etag?: string;
  validator?: Promise<ClientValidator>;
  /** The `@db.ignore` fields the type's rows can hold; `null`: there are none. */
  ignored?: IgnoredFields | null;
  /** Takes the unknown fields out that the type drops; `null`: it drops none. */
  dropUnknown?: UnknownFields | null;
  /** The {@link moment} of the last `invalidateMeta()`: `meta()` asks the service after it. */
  staleSince?: number;
}

/** Gives up what was built for a target: `invalidateMeta()` at the moment `since`. */
function giveUp(shared: SharedMeta, since: number): void {
  delete shared.meta;
  delete shared.etag;
  delete shared.validator;
  delete shared.ignored;
  delete shared.dropUnknown;
  // A client that connects late may bring an earlier moment than another has set.
  shared.staleSince = Math.max(since, shared.staleSince ?? 0);
}

/** The {@link SharedMeta} of a type: that of the target the type was last settled in. */
const sharedMetas = new WeakMap<TAtscriptAnnotatedType, SharedMeta>();

/** The metadata the clients of `target` share: another service, view or URL has its own. */
function sharedMeta(target: ODataClientTarget, entitySet: string, url: string): SharedMeta {
  const known = sharedMetas.get(target.type);
  const same =
    known?.entitySet === entitySet &&
    known.url === url &&
    known.target.service === target.service &&
    known.target.operations === target.operations &&
    known.target.view === target.view;
  if (same) return known;
  const shared: SharedMeta = { target, entitySet, url };
  sharedMetas.set(target.type, shared);
  return shared;
}

/** Where a call given `{ batch }` keeps its ticket, on its own copy of the options. */
const TICKET = Symbol("batch ticket");

/** The options of one call, with the ticket of the batch it joins. */
type CallOptions = ODataClientCallOptions & { [TICKET]?: BatchTicket };

/**
 * Whether the calls of a service may act for several end users: its `headers` are computed per
 * call, or the call defaults (`callHeaders`) carry credentials of their own, and there is no
 * browser, whose one user they would be (no `document`: a server process).
 */
export const actsForSeveral = (
  headersPerCall: boolean | undefined,
  callHeaders: Record<string, string> | undefined,
): boolean =>
  typeof document === "undefined" &&
  (headersPerCall === true || Object.keys(credentialHeaders(callHeaders)).length > 0);

/**
 * The session of the clients of a service whose call defaults name none: one per service, the
 * one the service was created with (its transport's), else created on first use, held by the
 * service object. In a browser the cookies are the browser's and the session keeps the CSRF
 * token; without one, every write whose call carries its own headers (the locale) would fetch a
 * token of its own.
 */
const sessions = new WeakMap<ODataService, ODataSession>();

/** The sessions created here, which nobody chose: not for calls that may act for several users. */
const implicit = new WeakSet<ODataSession>();

/**
 * The session the clients of `service` share: the service's own, else one created on first use.
 * Only the service's own where the calls, made with `callHeaders`, may act for several users
 * ({@link actsForSeveral}): one created here would send the cookies of one user with the calls of
 * another. Without a session the transport keeps nothing between calls (see its `session` option).
 */
export function sharedSession(
  service: ODataService,
  callHeaders?: Record<string, string>,
): ODataSession | undefined {
  let session = sessions.get(service) ?? service.transport.session;
  if (actsForSeveral(service.transport.headersPerCall, callHeaders)) {
    return session && !implicit.has(session) ? session : undefined;
  }
  if (!session) {
    session = createSession();
    implicit.add(session);
  }
  sessions.set(service, session);
  return session;
}

/** Makes `session` the one the clients of `service` share (that of the service referencing it). */
export function shareSession(service: ODataService, session: ODataSession): void {
  sessions.set(service, session);
}

/**
 * The options of one OData call of the clients of `service` (and of the factory's `call`): the
 * call defaults, the session the clients share unless the defaults name one, the call's signal
 * and `batch: false`, and `locale` sent as `Accept-Language`, so the texts the service translates
 * (text properties, messages) come in it; unless the defaults' headers name one (they win), or
 * there is no locale.
 */
export function callInit(
  defaults: ODataCallInit,
  service: ODataService,
  opts: { signal?: AbortSignal; batch?: unknown } | undefined,
  locale: string | undefined,
): ODataCallInit {
  const init: ODataCallInit = { ...defaults };
  const session = init.session ?? sharedSession(service, defaults.headers);
  if (session) init.session = session;
  if (opts?.signal) init.signal = opts.signal;
  if (opts?.batch === false) init.batch = false;
  return withLocale(init, locale);
}

const names = (actions: readonly SetAction[]): string[] =>
  actions.map((action) => action.info.name);

/** The availability paths of actions, each once. */
const availabilityPaths = (actions: readonly SetAction[]): string[] => [
  ...new Set(actions.flatMap((action) => action.op.available ?? [])),
];

/** What a value is, as db-client's `action()` names a wrong identifier. */
function shapeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/**
 * `query` with the `$select` of every level read as a Moost server reads it: an empty one is none.
 *
 * @throws ClientError 400 for one that both includes and excludes fields.
 */
function withSelects(query: Uniquery | undefined): Uniquery | undefined {
  if (!query?.controls) return query;
  const { $select, ...controls } = query.controls as Controls;
  const flags = Object.values(($select ?? {}) as Record<string, unknown>);
  if (isPlainObject($select)) {
    const excludes = flags.some((flag) => flag === 0 || flag === false);
    if (excludes && flags.some((flag) => flag === 1 || flag === true)) throw mixedSelect();
  }
  if (flags.length > 0) controls.$select = $select;
  if (Array.isArray(controls.$with)) {
    controls.$with = controls.$with.map((entry: unknown) =>
      isPlainObject(entry) ? withSelects(entry as Uniquery) : entry,
    );
  }
  return { ...query, controls } as Uniquery;
}

/** Whether a `$select` leaves `field` out. */
const excludes = (select: unknown, field: string): boolean =>
  isPlainObject(select) && (select[field] === 0 || select[field] === false);

function wholeNumber(value: unknown, fallback: number): number {
  const number = Math.trunc(Number(value));
  return Number.isFinite(number) && number >= 1 ? number : fallback;
}

/**
 * The implementation behind {@link ODataClient}: every public member of db-client's `Client`
 * (`ClientLike`), without extending the class. Its own methods are typed loosely; the exported
 * `ODataClient` type gives them the signatures of `Client<T, W, ODataClientCallOptions>`.
 */
class ODataEntityClient implements ClientLike<
  AtscriptClientShape,
  AtscriptClientShape,
  ODataClientCallOptions
> {
  readonly entitySet: string;
  readonly url: string;

  private target?: ODataClientTarget;
  private readonly connect?: ODataClientOptions["connect"];
  private readonly locale: ODataClientOptions["locale"];
  private readonly queryLimit: number;
  private readonly callDefaults: ODataCallInit;
  private errorContext: ODataClientErrorContext;
  /**
   * The version token field of the type (`@db.column.version.token`, which the generator emits on
   * an entity set with optimistic concurrency); `undefined` when it has none.
   */
  private token?: string;
  private described?: EntitySetDescription;
  /** Known once the client is connected. */
  private shared?: SharedMeta;
  /** The {@link moment} of an `invalidateMeta()` before that. */
  private staleSince?: number;
  private loadedActions?: SetAction[];

  constructor(options: ODataClientOptions) {
    const { service, type } = options;
    if (!(service && type) && !options.connect) {
      throw new Error("ODataClient: pass `service` and `type`, or `connect`");
    }
    const declared = type
      ? (type.metadata as ReadonlyMap<string, unknown>).get("db.http.path")
      : undefined;
    const url = options.url ?? (typeof declared === "string" ? declared : options.entitySet);
    this.entitySet = options.entitySet;
    this.url = url;
    this.locale = options.locale;
    this.queryLimit = options.queryLimit ?? DEFAULT_QUERY_LIMIT;
    this.callDefaults = options.call ?? {};
    this.errorContext = { entitySet: options.entitySet, url };
    if (service && type) this.settle({ service, type, operations: options.operations });
    else this.connect = options.connect;
  }

  /** The engine the client reads through. Known once the client is connected. */
  get service(): ODataService {
    return this.connected().service;
  }

  /** The type of the entity set. Known once the client is connected. */
  get type(): TAtscriptAnnotatedType {
    return this.connected().type;
  }

  private connected(): ODataClientTarget {
    if (!this.target) {
      throw new Error(
        `The client of "${this.url}" is not connected yet: call one of its methods first`,
      );
    }
    return this.target;
  }

  private settle(target: ODataClientTarget): void {
    this.target = target;
    this.shared = sharedMeta(target, this.entitySet, this.url);
    if (this.staleSince !== undefined) giveUp(this.shared, this.staleSince);
    this.token = versionTokenOf(target.type);
    this.errorContext = { ...this.errorContext, model: target.service.model };
  }

  /** The view the client reads, when its type is one. */
  private get view(): ODataClientView | undefined {
    return this.target?.view;
  }

  /** Resolves once the service and the type are known. `signal`: of the call that waits for them. */
  private async ready(signal?: AbortSignal): Promise<void> {
    if (!this.target) this.settle(await this.connect!({ signal }));
  }

  // ── Reads ──────────────────────────────────────────────────────────────────────────────────

  query(query?: any, opts?: ODataClientCallOptions): Promise<any> {
    const uniquery = query as Uniquery | undefined;
    return this.guarded(opts, async (call) => {
      // `/query` with `$count` answers the number of matching rows, not rows.
      if ((uniquery?.controls as Controls | undefined)?.$count) {
        return this.engine(call).count(this.countSpec(uniquery), this.init(call));
      }
      const read = this.planned(uniquery);
      const spec = this.stableOrder(this.spec(read.query), false);
      if (spec.top === undefined && this.queryLimit > 0) {
        spec.top = this.queryLimit;
      }
      const finish = this.actionHints(spec, uniquery?.controls);
      const rows = this.rowsOf(await this.engine(call).read(spec, this.init(call)));
      return read.finish(finish(rows));
    });
  }

  count(query?: any, opts?: ODataClientCallOptions): Promise<number> {
    return this.guarded(opts, (call) =>
      this.engine(call).count(this.countSpec(query), this.init(call)),
    );
  }

  pages(query?: any, page = 1, size = 10, opts?: ODataClientCallOptions): Promise<PageResult<any>> {
    const uniquery = query as Uniquery | undefined;
    return this.guarded(opts, async (call) => {
      const $page = wholeNumber(page, 1);
      const $size = wholeNumber(size, 10);
      const controls = { ...uniquery?.controls, $page, $size };
      const read = this.planned({ ...uniquery, controls } as Uniquery);
      const spec = this.stableOrder(this.spec(read.query), true);
      const finish = this.actionHints(spec, controls);
      const planned = pageRead(spec, this.describe().countable);
      const result = planned.finish(await this.engine(call).read(planned.spec, this.init(call)));
      const { count } = result;
      return {
        data: await read.finish(finish(this.rowsOf(result))),
        page: $page,
        itemsPerPage: $size,
        pages: Math.ceil(count / $size),
        count,
      };
    });
  }

  /**
   * A grouped read, as one OData v4 `$apply` request (see `planAggregate` of `@atscript/odata`): the
   * rows of each group with the grouped fields and every aggregate under its alias; with
   * `$count`, `[{ count }]`, the number of groups, as moost-db answers it.
   */
  aggregate(query?: any, opts?: ODataClientCallOptions): Promise<any> {
    return this.guarded(opts, async (call) => {
      refuseHostFields(this.view, query as Uniquery | undefined, true);
      this.ignored?.refuse(query as Uniquery | undefined, true);
      const spec = aggregateSpecFromUniquery(this.entitySet, query as Uniquery | undefined, {
        ignoreControls: IGNORED_CONTROLS,
      });
      if (spec.count) {
        // The number of groups: no group is read.
        delete spec.skip;
        spec.top = 0;
      }
      const result = await this.engine(call).aggregate(spec, this.init(call));
      return spec.count ? [{ count: result.count }] : result.rows;
    });
  }

  one(id: any, query?: any, opts?: ODataClientCallOptions): Promise<any> {
    const controls = (query as Uniquery | undefined)?.controls;
    return this.guarded(opts, async (call) => {
      const read = this.planned(controls && ({ controls } as Uniquery));
      const spec = { ...this.spec(read.query), key: this.key(id) };
      const finish = this.actionHints(spec, controls);
      const found = await this.engine(call).readOne(spec, this.init(call));
      if (!found) return null;
      return (await read.finish(finish([this.withToken(found.row, found.etag)])))[0];
    });
  }

  // ── Writes ─────────────────────────────────────────────────────────────────────────────────

  insert(
    data: any,
    opts?: ODataClientCallOptions & { onConflict?: "ignore" | "error"; returning?: true },
  ): Promise<any> {
    return this.guarded(opts, async (call) => {
      if (opts?.onConflict === "ignore") {
        throw new ODataQueryError(
          "UNSUPPORTED_CONTROL",
          'onConflict "ignore" is not supported: an OData service has no way to skip an entity that already exists',
          { path: "$onConflict" },
        );
      }
      if (Array.isArray(data)) this.single(call, "insert");
      const { many, rows: prepared } = await this.prepareWrite("insert", data);
      const rows = prepared.map(({ row }) => row);
      const members = membersOf(this.service.model, this.entitySet);
      const key = this.describe().key;
      const idOf = (row: Row, result: ODataWriteResult) =>
        insertedIdOf(result.key ?? payloadKey(row, members), key);
      if (!many || rows.length === 1) {
        // On v4 the entity comes back only when asked for; v2 always returns it.
        const init = this.writeInit(
          call,
          opts?.returning && !many ? { returnEntity: true } : undefined,
        );
        // One row is one create, its failure its own (no row named), as moost-db answers it.
        const created = await this.row(false, 0, () =>
          this.engine(call).create(this.entitySet, rows[0]!, init),
        );
        if (many) return { insertedCount: 1, insertedIds: [idOf(rows[0]!, created)] };
        const result: Record<string, unknown> = { insertedId: idOf(rows[0]!, created) };
        if (opts?.returning && (created.row || created.key)) {
          // The create stands: a failed read-back (the view's computation) leaves the row out and
          // is logged, as moost-db's `_readRepresentation` does. A create answered with its key
          // alone (a node of a draft-enabled set, saved through its root's draft) is read once.
          try {
            const read = created.row
              ? { row: created.row, etag: created.etag }
              : await this.service.readOne(
                  { entitySet: this.entitySet, key: created.key! },
                  this.init(call),
                );
            if (read) {
              const [row] = await this.planned(undefined).finish([
                this.withToken(read.row, read.etag),
              ]);
              result.row = row;
            }
          } catch (error) {
            console.warn(`insert(…, { returning: true }): the read-back failed: ${String(error)}`);
          }
        }
        return result;
      }
      // Several rows: one `$batch`, each row in a changeset of its own, as a Moost server sends them.
      const { batch: off, ...init } = this.writeInit(call);
      const settled = await sendEach(
        this.service,
        rows.length,
        (index, target) =>
          target.batch
            ? target.batch.create(this.entitySet, rows[index]!)
            : this.service.create(this.entitySet, rows[index]!, target.init),
        init,
        off === false ? { batch: false } : {},
      );
      return insertedRows(settled, rows, idOf, (error) => toClientError(error, this.errorContext));
    });
  }

  update(data: any, opts?: ODataClientCallOptions): Promise<any> {
    return this.changeAll("update", data, opts);
  }

  replace(data: any, opts?: ODataClientCallOptions): Promise<any> {
    return this.changeAll("replace", data, opts);
  }

  remove(id: any, opts?: ODataClientCallOptions): Promise<any> {
    return this.guarded(opts, async (call) => {
      this.allow("remove");
      const key = keyOf(this.key(id), this.describe().key, this.entitySet);
      // Last-write-wins, as a Moost server deletes: the ETag read again after a 412.
      const { matched } = await changeByKey(
        (etag) =>
          this.engine(call).remove(this.entitySet, key, this.writeInit(call, undefined, etag)),
        this.byKey(key, call),
      );
      if (!matched) throw notFound();
      return { deletedCount: 1 };
    });
  }

  /**
   * The checks `insert` (`"insert"`), `update` (`"patch"`) or `replace` (`"replace"`) runs before
   * it sends anything, run without writing: the same steps in the same order, throwing the error
   * the write would throw ({@link prepareWrite}). Takes one row or an array, as the write does.
   *
   * Returns the payload as the write sends it: normalized, `$replace` as the array, the view's
   * own fields left out. Unlike db-client, the version token (`__etag`, or `$cas`) is not in it:
   * the write sends it as `If-Match`.
   */
  preflight(data: any, mode: PreflightMode): Promise<any> {
    return this.guarded(undefined, async () => {
      const { many, rows } = await this.prepareWrite(mode, data);
      return many ? rows.map(({ row }) => row) : rows[0]!.row;
    });
  }

  // ── Metadata ───────────────────────────────────────────────────────────────────────────────

  /**
   * Built once for all clients of the target, until `invalidateMeta()` of one of them. After that,
   * the service is asked first whether it is there ({@link askService}), as a db-client asks its
   * server anew: Atscript UI finds out in this way that a connection is lost or back.
   */
  meta(): Promise<MetaResponse> {
    const { shared } = this;
    if (!shared) return this.ready().then(() => this.meta());
    const { staleSince } = shared;
    const asked =
      staleSince === undefined
        ? undefined
        : askService(this.service, staleSince, () => this.init(undefined));
    if (!asked) return this.builtMeta();
    return asked.then(
      () => this.meta(),
      (error: unknown) => {
        throw toClientError(error, this.errorContext);
      },
    );
  }

  /** The metadata without a question to the service: what the client's own checks need. */
  private builtMeta(): Promise<MetaResponse> {
    const shared = this.shared!;
    if (shared.meta) return shared.meta;
    try {
      const meta = buildMeta({
        model: this.service.model,
        entitySet: this.entitySet,
        type: this.type,
        context: this.service.context,
        actions: this.actions.map((action) => action.info),
        ...(this.view ? { view: this.view } : {}),
      });
      shared.etag = `W/"meta-${metadataDigest(JSON.stringify(meta))}"`;
      shared.meta = Promise.resolve(meta);
      return shared.meta;
    } catch (error) {
      // A failure is not kept: the next call tries again.
      return Promise.reject(error as Error);
    }
  }

  metaEtag(): string | undefined {
    return this.shared?.etag;
  }

  /** The metadata is built locally and never revalidated over HTTP: there is no store. */
  get metaStore(): MetaStore | undefined {
    return undefined;
  }

  invalidateMeta(): void {
    const since = moment();
    if (this.shared) giveUp(this.shared, since);
    else this.staleSince = since;
  }

  async getValidator(): Promise<ClientValidator> {
    await this.ready();
    const shared = this.shared!;
    if (!shared.validator) {
      // Loaded on demand, as db-client does, to keep the validator out of an app's first chunk.
      const loading: Promise<ClientValidator> = Promise.all([
        this.builtMeta(),
        import("@atscript/db-client/validator"),
      ])
        .then(([meta, { createClientValidator }]) => createClientValidator(meta))
        .catch((error: unknown) => {
          if (shared.validator === loading) delete shared.validator;
          throw error;
        });
      shared.validator = loading;
    }
    return shared.validator;
  }

  // ── Actions: the operations of the live service bound to the set's type ─────────────────

  /**
   * The row-level actions the live service offers on one row, by its availability (one read of
   * the key and the availability paths): `{ actions }`, as moost-db's `GET /meta/actions/:id`
   * answers; `{ actions: [] }` for a row that does not exist. A hint: no call is refused by it.
   */
  async availableActions(id: unknown): Promise<TDbAvailableActions> {
    return this.guarded(undefined, async () => {
      const actions = this.rowActions();
      if (actions.length === 0) return { actions: [] };
      const $select = [...this.describe().key, ...availabilityPaths(actions)];
      const spec = { ...this.spec({ controls: { $select } } as Uniquery), key: this.key(id) };
      const found = await this.service.readOne(spec, this.init(undefined));
      if (!found) return { actions: [] };
      return { actions: names(actions.filter((action) => offered(action, found.row))) };
    });
  }

  /** The live form of an action (its `<Name>Params` type); `null` when it has none or no such action. */
  async getActionForm(name: string): Promise<any> {
    return this.guarded(undefined, async () => {
      const action = this.actionNamed(name);
      return action?.info.inputForm ? action.form : null;
    });
  }

  /** The forms carry their labels: there are no texts served with them. */
  async getActionFormTexts(): Promise<any> {
    return undefined;
  }

  /**
   * Runs an action: an operation of the live service bound to the set's type (see `meta().actions`),
   * its input validated against the action's live form first (`ClientValidationError`). On rows
   * (`ids`, an array of key objects, as atscript-ui sends them) it is called on the rows of
   * {@link actionRows}, each row's token as `If-Match` (a `412` on it is that row's
   * `VersionMismatchError`), several rows as one `$batch` by the live operation's grouping
   * (`runOperation` of `@atscript/odata`), and answers {@link rowsAnswer}'s summary; a refused
   * `changeSet` run is its one error, nothing applied. On the collection:
   * `{ value, message?, messages?, details? }`. No row is filtered by its availability: the
   * service decides.
   */
  async action(name: string, id?: unknown, input?: unknown): Promise<any> {
    return this.guarded(undefined, async () => {
      const action = this.actionNamed(name);
      if (!action) throw new ActionNotFoundError(name);
      // A copy: the validator takes the fields out that `@expect.unknownProps 'strip'` drops.
      const params = copied((input ?? {}) as Record<string, unknown>);
      action.form.validator().validate(params);
      const { op } = action;
      const run: ODataRunInput = {
        // Found by name, binding and form: the service name does not take part.
        operation: {
          service: "",
          operation: op.operation,
          entitySet: this.entitySet,
          paramsType: op.type,
        },
        params,
      };
      const connection = this.connected().operations!;
      // A message about a parameter at its field of the input form. Asked once the run is
      // complete: the rows take part in finding the operation (a rows-level one, not a
      // collection-level one of the same name).
      const mapped = (error: unknown) =>
        toClientError(error, {
          ...this.errorContext,
          parameters: runParameters(connection, run),
        });
      const call = () =>
        callOperation(connection, run, this.init(undefined)).catch((error: unknown) => {
          throw mapped(error);
        });
      if (action.info.level !== "rows") return call();
      if (id !== undefined && !Array.isArray(id)) {
        throw new TypeError(
          `client.action("${name}"): rows-level actions require an array of identifier objects; received ${shapeOf(id)}.`,
        );
      }
      const rows = await this.actionRows(action, (id ?? []) as unknown[]);
      run.rows = rows;
      const answer = await call();
      return rowsAnswer(answer, rows, this.describe().key, mapped);
    });
  }

  // ── Not supported ──────────────────────────────────────────────────────────────────────────

  geoSearch(): Promise<any> {
    return this.unsupported("geoSearch");
  }

  geoPages(): Promise<any> {
    return this.unsupported("geoPages");
  }

  actionOnQuery(): Promise<any> {
    return this.unsupported("actionOnQuery");
  }

  countActionTarget(): Promise<any> {
    return this.unsupported("countActionTarget");
  }

  // ── Internals ──────────────────────────────────────────────────────────────────────────────

  private unsupported(operation: string): Promise<never> {
    return Promise.reject(unsupportedOperation(operation, this.entitySet));
  }

  /** The db actions of the set: the operations of its service bound to its type. */
  private get actions(): SetAction[] {
    const { operations } = this.connected();
    this.loadedActions ??= operations ? setActions(operations, this.entitySet, this.url) : [];
    return this.loadedActions;
  }

  private actionNamed(name: string): SetAction | undefined {
    return this.actions.find((action) => action.info.name === name);
  }

  /** The actions on rows: those `$actions` and `availableActions` judge. */
  private rowActions(): SetAction[] {
    return this.actions.filter((action) => action.info.level === "rows");
  }

  /**
   * `$actions` of a read (atscript-ui asks for it where it shows row actions): every row gets the
   * names of the row-level actions the live service offers on it, by their availability paths,
   * as moost-db lists them. The read asks for these paths too ({@link planned} takes them out of
   * the rows again). Returns what adds the names; the rows are left as they are when `$actions` is
   * not asked for or the set has no row actions.
   */
  private actionHints(spec: ReadSpec, controls: unknown): (rows: Row[]) => Row[] {
    const actions = (controls as Controls | undefined)?.$actions ? this.rowActions() : [];
    if (actions.length === 0) return (rows) => rows;
    if (spec.select) spec.select = [...spec.select, ...availabilityPaths(actions)];
    return (rows) => {
      for (const row of rows) {
        row.$actions = names(actions.filter((action) => offered(action, row)));
      }
      return rows;
    };
  }

  /**
   * The rows an action on rows is called on, from the ids: each one's key, and for an operation
   * that writes on a set with a version token its current token, read in one collection read per
   * {@link TOKEN_ROWS} rows (the key filter, `$select` of the key), as a Moost server's row load
   * reads it right before the call. A row that read does not find is a 404, as a Moost server
   * answers an id its row load does not find (on an action without an availability gate). One id
   * and one row read
   * is that id's row, whatever literal form the id was written in; several are matched by their
   * keys as the codec writes them, a decimal part by value (`exactKey`: `1.5` is `1.50`). A set
   * whose reads must filter on another property cannot be read by key: the runner reads each
   * entity's ETag.
   */
  private async actionRows(action: SetAction, ids: unknown[]): Promise<Row[]> {
    const { key } = this.describe();
    const rows = ids.map((id) => {
      if (id === null || typeof id !== "object" || Array.isArray(id)) {
        throw new TypeError(
          `client.action("${action.info.name}"): rows-level actions require an array of identifier objects; received an array holding ${shapeOf(id)}.`,
        );
      }
      return keyOf(id as Row, key, this.entitySet);
    });
    const { model } = this.service;
    if (
      !this.token ||
      !action.writes ||
      rows.length === 0 ||
      demandsOtherFilter(model, this.entitySet, key)
    ) {
      return rows;
    }
    const reads: Promise<ODataReadResult>[] = [];
    for (let from = 0; from < rows.length; from += TOKEN_ROWS) {
      const some = rows.slice(from, from + TOKEN_ROWS);
      const filter = some.length === 1 ? some[0] : { $or: some };
      const spec = this.spec({ filter, controls: { $select: key } } as Uniquery);
      reads.push(this.service.read(spec, this.init(undefined)));
    }
    const read = (await Promise.all(reads)).flatMap((result) => this.rowsOf(result));
    if (rows.length === 1 && read.length === 1) return read;
    const entityType = model.entitySets[this.entitySet]!.entityType;
    // An `Edm.Decimal` key part, directly or through a type definition.
    const decimals = keyProperties(entityType, model)
      .filter(({ type }) => {
        const edm =
          type.kind === "typeDefinition"
            ? model.typeDefinitions[type.name]?.underlyingType
            : type.kind === "primitive" && type.name;
        return edm === "Decimal";
      })
      .map(({ name }) => name);
    const literal = (row: Row) => {
      const byValue = { ...row };
      for (const name of decimals) byValue[name] = exactKey(row[name]) ?? row[name];
      try {
        return formatKey(entityType, byValue, model, this.service.context);
      } catch {
        return undefined;
      }
    };
    const byKey = new Map<string, Row>();
    for (const candidate of read) {
      const at = literal(candidate);
      if (at !== undefined && !byKey.has(at)) byKey.set(at, candidate);
    }
    return rows.map((row) => {
      const wanted = literal(row);
      const found = wanted === undefined ? undefined : byKey.get(wanted);
      if (!found) throw notFound();
      return found;
    });
  }

  /**
   * Refuses, before anything else, a write the annotated type does not take (`typeRefusal`) or
   * the service model does not allow on the set: the engine's refusal, which the call answers as a
   * Moost server does (`NOT_SUPPORTED`).
   */
  private allow(operation: WriteOperation): void {
    const { entitySet, type, view } = this;
    const refused = typeRefusal({ entitySet, type, view }, operation);
    if (refused) throw refused;
    const known = Object.hasOwn(this.service.model.entitySets, this.entitySet);
    const refusal = refusalOf(known ? this.describe() : undefined, this.entitySet, operation);
    if (refusal) throw refusal;
  }

  /**
   * What a write of `mode` checks and prepares before it sends anything, in this order, for the
   * writes and {@link preflight}: {@link allow}; the view's own fields taken out
   * ({@link writable}); an update's or replace's version token taken out (`versionOf`) and what OData
   * cannot express refused or translated (`writableRow`); {@link validated}, which refuses a `$cas`
   * on an insert as any unknown property; what is sent of it ({@link payloads}); then an insert's
   * token dropped, an update's or replace's key taken (`keyOf`).
   *
   * @throws what the write throws, before any call.
   */
  private async prepareWrite(
    mode: PreflightMode,
    data: unknown,
  ): Promise<{ many: boolean; rows: PreparedRow[] }> {
    this.allow(mode === "patch" ? "update" : mode);
    const many = Array.isArray(data);
    const at = (index: number) => (many ? `[${index}].` : "");
    const items = this.asRows(this.writable(data));
    const one = (rows: unknown[]) => (many ? rows : rows[0]);
    if (mode === "insert") {
      const rows = this.payloads(await this.validated(one(items), mode), mode);
      // The service issues the ETag: a token given with a new entity means nothing.
      return { many, rows: rows.map((row) => ({ row: this.withoutToken(row) })) };
    }
    const members = membersOf(this.service.model, this.entitySet);
    // Refused before the validation: its own messages would not say why OData cannot do it.
    const translated = items.map((item, index) => {
      const { row, version } = versionOf(item, this.token, at(index));
      return { row: writableRow(row, members, mode === "patch", at(index)), version };
    });
    const valid = await this.validated(one(translated.map(({ row }) => row)), mode);
    const rows = this.payloads(valid, mode);
    const { key } = this.describe();
    return {
      many,
      rows: rows.map((row, index) => ({
        row,
        key: keyOf(row, key, this.entitySet, at(index)),
        version: translated[index]!.version,
      })),
    };
  }

  /**
   * db-client's checks of a payload: the type's `@normalize.*` applied, then validated in `mode`
   * against the metadata's type, then without the unknown fields the type drops
   * ({@link unknownFields}). What it returns is what is sent.
   *
   * @throws ClientValidationError before any call.
   */
  private async validated(data: unknown, mode: PreflightMode): Promise<unknown> {
    const validator = await this.getValidator();
    const prepared = validator.normalize(data, mode);
    validator.validate(prepared, mode);
    const shared = this.shared!;
    if (shared.dropUnknown === undefined) {
      shared.dropUnknown = unknownFields(this.type, validator, await this.builtMeta()) ?? null;
    }
    return shared.dropUnknown ? shared.dropUnknown(prepared, mode) : prepared;
  }

  /**
   * The validated rows as they are sent: without `@db.ignore` fields ({@link ignored}), a patch
   * with what its complex values leave out said (`completePatch` of `@atscript/odata`).
   */
  private payloads(data: unknown, mode: PreflightMode): Row[] {
    const valid = this.asRows(data);
    const rows = this.ignored?.strip(valid) ?? valid;
    return mode === "patch" ? rows.map((row) => completePatch(row, this.type)) : rows;
  }

  private asRows(data: unknown): Row[] {
    return (Array.isArray(data) ? data : [data]) as Row[];
  }

  /** The rows of a read, each with its ETag as the version token. */
  private rowsOf(result: ODataReadResult): Row[] {
    const etags = result.etags ?? [];
    return result.rows.map((row, i) => this.withToken(row, etags[i]));
  }

  /** The row with its ETag in the version token field, when the type has one. */
  private withToken(row: Row, etag: string | undefined): Row {
    const { token } = this;
    if (token && etag !== undefined) row[token] = etag;
    return row;
  }

  private withoutToken(row: Row): Row {
    const { token } = this;
    if (!token || !Object.hasOwn(row, token)) return row;
    const { [token]: _token, ...rest } = row;
    return rest;
  }

  /**
   * Runs the write of one row. In an array write a `ClientError` names the row in its paths
   * (`[2].Country`); the rows before it are written, since OData has no transaction here.
   */
  private async row<R>(many: boolean, index: number, run: () => Promise<R>): Promise<R> {
    try {
      return await run();
    } catch (error) {
      const mapped = toClientError(error, this.errorContext);
      throw many ? atRow(mapped, index) : mapped;
    }
  }

  /** Update or replace one row or an array of rows, as `Client.update` / `Client.replace` do. */
  private changeAll(
    mode: "update" | "replace",
    data: unknown,
    opts: ODataClientCallOptions | undefined,
  ): Promise<TDbUpdateResult> {
    return this.guarded(opts, async (call) => {
      if (Array.isArray(data)) this.single(call, mode);
      const patch = mode === "update";
      const { many, rows } = await this.prepareWrite(patch ? "patch" : "replace", data);
      const { key } = this.describe();
      const total: TDbUpdateResult = { matchedCount: 0, modifiedCount: 0 };
      for (const [index, prepared] of rows.entries()) {
        const { row, version } = prepared;
        const identity = prepared.key!;
        // A partial update leaves the key to the URL; a replace sends the whole entity.
        const body = patch ? withoutKey(row, key) : row;
        const counted = await this.row(many, index, () =>
          version === undefined
            ? this.changeOne(mode, identity, body, call)
            : this.changeAt(mode, { key: identity, body, version, many }, call),
        );
        total.matchedCount += counted.matchedCount;
        total.modifiedCount += counted.modifiedCount;
      }
      return total;
    });
  }

  /**
   * Update or replace one entity, answering what moost-db answers: `{ 1, 1 }` when it was
   * written, `{ 0, 0 }` when it does not exist, `{ 1, 0 }` when there was nothing to write (only
   * the key, or only read-only members the engine drops) and the entity exists.
   *
   * Without the caller's version token ({@link changeAt} has it) the write is last-write-wins.
   * Where the entity set declares optimistic concurrency, the entity's current ETag is read right
   * before the write and sent as `If-Match`, which satisfies the service's If-Match requirement
   * and nothing more: a change made since the caller read the row is overwritten. A `412` (a
   * change between the pre-read and the write) has the ETag read again and the write sent again,
   * three attempts in all (`changeByKey`), as a Moost server writes; the last one's `412` is a
   * `ClientError` 503 `SERIALIZATION_FAILURE`.
   */
  private async changeOne(
    mode: "update" | "replace",
    key: Row,
    body: Row,
    opts: ODataClientCallOptions | undefined,
  ): Promise<TDbUpdateResult> {
    const { matched, modified } = await changeByKey(
      this.sender(mode, key, body, opts),
      this.byKey(key, opts),
    );
    return { matchedCount: matched ? 1 : 0, modifiedCount: modified ? 1 : 0 };
  }

  /**
   * Update or replace one entity on the condition that it still has the caller's version token
   * (its ETag when the caller read it), sent as `If-Match`; nothing is read first. With nothing to
   * send, the token is compared with the entity's current one. A write that matches nothing (a
   * `412`: the entity changed; a missing entity; a token that is not the current one) is
   * {@link unmatched}.
   */
  private async changeAt(
    mode: "update" | "replace",
    target: { key: Row; body: Row; version: string; many: boolean },
    opts: ODataClientCallOptions | undefined,
  ): Promise<TDbUpdateResult> {
    const { key, body, version, many } = target;
    const { matched, modified, current } = await changeByKey(this.sender(mode, key, body, opts), {
      ...this.byKey(key, opts),
      etag: version,
    });
    if (matched) return { matchedCount: 1, modifiedCount: modified ? 1 : 0 };
    const known = current === undefined ? undefined : { found: current !== null, ...current };
    return this.unmatched(key, many, opts, known);
  }

  /** The update or replace of one entity, sent with an ETag as `If-Match`; an empty patch is skipped. */
  private sender(
    mode: "update" | "replace",
    key: Row,
    body: Row,
    opts: ODataClientCallOptions | undefined,
  ): (etag: string | undefined) => Promise<unknown> {
    if (mode === "update" && Object.keys(body).length === 0) {
      return () => Promise.resolve({ skipped: true });
    }
    return (etag) =>
      this.engine(opts)[mode](this.entitySet, key, body, this.writeInit(opts, undefined, etag));
  }

  /**
   * How a write by key reads the entity (`changeByKey` of `@atscript/odata`): the whole entity,
   * for its ETag, read right before a write without the caller's token where the entity set
   * declares optimistic concurrency, and for its existence after a write with nothing to send.
   */
  private byKey(key: Row, opts: ODataClientCallOptions | undefined) {
    return {
      read: async () => {
        const current = await this.currentETag(key, opts);
        return current.found ? { etag: current.etag } : undefined;
      },
      readEtag: this.etags,
    };
  }

  /**
   * A write with the caller's version token that matched nothing, as moost-db answers it: `{ 0, 0 }`
   * for a row of an array; alone, by the entity as it is now (read unless `current` has it): a 404
   * `NOT_FOUND` when it is gone, else a `VersionMismatchError` with its current token.
   */
  private async unmatched(
    key: Row,
    many: boolean,
    opts: ODataClientCallOptions | undefined,
    current?: { found: boolean; etag?: string },
  ): Promise<TDbUpdateResult> {
    if (many) return { matchedCount: 0, modifiedCount: 0 };
    const { found, etag } = current ?? (await this.currentETag(key, opts));
    if (!found) throw notFound();
    throw versionMismatch(etag);
  }

  /** Reads the entity for its ETag: whether it exists, and the ETag it has now, if any. */
  private async currentETag(
    key: Row,
    opts: ODataClientCallOptions | undefined,
  ): Promise<{ found: boolean; etag?: string }> {
    const current = await this.service.readOne({ ...this.spec(undefined), key }, this.init(opts));
    return current ? { found: true, etag: current.etag } : { found: false };
  }

  /** The options of one write: the session, signal and headers of the client's calls. */
  private writeInit(
    opts: ODataClientCallOptions | undefined,
    write?: WriteRequestOptions,
    etag?: string,
  ): ODataWriteInit {
    const { session, signal, headers, batch } = this.init(opts);
    const init: ODataWriteInit = {};
    if (session) init.session = session;
    if (signal) init.signal = signal;
    if (headers) init.headers = headers;
    if (batch === false) init.batch = false;
    if (write) init.write = write;
    if (etag !== undefined) init.etag = etag;
    return init;
  }

  /**
   * Runs a call and rethrows what the engine throws as db-client's errors. A call given
   * `{ batch }` holds that batch back from its start until its request is queued (through
   * {@link engine}) or it settles; `run` gets the options with its ticket.
   */
  private guarded<R>(
    opts: ODataClientCallOptions | undefined,
    run: (call: CallOptions | undefined) => Promise<R>,
  ): Promise<R> {
    let ticket: BatchTicket | undefined;
    try {
      ticket = joinBatch(opts?.batch);
    } catch (error) {
      return Promise.reject(error);
    }
    const call: CallOptions | undefined = ticket ? { ...opts, [TICKET]: ticket } : opts;
    const promise = (async () => {
      try {
        await unlessAborted(this.ready(opts?.signal), opts?.signal, this.url);
        return await run(call);
      } catch (error) {
        throw toClientError(error, this.errorContext);
      } finally {
        ticket?.release();
      }
    })();
    ticket?.track(promise);
    return promise;
  }

  /**
   * The methods the call's own request goes through: the batch it was given, once (a pre-read
   * before it uses the service); the service otherwise, auto-batched unless `batch: false`.
   */
  private engine(call: CallOptions | undefined): CallEngine {
    return call?.[TICKET]?.take(this.service) ?? this.service;
  }

  /**
   * Refuses an array write given a batch: its rows go out on their own (an insert as a `$batch` of
   * its own, an update or replace one after the other).
   */
  private single(call: CallOptions | undefined, method: string): void {
    if (call?.[TICKET]) {
      throw new TypeError(
        `client.${method}([...]) cannot join a batch: its rows go out on their own${method === "insert" ? ", as a $batch of their own" : ", one after the other"}. Give each row its own call.`,
      );
    }
  }

  /** What the entity set allows, as the query layer judges it (the target is settled once). */
  private describe(): EntitySetDescription {
    this.described ??= describeEntitySet(this.service.model, this.entitySet, this.service.context);
    return this.described;
  }

  /**
   * Whether the entity set declares optimistic concurrency (`Core.OptimisticConcurrency`, v2
   * `ConcurrencyMode="Fixed"`), so that the service requires `If-Match` on a write. An empty
   * property list declares it too: the ETag is in use, its properties are not named.
   */
  private get etags(): boolean {
    return this.describe().optimisticConcurrency !== undefined;
  }

  /** The `@db.ignore` fields the type's rows can hold; `undefined` when there are none. */
  private get ignored(): IgnoredFields | undefined {
    const shared = this.shared!;
    if (shared.ignored === undefined) {
      shared.ignored = ignoredFields(this.type, this.service.model, this.entitySet) ?? null;
    }
    return shared.ignored ?? undefined;
  }

  /**
   * A read as the client serves it: `query` as it is sent, and what finishes its rows. The
   * type's `@db.ignore` fields are not asked for, the inputs of a view's host fields are
   * ({@link hostRead}). A row then holds what the `$select` of the caller names, at every level;
   * a row of the read itself the key, the version token, the host fields and `$actions` too.
   */
  private planned(query: Uniquery | undefined): {
    query: Uniquery | undefined;
    finish: (rows: Row[]) => Promise<Row[]>;
  } {
    const { ignored, token, view } = this;
    const given = withSelects(query);
    const { $select, ...controls } = (given?.controls ?? {}) as Controls;
    const selecting = (select: unknown) =>
      ({
        ...given,
        controls: select === undefined ? controls : { ...controls, $select: select },
      }) as Uniquery;
    const own = selectWithout($select, (name) => name === token);
    const { key } = this.describe();
    const host = view && view.hosts.size > 0 ? hostRead(view, this.type, own, key) : undefined;
    const sent = selecting(host ? host.select : own);
    const asked = selecting(selectWithout(own, (name) => view?.hosts.has(name) ?? false));
    const shape = rowShapeOf(this.spec(asked), [
      ...key,
      ...(token ? [token] : []),
      ...(host?.requested ?? []),
      "$actions",
    ]);
    const without = [
      ...(host?.unserved ?? []),
      ...(token && excludes($select, token) ? [token] : []),
    ];
    shape.omitted = without.map((name) => [name]);
    return {
      query: ignored ? ignored.narrow(sent) : sent,
      finish: async (rows) => {
        ignored?.drop(rows);
        await host?.compute(rows);
        return shapeRows(rows, shape);
      },
    };
  }

  /** A write's payload through the client's view: each item without the view's own fields. */
  private writable(data: unknown): unknown {
    const { view } = this;
    if (!view) return data;
    return Array.isArray(data)
      ? data.map((item) => withoutOwn(view, item))
      : withoutOwn(view, data);
  }

  private spec(query: Uniquery | undefined): ReadSpec {
    refuseHostFields(this.view, query);
    this.ignored?.refuse(query);
    return readSpecFromUniquery(this.entitySet, query, {
      model: this.service.model,
      ignoreControls: IGNORED_CONTROLS,
    });
  }

  /**
   * Orders a read exactly as an atscript-db backend over the same service does, so both hosts
   * return the same rows on the same page:
   *
   * - a sort gets the key properties it leaves out appended in key order, in the direction of
   *   its last key (`price desc` reads `price desc, id desc`), as the atscript-db core does for
   *   every row read; a sort that names the whole key is left as it is;
   * - without a sort, a page (`paged`) comes in key order, ascending, as moost-db's `/pages`
   *   returns it, unless it is a free-text search, which keeps the order of the service;
   * - without a sort, any other read keeps the order of the service.
   *
   * Only key properties the entity set can sort by are used.
   */
  private stableOrder(spec: ReadSpec, paged: boolean): ReadSpec {
    const orderBy = spec.orderBy ?? [];
    const { sortableKey } = this.describe();
    if (orderBy.length === 0) {
      if (paged && spec.search === undefined && sortableKey.length > 0) {
        spec.orderBy = sortableKey.map((path) => ({ path }));
      }
      return spec;
    }
    const missing = sortableKey.filter((key) => !orderBy.some((entry) => entry.path === key));
    if (missing.length === 0) return spec;
    const desc = orderBy.at(-1)!.desc === true;
    spec.orderBy = [...orderBy, ...missing.map((path) => (desc ? { path, desc } : { path }))];
    return spec;
  }

  /** What a count is taken over: the filter, and the search term when there is one. */
  private countSpec(query: Uniquery | undefined): ReadSpec {
    const search = (query?.controls as Controls | undefined)?.$search;
    return this.spec({
      filter: query?.filter,
      controls: search === undefined ? {} : { $search: search },
    } as Uniquery);
  }

  /** The key of one entity from what `one()` takes: a key object, or the value of a single key. */
  private key(id: unknown): Record<string, unknown> {
    if (id !== null && typeof id === "object" && !Array.isArray(id) && !(id instanceof Date)) {
      return id as Record<string, unknown>;
    }
    const { key } = this.describe();
    if (key.length !== 1 || id === undefined || id === null || Array.isArray(id)) {
      throw new ODataQueryError(
        "INVALID_KEY",
        key.length === 1
          ? `${this.entitySet}: no key value given`
          : `${this.entitySet} is identified by ${key.join(", ") || "no key"}: pass an object with these properties`,
      );
    }
    return { [key[0]!]: id };
  }

  private init(opts: ODataClientCallOptions | undefined): ODataCallInit {
    const locale = typeof this.locale === "function" ? this.locale() : this.locale;
    return callInit(this.callDefaults, this.service, opts, locale);
  }
}

/**
 * A client for one entity set of an OData service that atscript-ui (or any code written against
 * `@atscript/db-client`) uses like the `Client` of an atscript-db backend: the same methods, the
 * same result shapes, the same error classes. It talks to the OData service through the
 * `@atscript/odata` engine; no Atscript server is involved.
 *
 * It is a `ClientLike<T, W, ODataClientCallOptions>` of `@atscript/db-client` (every public member
 * of `Client`, its methods taking {@link ODataClientCallOptions}), not a subclass: `instanceof
 * Client` is false. atscript-ui's client factories return `ClientLike`, which takes it as it is.
 * `T` types the reads, `W` the writes: `insert`, `update`, `replace` and `remove`, as db-client's
 * `Client<T, W>`. `W` defaults to `WriteOf<T>`: a `@db.view.writable` view's table (the
 * `static __write` of its generated class), else `T`.
 *
 * Works: `meta`, `query`, `count`, `pages`, `one`, `getValidator`, `metaEtag`, `invalidateMeta`,
 * the writes `insert`, `update`, `replace`, `remove` where the service allows them, and
 * `aggregate` where the service declares `$apply` (OData v4, `Aggregation.ApplySupported`):
 * grouping, `sum` / `min` / `max` / `avg` (and `count(*)` / `countDistinct` on a non-SAP
 * service), `$having`, sort, paging and `$count` of the groups. A grouped read the set cannot
 * answer, geo search and query targets of actions (`actionOnQuery`, `countActionTarget`) reject
 * with a `ClientError` (status 400, code `NOT_SUPPORTED`, as moost-db answers an adapter's
 * `NOT_SUPPORTED`).
 *
 * Actions, with the `operations` of its service (the client factory passes them): the
 * operations of the live service bound to the set's type are its db actions, as a Moost server's
 * generated base declares them. `meta().actions` lists them (`rows` or `table`, the label of the
 * live `<Name>Params` type, `inputForm` where it has parameters); `getActionForm` is that type;
 * `action(name, ids, input)` validates the input against it and calls the operation (on rows: the
 * rows' tokens read first where the call writes, each sent as `If-Match`; several rows go out as
 * one `$batch` by the operation's grouping, answered as a Moost server answers them: moost-db's
 * action target summary with the values). `availableActions(id)` and `$actions` on a read pass on the
 * service's availability as hints; no call is refused by them. Without operations it declares no
 * actions, as `Client` answers for such a backend.
 *
 * Writes, with the results `Client` gets from moost-db:
 *
 * - `insert(row)` creates the entity (`POST`) → `{ insertedId }`: the key value, or the key
 *   object for a composite key; with `returning: true` also `row`, the entity the service
 *   returned. `insert(rows)` sends them as one `$batch`, each row in a changeset of its own (one
 *   after the other with `batch: false`): not atomic, the rows after a failed one still run →
 *   `{ insertedCount, insertedIds }`; when rows failed, a `ClientError` as a Moost server answers
 *   it: the first failed row's status and code, every failed row's entries at that row (`[1].City`)
 *   and an `INSERTED` entry (`params.insertedId`) for each row created. An array of one row is one
 *   `POST`, its failure that of `insert(row)`, no row named.
 * - `update(patch)` changes the members the patch names (`MERGE` on v2, `PATCH` on v4); the
 *   patch carries the key and the changes, as db-client sends it. `replace(row)` sends the whole
 *   entity (`PUT`). Both → `{ matchedCount, modifiedCount }`: `0, 0` for an entity that does not
 *   exist. Arrays are written one by one and summed.
 * - `remove(id)` deletes one entity, by the key value or a key object → `{ deletedCount: 1 }`; an
 *   entity that does not exist is a `ClientError` 404 (`NOT_FOUND`), as moost-db answers it.
 * - `preflight(data, mode)` runs what `insert` (`"insert"`), `update` (`"patch"`) or `replace`
 *   (`"replace"`) checks before any call (below) without writing, and returns the payload as the
 *   write sends it. The version token is not in it: the write sends it as `If-Match`.
 *
 * Refused before any call: a write the entity set does not allow (400 `NOT_SUPPORTED`, as a
 * Moost server answers it: the set is not insertable, updatable or deletable, or its draft steps
 * cannot carry the write, as on OData v2), a change or remove of an `@db.table.appendOnly` table
 * (400 `INSERT_ONLY`), a payload the metadata's type rejects (`ClientValidationError`), a `$cas`
 * that is not the set's version token (400 `INVALID_QUERY`), and what OData cannot express (400): array operators other than
 * `$replace`, field operators, related entities in an update or replace, `onConflict: "ignore"`.
 *
 * Every call is made with a session (`call.session`, else the session the service was created
 * with, else one per service), so the CSRF token is fetched once. Without a browser, a service
 * whose `headers` is a function gets none of its own: its calls may act for several users.
 *
 * Batching: the read and write methods take `batch` in their options
 * ({@link ODataClientCallOptions}). Absent, the call is
 * auto-batched with the calls of the same pass where the service's engine auto-batches (the
 * factory's live registrations do); `false` sends it alone; a batch or changeset of the factory's
 * `createBatch()` queues its request there (see `ODataClientBatch`). A call answers the same
 * either way.
 *
 * On an entity set with optimistic concurrency every row read carries its ETag as the version
 * token (`__etag`, `versionColumn` of the meta). An update or replace that carries it (the row as
 * read, or `$cas`) sends it as `If-Match`, and a write that matches nothing is answered as moost-db
 * answers it: a change made since the read is a `VersionMismatchError` with the entity's current
 * token (`currentVersion`), a missing entity a 404; a row of an array counts `{ 0, 0 }`. Without
 * it, an update, replace or remove is last-write-wins: the client reads the entity's current ETag
 * right before the write and sends that, which only satisfies the service's If-Match requirement
 * (it would answer `428` otherwise); a change in between has the ETag read and the write sent
 * again, three attempts in all, then a `ClientError` 503 `SERIALIZATION_FAILURE`. An array write
 * is not a transaction: when a row fails, the rows before it stay written (and, for an insert,
 * the rows after it).
 */
export interface ODataClient<
  T extends AtscriptClientShape = AtscriptClientShape,
  W extends AtscriptClientShape = WriteOf<T>,
> extends ClientLike<T, W, ODataClientCallOptions> {
  readonly service: ODataService;
  readonly entitySet: string;
  readonly type: TAtscriptAnnotatedType;
  /** The URL atscript-ui knows the entity set by. */
  readonly url: string;
}

export interface ODataClientConstructor {
  new <
    T extends AtscriptClientShape = AtscriptClientShape,
    W extends AtscriptClientShape = WriteOf<T>,
  >(
    options: ODataClientOptions,
  ): ODataClient<T, W>;
  readonly prototype: ODataClient;
}

export const ODataClient: ODataClientConstructor =
  ODataEntityClient as unknown as ODataClientConstructor;
