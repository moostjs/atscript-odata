import type { ServiceModel } from "../edm/model";
import type { ParseWarning } from "../edm/parse";
import type {
  AggregateSpec,
  ODataDialectName,
  ODataMessage,
  ProtocolContext,
  ReadSpec,
} from "../protocol";
import type { ReadPlan } from "../query";
import type { ODataSendInit, ODataTransport, ODataTransportOptions } from "../transport";
import type { OperationResult, OperationSpec, WriteRequestOptions, WriteResult } from "../write";

/** How many pages one `read` follows before it gives up, unless `maxPages` says otherwise. */
export const DEFAULT_MAX_PAGES = 100;

/**
 * The options the service creates its transport from: everything the transport takes, as
 * documented at {@link ODataTransportOptions}, except the OData version, which comes from the
 * service model.
 */
export type ODataServiceTransportOptions = Omit<
  ODataTransportOptions,
  "version" | "dialect" | "batch"
> & {
  /**
   * Wire dialect preset. Default: the one the service model fits (`dialectFor(model)`): `sap` for
   * a document an SAP Gateway or RAP service produced (`ServiceModel.vendor`), `standard` for
   * every other service. A model built before `vendor` existed, or by other means, reads as
   * non-SAP: name the preset.
   */
  dialect?: ODataDialectName;
  /**
   * `$batch` settings. `maxParts` is the transport's (see {@link ODataTransportOptions.batch}).
   *
   * `auto: true` turns on auto-batching, the browser client factory's default: the calls made in
   * one synchronous pass with the same session and headers are collected until the next
   * macrotask (`setTimeout(0)`) and sent as one `$batch`, each read a part of its own and each
   * write (an action included) a changeset of its own, in call order. A pass with one call sends
   * it alone, as without the option. Each call settles as it would alone; its follow-ups (its
   * paging links, the `/$count` of a read answered without its count) go out after the
   * batch, as in {@link ODataService.batch}. A call with `batch: false` is never collected.
   *
   * Off where the service model's container says `Capabilities.BatchSupported` is false, and from
   * the first `$batch` the service answers `404`, `405` or `501` (it has no batch endpoint): the
   * calls of that batch are sent again one by one, and later calls are not collected for ten
   * minutes, after which a `$batch` is tried again. A `$batch`
   * refused as a whole otherwise (a malformed body, a login page) rejects every call in it.
   *
   * For a browser, where every call acts for one user. Not for a server acting for several end
   * users: a `$batch` goes out after the calls were made, so a `headers` function is called
   * outside the call that needed it.
   *
   * `false`: the engine makes no `$batch` of its own, as on a service without one: no
   * auto-batching, and the calls sent together ({@link sendEach}: an array insert, an operation
   * on several rows) go one after the other; an operation on several rows applied all or none
   * (grouping `changeSet`) is refused (`CHANGESET_WITHOUT_BATCH`). A batch the caller makes
   * ({@link ODataService.batch}) still goes out as one. Its value-help services take it too.
   */
  batch?: false | { maxParts?: number; auto?: boolean };
};

/** What a service is given besides its model and its transport. */
export interface ODataServiceSettings {
  /**
   * The most pages one call reads while following server-driven paging links: its first page, the
   * further ones of its rows, and those of its expansions (one per link, also where several go out
   * as one `$batch`). A call that would need more fails with `ODataServiceError` `PAGE_LIMIT`
   * instead of going on. Default {@link DEFAULT_MAX_PAGES}.
   */
  maxPages?: number;
  /** Defaults for building write and operation requests; a call may override single options. */
  write?: WriteRequestOptions;
  /**
   * `false`: an entity set is searchable only where the metadata says so
   * (a `Capabilities.SearchRestrictions` record whose `Searchable` is not false, v2
   * `sap:searchable="true"`), not by the
   * OData v4 default, which takes every set without `SearchRestrictions` as searchable. For a v4
   * service that refuses `$search` (Northwind, other WCF and Web API services) and declares
   * nothing: its sets then have no search, which `/meta` tells atscript-ui (no search box), and a
   * search is refused before any request. Its value-help services take it too. On v2, whose sets
   * are searchable only by `sap:searchable`, it changes nothing.
   */
  search?: false;
  /**
   * What a write to a draft-enabled set does when the service refuses its Edit (or a root's
   * delete) because an own draft of the row exists (`DraftAdministrativeData/DraftIsCreatedByMe`).
   * Another user's draft is always a conflict (`ODataWriteError` `DRAFT_LOCKED`, the service's
   * message) and never touched.
   *
   * - `discard` (default): the own draft is discarded, whatever its age, and the request sent
   *   again, once: the save goes through with what was sent. In the browser that drops the
   *   unsaved changes of a draft the person left open in an SAP Fiori app.
   * - `report`: a conflict, "You have an unsaved draft of this record in another app.", for an
   *   app that keeps such work instead.
   */
  draftLeftovers?: "discard" | "report";
  /**
   * Where the engine logs what it does not fail a call for: a draft it could not discard after a
   * failed draft write (the service removes it later). Default `console.warn`. A Moost server's
   * live space passes its logger's.
   */
  warn?: (message: string) => void;
}

export type ODataServiceOptions = ODataServiceSettings &
  ODataServiceTransportOptions & {
    /** The service model, parsed from `$metadata` at build time or by the host. */
    model: ServiceModel;
  };

export type ODataConnectOptions = ODataServiceSettings &
  ODataServiceTransportOptions & {
    /** Receives everything the `$metadata` parser tolerated instead of failing on. */
    onWarning?: (warning: ParseWarning) => void;
    /**
     * The language to read the metadata documents in (`$metadata` and the value-help documents),
     * sent as `sap-language` and `Accept-Language` with those reads only. Absent: none is asked
     * for, and the service picks one.
     */
    language?: string;
  };

/** Per-call options: what the transport takes for one call, plus how it is sent. */
export interface ODataCallInit extends ODataSendInit {
  /**
   * `false`: the call is never auto-batched, it goes out alone (see `batch.auto` of
   * {@link ODataServiceTransportOptions}). Without auto-batching it changes nothing.
   */
  batch?: false;
  /** Page limit of this call, in place of the service's `maxPages`. */
  maxPages?: number;
}

/** Per-call options of a create, update, replace or delete. */
export interface ODataWriteInit extends ODataSendInit {
  /**
   * `false`: the call is never auto-batched, it goes out alone (see `batch.auto` of
   * {@link ODataServiceTransportOptions}). Without auto-batching it changes nothing.
   */
  batch?: false;
  /** Overrides single write options of the service for this call. */
  write?: WriteRequestOptions;
  /**
   * Update, replace, delete: the ETag the entity had when it was read, sent as `If-Match`; `*`
   * to overwrite whatever is there. Without it no `If-Match` is sent. Ignored by a create.
   */
  etag?: string;
}

/** Per-call options of an operation call. */
export interface ODataOperationInit extends ODataSendInit {
  /**
   * `false`: the call is never auto-batched, it goes out alone (see `batch.auto` of
   * {@link ODataServiceTransportOptions}). Without auto-batching it changes nothing.
   */
  batch?: false;
  /** Overrides single write options of the service for this call. */
  write?: WriteRequestOptions;
  /** The entity (with `key`) or entity set the operation is called on; see `OperationSpec.bound`. */
  bound?: OperationSpec["bound"];
  /** The ETag of the entity the operation is called on, sent as `If-Match`. */
  etag?: string;
}

/** What a create, update or replace answers. */
export interface ODataWriteResult extends WriteResult {
  /**
   * Payload members that were not sent because they may not be written (computed, immutable on
   * an update or replace, update-only on a create). Absent when everything was sent.
   */
  dropped?: string[];
  /**
   * An update or replace sent no request: every member of the payload was dropped, so there was
   * nothing to write. The service was not asked, which also means the ETag was not checked.
   */
  skipped?: true;
  /**
   * The service answered an update or replace sent without an ETag with `201`: there was no such
   * entity, and the service created one from the payload (an upsert, which OData v4 allows and
   * SAP CAP does by default for a replace).
   */
  created?: true;
}

/** What a delete answers. */
export interface ODataRemoveResult {
  /** Messages the service attached to the answer (`sap-message` / `sap-messages`). */
  messages?: ODataMessage[];
}

export interface ODataReadResult {
  /** Decoded entities: Atscript-side values, no protocol control information. */
  rows: Record<string, unknown>[];
  /**
   * Total number of matching entities: the one the service reported with the first page; when
   * the spec asked for it (`count`) and none came, the `/$count`.
   */
  count?: number;
  /** ETag per row, in row order. Absent when no entity carried one. */
  etags?: (string | undefined)[];
  /**
   * Inline counts of expanded to-many navigations per row, in row order, keyed by navigation
   * path from the row with `.` between segments (`Orders`, `Customer.Orders`). Absent when no row
   * has any. Counts below a to-many expansion are not reported.
   */
  expandCounts?: (Record<string, number> | undefined)[];
}

/** What a grouped read answers. */
export interface ODataAggregateResult {
  /** One row per group: the grouped properties and each aggregate under its alias, decoded. */
  rows: Record<string, unknown>[];
  /** The number of groups, when the spec asked for it (`count`). */
  count?: number;
}

export interface ODataEntityResult {
  row: Record<string, unknown>;
  /** The entity's ETag, from the payload or else from the `ETag` response header. */
  etag?: string;
  /** Inline counts of expanded to-many navigations, as in {@link ODataReadResult.expandCounts}. */
  expandCounts?: Record<string, number>;
}

/**
 * One OData service: its model, and reads that go out as OData requests and come back as decoded
 * rows. Holds no state of its own; sessions and tokens live where the transport keeps them.
 *
 * `ODataQueryError` (the read cannot be expressed or the model refuses it) and `ODataError` (the
 * HTTP exchange failed) reach the caller as the layers below throw them.
 */
export interface ODataService {
  readonly model: ServiceModel;
  readonly context: ProtocolContext;
  readonly transport: ODataTransport;

  /**
   * Reads a collection, whole. Server-driven paging links are followed until `spec.top` rows are
   * collected or the service has no more. With `spec.count`, `count` is the one the first page
   * reports; a service that answers without one is asked through `/$count` (the read's filter and
   * search term), after the pages. A filter
   * that can never match answers empty without a call. A spec with a `key` answers with that
   * entity as the only row, or with none when it does not exist.
   *
   * An expansion the service sends only a first page of (v4 `Nav@odata.nextLink`, v2
   * `Nav.__next`) is read to its end too, at every depth, up to the expansion's own `top`. The
   * links of several rows go out as one `$batch` where the service takes it.
   *
   * An expansion whose filter can never match (an empty `$in`, a scope with no values) is left
   * out of the request, and every entity has it empty: `[]` to many, `null` to one, as
   * atscript-db answers such a relation.
   *
   * A filter on a to-many expansion goes into it; OData v2 has no form for one, and refuses the
   * read (`ODataQueryError` `UNSUPPORTED_ON_V2`). A filter on a to-one expansion is never sent in
   * it, as a service may ignore it there: once the rows are read, the related entity set is asked
   * which of the related rows match, with the options of this call, and the others are `null`. That
   * is one round trip more, for a read whose rows hold such a relation. A related set that cannot
   * be read directly, or not be filtered by its key, refuses the read before any call.
   *
   * The result is never cut short: a read that needs more than `maxPages` pages (of the call, else
   * of the service), those of its expansions included, fails with `ODataServiceError` `PAGE_LIMIT`, and the rows read so far are
   * dropped.
   */
  read(spec: ReadSpec, init?: ODataCallInit): Promise<ODataReadResult>;

  /**
   * Reads one entity by key. Resolves with `undefined` when the service answers `404`. Its
   * expansions are read as {@link read} reads them.
   */
  readOne(
    spec: ReadSpec & { key: Record<string, unknown> },
    init?: ODataCallInit,
  ): Promise<ODataEntityResult | undefined>;

  /**
   * The number of entities matching `filter` and `search`, asked through `/$count`. A filter that
   * can never match answers `0` without a call.
   */
  count(spec: ReadSpec, init?: ODataCallInit): Promise<number>;

  /**
   * A grouped read, as OData v4 `$apply` (see `planAggregate`): the rows matching the filter
   * grouped, one row per group with the grouped properties and every aggregate under the spec's
   * alias. Server-driven paging links are followed as for {@link read}; `count` is the number of
   * groups the service reports. A filter that can never match answers without a call: no group,
   * or for an ungrouped read its one row of zero counts and `null`s; so does a `having` that can
   * never match, with no row.
   *
   * @throws ODataQueryError `UNSUPPORTED_AGGREGATE` before any call when the entity set cannot be
   * aggregated that way (OData v2, no `Aggregation.ApplySupported`, a function or property the
   * service does not aggregate); `NOT_COUNTABLE` when `count` was asked for and the service
   * answered without it.
   */
  aggregate(spec: AggregateSpec, init?: ODataCallInit): Promise<ODataAggregateResult>;

  /**
   * What `read` and `readOne` would execute for the spec: the request and what its answer
   * holds. Sends nothing.
   *
   * @throws ODataQueryError as the read would; also `MATCHES_NOTHING` for a filter of the read
   * itself that can never match, which the reads answer with an empty result: there is no request
   * then. An expansion that can never match is left out of the request, as the reads leave it, and
   * so is the filter on a to-one expansion, which the plan lists as `related`.
   */
  plan(spec: ReadSpec): ReadPlan;

  /**
   * The URL of the first request of that read, as the transport would call it (static query
   * options included).
   *
   * @throws ODataQueryError as {@link plan}.
   */
  url(spec: ReadSpec): string;

  /**
   * Creates an entity: `POST` to the entity set. Navigation members of `data` are created with it (deep insert). Resolves with the entity as
   * the service returned it, its ETag and its key; when the service answers without content,
   * with the key read from the `OData-EntityId` or `Location` header.
   *
   * Sessions and credentials are the transport's business. An SAP service binds the CSRF token a
   * write needs to a session cookie, and outside a browser cookies are kept only in a session the
   * host supplies: in Node, pass `init.session` (or create the service with a `session`), one per
   * end user.
   *
   * @throws ODataWriteError before any call when the model refuses the write or the payload does
   * not fit; ODataError when the service refuses it.
   */
  create(
    entitySet: string,
    data: Record<string, unknown>,
    init?: Omit<ODataWriteInit, "etag">,
  ): Promise<ODataWriteResult>;

  /**
   * Changes the properties in `patch` and no others: `MERGE` on v2, `PATCH` on v4. Resolves with
   * the new ETag when the service sends one, and with the entity only on v4 when asked for
   * (`write.returnEntity`); an OData v2 service never returns it.
   *
   * `init.etag` is sent as `If-Match`. Without it nothing is sent, also when the entity set
   * declares optimistic concurrency; the service's refusal is then recognised by
   * `writeFailureOf` (`etag-required`, or `changed` for a stale ETag).
   *
   * When `patch` has members and every one of them is dropped as read-only, no request is sent:
   * the result is `{ dropped, skipped: true }`. An empty `patch` is sent as it is.
   *
   * In Node a write needs an explicit session, as for {@link create}.
   *
   * @throws ODataWriteError before any call; ODataError when the service refuses the write.
   */
  update(
    entitySet: string,
    key: Record<string, unknown>,
    patch: Record<string, unknown>,
    init?: ODataWriteInit,
  ): Promise<ODataWriteResult>;

  /**
   * Replaces the entity with `data` (`PUT`): what `data` leaves out goes back to its default.
   * Otherwise as {@link update}, the skipped request included; in Node it needs an explicit
   * session too.
   */
  replace(
    entitySet: string,
    key: Record<string, unknown>,
    data: Record<string, unknown>,
    init?: ODataWriteInit,
  ): Promise<ODataWriteResult>;

  /**
   * Deletes one entity. `init.etag` is sent as `If-Match`. Resolves with the messages the
   * service attached to its answer, if any. An entity that is already gone is an error of the
   * service (`writeFailureOf` answers `not-found`), not a success.
   *
   * In Node a write needs an explicit session, as for {@link create}.
   *
   * @throws ODataWriteError before any call; ODataError when the service refuses the delete.
   */
  remove(
    entitySet: string,
    key: Record<string, unknown>,
    init?: ODataWriteInit,
  ): Promise<ODataRemoveResult>;

  /**
   * Calls a function or an action: a v2 function import, a v4 function or action, unbound or
   * with `init.bound` on an entity or an entity set. `operation` is the name it is exposed under,
   * its local name or its qualified name. Resolves with the returned value decoded by the
   * declared return type; `value` is `undefined` when the operation returns nothing. A collection
   * the service answers in pages is read to its end, within the service's `maxPages`.
   *
   * A call that is not a `GET` is a write: in Node it needs an explicit session, as for
   * {@link create}.
   *
   * @throws ODataWriteError before any call when the call does not single out an operation or
   * does not fit its parameters; ODataError when the service refuses it.
   */
  call(
    operation: string,
    parameters?: Record<string, unknown>,
    init?: ODataOperationInit,
  ): Promise<OperationResult>;

  /**
   * The engine of a value-help service of this one (`model.valueHelpServices`, the
   * `Common.ValueListReferences` documents `mergeValueHelps` added): created on first use with
   * this service's options (fetch, headers, credentials, session, static query, dialect, read
   * settings), its model, and its root resolved against this service's root. Every call answers
   * the same engine. `undefined` when the model has no value-help service of that key.
   */
  valueHelpService(key: string): ODataService | undefined;

  /**
   * A new, empty batch of this service: calls queued in it go out as one OData `$batch` when it
   * is sent (see {@link ODataBatch}). It is sent as it is, whatever `batch.auto` and the
   * service's `Capabilities.BatchSupported` say.
   */
  batch(): ODataBatch;
}

/**
 * The options of a read queued in a batch: those that shape its request. The session, the
 * headers and the credentials are those of {@link ODataBatch.send}, since one `$batch` is one
 * HTTP request: a queued call whose `init` carries a `session` or `headers` throws a
 * `TypeError`.
 */
export type ODataBatchCallInit = Omit<ODataCallInit, "session" | "headers" | "batch">;

/** The options of a create, update, replace or delete queued in a batch; see {@link ODataBatchCallInit}. */
export type ODataBatchWriteInit = Omit<ODataWriteInit, "session" | "headers" | "batch">;

/** The options of an operation call queued in a batch; see {@link ODataBatchCallInit}. */
export type ODataBatchOperationInit = Omit<ODataOperationInit, "session" | "headers" | "batch">;

/**
 * The writes of one changeset of an {@link ODataBatch}: the service applies them all or none. A
 * failed changeset rejects every call in it with the one error the service answered, with
 * `changeset` set (`ODataError.changeset`).
 *
 * A write to a draft-enabled set is not part of the all-or-none: its draft steps depend on each
 * other's answers, so it runs alone once the batch has been answered, after the draft writes
 * queued before it.
 *
 * Each method takes what the method of the same name of {@link ODataService} takes, but for the
 * session and the headers, and returns the same promise: it settles once the batch is sent, as
 * the call alone would, with its result or its error. A function (an operation called with
 * `GET`) is a read, which a changeset cannot hold: it rejects with `ODataWriteError`
 * `UNSUPPORTED_IN_CHANGESET` and is not sent.
 */
export interface ODataChangeset {
  create(
    entitySet: string,
    data: Record<string, unknown>,
    init?: Omit<ODataBatchWriteInit, "etag">,
  ): Promise<ODataWriteResult>;
  update(
    entitySet: string,
    key: Record<string, unknown>,
    patch: Record<string, unknown>,
    init?: ODataBatchWriteInit,
  ): Promise<ODataWriteResult>;
  replace(
    entitySet: string,
    key: Record<string, unknown>,
    data: Record<string, unknown>,
    init?: ODataBatchWriteInit,
  ): Promise<ODataWriteResult>;
  remove(
    entitySet: string,
    key: Record<string, unknown>,
    init?: ODataBatchWriteInit,
  ): Promise<ODataRemoveResult>;
  call(
    operation: string,
    parameters?: Record<string, unknown>,
    init?: ODataBatchOperationInit,
  ): Promise<OperationResult>;
}

/**
 * Calls of one service queued to go out as one OData `$batch` (`transport.sendBatch`).
 *
 * - Each method takes what the method of the same name of {@link ODataService} takes, but for
 *   the session and the headers, and returns the same promise: it settles once the batch is
 *   sent, as the call alone would, with its result or its error (a `404` part of `readOne` is
 *   `undefined`, a `412` is `changed` to `writeFailureOf`). A call that needs no request (a
 *   filter that can never match, an update with nothing left to write) or that the engine refuses
 *   before any call settles without joining the batch.
 * - Reads and functions are parts of their own. A write, or an action, queued on the batch
 *   itself gets a changeset of its own, so its failure rolls nothing else back; writes queued on
 *   one {@link changeset} share it. The parts go out in the order the calls (and the changesets)
 *   were made.
 * - A call's follow-up requests (its paging links, the `/$count` of a `read` answered without its
 *   count) go out after the batch, with the session and headers of `send`.
 * - A call whose `signal` aborts before the batch goes out is left out of it, and rejects as
 *   `aborted`; in a {@link changeset} the whole changeset is left out with it, every call in it
 *   rejects so, and so does a call queued on it later. After the batch has gone out only the
 *   call's promise rejects, and the service still runs its part.
 * - A `$batch` that fails as a whole rejects every call in it with its error, which is never
 *   "not found": a `404` of a service without a batch endpoint (`hint: "batch-unsupported"`)
 *   rejects a `readOne` too, and `writeFailureOf` answers nothing for it.
 */
export interface ODataBatch extends ODataChangeset {
  read(spec: ReadSpec, init?: ODataBatchCallInit): Promise<ODataReadResult>;
  readOne(
    spec: ReadSpec & { key: Record<string, unknown> },
    init?: ODataBatchCallInit,
  ): Promise<ODataEntityResult | undefined>;
  count(spec: ReadSpec, init?: ODataBatchCallInit): Promise<number>;
  aggregate(spec: AggregateSpec, init?: ODataBatchCallInit): Promise<ODataAggregateResult>;

  /** A new changeset of the batch, at this place in its order. */
  changeset(): ODataChangeset;

  /**
   * Keeps the batch from going out until the returned function is called: `send` waits for every
   * open hold, so a call that still awaits something (a connection, a pre-read) joins the batch
   * when it is made before its release.
   */
  hold(): () => void;

  /**
   * Sends the queued calls as one `$batch` (several when they hold more than `batch.maxParts`
   * requests), once every hold is released; nothing when no call reached it. `init` is that of
   * the `$batch` request: the session, the credentials (`headers`) and the signal. A signal that
   * aborts while a hold is open sends nothing: every call rejects as `aborted`.
   *
   * Resolves, once every call has settled (follow-ups included), with each call's outcome in the
   * order the calls were made. It does not reject for a call: a `$batch` that fails as a whole
   * rejects every call in it with its error.
   *
   * @throws Error when the batch has been sent already; so do its methods, `changeset` and
   * `hold` once it has gone out.
   */
  send(init?: ODataSendInit): Promise<PromiseSettledResult<unknown>[]>;
}
