import { isPlainObject, type DbQuery, type FilterExpr, type UniquSelect } from "@atscript/db";
import type { DeclaredFields, ExpandSpec, OrderBySpec, ReadSpec, RowShape } from "@atscript/odata";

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

/** A `DbQuery` as a read of the OData service, and what its rows hold. */
export interface ReadShape extends RowShape {
  spec: ReadSpec;
  /** The relations of `$with`, read in the same request as expansions. */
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

/** The conditions of a filter that all have to hold, each a filter of its own. */
function conjuncts(filter: FilterExpr): FilterExpr[] {
  return Object.entries(filter).flatMap(([name, value]) =>
    name === "$and" && Array.isArray(value)
      ? value.flatMap(conjuncts)
      : [{ [name]: value } as FilterExpr],
  );
}

/**
 * The filters a condition lists as alternatives: the members of an `$or`, or one equality for each
 * value of an `$in` on a key property. `undefined` for any other condition.
 */
function alternatives(
  condition: FilterExpr,
  keys: readonly string[],
): readonly FilterExpr[] | undefined {
  const [name, value] = Object.entries(condition)[0]!;
  if (name === "$or") return Array.isArray(value) ? value : undefined;
  if (!keys.includes(name) || !isPlainObject(value)) return undefined;
  const { $in, ...more } = value;
  if (!Array.isArray($in) || Object.keys(more).length > 0) return undefined;
  return [...new Set($in)].map((one) => ({ [name]: one }) as FilterExpr);
}

/**
 * The entities a filter names, a filter each: the filter itself when it addresses one
 * ({@link addressedBy}), else its {@link alternatives}, each with the conditions beside them
 * (`{ $and: [owner, { $or: [key, key] }] }`: every key with the owner). Any other filter is
 * handed back as it is.
 */
export function namedOneByOne(filter: FilterExpr, keys: readonly string[]): readonly FilterExpr[] {
  if (addressedBy(filter, keys)) return [filter];
  const conditions = conjuncts(filter);
  const lists = conditions.filter((condition) => alternatives(condition, keys));
  if (lists.length !== 1) return [filter];
  const named = alternatives(lists[0]!, keys)!;
  const others = conditions.filter((condition) => condition !== lists[0]);
  if (others.length === 0) return named;
  return named.map((one) => ({ $and: [...others, one] }) as FilterExpr);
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
 * cut after the read (`shapeRows` of `@atscript/odata`).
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
 * relation of this adapter.
 */
export function withRelations(shape: ReadShape, relations: RelationShape[]): ReadShape {
  if (relations.length === 0) return shape;
  shape.relations = relations;
  shape.spec.expand = relations.map(expansionOf);
  return shape;
}
