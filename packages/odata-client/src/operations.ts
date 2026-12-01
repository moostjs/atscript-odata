import type { TDbActionInfo } from "@atscript/db-client";
import {
  describeEntitySet,
  operationOf,
  operationsOf,
  operationWrites,
  opsLayout,
  runOperation,
  sendsRowToken,
  VERSION_TOKEN,
  writeFailureOf,
  type ODataCallAnswer,
  type ODataCallInput,
  type ODataOperationConnection,
  type ODataRowsAnswer,
  type ODataRunInput,
  type ODataSendInit,
  type PlanOperation,
} from "@atscript/odata";
import type { TAtscriptAnnotatedType, TAtscriptTypeObject } from "@atscript/typescript/utils";

import { ClientError } from "@atscript/db-client";

import { notFound, rowsFailed, versionMismatch } from "./errors";

/** A db action of an entity set: an operation of the live service bound to the set's type. */
export interface SetAction {
  /** Its entry in `meta().actions`. */
  info: TDbActionInfo;
  op: PlanOperation;
  /** The live `<Name>Params` type: the form, which the input is validated against. */
  form: TAtscriptAnnotatedType;
  /** A call writes (a v4 action, a v2 import that is not a `GET`): it sends the row's token. */
  writes: boolean;
}

/**
 * The db actions of an entity set, as a Moost server's generated base declares them: every
 * operation of the connection's selection bound to the set's type, named by its key in `ops` (the
 * local name), at its level, with `processor: "backend"`, the label of the live type
 * (`@meta.label`, else the local name) and `inputForm` when the type has properties. An operation
 * whose type the connection lacks cannot be called and is left out.
 *
 * @param url the URL the client is known by: `value` is `<url>/actions/<name>`, the route a Moost
 * server serves the action at (nothing is fetched from it)
 */
export function setActions(
  connection: ODataOperationConnection,
  entitySet: string,
  url: string,
): SetAction[] {
  const group = opsLayout({ operations: operationsOf(connection) }).sets.find(
    (set) => set.entitySet === entitySet,
  );
  const actions: SetAction[] = [];
  for (const { key, op } of group?.entries ?? []) {
    const form = connection.types[op.type];
    if (!form) continue;
    const label = (form.metadata as ReadonlyMap<string, unknown>).get("meta.label");
    const info: TDbActionInfo = {
      name: key,
      label: typeof label === "string" && label !== "" ? label : op.localName,
      level: op.level ?? "table",
      processor: "backend",
      value: `${url}/actions/${key}`,
    };
    if ((form.type as TAtscriptTypeObject).props?.size) info.inputForm = op.type;
    const writes = operationWrites(operationOf(connection.service.model, op));
    actions.push({ info, op, form, writes });
  }
  return actions;
}

/** The value at a dot path of a row. */
function valueAt(row: Record<string, unknown>, path: string): unknown {
  let value: unknown = row;
  for (const segment of path.split(".")) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[segment];
  }
  return value;
}

/**
 * Whether the live service offers the action on the row: its availability path (`available`)
 * is not `false` there. `null` or a missing value is unknown: the service decides.
 */
export function offered(action: SetAction, row: Record<string, unknown>): boolean {
  return action.op.available === undefined || valueAt(row, action.op.available) !== false;
}

/** Deletes the value at a dot path of a row, and the objects on the way that it leaves empty. */
export function dropPath(row: Record<string, unknown>, path: string): void {
  const segments = path.split(".");
  const parents: Record<string, unknown>[] = [row];
  for (const segment of segments.slice(0, -1)) {
    const next = parents.at(-1)![segment];
    if (next === null || typeof next !== "object") return;
    parents.push(next as Record<string, unknown>);
  }
  delete parents.at(-1)![segments.at(-1)!];
  for (let i = parents.length - 1; i > 0; i--) {
    if (Object.keys(parents[i]!).length > 0) break;
    delete parents[i - 1]![segments[i - 1]!];
  }
}

/** The entity set a run is bound to: the input's, or that of the operation's handle. */
export function runEntitySet(input: ODataRunInput): string | undefined {
  return typeof input.operation === "string" ? input.entitySet : input.operation.entitySet;
}

/** What moost-db answers a `412` on a row's token: the entity read, its current token, or `404`. */
async function staleRow(
  connection: ODataOperationConnection,
  entitySet: string,
  row: Record<string, unknown>,
  init: ODataSendInit,
): Promise<ClientError> {
  const { service } = connection;
  const set = describeEntitySet(service.model, entitySet, service.context);
  const key = Object.fromEntries(set.key.map((name) => [name, row[name]]));
  const current = await service.readOne({ entitySet, key }, init);
  return current ? versionMismatch(current.etag) : notFound();
}

/**
 * Runs an operation with the core runner (`runOperation` of `@atscript/odata`). A browser
 * connection holds no verdicts: what the live service has is called, and what it lacks fails
 * (`UNKNOWN_OPERATION`).
 *
 * A call that sends a row's version token (`__etag`: a call that writes; see `sendsRowToken`) which
 * the service refuses with `412` is answered as moost-db answers a stale write: the entity is read,
 * and the error is a `VersionMismatchError` with its current token, or a 404 when it is gone; on
 * one row it is thrown, on several it is that row's error in `failed`. Without the token the runner
 * reads the ETag itself (on one row again after a `412`, three attempts, then
 * `SERIALIZATION_FAILURE`). A row the service has no entity for (that read finds none, or the call
 * is answered `404` or `410`) is moost-db's 404 (`notFound()`), as a Moost server answers it.
 * Anything else is left as the engine throws it.
 */
export async function callOperation(
  connection: ODataOperationConnection,
  input: ODataRunInput,
  init: ODataSendInit,
): Promise<ODataCallAnswer> {
  const rows = input.rows ?? [];
  const entitySet = runEntitySet(input);
  // Only a call that sends the row's own token can meet a change of it (not one with `*`).
  const sendsToken = sendsRowToken(connection, input);
  /** A `412` on the row's own token: its version mismatch. */
  const stale = (row: Record<string, unknown> | undefined, error: unknown) =>
    sendsToken &&
    entitySet !== undefined &&
    typeof row?.[VERSION_TOKEN] === "string" &&
    row[VERSION_TOKEN] !== "" &&
    writeFailureOf(error) === "changed";
  /** The answer of a row's failure: its version mismatch, its 404, else the engine's error. */
  const rowError = async (row: Record<string, unknown>, error: unknown) => {
    if (stale(row, error)) return staleRow(connection, entitySet!, row, init);
    return writeFailureOf(error) === "not-found" ? notFound() : error;
  };
  let answer: ODataCallAnswer;
  try {
    answer = await runOperation(connection, input, init);
  } catch (error) {
    throw rows.length === 1 ? await rowError(rows[0]!, error) : error;
  }
  if (answer.failed) {
    answer.failed = await Promise.all(
      answer.failed.map(async ({ index, error }) => ({
        index,
        error: await rowError(rows[index]!, error),
      })),
    );
  }
  return answer;
}

/**
 * The answer of an action on rows, as a Moost server's generated base answers it: moost-db's action
 * target summary (`matched`, `processed`, `skipped`, `failed` with each row's `status` and
 * `code`), with one `value` per row and the service's messages. The browser has no availability
 * gate: every given row is run, none skipped. Every row failed: {@link rowsFailed} (one row
 * never comes here: the runner throws its error).
 *
 * @param mapped what a failed row's error is answered with (the client's `toClientError`)
 */
export function rowsAnswer(
  answer: ODataCallAnswer,
  rows: readonly Record<string, unknown>[],
  key: readonly string[],
  mapped: (error: unknown) => unknown,
): ODataRowsAnswer {
  const failed = (answer.failed ?? []).map(({ index, error }) => ({ index, error: mapped(error) }));
  if (failed.length > 0 && failed.length === rows.length) throw rowsFailed(rows.length, failed);
  const result: ODataRowsAnswer = {
    matched: rows.length,
    processed: rows.length - failed.length,
    skipped: [],
    failed: failed.map(({ index, error }) => {
      const id = Object.fromEntries(key.map((name) => [name, rows[index]![name]]));
      if (!(error instanceof ClientError)) {
        return { id, reason: error instanceof Error ? error.message : String(error), status: 500 };
      }
      const { code } = error.body;
      return Object.assign(
        { id, reason: error.body.message, status: error.status },
        code ? { code } : {},
      );
    }),
    value: answer.value as unknown[],
  };
  if (answer.message !== undefined) result.message = answer.message;
  if (answer.messages) result.messages = answer.messages;
  if (answer.details) result.details = answer.details;
  return result;
}

/** An operation named without its form: how `call` reaches one the build does not know. */
export interface ODataOperationName {
  /** The registered service (`@db.space`). */
  service: string;
  /** The name the engine calls it by: the import name, or for a v4 bound one the qualified name. */
  operation: string;
  /** A bound operation: the entity set it is called on. */
  entitySet?: string;
}

/** The options of one `call` of the client factory. */
export interface ODataOperationCallOptions {
  /** Aborts the call. */
  signal?: AbortSignal;
  /** `false`: the call is not auto-batched with the calls of the same pass, it goes out alone. */
  batch?: false;
  /**
   * Sent as `Accept-Language`, so the service's messages come in it, as the clients send the
   * locale atscript-ui asks them for (unless the factory's `locale` is `"ignore"`, or its `call`
   * headers name one).
   */
  locale?: string;
}

/** What `callByName` (an untyped call of an operation) takes. */
export interface ODataUntypedCallInput extends ODataCallInput<
  Record<string, unknown>,
  Record<string, unknown>
> {
  /** With a name, a bound operation: the entity set it is called on. */
  entitySet?: string;
}
