import { DbError, type AtscriptDbReadable } from "@atscript/db";
import { ODataSpace } from "@atscript/db-odata";
import {
  dbActionBodySlot,
  dbErrorToHttp,
  notFoundError,
  resolveDbSpace,
  useDbActionRow,
  useDbActionRows,
  useDbActionTarget,
  UseValidationErrorTransform,
  type TDbActionInfo,
  type TDbActionTarget,
  type TDbActionTargetSummary,
  type TDbRequestContext,
  type THttpErrorEntry,
} from "@atscript/moost-db";
import {
  incompatibleOperationError,
  rowsFailure,
  type ODataCallAnswer,
  type ODataExtraParams,
  type ODataOperationGrouping,
  type ODataOperationRef,
  type ODataOperationVerdict,
  type ODataRowsAnswer,
} from "@atscript/odata";
import { HttpError } from "@moostjs/event-http";
import { current } from "@wooksjs/event-core";
import { getMoostMate, useControllerContext, type Moost } from "moost";

import { odataAdapterOf } from "./controller-checks";
import { servedAnswer } from "./served-answer";

/** A handle of the model module's `ops`, whatever its parameter, result and row types. */
type AnyOperationRef = ODataOperationRef<any, unknown, unknown>;

/** Options of {@link ODataOperation}. */
export interface ODataOperationOptions {
  /**
   * An operation called on rows: how several rows go out in their one `$batch`, each in a
   * changeset of its own (`isolated`, Fiori's default: each row has its own outcome) or all in
   * one (`changeSet`: applied all or none). The generated bases write the build's (the
   * `InvocationGrouping` of the `UI.DataFieldForAction` naming the operation, else `isolated`); an
   * override in a subclass sets another. A live change of it is neither refused nor followed.
   */
  grouping?: ODataOperationGrouping;
}

/** What {@link ODataOperation} records on a method. */
interface OperationMark {
  operation: AnyOperationRef;
  grouping?: ODataOperationGrouping;
}

interface MarkMeta {
  odata_operation?: OperationMark;
  atscript_db_action?: { name?: string };
}

const mate = () => getMoostMate<MarkMeta, MarkMeta, MarkMeta>();

/**
 * Marks a controller method as the route of an OData operation: `operation` is its typed handle
 * of the model module's `ops` (`ops.OrderSet.ReleaseOrder`). The generated bases put it on every
 * method they generate, beside moost-db's own decorators (`@DbAction`, `@InputForm`,
 * `@DbActionRows`); `runOperation()` of the method's controller calls the operation it names, and
 * the OData bases refuse an operation the live service no longer fits before anything else runs.
 *
 * A method of your own calls an operation the same way: a db action of your table controller over
 * an unbound operation (a toolbar or row button) takes `@DbAction`, its route, this marker with
 * the operation's handle, and `this.runOperation({ params })`.
 */
export function ODataOperation(
  operation: AnyOperationRef,
  options: ODataOperationOptions = {},
): MethodDecorator {
  const mark: OperationMark = { operation, ...(options.grouping ? options : {}) };
  return mate().decorate("odata_operation", mark) as MethodDecorator;
}

/** The mark of the method handling the current event. */
function currentMark(): OperationMark {
  const context = useControllerContext();
  const mark = context.getMethodMeta<MarkMeta>()?.odata_operation;
  if (!mark) {
    throw new Error(
      `runOperation() was called from ${context.getMethod() ?? "a method"}, which has no @ODataOperation(handle): mark the method with the operation's handle`,
    );
  }
  return mark;
}

/**
 * Refuses an operation of the build the live service no longer fits: one it no longer has with
 * moost-db's `404` (`notFoundError()`), one it changed with the core's plain `Error` (a fault of
 * the server's build: moost-db answers `500` and logs it).
 */
function refuse(verdict: ODataOperationVerdict | undefined): void {
  if (!verdict) return;
  if (verdict.verdict === "gone") throw notFoundError();
  throw incompatibleOperationError(verdict);
}

/** The operations among a controller's db actions, by action name: what its `@ODataOperation` names. */
const byController = new WeakMap<Function, Map<string, OperationMark>>();

function operationsOf(ctor: Function, app: Moost): Map<string, OperationMark> {
  let found = byController.get(ctor);
  if (found) return found;
  found = new Map();
  const overview = app.getControllersOverview().find((o) => o.type === ctor);
  for (const handler of overview?.handlers ?? []) {
    const meta = handler.meta as MarkMeta;
    const name = meta.atscript_db_action?.name;
    if (name !== undefined && meta.odata_operation) found.set(name, meta.odata_operation);
  }
  byController.set(ctor, found);
  return found;
}

/** What the OData bases hand the operation checks: their table, class and application. */
export interface OperationHost {
  /** The table or view as it was bound: on one with an owner, whose rows are meant is open. */
  readonly bound: AtscriptDbReadable<any>;
  /** The one of the current request, with the rows of its owner. */
  readonly readable: AtscriptDbReadable<any>;
  readonly ctor: Function;
  readonly app: Moost;
}

/** The verdict refusing the action `name` of a controller, when it is one of its operations. */
function refusalOfAction(host: OperationHost, name: string): ODataOperationVerdict | undefined {
  const mark = operationsOf(host.ctor, host.app).get(name);
  return mark && odataAdapterOf(host.readable)?.refusalOf(mark.operation);
}

/**
 * `prepareRequest` of the bases: an action (`action`, and a view's `delegatedAction`) naming one
 * of the controller's operations the live service no longer fits is refused, after the guards
 * and before the ids are read, the rows loaded or the handler runs.
 */
export function refuseRefusedOperation(host: OperationHost, ctx: TDbRequestContext): void {
  if ((ctx.endpoint !== "action" && ctx.endpoint !== "delegatedAction") || !ctx.action) return;
  refuse(refusalOfAction(host, ctx.action));
}

/**
 * `buildActions` of the bases: the actions without the operations the live service refuses. Every
 * list of actions follows it: `/meta`, `$actions`, `/meta/actions` and a view's delegated entries.
 */
export function withoutRefusedActions(
  host: OperationHost,
  actions: TDbActionInfo[],
): TDbActionInfo[] {
  return actions.filter((action) => !refusalOfAction(host, action.name));
}

/** What `runOperation()` of a controller takes. */
export interface ODataOperationInput {
  /**
   * An operation called on rows: the rows of `@DbActionRows()`, each with its key and, where the
   * set has a version token, its `__etag` (sent as `If-Match`).
   */
  rows?: readonly object[];
  /**
   * An operation called on rows, without a row load: the ids of `@DbActionIDs()`. The entity's
   * ETag is read right before the call.
   */
  ids?: readonly object[];
  /** The parameters: the form of `@InputForm`, or the body of an operations route. */
  params?: object;
  /**
   * OData v2 only: parameters the operation does not declare, sent untyped. Set them in code, in
   * an override; never pass on what a request sent.
   */
  extra?: ODataExtraParams;
}

/** The key of a row: what moost-db's action target names it by, and what it is read again by. */
function keyOf(readable: AtscriptDbReadable<any>, row: Record<string, unknown>) {
  return Object.fromEntries(readable.primaryKeys.map((key) => [key, row[key]]));
}

/** An error's answer as moost-db sends it: its status and envelope. */
interface AnswerBody {
  statusCode: number;
  message: string;
  code?: string;
  params?: Record<string, unknown>;
  errors?: THttpErrorEntry[];
}

/**
 * A row the service has no entity for (the adapter's `DbError` `NOT_FOUND`: the ETag read before
 * its call found none, or the call was answered `404`): moost-db's answer to a missing row,
 * `notFoundError()`. Any other error as it is.
 */
function missingRow(error: unknown): unknown {
  return error instanceof DbError && error.code === "NOT_FOUND" ? notFoundError() : error;
}

/** The answer moost-db gives an error of a row's call; `undefined` for one it does not map. */
function bodyOf(error: unknown): AnswerBody | undefined {
  if (error instanceof DbError) return dbErrorToHttp(error).body as AnswerBody;
  if (error instanceof HttpError) return error.body as AnswerBody;
  return undefined;
}

/**
 * The error of a run on several rows where every row failed: the first row's answer (its status,
 * code and message, as that call alone would have been answered), with the entries of every row
 * at that row (`[i]`, `[i].Note`; `rowsFailure` of `@atscript/odata`).
 */
function everyRowFailed(errors: unknown[]): unknown {
  const bodies = errors.map(bodyOf);
  if (!bodies.every((body): body is AnswerBody => body !== undefined)) return errors[0];
  const { entries } = rowsFailure(
    errors.length,
    bodies.map(({ message, code, params, errors }, index) => ({
      index,
      message,
      entries: errors ?? [],
      code,
      params,
    })),
  );
  const [first] = errors;
  if (first instanceof DbError) {
    return new DbError(first.code, entries, first.message, { cause: first.cause });
  }
  const body = bodies[0]!;
  return new HttpError(body.statusCode as 409, { ...body, errors: entries });
}

/**
 * What answers a `412` on the caller's token for the row of this key: the controller's
 * `_disambiguateMismatch` (moost-db's `409` `VERSION_MISMATCH` with the current token, or `404`).
 */
export type StaleRow = (id: Record<string, unknown>) => Promise<HttpError>;

/**
 * The target of the current action, when it is one on rows (`@DbActionIDs`, `@DbActionRows`). An
 * action on one row (`@DbActionID`, `@DbActionRow`) or on the table has none.
 */
function actionTarget(): TDbActionTarget | undefined {
  try {
    return useDbActionTarget();
  } catch {
    return undefined;
  }
}

/**
 * The answer of an operation on rows: moost-db's action target summary (the gate's skipped
 * rows, the rows the run failed on reported with `fail(id, error)`, its counts), each failed row
 * with the status, code and message its call alone would have been answered with, and the
 * operation's values and messages. Every row of the request's ids failed: the error of
 * {@link everyRowFailed}. Where the gate skipped rows, or on a query target, the rows handed to
 * the run are not the request's ids, and a run whose every row failed answers the summary, as
 * moost-db's own targets do (`processed: 0`, `failed` by id, `skipped` kept). (One failed row
 * never gets here: the runner sends it as a plain call, whose failure is its own error.) An action
 * on one row has no target: its row ran.
 */
async function rowsAnswer(
  readable: AtscriptDbReadable<any>,
  rows: readonly Record<string, unknown>[],
  answer: ODataCallAnswer,
  stale: StaleRow,
  target: TDbActionTarget | undefined,
): Promise<ODataRowsAnswer> {
  // The value, message, messages and details of the run.
  const { failed: _failed, ...run } = answer;
  const ran = run as Omit<ODataRowsAnswer, keyof TDbActionTargetSummary>;
  if (!target) {
    const { length } = rows;
    return { matched: length, processed: length, skipped: [], failed: [], ...ran };
  }
  const failed = await Promise.all(
    (answer.failed ?? []).map(async ({ index, error }) => ({
      index,
      // A `412` on the row's token: moost-db's answer to a stale write, as for one row.
      error: error === null ? await stale(keyOf(readable, rows[index]!)) : missingRow(error),
    })),
  );
  if (
    failed.length > 0 &&
    failed.length === rows.length &&
    target.kind === "ids" &&
    target.summary().skipped.length === 0
  ) {
    throw everyRowFailed(failed.map((f) => f.error));
  }
  for (const { index, error } of failed) target.fail(keyOf(readable, rows[index]!), error);
  return { ...target.summary(), ...ran };
}

/** Whether an id names the row of `key`: the same value for each key property. */
function sameRow(readable: AtscriptDbReadable<any>, id: unknown, key: Record<string, unknown>) {
  if (id === null || typeof id !== "object") return false;
  const values = id as Record<string, unknown>;
  return readable.primaryKeys.every((name) => String(values[name]) === String(key[name]));
}

/** The row an action on one row was asked for; none for an action on the table. */
async function oneRow(): Promise<unknown[]> {
  const { ids } = await current().get(dbActionBodySlot);
  return ids === undefined ? [] : [await useDbActionRow().load()];
}

/**
 * On a table with an owner (`@db.table.ownedBy`), refuses a row the action was not asked for as a
 * missing one: moost-db loaded those it was asked for with the owner, and the operation would run
 * on whatever row an override hands on.
 */
async function refuseForeignRows(
  { bound, readable }: OperationHost,
  rows: readonly Record<string, unknown>[],
  target: TDbActionTarget | undefined,
): Promise<void> {
  // No owner: a table without one, or a request for the rows of all (`ALL_OWNERS`).
  if (!bound.ownership || !readable.owner) return;
  const own = target ? await useDbActionRows().load() : await oneRow();
  const isOwn = (row: Record<string, unknown>) =>
    own.some((loaded) => sameRow(readable, loaded, keyOf(readable, row)));
  if (!rows.every(isOwn)) throw notFoundError();
}

/**
 * The error of a refused changeset of several rows, its entries that name a row (`[k]`, with the
 * row's key as `params.id`) at that row's index in the request's ids (`[j]`), the rows handed to
 * the run being those the gate left; on a query target, which lists no ids, at `""` with
 * `params.id`. Any other error as it is.
 */
async function atRequestRows(readable: AtscriptDbReadable<any>, error: unknown): Promise<unknown> {
  if (!(error instanceof DbError) || !error.errors.some((entry) => entry.params?.id)) return error;
  const { ids } = await current().get(dbActionBodySlot);
  const requested = actionTarget()?.kind === "ids" && Array.isArray(ids) ? ids : [];
  const entries = error.errors.map((entry) => {
    const id = entry.params?.id as Record<string, unknown> | undefined;
    const at = id ? /^\[\d+\]\.?/.exec(entry.path) : null;
    if (!id || !at) return entry;
    const index = requested.findIndex((requestedId) => sameRow(readable, requestedId, id));
    const rest = entry.path.slice(at[0].length);
    return { ...entry, path: index < 0 ? "" : rest ? `[${index}].${rest}` : `[${index}]` };
  });
  return new DbError(error.code, entries, error.message, { cause: error.cause });
}

/**
 * `runOperation()` of the set bases: the marked operation, bound to the controller's entity set,
 * by the grouping of its mark. On rows it answers {@link ODataRowsAnswer}; the entities it returns
 * are cut back to what a read serves ({@link servedAnswer}).
 */
export async function runSetOperation(
  host: OperationHost,
  input: ODataOperationInput,
  stale: StaleRow,
): Promise<ODataCallAnswer | ODataRowsAnswer> {
  const { operation, grouping } = currentMark();
  const { bound, readable } = host;
  // The one place that takes the adapter of every owner's rows: its rows are checked below.
  const adapter = odataAdapterOf(bound.ownership ? bound.ofAll() : bound);
  if (!adapter) {
    throw new Error(
      `runOperation(): the table "${readable.tableName}" is no table of an OData space`,
    );
  }
  // The backstop of `prepareRequest`'s check, for an override of it that forgot `super`.
  refuse(adapter.refusalOf(operation));
  const rows = (input.rows ?? input.ids) as readonly Record<string, unknown>[] | undefined;
  // moost-db's row load leaves a gap for an id it did not find (an action without a gate): the
  // row does not exist, as moost-db answers it, before any call.
  if (rows?.some((row) => row === null || row === undefined)) throw notFoundError();
  const target = rows && actionTarget();
  if (rows && rows.length > 1 && !target) {
    throw new Error(
      `runOperation(): several rows need an action on rows. Take them with @DbActionRows() or @DbActionIDs() in ${useControllerContext().getMethod()}`,
    );
  }
  if (rows) await refuseForeignRows(host, rows, target);
  const run = {
    operation,
    ...(rows ? { rows } : {}),
    ...(input.params ? { params: input.params as Record<string, unknown> } : {}),
    ...(input.extra ? { extra: input.extra } : {}),
    ...(grouping ? { grouping } : {}),
  };
  let ran: ODataCallAnswer | null;
  try {
    ran = await adapter.callOperation(run);
  } catch (error) {
    throw rows ? missingRow(await atRequestRows(readable, error)) : missingRow(error);
  }
  // A `412` on the caller's token.
  if (ran === null) throw await stale(keyOf(readable, rows![0]!));
  const table = { adapter, type: readable.type };
  const answer = servedAnswer(ran, run, adapter.options.connection?.(), table);
  return rows ? rowsAnswer(readable, rows, answer, stale, target) : answer;
}

/**
 * The base of a service's operations controller: what the generated operations base
 * (`<Service>OperationsBase` of the controllers module) extends. Its routes call the service's
 * unbound operations, one POST each, the parameters as the JSON body; there is no UI. Declare a
 * leaf over the generated base with Moost's `@Controller(path)` and `@Inherit()`, guard it and
 * register it:
 *
 * ```ts
 * ‎@Inherit()
 * ‎@Controller("api/sales/ops")
 * ‎@Authenticate(staff)
 * export class SalesOperations extends SalesOperationsBase {}
 * ```
 *
 * The space is the one registered under the service's name (`provideDbSpace(space, "sales")`,
 * the types' `@db.space`). The body is validated against the live operation type: an invalid one
 * answers moost-db's `400` envelope. An operation the live service no longer has answers `404`;
 * one it changed so that the build no longer fits answers `500` (logged). The service's failures
 * answer as a moost-db controller answers them (`400`, `409`, `502`, `504`, `429`).
 */
@UseValidationErrorTransform()
export class ODataOperationsController {
  /**
   * Calls the operation the current method is marked with (`@ODataOperation`), with `params` (the
   * body; none for a request without one) and, on OData v2, `extra`: parameters the operation does not declare, sent untyped (set
   * them in an override, never from a request). Answers `{ value, message?, messages?, details? }`.
   */
  protected async runOperation<R = unknown>(
    input: Pick<ODataOperationInput, "params" | "extra"> = {},
  ): Promise<ODataCallAnswer<R>> {
    const { operation } = currentMark();
    const space = resolveDbSpace(operation.service);
    if (!(space instanceof ODataSpace)) {
      throw new Error(
        `runOperation(): the space registered as "${operation.service}" is no OData space (createODataSpace)`,
      );
    }
    refuse(space.refusalOf(operation));
    // A request without a body gives no parameters (`@Body()` reads it as "").
    const { params } = input;
    // Called on no rows: never `null`, which is a row's version mismatch.
    const run = {
      operation,
      params: (params === undefined || params === null || (params as unknown) === ""
        ? {}
        : params) as Record<string, unknown>,
      ...(input.extra ? { extra: input.extra } : {}),
    };
    const answer = (await space.callOperation(run)) as ODataCallAnswer;
    return servedAnswer(answer, run, space.connection) as ODataCallAnswer<R>;
  }
}
