import type { ClientError, TCrudPermissions, TDbInsertManyResult } from "@atscript/db-client";
import { viewEntryType } from "@atscript/db/meta";
import {
  allowedWrites,
  ODataQueryError,
  ODataWriteError,
  structuredMembers,
  writeRefusal,
  type EntitySetDescription,
  type EntitySetWrite,
  type ODataWriteResult,
  type ServiceModel,
  type StructuredMembers,
} from "@atscript/odata";

import type { TAtscriptAnnotatedType, TAtscriptTypeObject } from "@atscript/typescript/utils";

import { insertOnly, readOnlyView, rowsFailed, writeRefused } from "./errors";
import type { ODataClientView } from "./views";

/** The write operations of db-client's `Client`, by the names `crud` lists them under. */
export type WriteOperation = "insert" | "update" | "replace" | "remove";

const WRITE_OPERATIONS: readonly WriteOperation[] = ["insert", "update", "replace", "remove"];

/** The kind of write each operation is, as `writeRefusal` of `@atscript/odata` names it. */
const WRITES: Record<WriteOperation, EntitySetWrite> = {
  insert: "insert",
  update: "update",
  replace: "update",
  remove: "delete",
};

function own<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** A plain object, as a JSON payload holds one: not an array, a date or another class. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Why the client may not run `operation` on the entity set `set` describes: what `writeRefusal`
 * of `@atscript/odata` says, the rule a Moost server and the engine follow too; for a set the
 * service model does not have (`set` undefined), `UNKNOWN_ENTITY_SET`. `undefined` when the
 * write is allowed.
 */
export function refusalOf(
  set: EntitySetDescription | undefined,
  entitySet: string,
  operation: WriteOperation,
): ODataWriteError | undefined {
  if (!set) {
    return new ODataWriteError(
      "UNKNOWN_ENTITY_SET",
      `"${operation}" is not possible: the service has no entity set "${entitySet}"`,
      { path: entitySet },
    );
  }
  return writeRefusal(set, WRITES[operation]);
}

/** What a client serves: an entity set by its annotated type, or a view of it by the view's. */
export interface WriteTarget {
  readonly entitySet: string;
  readonly type: TAtscriptAnnotatedType;
  readonly view?: ODataClientView | undefined;
}

/**
 * Why the annotated type takes no `operation`, whatever the service allows: a view that is not
 * `@db.view.writable` takes no write, an `@db.table.appendOnly` table (a view's is its entry) only
 * inserts. `undefined` when the type allows the write.
 */
export function typeRefusal(
  { entitySet, type, view }: WriteTarget,
  operation: WriteOperation,
): ClientError | undefined {
  if (view && !view.writable) return readOnlyView(operation, view.name);
  if (operation === "insert") return undefined;
  const table = viewEntryType(type) ?? type;
  const appendOnly = (table.metadata as ReadonlyMap<string, unknown>).has("db.table.appendOnly");
  return appendOnly ? insertOnly(operation, entitySet) : undefined;
}

/**
 * The writes the service (`allowedWrites`) and the type ({@link typeRefusal}) allow, as moost-db
 * lists them in `crud`.
 */
export function writeCrud(set: EntitySetDescription, target: WriteTarget): TCrudPermissions {
  const allowed = allowedWrites(set);
  const crud: TCrudPermissions = {};
  for (const operation of WRITE_OPERATIONS) {
    if (allowed[WRITES[operation]] && !typeRefusal(target, operation)) crud[operation] = [];
  }
  return crud;
}

/** The members of the entity type of an entity set. */
export function membersOf(model: ServiceModel, entitySet: string): StructuredMembers | undefined {
  const set = own(model.entitySets, entitySet);
  return set ? structuredMembers(set.entityType, "entity", model) : undefined;
}

/**
 * The key of one entity, taken from a row or from an identifier object: every key property,
 * nothing else.
 *
 * @param at prefix of the error path: `""`, or `[i].` for a row of an array
 * @throws ODataQueryError `INVALID_KEY` naming the first key property that has no value.
 */
export function keyOf(
  row: Record<string, unknown>,
  key: readonly string[],
  entitySet: string,
  at = "",
): Record<string, unknown> {
  if (key.length === 0) {
    throw new ODataQueryError("INVALID_KEY", `${entitySet} declares no key`, { path: at });
  }
  const picked: Record<string, unknown> = {};
  for (const name of key) {
    const value = Object.hasOwn(row, name) ? row[name] : undefined;
    if (value === undefined || value === null) {
      throw new ODataQueryError(
        "INVALID_KEY",
        `${entitySet} is identified by ${key.join(", ")}: "${name}" has no value`,
        { path: `${at}${name}` },
      );
    }
    picked[name] = value;
  }
  return picked;
}

/**
 * `row` without its key properties and its `undefined` ones, which Atscript DB takes as not
 * given: the members a partial update sends.
 */
export function withoutKey(
  row: Record<string, unknown>,
  key: readonly string[],
): Record<string, unknown> {
  const rest: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(row)) {
    if (value !== undefined && !key.includes(name)) rest[name] = value;
  }
  return rest;
}

/** `$replace`, `$insert`, … : the array operators of an atscript-db patch. */
const ARRAY_OPERATORS = new Set(["$replace", "$insert", "$upsert", "$update", "$remove"]);
/** `$inc`, `$dec`, `$mul`: the field operators of an atscript-db patch. */
const FIELD_OPERATORS = new Set(["$inc", "$dec", "$mul"]);

/**
 * One value of an atscript-db patch as an OData partial update sends it. A collection is always
 * sent whole, so `{ $replace: [...] }` becomes the array itself; the other array operators and
 * the field operators have no OData form and are refused. A nested object (a complex value) is
 * looked into, an array is sent as it is.
 */
function patchValue(value: unknown, path: string): unknown {
  if (!isPlainObject(value)) return value;
  const keys = Object.keys(value);
  const arrayOperators = keys.filter((name) => ARRAY_OPERATORS.has(name));
  if (arrayOperators.length > 0) {
    if (keys.length === 1 && keys[0] === "$replace") return value.$replace;
    const named = arrayOperators.filter((name) => name !== "$replace").join(", ");
    throw writeRefused(
      "UNSUPPORTED_ARRAY_OPERATOR",
      path,
      `"${path}": ${named || keys.join(", ")} cannot be sent to OData, which replaces a collection as a whole; send the whole array`,
    );
  }
  const fieldOperators = keys.filter((name) => FIELD_OPERATORS.has(name));
  if (fieldOperators.length > 0) {
    throw writeRefused(
      "UNSUPPORTED_FIELD_OPERATOR",
      path,
      `"${path}": ${fieldOperators.join(", ")} cannot be sent to OData, which has no arithmetic in an update; send the new value`,
    );
  }
  let copy: Record<string, unknown> | undefined;
  for (const name of keys) {
    const next = patchValue(value[name], `${path}.${name}`);
    if (next !== value[name]) (copy ??= { ...value })[name] = next;
  }
  return copy ?? value;
}

/**
 * Checks one row of an update or replace (its `$cas` taken out by {@link versionOf}) for what
 * OData cannot express and returns it in the form the engine sends:
 *
 * - a navigation member is refused (`UNSUPPORTED_DEEP_UPDATE`): an update or replace cannot
 *   change related entities;
 * - an update (`patch`) has its operators translated: `$replace` becomes the array, every other
 *   array operator (`UNSUPPORTED_ARRAY_OPERATOR`) and field operator
 *   (`UNSUPPORTED_FIELD_OPERATOR`) is refused.
 *
 * Anything that is not a plain object comes back as it is, for the preflight to refuse.
 *
 * @param at prefix of the error path: `""`, or `[i].` for a row of an array
 * @throws ClientError 400, or ODataWriteError `UNSUPPORTED_DEEP_UPDATE`, before anything is sent.
 */
export function writableRow(
  row: unknown,
  members: StructuredMembers | undefined,
  patch: boolean,
  at: string,
): unknown {
  if (!isPlainObject(row)) return row;
  let copy: Record<string, unknown> | undefined;
  for (const [name, value] of Object.entries(row)) {
    if (value === undefined) continue;
    const path = `${at}${name}`;
    if (own(members?.navigations, name)) {
      // The engine's own refusal, raised before the entity's ETag is read.
      throw new ODataWriteError(
        "UNSUPPORTED_DEEP_UPDATE",
        `"${path}" is a navigation: an OData ${patch ? "update" : "replace"} cannot change related entities; write them one by one`,
        { path },
      );
    }
    if (!patch) continue;
    const next = patchValue(value, path);
    if (next !== value) (copy ??= { ...row })[name] = next;
  }
  return copy ?? row;
}

/**
 * Refuses `$cas` (`CAS_NOT_SUPPORTED`) where there is no version token to compare: on an insert,
 * and on an entity set that declares no optimistic concurrency (its type has no
 * `@db.column.version.token` field).
 */
export function checkCas(
  row: unknown,
  at: string,
  why = "the entity set has no version token",
): void {
  if (!isPlainObject(row) || row.$cas === undefined) return;
  const path = `${at}$cas`;
  throw writeRefused(
    "CAS_NOT_SUPPORTED",
    path,
    `"${path}": ${why}, so the write cannot be made conditional on one; leave $cas out (the write then overwrites the entity)`,
  );
}

/**
 * The version token a row of an update or replace carries, as moost-db reads it: `$cas` with
 * the token field (`{ __etag: "<ETag>" }`), or the token field itself, a non-empty string, as a
 * row comes from a read. Both are taken out of the row: the token is never sent as a property.
 *
 * @param token the type's `@db.column.version.token` field; without one, `$cas` is refused
 * @throws ClientError 400 `CAS_NOT_SUPPORTED`: `$cas` without a token field, of another field or
 *   not a string, or different from the token field the row carries.
 */
export function versionOf(
  row: unknown,
  token: string | undefined,
  at: string,
): { row: unknown; version?: string } {
  if (!token) {
    checkCas(row, at);
    return { row };
  }
  if (!isPlainObject(row) || (row.$cas === undefined && !Object.hasOwn(row, token))) {
    return { row };
  }
  const { $cas, [token]: carried, ...rest } = row;
  let version = typeof carried === "string" && carried !== "" ? carried : undefined;
  if ($cas !== undefined) {
    const path = `${at}$cas`;
    const entries = isPlainObject($cas) ? Object.entries($cas) : [];
    const [name, value] = entries[0] ?? [];
    if (entries.length !== 1 || name !== token || typeof value !== "string") {
      throw writeRefused(
        "CAS_NOT_SUPPORTED",
        path,
        `"${path}": an OData write is conditional on the entity's ETag, its version token: $cas: { ${token}: "<ETag>" }`,
      );
    }
    if (version !== undefined && version !== value) {
      throw writeRefused(
        "CAS_NOT_SUPPORTED",
        path,
        `"${path}": the version differs from the "${at}${token}" the row carries`,
      );
    }
    version = value;
  }
  return version === undefined ? { row: rest } : { row: rest, version };
}

/** The version token field of an entity set's type: its `@db.column.version.token` property. */
export function versionTokenOf(type: TAtscriptAnnotatedType): string | undefined {
  if (type.type.kind !== "object") return undefined;
  for (const [name, prop] of (type.type as TAtscriptTypeObject).props) {
    if ((prop.metadata as ReadonlyMap<string, unknown>).has("db.column.version.token")) return name;
  }
  return undefined;
}

/**
 * What `Client` reports as the id of an inserted row: the key value for a single key property,
 * the key object for a composite key, as moost-db answers. `undefined` without a key.
 */
export function insertedIdOf(
  key: Record<string, unknown> | undefined,
  names: readonly string[],
): unknown {
  if (!key) return undefined;
  return names.length === 1 ? key[names[0]!] : key;
}

/**
 * The key a created entity has when the service does not tell it: the key of the payload, when
 * every key property is in it and none of them is assigned by the service (`computed`, or
 * `updateOnly`: a key no create sets).
 */
export function payloadKey(
  row: Record<string, unknown>,
  members: StructuredMembers | undefined,
): Record<string, unknown> | undefined {
  if (!members || members.key.length === 0) return undefined;
  const key: Record<string, unknown> = {};
  for (const name of members.key) {
    const value = row[name];
    const property = own(members.properties, name);
    if (value === undefined || value === null || property?.computed || property?.updateOnly) {
      return undefined;
    }
    key[name] = value;
  }
  return key;
}

/**
 * The answer of an array insert of several rows, sent each in a changeset of its own, as a Moost
 * server answers `insertMany`: `{ insertedCount, insertedIds }` when every row was created; when
 * rows failed, {@link rowsFailed}: the first failed row's `ClientError` with every failed row's
 * entries at that row and an `INSERTED` entry for each row created.
 *
 * @param mapped what a failed row's error is answered with (the client's `toClientError`)
 */
export function insertedRows(
  settled: readonly PromiseSettledResult<ODataWriteResult>[],
  rows: readonly Record<string, unknown>[],
  idOf: (row: Record<string, unknown>, result: ODataWriteResult) => unknown,
  mapped: (error: unknown) => unknown,
): TDbInsertManyResult {
  const created: { index: number; insertedId: unknown }[] = [];
  const failed: { index: number; error: unknown }[] = [];
  settled.forEach((outcome, index) => {
    if (outcome.status === "rejected") failed.push({ index, error: mapped(outcome.reason) });
    else created.push({ index, insertedId: idOf(rows[index]!, outcome.value) });
  });
  if (failed.length > 0) throw rowsFailed(rows.length, failed, created);
  return { insertedCount: created.length, insertedIds: created.map((row) => row.insertedId) };
}
