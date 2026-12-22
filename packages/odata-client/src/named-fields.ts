import { isBucketExpr, resolveAlias, type ComputedExpr } from "@uniqu/core";

import type { HostFieldUse } from "./errors";

/** A query as the client gets it: a Uniquery, or the filter and controls of a relation. */
export interface NamingQuery {
  filter?: unknown;
  controls?: object;
}

/**
 * The fields a filter compares, through `$and`, `$or` and `$not`; those of related rows
 * (`$some`, `$none`) as paths through the relation.
 */
function filterFields(filter: unknown, prefix = "", out: string[] = []): string[] {
  if (Array.isArray(filter)) {
    for (const item of filter) filterFields(item, prefix, out);
  } else if (filter && typeof filter === "object") {
    for (const [key, value] of Object.entries(filter)) {
      if (key === "$and" || key === "$or" || key === "$not") filterFields(value, prefix, out);
      else if (!key.startsWith("$")) {
        const path = prefix + key;
        out.push(path);
        if (!value || typeof value !== "object") continue;
        const { $some, $none } = value as { $some?: unknown; $none?: unknown };
        filterFields([$some, $none], `${path}.`, out);
      }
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
 * The fields a query uses other than to return them, each with its use: in the filter, `$sort`,
 * and in a grouped read (`aggregate`) the plain fields of `$select`, `$groupBy`, `$having`, an
 * aggregate's `$field` and `$where` (a filter) and a calendar bucket's `$field`. The alias of a
 * computed `$select` entry names no field: `$sort` and `$having` may use it (a bucket's `$groupBy`
 * too). In moost-db's order (`collectQueryPaths`).
 */
export function namedFields(
  query: NamingQuery | undefined,
  grouped = false,
): { field: string; use: HostFieldUse }[] {
  if (!query) return [];
  const controls = (query.controls ?? {}) as Record<string, unknown>;
  const select = grouped ? ((controls.$select as unknown[] | undefined) ?? []) : [];
  const computed = select.filter(
    (item): item is ComputedExpr & { $where?: unknown; $field?: unknown } =>
      item !== null && typeof item === "object",
  );
  const buckets = computed.filter(isBucketExpr);
  const aggregates = computed.filter((item) => !isBucketExpr(item));
  const aliases = aliasesOf(computed);
  const named: { field: string; use: HostFieldUse }[] = [];
  const add = (fields: Iterable<unknown>, use: HostFieldUse) => {
    for (const field of fields) if (typeof field === "string") named.push({ field, use });
  };
  add(
    [...filterFields(query.filter), ...aggregates.flatMap((item) => filterFields(item.$where))],
    "filter",
  );
  add(unaliased(Object.keys((controls.$sort as object | undefined) ?? {}), aliases), "sort");
  if (!grouped) return named;
  add(select, "groupedSelect");
  add(unaliased((controls.$groupBy as unknown[] | undefined) ?? [], aliasesOf(buckets)), "groupBy");
  add(unaliased(filterFields(controls.$having), aliases), "having");
  add(
    aggregates.flatMap((item) => [item.$field].flat()),
    "aggregate",
  );
  add(
    buckets.map((item) => item.$field),
    "bucket",
  );
  return named;
}
