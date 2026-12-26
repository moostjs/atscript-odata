import {
  isAggregateExpr,
  isAggregateFn,
  isAggregateOfExpr,
  isLogicalKey,
  isSelectArithExpr,
  resolveAlias,
  type FilterExpr,
  type Uniquery,
} from "@uniqu/core";

import { encodePathSegment } from "../codec/key";
import { isNumberType, resolveType, type CodecType, type ResolvedType } from "../codec/types";
import { decodeStructured, decodeValue, toCount } from "../codec/value";
import type { EntitySetModel, PropertyModel, ServiceModel } from "../edm/model";
import { isObject } from "../edm/names";
import type {
  AggregateEntry,
  AggregateFunction,
  AggregateSpec,
  ODataRequest,
  OrderBySpec,
  ProtocolContext,
} from "../protocol";
import { ODataQueryError, type ODataAggregateReason } from "./errors";
import { evaluateFilter } from "./filter";
import { gate, openSet, pageSize, rootFilter, searchPhrase, searchTerm } from "./read";
import { resolvePath, rootScope, type QueryEnv, type ResolvedPath, type Scope } from "./scope";
import { orderByOf, wholeNumber } from "./uniquery";

type QueryOption = [name: string, value: string];
type Row = Record<string, unknown>;

/** What `$apply` offers on a set that declares it, in atscript-db's order (moost-db's `/meta`). */
const APPLY_FUNCTIONS: readonly AggregateFunction[] = [
  "sum",
  "count",
  "countDistinct",
  "avg",
  "min",
  "max",
];

/**
 * What an SAP service (RAP) aggregates with. Recorded S/4HANA traffic (2026-11-27) answered
 * `aggregate($count as …)` and `with countdistinct` with `501 Not Implemented`, on an analytical
 * set and on a plain one; sum, min, max and average worked.
 */
const SAP_FUNCTIONS: readonly AggregateFunction[] = ["sum", "avg", "min", "max"];

const METHODS: Record<Exclude<AggregateFunction, "count">, string> = {
  sum: "sum",
  min: "min",
  max: "max",
  avg: "average",
  countDistinct: "countdistinct",
};

/** A safe `$apply` alias: an OData simple identifier, ASCII only. */
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

const COUNT_TYPE: CodecType = {
  type: { kind: "primitive", name: "Int64" },
  collection: false,
  nullable: false,
};

const DOUBLE_TYPE: CodecType = {
  type: { kind: "primitive", name: "Double" },
  collection: false,
  nullable: true,
};

const DECIMAL_TYPE: CodecType = {
  type: { kind: "primitive", name: "Decimal" },
  collection: false,
  nullable: true,
};

function unsupported(
  message: string,
  path?: string,
  reason?: ODataAggregateReason,
): ODataQueryError {
  return new ODataQueryError("UNSUPPORTED_AGGREGATE", message, { path, reason });
}

/**
 * Why the entity set cannot be read grouped at all, or `undefined` when it can: `$apply` is
 * OData v4, and the service has to declare it (`Aggregation.ApplySupported` on the set, its type
 * or the container).
 */
function cannotAggregate(set: EntitySetModel, model: ServiceModel): string | undefined {
  if (model.version === "v2") {
    return (
      `${set.name} cannot be aggregated: OData v2 has no $apply. An analytical entity set ` +
      '(sap:semantics="aggregate") aggregates by the dimensions and measures of its $select, ' +
      "which Atscript OData does not support"
    );
  }
  if (!set.capabilities.applySupported) {
    return `${set.name} cannot be aggregated: the service declares no $apply for it (Aggregation.ApplySupported)`;
  }
  return undefined;
}

/**
 * The aggregate functions a grouped read of the entity set may use: none on OData v2, on a set
 * the service declares no `$apply` for, and on one that is not addressable; `sum`, `min`, `max`
 * and `avg` on an SAP service (`ServiceModel.vendor`), which answers `$count` and `countdistinct`
 * with `501`; all of {@link AggregateFunction} on any other.
 */
export function aggregateFunctions(set: EntitySetModel, model: ServiceModel): AggregateFunction[] {
  if (cannotAggregate(set, model) !== undefined || !set.capabilities.addressable) return [];
  return [...(model.vendor === "sap" ? SAP_FUNCTIONS : APPLY_FUNCTIONS)];
}

/**
 * Whether a grouped read of the entity set may have a `$search`: `false` on a set that can search
 * and can be aggregated, but not in one read, as its `ApplySupported` does not list `search`. By the
 * standard a missing list means every transformation; SAP CAP takes `search()` then and leaves it
 * out before a `groupby`, so only a list that names it counts.
 */
export function aggregatesSearch(set: EntitySetModel, model: ServiceModel): boolean {
  const { searchable, applySearch } = set.capabilities;
  return applySearch === true || !searchable || aggregateFunctions(set, model).length === 0;
}

/**
 * The `search()` of a grouped read, its term as `$search` writes it ({@link searchTerm}).
 * Parentheses are refused, and a raw term whose quotes do not close is sent as a phrase: the term
 * must not reach the transformations after it, the filter of a scope among them.
 */
function searchStep(search: string, set: EntitySetModel, env: QueryEnv): string | undefined {
  if (!aggregatesSearch(set, env.model)) {
    throw unsupported(
      "Totals of the rows found by a text search are not possible here; filter the rows instead",
      "$search",
      "search",
    );
  }
  if (/[()]/.test(search)) {
    throw new ODataQueryError(
      "INVALID_VALUE",
      "A text with parentheses cannot be searched for in a grouped read",
      { path: "$search" },
    );
  }
  const closed = /^(?:[^"\\]|"[^"\\]*")*$/.test(search);
  const term = closed ? searchTerm(search, env) : searchPhrase(search);
  return term === undefined ? undefined : `search(${term})`;
}

/** One computed column of a grouped read, as the request names it and as its rows carry it. */
export interface AggregateColumn {
  /** The key of the column in a result row: the alias of the spec. */
  alias: string;
  /** The alias the request gives it (`… as <odata>`): never the name of a member of the type. */
  odata: string;
  /** The type its value is decoded by. */
  type: CodecType;
}

/** Everything one grouped read comes down to. */
export interface AggregatePlan {
  /**
   * The request. Absent when there is nothing to ask the service: the filter matches no row, or
   * `$having` no group (see {@link empty}).
   */
  request?: ODataRequest;
  /**
   * Why there is no request: the filter can match no row (`rows`: an ungrouped read still answers
   * its one row), `$having` no group or the filter no row of a read with `$having` (`groups`).
   */
  empty?: "rows" | "groups";
  /** Qualified name of the entity type, and the entity set, the rows are grouped from. */
  target: { entityType: string; entitySet: string };
  /** The grouped property paths, `.` between segments, as the result rows carry them. */
  groupBy: string[];
  columns: AggregateColumn[];
}

interface Grouped {
  path: string;
  odata: string;
}

/** A path to one scalar property of the entity, through complex types only. */
function scalarPath(scope: Scope, path: string, env: QueryEnv, what: string): ResolvedPath {
  const resolved = resolvePath(scope, path, env);
  const { property } = resolved;
  if (resolved.viaNavigation || resolved.navigation) {
    throw unsupported(`"${resolved.label}" belongs to a related entity; ${what}`, path);
  }
  if (!property || property.collection || ["complex", "entity"].includes(property.type.kind)) {
    throw unsupported(`"${resolved.label}" is not a single value; ${what}`, path);
  }
  return resolved;
}

/** The `$apply` alias of a column: its own alias when that is safe, else a generated one. */
function odataAlias(alias: string, taken: ReadonlySet<string>, used: Set<string>): string {
  let name = alias;
  for (let n = 1; !IDENTIFIER.test(name) || taken.has(name) || used.has(name); n++) {
    name = `Aggregate${n}`;
  }
  used.add(name);
  return name;
}

/**
 * The type the value of `fn` over a property comes back as (not `count`, which has no field), as
 * Atscript DB types it: the property's own (a `sum`, `min` or `max` of an `Edm.Int64` a long, of
 * an `Edm.Decimal` a decimal), but an `avg`: a decimal over a decimal or a long, else a double.
 */
function valueType(fn: string, property: PropertyModel, type: ResolvedType): CodecType {
  if (fn === "countDistinct") return COUNT_TYPE;
  if (fn === "avg") {
    const exact = type.kind === "primitive" && (type.name === "Decimal" || type.name === "Int64");
    return exact ? DECIMAL_TYPE : DOUBLE_TYPE;
  }
  return { ...property, collection: false, nullable: true };
}

interface Planned extends AggregateColumn {
  text: string;
}

function planColumn(
  entry: AggregateEntry,
  odata: string,
  context: {
    scope: Scope;
    env: QueryEnv;
    set: EntitySetModel;
    offered: readonly AggregateFunction[];
    grouped: readonly Grouped[];
  },
): Planned {
  const { scope, env, set, offered, grouped } = context;
  const { fn, field, alias } = entry;
  if (!isAggregateFn(fn)) {
    const message = `Unknown aggregate function "${fn}"; use ${offered.join(", ")}`;
    throw new ODataQueryError("INVALID_VALUE", message, { path: "$select" });
  }
  if (!(APPLY_FUNCTIONS as readonly string[]).includes(fn)) {
    const message = `"${fn}" has no $apply form; use ${offered.join(", ")}`;
    throw unsupported(message, "$select", "function");
  }
  if (!offered.includes(fn as AggregateFunction)) {
    throw unsupported(
      `${set.name} is not aggregated with "${fn}": an SAP service answers $count and ` +
        `countdistinct in $apply with 501 Not Implemented; use ${offered.join(", ")}`,
      "$select",
      "function",
    );
  }
  if (field === "*") {
    if (fn !== "count") throw unsupported(`"${fn}" needs a field; only count takes *`, "$select");
    return { alias, odata, type: COUNT_TYPE, text: `$count as ${odata}` };
  }
  if (fn === "count") {
    throw unsupported(
      `count("${field}") has no $apply form: count the rows with count(*), or the distinct ` +
        "values with countDistinct",
      field,
    );
  }
  const resolved = scalarPath(scope, field, env, "aggregate a property of the entity");
  const property = resolved.property!;
  const type = resolveType(property.type, env.model);
  if ((fn === "sum" || fn === "avg") && !isNumberType(property.type, env.model)) {
    throw new ODataQueryError(
      "INVALID_VALUE",
      `Field "${field}" is not numeric — ${fn} needs a number, decimal or long field`,
      { path: "$select" },
    );
  }
  if (property.unit) {
    const unit = `${resolved.parentPath.replace(/\//g, ".")}${property.unit.path.replace(/\//g, ".")}`;
    if (!grouped.some((group) => group.path === unit)) {
      throw unsupported(
        `"${resolved.label}" holds amounts in the ${property.unit.kind} of "${unit}": group by ` +
          `"${unit}" to aggregate it`,
        field,
      );
    }
  }
  const method = METHODS[fn as Exclude<AggregateFunction, "count">];
  return {
    alias,
    odata,
    type: valueType(fn, property, type),
    text: `${resolved.odata} with ${method} as ${odata}`,
  };
}

/** `filter` with every key that is an alias of `aliases` written as its `$apply` alias. */
function renameAliases(filter: unknown, aliases: ReadonlyMap<string, string>): unknown {
  if (Array.isArray(filter)) return filter.map((item) => renameAliases(item, aliases));
  if (!isObject(filter)) return filter;
  const renamed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(filter)) {
    if (isLogicalKey(key)) renamed[key] = renameAliases(value, aliases);
    else renamed[aliases.get(key) ?? key] = value;
  }
  return renamed;
}

/** A stand-in property for a computed column, so `$having` can compare it with a literal. */
function columnProperty(column: AggregateColumn): PropertyModel {
  return {
    ...column.type,
    name: column.odata,
    computed: false,
    immutable: false,
    updateOnly: false,
    valueLists: [],
    annotations: {},
  };
}

/**
 * The refusal of a `$having` or `$sort` key that is neither a grouped property nor an alias, worded
 * as Atscript DB words it; a name the type does not have is refused as one (`UNKNOWN_PROPERTY`).
 */
function ungroupedKey(
  control: "$having" | "$sort",
  path: string,
  scope: Scope,
  env: QueryEnv,
): ODataQueryError {
  resolvePath(scope, path, env);
  const message = `${control} key "${path}" must be an aggregate alias or a $groupBy field`;
  return new ODataQueryError("INVALID_VALUE", message, { path });
}

/** The keys a filter compares, those inside `$and`, `$or` and `$not` too. */
function filterKeys(filter: unknown): string[] {
  if (Array.isArray(filter)) return filter.flatMap(filterKeys);
  if (!isObject(filter)) return [];
  return Object.entries(filter).flatMap(([key, value]) =>
    isLogicalKey(key) ? filterKeys(value) : [key],
  );
}

/**
 * The `filter()` step after the grouping: `$having` over the grouped properties and the
 * aliases. `false` when it can match no group.
 */
function havingStep(
  having: FilterExpr,
  scope: Scope,
  grouped: readonly Grouped[],
  columns: readonly AggregateColumn[],
  env: QueryEnv,
): string | boolean {
  const names = new Set([...grouped.map(({ path }) => path), ...columns.map(({ alias }) => alias)]);
  const outside = filterKeys(having).find((key) => !names.has(key));
  if (outside !== undefined) throw ungroupedKey("$having", outside, scope, env);

  const members = scope.members!;
  const properties: Record<string, PropertyModel> = {};
  for (const { path } of grouped) {
    const top = path.split(".")[0]!;
    properties[top] = members.properties[top]!;
  }
  for (const column of columns) properties[column.odata] = columnProperty(column);
  const groups: Scope = {
    members: { name: members.name, kind: "entity", properties, navigations: {}, key: [] },
    owners: [],
    label: "",
  };
  const aliases = new Map(columns.map((column) => [column.alias, column.odata]));
  return evaluateFilter(renameAliases(having, aliases) as FilterExpr, groups, env);
}

function orderByText(
  orderBy: readonly OrderBySpec[],
  grouped: readonly Grouped[],
  columns: readonly AggregateColumn[],
  scope: Scope,
  env: QueryEnv,
): string {
  return orderBy
    .map(({ path, desc }) => {
      const target =
        columns.find((column) => column.alias === path)?.odata ??
        grouped.find((group) => group.path === path)?.odata;
      if (target === undefined) throw ungroupedKey("$sort", path, scope, env);
      return `${target} ${desc ? "desc" : "asc"}`;
    })
    .join(",");
}

/**
 * Plans a grouped read: the `$apply` request and how its rows are decoded.
 *
 * `$apply=filter(<filter>)/groupby((<groupBy>),aggregate(<column>,…))/filter(<having>)`, then
 * `$orderby`, `$skip`, `$top` and `$count=true` over the groups. A column is `<property> with
 * <method> as <alias>` (`sum`, `min`, `max`, `average`, `countdistinct`) or `$count as <alias>`;
 * its `$apply` alias is the spec's alias unless that names a member of the entity type (which RAP
 * refuses: "Property name … is already used") or is no OData identifier, and the rows carry the
 * spec's alias either way. Without `groupBy` the step is `aggregate(…)`, without columns
 * `groupby((…))`. A draft-enabled set is grouped over its active entities.
 *
 * Refused with `UNSUPPORTED_AGGREGATE` before any request, from what `$metadata` tells:
 *
 * - a set without `$apply`: OData v2 (an analytical v2 set aggregates by `$select`, which is not
 *   supported), no `Aggregation.ApplySupported`; it offers no function, so an aggregate of it is
 *   refused as one the set does not offer;
 * - a function the set does not offer ({@link aggregateFunctions}), `count` of a field (no form),
 *   `sum` / `avg` of a property that is no number;
 * - an amount or quantity (`Measures.ISOCurrency`, `Measures.Unit`) whose currency or unit is not
 *   grouped by;
 * - a path through a navigation, a collection or a structured value; a free-text search.
 *
 * Where Atscript DB has a code of its own for the refusal, the error says why
 * ({@link ODataAggregateReason}).
 *
 * What the service alone knows (which properties a set lets you group by or aggregate, an amount
 * in a `$having` without its currency) it answers itself. A measure (`Aggregation.CustomAggregate`
 * on the property, as RAP writes it) is aggregated like any property, `<P> with <method>`: RAP
 * answers it as its own aggregation, and refuses only the shorthand `aggregate(<P>)` of a property
 * that is no custom aggregate, which the engine never writes.
 *
 * @throws ODataQueryError as above, `UNKNOWN_PROPERTY` for a path the type does not have,
 * `INVALID_VALUE` for an unknown function and for an alias used twice or equal to a grouped path,
 * and as `planRead` does for the filter.
 */
export function planAggregate(
  spec: AggregateSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
): AggregatePlan {
  const env: QueryEnv = { model, ctx };
  const set = openSet(spec.entitySet, env);
  const refused = cannotAggregate(set, model);
  if (refused) {
    throw spec.aggregates.length > 0
      ? unsupported(refused, "$select", "function")
      : unsupported(refused);
  }
  const scope = rootScope(set, model);
  const members = scope.members;
  if (!members) {
    throw new ODataQueryError(
      "UNKNOWN_ENTITY_SET",
      `The service has no entity type "${set.entityType}" for ${set.name}`,
      { path: set.name },
    );
  }
  let search: string | undefined;
  if (spec.search) {
    gate(scope, "searchable");
    search = searchStep(spec.search, set, env);
  }

  const grouped: Grouped[] = spec.groupBy.map((path) => {
    const resolved = scalarPath(scope, path, env, "group by a property of the entity");
    return { path, odata: resolved.odata };
  });

  const taken = new Set([...Object.keys(members.properties), ...Object.keys(members.navigations)]);
  const used = new Set<string>();
  const seen = new Set<string>();
  const context = {
    scope,
    env,
    set,
    offered: aggregateFunctions(set, model),
    grouped,
  };
  const columns = spec.aggregates.map((entry) => {
    if (seen.has(entry.alias)) {
      throw new ODataQueryError("INVALID_VALUE", `Duplicate alias "${entry.alias}"`, {
        path: "$select",
      });
    }
    if (grouped.some((group) => group.path === entry.alias)) {
      throw new ODataQueryError(
        "INVALID_VALUE",
        `Alias "${entry.alias}" collides with the grouped property "${entry.alias}"`,
        { path: "$select" },
      );
    }
    seen.add(entry.alias);
    return planColumn(entry, odataAlias(entry.alias, taken, used), context);
  });
  if (grouped.length === 0 && columns.length === 0) {
    throw unsupported("A grouped read needs a property to group by or an aggregate", "$groupBy");
  }

  const plan: AggregatePlan = {
    target: { entityType: members.name, entitySet: set.name },
    groupBy: grouped.map((group) => group.path),
    columns: columns.map(({ alias, odata, type }) => ({ alias, odata, type })),
  };

  let filter: string | undefined;
  try {
    filter = rootFilter(spec, scope, env);
  } catch (error) {
    if (error instanceof ODataQueryError && error.code === "MATCHES_NOTHING") {
      // An ungrouped read over no row is its one row, unless `$having` filters it: no group then,
      // as SQL answers.
      return { ...plan, empty: spec.having ? "groups" : "rows" };
    }
    throw error;
  }
  const having = spec.having ? havingStep(spec.having, scope, grouped, columns, env) : true;
  if (having === false) return { ...plan, empty: "groups" };
  if (having !== true) gate(scope, "filterable");

  const steps: string[] = [];
  if (search !== undefined) steps.push(search);
  if (filter !== undefined) steps.push(`filter(${filter})`);
  const keys = grouped.map((group) => group.odata).join(",");
  const computed = columns.map((column) => column.text).join(",");
  if (grouped.length === 0) steps.push(`aggregate(${computed})`);
  else
    steps.push(
      columns.length > 0 ? `groupby((${keys}),aggregate(${computed}))` : `groupby((${keys}))`,
    );
  if (typeof having === "string") steps.push(`filter(${having})`);

  const query: QueryOption[] = [["$apply", steps.join("/")]];
  if (spec.orderBy && spec.orderBy.length > 0) {
    gate(scope, "sortable");
    query.push(["$orderby", orderByText(spec.orderBy, grouped, columns, scope, env)]);
  }
  const skip = pageSize(spec.skip, "$skip");
  if (skip) query.push(["$skip", String(skip)]);
  const top = pageSize(spec.top, "$top");
  if (top !== undefined) query.push(["$top", String(top)]);
  if (spec.count) {
    gate(scope, "countable");
    query.push(["$count", "true"]);
  }
  plan.request = { method: "GET", path: encodePathSegment(set.name), query };
  return plan;
}

// ---------------------------------------------------------------------------------------------
// Rows

function valueAt(row: Row, segments: readonly string[]): unknown {
  let current: unknown = row;
  for (const segment of segments) {
    if (current === null || typeof current !== "object") return null;
    current = (current as Row)[segment];
  }
  return current ?? null;
}

function place(row: Row, segments: readonly string[], value: unknown): void {
  let target = row;
  for (const segment of segments.slice(0, -1)) {
    const next = target[segment];
    target = (target[segment] = next !== null && typeof next === "object" ? next : {}) as Row;
  }
  target[segments.at(-1)!] = value;
}

/**
 * One row of a grouped read's answer as the caller asked for it: the grouped properties decoded
 * by their types (a path through a complex type nested, `Address.City` as `{ Address: { City } }`)
 * and every column under the spec's alias, decoded by its type (a decimal and a long as strings,
 * a count as a number). Instance annotations of the service (`Total@odata.type`) are dropped.
 */
export function readAggregateRow(
  item: Row,
  plan: AggregatePlan,
  model: ServiceModel,
  ctx: ProtocolContext,
): Row {
  const decoded = decodeStructured(item, plan.target.entityType, "entity", model, ctx);
  const row: Row = {};
  for (const path of plan.groupBy) {
    const segments = path.split(".");
    place(row, segments, valueAt(decoded, segments));
  }
  for (const column of plan.columns) {
    const value = item[column.odata] ?? null;
    // A count is a number, though its type is `Edm.Int64` (a long's text otherwise).
    row[column.alias] =
      column.type === COUNT_TYPE
        ? (toCount(value) ?? value)
        : decodeValue(value, column.type, ctx, model);
  }
  return row;
}

/**
 * The one row an ungrouped read answers over no matching row: every count `0`, every other
 * column `null`.
 */
export function emptyAggregateRow(plan: AggregatePlan): Row {
  const row: Row = {};
  for (const column of plan.columns) row[column.alias] = column.type === COUNT_TYPE ? 0 : null;
  return row;
}

// ---------------------------------------------------------------------------------------------
// Uniquery

const AGGREGATE_CONTROLS = new Set([
  "$groupBy",
  "$select",
  "$having",
  "$sort",
  "$skip",
  "$limit",
  "$count",
  "$search",
  "$rowOrder",
]);

function entryOf(entry: unknown, groupBy: readonly string[]): AggregateEntry | undefined {
  if (typeof entry === "string") {
    if (!groupBy.includes(entry)) {
      throw new ODataQueryError(
        "INVALID_VALUE",
        `Plain field "${entry}" in $select must also appear in $groupBy`,
        { path: "$select" },
      );
    }
    return undefined;
  }
  if (!isAggregateExpr(entry)) {
    throw unsupported(
      "$select of a grouped read takes grouped fields and aggregates ({ $fn, $field, $as }); " +
        "calendar buckets and expressions have no $apply form here",
      "$select",
      isAggregateOfExpr(entry) || isSelectArithExpr(entry) ? "expression" : undefined,
    );
  }
  if (typeof entry.$field !== "string") {
    const message = "countDistinct over several fields has no $apply form";
    throw unsupported(message, "$select", "fieldList");
  }
  if (entry.$where !== undefined) {
    const message = "A conditional aggregate ($where) has no $apply form here";
    throw unsupported(message, "$select", "condition");
  }
  return { fn: entry.$fn, field: entry.$field, alias: resolveAlias(entry) };
}

/**
 * Converts the grouped query of `@atscript/db-client`'s `aggregate()` into an
 * {@link AggregateSpec}: `filter`, `$groupBy` (absent is `[]`, one group), `$select` (grouped
 * fields, each also in `$groupBy`, and `{ $fn, $field, $as? }` entries under `$as` or
 * `{fn}_{field}`, `count_star` for `count(*)`), `$having`, `$sort`, `$skip` / `$limit`, `$count`
 * and `$search` (which the planner refuses).
 *
 * `$rowOrder` is of `first` and `last` alone, which `$apply` has no form for: the spec carries the
 * function without it, and the planner refuses the function.
 *
 * @throws ODataQueryError `UNSUPPORTED_AGGREGATE` for a control or a `$select` entry `$apply` has
 * no form for here (`$from`, calendar buckets, expressions, conditions, field lists);
 * `INVALID_VALUE` for a malformed one, and for `first` or `last` without a `$rowOrder` or the
 * reverse.
 */
export function aggregateSpecFromUniquery(
  entitySet: string,
  query: Uniquery | undefined,
  options: { ignoreControls?: readonly string[] } = {},
): AggregateSpec {
  const controls = (query?.controls ?? {}) as Record<string, unknown>;
  for (const [control, value] of Object.entries(controls)) {
    if (value === undefined || AGGREGATE_CONTROLS.has(control)) continue;
    if (options.ignoreControls?.includes(control)) continue;
    const reason = control === "$from" ? "twoLevels" : undefined;
    throw unsupported(`${control}: the control has no $apply form`, control, reason);
  }
  const groupBy = controls.$groupBy ?? [];
  if (!Array.isArray(groupBy) || !groupBy.every((path) => typeof path === "string")) {
    throw new ODataQueryError("INVALID_VALUE", "$groupBy must be a list of field paths", {
      path: "$groupBy",
    });
  }
  const select = controls.$select ?? [];
  if (!Array.isArray(select)) {
    throw new ODataQueryError("INVALID_VALUE", "$select of a grouped read must be a list", {
      path: "$select",
    });
  }
  const spec: AggregateSpec = {
    entitySet,
    groupBy: [...groupBy],
    aggregates: select
      .map((entry: unknown) => entryOf(entry, groupBy))
      .filter((entry): entry is AggregateEntry => entry !== undefined),
  };
  const ordersRows = spec.aggregates.some(({ fn }) => fn === "first" || fn === "last");
  if (ordersRows !== (controls.$rowOrder !== undefined)) {
    const message = ordersRows
      ? "$rowOrder is required when first() or last() is used"
      : "$rowOrder orders rows for first()/last() only";
    throw new ODataQueryError("INVALID_VALUE", message, { path: "$rowOrder" });
  }
  const filter = query?.filter as FilterExpr | undefined;
  if (filter && Object.keys(filter).length > 0) spec.filter = filter;
  const having = controls.$having as FilterExpr | undefined;
  if (having && Object.keys(having).length > 0) spec.having = having;
  const orderBy = orderByOf(controls.$sort, "");
  if (orderBy) spec.orderBy = orderBy;
  if (controls.$skip !== undefined) spec.skip = wholeNumber(controls.$skip, "$skip", "");
  if (controls.$limit !== undefined) spec.top = wholeNumber(controls.$limit, "$limit", "");
  if (controls.$count) spec.count = true;
  const search = controls.$search;
  if (typeof search === "string" && search !== "") spec.search = search;
  return spec;
}
