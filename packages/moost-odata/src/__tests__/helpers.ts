import { existsSync, readFileSync } from "node:fs";

import type { AtscriptDbReadable, AtscriptDbTable, DbSpace } from "@atscript/db";
import { Client, type ClientOptions } from "@atscript/db-client";
import { createODataSpace, type ODataFixedSpaceOptions } from "@atscript/db-odata";
import { ReadableController, TableController } from "@atscript/moost-db";
import {
  buildServiceTypes,
  createODataService,
  mergeValueHelps,
  parseMetadata,
  valueHelpReferences,
  type BuiltTypes,
  type ODataFetch,
  type ODataService,
  type ServiceModel,
} from "@atscript/odata";
import { MoostHttp } from "@moostjs/event-http";
import { server as batchServer, type SentItem } from "../../../odata/src/__tests__/batch-server";
import { clearGlobalWooks, getMoostInfact, Moost, type TMoostOptions } from "moost";

import { ODataReadableController, ODataTableController } from "../index";

export const HOST = "https://sap.example.com";
export const NORTHWIND = `${HOST}/V2/Northwind.svc`;
export const GATEWAY = `${HOST}/sap/opu/odata/sap/ZDEMO_ORDERS_SRV`;
export const FEATURES = `${HOST}/features`;

/** A `$metadata` document of the core package's fixtures. */
export function model(file: string): ServiceModel {
  const url = new URL(`../../../odata/src/__tests__/fixtures/metadata/${file}`, import.meta.url);
  return parseMetadata(readFileSync(url, "utf8"));
}

/** The root of the synthetic RAP service whose value helps are value-help services. */
export const ORDERS = `${HOST}/sap/opu/odata4/sap/zdemo_vh_orders/srvd/sap/zdemo_vh_orders/0001`;

/**
 * The model of `value-helps/orders.xml` of the core package, merged with the value-help
 * documents beside it (each named after the property in its reference's `va` parameter), as the
 * generated model module holds it.
 */
export function valueHelpModel(): ServiceModel {
  const dir = new URL("../../../odata/src/__tests__/fixtures/value-helps/", import.meta.url);
  const read = (file: string) => readFileSync(new URL(file, dir), "utf8");
  const orders = parseMetadata(read("orders.xml"));
  const documents: Record<string, string> = {};
  for (const reference of valueHelpReferences(orders)) {
    const file = `${/\.(\w+)'\/\$metadata$/.exec(reference)![1]}.xml`;
    if (existsSync(new URL(file, dir))) documents[reference] = read(file);
  }
  return mergeValueHelps(orders, documents);
}

/**
 * The synthetic Gateway model with the value list of `Order/CustomerId` cut down to one InOut
 * parameter and a display column, so the property gets a plain `@ui.valueHelp` pointing to
 * `CustomerSet` (with the display column as a picker column), and no host filter or fill.
 */
export function gatewayModel(): ServiceModel {
  const gateway = model("gateway-v2-synthetic.xml");
  const customerId = gateway.entityTypes["ZDEMO_ORDERS_SRV.Order"]!.properties.CustomerId!;
  const [list] = customerId.valueLists;
  customerId.valueLists = [
    {
      ...list!,
      parameters: list!.parameters.filter(
        (parameter) =>
          parameter.kind === "DisplayOnly" || parameter.valueListProperty === "CustomerId",
      ),
    },
  ];
  return gateway;
}

/**
 * A service model with every base type folded into its derived entity types: the generator emits
 * no foreign key of a type in an OData inheritance hierarchy (its navigations are
 * `@db.rel.store`; the synthetic v4 service has one), so folded, the relations keep their foreign
 * keys.
 */
export function withoutInheritance(source: ServiceModel): ServiceModel {
  for (const type of Object.values(source.entityTypes)) {
    const base = type.baseType ? source.entityTypes[type.baseType] : undefined;
    if (!base) continue;
    type.properties = { ...base.properties, ...type.properties };
    type.navigations = { ...base.navigations, ...type.navigations };
    if (type.key.length === 0) type.key = [...base.key];
    delete type.baseType;
  }
  return source;
}

export interface ODataCall {
  method: string;
  /** The URL below the service root, percent-encoding undone. */
  path: string;
  url: string;
  /** Header names lower-cased. */
  headers: Record<string, string>;
  signal: AbortSignal | undefined;
  /** The request body, parsed when it is JSON; absent when there was none. */
  body?: unknown;
  /** The part's Content-ID, in a `$batch` changeset on v4. */
  contentId?: string;
}

export type ODataReply = Response | Error;
export type ODataRoute = (call: ODataCall) => ODataReply | Promise<ODataReply>;

export interface FakeOData {
  fetch: ODataFetch;
  calls: ODataCall[];
  /** The paths called so far, in order. */
  paths(): string[];
}

/** The OData side: a `fetch` that records every call and answers it with `route`. */
export function fakeOData(root: string, route: ODataRoute): FakeOData {
  const calls: ODataCall[] = [];
  const fetch: ODataFetch = async (url, init) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(init.headers as Record<string, string>)) {
      headers[name.toLowerCase()] = value;
    }
    const call: ODataCall = {
      method: init.method ?? "GET",
      path: decodeURIComponent(url).replace(`${root}/`, ""),
      url,
      headers,
      signal: init.signal ?? undefined,
    };
    if (typeof init.body === "string") {
      try {
        call.body = JSON.parse(init.body);
      } catch {
        call.body = init.body;
      }
    }
    calls.push(call);
    const reply = await route(call);
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { fetch, calls, paths: () => calls.map((call) => call.path) };
}

/**
 * {@link fakeOData} that also serves `$batch`, as SAP Gateway and SAP CAP answer one (the core's
 * fake batch server): each part is recorded among `calls` as a call of its own (the `$batch`
 * request itself is not) and answered by `route`; `batches` holds the request lines by item.
 */
export function batchingOData(
  root: string,
  route: ODataRoute,
): FakeOData & { batches: SentItem[][] } {
  const net = fakeOData(root, route);
  const parts = batchServer(root, async (received) => {
    const call: ODataCall = {
      method: received.method,
      path: received.resource,
      url: `${root}/${received.resource}`,
      headers: received.headers,
      signal: undefined,
      ...(received.contentId === undefined ? {} : { contentId: received.contentId }),
    };
    if (received.body !== undefined) {
      try {
        call.body = JSON.parse(received.body);
      } catch {
        call.body = received.body;
      }
    }
    net.calls.push(call);
    const reply = await route(call);
    if (reply instanceof Error) throw reply;
    return reply;
  });
  const fetch: ODataFetch = (url, init) =>
    url.startsWith(`${root}/$batch`) ? parts.fetch(url, init) : net.fetch(url, init);
  return { ...net, fetch, batches: parts.batches };
}

export function json(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { status: 200, ...init, headers });
}

export function text(body: string, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has("content-type")) headers.set("content-type", "text/plain");
  return new Response(body, { status: 200, ...init, headers });
}

/** A v2 collection answer. */
export function v2(rows: Record<string, unknown>[], extra: Record<string, unknown> = {}): Response {
  return json({ d: { results: rows, ...extra } });
}

/** A v2 single-entity answer. */
export function v2One(row: Record<string, unknown>): Response {
  return json({ d: row });
}

/** The error answer of an SAP Gateway v2 service. */
export function v2Error(
  status: number,
  code: string,
  message: string,
  init: ResponseInit = {},
): Response {
  return json({ error: { code, message: { lang: "en", value: message } } }, { ...init, status });
}

export interface Backend {
  model: ServiceModel;
  types: BuiltTypes;
  service: ODataService;
  net: FakeOData & { batches: SentItem[][] };
}

/** A service over a metadata fixture (or a model) whose calls `route` answers. */
export function backend(source: string | ServiceModel, root: string, route: ODataRoute): Backend {
  const serviceModel = typeof source === "string" ? model(source) : source;
  const { types } = buildServiceTypes(serviceModel, { service: "test" });
  const net = batchingOData(root, route);
  const service = createODataService({ model: serviceModel, baseUrl: root, fetch: net.fetch });
  return { model: serviceModel, types, service, net };
}

/**
 * A read-only controller of an entity set, declared as an application declares one:
 * `@ReadableController(table, path) class extends ODataReadableController {}`.
 */
export function readableController(
  table: AtscriptDbReadable<any>,
  path: string,
  Base: typeof ODataReadableController<any> = ODataReadableController,
): typeof ODataReadableController<any> {
  @ReadableController(table, path)
  class Controller extends Base {}
  return Controller;
}

/**
 * A read and write controller of an entity set, declared as an application declares one:
 * `@TableController(table, path) class extends ODataTableController {}`.
 */
export function tableController(
  table: AtscriptDbTable<any>,
  path: string,
  Base: typeof ODataTableController<any> = ODataTableController,
): typeof ODataTableController<any> {
  @TableController(table, path)
  class Controller extends Base {}
  return Controller;
}

export interface Served extends Backend {
  space: DbSpace;
  /** The table of an entity set's type, by the type's name. */
  table(type: string): AtscriptDbTable;
  /** The table of an entity set, by the entity set's name. */
  tableOf(entitySet: string): AtscriptDbTable;
}

/** A backend and its space, the space created as an application creates it. */
export function served(
  source: string | ServiceModel,
  root: string,
  route: ODataRoute,
  options: Omit<ODataFixedSpaceOptions, "service"> = {},
): Served {
  const given = backend(source, root, route);
  const space = createODataSpace({ service: given.service, ...options });
  return {
    ...given,
    space,
    table: (type) => {
      const found = given.types[type];
      if (!found) throw new Error(`No type "${type}"`);
      return space.getTable(found) as AtscriptDbTable;
    },
    tableOf: (entitySet) => {
      const found = Object.values(given.types).find(
        (type) => type?.metadata.get("db.table" as never) === entitySet,
      );
      if (!found) throw new Error(`No type of the entity set "${entitySet}"`);
      return space.getTable(found) as AtscriptDbTable;
    },
  };
}

export interface LogEntry {
  level: "error" | "warn";
  message: string;
  args: unknown[];
}

export interface Answer {
  status: number;
  body: any;
  headers: Record<string, string>;
}

export interface Server {
  app: Moost;
  http: MoostHttp;
  baseUrl: string;
  /** What was logged as an error or a warning, by the application and by its events. */
  logs: LogEntry[];
  /** A plain `fetch` against the server. */
  send(path: string, init?: RequestInit): Promise<Answer>;
  /** A plain GET against the server. */
  get(path: string, headers?: Record<string, string>): Promise<Answer>;
  /** The `@atscript/db-client` client of a controller path. */
  client(path: string, options?: ClientOptions): Client;
}

const servers: Server[] = [];

function quiet(): void {}

/** Boots a Moost HTTP application on a free port; `setup` registers its controllers. */
export async function serve(
  setup: (app: Moost) => void,
  options: TMoostOptions = {},
): Promise<Server> {
  clearGlobalWooks();
  getMoostInfact()._cleanup();
  const logs: LogEntry[] = [];
  const record =
    (level: LogEntry["level"]) =>
    (message: unknown, ...args: unknown[]): void => {
      logs.push({ level, message: String(message), args });
    };
  const logger = {
    error: record("error"),
    warn: record("warn"),
    log: quiet,
    info: quiet,
    debug: quiet,
    trace: quiet,
  };
  const app = new Moost({ logger, ...options });
  const http = new MoostHttp({ logger });
  app.adapter(http);
  setup(app);
  await app.init();
  await http.listen(0, "127.0.0.1");
  const address = (http.getHttpApp().getServer() as { address(): { port: number } }).address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const send = async (path: string, init?: RequestInit): Promise<Answer> => {
    const response = await fetch(`${baseUrl}${path}`, init);
    const body = await response.text();
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      headers[name] = value;
    });
    let parsed: unknown = body;
    try {
      parsed = body === "" ? undefined : JSON.parse(body);
    } catch {
      // Not JSON: kept as text.
    }
    return { status: response.status, body: parsed, headers };
  };

  const server: Server = {
    app,
    http,
    baseUrl,
    logs,
    send,
    get: (path, headers) => send(path, { headers: { accept: "application/json", ...headers } }),
    client: (path, clientOptions) => new Client(path, { baseUrl, ...clientOptions }),
  };
  servers.push(server);
  return server;
}

/** Stops every server started with {@link serve}; call it in `afterEach`. */
export async function stopServers(): Promise<void> {
  for (const server of servers.splice(0)) {
    await server.http.getHttpApp().close();
  }
}

/** Runs `run` and returns what it rejects with. */
export async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected a rejection");
}

/** A promise with its resolver, for holding a call open. */
export function gate<T = void>(): { promise: Promise<T>; open: (value: T) => void } {
  let open!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}
