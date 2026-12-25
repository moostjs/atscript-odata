import {
  declaredFields,
  declaredSelect,
  dropHidden,
  hidesFields,
  ODataQueryError,
  structuredMembers,
  type DeclaredFields,
  type ServiceModel,
} from "@atscript/odata";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import type { Uniquery } from "@uniqu/core";

import { namedFields, type NamingQuery } from "./named-fields";

type Row = Record<string, unknown>;
type Controls = Record<string, unknown>;

/**
 * The `@db.ignore` fields of a type, its nested and related ones: no read of it serves them, no write
 * sends them.
 */
export interface IgnoredFields {
  /**
   * The query with a `$select` that names no ignored field: without one, or with an exclusion, the
   * other properties of the entity set, as a Moost server asks for them; the relations of `$with`
   * alike.
   *
   * @throws ODataQueryError `UNKNOWN_PROPERTY` for a `$select` that includes an ignored field, as
   * for any field the service lacks.
   */
  narrow(query: Uniquery | undefined): Uniquery | undefined;
  /**
   * Refuses a query that uses an ignored field: in a filter or a sort, those of `$with` entries
   * too, or in a grouped read (see `namedFields`).
   *
   * @throws ODataQueryError `UNKNOWN_PROPERTY`, as for any field the service lacks.
   */
  refuse(query: NamingQuery | undefined, grouped?: boolean): void;
  /**
   * Takes the fields out of the rows, in place: a service may send what was not asked for. An
   * optional object that shows nothing without them goes too, as on a Moost server.
   */
  drop(rows: Row[]): void;
  /** The rows of a write without the fields, as Atscript DB drops them: without notice. */
  strip(rows: Row[]): Row[];
}

/** A payload with its objects and arrays copied, so that fields can be taken out of it. */
function copied<T>(value: T): T {
  if (Array.isArray(value)) return value.map(copied) as T;
  if (typeof value !== "object" || value === null) return value;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, member]) => [name, copied(member)]),
  ) as T;
}

/** Whether a path names an ignored field, or one inside it, of the row or of a related one. */
function isHidden(path: string, declared: DeclaredFields): boolean {
  let level: DeclaredFields | null | undefined = declared;
  for (const name of path.split(".")) {
    if (level?.hidden.has(name)) return true;
    level = level?.fields.get(name) ?? level?.relations.get(name);
  }
  return false;
}

const unknownField = (path: string) =>
  new ODataQueryError("UNKNOWN_PROPERTY", `Unknown field "${path}"`, { path });

function refuseUses(
  query: NamingQuery | undefined,
  declared: DeclaredFields,
  grouped: boolean,
): void {
  for (const { field } of namedFields(query, grouped)) {
    if (isHidden(field, declared)) throw unknownField(field);
  }
  const { $with } = (query?.controls ?? {}) as Controls;
  if (!Array.isArray($with)) return;
  for (const entry of $with as (NamingQuery & { name?: string })[]) {
    const related = declared.relations.get(entry?.name as string);
    if (related) refuseUses(entry, related, false);
  }
}

/**
 * The `$select` of one level without the ignored fields. An exclusion excludes them too, and
 * stays one: it may name a member of a complex property.
 *
 * @param served what the level asks for without a `$select`; `undefined`: everything
 * @param ignored the ignored properties the service has
 */
function selectOf(
  select: unknown,
  declared: DeclaredFields,
  served: readonly string[] | undefined,
  ignored: readonly string[],
): unknown {
  if (select === undefined || select === null) return served;
  const flags = Array.isArray(select)
    ? select.map((path: unknown) => [path, 1] as const)
    : Object.entries(select);
  const included = flags.filter(([, flag]) => flag === 1 || flag === true);
  for (const [path] of included) {
    if (typeof path === "string" && isHidden(path, declared)) {
      throw unknownField(path);
    }
  }
  if (ignored.length === 0 || included.length > 0 || flags.length === 0) return select;
  return { ...select, ...Object.fromEntries(ignored.map((name) => [name, 0])) };
}

function narrowed(
  query: Uniquery | undefined,
  declared: DeclaredFields,
  entityType: string | undefined,
  model: ServiceModel,
): Uniquery | undefined {
  if (entityType === undefined) return query;
  const controls: Controls = { ...query?.controls };
  const members = structuredMembers(entityType, "entity", model);
  const served = declaredSelect(declared, model, entityType, "hidden");
  const ignored = Object.keys(members?.properties ?? {}).filter((name) =>
    declared.hidden.has(name),
  );
  const select = selectOf(controls.$select, declared, served, ignored);
  if (select === undefined) delete controls.$select;
  else controls.$select = select;
  if (Array.isArray(controls.$with)) {
    controls.$with = controls.$with.map((entry: unknown) => {
      const relation = (typeof entry === "string" ? { name: entry } : entry) as Uniquery;
      const related = declared.relations.get(relation?.name as string);
      const target = related && members?.navigations[relation.name as string]?.target;
      return related && target ? narrowed(relation, related, target, model) : entry;
    });
  }
  return { ...query, controls } as Uniquery;
}

/** The ignored fields of the client's type; `undefined` when no row of it can hold one. */
export function ignoredFields(
  type: TAtscriptAnnotatedType,
  model: ServiceModel,
  entitySet: string,
): IgnoredFields | undefined {
  const declared = declaredFields(type);
  if (!hidesFields(declared)) return undefined;
  const entityType = model.entitySets[entitySet]?.entityType;
  return {
    refuse: (query, grouped = false) => refuseUses(query, declared, grouped),
    narrow: (query) => narrowed(query, declared, entityType, model),
    drop: (rows) => dropHidden(rows, declared),
    strip: (rows) => {
      const sent = copied(rows);
      dropHidden(sent, declared, true);
      return sent;
    },
  };
}
