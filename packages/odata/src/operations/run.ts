import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";

import { formatKey } from "../codec/key";
import { isObject } from "../edm/names";
import type { OperationModel, ServiceModel } from "../edm/model";
import type { BuiltTypes } from "../emit/build-types";
import { VERSION_TOKEN } from "../emit/version-token";
import type { PlanOperation, ServicePlan } from "../emit/types";
import type { ODataMessage } from "../protocol";
import { describeEntitySet, type EntitySetDescription } from "../query";
import { batchAvailable, batchTurnedOff, sendEach } from "../service/batch";
import type { ODataChangeset, ODataService } from "../service/types";
import { copied } from "../rows";
import { isODataError, ODataError, type ODataSendInit } from "../transport";
import { copyError } from "../transport/batch";
import type { OperationResult } from "../write";
import { isODataWriteError, ODataWriteError } from "../write/errors";
import { isChangesetFailure, retryWhileChanged } from "../write/failures";
import type {
  ODataCallAnswer,
  ODataExtraParams,
  ODataOperationGrouping,
  ODataOperationRef,
  ODataParamsOf,
  ODataRowMessage,
  ODataRowsOf,
} from "./ref";
import { operationOf, operationWrites, selectOperations } from "./select";
import type { ODataOperationVerdict } from "./verdict";

/**
 * What {@link runOperation} runs on: a connection of a live source (`ODataConnection`), or
 * anything with an engine and the operation types.
 */
export interface ODataOperationConnection {
  readonly service: ODataService;
  /** The declarations by name: the operation types (`<Name>Params`) among them. */
  readonly types: BuiltTypes;
  /**
   * What the types were built from; when absent, the selection of the model's build record counts,
   * else the engine's model is planned once.
   */
  readonly plan?: ServicePlan;
  /**
   * The operations of the build the live service no longer fits, by `<Name>Params` type: a
   * source created with `verdicts` holds them. Calls of them are refused.
   */
  readonly refusals?: Readonly<Record<string, ODataOperationVerdict>>;
}

/** What {@link runOperation} calls. */
export interface ODataRunInput {
  /**
   * The operation: a handle of the model module's `ops`, or its name (the name the engine calls
   * it by, as a handle's `operation`, or its local name).
   */
  operation: string | ODataOperationRef<any, unknown, unknown>;
  /** With a name, a bound operation: the entity set it is called on (a handle names its own). */
  entitySet?: string;
  /**
   * An operation called on rows (`level: "rows"`): the rows, each with its key and, where the
   * set has a version token, its `__etag`. Several rows go out as one `$batch` (see `grouping`).
   */
  rows?: readonly Record<string, unknown>[];
  /** The parameters, validated against the live operation type. */
  params?: Record<string, unknown>;
  /** OData v2 only: parameters the operation does not declare, sent untyped. */
  extra?: ODataExtraParams;
  /**
   * Several rows: how they go out in their `$batch`. `isolated`: each row's call in a changeset of
   * its own (on v4 with `Prefer: odata.continue-on-error`), so each row has its own outcome, as
   * Fiori Elements runs an action on several rows by default; `changeSet`: every call in one
   * changeset, which the service applies all or none. Default: the operation's own
   * (`OperationModel.grouping` of the connection's model), else `isolated`. An operation that does
   * not write (a function, a `GET`) goes out a part per row, whatever the grouping.
   */
  grouping?: ODataOperationGrouping;
  /**
   * `false`: several rows go out one call after the other, never as a `$batch`, as they do on a
   * service created with `batch: false`, one whose `$metadata` says it has no `$batch`
   * (`Capabilities.BatchSupported` false) or one that answers a `$batch` `404`, `405` or `501`.
   * An `isolated` run then goes on past a failed row; a `changeSet` run is refused before any call
   * (`CHANGESET_WITHOUT_BATCH`): calls sent one after the other cannot be applied all or none.
   */
  batch?: false;
}

/**
 * What a host's typed call of an operation takes (`callOperation` of the space and the adapter of
 * `@atscript/db-odata`): the handle, the parameters and rows typed by it (`params` required when
 * the form has a required property, `rows` required for an operation called on rows and refused
 * for any other) and the run's options. `P`, `R` and `K` are inferred from the handle alone.
 */
export type ODataTypedRunInput<P, R, K> = Omit<
  ODataRunInput,
  "operation" | "entitySet" | "params" | "rows"
> & {
  operation: ODataOperationRef<P, R, K>;
} & ODataParamsOf<NoInfer<P>> &
  ODataRowsOf<NoInfer<K>, "rows", readonly NoInfer<K>[]>;

/**
 * What a call by name takes (`callOperationByName` of the space and the adapter of
 * `@atscript/db-odata`): an operation only the live service has, untyped. A row of a typed table is
 * taken as it is.
 */
export type ODataNamedRunInput = Omit<ODataRunInput, "operation" | "rows"> & {
  /** The name the engine calls it by, or its local name. */
  operation: string;
  /** An operation called on rows: the rows, each with its key and, where it has one, `__etag`. */
  rows?: readonly object[];
};

/**
 * The `value` of a typed run of the handle `ODataOperationRef<P, R, K>`: what the operation
 * returned (`R`), on rows one value per row (`null` for a row whose call failed).
 */
export type ODataRunValue<R, K> = [K] extends [never]
  ? R
  : unknown extends K
    ? unknown
    : (R | null)[];

/**
 * Whether {@link runOperation} sends the rows' own version token (`__etag`) as `If-Match` for
 * `input`: the operation it finds writes (a v4 action, a v2 import that is not a `GET`). A `412` on
 * such a call, on a row that carries its token, is the caller's version mismatch; a `412` on any
 * other call (one with `If-Match: *`, or with an ETag the runner read) is not. `false` for an
 * operation the connection does not find.
 */
export function sendsRowToken(connection: ODataOperationConnection, input: ODataRunInput): boolean {
  return operationWrites(operationFound(connection, input));
}

/**
 * The names of the parameters of the operation {@link runOperation} finds for `input` (a v4
 * binding parameter is none; a v2 key parameter is one): the `parameters` of the message context
 * both hosts map a failed run's messages with (`messagePath`), so a message about a parameter is
 * reported at its field of the input form, on a bound operation as on an unbound one. Empty for
 * an operation the connection does not find.
 */
export function runParameters(
  connection: ODataOperationConnection,
  input: ODataRunInput,
): string[] {
  try {
    return operationFound(connection, input)?.parameters.map((parameter) => parameter.name) ?? [];
  } catch {
    // An ambiguous name: the run itself refuses it.
    return [];
  }
}

/** What an operation returns, where that is an entity or a complex value, or several. */
export interface ODataRunResult {
  /** The declaration of the connection's types it is one of. */
  type: TAtscriptAnnotatedType;
  /** An entity: the qualified name of its type, and its entity set when the service names it. */
  entityType?: string;
  entitySet?: string;
}

/**
 * What the operation {@link runOperation} finds for `input` returns, as the connection's types
 * declare it: what a host cuts the answer's `value` back by. `undefined` for a plain value, for
 * nothing, and for an operation the connection does not find.
 */
export function runResult(
  connection: ODataOperationConnection,
  input: ODataRunInput,
): ODataRunResult | undefined {
  const { found } = find(operationsOf(connection), namedBy(input));
  let result = found?.result;
  while (result?.kind === "array") result = result.of;
  const type = result?.kind === "ref" ? connection.types[result.name] : undefined;
  if (!found || !type) return undefined;
  const model = operationOf(connection.service.model, found);
  if (model?.returnType?.type.kind !== "entity") return { type };
  return {
    type,
    entityType: model.returnType.type.name,
    ...(model.returnEntitySet === undefined ? {} : { entitySet: model.returnEntitySet }),
  };
}

/** The model of the operation {@link runOperation} finds for `input`, if the connection has it. */
function operationFound(
  connection: ODataOperationConnection,
  input: ODataRunInput,
): OperationModel | undefined {
  const { found } = find(operationsOf(connection), namedBy(input));
  return found && operationOf(connection.service.model, found);
}

/** What a call names: the operation, its entity set, its rows, and a handle's form. */
interface Named {
  name: string;
  entitySet?: string;
  rows?: readonly unknown[];
  paramsType?: string;
}

function namedBy(input: ODataRunInput): Named {
  const { operation, rows } = input;
  if (typeof operation === "string") return { name: operation, entitySet: input.entitySet, rows };
  return {
    name: operation.operation,
    entitySet: operation.entitySet,
    rows,
    paramsType: operation.paramsType,
  };
}

/** The selection of a model whose build record does not hold it, planned once per model. */
const selections = new WeakMap<ServiceModel, PlanOperation[]>();

/**
 * The operations a connection runs, as {@link runOperation} finds them: its plan's
 * (`plan.operations`: the live selection on the slow path), or, without a plan (the fast path,
 * where the live model is the saved one), the selection the build record of its engine's model
 * holds (`build.selected`); a model without one is planned for it, once (`selectOperations`).
 */
export function operationsOf(connection: ODataOperationConnection): PlanOperation[] {
  if (connection.plan) return connection.plan.operations;
  const { model } = connection.service;
  if (model.build?.selected) return model.build.selected;
  let selection = selections.get(model);
  if (!selection) {
    selection = selectOperations(model);
    selections.set(model, selection);
  }
  return selection;
}

const named = (op: PlanOperation, name: string) => op.operation === name || op.localName === name;

/** Whether a planned operation fits the binding of a call: its entity set, rows or none. */
function fits(op: PlanOperation, call: Named): boolean {
  if (call.entitySet === undefined) return op.entitySets === undefined;
  if (!op.entitySets?.includes(call.entitySet)) return false;
  return (op.level === "rows") === (call.rows !== undefined);
}

/**
 * The operation a call names, among planned ones: by name and binding; a handle's form tells
 * apart what still fits more than one.
 */
function find(
  operations: readonly PlanOperation[],
  call: Named,
): { found?: PlanOperation; byName: boolean } {
  const byName = operations.filter((op) => named(op, call.name));
  let fitting = byName.filter((op) => fits(op, call));
  if (fitting.length > 1 && call.paramsType !== undefined) {
    fitting = fitting.filter((op) => op.type === call.paramsType);
  }
  if (fitting.length > 1) {
    throw new ODataWriteError(
      "AMBIGUOUS_OPERATION",
      `"${call.name}" names ${fitting.length} operations here; call it by its handle`,
      { path: call.name },
    );
  }
  return { found: fitting[0], byName: byName.length > 0 };
}

/**
 * The error of an operation the live service changed so that the build's calls no longer fit
 * (verdict `incompatible`): a plain `Error`, a fault of the server's build that no request can
 * avoid, which moost-db answers `500` and logs. What `runOperation` throws for it, and what a host
 * that checks the verdict itself throws.
 */
export function incompatibleOperationError(verdict: ODataOperationVerdict): Error {
  return new Error(
    `The operation ${verdict.label} changed on the data service (${verdict.reason}); the build no longer fits it: rebuild it`,
  );
}

/**
 * The refusal of an operation the live service no longer fits: `OPERATION_GONE` for one it no
 * longer has; {@link incompatibleOperationError} for one it changed.
 */
function refuse(verdict: ODataOperationVerdict): never {
  if (verdict.verdict === "gone") {
    throw new ODataWriteError(
      "OPERATION_GONE",
      `The data service no longer has the operation ${verdict.label} (${verdict.reason})`,
      { path: verdict.operation.operation },
    );
  }
  throw incompatibleOperationError(verdict);
}

/** The texts of the messages, each once, and the leading one. */
function answer(value: unknown, details: ODataCallAnswer["details"]): ODataCallAnswer {
  if (!details || details.length === 0) return { value };
  const messages = [...new Set(details.map((detail) => detail.message))];
  return { value, message: messages[0], messages, details };
}

/** What a row's call sends: the entity it is bound to and the ETag it carries. */
interface PlannedCall {
  bound?: { entitySet: string; key?: Record<string, unknown> };
  etag?: string;
  /** The ETag is read right before the call, by the runner: a call that writes without a token. */
  readEtag: boolean;
}

/** A returned entity carries its ETag as the version token, as the rows of a read do. */
function valueOf(result: OperationResult): unknown {
  const { value } = result;
  if (result.etag && isObject(value)) {
    return { ...value, [VERSION_TOKEN]: result.etag };
  }
  return value;
}

/** The first segment of a message target: `Notes('1')` of `/Notes('1')/Note`. */
const firstSegment = (target: string): string =>
  target.trim().replace(/^\/+/, "").split("/")[0] ?? "";

/**
 * The row whose entity a message target names by its key path (`Notes('1')`, `/Notes(ID=1)/Note`),
 * among the key paths of every row.
 */
function rowOfTarget(
  target: string | undefined,
  keyPaths: readonly string[][],
): number | undefined {
  if (target === undefined) return undefined;
  const entity = firstSegment(target);
  const row = keyPaths.findIndex((paths) => paths.includes(entity));
  return row < 0 ? undefined : row;
}

/**
 * The row a message of an applied changeset is about: the one its target names by its key path,
 * else the one whose call it came with (`cameWith`). `undefined` where it names what is known to be
 * no such row: an entity of the same set the run was not called on, or a request by its Content-ID.
 */
function rowOfMessage(
  message: ODataMessage,
  cameWith: number,
  entitySet: string,
  keyPaths: readonly string[][],
): number | undefined {
  const { target, contentId } = message;
  const named = rowOfTarget(target, keyPaths);
  if (named !== undefined) return named;
  const foreign = target !== undefined && firstSegment(target).startsWith(`${entitySet}(`);
  return foreign || contentId !== undefined ? undefined : cameWith;
}

/** The key paths a v2 message target names a row's entity by: named, and bare for one key. */
function keyPaths(service: ODataService, bound: PlannedCall["bound"]): string[] {
  const key = bound?.key;
  if (!bound || !key) return [];
  const entityType = service.model.entitySets[bound.entitySet]?.entityType;
  if (!entityType) return [];
  try {
    const named = formatKey(entityType, key, service.model, service.context);
    const bare = Object.keys(key).length === 1 ? named.replace(/^\(([^=]+)=/, "(") : undefined;
    return [`${bound.entitySet}${named}`, ...(bare ? [`${bound.entitySet}${bare}`] : [])];
  } catch {
    return [];
  }
}

/**
 * The error of a row whose ETag the runner read and found no entity for: the `404` the service
 * answered the read with (`readOne` resolves "no entity" for it). The row's call is never sent:
 * without its ETag it would go out as a write without `If-Match`.
 */
function notThere(service: ODataService, bound: PlannedCall["bound"]): ODataError {
  const path = keyPaths(service, bound)[0] ?? bound?.entitySet ?? "";
  return new ODataError({
    kind: "http",
    status: 404,
    message: `The entity ${path} does not exist`,
    request: { method: "GET", url: service.transport.url({ method: "GET", path }) },
  });
}

/**
 * The one error of a changeset of several rows the service refused as a whole: the first call's,
 * with the messages of every call (each call keeps those that name it and those that name none),
 * each one that names a row marked with that row and its key (`ODataMessage.row`, `id`): by the
 * Content-ID of the row's request on v4, by a target that is the row's key path on v2 (which
 * sends no Content-ID).
 *
 * @param keyPaths of every row of the run, by row
 * @param keys the key of every row of the run, by row
 * @param leadingRow the row the first error is about, where that is known without its messages
 */
function changesetFailure(
  errors: ODataError[],
  keyPaths: readonly string[][],
  keys: readonly (Record<string, unknown> | undefined)[],
  leadingRow?: number,
): ODataError {
  const first = errors[0]!;
  const rowOf = (message: { contentId?: string; target?: string }): number | undefined => {
    const { contentId, target } = message;
    if (contentId === undefined) return rowOfTarget(target, keyPaths);
    const index = errors.findIndex((error) => error.changeset?.contentId === contentId);
    return index < 0 ? undefined : index;
  };
  /** The row and its key, on a message that names it. */
  const named = (row: number): Pick<ODataMessage, "row" | "id"> => {
    const id = keys[row];
    return id ? { row, id } : { row };
  };
  const seen = new Set<ODataMessage>();
  const details: ODataMessage[] = [];
  for (const error of errors) {
    for (const detail of error.details) {
      if (seen.has(detail)) continue;
      seen.add(detail);
      const row = rowOf(detail);
      details.push(row === undefined ? detail : { ...detail, ...named(row) });
    }
  }
  const leading = leadingRow ?? rowOf(first);
  if (leading !== undefined) {
    const message: ODataMessage = { message: first.message, ...named(leading) };
    if (first.code !== undefined) message.code = first.code;
    if (first.target !== undefined) message.target = first.target;
    details.unshift(message);
  }
  return copyError(first, {
    // A leading message that names a row is reported at that row only, as the detail above.
    target: leading === undefined ? first.target : undefined,
    details,
    changeset: { size: keyPaths.length },
    // The first call's hint and Content-ID are its own, not the changeset's.
    hint: undefined,
    contentId: undefined,
  });
}

/**
 * Runs an operation the way both hosts call one: refusals of the build's verdicts first, then the
 * parameters validated against the live operation type, then the call.
 *
 * 1. With `connection.refusals` (a Moost server's connection, `verdicts`), an operation the live
 *    service no longer fits is refused before anything else: `OPERATION_GONE` for one it no
 *    longer has, a plain `Error` (the server's build no longer fits) for one it changed.
 * 2. The operation is found among those the connection selects (`ServicePlan.operations`), by
 *    the handle or the name and the binding (entity set, rows): `UNKNOWN_OPERATION` when none
 *    is, `INVALID_BINDING` when the entity set or the rows do not fit it.
 * 3. `params` is validated against its live `<Name>Params` type: the validator's
 *    `ValidatorError` (`@atscript/typescript/utils`).
 * 4. `extra` is refused on OData v4 (`UNKNOWN_PARAMETER`), and for a name the operation declares
 *    (`DECLARED_PARAMETER`).
 * 5. A call on rows: each row's key fills its call, and a row that is not there (`null` or
 *    `undefined`, a row load's gap) is refused (`INVALID_KEY`), never called without its key. A
 *    call that writes (a v4 action, a v2 import that is not a `GET`) sends the row's `__etag` as
 *    `If-Match`, and on a set with a version token a row without one gets the entity's current
 *    ETag, read first (`*` where the set cannot be read from the root, or the entity comes
 *    without one). Every other call bound to a set with a version token (a function on a row, any
 *    operation on the collection) sends `If-Match: *` (the entity exists; SAP CAP refuses a bound
 *    call without If-Match, `428`), never a row's token, nothing read first; a set without one
 *    gets none. A `412` on the row's own `__etag` (see {@link sendsRowToken})
 *    is the caller's version mismatch, for the host to answer; on one row, one on an ETag the
 *    runner read has it read again and the call sent again, three attempts in all
 *    (`retryWhileChanged`). A row whose
 *    ETag read finds no entity fails as the `404` of that read (`writeFailureOf`: `not-found`),
 *    its call never sent; under `changeSet` it refuses the run as a failed read does.
 * 6. One row (or none, unbound, the collection): one call, its failure thrown. The answer is
 *    `{ value, message?, messages?, details? }`, `value` an array of one for a call on rows. A
 *    returned entity carries its ETag as `__etag`.
 * 7. Several rows: one `$batch` (several past the transport's `maxParts`), by the grouping
 *    (`input.grouping`, else the operation's, else `isolated`): `isolated` sends each row's call in
 *    a changeset of its own (v4: with `Prefer: odata.continue-on-error`, parts the service leaves
 *    unanswered sent again), and answers every row that ran in `value`, each failed one as
 *    `null` with its error in `failed` (by index, as that call alone would have thrown it), and
 *    the messages of the rows that ran in `details`, each with its row's key (`id`). `changeSet`
 *    sends every call in one changeset: it answers as `isolated` when it was applied (a message
 *    whose target names another row by its key path is that row's, one that names an entity of the
 *    set the run was not called on has no `id`), and throws
 *    the changeset's one error when the service refused it (nothing applied), with every call's
 *    messages, those that name a row marked with it (`ODataMessage.row`: by the Content-ID of its
 *    request on v4, by a target that is its key path on v2). A `$batch` that failed as a whole
 *    throws its error. The ETags the runner reads itself go first, in a `$batch` of their own,
 *    without a retry after a `412`; under `changeSet` a row whose ETag cannot be read refuses the
 *    run before its changeset is sent, as a refused changeset, that row's error at the row. A
 *    function goes out a part per row whatever the grouping.
 *
 *    Without `$batch` (`input.batch` false, a service created with `batch: false`, one whose
 *    `$metadata` says it has none, or one that answered a `$batch` `404`, `405` or `501`, for ten
 *    minutes), the rows of an `isolated` run go one call after the other, the run going on past a
 *    failed row, answered alike; a `changeSet` run is refused before any call
 *    (`CHANGESET_WITHOUT_BATCH`), also one whose ETag reads were out when another run learned that
 *    the service has no `$batch`: it never goes row by row.
 *
 * Every refusal is an `ODataWriteError` before any request, but for the validator's and an
 * incompatible operation's.
 *
 * @throws what the engine throws for the call (`ODataWriteError`, `ODataError`).
 */
export async function runOperation(
  connection: ODataOperationConnection,
  input: ODataRunInput,
  init: ODataSendInit = {},
): Promise<ODataCallAnswer> {
  const { service, refusals } = connection;
  const call = namedBy(input);
  const { entitySet } = call;
  if (refusals) {
    const refused = find(
      Object.values(refusals).map((v) => v.operation),
      call,
    ).found;
    if (refused) refuse(refusals[refused.type]!);
  }

  const { found: op, byName } = find(operationsOf(connection), call);
  if (!op) {
    const { name } = call;
    throw byName
      ? new ODataWriteError(
          "INVALID_BINDING",
          `"${name}" is not called ${entitySet === undefined ? "without an entity set" : `on ${call.rows ? "rows" : "the collection"} of ${entitySet}`}`,
          { path: name },
        )
      : new ODataWriteError("UNKNOWN_OPERATION", `The service offers no operation "${name}"`, {
          path: name,
        });
  }
  const label = op.operation;
  // `find` gives only an operation bound to the call's entity set, or an unbound one for a call
  // without; with an entity set, also only one of the call's level.
  if ((op.level === "rows") !== (call.rows !== undefined)) {
    throw new ODataWriteError(
      "INVALID_BINDING",
      op.level === "rows"
        ? `"${label}" is called on rows: give the rows`
        : `"${label}" is not called on rows`,
      { path: label },
    );
  }

  const type = connection.types[op.type];
  if (!type) {
    throw new ODataWriteError("UNKNOWN_OPERATION", `The operation type ${op.type} is missing`, {
      path: label,
    });
  }
  // A copy: the validator takes the fields out that `@expect.unknownProps 'strip'` drops.
  const params = copied(input.params ?? {});
  type.validator().validate(params);

  // The operation of the model: what the call sends, and whether it writes.
  const model = operationOf(service.model, op);
  const extra = input.extra ?? {};
  if (Object.keys(extra).length > 0) {
    if (service.model.version !== "v2") {
      throw new ODataWriteError(
        "UNKNOWN_PARAMETER",
        `"${label}" takes no undeclared parameters: \`extra\` is for OData v2 function imports`,
        { path: Object.keys(extra)[0] },
      );
    }
    for (const name of Object.keys(extra)) {
      if (model?.parameters.some((p) => p.name === name)) {
        throw new ODataWriteError(
          "DECLARED_PARAMETER",
          `"${label}" declares the parameter "${name}": give it in \`params\`, not in \`extra\``,
          { path: name },
        );
      }
    }
  }

  const rows = input.rows;
  if (rows?.length === 0) return { value: [] };

  let set: EntitySetDescription | undefined;
  const plan = (row: Record<string, unknown> | undefined): PlannedCall => {
    if (entitySet === undefined) return { readEtag: false };
    const planned: PlannedCall = { bound: { entitySet }, readEtag: false };
    if (rows && (row === null || typeof row !== "object")) {
      // A row that is not there (a row load's gap for an id it did not find): no keyless call.
      throw new ODataWriteError("INVALID_KEY", `"${label}" is called on a row that is not there`);
    }
    set ??= describeEntitySet(service.model, entitySet, service.context);
    if (row) {
      const key: Record<string, unknown> = {};
      for (const name of set.key) {
        if (row[name] === undefined || row[name] === null) {
          throw new ODataWriteError(
            "INVALID_KEY",
            `The row of "${label}" has no value for the key property "${name}"`,
            { path: name },
          );
        }
        key[name] = row[name];
      }
      planned.bound!.key = key;
    }
    // A call bound to a set with a version token always sends If-Match (SAP CAP refuses a bound
    // call without one, `428`). A call on a row that writes (a v4 action, a v2 import that is not
    // a GET) sends the row's token, as Fiori Elements does, else the ETag read first where the set
    // can be read from the root. Every other call (a function on a row, any operation on the
    // collection, an action whose ETag cannot be read) sends `*` (the entity exists), nothing read.
    const writes = row !== undefined && operationWrites(model);
    const token = writes ? row[VERSION_TOKEN] : undefined;
    if (typeof token === "string" && token !== "") planned.etag = token;
    else if (writes && set.optimisticConcurrency && set.addressable) planned.readEtag = true;
    else if (set.optimisticConcurrency) planned.etag = "*";
    return planned;
  };
  const planned = rows ? rows.map((row) => plan(row)) : [plan(undefined)];
  const sent = { ...params, ...extra };

  /** One call, as alone: the ETag a runner reads itself read right before it. */
  const callAlone = async (call: PlannedCall): Promise<OperationResult> => {
    const send = async () => {
      let { etag } = call;
      if (call.readEtag) {
        // The whole entity: the ETag a service sends under `$select` is not confirmed.
        const read = await service.readOne({ entitySet: entitySet!, key: call.bound!.key! }, init);
        if (!read) throw notThere(service, call.bound);
        // An entity read without an ETag: `*` for the If-Match the set wants.
        etag = read.etag ?? "*";
      }
      return service.call(label, sent, {
        ...init,
        ...(call.bound ? { bound: call.bound } : {}),
        ...(etag ? { etag } : {}),
      });
    };
    // An ETag the runner read itself: a change in the moment before the call is read and sent
    // again (`retryWhileChanged`); a `412` on the row's own token is the caller's to answer.
    return call.readEtag ? retryWhileChanged(send) : send();
  };

  if (planned.length === 1) {
    const result = await callAlone(planned[0]!);
    const value = valueOf(result);
    return answer(rows ? [value] : value, result.messages);
  }

  // Several rows: one `$batch`, each row's call a changeset of its own or all of them one.
  const grouping: ODataOperationGrouping = operationWrites(model)
    ? (input.grouping ?? model?.grouping ?? "isolated")
    : "isolated";
  const batched = batchAvailable(service, input.batch);
  const withoutBatch = () =>
    new ODataWriteError(
      "CHANGESET_WITHOUT_BATCH",
      `"${label}" on ${planned.length} rows is applied all or none (grouping changeSet), which needs $batch: ${input.batch === false || batchTurnedOff(service) ? "batch is off" : "the service has no $batch"}`,
      { path: label },
    );
  if (!batched && grouping === "changeSet") throw withoutBatch();
  // A changeSet run is sent only as one `$batch`: never row by row, nor are its ETag reads, which
  // would leave the run to go out row by row after them. `sendEach` refuses to send it otherwise,
  // also when another run learned meanwhile that the service has no `$batch`.
  const each = {
    ...(input.batch === false ? { batch: false as const } : {}),
    ...(grouping === "changeSet" ? { resend: false as const } : {}),
  };
  const together = <T>(sending: Promise<T>): Promise<T> =>
    sending.catch((error: unknown) => {
      throw isODataWriteError(error) && error.code === "CHANGESET_WITHOUT_BATCH"
        ? withoutBatch()
        : error;
    });
  // The ETags the runner reads itself go first, in a `$batch` of their own (one by one where the
  // service turns out to have none); a row's call is sent with the ETag read, not read again,
  // also after a `412`. Without `$batch` each row's call reads its own (`callAlone`).
  const reads = new Map<number, unknown>();
  const reading = planned.flatMap((call, index) => (call.readEtag ? [index] : []));
  if (reading.length > 0 && batched) {
    const read = await together(
      sendEach(
        service,
        reading.length,
        (at, target) => {
          const spec = { entitySet: entitySet!, key: planned[reading[at]!]!.bound!.key! };
          return target.batch ? target.batch.readOne(spec) : service.readOne(spec, target.init);
        },
        init,
        each,
      ),
    );
    read.forEach((outcome, at) => {
      const index = reading[at]!;
      if (outcome.status === "rejected") reads.set(index, outcome.reason);
      else if (!outcome.value) reads.set(index, notThere(service, planned[index]!.bound));
      else
        planned[index] = { ...planned[index]!, etag: outcome.value.etag ?? "*", readEtag: false };
    });
  }
  const [unread] = reads;
  if (grouping === "changeSet" && unread) {
    // A row whose ETag could not be read: the changeset is not sent, so nothing is applied, and
    // the run is refused as a refused changeset is, with that row's error at the row.
    const [index, error] = unread;
    throw isODataError(error)
      ? changesetFailure(
          [error],
          planned.map((call) => keyPaths(service, call.bound)),
          planned.map((call) => call.bound?.key),
          index,
        )
      : error;
  }
  let changeset: ODataChangeset | undefined;
  const settled = await together(
    sendEach(
      service,
      planned.length,
      (index, target) => {
        if (reads.has(index)) return Promise.reject(reads.get(index));
        const call = planned[index]!;
        // Only an isolated run goes one by one (a changeSet run's `sendEach` refuses to).
        if (!target.batch) return callAlone(call);
        const on =
          grouping === "changeSet" ? (changeset ??= target.batch.changeset()) : target.batch;
        return on.call(label, sent, {
          ...(call.bound ? { bound: call.bound } : {}),
          ...(call.etag ? { etag: call.etag } : {}),
        });
      },
      init,
      each,
    ),
  );

  // The answer of several rows: the values in row order, their messages, the failed rows.
  const failures = settled.flatMap((outcome) =>
    outcome.status === "rejected" ? [outcome.reason as unknown] : [],
  );
  if (grouping === "changeSet" && failures.length === settled.length) {
    // The changeset was refused as a whole: nothing ran, one error for the run.
    if (failures.every(isODataError) && isChangesetFailure(failures[0])) {
      throw changesetFailure(
        failures,
        planned.map((call) => keyPaths(service, call.bound)),
        planned.map((call) => call.bound?.key),
      );
    }
    throw failures[0];
  }
  const value: unknown[] = [];
  const details: ODataRowMessage[] = [];
  // One changeset is applied as one: a call's answer may hold a message about another row.
  const paths =
    grouping === "changeSet" ? planned.map((call) => keyPaths(service, call.bound)) : undefined;
  const failed: { index: number; error: unknown }[] = [];
  settled.forEach((outcome, index) => {
    if (outcome.status === "rejected") {
      value.push(null);
      failed.push({ index, error: outcome.reason });
      return;
    }
    value.push(valueOf(outcome.value));
    for (const message of outcome.value.messages ?? []) {
      const row = paths ? rowOfMessage(message, index, entitySet!, paths) : index;
      const id = row === undefined ? undefined : planned[row]!.bound?.key;
      details.push(id ? { ...message, id } : message);
    }
  });
  const shaped = answer(value, details);
  if (failed.length > 0) shaped.failed = failed;
  return shaped;
}
