import {
  hostComputeInputs,
  planHostSelect,
  resolveProp,
  viewEntryType,
  writableViewReadOnlyFields,
  type THostComputeFn,
} from "@atscript/db/meta";
import { ODataQueryError } from "@atscript/odata";
import { isSameProp, type TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { isBucketExpr, resolveAlias, type ComputedExpr } from "@uniqu/core";

import { hostFieldRefused, type HostFieldUse } from "./errors";
import { dropPath } from "./operations";

type Node = TAtscriptAnnotatedType;
type Row = Record<string, unknown>;

/**
 * A view a client of the factory reads (`ODataClientTarget.view`): a thin view of the client's
 * entity set, whose type is the client's `type`. Its reads go to the entity set, its host fields
 * are computed after each read, and its writes, when it is `@db.view.writable`, go to the entity
 * set without the view's own fields.
 */
export interface ODataClientView {
  /** The view's name: its `@db.view`, else its declaration name. */
  readonly name: string;
  /**
   * The fields a write through the view drops: the top-level fields a `@db.view.writable` view
   * declares itself (its host fields) rather than inherits (`writableViewReadOnlyFields`).
   */
  readonly own: ReadonlySet<string>;
  /** The `@db.compute.host` fields, each with the fields it reads. */
  readonly hosts: ReadonlyMap<string, readonly string[]>;
  /** Whether the view takes writes (`@db.view.writable`). */
  readonly writable: boolean;
  /** The computation of the host fields (`odata.computeHost`). */
  readonly compute?: THostComputeFn;
}

const metaOf = (type: Node) => type.metadata as ReadonlyMap<string, unknown>;

const propsOf = (type: Node): ReadonlyMap<string, Node> =>
  type.type.kind === "object" ? type.type.props : new Map();

/**
 * The view an `annotate … as` copy (or an alias) of a view copies (`ref.field === ""`, as Atscript
 * DB reads a copy's fields: they are its view's); `undefined` for any other type.
 */
function copiedView(type: Node): Node | undefined {
  const source = type.ref?.field === "" ? type.ref.type() : undefined;
  return source && viewEntryType(source) ? source : undefined;
}

/** The annotations that declare a view, besides its entry (`@db.view.for`). */
const VIEW_KEYS = [
  "db.view",
  "db.view.filter",
  "db.view.joins",
  "db.view.having",
  "db.view.materialized",
  "db.view.writable",
];

/** Whether a copy of `view` declares that view: the same name, entry and view annotations. */
const sameView = (copy: Node, view: Node) =>
  viewEntryType(copy) === viewEntryType(view) &&
  VIEW_KEYS.every((key) => metaOf(copy).get(key) === metaOf(view).get(key));

/**
 * The view a type is served as: an `annotate … as` copy (or an alias) of a view that declares no
 * view of its own (its `@db.view` name, entry, filter, joins, having, materialization and
 * writability are its view's) is that view with annotations of its own, through copies of copies.
 * Any other type is itself: a copy that declares a view of its own is that view.
 */
export function servedView(type: Node): Node {
  const source = copiedView(type);
  return source && sameView(type, source) ? servedView(source) : type;
}

/** The fields of a view: a copy's are those of the view it copies. */
const fieldsOf = (view: Node): ReadonlyMap<string, Node> => {
  const source = copiedView(view);
  return source ? fieldsOf(source) : propsOf(view);
};

/** The name of a view: its `@db.view`, else its declaration name (atscript-db's `tableNameOf`). */
export function viewNameOf(type: Node): string {
  const name = metaOf(type).get("db.view");
  return typeof name === "string" ? name : (type.id ?? "");
}

/** The inputs of each `@db.compute.host` field of a view. */
function hostInputs(view: Node): Map<string, readonly string[]> {
  const hosts = new Map<string, readonly string[]>();
  for (const [name, node] of propsOf(view)) {
    const meta = metaOf(node);
    if (meta.has("db.compute.host"))
      hosts.set(name, hostComputeInputs(meta.get("db.compute.host")));
  }
  return hosts;
}

/**
 * Why the browser cannot read `view` (`undefined` for a thin view): it must extend its entry (every
 * property of the entry, as the same field: `isSameProp`), add only `@db.compute.host` (or
 * `@db.ignore`) fields, and have no joins, filter, `having` or materialization. A copy of a view
 * is judged by its own view annotations and its view's fields.
 */
function thinProblem(view: Node, entry: Node): string | undefined {
  const meta = metaOf(view);
  if (meta.has("db.view.joins")) {
    const [join] = meta.get("db.view.joins") as { target?: () => Node }[];
    return `it joins "${join?.target?.().id ?? "a table"}"`;
  }
  if (meta.has("db.view.filter")) return "it has a @db.view.filter";
  if (meta.has("db.view.having")) return "it has a @db.view.having";
  if (meta.has("db.view.materialized")) return "it is @db.view.materialized";
  const props = fieldsOf(view);
  for (const [name, node] of propsOf(entry)) {
    const own = props.get(name);
    if (!own) return `it lacks "${name}" of ${entry.id ?? "its entry"}`;
    if (!isSameProp(node, own)) return `it declares "${name}" again`;
  }
  for (const [name, node] of props) {
    if (propsOf(entry).has(name)) continue;
    const field = metaOf(node);
    if (field.has("db.compute")) return `"${name}" is computed (@db.compute)`;
    if (!field.has("db.compute.host") && !field.has("db.ignore")) {
      return `"${name}" is no field of ${entry.id ?? "its entry"} and no @db.compute.host field`;
    }
  }
  return undefined;
}

/**
 * The view a client of `entry`'s entity set reads, after the thin check.
 *
 * @throws Error for a view the browser cannot read.
 */
export function clientView(view: Node, entry: Node, compute?: THostComputeFn): ODataClientView {
  const problem = thinProblem(view, entry);
  if (problem) {
    throw new Error(
      `View "${viewNameOf(view)}" cannot be read in the browser: ${problem}. The browser reads a view that extends its entity set's type and adds @db.compute.host fields; serve other views from a Moost server.`,
    );
  }
  return {
    name: viewNameOf(view),
    own: writableViewReadOnlyFields(view),
    hosts: hostInputs(view),
    writable: metaOf(view).has("db.view.writable"),
    ...(compute ? { compute } : {}),
  };
}

/**
 * The host fields of `view` declared without a computation: the error moost-db's controller fails
 * to construct with.
 */
export function missingComputation(view: ODataClientView, type: Node): Error | undefined {
  if (view.hosts.size === 0 || view.compute) return undefined;
  const fields = [...view.hosts.keys()].join(", ");
  return new Error(
    `"${view.name}" declares @db.compute.host fields (${fields}): register their computation with odata.computeHost(${type.id ?? view.name}, fn)`,
  );
}

/** The test whether a path (`a` or `a.b`) is a property of `type`. */
const visibleIn = (type: Node) => (path: string) => resolveProp(type, path) !== undefined;

/**
 * The host fields of `view` its type serves, as a read without `$select` computes them: those whose
 * every input is a property of `type` (an input the live service dropped leaves its host field out
 * of `/meta` and the rows).
 */
export function servedHosts(view: ODataClientView, type: Node): readonly string[] {
  const source = { hostComputedFields: view.hosts, preferredId: [] };
  return planHostSelect(source, undefined, visibleIn(type)).requested;
}

/** The fields a filter compares, through `$and`, `$or` and `$not`; a relation's own are not. */
function filterFields(filter: unknown, out: string[] = []): string[] {
  if (Array.isArray(filter)) {
    for (const item of filter) filterFields(item, out);
  } else if (filter && typeof filter === "object") {
    for (const [key, value] of Object.entries(filter)) {
      if (key === "$and" || key === "$or" || key === "$not") filterFields(value, out);
      else if (!key.startsWith("$")) out.push(key);
    }
  }
  return out;
}

/** The aliases of computed `$select` entries (`$as`, else uniqu's default alias). */
const aliasesOf = (items: ComputedExpr[]) => new Set<unknown>(items.map(resolveAlias));

/** `fields` without the names in `aliases`. */
const unaliased = (fields: unknown[], aliases: ReadonlySet<unknown>) =>
  fields.filter((field) => !aliases.has(field));

/**
 * Refuses a host field of `view` where a read cannot use it (it exists only after the read): in the
 * filter, `$sort`, and in a grouped read (`aggregate`) the plain fields of `$select`, `$groupBy`,
 * `$having`, an aggregate's `$field` and `$where` (a filter) and a calendar bucket's `$field`. The
 * alias of a computed `$select` entry names no field: `$sort` and `$having` may use it (a bucket's
 * `$groupBy` too). Checked in moost-db's order (`collectQueryPaths`), before the query is translated.
 *
 * @throws ClientError 400 `FIELD_HOST_COMPUTED`, `params: { field, op }`, as moost-db answers.
 */
export function refuseHostFields(
  view: ODataClientView | undefined,
  query: { filter?: unknown; controls?: object } | undefined,
  grouped = false,
): void {
  if (!view || view.hosts.size === 0 || !query) return;
  const { hosts } = view;
  const check = (fields: Iterable<unknown>, use: HostFieldUse) => {
    for (const field of fields) {
      if (typeof field === "string" && hosts.has(field)) throw hostFieldRefused(field, use);
    }
  };
  const controls = (query.controls ?? {}) as Record<string, unknown>;
  const select = grouped ? ((controls.$select as unknown[] | undefined) ?? []) : [];
  const computed = select.filter(
    (item): item is ComputedExpr & { $where?: unknown; $field?: unknown } =>
      item !== null && typeof item === "object",
  );
  const buckets = computed.filter(isBucketExpr);
  const aggregates = computed.filter((item) => !isBucketExpr(item));
  const aliases = aliasesOf(computed);
  check(
    [...filterFields(query.filter), ...aggregates.flatMap((item) => filterFields(item.$where))],
    "filter",
  );
  check(unaliased(Object.keys((controls.$sort as object | undefined) ?? {}), aliases), "sort");
  if (!grouped) return;
  check(select, "groupedSelect");
  check(
    unaliased((controls.$groupBy as unknown[] | undefined) ?? [], aliasesOf(buckets)),
    "groupBy",
  );
  check(unaliased(filterFields(controls.$having), aliases), "having");
  check(
    aggregates.flatMap((item) => [item.$field].flat()),
    "aggregate",
  );
  check(
    buckets.map((item) => item.$field),
    "bucket",
  );
}

/** A planned read of a view: the `$select` to send, and what finishes the rows it reads. */
interface HostRead {
  /** The `$select` to read with (`undefined`: every field). */
  select: unknown;
  /** Computes the requested host fields on the rows, then takes out what the read does not serve. */
  finish: (rows: Row[]) => Promise<Row[]>;
}

/**
 * Plans a read of `view` as moost-db does (`planHostSelect` of `@atscript/db/meta`): the host fields
 * out of `select`, the inputs of the requested ones in, the key as a stand-in for a selection left
 * empty. A host field is requested while it is served ({@link servedHosts}). The rows keep the key
 * (every read carries it); the other inputs read only for the computation, and every host field
 * the read does not serve, are taken out after it, as moost-db's `serveHost` does.
 *
 * @throws ODataQueryError `UNKNOWN_PROPERTY` for a host field `select` includes that the type does
 * not serve (an input the live service dropped), as for any other field the service lacks.
 */
export function hostRead(
  view: ODataClientView,
  type: Node,
  select: unknown,
  key: readonly string[],
): HostRead {
  const plan = planHostSelect(
    { hostComputedFields: view.hosts, preferredId: key },
    select,
    visibleIn(type),
  );
  const map = (select ?? {}) as Record<string, unknown>;
  const included = Array.isArray(select)
    ? (select as unknown[])
    : Object.keys(map).filter((name) => map[name] === 1 || map[name] === true);
  const unknown = included.find(
    (item): item is string =>
      typeof item === "string" && view.hosts.has(item) && !plan.requested.includes(item),
  );
  if (unknown !== undefined) {
    throw new ODataQueryError("UNKNOWN_PROPERTY", `Unknown field "${unknown}"`, { path: unknown });
  }
  const unserved = [...view.hosts.keys()].filter((name) => !plan.requested.includes(name));
  const inputsOnly = plan.inputsOnly.filter((path) => !key.includes(path));
  return {
    select: plan.select,
    finish: async (rows) => {
      // Called for an empty page too, as moost-db calls `computeHost`.
      if (plan.requested.length > 0) {
        await view.compute?.(rows, { fields: new Set(plan.requested) });
      }
      for (const row of rows) {
        for (const name of unserved) delete row[name];
        for (const path of inputsOnly) dropPath(row, path);
      }
      return rows;
    },
  };
}

/** `item` without the view's own top-level fields: what a write through the view sends. */
export function withoutOwn(view: ODataClientView, item: unknown): unknown {
  if (!item || typeof item !== "object" || Array.isArray(item)) return item;
  const fields = Object.entries(item);
  return fields.some(([name]) => view.own.has(name))
    ? Object.fromEntries(fields.filter(([name]) => !view.own.has(name)))
    : item;
}
