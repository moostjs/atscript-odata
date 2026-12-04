import { decodeEntity, readCollection, readCount, readEntity, type DecodedEntity } from "../codec";
import { structuredMembers } from "../codec/types";
import { dialectFor, resolveDialect } from "../dialect";
import { draftWrites, type DraftSend } from "../draft";
import type { NavigationModel, ServiceModel } from "../edm/model";
import { parseMetadata } from "../edm/parse";
import {
  mergeValueHelps,
  valueHelpReferences,
  valueHelpTarget,
  type ValueHelpDocument,
} from "../edm/value-help";
import type {
  AggregateSpec,
  ExpandSpec,
  ODataRequest,
  ODataResponse,
  ProtocolContext,
  ReadSpec,
} from "../protocol";
import {
  buildCountRequest,
  emptyAggregateRow,
  ODataQueryError,
  planAggregate,
  planRead,
  readAggregateRow,
  type ReadPlan,
  type ReadRequestOptions,
} from "../query";
import { onlyV4 } from "../query/errors";
import {
  createTransport,
  isODataError,
  type ODataSendInit,
  type ODataTransport,
} from "../transport";
import { resolveServiceRoot } from "../transport/url";
import {
  planCreate,
  planDelete,
  planOperation,
  planReplace,
  planUpdate,
  readOperationResponse,
  readWriteResponse,
  type OperationResult,
  type WritePlan,
  type WriteRequestOptions,
  writeFailureOf,
} from "../write";
import { own } from "../edm/names";
import {
  autoBatched,
  batchLongReads,
  batchSupported,
  createBatch,
  outsideBatch,
  sendRead,
  turnBatchOff,
} from "./batch";
import { ODataServiceError } from "./errors";
import { pagingLinkPath } from "./paging";
import {
  DEFAULT_MAX_PAGES,
  type ODataAggregateResult,
  type ODataCallInit,
  type ODataConnectOptions,
  type ODataEntityResult,
  type ODataOperationInit,
  type ODataReadResult,
  type ODataRemoveResult,
  type ODataService,
  type ODataServiceOptions,
  type ODataWriteInit,
  type ODataWriteResult,
} from "./types";

/**
 * The filter of the read itself can never match: the read answers empty without a call. A
 * statically false filter of an expansion is raised with the same code and names its path (see
 * {@link EmptyExpansion}).
 */
function matchesNothing(error: unknown): boolean {
  return (
    error instanceof ODataQueryError && error.code === "MATCHES_NOTHING" && error.path === undefined
  );
}

/**
 * An expansion left out of a read because its filter can never match (an empty `$in`, a scope
 * with no values): every entity gets it empty, as atscript-db answers such a relation.
 */
interface EmptyExpansion {
  /** The navigation names from the entity set read. */
  path: string[];
  collection: boolean;
}

/** `spec` without the expansion at `path`, at whatever depth; `undefined` when it has none. */
function withoutExpansion<S extends { expand?: ExpandSpec[] }>(
  spec: S,
  path: readonly string[],
): S | undefined {
  const [name, ...rest] = path;
  const expand = spec.expand ?? [];
  const index = expand.findIndex((expansion) => expansion.navigation === name);
  if (index < 0) return undefined;
  let left: ExpandSpec[];
  if (rest.length === 0) {
    left = expand.filter((_, i) => i !== index);
  } else {
    const nested = withoutExpansion(expand[index]!, rest);
    if (!nested) return undefined;
    left = expand.map((expansion, i) => (i === index ? nested : expansion));
  }
  const { expand: _expand, ...copy } = spec;
  return (left.length > 0 ? { ...copy, expand: left } : copy) as S;
}

/** Whether the navigation at the end of `path` (from `entitySet`) is to many. */
function toMany(model: ServiceModel, entitySet: string, path: readonly string[]): boolean {
  let type: string | undefined = model.entitySets[entitySet]?.entityType;
  let collection = false;
  for (const name of path) {
    const navigation: NavigationModel | undefined =
      type === undefined ? undefined : structuredMembers(type, "entity", model)?.navigations[name];
    collection = navigation?.collection === true;
    type = navigation?.target;
  }
  return collection;
}

/** Puts `[]` or `null` under the expansion left out, at its depth of every row. */
function answerEmpty(rows: unknown[], path: readonly string[], collection: boolean): void {
  const [name, ...rest] = path;
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    const entity = row as Record<string, unknown>;
    if (rest.length === 0) {
      entity[name!] = collection ? [] : null;
    } else {
      const value = entity[name!];
      answerEmpty(Array.isArray(value) ? value : [value], rest, collection);
    }
  }
}

function withEmpty(entities: DecodedEntity[], empty: readonly EmptyExpansion[]): DecodedEntity[] {
  const rows = entities.map((entity) => entity.data);
  for (const { path, collection } of empty) answerEmpty(rows, path, collection);
  return entities;
}

function toResult(entities: DecodedEntity[], count: number | undefined): ODataReadResult {
  const result: ODataReadResult = { rows: entities.map((entity) => entity.data) };
  if (count !== undefined) result.count = count;
  if (entities.some((entity) => entity.etag !== undefined)) {
    result.etags = entities.map((entity) => entity.etag);
  }
  if (entities.some((entity) => entity.counts !== undefined)) {
    result.expandCounts = entities.map((entity) => entity.counts);
  }
  return result;
}

/** The parts of a call's options: for the query layer, for the paging loop, for the transport. */
function split(init: ODataCallInit): {
  read: ReadRequestOptions | undefined;
  limit: number | undefined;
  send: ODataSendInit;
} {
  const { read, maxPages: limit, ...send } = init;
  return { read, limit, send };
}

/**
 * The transport of a service, created for the model. Without a model (before `$metadata` is
 * read) the transport has no version, and its dialect is of no consequence: a `$metadata` call
 * depends on neither.
 */
function transportOf(
  options: ODataServiceOptions | ODataConnectOptions,
  model?: ServiceModel,
): ODataTransport {
  const dialect = model ? dialectFor(model, options.dialect) : resolveDialect(options.dialect);
  return createTransport({
    ...options,
    batch: options.batch || undefined,
    version: model?.version,
    dialect,
  });
}

/** `model` with search only on the entity sets whose metadata declares it (`search: false`). */
function declaredSearchOnly(model: ServiceModel): ServiceModel {
  const entitySets: ServiceModel["entitySets"] = {};
  for (const [name, set] of Object.entries(model.entitySets)) {
    const { capabilities } = set;
    entitySets[name] =
      capabilities.searchable && !capabilities.searchDeclared
        ? { ...set, capabilities: { ...capabilities, searchable: false } }
        : set;
  }
  return { ...model, entitySets };
}

/**
 * Creates the service engine from a service model that is already at hand (generated at build
 * time, or parsed by the host). With `search: false` its model (`service.model`) has search only
 * where the metadata declares it.
 */
export function createODataService(options: ODataServiceOptions): ODataService {
  const model = options.search === false ? declaredSearchOnly(options.model) : options.model;
  const transport = transportOf(options, model);
  const context: ProtocolContext = { version: model.version, dialect: transport.dialect };
  const { root } = transport;
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;

  const readOptions = (overrides: ReadRequestOptions | undefined): ReadRequestOptions => ({
    ...options.read,
    ...overrides,
  });

  async function readSingle(
    request: ODataRequest,
    entityType: string,
    init: ODataSendInit,
  ): Promise<DecodedEntity | undefined> {
    let response: ODataResponse;
    try {
      response = await sendRead(transport, request, init);
    } catch (error) {
      // A missing entity; not a `$batch` the service has no endpoint for (`writeFailureOf`).
      if (isODataError(error) && error.status === 404 && writeFailureOf(error) === "not-found") {
        return undefined;
      }
      throw error;
    }
    const wire = readEntity(response.body, context);
    if (!wire) return undefined;
    const decoded = decodeEntity(wire, entityType, model, context);
    const header = response.headers.etag;
    if (decoded.etag === undefined && header) decoded.etag = header;
    return decoded;
  }

  /**
   * Plans a read. An expansion whose filter can never match is left out of the request, which is
   * planned again, and listed: the read answers it empty. On v2, whose expansions take no filter,
   * it is refused like any filtered expansion (`UNSUPPORTED_ON_V2`).
   */
  function planExpanding(
    spec: ReadSpec,
    overrides: ReadRequestOptions | undefined,
  ): { plan: ReadPlan; empty: EmptyExpansion[] } {
    const empty: EmptyExpansion[] = [];
    for (let current = spec; ; ) {
      try {
        return { plan: planRead(current, model, context, readOptions(overrides)), empty };
      } catch (error) {
        const path =
          error instanceof ODataQueryError && error.code === "MATCHES_NOTHING"
            ? error.path
            : undefined;
        if (path === undefined) throw error;
        if (context.version === "v2") throw onlyV4(path, "a filter on an expansion");
        const names = path.split(".");
        const left = withoutExpansion(current, names);
        if (!left) throw error;
        empty.push({ path: names, collection: toMany(model, spec.entitySet, names) });
        current = left;
      }
    }
  }

  async function read(spec: ReadSpec, init: ODataCallInit = {}): Promise<ODataReadResult> {
    const { read: overrides, limit = maxPages, send } = split(init);
    let planned: { plan: ReadPlan; empty: EmptyExpansion[] };
    try {
      planned = planExpanding(spec, overrides);
    } catch (error) {
      if (!matchesNothing(error)) throw error;
      return toResult([], spec.count ? 0 : undefined);
    }
    const { plan, empty } = planned;
    const { entityType, single } = plan.target;
    if (single) {
      const entity = await readSingle(plan.request, entityType, send);
      const entities = entity ? [entity] : [];
      return toResult(withEmpty(entities, empty), spec.count ? entities.length : undefined);
    }

    const { items, count: reported } = await collect(plan.request, spec, limit, send, (item) =>
      decodeEntity(item, entityType, model, context),
    );
    // A service that answers the inline count without one is asked through `/$count`.
    const total = reported ?? (spec.count ? await countOf(spec, init) : undefined);
    return toResult(withEmpty(items, empty), total);
  }

  /**
   * The items of a collection request, the server-driven paging links followed until `top` items
   * are collected or the service has no more; `count` is the one the first page reports.
   *
   * A first page with more than `top` items comes from a service that ignored `$top` (Gateway on
   * a set it does not page, `sap:pageable="false"`). Such a service ignores `$skip` as well, as
   * Gateway and SADL handle the two together: the first `skip` items are dropped before `top` are
   * kept, so page 2 of a table is not page 1 again.
   */
  async function collect<T>(
    first: ODataRequest,
    { top, skip }: { top?: number; skip?: number },
    limit: number,
    send: ODataSendInit,
    decode: (item: Record<string, unknown>) => T,
  ): Promise<{ items: T[]; count?: number }> {
    const items: T[] = [];
    let count: number | undefined;
    let request = first;
    for (let page = 1; ; page++) {
      const response = await sendRead(transport, request, send);
      const payload = readCollection(response.body, context);
      if (page === 1) count = payload.count;
      const ignored = page === 1 && top !== undefined && !!skip && payload.items.length > top;
      for (const item of ignored ? payload.items.slice(skip) : payload.items) {
        if (top !== undefined && items.length >= top) break;
        items.push(decode(item));
      }

      const link = payload.nextLink;
      if (link === undefined || (top !== undefined && items.length >= top)) break;
      if (page >= limit) {
        throw new ODataServiceError(
          "PAGE_LIMIT",
          `Reading "${first.path}" took ${page} pages (${items.length} rows) and the service has more. ` +
            'Ask for fewer rows with "top", or raise "maxPages".',
          { link },
        );
      }
      const path = pagingLinkPath(link, root);
      if (request.query === undefined && path === request.path) {
        throw new ODataServiceError(
          "PAGING_LINK",
          `The paging link "${link}" leads back to the page it came with`,
          { link },
        );
      }
      request = { method: "GET", path };
    }
    return count === undefined ? { items } : { items, count };
  }

  async function aggregate(
    spec: AggregateSpec,
    init: ODataCallInit = {},
  ): Promise<ODataAggregateResult> {
    const { limit = maxPages, send } = split(init);
    const plan = planAggregate(spec, model, context);
    if (!plan.request) {
      // Nothing to ask: an ungrouped read over no row is still its one row; no group is none.
      const all =
        plan.empty === "rows" && plan.groupBy.length === 0 ? [emptyAggregateRow(plan)] : [];
      const skip = spec.skip ?? 0;
      const rows = all.slice(skip, spec.top === undefined ? undefined : skip + spec.top);
      return spec.count ? { rows, count: all.length } : { rows };
    }
    const { items, count } = await collect(plan.request, spec, limit, send, (item) =>
      readAggregateRow(item, plan, model, context),
    );
    if (!spec.count) return { rows: items };
    if (count === undefined) {
      throw new ODataQueryError(
        "NOT_COUNTABLE",
        `${plan.target.entitySet} answered a grouped read without the number of groups`,
      );
    }
    return { rows: items, count };
  }

  async function readOne(
    spec: ReadSpec & { key: Record<string, unknown> },
    init: ODataCallInit = {},
  ): Promise<ODataEntityResult | undefined> {
    const { read, send } = split(init);
    const { plan, empty } = planExpanding(spec, read);
    if (!plan.target.single) {
      throw new ODataQueryError(
        "INVALID_KEY",
        `readOne reads a single entity: "${plan.request.path}" is a collection and needs a key`,
      );
    }
    const entity = await readSingle(plan.request, plan.target.entityType, send);
    if (!entity) return undefined;
    withEmpty([entity], empty);
    const result: ODataEntityResult = { row: entity.data };
    if (entity.etag !== undefined) result.etag = entity.etag;
    if (entity.counts) result.expandCounts = entity.counts;
    return result;
  }

  /** The `/$count` of a read: its filter and search term. */
  function countOf(spec: ReadSpec, init: ODataCallInit): Promise<number> {
    const { entitySet, filter, search } = spec;
    return count(
      {
        entitySet,
        ...(filter === undefined ? {} : { filter }),
        ...(search === undefined ? {} : { search }),
      },
      init,
    );
  }

  async function count(spec: ReadSpec, init: ODataCallInit = {}): Promise<number> {
    const { read, send } = split(init);
    let request: ODataRequest;
    try {
      request = buildCountRequest(spec, model, context, readOptions(read));
    } catch (error) {
      if (matchesNothing(error)) return 0;
      throw error;
    }
    const response = await sendRead(transport, request, send);
    return readCount(response.body, context);
  }

  function planOf(spec: ReadSpec, init?: Pick<ODataCallInit, "read">): ReadPlan {
    return planExpanding(spec, init?.read).plan;
  }

  function url(spec: ReadSpec, init?: Pick<ODataCallInit, "read">): string {
    return transport.url(planOf(spec, init).request);
  }

  const writeOptions = (overrides: WriteRequestOptions | undefined): WriteRequestOptions => ({
    ...options.write,
    ...overrides,
  });

  // Writes to draft-enabled sets: the service's draft steps inside one save, never in a batch.
  const drafts = draftWrites({
    model,
    ctx: context,
    leftovers: options.draftLeftovers,
    ...(options.warn ? { warn: options.warn } : {}),
  });
  const sender =
    (init: ODataSendInit): DraftSend =>
    (request) =>
      transport.send(request, init);

  async function execute(plan: WritePlan, send: ODataSendInit): Promise<ODataWriteResult> {
    if (plan.nothingToSend) return { dropped: plan.dropped, skipped: true };
    const response = await transport.send(plan.request, send);
    const result: ODataWriteResult = readWriteResponse(response, plan.target, model, context);
    if (plan.dropped.length > 0) result.dropped = plan.dropped;
    return result;
  }

  async function create(
    entitySet: string,
    data: Record<string, unknown>,
    init: Omit<ODataWriteInit, "etag"> = {},
  ): Promise<ODataWriteResult> {
    const { write, ...send } = init;
    if (drafts.has(entitySet)) {
      drafts.check(entitySet, "insert");
      return outsideBatch(send, (alone) => drafts.create(entitySet, data, sender(alone)));
    }
    return execute(planCreate({ entitySet, data }, model, context, writeOptions(write)), send);
  }

  async function update(
    entitySet: string,
    key: Record<string, unknown>,
    patch: Record<string, unknown>,
    init: ODataWriteInit = {},
  ): Promise<ODataWriteResult> {
    const { write, etag, ...send } = init;
    if (drafts.has(entitySet)) {
      drafts.check(entitySet, "update");
      return outsideBatch(send, (alone) =>
        drafts.change(entitySet, key, patch, "update", etag, sender(alone)),
      );
    }
    const spec = { entitySet, key, data: patch, etag };
    return execute(planUpdate(spec, model, context, writeOptions(write)), send);
  }

  async function replace(
    entitySet: string,
    key: Record<string, unknown>,
    data: Record<string, unknown>,
    init: ODataWriteInit = {},
  ): Promise<ODataWriteResult> {
    const { write, etag, ...send } = init;
    if (drafts.has(entitySet)) {
      drafts.check(entitySet, "update");
      return outsideBatch(send, (alone) =>
        drafts.change(entitySet, key, data, "replace", etag, sender(alone)),
      );
    }
    const spec = { entitySet, key, data, etag };
    return execute(planReplace(spec, model, context, writeOptions(write)), send);
  }

  async function remove(
    entitySet: string,
    key: Record<string, unknown>,
    init: ODataWriteInit = {},
  ): Promise<ODataRemoveResult> {
    const { write, etag, ...send } = init;
    if (drafts.has(entitySet)) {
      drafts.check(entitySet, "delete");
      return outsideBatch(send, (alone) => drafts.remove(entitySet, key, etag, sender(alone)));
    }
    const spec = { entitySet, key, etag };
    const { request } = planDelete(spec, model, context, writeOptions(write));
    const { messages } = await transport.send(request, send);
    return messages ? { messages } : {};
  }

  async function call(
    operation: string,
    parameters?: Record<string, unknown>,
    init: ODataOperationInit = {},
  ): Promise<OperationResult> {
    // `write` shapes no operation call: it is only kept out of the transport's options.
    const { write: _write, bound, etag, ...send } = init;
    const spec = { operation, parameters, bound, etag };
    const plan = planOperation(spec, model, context);
    const response = await transport.send(plan.request, send);
    return readOperationResponse(response, plan.operation, model, context);
  }

  const valueHelps = new Map<string, ODataService>();
  function valueHelpService(key: string): ODataService | undefined {
    const found = own(model.valueHelpServices, key);
    if (!found) return undefined;
    let service = valueHelps.get(key);
    if (!service) {
      const baseUrl = resolveServiceRoot(root, found.path);
      service = createODataService({ ...options, model: found.model, baseUrl });
      valueHelps.set(key, service);
    }
    return service;
  }

  const engine = { read, readOne, count, aggregate, create, update, replace, remove, call };
  if (options.batch === false) turnBatchOff(transport);
  else if (batchSupported(model)) batchLongReads(transport);
  const auto = options.batch !== false && options.batch?.auto === true && batchSupported(model);
  return {
    model,
    context,
    transport,
    ...(auto ? autoBatched(engine, transport) : engine),
    plan: planOf,
    url,
    valueHelpService,
    batch: () => createBatch(engine, transport),
  };
}

/** A service's `$metadata` and the value-help documents it references, as read from the service. */
export interface ServiceDocuments {
  /** The `$metadata` XML. */
  xml: string;
  /** The model parsed from it, without the value-help documents. */
  model: ServiceModel;
  /**
   * The documents of {@link valueHelpReferences}, by reference: the XML, or why it could not be
   * read; `undefined` for a reference that names no `$metadata` URL.
   */
  documents: Record<string, ValueHelpDocument | undefined>;
}

/**
 * Reads the `$metadata` of the service at `options.baseUrl`, in `options.language` when it names
 * one.
 *
 * @internal The hosts' live connection and {@link readServiceDocuments}.
 */
export function readMetadataDocument(
  options: ODataConnectOptions,
  init?: ODataSendInit,
): Promise<string> {
  return transportOf(options).fetchMetadata(init, options.language);
}

/**
 * Reads the value-help documents of `references` (as a `$metadata` writes them), each at its
 * reference resolved against the service root, all at once, with the same options and `init`. A
 * document that cannot be read is its reason; a reference that names no `$metadata` URL is
 * `undefined`; only an aborted `init.signal` rejects.
 *
 * @internal The hosts' live connection and {@link readServiceDocuments}.
 */
export async function readValueHelpDocuments(
  options: ODataConnectOptions,
  references: readonly string[],
  init?: ODataSendInit,
): Promise<Record<string, ValueHelpDocument | undefined>> {
  const { root } = transportOf(options);
  const read = async (reference: string): Promise<[string, ValueHelpDocument | undefined]> => {
    const target = valueHelpTarget(reference);
    if (!target) return [reference, undefined];
    const baseUrl = resolveServiceRoot(root, target.path);
    try {
      return [reference, await readMetadataDocument({ ...options, baseUrl }, init)];
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      return [reference, { error: error instanceof Error ? error.message : String(error) }];
    }
  };
  return Object.fromEntries(await Promise.all(references.map(read)));
}

/**
 * Reads `$metadata` and the value-help documents it references (v4 `Common.ValueListReferences`,
 * the first of each property without a value list of its own; see `valueHelpReferences`), at
 * their URLs relative to the `$metadata` URL, all at once, with the same options and `init`, in
 * `options.language` when it names one. A document that cannot be read is its reason; only an
 * aborted `init.signal` rejects.
 *
 * @internal `connectODataService` and the build-time fetch helper.
 */
export async function readServiceDocuments(
  options: ODataConnectOptions,
  init?: ODataSendInit,
): Promise<ServiceDocuments> {
  const xml = await readMetadataDocument(options, init);
  const model = parseMetadata(xml, { onWarning: options.onWarning });
  const documents = await readValueHelpDocuments(options, valueHelpReferences(model), init);
  return { xml, model, documents };
}

/**
 * Creates the service engine for a service known only by its URL: reads `$metadata` through the
 * transport, parses it, and takes the OData version from the document.
 *
 * The value-help documents the `$metadata` references (v4 `Common.ValueListReferences`, the first
 * of each property without a value list of its own; see `valueHelpReferences`) are read too, at
 * their URLs relative to the `$metadata` URL, all at once, with the same options and `init`, and
 * merged into the model (`mergeValueHelps`). One that cannot be read leaves its properties
 * without a value list, with the reason in `valueListReferenceProblem`; it fails nothing, unless
 * `init.signal` aborts.
 *
 * @param init session, signal and headers of the `$metadata` calls
 * @throws ODataError when `$metadata` cannot be read; the parser's `Error` when the answer is not
 * an EDMX document.
 */
export async function connectODataService(
  options: ODataConnectOptions,
  init?: ODataSendInit,
): Promise<ODataService> {
  const { model, documents } = await readServiceDocuments(options, init);
  return createODataService({ ...options, model: mergeValueHelps(model, documents) });
}
