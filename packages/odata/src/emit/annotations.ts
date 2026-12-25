import type { PlanAnnotation, PlanArg, PlanCondition } from "./types";

/** One argument of an annotation, as its spec declares it. */
export interface AnnotationArgDef {
  name: string;
  type: PlanArg["type"];
  optional?: boolean;
  description?: string;
  /** User-facing, translatable text. */
  userText?: boolean;
}

/**
 * What an emitter must know about an annotation to store it the way the Atscript compiler does.
 *
 * - `shape`: how the arguments become the metadata value. `flag`: `true`. `value`: the first
 *   argument, or `true` when it is omitted. `object`: `{ [name]: value }` of the arguments given
 *   (an empty object when none is).
 * - `multiple`: the metadata value is a list, one entry per occurrence.
 * - `append`: occurrences are added to those the type already has (register the key with `$ak`).
 * - `passedWhenReferred: false`: a field referring to the annotated one through a chain reference
 *   does not take the annotation over (register the key with `$nr`).
 */
export interface AnnotationDef {
  args: readonly AnnotationArgDef[];
  shape: "flag" | "value" | "object";
  multiple?: boolean;
  append?: boolean;
  passedWhenReferred: boolean;
}

/** An `@odata.*` annotation, declared by the plugin from this definition. */
export interface ODataAnnotationDef extends AnnotationDef {
  description: string;
  /** Atscript source lines showing the annotation in use. */
  example: string[];
  nodeType: ("interface" | "prop" | "type")[];
}

const flag = (passedWhenReferred: boolean): AnnotationDef => ({
  args: [],
  shape: "flag",
  passedWhenReferred,
});

const OPTIONAL_MESSAGE: AnnotationArgDef = { name: "message", type: "string", optional: true };
const OPTIONAL_ALIAS: AnnotationArgDef = { name: "alias", type: "string", optional: true };
const OPTIONAL_ARRANGEMENT: AnnotationArgDef = {
  name: "arrangement",
  type: "string",
  optional: true,
};

/** The `@odata.*` annotations: protocol facts no existing Atscript annotation holds. */
export const ODATA_ANNOTATIONS = {
  "odata.valueHelpService": {
    description:
      "The entity set is in a value-help service of the OData service, not in the service " +
      "itself (v4 `Common.ValueListReferences`, as SAP RAP serves value helps). The value names " +
      "it among the `valueHelpServices` of the service model: its root relative to the root of " +
      "the service, without matrix parameters. Hosts read the entity set at that root.",
    example: [
      "@db.table 'CountryVH'",
      "@db.space 'sales'",
      "@odata.valueHelpService '../../srvd_f4/sap/country_vh/0001'",
      "export interface CountryVH { ... }",
    ],
    nodeType: ["interface"],
    args: [{ name: "name", type: "string", description: "Value-help service name." }],
    shape: "value",
    passedWhenReferred: false,
  },
} satisfies Record<string, ODataAnnotationDef>;

/**
 * Every annotation a plan may hold. The entries for annotations of Atscript core, `@atscript/db`
 * and `@atscript/ui` restate their specs (argument names in order, value shape, merge flags) and
 * are checked against the real specs by the tests.
 */
export const ANNOTATIONS = {
  "meta.id": flag(false),
  "meta.label": {
    args: [{ name: "text", type: "string", userText: true }],
    shape: "value",
    passedWhenReferred: true,
  },
  "meta.description": {
    args: [{ name: "text", type: "string", userText: true }],
    shape: "value",
    passedWhenReferred: true,
  },
  "meta.readonly": flag(false),
  "meta.required": { args: [OPTIONAL_MESSAGE], shape: "object", passedWhenReferred: false },
  "meta.default": {
    args: [{ name: "value", type: "string" }],
    shape: "value",
    passedWhenReferred: false,
  },
  "expect.maxLength": {
    args: [{ name: "length", type: "number" }, OPTIONAL_MESSAGE],
    shape: "object",
    passedWhenReferred: true,
  },
  "expect.pattern": {
    args: [
      { name: "pattern", type: "string" },
      { name: "flags", type: "string", optional: true },
      OPTIONAL_MESSAGE,
    ],
    shape: "object",
    multiple: true,
    append: true,
    passedWhenReferred: true,
  },
  "expect.int": { args: [OPTIONAL_MESSAGE], shape: "object", passedWhenReferred: true },
  "expect.min": {
    args: [{ name: "minValue", type: "number" }, OPTIONAL_MESSAGE],
    shape: "object",
    passedWhenReferred: true,
  },
  "expect.max": {
    args: [{ name: "maxValue", type: "number" }, OPTIONAL_MESSAGE],
    shape: "object",
    passedWhenReferred: true,
  },
  "expect.exclusiveMin": {
    args: [{ name: "exclusiveMinValue", type: "number" }, OPTIONAL_MESSAGE],
    shape: "object",
    passedWhenReferred: true,
  },
  "expect.exclusiveMax": {
    args: [{ name: "exclusiveMaxValue", type: "number" }, OPTIONAL_MESSAGE],
    shape: "object",
    passedWhenReferred: true,
  },
  "normalize.uppercase": flag(true),
  "db.table": {
    args: [{ name: "name", type: "string", optional: true }],
    shape: "value",
    passedWhenReferred: false,
  },
  "db.space": {
    args: [{ name: "name", type: "string" }],
    shape: "value",
    passedWhenReferred: false,
  },
  "db.default.uuid": flag(false),
  "db.default.store": flag(false),
  "db.writable.create": flag(false),
  "db.writable.update": flag(false),
  "db.column.version": flag(false),
  "db.column.version.token": flag(false),
  "db.column.precision": {
    args: [
      { name: "precision", type: "number" },
      { name: "scale", type: "number" },
    ],
    shape: "object",
    passedWhenReferred: false,
  },
  "db.amount.currency.ref": {
    args: [{ name: "fieldName", type: "string" }],
    shape: "value",
    passedWhenReferred: false,
  },
  "db.unit.ref": {
    args: [{ name: "fieldName", type: "string" }],
    shape: "value",
    passedWhenReferred: false,
  },
  "db.rel.FK": { args: [OPTIONAL_ALIAS], shape: "value", passedWhenReferred: false },
  "db.rel.to": { args: [OPTIONAL_ALIAS], shape: "value", passedWhenReferred: false },
  "db.rel.from": { args: [OPTIONAL_ALIAS], shape: "value", passedWhenReferred: false },
  "db.rel.store": flag(false),
  "ui.valueHelp": {
    args: [
      { name: "target", type: "ref" },
      { name: "field", type: "string" },
      { name: "filter", type: "query", optional: true },
    ],
    shape: "object",
    passedWhenReferred: true,
  },
  "ui.valueHelp.fill": {
    args: [
      { name: "local", type: "string" },
      { name: "targetField", type: "string" },
    ],
    shape: "object",
    multiple: true,
    passedWhenReferred: false,
  },
  "ui.valueHelp.column": {
    args: [{ name: "field", type: "string" }],
    shape: "value",
    multiple: true,
    passedWhenReferred: true,
  },
  "ui.valueLabel": {
    args: [{ name: "field", type: "string" }, OPTIONAL_ARRANGEMENT],
    shape: "object",
    passedWhenReferred: false,
  },
  "ui.valueHelp.label": {
    args: [{ name: "field", type: "string" }, OPTIONAL_ARRANGEMENT],
    shape: "object",
    passedWhenReferred: true,
  },
  "ui.dict.label": {
    args: [OPTIONAL_ARRANGEMENT],
    shape: "value",
    passedWhenReferred: false,
  },
  "ui.type": { args: [{ name: "type", type: "string" }], shape: "value", passedWhenReferred: true },
  "ui.literalLabel": {
    args: [
      { name: "value", type: "string" },
      { name: "label", type: "string", userText: true },
    ],
    shape: "object",
    multiple: true,
    append: true,
    passedWhenReferred: true,
  },
  "ui.table.exclude": flag(false),
  "ui.form.hidden": flag(false),
  "ui.form.type": {
    args: [{ name: "type", type: "string" }],
    shape: "value",
    passedWhenReferred: true,
  },
  ...ODATA_ANNOTATIONS,
} satisfies Record<string, AnnotationDef>;

export type AnnotationKey = keyof typeof ANNOTATIONS;

const DEFS: Record<string, AnnotationDef | undefined> = ANNOTATIONS;

/** The definition of an annotation a plan may hold. */
export function annotationDef(key: string): AnnotationDef {
  const def = DEFS[key];
  if (!def) throw new Error(`Annotation "@${key}" is not known to the plan`);
  return def;
}

/** Whether occurrences of a generated annotation are added to those the type has (`append`). */
export function appendsTo(key: string): boolean {
  return DEFS[key]?.append === true;
}

/**
 * Builds one annotation occurrence from positional values. Trailing arguments may be left out
 * (`undefined`) when the spec makes them optional.
 */
export function annotate(
  key: AnnotationKey,
  ...values: (string | number | boolean | PlanCondition[] | undefined)[]
): PlanAnnotation {
  const def = annotationDef(key);
  const args: PlanArg[] = [];
  for (const [i, spec] of def.args.entries()) {
    const value = values[i];
    if (value === undefined) {
      if (!spec.optional) throw new Error(`@${key}: argument "${spec.name}" is required`);
      if (values.slice(i).some((v) => v !== undefined)) {
        throw new Error(`@${key}: argument "${spec.name}" cannot be skipped`);
      }
      break;
    }
    if (spec.type === "query") {
      if (!Array.isArray(value) || value.length === 0) {
        throw new Error(`@${key}: argument "${spec.name}" must be a list of conditions`);
      }
    } else {
      const type = spec.type === "ref" ? "string" : spec.type;
      if (typeof value !== type)
        throw new Error(`@${key}: argument "${spec.name}" must be a ${type}`);
    }
    args.push({ name: spec.name, type: spec.type, value } as PlanArg);
  }
  return { key, args };
}

/**
 * The metadata value of a filter, as the compiler stores a query argument: one comparison, or
 * `$and` of several; a host field's interface is a type reference.
 */
function queryValue(conditions: PlanCondition[], resolveRef: (name: string) => unknown): unknown {
  const comparisons = conditions.map((condition) => ({
    left: { field: condition.field },
    op: "$eq",
    right:
      "host" in condition
        ? { type: resolveRef(condition.host.type), field: condition.host.field }
        : condition.value,
  }));
  return comparisons.length === 1 ? comparisons[0] : { $and: comparisons };
}

/**
 * The metadata value one occurrence stores. `resolveRef` turns the interface name of a `ref`
 * argument (or of a filter's host field) into what the emitter stores for a type reference (the
 * compiler stores a function returning the type).
 */
export function annotationValue(
  annotation: PlanAnnotation,
  resolveRef: (name: string) => unknown = (name) => name,
): unknown {
  const def = annotationDef(annotation.key);
  const valueOf = (arg: PlanArg) =>
    arg.type === "ref"
      ? resolveRef(arg.value)
      : arg.type === "query"
        ? queryValue(arg.value, resolveRef)
        : arg.value;
  if (def.shape === "flag") return true;
  if (def.shape === "value") {
    const [first] = annotation.args;
    return first ? valueOf(first) : true;
  }
  return Object.fromEntries(annotation.args.map((arg) => [arg.name, valueOf(arg)]));
}

/**
 * The metadata a list of occurrences produces on its own, before what the type or a referred
 * field contributes: one value per key, a list for a repeatable annotation.
 */
export function annotationsMetadata(
  annotations: PlanAnnotation[],
  resolveRef?: (name: string) => unknown,
): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const annotation of annotations) {
    const value = annotationValue(annotation, resolveRef);
    if (annotationDef(annotation.key).multiple) {
      const list = (out.get(annotation.key) as unknown[] | undefined) ?? [];
      list.push(value);
      out.set(annotation.key, list);
    } else {
      out.set(annotation.key, value);
    }
  }
  return out;
}
