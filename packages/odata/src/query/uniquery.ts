import type { FilterExpr, Uniquery, UniqueryControls } from "@uniqu/core";

import { structuredMembers, type StructuredMembers } from "../codec/types";
import type { ServiceModel } from "../edm/model";
import { own } from "../edm/names";
import type { ExpandSpec, OrderBySpec, ReadSpec } from "../protocol";
import { ODataQueryError } from "./errors";

export interface ReadSpecOptions {
  /**
   * Needed for an exclusion projection (`$select: { Notes: 0 }`): the remaining properties have to
   * be named, and only the model knows them.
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

/** @internal `$sort` as an order; `undefined` when it names nothing. */
export function orderByOf(sort: unknown): OrderBySpec[] | undefined {
  if (!sort) return undefined;
  const orderBy: OrderBySpec[] = Object.entries(sort).map(([path, direction]) =>
    direction === -1 ? { path, desc: true } : { path },
  );
  return orderBy.length > 0 ? orderBy : undefined;
}

function selectOf(select: unknown, at: string, members: StructuredMembers | undefined): string[] {
  if (Array.isArray(select)) {
    return select.map((entry) => {
      if (typeof entry !== "string") {
        throw unsupported("$select", at, "computed columns (aggregates, buckets) are not a read");
      }
      return entry;
    });
  }
  if (select === null || typeof select !== "object") {
    throw unsupported("$select", at, "expected a list of fields or an inclusion map");
  }
  const entries = Object.entries(select as Record<string, unknown>);
  const included = entries.filter(([, flag]) => flag === 1 || flag === true).map(([name]) => name);
  if (included.length > 0 || entries.length === 0) return included;
  if (!members) {
    throw unsupported(
      "$select",
      at,
      "an exclusion projection needs the service model to name the remaining properties",
    );
  }
  const excluded = new Set(entries.map(([name]) => name));
  return Object.keys(members.properties).filter((name) => !excluded.has(name));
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
  if (controls.$select !== undefined) level.select = selectOf(controls.$select, at, members);
  const orderBy = orderByOf(controls.$sort);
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
 * - `$select`: a list of fields, or an inclusion map; an exclusion map needs `options.model`
 * - `$sort` → `orderBy`, `$skip` / `$limit` → `skip` / `top`, `$page` + `$size` → the same,
 *   `$count` → `count`, `$search` → `search`
 * - `$with` → `expand`, recursively, with the same controls per relation
 *
 * @throws ODataQueryError `UNSUPPORTED_CONTROL` for a control that is not a read (`$groupBy`,
 * `$having`, computed `$select` entries, …) or that the host did not list in `ignoreControls`.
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
