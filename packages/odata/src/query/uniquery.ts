import type { FilterExpr, Uniquery, UniqueryControls } from "@uniqu/core";

import { structuredMembers, type StructuredMembers } from "../codec/types";
import { isDraftMember } from "../draft/members";
import type { ServiceModel } from "../edm/model";
import { own } from "../edm/names";
import type { ExpandSpec, OrderBySpec, ReadSpec } from "../protocol";
import { ODataQueryError } from "./errors";
import { resolvePath, type Scope } from "./scope";

export interface ReadSpecOptions {
  /**
   * Needed for an exclusion projection (`$select: { Notes: 0 }`): the remaining properties have to
   * be named, and only the model knows them. It also knows the currency or unit of an amount.
   */
  model?: ServiceModel;
  /**
   * Controls the host handles itself and that should not be reported as untranslatable
   * (`$actions`, …).
   */
  ignoreControls?: string[];
}

type Controls = UniqueryControls & Record<string, unknown>;
type Level = Pick<ReadSpec, "filter" | "select" | "orderBy" | "skip" | "top" | "count" | "expand">;

const READ_CONTROLS = new Set([
  "$select",
  "$sort",
  "$skip",
  "$limit",
  "$page",
  "$size",
  "$count",
  "$with",
]);

function unsupported(control: string, at: string, why: string): ODataQueryError {
  return new ODataQueryError("UNSUPPORTED_CONTROL", `${at}${control}: ${why}`, { path: control });
}

/** @internal A paging control as a whole number; a digit string is accepted. */
export function wholeNumber(value: unknown, control: string, at: string): number {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isInteger(number) || number < 0) {
    throw new ODataQueryError("INVALID_VALUE", `${at}${control} must be a non-negative integer`, {
      path: control,
    });
  }
  return number;
}

/**
 * @internal `$sort` as an order; `undefined` when it names nothing. Fields with `1` or `-1`, as
 * Atscript DB takes it: `"desc"` is refused, not read as ascending.
 */
export function orderByOf(sort: unknown, at: string): OrderBySpec[] | undefined {
  if (sort === undefined || sort === null) return undefined;
  const directions = typeof sort === "object" && !Array.isArray(sort) && Object.values(sort);
  if (!directions || directions.some((direction) => direction !== 1 && direction !== -1)) {
    throw new ODataQueryError(
      "INVALID_VALUE",
      `${at}$sort must be an object of fields with 1 or -1, e.g. { name: 1 }`,
      { path: "$sort" },
    );
  }
  const orderBy: OrderBySpec[] = Object.entries(sort).map(([path, direction]) =>
    direction === -1 ? { path, desc: true } : { path },
  );
  return orderBy.length > 0 ? orderBy : undefined;
}

/**
 * The paths of a structured type that are left without the `excluded` ones: its properties, and of
 * a complex property an excluded path runs into, the members left of it. An excluded parent covers
 * its excluded members, whose names are still checked.
 *
 * @param covered the type is that of a value left out as a whole
 * @throws ODataQueryError `UNKNOWN_PROPERTY` for an excluded name the type does not have (the
 * draft machinery included), `UNSUPPORTED_SELECT` for a related entity, `UNSUPPORTED_CONTROL` for a
 * member of a complex value the service selects as a whole only (any on OData v2, one of a
 * collection) and that is not left out itself.
 */
function remainingOf(
  members: StructuredMembers,
  excluded: string[],
  at: string,
  model: ServiceModel,
  covered = false,
): string[] {
  const has = (record: object, name: string): boolean =>
    Object.hasOwn(record, name) && !isDraftMember(model, members.name, name);
  const whole = new Set(excluded.filter((path) => !path.includes(".")));
  const inside = new Map<string, string[]>();
  for (const path of excluded) {
    const dot = path.indexOf(".");
    const name = dot < 0 ? path : path.slice(0, dot);
    if (has(members.navigations, name)) {
      throw new ODataQueryError(
        "UNSUPPORTED_SELECT",
        `"${at}${path}" belongs to a related entity, which is read only when it is expanded`,
        { path: `${at}${path}` },
      );
    }
    const property = has(members.properties, name) ? members.properties[name]! : undefined;
    if (!property || (dot >= 0 && property.type.kind !== "complex")) {
      throw new ODataQueryError(
        "UNKNOWN_PROPERTY",
        `"${at}${path}": ${members.name} has no property "${property ? path : name}"`,
        { path: `${at}${path}` },
      );
    }
    if (dot < 0) continue;
    if (!covered && !whole.has(name) && (property.collection || model.version === "v2")) {
      throw unsupported(
        "$select",
        at,
        `"${path}" cannot be left out: the service selects "${name}" as a whole only`,
      );
    }
    inside.set(name, [...(inside.get(name) ?? []), path.slice(dot + 1)]);
  }
  return Object.values(members.properties).flatMap(({ name, type }) => {
    if (!has(members.properties, name)) return [];
    const left = !covered && !whole.has(name);
    const paths = inside.get(name);
    const nested = paths && structuredMembers(type.name, "complex", model);
    if (!nested) return left ? [name] : [];
    const rest = remainingOf(nested, paths, `${at}${name}.`, model, !left);
    return rest.map((path) => `${name}.${path}`);
  });
}

/**
 * The named paths of a level. A row of the read itself (`at` is empty) is complete enough to be
 * shown: with an amount or quantity it holds the currency or unit next to it. A related row holds
 * what its entry names.
 */
function withUnits(
  named: string[],
  at: string,
  members: StructuredMembers | undefined,
  model: ServiceModel | undefined,
): string[] {
  if (at !== "" || !members || !model) return named;
  const scope: Scope = { members, owners: [], label: "" };
  return named.flatMap((path) => {
    try {
      const { property, parentPath } = resolvePath(scope, path, { model });
      if (!property?.unit) return [path];
      const unit = `${parentPath}${property.unit.path}`.replaceAll("/", ".");
      const { property: found, viaNavigation } = resolvePath(scope, unit, { model });
      return found && !viaNavigation ? [path, unit] : [path];
    } catch {
      // An unknown path is refused where the request is planned. A unit reference the model cannot
      // follow is not worth failing the read for.
      return [path];
    }
  });
}

function selectOf(
  select: unknown,
  at: string,
  members: StructuredMembers | undefined,
  model: ServiceModel | undefined,
): string[] {
  if (Array.isArray(select)) {
    if (select.some((entry) => typeof entry !== "string")) {
      throw unsupported("$select", at, "computed columns (aggregates, buckets) are not a read");
    }
    return withUnits(select as string[], at, members, model);
  }
  if (select === null || typeof select !== "object") {
    throw unsupported("$select", at, "expected a list of fields or an inclusion map");
  }
  const entries = Object.entries(select as Record<string, unknown>);
  const included = entries.filter(([, flag]) => flag === 1 || flag === true).map(([name]) => name);
  if (included.length > 0 || entries.length === 0) {
    return withUnits(included, at, members, model);
  }
  if (!members || !model) {
    throw unsupported(
      "$select",
      at,
      "an exclusion projection needs the service model to name the remaining properties",
    );
  }
  const excluded = entries.map(([name]) => name);
  return remainingOf(members, excluded, at, model);
}

function levelOf(
  filter: FilterExpr | undefined,
  controls: Controls | undefined,
  at: string,
  typeName: string | undefined,
  options: ReadSpecOptions,
): Level {
  const level: Level = {};
  if (filter && Object.keys(filter).length > 0) level.filter = filter;
  if (!controls) return level;

  for (const [control, value] of Object.entries(controls)) {
    if (value === undefined || READ_CONTROLS.has(control)) continue;
    if (control === "$search" && at === "") continue;
    if (options.ignoreControls?.includes(control)) continue;
    throw unsupported(
      control,
      at,
      control === "$search"
        ? "free-text search applies to the root of a read only"
        : "the control has no OData read equivalent",
    );
  }

  const members =
    typeName && options.model ? structuredMembers(typeName, "entity", options.model) : undefined;
  if (controls.$select !== undefined) {
    level.select = selectOf(controls.$select, at, members, options.model);
  }
  const orderBy = orderByOf(controls.$sort, at);
  if (orderBy) level.orderBy = orderBy;
  const paged = controls.$page !== undefined || controls.$size !== undefined;
  if (paged) {
    if (controls.$skip !== undefined || controls.$limit !== undefined) {
      throw unsupported("$page", at, "cannot be combined with $skip / $limit");
    }
    const size = wholeNumber(controls.$size ?? 10, "$size", at);
    const page = Math.max(wholeNumber(controls.$page ?? 1, "$page", at), 1);
    level.top = size;
    if (page > 1) level.skip = (page - 1) * size;
  }
  if (controls.$skip !== undefined) level.skip = wholeNumber(controls.$skip, "$skip", at);
  if (controls.$limit !== undefined) level.top = wholeNumber(controls.$limit, "$limit", at);
  if (controls.$count) level.count = true;

  if (controls.$with !== undefined) {
    if (!Array.isArray(controls.$with)) throw unsupported("$with", at, "expected a list");
    const expand = controls.$with.map((relation: unknown): ExpandSpec => {
      if (typeof relation === "string") return { navigation: relation };
      const { name, filter, controls: nested } = (relation ?? {}) as Uniquery;
      if (typeof name !== "string" || name === "") {
        throw unsupported("$with", at, "every relation needs a name");
      }
      return {
        navigation: name,
        ...levelOf(
          filter,
          nested as Controls | undefined,
          `${at}${name}.`,
          (members && own(members.navigations, name))?.target,
          options,
        ),
      };
    });
    if (expand.length > 0) level.expand = expand;
  }
  return level;
}

/**
 * Converts a Uniquery into a {@link ReadSpec} for an entity set.
 *
 * - `filter` is taken as is
 * - `$select`: a list of fields, or an inclusion map, with the currency or unit of each amount it
 *   names (not in a `$with` entry); an exclusion map needs `options.model`, and
 *   may name a member of a complex property on OData v4 (`{ "Address.City": 0 }`: the other
 *   members are selected one by one)
 * - `$sort` → `orderBy`, `$skip` / `$limit` → `skip` / `top`, `$page` + `$size` → the same,
 *   `$count` → `count`, `$search` → `search`
 * - `$with` → `expand`, recursively, with the same controls per relation
 *
 * @throws ODataQueryError `UNSUPPORTED_CONTROL` for a control that is not a read (`$groupBy`,
 * `$having`, computed `$select` entries, …) or that the host did not list in `ignoreControls`, and
 * for an excluded member of a complex value the service selects as a whole only (OData v2, a
 * collection); `UNKNOWN_PROPERTY` for an excluded name the type does not have; `INVALID_VALUE`
 * for a paging control that is no whole number and a `$sort` direction that is neither 1 nor -1.
 */
export function readSpecFromUniquery(
  entitySet: string,
  query: Uniquery | undefined,
  options: ReadSpecOptions = {},
): ReadSpec {
  const controls = query?.controls as Controls | undefined;
  const typeName = options.model && own(options.model.entitySets, entitySet)?.entityType;
  const spec: ReadSpec = {
    entitySet,
    ...levelOf(query?.filter as FilterExpr | undefined, controls, "", typeName, options),
  };
  const search = controls?.$search;
  if (search !== undefined && search !== null && search !== "") {
    if (typeof search !== "string") {
      throw new ODataQueryError("INVALID_VALUE", "$search must be a string", { path: "$search" });
    }
    spec.search = search;
  }
  return spec;
}
