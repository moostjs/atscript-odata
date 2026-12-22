import { isPlainObject, type DbQuery, type FilterExpr, type UniquSelect } from "@atscript/db";
import {
  keepDeclared,
  type DeclaredFields,
  type ExpandSpec,
  type OrderBySpec,
  type ReadSpec,
} from "@atscript/odata";

/** What the adapter knows about its table when it translates a query. */
export interface ReadContext {
  entitySet: string;
  /** The key properties the service cannot sort by. */
  unsortableKeys: readonly string[];
  /** Logical paths of the stored fields that hold no other field (`Name`, `Address.City`). */
  leaves: readonly string[];
  /** What the table's type declares: rows are handed on with nothing else. */
  declared: DeclaredFields;
  /**
   * What a read without `$select` asks for, on a table whose type leaves properties of the
   * entity set out (`declaredSelect` of `@atscript/odata`); absent: everything.
   */
  select?: readonly string[];
  /**
   * The version token field: no property of the service, filled from each entity's ETag. It is
   * kept out of the request and stays in the projection.
   */
  token?: string;
}

/** A `DbQuery` as a read of the OData service. */
export interface ReadShape {
  spec: ReadSpec;
  /** What the table's type declares, which every row is cut back to, whatever was selected. */
  declared: DeclaredFields;
  /**
   * The paths the query selects, each split into segments; absent when it selects everything.
   * The service returns more than was asked for (the key always, a complex value as a whole on
   * v2), so rows are cut back to these paths.
   */
  projection?: string[][];
  /**
   * The paths an exclusion `$select` leaves out of the items of a collection of complex values,
   * split into segments: the service sends a collection as a whole only.
   */
  omitted?: string[][];
  /**
   * The relations of `$with`, read in the same request as expansions: each with the shape of
   * its own table's read, which its related rows are cut back to (keeping their key, see
   * {@link keepingKey}).
   */
  relations?: RelationShape[];
}

/** One `$with` relation of a read: the navigation, its cardinality and the read of its table. */
export interface RelationShape {
  nav: string;
  isArray: boolean;
  shape: ReadShape;
}

function isKeyValue(value: unknown): boolean {
  const type = typeof value;
  return (
    type === "string" ||
    type === "number" ||
    type === "boolean" ||
    type === "bigint" ||
    value instanceof Date
  );
}

/**
 * Collects the equalities a filter demands of every row it matches; whether they are all it
 * demands. A condition without a value (`{ SalesOrg: undefined }`, a scope that found none) is none
 * of them: it is left to the query layer, which refuses it.
 */
function collectEqualities(filter: unknown, found: Map<string, unknown>): boolean {
  if (!isPlainObject(filter)) return false;
  let only = true;
  for (const [name, value] of Object.entries(filter)) {
    if (name === "$and" && Array.isArray(value)) {
      for (const member of value) only = collectEqualities(member, found) && only;
      continue;
    }
    let operand: unknown = value;
    if (isPlainObject(value)) {
      const operators = Object.keys(value);
      operand = operators.length === 1 && operators[0] === "$eq" ? value.$eq : undefined;
    }
    const equality = !name.startsWith("$") && isKeyValue(operand);
    if (!equality || (found.has(name) && found.get(name) !== operand)) only = false;
    else found.set(name, operand);
  }
  return only;
}

/** The entity a filter addresses. */
export interface AddressedEntity {
  key: Record<string, unknown>;
  /** The filter is the key and nothing else; otherwise the entity has to meet the rest of it. */
  exact: boolean;
}

/**
 * The entity a filter addresses: every key property has an equality in it, among conditions that
 * all have to hold (`{ K: v }`, `{ K: { $eq: v } }`, several keys in one object or spread over a
 * `$and`). `undefined` for every other filter.
 */
export function addressedBy(
  filter: FilterExpr | undefined,
  keys: readonly string[],
): AddressedEntity | undefined {
  if (keys.length === 0) return undefined;
  const found = new Map<string, unknown>();
  const only = collectEqualities(filter, found);
  if (!keys.every((name) => found.has(name))) return undefined;
  const key = Object.fromEntries(keys.map((name) => [name, found.get(name)]));
  return { key, exact: only && found.size === keys.length };
}

/**
 * The entity key a filter addresses, when the filter is exactly an equality on every key property
 * and nothing else ({@link addressedBy}). This is how an id lookup of the table layer arrives.
 * `undefined` for every other filter.
 */
export function keyOf(
  filter: FilterExpr | undefined,
  keys: readonly string[],
): Record<string, unknown> | undefined {
  const addressed = addressedBy(filter, keys);
  return addressed?.exact ? addressed.key : undefined;
}

const covers = (ancestor: string, path: string): boolean =>
  path === ancestor || path.startsWith(`${ancestor}.`);

/** What a `$select` asks the service for, and what its rows are cut back to. */
interface Selection {
  /** The paths to ask for: a collection of complex values as a whole. */
  request: string[];
  /** The paths the rows keep, into the items of a collection too. */
  projection: string[];
  /** The paths the items of a collection go without. */
  omitted: string[];
}

/** Whether a flag of a `$select` map includes its path: `true` counts as `1`, as in Atscript DB. */
const isOn = (flag: unknown): boolean => flag === 1 || flag === true;

/**
 * Reads a `$select`, with no path listed under a selected parent. The service sends a collection
 * of complex values as a whole only: a path into one asks for the collection, and its items are
 * cut after the read ({@link shapeRows}).
 */
function selectionOf(select: UniquSelect, leaves: readonly string[]): Selection | undefined {
  const projection = select.asProjection;
  if (!projection) return undefined;
  const entries = Object.entries(projection);
  const collectionOf = (path: string) => leaves.find((leaf) => leaf !== path && covers(leaf, path));
  if (isOn(entries[0]![1])) {
    const included = entries.filter(([, flag]) => isOn(flag)).map(([path]) => path);
    const kept = included.filter(
      (path) => !included.some((other) => other !== path && covers(other, path)),
    );
    const request = [...new Set(kept.map((path) => collectionOf(path) ?? path))];
    return { request, projection: kept, omitted: [] };
  }
  const excluded = entries.filter(([, flag]) => !isOn(flag)).map(([path]) => path);
  const kept = leaves.filter((leaf) => !excluded.some((path) => covers(path, leaf)));
  const omitted = excluded.filter((path) => collectionOf(path) !== undefined);
  return { request: kept, projection: kept, omitted };
}

/**
 * `$sort` as `$orderby`. A key property the service cannot sort by is left out: the table layer
 * appends the primary key to every `$sort` as a tie-breaker, after its own capability check, and
 * a tie-breaker the service cannot honour must not fail the read. Any other property is passed
 * on, and the query layer refuses the read when the service cannot sort by it.
 */
function orderByOf(sort: DbQuery["controls"]["$sort"], context: ReadContext): OrderBySpec[] {
  const orderBy: OrderBySpec[] = [];
  for (const [path, direction] of Object.entries((sort ?? {}) as Record<string, unknown>)) {
    if (context.unsortableKeys.includes(path)) continue;
    orderBy.push(direction === -1 ? { path, desc: true } : { path });
  }
  return orderBy;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Translates what the table layer hands an adapter into a {@link ReadSpec}:
 *
 * - `filter` is passed on as it is: paths use `.` between segments on both sides
 * - `$select` → `select` (an exclusion projection becomes the remaining leaves, a path into a
 *   collection of complex values the collection), without the
 *   version token, which the service does not have: the adapter fills it from the ETag; without
 *   one, `context.select`: what a type declares that leaves properties of the set out
 * - `$sort` → `orderBy`, without the key properties the service cannot sort by
 * - `$skip` / `$limit` → `skip` / `top`
 *
 * `$with` is left to {@link withRelations}: its entries name the tables of the relations, whose
 * adapters translate their part. The other controls are not reads of an entity set and are
 * ignored here.
 */
export function readShapeOf(query: DbQuery, context: ReadContext): ReadShape {
  const { controls } = query;
  const spec: ReadSpec = { entitySet: context.entitySet };
  if (query.filter && Object.keys(query.filter).length > 0) spec.filter = query.filter;

  const shape: ReadShape = { spec, declared: context.declared };
  const selection = controls.$select ? selectionOf(controls.$select, context.leaves) : undefined;
  if (selection) {
    const { request, projection, omitted } = selection;
    spec.select = request.filter((path) => path !== context.token);
    shape.projection = projection.map((path) => path.split("."));
    if (omitted.length > 0) shape.omitted = omitted.map((path) => path.split("."));
  } else if (context.select) {
    spec.select = [...context.select];
  }

  const orderBy = orderByOf(controls.$sort, context);
  if (orderBy.length > 0) spec.orderBy = orderBy;
  const skip = count(controls.$skip);
  if (skip) spec.skip = skip;
  const top = count(controls.$limit);
  if (top !== undefined) spec.top = top;
  return shape;
}

/**
 * `shape` of a related table's read, whose rows keep the table's key: a selection of the relation
 * is widened with the key properties it leaves out, as atscript-db's relation loader keeps the key
 * of a related row it joins by, and as the service sends it (the browser client hands the rows on
 * as they come).
 */
export function keepingKey(shape: ReadShape, key: readonly string[]): ReadShape {
  const { projection } = shape;
  if (!projection) return shape;
  for (const name of key) {
    if (!projection.some((segments) => segments.length === 1 && segments[0] === name)) {
      projection.push([name]);
    }
  }
  return shape;
}

/** The expansion of a relation: the parts of its table's read an expansion takes. */
function expansionOf({ nav, shape }: RelationShape): ExpandSpec {
  const { filter, select, orderBy, expand } = shape.spec;
  const expansion: ExpandSpec = { navigation: nav };
  if (filter) expansion.filter = filter;
  if (select) expansion.select = select;
  if (orderBy) expansion.orderBy = orderBy;
  if (expand) expansion.expand = expand;
  return expansion;
}

/**
 * `shape` with the relations of `$with` as expansions of its request (`$expand`): the filter,
 * selection, sort and nested relations of each go with it. The table layer never pages a
 * relation of this adapter. The navigations join the projection, so a `$select` of the read does
 * not cut them away.
 */
export function withRelations(shape: ReadShape, relations: RelationShape[]): ReadShape {
  if (relations.length === 0) return shape;
  shape.relations = relations;
  shape.spec.expand = relations.map(expansionOf);
  if (shape.projection) {
    for (const { nav } of relations) shape.projection.push([nav]);
  }
  return shape;
}

/**
 * Copies the value at a path, through nested objects and the items of collections: called for
 * several paths, it merges them, item by item.
 */
function copyPath(
  from: Record<string, unknown>,
  to: Record<string, unknown>,
  segments: string[],
  depth: number,
): void {
  const name = segments[depth]!;
  if (!Object.hasOwn(from, name)) return;
  const value = from[name];
  if (depth < segments.length - 1 && Array.isArray(value)) {
    const known = to[name];
    const items = Array.isArray(known)
      ? known
      : value.map((item) => (isPlainObject(item) ? {} : item));
    to[name] = items;
    for (const [i, item] of value.entries()) {
      if (isPlainObject(item)) copyPath(item, items[i], segments, depth + 1);
    }
    return;
  }
  if (depth === segments.length - 1 || !isPlainObject(value)) {
    to[name] = value;
    return;
  }
  const target = isPlainObject(to[name]) ? to[name] : {};
  to[name] = target;
  copyPath(value, target, segments, depth + 1);
}

/** Takes the value at a path out, in place, through nested objects and the items of collections. */
function dropPath(from: unknown, segments: string[], depth = 0): void {
  if (Array.isArray(from)) {
    for (const item of from) dropPath(item, segments, depth);
  } else if (isPlainObject(from)) {
    const name = segments[depth]!;
    if (depth === segments.length - 1) delete from[name];
    else dropPath(from[name], segments, depth + 1);
  }
}

/** The rows with only the selected paths; the rows themselves when everything is selected. */
function projectRows(
  rows: Record<string, unknown>[],
  projection: string[][] | undefined,
): Record<string, unknown>[] {
  if (!projection) return rows;
  return rows.map((row) => {
    const projected: Record<string, unknown> = {};
    for (const segments of projection) copyPath(row, projected, segments, 0);
    return projected;
  });
}

/**
 * The rows of a read cut back to its shape: the selected paths of each row, of those what the
 * table's type declares, and the related rows of each relation cut back to the relation's own
 * shape, at every depth. The service returns more than was asked for (the key always, a complex
 * value as a whole on v2) and may return what the type leaves out.
 */
export function shapeRows(
  rows: Record<string, unknown>[],
  shape: ReadShape,
): Record<string, unknown>[] {
  const shaped = projectRows(rows, shape.projection);
  for (const segments of shape.omitted ?? []) dropPath(shaped, segments);
  const relations = shape.relations ?? [];
  keepDeclared(
    shaped,
    shape.declared,
    relations.map(({ nav }) => nav),
  );
  for (const { nav, shape: related } of relations) {
    for (const row of shaped) {
      const value = row[nav];
      if (Array.isArray(value)) row[nav] = shapeRows(value as Record<string, unknown>[], related);
      else if (isPlainObject(value)) row[nav] = shapeRows([value], related)[0];
    }
  }
  return shaped;
}
