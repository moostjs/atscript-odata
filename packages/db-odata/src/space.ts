import { DbError, DbSpace, type TDbSpaceOptions, type TGenericLogger } from "@atscript/db";
import {
  createODataSource,
  runOperation,
  runParameters,
  sendsRowToken,
  VERSION_TOKEN,
  withLocale,
  type ODataCallAnswer,
  type ODataCallInit,
  type ODataConnection,
  type ODataNamedRunInput,
  type ODataOperationRef,
  type ODataOperationVerdict,
  type ODataRunInput,
  type ODataRunValue,
  type ODataService,
  type ODataSource,
  type ODataSourceOptions,
  type ODataTypedRunInput,
} from "@atscript/odata";

import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";

import { operationAnswer } from "./errors";
import { refusalIn } from "./refusals";
import { ODataAdapter, sendInit, type ODataAdapterOptions } from "./odata-adapter";
import { sessionKeeper, type ODataSessionOptions } from "./sessions";

/** The options of atscript-db's `DbSpace` an OData space takes. */
type DbSpaceOptions = Pick<TDbSpaceOptions, "logger" | "onClose" | "unwritable">;

type HeadersOf = () => Record<string, string> | Promise<Record<string, string>>;

/** What a call is made with: the headers of the space's `headers` function under those of `init`. */
async function callOf(
  init: ODataAdapterOptions["init"],
  headers: HeadersOf | undefined,
): Promise<ODataCallInit | undefined> {
  const call = await init?.();
  return headers ? { ...call, headers: { ...(await headers()), ...call?.headers } } : call;
}

interface SpaceOptions extends Pick<ODataAdapterOptions, "init">, DbSpaceOptions {
  /**
   * The sessions the space keeps with the service, one per credential the calls send (see
   * `sessionKeeper`): `ttl` and `max`, or `false` for none (every call stateless; writes to an SAP
   * service then fail for want of a session).
   */
  sessions?: ODataSessionOptions | false;
}

/** A live space: the service is read from its `$metadata` by `connect()`. */
export type ODataLiveSpaceOptions = SpaceOptions &
  Omit<ODataSourceOptions, "copies" | "verdicts" | "batch" | "warn" | "headers"> & {
    /**
     * Headers of every call: static ones, or a function called once per table operation (and by
     * `connect()`), as `init` is, whose own headers win. What it returns are credentials like
     * those of `init`: each set of them has a session of its own.
     */
    headers?: Record<string, string> | HeadersOf;
    /** See `ODataSourceOptions.copies`. */
    copies?: ODataSourceOptions["copies"];
    /**
     * `$batch` settings: `maxParts`, how many requests one `$batch` carries at most (default
     * 100). A Moost server never auto-batches: its calls go out as each request makes them, and a
     * `$batch` only where one request holds several independent calls (an operation on several
     * rows, an insert of several rows). `false`: no `$batch` at all, those go one call per row (an
     * operation on several rows as one changeset is refused, `400` `NOT_SUPPORTED`), the space's
     * own `callOperation` too: its services are created with `batch: false`.
     */
    batch?: false | { maxParts?: number };
  };

/** A space over an engine at hand, read from no `$metadata`: for tests and tools. */
export type ODataFixedSpaceOptions = SpaceOptions & {
  /**
   * The OData service whose entity sets are the tables of the space. Created with `batch: false`,
   * it makes no `$batch` (see `ODataLiveSpaceOptions.batch`).
   */
  service: ODataService;
};

export type ODataSpaceOptions = ODataLiveSpaceOptions | ODataFixedSpaceOptions;

/**
 * Refuses a call on rows of a set whose rows belong to an owner (`@db.table.ownedBy` on its type):
 * nothing of the space knows whose rows they are.
 */
function refuseOwnedRows(types: ODataConnection["types"], entitySet: string): void {
  const owned = Object.entries(types).find(([, type]) => {
    const metadata = type?.metadata as ReadonlyMap<string, unknown> | undefined;
    return (
      metadata?.get("db.table") === entitySet &&
      metadata.has("db.table.ownedBy") &&
      !metadata.has("odata.valueHelpService")
    );
  });
  if (!owned) return;
  const message =
    `The rows of "${entitySet}" belong to an owner, and a call of the space does not check whose ` +
    "they are. To call the operation on the rows of any owner, take the table's adapter: " +
    `space.getTable(${owned[0]}).ofAll().dbAdapter.callOperation({ operation, rows })`;
  throw new DbError("OWNER_MISSING", [{ path: "rows", message }]);
}

const notConnected = () =>
  new Error("The OData space is not connected: call `await space.connect()` before `app.init()`");

/**
 * A `DbSpace` over an OData service: its entity sets are its tables. A live space reads the
 * service's `$metadata` with {@link connect}, before the application's controllers are created.
 */
export class ODataSpace extends DbSpace {
  /** The live source; absent on a space over an engine at hand. */
  readonly source?: ODataSource;
  private _connection?: ODataConnection;
  private readonly defaultInit?: ODataAdapterOptions["init"];
  private readonly headers?: HeadersOf;
  private readonly callInit?: ODataAdapterOptions["init"];

  constructor(
    adapterFactory: () => ODataAdapter,
    options: DbSpaceOptions,
    from: {
      source?: ODataSource;
      fixed?: ODataService;
      /** What `connect()` reads the `$metadata` with: the credentials the space was given. */
      connect?: ODataAdapterOptions["init"];
      /** The function giving the headers of every call, `connect()`'s too. */
      headers?: HeadersOf;
      /** What every call is made with: those credentials, the session, the language. */
      call?: ODataAdapterOptions["init"];
    } = {},
  ) {
    super(adapterFactory, options);
    if (from.source) this.source = from.source;
    if (from.fixed) this._connection = { name: "", service: from.fixed, types: {}, fast: true };
    this.defaultInit = from.connect;
    this.headers = from.headers;
    this.callInit = from.call;
  }

  /** The connection, once {@link connect} succeeded (from the start on a fixed space). */
  get connection(): ODataConnection | undefined {
    return this._connection;
  }

  /**
   * The view of a type (`get()` takes it for a view type). A managed view reads through its entry
   * table, the OData adapter having no native views: a projection view only, atscript-db's
   * refusal for any other. Once connected, an owned view of a generated declaration first follows
   * the live entry (`ODataConnection.rebase`): get views after `connect()`, as model-token
   * controllers do at `app.init()`. It is a property, not a method, to take the type of the
   * installed Atscript DB, whatever overloads that version declares.
   */
  override getView: DbSpace["getView"] = (
    type: TAtscriptAnnotatedType,
    logger?: TGenericLogger,
  ) => {
    this._connection?.rebase?.(type);
    return super.getView(type, logger) as never; // the declared type says which view it is
  };

  /** The engine of the connection. @throws Error before the space is connected. */
  get service(): ODataService {
    if (!this._connection) throw notConnected();
    return this._connection.service;
  }

  /**
   * Reads the live `$metadata` and value-help documents, in the language the models were saved
   * in, and makes the generated types live (`createODataSource` of `@atscript/odata`): call it
   * once before `app.init()`, which creates the controllers and binds them to the tables. The
   * read is made with `init`, else with the space's own `init` (the credentials the server is
   * given). Resolves with the same connection ever after. What the live metadata changed against
   * the saved one is logged once as a warning: entity sets gone or allowing fewer writes,
   * properties added, removed or changed.
   *
   * @throws what reading `$metadata` throws: the `ODataError` of a refused or failed read, the
   * parser's `Error` for an answer that is no `$metadata` document.
   */
  async connect(init?: ODataAdapterOptions["init"]): Promise<ODataConnection> {
    if (this._connection) return this._connection;
    const call = await callOf(init ?? this.defaultInit, this.headers);
    this._connection = await this.source!.connect(call && sendInit(call));
    return this._connection;
  }

  /**
   * Why an operation of the build is refused: its verdict when the live service no longer has it
   * (`gone`) or changed it so that the build's calls no longer fit (`incompatible`); `undefined`
   * when it fits. A live space holds the live service to the build: the verdicts are computed
   * once, on `connect()`, when the live `$metadata` differs from the saved one.
   */
  refusalOf(
    operation: ODataOperationRef<any, unknown, unknown>,
  ): ODataOperationVerdict | undefined {
    return refusalIn(this._connection, operation);
  }

  /**
   * Calls an operation of the service by its handle of the model module's `ops`
   * (`runOperation` of `@atscript/odata`), with the space's credentials, the session it keeps for
   * them and its language, as the tables' calls are made: an unbound one, or a bound one (a set's
   * table calls its own with `ODataAdapter.callOperation`). The handle types the call: `params`
   * is required when the operation has a required parameter, `rows` when it is called on rows, and
   * the answer's `value` is its result (one per row on rows). An operation the live service no
   * longer fits is refused first (see {@link refusalOf}); the parameters are validated against
   * the live operation type (the validator's `ValidatorError`). What the call throws, and the
   * error of each row in `failed`, is mapped as the adapter's `callOperation` maps it: a call that
   * sends the caller's version token (a call that writes, on a row with its `__etag`) refused with
   * `412` is that row's version mismatch, for the caller to answer (one row resolves `null`, a
   * row of several is `{ index, error: null }` in `failed`), a row the service has no entity for
   * a `DbError` `NOT_FOUND`, the rest as the tables' calls (`toDbError`).
   *
   * `rows` of a set with an owner (`@db.table.ownedBy`) are refused with `OWNER_MISSING`, before
   * any call: the adapter of `space.getTable(Type).ofAll()` calls an operation on the rows of any
   * owner.
   *
   * @throws Error before the space is connected.
   */
  callOperation<P, R, K>(
    input: ODataTypedRunInput<P, R, K>,
  ): Promise<ODataCallAnswer<ODataRunValue<R, K>> | null> {
    return this.run(input as ODataRunInput) as Promise<ODataCallAnswer<ODataRunValue<R, K>> | null>;
  }

  /**
   * Calls an operation by its name, untyped, as {@link callOperation} calls one by its handle:
   * an operation only the live service has. A bound one names its entity set in `entitySet`.
   *
   * @throws Error before the space is connected.
   */
  callOperationByName(input: ODataNamedRunInput): Promise<ODataCallAnswer | null> {
    return this.run(input as ODataRunInput);
  }

  private async run(input: ODataRunInput): Promise<ODataCallAnswer | null> {
    const connection = this._connection;
    if (!connection) throw notConnected();
    // The entity set of the call: that of the handle, or the one named beside a name.
    const { operation } = input;
    const entitySet = (typeof operation === "string" ? input : operation).entitySet ?? "";
    if (input.rows) refuseOwnedRows(connection.types, entitySet);
    const init = sendInit((await this.callInit?.()) ?? {});
    return operationAnswer(runOperation(connection, input, init), input.rows, {
      // A 412 is the caller's version mismatch only where the call sent the row's own token.
      token: sendsRowToken(connection, input) ? VERSION_TOKEN : undefined,
      entitySet,
      model: connection.service.model,
      // A message about a parameter at its field of the input form.
      parameters: runParameters(connection, input),
    });
  }
}

/**
 * Creates a `DbSpace` over an OData service: `space.getTable(Type)` returns a table that reads the
 * entity set `Type` was generated from (or built from at runtime). A type of one of the service's
 * value-help services (`@odata.valueHelpService`) is read at that service's root, through
 * `service.valueHelpService(…)`, with the space's `init`.
 *
 * The generated types name the service as their `@db.space`: registered under that name with
 * moost-db's `provideDbSpace(space, "sales")`, the space serves model-token controllers
 * (`@TableController(sales.Order, …)`). Never run schema sync over it: the service owns its
 * schema.
 *
 * Live (`baseUrl`, `model`, `types`, …): the tables can be created at import (the controllers'
 * decorators); `connect()` reads the live `$metadata` before `app.init()`. The space holds the
 * live service to the build: an operation of the build the live service no longer fits is
 * refused (`refusalOf`, `callOperation`) and listed in the drift report. An entity set the live
 * service no longer has keeps its table, and every call of it throws a plain `Error` (the
 * server's build no longer fits the service: moost-db answers `500`); the OData controller bases
 * of `@atscript/moost-odata` answer every endpoint of such a table `404` instead.
 *
 * Every call of a table is made with the space's `init` (credentials, a time limit), with the
 * session the space keeps for the credentials it sends, and, when the models name the language
 * they were saved in, with that language as `Accept-Language` (unless `init` names one), so
 * labels and data texts come in one language.
 *
 * `unwritable` is atscript-db's: what a write does with a property it may not set, a create-only
 * one (`@db.writable.create`) in an update or replace, an update-only one (`@db.writable.update`)
 * in a create. `"strip"` (the default) drops it and writes the rest; `"reject"` refuses the write
 * with `FIELD_NOT_WRITABLE` (Moost DB answers `400`), one entry per property.
 */
export function createODataSpace(options: ODataSpaceOptions): ODataSpace {
  const { logger, onClose, unwritable, sessions, init: own } = options;
  const space: DbSpaceOptions = { logger, onClose, unwritable };
  if ("service" in options && options.service) {
    // Whatever headers of its own the engine sends, sessions follow the credentials of `init`.
    const keep = sessions === false ? undefined : sessionKeeper(sessions ?? {}, false);
    const init = keep ? async () => keep((await own?.()) ?? {}) : own;
    const fixed: ODataService = options.service;
    let instance: ODataSpace | undefined;
    const factory = () =>
      new ODataAdapter(fixed, {
        ...(init ? { init } : {}),
        connection: () => instance?.connection,
      });
    instance = new ODataSpace(factory, space, { fixed, connect: own, call: init });
    return instance;
  }
  const {
    logger: _logger,
    onClose: _onClose,
    unwritable: _unwritable,
    sessions: _sessions,
    init: _init,
    onDrift,
    batch,
    headers,
    ...sourceOptions
  } = options as ODataLiveSpaceOptions;
  // A function is asked per operation, not by the transport: the session goes by what it returns.
  const perCall = typeof headers === "function" ? headers : undefined;
  const fixedHeaders = typeof headers === "function" ? undefined : headers;
  const warn = (message: string) => (logger ? logger.warn(message) : console.warn(message));
  const source = createODataSource({
    ...sourceOptions,
    ...(fixedHeaders ? { headers: fixedHeaders } : {}),
    // Never the browser's auto-batching: its `$batch` goes out after the calls were made, and the
    // calls of concurrent requests would wait for each other.
    batch: batch === false ? false : { ...batch, auto: false },
    onDrift: onDrift ?? ((_drift, message) => warn(message)),
    // The server holds the live service to its build: its operations get verdicts.
    verdicts: true,
    // What the engine logs (a draft it could not discard) goes to the space's logger.
    warn,
  });
  const { language } = source;
  const keep = sessions === false ? undefined : sessionKeeper(sessions ?? {}, !!fixedHeaders);
  const init = async (): Promise<ODataCallInit> => {
    const call = withLocale((await callOf(own, perCall)) ?? {}, language);
    return keep ? keep(call) : call;
  };
  let instance: ODataSpace | undefined;
  const factory = () =>
    new ODataAdapter(() => instance?.connection?.service, {
      init,
      ...(sourceOptions.model ? { saved: sourceOptions.model } : {}),
      connection: () => instance?.connection,
    });
  instance = new ODataSpace(factory, space, {
    source,
    connect: own,
    ...(perCall ? { headers: perCall } : {}),
    call: init,
  });
  return instance;
}
