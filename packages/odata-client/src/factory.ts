import { viewEntryType, type THostComputeFn } from "@atscript/db/meta";
import {
  Client,
  TransportError,
  type AtscriptClientShape,
  type ClientLike,
  type ClientOptions,
  type WriteOf,
} from "@atscript/db-client";
import {
  createODataSource,
  runParameters,
  type BuiltTypes,
  type ODataCallAnswer,
  type ODataCallInit,
  type ODataConnection,
  type ODataOperationRef,
  type ODataRunInput,
  type ODataService,
  type ODataSource,
  type ODataSourceOptions,
  type ODataTypedCallInput,
  type ServicePlan,
} from "@atscript/odata";
import { isAnnotatedType, type TAtscriptAnnotatedType } from "@atscript/typescript/utils";

import { createClientBatch, type ODataClientBatch, type ODataClientCallOptions } from "./batch";
import {
  actsForSeveral,
  callInit,
  ODataClient,
  shareSession,
  sharedSession,
  type ODataClientTarget,
} from "./client";
import { notFound, toClientError, unlessAborted } from "./errors";
import {
  callOperation,
  runEntitySet,
  type ODataOperationCallOptions,
  type ODataOperationName,
  type ODataUntypedCallInput,
} from "./operations";
import {
  clientView,
  missingComputation,
  servedView,
  viewNameOf,
  type ODataClientView,
} from "./views";

/** The URL prefix OData entity sets are addressed under unless the factory is given another. */
export const DEFAULT_ODATA_PREFIX = "/odata";

/**
 * A service of the factory read live: its `$metadata` (and value-help documents) are read before
 * the first call of any of its clients, and the generated module's classes are the live
 * declarations from then on (see `createODataSource` of `@atscript/odata`):
 *
 * ```ts
 * { baseUrl: "/sap/opu/odata/sap/ZSALES_SRV", query: { "sap-client": "100" }, model, types: sales }
 * ```
 *
 * `name` defaults to the name the model module was generated with. Without `model` and `types`
 * the types are built from the live document (runtime-only: no TypeScript types).
 *
 * The browser runs on whatever the live service has: it computes no drift report, holds no
 * operation verdicts and logs nothing about a change; code that uses a property or an operation
 * the live service dropped fails at runtime.
 *
 * Its calls are auto-batched (`batch.auto` of the service options, on here by default): the
 * calls of one synchronous pass go out as one `$batch`, unless the service's `$metadata` says
 * `Capabilities.BatchSupported` is false or the service answers a `$batch` `404`, `405` or `501`.
 * `batch: false` turns it off for the service. Off too without a browser when `headers` is a
 * function, or the factory's `call.headers` hold credentials, and no `session` is given: the calls
 * of a pass may then act for different users.
 */
export type LiveServiceRegistration = Omit<ODataSourceOptions, "onDrift" | "verdicts" | "batch"> & {
  /**
   * `$batch` settings: `maxParts` (default 100), `auto` (default `true`, see above). `false`: no
   * `$batch` unless one is asked for: every call goes out alone (unless it is given a batch of
   * `createBatch()`), an action on several rows one call per row (refused when it is applied all
   * or none, grouping `changeSet`), an array insert one create per row. The registration's
   * services (its value-help services too) are created with the engine's `batch: false`, so its
   * clients make no `$batch` of their own either. A call's own `{ batch: false }` sends that call
   * alone.
   */
  batch?: false | ODataSourceOptions["batch"];
};

/**
 * A service once read, as `connect()` resolves with it: the engine, the live types, `plan` and
 * `fast` of the `ODataConnection` of `@atscript/odata`, and no drift report or verdicts.
 */
export type LiveServiceConnection = Omit<ODataConnection, "drift" | "refusals">;

/**
 * A service whose engine and types are at hand, read from no `$metadata`: for tests and tools.
 * An application registers its services live ({@link LiveServiceRegistration}).
 */
export interface FixedServiceRegistration {
  /**
   * The name of the service in URLs: `<prefix>/<name>/<EntitySet>`. Use the name the types were
   * generated with (`@db.space`).
   */
  name: string;
  service: ODataService;
  /**
   * The annotated types of the service's entity sets: the exports of the generated `.as` module
   * (`import * as sales from "./sales.as"`), the `types` of `buildServiceTypes`, or its whole
   * result. Entries that are not entity set types (`@db.table`) serve no URL; the operation types
   * (`<Name>Params`) among them are the forms of the service's operations.
   */
  types: Record<string, unknown>;
}

/** One OData service a client factory serves. */
export type ClientServiceRegistration = LiveServiceRegistration | FixedServiceRegistration;

/**
 * The options atscript-ui passes to a client factory (its `ClientFactoryOptions`, restated so
 * this package does not depend on `@atscript/ui`).
 */
export type ODataClientFactoryCallOptions = Pick<ClientOptions, "metaKey" | "metaStore"> & {
  locale?: string;
};

export interface ODataClientFactoryOptions {
  services: ClientServiceRegistration[];
  /** Default {@link DEFAULT_ODATA_PREFIX}. A trailing slash is ignored. */
  prefix?: string;
  /**
   * Creates the client of every URL that is not an entity set of a registered service. Default:
   * a plain `@atscript/db-client` `Client`, so one application mixes OData and atscript-db
   * backends. Any `ClientLike` will do, as for atscript-ui's own factories.
   */
  fallback?: (url: string, options?: ODataClientFactoryCallOptions) => ClientLike;
  /**
   * What to do with the locale atscript-ui asks a client for: `accept-language` (default) sends
   * it as `Accept-Language` with every OData call, `ignore` leaves the language to the service
   * (its transport headers, `sap-language`, the logon language).
   */
  locale?: "accept-language" | "ignore";
  /** For every client: see `ODataClientOptions.queryLimit`. */
  queryLimit?: number;
  /** For every client: see `ODataClientOptions.call`. */
  call?: ODataCallInit;
}

/**
 * A client factory for atscript-ui (`setDefaultClientFactory`, a table's `clientFactory`). Its
 * clients take {@link ODataClientCallOptions}; a fallback client ignores `batch`.
 */
export interface ODataClientFactory {
  /**
   * The client of a URL: an {@link ODataClient} for an entity set of a registered service, the
   * fallback's client for any other. Generic like atscript-ui's `TypedClientFactory`:
   * `odata<typeof sales.Order>(url)` is typed by the model, which nothing checks at runtime;
   * `W` types the writes (default `WriteOf<T>`: a `@db.view.writable` view's table, else `T`).
   * Prefer {@link ODataClientFactory.client}, which takes the URL from the type.
   */
  <T extends AtscriptClientShape = AtscriptClientShape, W extends AtscriptClientShape = WriteOf<T>>(
    url: string,
    options?: ODataClientFactoryCallOptions,
  ): ClientLike<T, W, ODataClientCallOptions>;
  /**
   * The client of the entity set a generated type is of (`odata.client(sales.Order)`), typed by
   * it: its URL is {@link ODataClientFactory.urlOf} the type. A type of a value-help service
   * (`@odata.valueHelpService`) gets the client of that service's entity set. A thin view of an
   * entity set's type (see `urlOf`) gets a client that reads the entity set as the view: its
   * `@db.compute.host` fields computed by {@link ODataClientFactory.computeHost}, its writes (a
   * `@db.view.writable` view) sent to the entity set without them. `W` types the writes, by
   * default `WriteOf<T>`: a writable view's entity set type (the `static __write` of its generated
   * class), so `odata.client(CoffeeRow)` writes `Coffee`; any other type writes itself.
   *
   * @throws Error for a type that is no entity set of a registered service (see `urlOf`), and for
   * a view the browser cannot read.
   */
  client<
    T extends TAtscriptAnnotatedType & AtscriptClientShape,
    W extends AtscriptClientShape = WriteOf<T>,
  >(
    type: T,
    options?: ODataClientFactoryCallOptions,
  ): ODataClient<T, W>;
  /**
   * The URL of the entity set a generated type is of: the one the factory serves it at, under the
   * name of the registration that holds it; for a live service not connected yet, read from its
   * own metadata: the service (`@db.space`), the entity set (`@db.table`) and, for a type of a
   * value-help service, `@odata.valueHelpService`. What atscript-ui components take as `url`.
   *
   * A view (`@db.view.for E`) is served at `<prefix>/<service>/<view name>` (its `@db.view`, else
   * its declaration name; the service is E's registration), and its URL is written into it as
   * `db.http.path`. The browser reads a thin view only: it extends E (every field of E, as the
   * same field), adds only `@db.compute.host` (or `@db.ignore`) fields, and has no joins,
   * `@db.view.filter`, `@db.view.having` or `@db.view.materialized`. An `annotate … as` copy of a
   * view is served as that view, as a copy of an entity set's type is served as its set: the
   * view's URL, client (typed and described by the view) and computation.
   *
   * @throws Error for a type that is no entity set type (no `@db.table`), one of a service this
   * factory does not register, and, once its service is connected, one of an entity set the live
   * service does not have; for a view the browser cannot read, one of a value-help service's set,
   * and one named as an entity set of its service or as another view of it.
   */
  urlOf(type: TAtscriptAnnotatedType): string;
  /**
   * The URL of an entity set of a registered service, or of one of its value-help services
   * (`@odata.valueHelpService`), or `undefined` when it is not served. Before a live service is
   * connected, the URL its entity set would have.
   */
  urlOf(service: string, entitySet: string, valueHelpService?: string): string | undefined;
  /**
   * The service and entity set a URL addresses, or `undefined` for a URL of the fallback. A view's
   * URL addresses its entity set, and names the view in `view`.
   */
  resolve(
    url: string,
  ): { service: string; entitySet: string; valueHelpService?: string; view?: string } | undefined;
  /**
   * Registers the computation of a view's `@db.compute.host` fields, as a Moost server's
   * controller implements `computeHost`: after every read of the view (`query`, `pages`, `one`,
   * the row `insert` returns), `compute(rows, ctx)` fills `ctx.fields`, the host fields the read
   * serves (those its `$select` names, all of them without one), on the rows in place; the inputs
   * read only for them are taken out again, but for the key, which every row keeps, and so is any
   * host field the read does not serve. `rows` are `Partial` of the view's row: only what the
   * read selected is in them. Not called for `count`, `aggregate` or the rows of `$with`. What it
   * throws is the read's error; for the row `insert` returns, the entity stays created and the
   * result comes without `row` (a `console.warn` says why). A view with host fields is read only
   * once they have a computation: every call of its client rejects with an `Error` until then.
   *
   * ```ts
   * odata.computeHost(CoffeeRow, async (rows, ctx) => {
   *   if (!ctx.fields.has("soldKg")) return;
   *   // fill row.soldKg on each row
   * });
   * ```
   *
   * @throws Error for a type that is no view the browser reads (see `urlOf`), a view without
   * `@db.compute.host` fields, and one registered already.
   */
  computeHost<V extends TAtscriptAnnotatedType & AtscriptClientShape>(
    view: V,
    compute: THostComputeFn<Partial<ViewRow<V>>>,
  ): void;
  /**
   * Connects the live services (all, or the one named) now: reads their `$metadata` and makes
   * the generated types live. Call it before the app mounts, so every type an app hands to
   * Atscript UI is the live one; the clients would connect on their first call anyway. Resolves
   * with the connections by service name.
   *
   * @throws what a client call throws for the same failure: `ClientError` when the service
   * refuses the read (401 for a login page), `TransportError` when it cannot be reached or
   * answers no `$metadata` document.
   */
  connect(service?: string): Promise<Record<string, LiveServiceConnection>>;
  /**
   * Calls an operation of a registered service, typed by its handle of the model module's `ops`:
   * `call(ops.GetPrice, { params })`, on rows `call(ops.OrderSet.ReleaseOrder, { row, params })`
   * (the row's key, and its `__etag` as read). The handle alone types the call: `params` is
   * required when the operation has a required parameter, `row` when it is called on rows. An
   * operation only the live service has is called with {@link ODataClientFactory.callByName}.
   * The service is connected first. The operation is
   * found in the live service by the handle's name and binding, and its parameters are validated
   * against its live `<Name>Params` type: a handle of an operation the live service no longer has
   * fails (`ClientError` 400, `UNKNOWN_OPERATION` on the entry). `extra` (OData v2 only) sends
   * parameters the operation does not declare, untyped.
   *
   * Answers `{ value, message?, messages?, details? }`, `value` what the operation returned (for
   * the row). Fails as the clients' calls fail: `ClientValidationError` for invalid parameters,
   * before any call; on the row's own token, a `412` is a `VersionMismatchError` with the entity's
   * current token (a 404 when it is gone); without one the ETag is read first (last-write-wins).
   *
   * Calls go with the factory's `call` defaults and the session the service's clients share;
   * `opts.locale` is sent as `Accept-Language`, as the clients send atscript-ui's locale (the
   * registration's `language` is the `$metadata`'s only).
   */
  call<P, R, K>(
    operation: ODataOperationRef<P, R, K>,
    ...input: CallArgs<NoInfer<ODataTypedCallInput<P, K>>>
  ): Promise<ODataCallAnswer<R>>;
  /**
   * Calls an operation by its name, untyped: one the build does not know (only the live service
   * has it) or one of a registration without a model. A name (`"Ns.release"` for a v4 bound
   * operation, the import name otherwise) names an operation of the factory's only service, the
   * entity set of a bound one in `input.entitySet`; with several services, pass
   * `{ service, operation, entitySet? }`. An operation of the build is called with `call` and its
   * handle, which types it.
   *
   * @throws Error for a name when several services are registered, and for a service that is not.
   */
  callByName(
    operation: string | ODataOperationName,
    input?: ODataUntypedCallInput,
    opts?: ODataOperationCallOptions,
  ): Promise<ODataCallAnswer>;
  /**
   * A new batch of a registered service (the name may be left out when only one is registered):
   * the calls of its clients given `{ batch }`, or `{ batch: batch.changeset() }` for writes
   * applied all or none, go out as one `$batch` when `batch.send()` is called. Each call returns
   * its usual promise, which settles as the call alone would. See {@link ODataClientBatch}.
   *
   * @throws Error without a name when several services are registered, and for a service that is
   * not.
   */
  createBatch(service?: string): ODataClientBatch;
}

/** The row type of a generated class: `CoffeeRow` for `typeof CoffeeRow`. */
type ViewRow<V> = V extends new () => infer R ? R : Record<string, unknown>;

/**
 * What a typed `call` takes after the handle: the input `I`, required when the operation has a
 * required parameter or is called on rows, and the call's options.
 */
type CallArgs<I> = {} extends I
  ? [input?: I, opts?: ODataOperationCallOptions]
  : [input: I, opts?: ODataOperationCallOptions];

interface Target {
  service: ODataService;
  entitySet: string;
  /** The value-help service of the registered service the entity set is in. */
  valueHelpService?: string;
  type: TAtscriptAnnotatedType;
  url: string;
}

const HTTP_PATH = "db.http.path";

/** The entity set a generated type is of, read from its metadata: none for a type of no set. */
function entitySetOf(
  type: TAtscriptAnnotatedType,
): { service: unknown; entitySet: string; valueHelpService: string | undefined } | undefined {
  const metadata = type.metadata as ReadonlyMap<string, unknown>;
  const entitySet = metadata.get("db.table");
  if (typeof entitySet !== "string") return undefined;
  const declared = metadata.get("odata.valueHelpService");
  return {
    service: metadata.get("db.space"),
    entitySet,
    valueHelpService: typeof declared === "string" ? declared : undefined,
  };
}

/** The key of a target among those of its registration: the URL segments after the name. */
function targetKey(entitySet: string, valueHelpService?: string): string {
  return valueHelpService === undefined ? entitySet : `${valueHelpService}\u0000${entitySet}`;
}

/**
 * The entity set types of a service, with the engine each is read through: the service, or for a
 * type of a value-help service (`@odata.valueHelpService`) the engine of that service.
 */
function entitySetTypes(
  name: string,
  service: ODataService,
  source: Record<string, unknown>,
): Map<string, Target> {
  // The result of `buildServiceTypes` holds the types under `types`.
  if (
    "plan" in source &&
    typeof source.types === "object" &&
    source.types !== null &&
    !isAnnotatedType(source.types)
  ) {
    source = source.types as Record<string, unknown>;
  }
  const types = new Map<string, Target>();
  for (const candidate of Object.values(source)) {
    if (!isAnnotatedType(candidate)) continue;
    const set = entitySetOf(candidate);
    if (!set) continue;
    const { entitySet, valueHelpService } = set;
    const engine =
      valueHelpService === undefined ? service : service.valueHelpService(valueHelpService);
    if (!engine) {
      throw new Error(
        `Service "${name}": the type "${candidate.id ?? entitySet}" is of value-help service "${valueHelpService}", which the service model does not have. Create the service from the model module generated with the types, which holds its value-help services.`,
      );
    }
    if (!Object.hasOwn(engine.model.entitySets, entitySet)) {
      throw new Error(
        `Service "${name}": the type "${candidate.id ?? entitySet}" is for entity set "${entitySet}", which the service model does not have. Were the types generated from another service?`,
      );
    }
    const key = targetKey(entitySet, valueHelpService);
    const known = types.get(key);
    if (known && known.type !== candidate) {
      throw new Error(`Service "${name}": two types are registered for entity set "${entitySet}"`);
    }
    types.set(key, { service: engine, entitySet, valueHelpService, type: candidate, url: "" });
  }
  return types;
}

/** The declarations of a fixed registration's types: the operation types among them. */
function declarationsOf(source: Record<string, unknown>): {
  types: BuiltTypes;
  plan?: ServicePlan;
} {
  const built = "plan" in source && typeof source.types === "object" && source.types !== null;
  const types: BuiltTypes = {};
  for (const [name, value] of Object.entries(built ? (source.types as object) : source)) {
    if (isAnnotatedType(value)) types[name] = value;
  }
  return built ? { types, plan: source.plan as ServicePlan } : { types };
}

/** A view of an entity set of a registered service, as the factory serves it. */
interface View {
  type: TAtscriptAnnotatedType;
  entitySet: string;
  url: string;
  /** What the thin check found on first sight (`clientView`). */
  checked: ODataClientView;
  compute?: THostComputeFn;
  /** Checked again against the live entry, with its computation: what its clients read by. */
  live?: ODataClientView;
}

/** A registered service: its targets once known, and the source a live one is read through. */
interface Registered {
  name: string;
  source?: ODataSource;
  targets?: Map<string, Target>;
  connection?: LiveServiceConnection;
  /** The views served so far, by name. */
  views: Map<string, View>;
  /** The `annotate … as` copies of its views seen so far (each served as its view). */
  copies: Set<TAtscriptAnnotatedType>;
}

/** Whether the models of a live service were generated with an entity set. */
function isSaved(entry: Registered, entitySet: string, valueHelpService?: string): boolean {
  const saved = entry.source?.model;
  const model =
    valueHelpService === undefined ? saved : saved?.valueHelpServices?.[valueHelpService]?.model;
  return model !== undefined && Object.hasOwn(model.entitySets, entitySet);
}

function isFixed(
  registration: ClientServiceRegistration,
): registration is FixedServiceRegistration {
  return "service" in registration && registration.service !== undefined;
}

/**
 * Creates the client factory atscript-ui routes through. A URL of the form
 * `<prefix>/<serviceName>/<EntitySet>` gets a {@link ODataClient} for that entity set; every other
 * URL goes to `fallback`.
 *
 * A live service ({@link LiveServiceRegistration}) is read on the first call of any of its
 * clients, or by `connect()`: its `$metadata` and value-help documents, in the language the
 * models were saved in, and its generated module's classes become the live declarations. Until
 * then a URL of the service gets a client that connects first. The URL of an entity set of a live
 * service never goes to `fallback`: the client of one the live service does not have, made before
 * or after the connect, answers every call with a `ClientError` 404 (`NOT_FOUND`), moost-db's
 * body, as a Moost server answers it. A failed read is not kept: the next call reads again.
 *
 * Once a service's types are known, the factory writes each entity set's URL into its type as
 * `db.http.path`. That is how atscript-ui finds the target of a foreign key or of a
 * `@ui.valueHelp` binding, both in a served `/meta` type and in a compiled type used directly. A
 * type can carry one URL only: a type object registered with a second factory under another
 * prefix or service name is re-pointed to that one.
 *
 * The calls of a live service's clients are auto-batched: those of one synchronous pass go out as
 * one `$batch` (see {@link LiveServiceRegistration}); `createBatch()` groups calls on purpose.
 *
 * The entity set types of the value-help services of a registered service (generated from its
 * `Common.ValueListReferences` documents, `@odata.valueHelpService`) are registered with it: a
 * URL `<prefix>/<serviceName>/<valueHelpService>/<EntitySet>` (each segment URI-encoded) gets a
 * client that reads the set at the value-help service's root, through
 * `service.valueHelpService(…)`, with the session of the registered service.
 *
 * A thin view of an entity set's type (`@db.view.for`, see `urlOf`) is served at
 * `<prefix>/<serviceName>/<view name>` once the factory has seen it (`urlOf`, `client`,
 * `computeHost`): its client reads the entity set as the view (keys, version token, relations and
 * actions are the entity set's), computes its `@db.compute.host` fields after each read with the
 * function `computeHost` registered, and refuses them in a filter, a sort or a grouped read
 * (`ClientError` 400 `FIELD_HOST_COMPUTED`, as moost-db). A `@db.view.writable` view writes to the
 * entity set, every row without the view's own fields; any other view refuses writes (400
 * `NOT_SUPPORTED`). An owned view follows its entity set's live type (`ODataConnection.rebase`).
 *
 * @throws Error for a service registered twice, and for fixed types that do not belong to the
 * service they are registered with.
 */
export function createODataClientFactory(options: ODataClientFactoryOptions): ODataClientFactory {
  const prefix = (options.prefix ?? DEFAULT_ODATA_PREFIX).replace(/\/+$/, "");
  const fallback = options.fallback ?? ((url, callOptions) => new Client(url, callOptions));
  const sendLocale = options.locale !== "ignore";
  const registered = new Map<string, Registered>();

  const urlFor = (name: string, entitySet: string, valueHelpService?: string) =>
    [prefix, ...[name, valueHelpService ?? [], entitySet].flat().map(encodeURIComponent)].join("/");

  /** The targets of a service's types, with their URLs written into the types. */
  const targetsOf = (name: string, service: ODataService, types: Record<string, unknown>) => {
    const targets = entitySetTypes(name, service, types);
    for (const target of targets.values()) {
      const { entitySet, valueHelpService, type } = target;
      target.url = urlFor(name, entitySet, valueHelpService);
      const metadata = type.metadata as Map<string, unknown>;
      if (metadata.get(HTTP_PATH) !== target.url) metadata.set(HTTP_PATH, target.url);
      if (valueHelpService !== undefined) {
        // Its reads go with the session of the service that references it.
        const session = sharedSession(service);
        if (session) shareSession(target.service, session);
      }
    }
    return targets;
  };

  for (const registration of options.services) {
    let entry: Registered;
    if (isFixed(registration)) {
      entry = {
        name: registration.name,
        targets: targetsOf(registration.name, registration.service, registration.types),
        views: new Map(),
        copies: new Set(),
      };
      entry.connection = {
        name: entry.name,
        service: registration.service,
        ...declarationsOf(registration.types),
        fast: true,
      };
    } else {
      // The browser asks for no drift report and no verdicts, even of a registration naming them.
      const {
        onDrift: _onDrift,
        verdicts: _verdicts,
        batch,
        ...live
      } = registration as LiveServiceRegistration &
        Pick<ODataSourceOptions, "onDrift" | "verdicts">;
      // Auto-batching is the browser's default, as UI5's: the calls of one user. On a server whose
      // calls may act for several (no session says for whom), a pass would go out with the headers
      // of one of them.
      const session = options.call?.session ?? live.session;
      const auto =
        session !== undefined ||
        !actsForSeveral(typeof live.headers === "function", options.call?.headers);
      const source = createODataSource({
        ...live,
        batch: batch === false ? false : { auto, ...batch },
      });
      entry = { name: source.name, source, views: new Map(), copies: new Set() };
    }
    if (registered.has(entry.name)) throw new Error(`Service "${entry.name}" is registered twice`);
    registered.set(entry.name, entry);
  }

  /**
   * Connects a live service and finds its targets; a fixed one has them. `signal` is that of the
   * call that waits: a read of the live documents every waiting call has given up is cancelled. The
   * read serves all of them, so nothing else of a call goes with it.
   */
  async function connected(entry: Registered, signal?: AbortSignal): Promise<Map<string, Target>> {
    if (entry.targets) return entry.targets;
    let connection: LiveServiceConnection;
    try {
      connection = await entry.source!.connect({ signal });
    } catch (error) {
      const mapped = toClientError(error);
      throw mapped === error
        ? new TransportError(
            "GET",
            `${entry.name}/$metadata`,
            error instanceof Error ? error.message : String(error),
            error,
          )
        : mapped;
    }
    entry.targets ??= targetsOf(entry.name, connection.service, connection.types);
    entry.connection = connection;
    // The views follow the live types of their entity sets.
    for (const view of entry.views.values()) connection.rebase?.(view.type);
    for (const copy of entry.copies) connection.rebase?.(copy);
    return entry.targets;
  }

  const find = (
    url: string,
  ):
    | { entry: Registered; entitySet: string; valueHelpService?: string; view?: View }
    | undefined => {
    if (!url.startsWith(`${prefix}/`)) return undefined;
    const segments = url
      .slice(prefix.length + 1)
      .replace(/\/+$/, "")
      .split("/");
    if (segments.length !== 2 && segments.length !== 3) return undefined;
    let decoded: string[];
    try {
      decoded = segments.map((segment) => decodeURIComponent(segment));
    } catch {
      return undefined;
    }
    const [name, ...rest] = decoded as [string, ...string[]];
    const entry = registered.get(name);
    if (!entry) return undefined;
    // A view's name is no entity set's of the service (refused when the view is served).
    const view = rest.length === 1 ? entry.views.get(rest[0]!) : undefined;
    if (view) return { entry, entitySet: view.entitySet, view };
    const entitySet = rest.at(-1)!;
    const valueHelpService = rest.length === 2 ? rest[0] : undefined;
    // Every entity set URL of a live service is its own, connected or not: the client of a set it
    // does not have answers 404. A fixed service answers only for the sets it was registered with.
    if (!entry.source && !entry.targets?.has(targetKey(entitySet, valueHelpService)))
      return undefined;
    return valueHelpService === undefined
      ? { entry, entitySet }
      : { entry, entitySet, valueHelpService };
  };

  const factory = ((url, callOptions) => {
    const found = find(url);
    if (!found) return callOptions === undefined ? fallback(url) : fallback(url, callOptions);
    const { entry, entitySet, valueHelpService, view } = found;
    const key = targetKey(entitySet, valueHelpService);
    const common = {
      entitySet,
      url: view?.url ?? urlFor(entry.name, entitySet, valueHelpService),
      locale: sendLocale ? callOptions?.locale : undefined,
      queryLimit: options.queryLimit,
      call: options.call,
    };
    const clientTarget = (target: Target): ODataClientTarget => ({
      service: target.service,
      type: target.type,
      // The service's operations are the actions of its own sets, not of its value-help services.
      operations: target.valueHelpService === undefined ? entry.connection : undefined,
    });
    const known = view ? undefined : entry.targets?.get(key);
    if (known) return new ODataClient({ ...common, ...clientTarget(known) });
    return new ODataClient({
      ...common,
      connect: async ({ signal }) => {
        const target = (await connected(entry, signal)).get(key);
        // What a Moost server answers for a set the live service no longer has.
        if (!target) throw notFound();
        if (!view) return clientTarget(target);
        // Checked again against the live entry. Without its computation the client stays
        // unconnected, as moost-db's controller fails to construct: the next call looks again.
        if (!view.live) {
          const read = clientView(view.type, target.type, view.compute);
          const missing = missingComputation(read, view.type);
          if (missing) throw missing;
          view.live = read;
        }
        return { ...clientTarget(target), type: view.type, view: view.live };
      },
    });
  }) as ODataClientFactory;
  /** The URL of an entity set of a registered service: none for one its known targets lack. */
  const urlOfSet = (entry: Registered, entitySet: string, valueHelpService?: string) =>
    entry.targets
      ? entry.targets.get(targetKey(entitySet, valueHelpService))?.url
      : urlFor(entry.name, entitySet, valueHelpService);
  /**
   * The registration, entity set and URL of the entity set a generated type is of: those of the
   * registered target the type is, else (a live service not connected yet) read from its
   * metadata, `@db.space` naming the service.
   */
  const setOf = (
    type: TAtscriptAnnotatedType,
    label: string,
  ): { entry: Registered; entitySet: string; valueHelpService?: string; url: string } => {
    for (const entry of registered.values()) {
      for (const target of entry.targets?.values() ?? []) {
        if (target.type === type) return { entry, ...target };
      }
    }
    const set = isAnnotatedType(type) ? entitySetOf(type) : undefined;
    if (!set) {
      throw new Error(
        `${label}: not the type of an entity set (no @db.table); pass an entity set type of the generated .as module`,
      );
    }
    const { service, entitySet, valueHelpService } = set;
    const entry = typeof service === "string" ? registered.get(service) : undefined;
    if (!entry) {
      throw new Error(
        `${label}: the type is of service "${String(service)}", which this factory does not register (registered: ${[...registered.keys()].map((name) => `"${name}"`).join(", ")})`,
      );
    }
    // The type of a set the live service dropped keeps its URL: its client answers 404.
    const url = isSaved(entry, entitySet, valueHelpService)
      ? urlFor(entry.name, entitySet, valueHelpService)
      : urlOfSet(entry, entitySet, valueHelpService);
    if (url === undefined) {
      const where =
        valueHelpService === undefined ? "" : ` (value-help service "${valueHelpService}")`;
      throw new Error(
        `${label}: service "${entry.name}" has no entity set "${entitySet}"${where}; the live service may have dropped it`,
      );
    }
    return {
      entry,
      entitySet,
      ...(valueHelpService === undefined ? {} : { valueHelpService }),
      url,
    };
  };
  /**
   * The view a type is, served, and its registration: once, on first sight, at
   * `<prefix>/<service>/<name>` (written into the type as `db.http.path`), after the thin check
   * (`clientView`); live once its service is.
   */
  const served = (
    type: TAtscriptAnnotatedType,
    label: string,
  ): { entry: Registered; view: View } => {
    const name = viewNameOf(type);
    for (const entry of registered.values()) {
      const known = entry.views.get(name);
      if (known?.type === type) return { entry, view: known };
    }
    const entryType = viewEntryType(type)!;
    const set = setOf(entryType, label);
    const { entry, entitySet } = set;
    if (set.valueHelpService !== undefined) {
      throw new Error(
        `${label}: its entity set "${entitySet}" is of value-help service "${set.valueHelpService}"; the browser reads views of a service's own entity sets`,
      );
    }
    const sets = entry.connection?.service.model.entitySets ?? entry.source?.model?.entitySets;
    if (sets && Object.hasOwn(sets, name)) {
      throw new Error(
        `${label}: service "${entry.name}" has an entity set "${name}"; give the view another name (@db.view)`,
      );
    }
    if (entry.views.has(name)) {
      throw new Error(`${label}: service "${entry.name}" serves another view named "${name}"`);
    }
    entry.connection?.rebase?.(type);
    const checked = clientView(type, entryType);
    const view: View = { type, entitySet, url: urlFor(entry.name, name), checked };
    const metadata = type.metadata as Map<string, unknown>;
    if (metadata.get(HTTP_PATH) !== view.url) metadata.set(HTTP_PATH, view.url);
    entry.views.set(name, view);
    return { entry, view };
  };
  /**
   * The view a type is ({@link served}). An `annotate … as` copy of a view is served as that view
   * (`servedView`): its URL, its client and its computation; the copy follows the live entity set
   * as the view does.
   */
  const viewOf = (type: TAtscriptAnnotatedType, label: string): View => {
    const source = servedView(type);
    const { entry, view } = served(source, label);
    if (source !== type && !entry.copies.has(type)) {
      entry.copies.add(type);
      entry.connection?.rebase?.(type);
    }
    return view;
  };
  /** The URL of the entity set a generated type is of, or of the view it is. */
  const urlOfType = (type: TAtscriptAnnotatedType): string => {
    const annotated = isAnnotatedType(type);
    const set = annotated ? entitySetOf(type)?.entitySet : undefined;
    const label = `urlOf(${(annotated && type.id) || (set ?? "type")})`;
    if (annotated && viewEntryType(type)) return viewOf(type, label).url;
    return setOf(type, label).url;
  };
  factory.urlOf = ((
    serviceOrType: string | TAtscriptAnnotatedType,
    entitySet?: string,
    valueHelpService?: string,
  ) => {
    if (typeof serviceOrType !== "string") return urlOfType(serviceOrType);
    const entry = registered.get(serviceOrType);
    return entry && urlOfSet(entry, entitySet!, valueHelpService);
  }) as ODataClientFactory["urlOf"];
  factory.client = ((type, callOptions) =>
    factory(urlOfType(type), callOptions)) as ODataClientFactory["client"];
  factory.resolve = (url) => {
    const found = find(url);
    if (!found) return undefined;
    const { entry, entitySet, valueHelpService, view } = found;
    if (view) return { service: entry.name, entitySet, view: viewNameOf(view.type) };
    return valueHelpService === undefined
      ? { service: entry.name, entitySet }
      : { service: entry.name, entitySet, valueHelpService };
  };
  factory.computeHost = (type, compute) => {
    const label = `computeHost(${(isAnnotatedType(type) && type.id) || "type"})`;
    if (!isAnnotatedType(type) || !viewEntryType(type)) {
      throw new Error(
        `${label}: not a view (no @db.view.for); pass a view of an entity set's type`,
      );
    }
    const view = viewOf(type, label);
    if (view.checked.hosts.size === 0) {
      throw new Error(`${label}: "${viewNameOf(type)}" declares no @db.compute.host field`);
    }
    if (view.compute) throw new Error(`${label}: the view's computation is registered already`);
    // The rows it gets are the view's, as typed by the registration.
    view.compute = compute as unknown as THostComputeFn;
  };
  /**
   * Calls an operation of a registered service: by its handle of `ops`, which names its form
   * (`call`), or by its name and binding (`callByName`).
   */
  const callOn = async (
    service: string,
    named: Pick<ODataRunInput, "operation" | "entitySet">,
    input: ODataUntypedCallInput = {},
    opts?: ODataOperationCallOptions,
  ): Promise<ODataCallAnswer> => {
    const entry = registered.get(service);
    if (!entry) throw new Error(`No service "${service}" is registered`);
    try {
      const signal = opts?.signal;
      await unlessAborted(connected(entry, signal), signal, `${entry.name}/$metadata`);
    } catch (error) {
      throw toClientError(error);
    }
    const connection = entry.connection!;
    const { params, extra, row } = input;
    const run: ODataRunInput = {
      ...named,
      ...(row ? { rows: [row as Record<string, unknown>] } : {}),
      ...(params ? { params } : {}),
      ...(extra ? { extra } : {}),
    };
    const locale = sendLocale ? opts?.locale : undefined;
    const init = callInit(options.call ?? {}, connection.service, opts, locale);
    try {
      const answer = await callOperation(connection, run, init);
      // One row, one value: the runner answers a call on rows with one value per row.
      return row ? { ...answer, value: (answer.value as unknown[])[0] } : answer;
    } catch (error) {
      const entitySet = runEntitySet(run);
      // A message about a parameter at its field of the input form.
      const parameters = runParameters(connection, run);
      throw toClientError(error, { model: connection.service.model, entitySet, parameters });
    }
  };
  factory.call = ((
    operation: unknown,
    input?: ODataUntypedCallInput,
    opts?: ODataOperationCallOptions,
  ) => {
    // Untyped code (a template, JavaScript) may still pass a name: the typed form takes handles.
    if (typeof operation !== "object" || operation === null || !("paramsType" in operation)) {
      const name = typeof operation === "string" ? operation : JSON.stringify(operation);
      return Promise.reject(
        new Error(
          `call(${name}): pass the operation's handle of the model module's \`ops\`; call an operation only the live service has with callByName()`,
        ),
      );
    }
    const handle = operation as ODataOperationRef<any, unknown, unknown>;
    return callOn(handle.service, { operation: handle }, input, opts);
  }) as ODataClientFactory["call"];
  factory.callByName = async (operation, input, opts) => {
    if (typeof operation !== "string") {
      // An untyped handle too: found by its name and binding, as the name is.
      const { service, operation: name, entitySet } = operation;
      return callOn(service, { operation: name, entitySet }, input, opts);
    }
    if (registered.size !== 1) {
      throw new Error(
        `callByName("${operation}"): ${registered.size} services are registered; name one: { service, operation }`,
      );
    }
    const [service] = registered.keys();
    return callOn(service!, { operation, entitySet: input?.entitySet }, input, opts);
  };
  factory.createBatch = (service) => {
    if (service === undefined && registered.size !== 1) {
      throw new Error(
        `createBatch(): ${registered.size} services are registered; name the one the batch is of`,
      );
    }
    const name = service ?? [...registered.keys()][0]!;
    const entry = registered.get(name);
    if (!entry) throw new Error(`No service "${name}" is registered`);
    return createClientBatch(name, () => entry.connection?.service);
  };
  factory.connect = async (service) => {
    const entries = service === undefined ? [...registered.values()] : [registered.get(service)];
    if (entries.some((entry) => !entry)) throw new Error(`No service "${service}" is registered`);
    await Promise.all(entries.map((entry) => connected(entry!)));
    return Object.fromEntries(entries.map((entry) => [entry!.name, entry!.connection!]));
  };
  return factory;
}
