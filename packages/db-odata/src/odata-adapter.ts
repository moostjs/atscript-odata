import {
  BaseDbAdapter,
  DbError,
  containsRelationFilter,
  hasRelationOp,
  isResolvedRelationFilter,
  searchIndexNotFoundMessage,
  type DbQuery,
  type FilterExpr,
  type TDbDefaultFn,
  type TDbDeleteResult,
  type TDbFieldMeta,
  type TDbInsertManyResult,
  type TDbInsertResult,
  type TDbUpdateResult,
  type TDbVersion,
  type TFieldOps,
  type TResolvedWith,
  type TSearchIndexInfo,
} from "@atscript/db";
import {
  allowedWrites,
  changeByKey,
  completePatch,
  declaredFields,
  declaredSelect,
  describeEntitySet,
  dialectFor,
  describeField,
  isODataQueryError,
  pageRead,
  rowsFailure,
  runOperation,
  sendEach,
  runParameters,
  sendsRowToken,
  shapeRows,
  writeRefusal,
  type DeclaredFields,
  type EntitySetDescription,
  type EntitySetWrite,
  type FieldDescription,
  type FieldOperator,
  type ODataCallAnswer,
  type ODataCallInit,
  type ODataConnection,
  type ODataNamedRunInput,
  type ODataOperationRef,
  type ODataOperationVerdict,
  type ODataRunInput,
  type ODataRunValue,
  type ODataSendInit,
  type ODataService,
  type ODataReadResult,
  type ODataWriteResult,
  type AggregateSpec,
  type ProtocolContext,
  type ReadSpec,
  type ServiceModel,
  type ODataTypedRunInput,
} from "@atscript/odata";
import { resolveAlias, type AggregateFn, type ComparisonOp } from "@uniqu/core";

import { ODataNotSupportedError, operationAnswer, toDbError } from "./errors";
import { refusalIn } from "./refusals";
import {
  addressedBy,
  keyOf,
  namedOneByOne,
  readShapeOf,
  withRelations,
  type ReadContext,
  type ReadShape,
} from "./read-spec";

/** The name of the one search index an entity set with free-text search has. */
export const ODATA_SEARCH_INDEX = "DEFAULT";

const STORE_DEFAULT_FNS: ReadonlySet<TDbDefaultFn> = new Set<TDbDefaultFn>(["store"]);

type Row = Record<string, unknown>;

/** The entity a write by key is for, and the filter it has to match, when that asks for more. */
interface WriteTarget {
  key: Row;
  condition?: FilterExpr;
}

/** What the table layer reads a primary-key or foreign-key field with. */
const KEY_FILTER_OPS: readonly ComparisonOp[] = ["$eq", "$in"];

/** A query-layer operator that is a comparison of atscript-db (no relation predicate). */
function isComparison(op: FieldOperator): op is FieldOperator & ComparisonOp {
  return op !== "$some" && op !== "$none";
}

function under(path: string, parents: readonly string[]): boolean {
  return parents.some((parent) => path.startsWith(`${parent}.`));
}

/** The first field a field operator (`$inc`, `$mul`) names; `undefined` when there is none. */
function fieldOpPath(ops: TFieldOps | undefined): string | undefined {
  return [ops?.inc, ops?.mul].flatMap((fields) => Object.keys(fields ?? {}))[0];
}

// The parts of a call's options a call other than a table read sends with (a write, an
// operation, the `$metadata` read): no page limit. Not a doc comment: the
// bundled declarations would keep it without the declaration, which is no export of the package.
export function sendInit(init: ODataCallInit): ODataSendInit {
  const { maxPages: _maxPages, ...send } = init;
  return send;
}

export interface ODataAdapterOptions {
  /**
   * What every call to the service is made with: the credentials the server was given, an abort
   * signal, page limit, a session. Called once per adapter operation, at the time of
   * the call, so it may read the request context. An error it throws reaches the caller
   * unchanged.
   */
  init?: () => ODataCallInit | undefined | Promise<ODataCallInit | undefined>;
  /**
   * The saved model of a live space (the model module's): an entity set the live service no
   * longer has is described by it, and every call of its table is refused as gone. Without it,
   * a set the service does not have fails the table. `createODataSpace` gives it.
   */
  saved?: ServiceModel;
  /**
   * The connection of the space, once it is connected: what {@link ODataAdapter.callOperation}
   * runs on (the operation types, the build's verdicts). `createODataSpace` gives it.
   */
  connection?: () => ODataConnection | undefined;
}

/**
 * An `@atscript/db` adapter over an entity set of an OData v2 / v4 service, through the
 * `@atscript/odata` engine. One instance serves one table; its entity set is the table's name
 * (`@db.table`, which the generator writes as the entity set's name).
 *
 * Writes go one entity at a time, by key: create, partial update, replace and delete. A filter
 * that names the key may carry further conditions, which the entity has to meet. Writes by any
 * other filter and field operators throw {@link ODataNotSupportedError} before any request. On an entity
 * set with optimistic concurrency the table has a version token (the entity's ETag): an update or
 * replace that carries it (`$cas`) is sent with it as `If-Match`, and a change made since the
 * caller's read matches nothing, which moost-db answers as its version mismatch. One that does
 * not carry it, and every delete, is last-write-wins: the adapter reads the current ETag right
 * before the write, which satisfies the service's If-Match requirement but detects no change made
 * since the caller's own read (a change between that read and the write has the write sent again,
 * three attempts at most, then `SERIALIZATION_FAILURE`). A call the service does not serve is a
 * `STORE_FAILED`, `STORE_TIMEOUT` or `STORE_THROTTLED` (see `toDbError`). There
 * are no transactions: a write of several rows that fails midway leaves the rows written before
 * it. The relations of `$with` ride the read as `$expand` (see {@link supportsWithInRead}).
 *
 * Every row read holds only what the table's type declares: a type with fewer properties than the
 * entity set (an external view, a hand-written table, an `@db.ignore`) asks for those alone.
 */
export class ODataAdapter extends BaseDbAdapter {
  private _set?: EntitySetDescription;
  private _leaves?: string[];
  private _declared?: { fields: DeclaredFields; select?: string[] };
  private _keyFields?: Set<string>;
  private _aggregateFns?: ReadonlySet<AggregateFn>;
  private readonly _fields = new Map<string, FieldDescription>();
  private _service?: ODataService;
  private readonly provide: () => ODataService | undefined;
  /** The entity set (the table's name) and the value-help service the adapter was bound to. */
  private _bound?: { name: string; valueHelp?: string };
  /** What the entity set was described from: the live model, or the saved one for a gone set. */
  private _described?: { model: ServiceModel; context: ProtocolContext };
  private _gone = false;

  constructor(
    /**
     * The service of the space (see {@link service}), or a function answering it once it is
     * known: a live space connects after its tables are created.
     */
    service: ODataService | (() => ODataService | undefined),
    /** What the adapter was created with: `createODataSpace` gives the adapters of a space one. */
    readonly options: ODataAdapterOptions = {},
  ) {
    super();
    this.provide = typeof service === "function" ? service : () => service;
  }

  /**
   * The service the table is read from: the one the adapter was created with, or, for a type of
   * one of its value-help services (`@odata.valueHelpService`), that service's engine
   * (`service.valueHelpService(…)`).
   *
   * @throws Error before the service is known (a live space not connected yet).
   */
  get service(): ODataService {
    this.describe();
    return this._service!;
  }

  /**
   * Whether the live service no longer has the entity set (a live space only): every call of
   * the table then throws a plain `Error`, a fault of the server's build (moost-db answers it
   * `500`); the OData controller bases of `@atscript/moost-odata` answer such a table `404` first.
   */
  get gone(): boolean {
    this.describe();
    return this._gone;
  }

  /** Describes the entity set once the service is known; see {@link entitySet}. */
  private describe(): EntitySetDescription {
    if (this._set) return this._set;
    const bound = this._bound;
    if (!bound) throw new Error("The OData adapter is not bound to a table: it has no entity set");
    const base = this.provide();
    if (!base) {
      throw new Error(
        `Table "${bound.name}": its OData space is not connected. Call \`await space.connect()\` before the tables are used (before \`app.init()\`).`,
      );
    }
    const { saved } = this.options;
    let service: ODataService | undefined = base;
    if (bound.valueHelp !== undefined) {
      service = base.valueHelpService(bound.valueHelp);
      if (!service && !saved) {
        throw new Error(
          `The OData service has no value-help service "${bound.valueHelp}" (table "${bound.name}"). Create the service from the model module generated with the types, which holds its value-help services.`,
        );
      }
    }
    if (service && Object.hasOwn(service.model.entitySets, bound.name)) {
      this._service = service;
      this._described = { model: service.model, context: service.context };
    } else {
      // Gone from the live service: described as saved, every call refused.
      const model =
        bound.valueHelp === undefined ? saved : saved?.valueHelpServices?.[bound.valueHelp]?.model;
      if (!model || !Object.hasOwn(model.entitySets, bound.name)) {
        throw new Error(`The OData service has no entity set "${bound.name}"`);
      }
      this._gone = true;
      this._service = service ?? base;
      this._described = { model, context: { version: model.version, dialect: dialectFor(model) } };
    }
    this._set = describeEntitySet(this._described.model, bound.name, this._described.context);
    return this._set;
  }

  /**
   * Refuses every call of a table whose entity set the live service no longer has: the server's
   * build no longer fits the service, which no request can avoid (a plain `Error`).
   */
  private refuseGone(): void {
    if (!this.gone) return;
    throw new Error(`The OData service no longer has the entity set "${this._bound!.name}"`);
  }

  // ── Operations ────────────────────────────────────────────────────────────

  /**
   * Why an operation of the build bound to this entity set is refused: its verdict when the live
   * service no longer has it or no longer fits the build's calls of it (see
   * `ODataSpace.refusalOf`); `undefined` when it fits.
   */
  refusalOf(
    operation: ODataOperationRef<any, unknown, unknown>,
  ): ODataOperationVerdict | undefined {
    return refusalIn(this.options.connection?.(), operation);
  }

  /**
   * Calls an operation bound to this entity set (`runOperation` of `@atscript/odata`, the entity
   * set filled in), with the space's credentials and session, as every call of the table: on the
   * collection, or, for an operation called on rows, on `rows` (each with its key and, where the
   * set has a version token, its `__etag`). The handle of an unbound operation (it names no entity
   * set) is called unbound: a db action of the table over it. The parameters are validated against
   * the live operation type (the validator's `ValidatorError`); what the call throws is mapped as
   * the table's calls are (`toDbError`).
   *
   * A call that sends the caller's version token (a call that writes, on a row with its `__etag`;
   * see `sendsRowToken`) that the service refuses with `412` resolves `null`: the entity changed
   * since the caller read it, a version mismatch for the caller to answer (a Moost server answers
   * it as moost-db answers a stale write: `409` with the current token, or `404`). Without the
   * token the ETag is read first, and read again when the entity changed in between
   * (`retryWhileChanged`, then `SERIALIZATION_FAILURE`).
   *
   * A row the service has no entity for (the ETag read before its call finds none, or the call is
   * answered `404` or `410`) is a `DbError` `NOT_FOUND`, which the OData controller bases answer as
   * moost-db answers a missing row (`notFoundError()`, `404`). An operation the live service no
   * longer has never gets here: its verdict refuses it before any call.
   *
   * Several rows go out as one `$batch` by `input.grouping` (see `runOperation`; one call per row
   * on a service created with `batch: false`, as a space's `batch: false` creates it). Each row of
   * an `isolated` run that failed is in `failed`, its error mapped as a call on that row alone: a
   * `DbError` (`toDbError`, `NOT_FOUND` above), or `null` for a `412` on its own `__etag` (its
   * version mismatch, as for one row). A `changeSet` run the service refused throws its one error,
   * mapped so (`SERIALIZATION_FAILURE` for a `412`, `CONFLICT` for a `404`: nothing was applied;
   * the entries of a message that names a row at that row, `[1]`).
   *
   * The handle types the call: `params` is required when the operation has a required parameter,
   * `rows` when it is called on rows, and the answer's `value` is its result (one per row on
   * rows). An operation only the live service has is called with {@link callOperationByName}.
   *
   * @throws Error for an entity set the live service no longer has.
   */
  callOperation<P, R, K>(
    input: ODataTypedRunInput<P, R, K>,
  ): Promise<ODataCallAnswer<ODataRunValue<R, K>> | null> {
    return this.run(input as ODataRunInput) as Promise<ODataCallAnswer<ODataRunValue<R, K>> | null>;
  }

  /**
   * Calls an operation bound to this entity set by its name, untyped, as {@link callOperation}
   * calls one by its handle: an operation only the live service has.
   *
   * @throws Error for an entity set the live service no longer has.
   */
  callOperationByName(
    input: Omit<ODataNamedRunInput, "entitySet">,
  ): Promise<ODataCallAnswer | null> {
    return this.run(input as ODataRunInput);
  }

  private async run(input: Omit<ODataRunInput, "entitySet">): Promise<ODataCallAnswer | null> {
    this.refuseGone();
    const connection = this.options.connection?.();
    if (!connection) {
      throw new Error(
        `Table "${this.entitySet.name}": an operation runs on the connection of an OData space (createODataSpace), which it has not`,
      );
    }
    const init = sendInit((await this.options.init?.()) ?? {});
    // An unbound operation's handle names no entity set: a button of the table over it.
    const unbound = typeof input.operation !== "string" && input.operation.entitySet === undefined;
    const run: ODataRunInput = unbound
      ? { ...input }
      : { ...input, entitySet: this.entitySet.name };
    return operationAnswer(runOperation(connection, run, init), input.rows, {
      // A 412 is the caller's version mismatch only where the call sent the row's own token.
      token: sendsRowToken(connection, run) ? this.token : undefined,
      entitySet: this.entitySet.name,
      model: this.service.model,
      // A message about a parameter at its field of the input form.
      parameters: runParameters(connection, run),
    });
  }

  // ── Binding ───────────────────────────────────────────────────────────────

  override registerReadable(...args: Parameters<BaseDbAdapter["registerReadable"]>): void {
    super.registerReadable(...args);
    const [readable] = args;
    const metadata = readable.type.metadata as unknown as ReadonlyMap<string, unknown>;
    const valueHelp = metadata.get("odata.valueHelpService");
    this._bound = {
      name: readable.tableName,
      ...(typeof valueHelp === "string" ? { valueHelp } : {}),
    };
    // Described now when the service is known; a live space's tables wait for its connection.
    if (this.provide()) this.describe();
  }

  /**
   * The entity set this adapter reads, as the query layer describes it: from the live model, or,
   * for a set the live service no longer has, from the saved one.
   */
  get entitySet(): EntitySetDescription {
    return this.describe();
  }

  // ── The owner of a row (`@db.table.ownedBy`) ──────────────────────────────

  /**
   * What a table with an owner may tell of this adapter: facts of the entity set and of the live
   * service. Everything else of its own reaches the rows of every owner ({@link callOperation},
   * {@link service}, the credentials in {@link options}) and is refused there: take the adapter of
   * `ofAll()`.
   */
  override membersWithoutRows(): readonly string[] {
    return ["allowedWrites", "entitySet", "gone", "refusalOf"];
  }

  /**
   * Nothing in `$metadata` says how a service compares texts, and many ignore case. A text that
   * names the owner of a row is therefore taken only with `@db.column.collate 'binary'`: the word
   * of the application that its service tells `acme` from `ACME`.
   */
  override readonly comparesTextExactly = false;

  // ── Capabilities ──────────────────────────────────────────────────────────

  /** A complex type is a nested object; paths arrive as `Address.City`. */
  override supportsNestedObjects(): boolean {
    return true;
  }

  /**
   * An OData service holds no views of an application's: a managed view (`@db.view.for`) is read
   * through its entry table's adapter (`DbSpace.getView`), the view's columns selected; that works
   * for a projection view only, any other view is refused with atscript-db's message. An external
   * view (`@db.view 'Set'` without `.for`) reads the entity set it names.
   */
  override supportsNativeViews(): boolean {
    return false;
  }

  /** Referential integrity is the service's business. */
  override supportsNativeForeignKeys(): boolean {
    return true;
  }

  /**
   * The relations of `$with` are read in the request of the rows, as `$expand`: every row comes
   * back with its related rows under the navigation name. Each `$with` entry goes into the
   * expansion as the table layer hands it over, with its filter (a relation's own and any a
   * controller conjoined into the entry), its `$select` and `$sort` and its nested entries, so a
   * scope a server adds to a relation reaches the service. OData v2 has no options in an
   * expansion other than the selection: there a filter or sort of a relation is refused
   * (`NOT_SUPPORTED`), never dropped. The table layer refuses paging a relation itself.
   *
   * A navigation the service declares no foreign key for (`@db.rel.store`) is read the same way.
   */
  override supportsWithInRead(): boolean {
    return true;
  }

  /**
   * Reads (rows, counts, grouped reads) filter by a related row of a to-one navigation of the same
   * service: `{ order: { $some: { status_code: { $ne: "X" } } } }` is the navigation path,
   * guarded by the related entity's presence, `(order ne null and order/status_code ne 'X')`, in
   * `$filter` and in the `filter()` of an `$apply`; `$none` is its negation, a row with no related
   * one included. Refused (`REL_FILTER_NOT_SUPPORTED`): a
   * predicate on a to-many navigation, one on OData v2 or on a navigation the set does not let a
   * filter use, and every predicate of a write (there is no write by query).
   */
  override supportsRelationFilters(mode: "read" | "write"): boolean {
    return mode === "read";
  }

  /** A relation is read through `$expand`: only to a table of the same service. */
  override sharesStoreWith(other: BaseDbAdapter): boolean {
    return super.sharesStoreWith(other) && (other as ODataAdapter).service === this.service;
  }

  /**
   * The aggregate functions of the entity set's `$apply` (`aggregateFns` of `describeEntitySet`):
   * none on OData v2 and on a set the service declares no `Aggregation.ApplySupported` for; `sum`,
   * `min`, `max`, `avg` on an SAP service; also `count` and `countDistinct` on any other. The
   * table layer refuses any other function before {@link aggregate} is called.
   */
  override aggregateFns(): ReadonlySet<AggregateFn> {
    this._aggregateFns ??= new Set(this.entitySet.aggregateFns);
    return this._aggregateFns;
  }

  /**
   * Whether a grouped read may have a `$search`, sent as `search()` in the `$apply`
   * (`aggregateSearch` of `describeEntitySet`); the table layer refuses it otherwise.
   */
  override supportsAggregateSearch(): boolean {
    return this.entitySet.aggregateSearch !== false;
  }

  /**
   * `store`: a property the service fills in (`@db.default.store`, which the generator emits) is
   * left to the service when an insert leaves it out: a property the service computes, whose
   * value the engine drops when one is given, one that is never null and set on update only,
   * which no insert sends, and a number an SAP service declares `Nullable="false"` (no key,
   * foreign key, `Mandatory` one or one the entity set requires on create), which it stores as 0
   * and which is sent when given. The key the service assigns comes back in `insertedId`.
   */
  override nativeDefaultFns(): ReadonlySet<TDbDefaultFn> {
    return STORE_DEFAULT_FNS;
  }

  /**
   * The row version is the entity's ETag, which the service moves on every write: the generator
   * emits a version token field on every entity set with optimistic concurrency. Reads fill it;
   * an update or replace with `$cas` sends it as `If-Match`.
   */
  override supportsVersionTokens(): boolean {
    return true;
  }

  /**
   * Whether the service can compare the field with a value. A property whose type has no literal
   * form (a stream, a geo value, `Edm.Untyped`) answers `false` although the query layer takes a
   * null check on it: this method is about value comparison; {@link filterOps} lists the
   * operators. A primary-key or foreign-key field is always filterable, by `$eq` and `$in`.
   */
  override canFilterField(fd: TDbFieldMeta): boolean {
    if (fd.encrypted) return false;
    return this.fieldOf(fd.path).filterOps.includes("$eq") || this.keyFields.has(fd.path);
  }

  /**
   * The operators the service lets a filter use on the field: `allowedFilterOps` of
   * `describeField` (what the query layer translates for the property's type, narrowed by the
   * service's filter restriction). `[]` for a field the service does not let you filter by, so a
   * lone `$exists` is refused there too. The table layer refuses any other operator before a
   * request, and `/meta` serves the list.
   *
   * A primary-key or foreign-key field always keeps `$eq` and `$in`, which the table layer reads
   * by itself (key reads, relation loads) and requires of such a field: a key the service declares
   * non-filterable, or single-value only, still lists them. An equality on the whole key is a key
   * read (`EntitySet(key)`), which needs no filter; any other filter on it the service judges.
   */
  override filterOps(fd: TDbFieldMeta): readonly ComparisonOp[] {
    const ops: readonly ComparisonOp[] = this.fieldOf(fd.path).allowedFilterOps.filter(
      isComparison,
    );
    if (!this.keyFields.has(fd.path)) return ops;
    return [...KEY_FILTER_OPS.filter((op) => !ops.includes(op)), ...ops];
  }

  /** The primary-key and foreign-key fields of the table. */
  private get keyFields(): ReadonlySet<string> {
    if (!this._keyFields) {
      const fields = new Set(this._table.primaryKeys);
      for (const fk of this._table.foreignKeys.values()) {
        for (const field of fk.fields) fields.add(field);
      }
      this._keyFields = fields;
    }
    return this._keyFields;
  }

  override canSortField(fd: TDbFieldMeta): boolean {
    return !fd.encrypted && !fd.isGeoPoint && this.fieldOf(fd.path).sortable;
  }

  override isSearchable(): boolean {
    return this.entitySet.searchable;
  }

  override getSearchIndexes(): TSearchIndexInfo[] {
    if (!this.isSearchable()) return [];
    return [
      {
        name: ODATA_SEARCH_INDEX,
        type: "text",
        description: "Free-text search of the OData service",
        isDefault: true,
      },
    ];
  }

  private fieldOf(path: string): FieldDescription {
    let field = this._fields.get(path);
    if (!field) {
      const { name } = this.entitySet;
      const { model, context } = this._described!;
      field = describeField(model, name, path, context);
      this._fields.set(path, field);
    }
    return field;
  }

  // ── Reads ─────────────────────────────────────────────────────────────────

  /**
   * A filter that is exactly an equality on every key property is read by key
   * (`EntitySet(key)`); anything else is the first row of a collection read. A missing entity is
   * `null`.
   */
  findOne(query: DbQuery): Promise<Row | null> {
    return this.call(async (init) => {
      const shape = this.shapeOf(query);
      const key = shape.spec.skip ? undefined : keyOf(query.filter, this.entitySet.key);
      if (key) {
        const { entitySet, select, expand } = shape.spec;
        const found = await this.service.readOne({ entitySet, key, select, expand }, init);
        if (!found) return null;
        return shapeRows(this.withTokens([found.row], [found.etag]), shape)[0]!;
      }
      const read = await this.service.read({ ...shape.spec, top: 1 }, init);
      return read.rows.length > 0 ? this.rowsOf(read, shape)[0]! : null;
    });
  }

  /**
   * Reads the matching rows; the engine follows the paging links of the service up to `$limit`.
   * A read without `$limit` that the service cuts into more pages than the engine follows fails
   * (`INVALID_QUERY` on `$limit`) instead of answering with a part of the rows.
   */
  findMany(query: DbQuery): Promise<Row[]> {
    return this.call(async (init) => {
      const shape = this.shapeOf(query);
      return this.rowsOf(await this.service.read(shape.spec, init), shape);
    });
  }

  /**
   * `/$count`; a filter that is exactly an equality on every key property is a key read instead,
   * which also works on a set that cannot count or demands a filter on other properties. The
   * table layer asks this way whether the row of a patch with nothing to write exists.
   */
  count(query: DbQuery): Promise<number> {
    return this.call(async (init) => {
      const key = keyOf(query.filter, this.entitySet.key);
      if (!key) return this.service.count(this.countSpecOf(query), init);
      const { name: entitySet, key: select } = this.entitySet;
      return (await this.service.readOne({ entitySet, key, select }, init)) ? 1 : 0;
    });
  }

  /**
   * One request: the rows with the inline count of the service. A page (`$skip` and `$limit`) of a
   * set that cannot count comes with the count known by then (`pageRead` of `@atscript/odata`);
   * any other read with a count is refused there.
   */
  override findManyWithCount(query: DbQuery): Promise<{ data: Row[]; count: number }> {
    return this.call((init) => this.readWithCount(this.shapeOf(query), query, init));
  }

  override search(text: string, query: DbQuery, indexName?: string): Promise<Row[]> {
    return this.call(async (init) => {
      const shape = this.searchShapeOf(text, query, indexName);
      return this.rowsOf(await this.service.read(shape.spec, init), shape);
    });
  }

  override searchWithCount(
    text: string,
    query: DbQuery,
    indexName?: string,
  ): Promise<{ data: Row[]; count: number }> {
    return this.call((init) =>
      this.readWithCount(this.searchShapeOf(text, query, indexName), query, init),
    );
  }

  /**
   * A grouped read, as one OData v4 `$apply` request (`planAggregate` of `@atscript/odata`): the
   * filter, the grouping with its aggregates, `$having` as a filter of the groups, then `$sort`,
   * `$skip` and `$limit` over the groups; `$count` asks for the number of groups
   * (`$top=0&$count=true`) and answers `[{ count }]`. Rows come back with the grouped fields
   * (nested under a complex property) and every aggregate under its alias, decoded as reads are
   * (a decimal as a string, a count as a number).
   *
   * Refused with {@link ODataNotSupportedError} before any request: a set that cannot aggregate
   * (OData v2, no `Aggregation.ApplySupported`), and what the service model rules out (an amount
   * whose currency is not grouped, `sum` / `avg` of what is no number, `count` of a field,
   * `$search`). A shape atscript-db has a code of its own for (`ODataAggregateReason`) is a
   * `DbError` with that code; the table layer refuses it before it calls this. What only the
   * service knows it answers itself.
   */
  override aggregate(query: DbQuery): Promise<Row[]> {
    return this.call(async (init) => {
      const spec = this.aggregateSpecOf(query);
      try {
        const result = await this.service.aggregate(spec, init);
        return spec.count ? [{ count: result.count }] : result.rows;
      } catch (error) {
        // One with a `reason` is answered with atscript-db's code for it (`dbFailureOf`).
        if (
          isODataQueryError(error) &&
          error.code === "UNSUPPORTED_AGGREGATE" &&
          error.reason === undefined
        ) {
          throw new ODataNotSupportedError("aggregate", this.entitySet.name, error.message, error);
        }
        throw error;
      }
    });
  }

  // ── Writes ────────────────────────────────────────────────────────────────

  /**
   * Creates the entity: `POST` to the entity set. Resolves with its key: the one the service
   * reports (from the returned entity, else from the `Location` / `OData-EntityId` header), else
   * the one in `data` when it was sent. A key property the service computes is not sent (the
   * engine drops it), so its value in `data` does not count.
   */
  insertOne(data: Row): Promise<TDbInsertResult> {
    return this.write("insertOne", "insert", async (init) => ({
      insertedId: await this.create(data, init),
    }));
  }

  /**
   * One `POST` per row. Several rows go out as one `$batch`, each row in a changeset of its own
   * (on OData v4 the service is asked to continue past a failed part): it is not atomic, and the
   * rows after a failed one still run. On a service created with `batch: false` (a space's
   * `batch: false`) or without `$batch`, the rows go one after the other, on past a failed one,
   * answered alike. The table
   * layer inserts a single row this way too: one plain `POST`, its failure its own.
   *
   * Several rows answer `{ insertedCount, insertedIds }` in request order when every row was
   * created. When rows failed it throws the first failed row's error (its code), with every
   * failed row's entries at that row (`[1].City`, `[1]`) and, for each row created, an entry
   * `{ path: "[j]", code: "INSERTED", message, params: { insertedId } }`; its message says how many
   * rows were created and which failed (`rowsFailure` of `@atscript/odata`). Every row failed: the
   * first row's message, no `INSERTED` entry. A `$batch` that failed as a whole: that failure,
   * mapped as a single call's (nothing is known to have run).
   */
  insertMany(data: Row[]): Promise<TDbInsertManyResult> {
    return this.write("insertMany", "insert", async (init) => {
      if (data.length === 1) {
        return { insertedCount: 1, insertedIds: [await this.create(data[0]!, init)] };
      }
      const set = this.entitySet.name;
      const rows = data.map((row) => this.withoutToken(row));
      const settled = await sendEach(
        this.service,
        rows.length,
        (index, target) =>
          target.batch
            ? target.batch.create(set, rows[index]!)
            : this.service.create(set, rows[index]!, target.init),
        init,
      );
      const created: { index: number; insertedId: unknown }[] = [];
      const failed: { index: number; error: unknown }[] = [];
      settled.forEach((outcome, index) => {
        if (outcome.status === "rejected") {
          failed.push({ index, error: toDbError(outcome.reason, set, this.service.model) });
        } else {
          created.push({ index, insertedId: this.insertedId(rows[index]!, outcome.value) });
        }
      });
      if (failed.length === 0) {
        return { insertedCount: created.length, insertedIds: created.map((row) => row.insertedId) };
      }
      const [first] = failed;
      if (!failed.every(({ error }) => error instanceof DbError)) throw first!.error;
      const { message, entries } = rowsFailure(
        rows.length,
        failed.map(({ index, error }) => {
          const { code, message, errors } = error as DbError;
          return { index, code, message, entries: errors };
        }),
        created,
      );
      const error = first!.error as DbError;
      throw new DbError(error.code, entries, message, { cause: error.cause });
    });
  }

  /**
   * Replaces the entity (`PUT`) addressed by `filter` ({@link changeOne}). Properties the service
   * maintains are not sent.
   */
  replaceOne(
    filter: FilterExpr,
    data: Row,
    expectedVersion?: TDbVersion,
  ): Promise<TDbUpdateResult> {
    return this.write("replaceOne", "update", async (init, operation) => {
      const target = this.targetOf(operation, filter);
      const etag = this.expectedEtag(operation, expectedVersion);
      return this.changeOne(target, init, etag, (at) =>
        this.service.replace(this.entitySet.name, target.key, data, at),
      );
    });
  }

  /**
   * Partially updates the entity (`MERGE` on v2, `PATCH` on v4) addressed by `filter`
   * ({@link changeOne}). A complex value in `data` replaces the stored one (the optional members it
   * leaves out are sent as `null`, a `@db.writeOnly` one keeps its value: `completePatch`); a dot
   * path is merged into it. Field operators (`$inc`, `$mul`) are refused.
   */
  // oxlint-disable-next-line max-params
  updateOne(
    filter: FilterExpr,
    data: Row,
    ops?: TFieldOps,
    expectedVersion?: TDbVersion,
  ): Promise<TDbUpdateResult> {
    return this.write("updateOne", "update", async (init, operation) => {
      this.refuseFieldOperators(operation, ops);
      const target = this.targetOf(operation, filter);
      const etag = this.expectedEtag(operation, expectedVersion);
      const patch = completePatch(data, this._table.type);
      return this.changeOne(target, init, etag, (at) =>
        this.service.update(this.entitySet.name, target.key, patch, at),
      );
    });
  }

  /** Deletes the entity addressed by `filter` ({@link changeOne}). */
  deleteOne(filter: FilterExpr): Promise<TDbDeleteResult> {
    return this.write("deleteOne", "delete", (init, operation) =>
      this.removeEach(operation, [filter], init),
    );
  }

  /**
   * Deletes the entities a filter names one by one: a filter {@link deleteOne} takes, an `$or` of
   * them (how the table layer deletes the children of a nested write) or an `$in` on a key
   * property, further conditions beside the list holding for each. One request after the other, without rollback: the first
   * failure ends it. Any other filter is refused before the first request: an OData service does
   * not delete by filter.
   */
  deleteMany(filter: FilterExpr): Promise<TDbDeleteResult> {
    return this.write("deleteMany", "delete", (init, operation) =>
      this.removeEach(operation, namedOneByOne(filter, this.entitySet.key), init),
    );
  }

  /**
   * Always refused: a field operator as {@link updateOne} refuses it (the table layer sends the one
   * row of a patch with an operator on a limited field here too), anything else as a write by filter.
   */
  updateMany(_filter: FilterExpr, _data: Row, ops?: TFieldOps): Promise<TDbUpdateResult> {
    return this.write("updateMany", "update", async (_init, operation) => {
      this.refuseFieldOperators(operation, ops);
      return this.refuseByFilter(operation);
    });
  }

  replaceMany(): Promise<TDbUpdateResult> {
    return this.refuseByFilter("replaceMany");
  }

  /** The service owns its schema: there is nothing to create. */
  ensureTable(): Promise<void> {
    return Promise.resolve();
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  /** Refuses `$inc`, `$dec` and `$mul`, at the first field that has one. */
  private refuseFieldOperators(operation: string, ops: TFieldOps | undefined): void {
    const path = fieldOpPath(ops);
    if (path === undefined) return;
    throw new ODataNotSupportedError(
      operation,
      this.entitySet.name,
      "Field operators ($inc, $mul) cannot be expressed in an OData write: send the new value",
      undefined,
      { path, code: "UNSUPPORTED_FIELD_OPERATOR" },
    );
  }

  private refuseByFilter(operation: string): Promise<never> {
    const name = this._set?.name ?? "";
    return Promise.reject(
      new ODataNotSupportedError(
        operation,
        name,
        `${operation} writes the rows a filter matches; the OData adapter writes one entity ` +
          `of "${name}" at a time, by its key`,
      ),
    );
  }

  /**
   * The writes the service model allows on the entity set, as the adapter applies them
   * (`allowedWrites` of `@atscript/odata`, the rule the browser client follows too): none on a set
   * that can only be reached through a navigation or holds the parameters of a parameterized view;
   * on a draft-enabled set, those its draft steps carry. Every other write is refused with
   * {@link ODataNotSupportedError} before any request.
   */
  get allowedWrites(): Record<EntitySetWrite, boolean> {
    return allowedWrites(this.entitySet);
  }

  /**
   * What the service model says about writing to the entity set, whatever the write sends:
   * `writeRefusal` of `@atscript/odata`.
   */
  private refuseUnless(operation: string, write: EntitySetWrite): void {
    const refusal = writeRefusal(this.entitySet, write);
    if (refusal) {
      throw new ODataNotSupportedError(operation, this.entitySet.name, refusal.message, refusal);
    }
  }

  /** The entity a write by key addresses; a filter that names none is refused. */
  private targetOf(operation: string, filter: FilterExpr): WriteTarget {
    const { name, key: names } = this.entitySet;
    const addressed = addressedBy(filter, names);
    if (!addressed) {
      throw new ODataNotSupportedError(
        operation,
        name,
        `${operation} needs a filter with an equality on every key property of ` +
          `"${name}" (${names.join(", ")}): an OData service writes one entity by its key`,
      );
    }
    const { key, exact } = addressed;
    return exact ? { key } : { key, condition: this.odataFilter(filter) };
  }

  /** The caller's version token (`$cas`), the ETag to send; a version number is refused. */
  private expectedEtag(operation: string, expected?: TDbVersion): string | undefined {
    if (expected === undefined || typeof expected === "string") return expected;
    const message =
      "A version number ($cas) cannot be checked by an OData service, which compares ETags: " +
      "send the entity's version token";
    throw new DbError("INVALID_QUERY", [{ path: "$cas", message }]);
  }

  /**
   * Runs a write: refuses what the service model does not allow before anything is asked, then
   * calls `init` once and maps what the write throws (see `toDbError`).
   */
  private async write<T>(
    operation: string,
    write: EntitySetWrite,
    run: (init: ODataSendInit, operation: string) => Promise<T>,
  ): Promise<T> {
    this.refuseGone();
    this.refuseUnless(operation, write);
    const init = sendInit((await this.options.init?.()) ?? {});
    try {
      return await run(init, operation);
    } catch (error) {
      throw toDbError(error, this.entitySet.name, this.service.model);
    }
  }

  private async create(data: Row, init: ODataSendInit): Promise<unknown> {
    const row = this.withoutToken(data);
    return this.insertedId(row, await this.service.create(this.entitySet.name, row, init));
  }

  /** The row to create: the service issues the ETag, so a token given with it means nothing. */
  private withoutToken(data: Row): Row {
    const { token } = this;
    if (!token || !Object.hasOwn(data, token)) return data;
    const { [token]: _token, ...rest } = data;
    return rest;
  }

  /**
   * The key of a created row: the one the service reports (from the returned entity, else from
   * the `Location` / `OData-EntityId` header), else the one sent.
   */
  private insertedId(data: Row, result: ODataWriteResult): unknown {
    const written = { ...data };
    for (const path of result.dropped ?? []) delete written[path];
    if (result.key) Object.assign(written, result.key);
    return this._resolveInsertedId(written, undefined, result.key);
  }

  /**
   * The one way an entity is updated, replaced or deleted (`changeByKey` of `@atscript/odata`).
   * The filter of the write names the whole key and may carry further conditions (the row scope
   * moost-db adds, the foreign key of a nested write's child): an entity that does not meet
   * them is not written and counts as not matched, as one the service does not have.
   *
   * - Without the caller's version token the write is last-write-wins. On a set that declares
   *   optimistic concurrency the entity's ETag is read right before the write, only because the
   *   service wants an `If-Match` (it would answer `428`), `*` when it has none. Changed in the
   *   moment between (a `412`), it is read and written again (three attempts, then
   *   `SERIALIZATION_FAILURE`).
   * - With it (`expected`, from `$cas`), it is the `If-Match`: a `412` (the entity changed) and a
   *   `404` match nothing, which moost-db answers as its version mismatch (409, the current token)
   *   or a missing row.
   * - Conditions beside the key are checked by a read with the filter before the write, which then
   *   carries the ETag of that read, or `expected`. An entity without an ETag is written right
   *   after the read, which leaves that moment open. A filter that is the key alone reads nothing
   *   more.
   */
  // oxlint-disable-next-line max-params
  private async changeOne(
    { key, condition }: WriteTarget,
    init: ODataSendInit,
    expected: string | undefined,
    send: (at: ODataSendInit & { etag?: string }) => Promise<unknown>,
  ): Promise<TDbUpdateResult> {
    const { name: entitySet, key: select, optimisticConcurrency } = this.entitySet;
    const readEtag = optimisticConcurrency !== undefined;
    const { matched, modified } = await changeByKey((etag) => send({ ...init, etag }), {
      // Whole, as every read for an ETag: a service may compute it from any property.
      read: async () => {
        if (condition) {
          const { rows, etags } = await this.service.read(
            { entitySet, filter: condition, top: 1 },
            init,
          );
          if (rows.length === 0) return undefined;
          const etag = etags?.[0];
          if (etag !== undefined || !readEtag) return { etag };
        }
        const found = await this.service.readOne({ entitySet, key }, init);
        return found ? { etag: found.etag } : undefined;
      },
      readEtag,
      conditional: condition !== undefined,
      exists: async () => !!(await this.service.readOne({ entitySet, key, select }, init)),
      ...(expected === undefined ? {} : { etag: expected }),
    });
    return { matchedCount: matched ? 1 : 0, modifiedCount: modified ? 1 : 0 };
  }

  /** Deletes the entity each filter addresses, one after the other; all are checked first. */
  private async removeEach(
    operation: string,
    filters: readonly FilterExpr[],
    init: ODataSendInit,
  ): Promise<TDbDeleteResult> {
    let deletedCount = 0;
    for (const target of filters.map((filter) => this.targetOf(operation, filter))) {
      const { matchedCount } = await this.changeOne(target, init, undefined, (at) =>
        this.service.remove(this.entitySet.name, target.key, at),
      );
      deletedCount += matchedCount;
    }
    return { deletedCount };
  }

  /** Runs an operation with the call options of the current request, and maps what it throws. */
  private async call<T>(run: (init: ODataCallInit) => Promise<T>): Promise<T> {
    this.refuseGone();
    const init = (await this.options.init?.()) ?? {};
    try {
      return await run(init);
    } catch (error) {
      throw toDbError(error, this._set?.name ?? "", this.service.model);
    }
  }

  private get context(): ReadContext {
    const { name, key, sortableKey } = this.entitySet;
    const { fields, select } = this.declared;
    const context: ReadContext = {
      entitySet: name,
      unsortableKeys: key.filter((name) => !sortableKey.includes(name)),
      leaves: this.leaves,
      declared: fields,
    };
    if (select) context.select = select;
    if (this.token) context.token = this.token;
    return context;
  }

  /**
   * What the table's type declares, and what a read without `$select` asks for when that is
   * less than the entity set has. The generated type of a value-help set leaves more out by itself
   * (the properties no value help binds): there only an `@db.ignore` narrows the request.
   */
  private get declared(): { fields: DeclaredFields; select?: string[] } {
    if (!this._declared) {
      const { entityType } = this.entitySet;
      const fields = declaredFields(this._table.type);
      const leftOut = this._bound?.valueHelp === undefined ? "undeclared" : "hidden";
      const select = declaredSelect(fields, this._described!.model, entityType, leftOut);
      this._declared = { fields, ...(select ? { select } : {}) };
    }
    return this._declared;
  }

  /**
   * The version token field of the table (`@db.column.version.token`, which the generator emits on
   * an entity set with optimistic concurrency); `undefined` when it has none.
   */
  private get token(): string | undefined {
    return this._table.versionToken ? this._table.versionColumn : undefined;
  }

  /**
   * The rows of a read, each with its ETag as the version token, cut back to the selection, and
   * their related rows to theirs.
   */
  private rowsOf(result: ODataReadResult, shape: ReadShape): Row[] {
    return shapeRows(this.withTokens(result.rows, result.etags ?? []), shape);
  }

  /** Puts each row's ETag into the version token field, when the table has one. */
  private withTokens(rows: Row[], etags: readonly (string | undefined)[]): Row[] {
    const { token } = this;
    if (!token) return rows;
    for (const [i, row] of rows.entries()) {
      const etag = etags[i];
      if (etag !== undefined) row[token] = etag;
    }
    return rows;
  }

  /**
   * The paths an exclusion projection is taken from: every stored field (`storedDescriptors`:
   * navigation properties are none) that holds no other field, a collection counting as one
   * field.
   */
  private get leaves(): string[] {
    if (!this._leaves) {
      const stored = this._table.storedDescriptors;
      const collections = stored.filter((fd) => fd.designType === "array").map((fd) => fd.path);
      const paths = stored.map((fd) => fd.path).filter((path) => !under(path, collections));
      this._leaves = paths.filter(
        (path) =>
          collections.includes(path) || !paths.some((other) => other.startsWith(`${path}.`)),
      );
    }
    return this._leaves;
  }

  /**
   * A filter as the table layer hands it over, as the query layer of `@atscript/odata` takes it:
   * each relational predicate the table layer resolved back to `{ nav: { $some | $none: filter } }`,
   * the related table's filter (its own predicates in turn) as its adapter has it. A predicate on a
   * to-many navigation is refused before any request.
   */
  private odataFilter<F extends FilterExpr | undefined>(filter: F, path = ""): F {
    if (!filter || !containsRelationFilter(filter)) return filter;
    const entries = Object.entries(filter).map(([key, value]) => {
      if ((key === "$and" || key === "$or") && Array.isArray(value)) {
        return [key, value.map((child: FilterExpr) => this.odataFilter(child, path))];
      }
      if (key === "$not") return [key, this.odataFilter(value as FilterExpr, path)];
      if (key.startsWith("$") || !hasRelationOp(value)) return [key, value];
      const at = path ? `${path}.${key}` : key;
      const navigation = this.entitySet.navigations.find((nav) => nav.name === key);
      if (!navigation?.filterable || navigation.collection) {
        const why = navigation?.filterable
          ? `"${key}" is a to-many navigation, and only a to-one one is filtered by on the server; read the related set and filter by its key`
          : `the service does not filter by "${key}" (OData v2, or a restriction of the set)`;
        throw new DbError("REL_FILTER_NOT_SUPPORTED", [
          { path: at, message: `Cannot filter by related "${at}" rows: ${why}` },
        ]);
      }
      const ops = Object.entries(value).map(([op, operand]) => [
        op,
        isResolvedRelationFilter(operand)
          ? (operand.target.adapter as ODataAdapter).odataFilter(operand.filter, at)
          : operand,
      ]);
      return [key, Object.fromEntries(ops)];
    });
    return Object.fromEntries(entries) as F;
  }

  /**
   * The read of a query, with the `$with` entries as expansions: each translated by the adapter
   * of its table (one of the same service, see {@link sharesStoreWith}), nested entries included.
   */
  private shapeOf(query: DbQuery): ReadShape {
    const shape = readShapeOf({ ...query, filter: this.odataFilter(query.filter) }, this.context);
    const entries: readonly TResolvedWith[] = query.controls.$with ?? [];
    return withRelations(
      shape,
      entries.map(({ nav, isArray, target, query: related }) => {
        const adapter = target.adapter as ODataAdapter;
        return { nav, isArray, shape: adapter.shapeOf(related) };
      }),
    );
  }

  /** What the table layer hands {@link aggregate}, as the engine's grouped read. */
  private aggregateSpecOf(query: DbQuery): AggregateSpec {
    const { controls } = query;
    const spec: AggregateSpec = {
      entitySet: this.entitySet.name,
      groupBy: [...((controls.$groupBy as string[] | undefined) ?? [])],
      aggregates: (controls.$select?.aggregates ?? []).map((expr) => ({
        fn: expr.$fn,
        field: String(expr.$field),
        alias: resolveAlias(expr),
      })),
    };
    if (query.filter && Object.keys(query.filter).length > 0) {
      spec.filter = this.odataFilter(query.filter);
    }
    const having = controls.$having as FilterExpr | undefined;
    if (having && Object.keys(having).length > 0) spec.having = having;
    const sort = Object.entries((controls.$sort ?? {}) as Record<string, unknown>);
    if (sort.length > 0) {
      spec.orderBy = sort.map(([path, direction]) =>
        direction === -1 ? { path, desc: true } : { path },
      );
    }
    if (typeof controls.$search === "string" && controls.$search !== "") {
      spec.search = controls.$search;
    }
    if (controls.$count) {
      // The number of groups: no group is read.
      spec.count = true;
      spec.top = 0;
      return spec;
    }
    if (typeof controls.$skip === "number" && controls.$skip > 0) spec.skip = controls.$skip;
    if (typeof controls.$limit === "number") spec.top = controls.$limit;
    return spec;
  }

  private countSpecOf(query: DbQuery): ReadSpec {
    const spec: ReadSpec = { entitySet: this.entitySet.name };
    if (query.filter && Object.keys(query.filter).length > 0) {
      spec.filter = this.odataFilter(query.filter);
    }
    return spec;
  }

  private searchShapeOf(text: string, query: DbQuery, indexName: string | undefined): ReadShape {
    if (indexName !== undefined && indexName !== ODATA_SEARCH_INDEX) {
      throw new DbError("INVALID_QUERY", [
        { path: "$index", message: searchIndexNotFoundMessage(indexName) },
      ]);
    }
    const shape = this.shapeOf(query);
    shape.spec.search = text;
    return shape;
  }

  private async readWithCount(
    shape: ReadShape,
    { controls }: DbQuery,
    init: ODataCallInit,
  ): Promise<{ data: Row[]; count: number }> {
    // Without a `$skip` the read is no page: its caller is after the count itself (moost-db asks
    // so for the `$count` of a search), which only the service knows.
    const page = pageRead(shape.spec, this.entitySet.countable || controls.$skip === undefined);
    // The engine asks `/$count` when the service answers the page without its count.
    const result = page.finish(await this.service.read(page.spec, init));
    return { data: this.rowsOf(result, shape), count: result.count };
  }
}
