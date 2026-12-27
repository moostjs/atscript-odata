import { dialectFor } from "../dialect";
import type { ServiceModel } from "../edm/model";
import { ANNOTATIONS, type AnnotationDef } from "../emit/annotations";
import type { PlanAnnotation, PlanInterface, PlanProp, PlanType, ServicePlan } from "../emit/types";
import { allowedWrites, describeEntitySet, type EntitySetWrite } from "../query";

/**
 * What the live metadata changed against the saved one, as far as the generated types see it.
 * Texts (labels, descriptions, headings) are not drift: they are live without notice.
 */
export interface ODataDrift {
  /** Entity sets (`Set`, or `<value-help service>/Set`) added and removed. */
  entitySets: { added: string[]; removed: string[] };
  /**
   * Entity sets that allow fewer writes than they did: `OrderSet: insert, delete` (no longer
   * allowed). Writes they newly allow are not listed.
   */
  writes: string[];
  /** Properties (`Interface.property`) added and removed, of interfaces in both. */
  properties: { added: string[]; removed: string[] };
  /**
   * Changes of a property's type, optionality or non-text annotations:
   * `Order.Name: expect.maxLength 40 → 60`.
   */
  changed: string[];
  /**
   * The value-help documents that could not be read, with the reason and what became of their
   * fields: `../vh/$metadata: HTTP 503 … (the saved one is used)` after a passing failure (no
   * answer, `408`, `429`, `5xx`), `(its fields have no value help)` after any other, or when the
   * build did not read the document. Absent when every one was read, or was not at build time
   * either.
   */
  unreadable?: string[];
  /** The app's `annotate` changes that could not be carried over: their path and keys. */
  dropped: string[];
  /**
   * The build's operations against the live ones (a source created with `verdicts` only):
   * operations only the live service offers (`added`), those it no longer has (`removed`), and
   * those a call of the build no longer fits, with the reason
   * (`ReleaseOrder: parameter Note Edm.String → Edm.Int32`). Operation types are not in
   * `properties` and `changed`.
   */
  operations?: { added: string[]; removed: string[]; incompatible: string[] };
}

const UNREADABLE = "value-help document(s) that could not be read";

/** Every list of the drift, with what its items are, in the order a message names them. */
function sections(drift: ODataDrift): [what: string, items: string[]][] {
  return [
    ["entity set(s) gone", drift.entitySets.removed],
    ["entity set(s) added", drift.entitySets.added],
    ["entity set(s) allow fewer writes", drift.writes],
    ["property(ies) gone", drift.properties.removed],
    ["property(ies) added", drift.properties.added],
    ["change(s)", drift.changed],
    ["annotate change(s) not carried over", drift.dropped],
    ["operation(s) gone", drift.operations?.removed ?? []],
    ["operation(s) changed incompatibly", drift.operations?.incompatible ?? []],
    ["operation(s) added", drift.operations?.added ?? []],
    [UNREADABLE, drift.unreadable ?? []],
  ];
}

/** Whether the drift holds nothing. */
export function isNoDrift(drift: ODataDrift): boolean {
  return sections(drift).every(([, items]) => items.length === 0);
}

/** A drift that holds nothing. */
export function noDrift(): ODataDrift {
  return {
    entitySets: { added: [], removed: [] },
    writes: [],
    properties: { added: [], removed: [] },
    changed: [],
    dropped: [],
  };
}

/** The entity set an interface is the table of, as `Set` or `<value-help service>/Set`. */
function entitySetOf(iface: PlanInterface): string | undefined {
  const arg = iface.annotations.find((a) => a.key === "db.table")?.args[0];
  if (arg?.type !== "string") return undefined;
  const key = iface.source.valueHelpService;
  return key === undefined ? arg.value : `${key}/${arg.value}`;
}

/**
 * The declarations of `saved` that are the table of an entity set `live` does not have, by name.
 * Their entity types may be there still, without that set.
 */
export function goneTables(saved: ServicePlan, live: ServicePlan): ReadonlySet<string> {
  const sets = new Set(live.interfaces.map(entitySetOf));
  const gone = saved.interfaces.filter((iface) => !sets.has(entitySetOf(iface)));
  return new Set(gone.filter((iface) => entitySetOf(iface) !== undefined).map(({ name }) => name));
}

function typeText(type: PlanType): string {
  switch (type.kind) {
    case "primitive":
      return type.name;
    case "ref":
      return [type.name, ...(type.path ?? [])].join(".");
    case "array":
      return `${typeText(type.of)}[]`;
    case "union":
      return type.literals.map((l) => `'${l}'`).join(" | ");
  }
}

/** The arguments of an annotation that are no user-facing text, as one line. */
function argsText(annotation: PlanAnnotation): string {
  const def = (ANNOTATIONS as Record<string, AnnotationDef | undefined>)[annotation.key];
  const texts = new Set(def?.args.filter((arg) => arg.userText).map((arg) => arg.name) ?? []);
  return annotation.args
    .filter((arg) => !texts.has(arg.name))
    .map((arg) => (arg.type === "query" ? JSON.stringify(arg.value) : String(arg.value)))
    .join(", ");
}

/** The non-text annotations of a property, by key: one line per key, repeated ones joined. */
function annotationsByKey(prop: PlanProp): Map<string, string> {
  const byKey = new Map<string, string>();
  for (const annotation of prop.annotations) {
    const text = argsText(annotation);
    const isText =
      text === "" &&
      annotation.args.length > 0 &&
      annotation.args.every((arg) => arg.type === "string");
    if (isText) continue;
    const before = byKey.get(annotation.key);
    byKey.set(annotation.key, before === undefined ? text : `${before}; ${text}`);
  }
  return byKey;
}

const show = (value: string | undefined) => (value === undefined ? "none" : value || "set");

function propChanges(where: string, before: PlanProp, after: PlanProp): string[] {
  const changes: string[] = [];
  const a = typeText(before.type);
  const b = typeText(after.type);
  if (a !== b) changes.push(`${where}: type ${a} → ${b}`);
  if (before.optional !== after.optional) {
    changes.push(`${where}: ${before.optional ? "optional → required" : "required → optional"}`);
  }
  const was = annotationsByKey(before);
  const is = annotationsByKey(after);
  for (const key of new Set([...was.keys(), ...is.keys()])) {
    const x = was.get(key);
    const y = is.get(key);
    if (x === y) continue;
    changes.push(`${where}: ${key} ${show(x)} → ${show(y)}`);
  }
  return changes;
}

const WRITES: readonly EntitySetWrite[] = ["insert", "update", "delete"];

/** The writes `set` allows in `model`; none when the model has no such set. */
function writesOf(model: ServiceModel, set: string): Set<EntitySetWrite> {
  if (!Object.hasOwn(model.entitySets, set)) return new Set();
  const context = { version: model.version, dialect: dialectFor(model) };
  const allowed = allowedWrites(describeEntitySet(model, set, context));
  return new Set(WRITES.filter((write) => allowed[write]));
}

/** The names of the entity sets a plan has a table for. */
function entitySetsOf(plan: ServicePlan): ReadonlySet<string> {
  return new Set(plan.interfaces.flatMap((iface) => entitySetOf(iface) ?? []));
}

/**
 * The drift between the saved and the live metadata: the plans of both (planned with the same
 * options) and their models (for the writes each entity set allows).
 */
export function driftOf(
  saved: { plan: ServicePlan; model: ServiceModel },
  live: { plan: ServicePlan; model: ServiceModel },
  dropped: string[] = [],
): ODataDrift {
  const before = entitySetsOf(saved.plan);
  const after = entitySetsOf(live.plan);
  const drift: ODataDrift = {
    ...noDrift(),
    entitySets: {
      added: [...after].filter((set) => !before.has(set)),
      removed: [...before].filter((set) => !after.has(set)),
    },
    dropped,
  };
  for (const set of before) {
    if (!after.has(set) || set.includes("/")) continue;
    const now = writesOf(live.model, set);
    const lost = [...writesOf(saved.model, set)].filter((write) => !now.has(write));
    if (lost.length > 0) drift.writes.push(`${set}: ${lost.join(", ")}`);
  }
  // Operation types change with their operation: the operation verdicts judge those. The table of a
  // set that is gone stays as saved.
  const gone = goneTables(saved.plan, live.plan);
  const liveInterfaces = new Map(live.plan.interfaces.map((iface) => [iface.name, iface]));
  for (const iface of saved.plan.interfaces) {
    if (iface.source.kind === "operation" || gone.has(iface.name)) continue;
    const other = liveInterfaces.get(iface.name);
    if (!other) continue;
    const props = new Map(other.props.map((prop) => [prop.name, prop]));
    for (const prop of iface.props) {
      const where = `${iface.name}.${prop.name}`;
      const now = props.get(prop.name);
      if (!now) drift.properties.removed.push(where);
      else drift.changed.push(...propChanges(where, prop, now));
    }
    const known = new Set(iface.props.map((prop) => prop.name));
    for (const prop of other.props) {
      if (!known.has(prop.name)) drift.properties.added.push(`${iface.name}.${prop.name}`);
    }
  }
  return drift;
}

/** The drift as one message for a log: what changed, at most `lines` details. */
export function driftMessage(service: string, drift: ODataDrift, lines = 12): string {
  const parts = sections(drift);
  const differs = parts.some(([what, items]) => what !== UNREADABLE && items.length > 0);
  const summary = parts
    .filter(([, items]) => items.length > 0)
    .map(([what, items]) => `${items.length} ${what}`)
    .join(", ");
  const details = parts.flatMap(([what, items]) => items.map((item) => `${what}: ${item}`));
  const shown = details.slice(0, lines).map((line) => `  - ${line}`);
  if (details.length > lines) shown.push(`  - and ${details.length - lines} more`);
  return [
    differs
      ? `OData service "${service}": the live $metadata differs from the saved one (${summary}). ` +
        "The app runs on the live one; regenerate the models to build against it."
      : `OData service "${service}": ${summary}.`,
    ...shown,
  ].join("\n");
}
