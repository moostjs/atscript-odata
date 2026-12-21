import { PLAN_PRIMITIVES } from "./primitives";
import { isIdentifier } from "./text";
import type { PlanInterface, PlanOperation, PlanType, ServicePlan } from "./types";

/** An object key: bare when it is an identifier. */
export const key = (name: string) => (isIdentifier(name) ? name : JSON.stringify(name));

/** A member access by name: `.name`, or `["name"]` when it is no identifier. */
export const member = (name: string) =>
  isIdentifier(name) ? `.${name}` : `[${JSON.stringify(name)}]`;

/** A name not yet in `taken`, `_` appended until it is free. */
export function claim(taken: Set<string>, name: string): string {
  let free = name;
  while (taken.has(free)) free += "_";
  taken.add(free);
  return free;
}

/** The TypeScript type of a plan type, its declarations under the namespace `ns`. */
export function tsType(type: PlanType | null | undefined, ns: string): string {
  if (type === undefined) return "void";
  if (type === null) return "unknown";
  switch (type.kind) {
    case "primitive": {
      const design = PLAN_PRIMITIVES[type.name].designType;
      return design === "decimal" || design === "long" ? "string" : design;
    }
    case "ref":
      return `${ns}.${type.name}`;
    case "array":
      return `${tsType(type.of, ns)}[]`;
    case "union":
      return type.literals.map((literal) => JSON.stringify(literal)).join(" | ");
  }
}

/** The `@db.table` interface of an entity set of the service (not of a value-help service). */
export function tableOf(plan: ServicePlan, set: string): PlanInterface | undefined {
  return plan.interfaces.find(
    (iface) =>
      iface.source.valueHelpService === undefined &&
      iface.annotations.some((a) => a.key === "db.table" && a.args[0]?.value === set),
  );
}

/** The key properties (`@meta.id`) and the version token of an interface, inherited ones included. */
export function rowFields(
  plan: ServicePlan,
  iface: PlanInterface,
): { key: string[]; token?: string } {
  const keys: string[] = [];
  let token: string | undefined;
  const seen = new Set<string>();
  for (let current: PlanInterface | undefined = iface; current && !seen.has(current.name); ) {
    seen.add(current.name);
    for (const prop of current.props) {
      if (prop.annotations.some((a) => a.key === "meta.id")) keys.push(prop.name);
      if (prop.annotations.some((a) => a.key === "db.column.version.token")) token ??= prop.name;
    }
    const base: string | undefined = current.extends;
    current = base === undefined ? undefined : plan.interfaces.find((i) => i.name === base);
  }
  return { key: [...new Set(keys)], ...(token === undefined ? {} : { token }) };
}

/**
 * The row an operation on rows of an entity set takes, as a TypeScript type: the key and, unless
 * `token` is `none`, the version token of the set's interface: `required` where the row was read
 * with it (`Pick<T.Order, "OrderId" | "__etag">`), `optional` where a caller may leave it out
 * (`Pick<T.Order, "OrderId"> & Partial<Pick<T.Order, "__etag">>`): the ETag is then read first.
 */
export function rowType(
  plan: ServicePlan,
  entitySet: string,
  ns: string,
  token: "required" | "optional" | "none" = "required",
): string | undefined {
  const table = tableOf(plan, entitySet);
  if (!table) return undefined;
  const { key: keys, token: field } = rowFields(plan, table);
  const name = `${ns}.${table.name}`;
  const pick = (fields: string[]) =>
    `Pick<${name}, ${[...new Set(fields)].map((f) => JSON.stringify(f)).join(" | ")}>`;
  if (field === undefined || token === "none") return keys.length > 0 ? pick(keys) : name;
  if (token === "required") return pick([...keys, field]);
  return [...(keys.length > 0 ? [pick(keys)] : []), `Partial<${pick([field])}>`].join(" & ");
}

/** Where each selected operation of a plan stands in the model module's `ops`. */
export interface OpsLayout {
  /** Unbound operations, keyed by import name. */
  unbound: { key: string; op: PlanOperation }[];
  /** Bound operations by entity set: the set's key, and each operation's key by local name. */
  sets: { entitySet: string; key: string; entries: { key: string; op: PlanOperation }[] }[];
}

/**
 * The keys of `ops`: an unbound operation by import name, a bound one under its entity set by
 * local name, `_` appended to a taken name. The entity sets claim their keys first, so an unbound
 * operation of the same name yields. A bound operation's key is also its db action's name, on
 * the Moost server's generated bases and in the browser client.
 *
 * @param plan the plan's selected operations (`ServicePlan.operations`, or `operationsOf` of a
 * connection)
 */
export function opsLayout(plan: Pick<ServicePlan, "operations">): OpsLayout {
  const top = new Set<string>();
  const sets = new Map<string, OpsLayout["sets"][number]>();
  /** The keys taken in each entity set's group. */
  const taken = new Map<string, Set<string>>();
  for (const op of plan.operations) {
    for (const entitySet of op.entitySets ?? []) {
      if (!sets.has(entitySet)) {
        sets.set(entitySet, { entitySet, key: claim(top, entitySet), entries: [] });
        taken.set(entitySet, new Set());
      }
    }
  }
  const unbound: OpsLayout["unbound"] = [];
  for (const op of plan.operations) {
    if (!op.entitySets) {
      unbound.push({ key: claim(top, op.operation), op });
      continue;
    }
    for (const entitySet of op.entitySets) {
      const name = claim(taken.get(entitySet)!, op.localName);
      sets.get(entitySet)!.entries.push({ key: name, op });
    }
  }
  return { unbound, sets: [...sets.values()] };
}
