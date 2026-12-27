import { keepDeclared, type DeclaredFields } from "./declared";
import { isObject } from "./edm/names";
import type { ReadSpec } from "./protocol";

type Row = Record<string, unknown>;

/**
 * @internal A payload with its objects and arrays copied, so that fields can be taken out of it:
 * the caller's stays as it was given. A value of another class (a `Date`, a `Blob`) is not copied.
 */
export function copied<T>(value: T): T {
  if (Array.isArray(value)) return value.map(copied) as T;
  if (typeof value !== "object" || value === null) return value;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, member]) => [name, copied(member)]),
  ) as T;
}

/** What the rows of a read hold. */
export interface RowShape {
  /** The paths a row keeps, each split into segments; absent when it keeps everything. */
  projection?: string[][];
  /** Paths a row goes without, split into segments, into the items of a collection too. */
  omitted?: string[][];
  /** What the type of the rows declares: a row holds nothing else, whatever was selected. */
  declared?: DeclaredFields;
  /** The navigations read with the rows, which each row keeps, and what their rows hold. */
  relations?: { nav: string; shape: RowShape }[];
}

/**
 * What the rows of `spec` hold: the paths its `select` names, at each level, and in the rows of the
 * read itself the fields of `kept` (the key, the version token).
 */
export function rowShapeOf(
  { select, expand }: Pick<ReadSpec, "select" | "expand">,
  kept: readonly string[] = [],
): RowShape {
  const shape: RowShape = {};
  if (select) shape.projection = [...select, ...kept].map((path) => path.split("."));
  if (expand) {
    shape.relations = expand.map((entry) => ({
      nav: entry.navigation,
      shape: rowShapeOf(entry),
    }));
  }
  return shape;
}

/**
 * Copies the value at a path, through nested objects and the items of collections: called for
 * several paths, it merges them, item by item.
 */
function copyPath(from: Row, to: Row, segments: string[], depth: number): void {
  const name = segments[depth]!;
  if (!Object.hasOwn(from, name)) return;
  const value = from[name];
  if (depth < segments.length - 1 && Array.isArray(value)) {
    const known = to[name];
    const items = Array.isArray(known) ? known : value.map((item) => (isObject(item) ? {} : item));
    to[name] = items;
    for (const [i, item] of value.entries()) {
      if (isObject(item)) copyPath(item, items[i], segments, depth + 1);
    }
    return;
  }
  if (depth === segments.length - 1 || !isObject(value)) {
    to[name] = value;
    return;
  }
  const target = isObject(to[name]) ? to[name] : {};
  to[name] = target;
  copyPath(value, target, segments, depth + 1);
}

/** Takes the value at a path out, in place, through nested objects and the items of collections. */
function dropPath(from: unknown, segments: string[], depth = 0): void {
  if (Array.isArray(from)) {
    for (const item of from) dropPath(item, segments, depth);
  } else if (isObject(from)) {
    const name = segments[depth]!;
    if (depth === segments.length - 1) delete from[name];
    else dropPath(from[name], segments, depth + 1);
  }
}

/**
 * The rows of a read cut to their shape, the related rows of each navigation to their own, at every
 * depth. A service sends more than it was asked for: the key, a complex value as a whole on v2,
 * the element an ETag is made from. Rows that are cut to a projection are copies.
 */
export function shapeRows(rows: Row[], shape: RowShape): Row[] {
  const { projection, omitted = [], declared, relations = [] } = shape;
  const navs = relations.map(({ nav }) => nav);
  const kept = projection && [...projection, ...navs.map((nav) => [nav])];
  const shaped = kept
    ? rows.map((row) => {
        const cut: Row = {};
        for (const segments of kept) copyPath(row, cut, segments, 0);
        return cut;
      })
    : rows;
  for (const segments of omitted) dropPath(shaped, segments);
  if (declared) keepDeclared(shaped, declared, navs);
  for (const { nav, shape: related } of relations) {
    for (const row of shaped) {
      const value = row[nav];
      if (Array.isArray(value)) row[nav] = shapeRows(value as Row[], related);
      else if (isObject(value)) row[nav] = shapeRows([value], related)[0];
    }
  }
  return shaped;
}
