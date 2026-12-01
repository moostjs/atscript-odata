import type { ODataVersion } from "../edm/version";

/**
 * What to emit for one OData service: a neutral, JSON-serializable description both emitters (the
 * `.as` printer and the runtime builder) produce their output from. It holds results, never rules:
 * every mapping decision was taken by `planService`.
 */
export interface ServicePlan {
  /** The value of `@db.space` on every entity set interface. */
  service: string;
  version: ODataVersion;
  /** Named type aliases (enumerations), in output order. */
  aliases: PlanAlias[];
  /** Interfaces, in output order: the operation types (`<Name>Params`) last. */
  interfaces: PlanInterface[];
  /**
   * The selected operations, in model order: those the hosts call, each with its `<Name>Params`
   * interface among `interfaces`.
   */
  operations: PlanOperation[];
  /** Everything the plan left out, in model order. */
  skipped: SkippedItem[];
}

/**
 * A selected operation: a function import, function or action the plan gives a `<Name>Params`
 * interface (its form: the parameters a caller gives). Not selected are draft lifecycle
 * operations, those `PlanOptions.operations.exclude` names, those the service marks never
 * available (`Core.OperationAvailable` false), those bound to a type no selected entity set
 * serves, and those listed in `skipped` (kind `operation`): a type outside the selection, a
 * parameter the engine cannot send, overloads it cannot tell apart.
 */
export interface PlanOperation {
  /** The `<Name>Params` interface. */
  type: string;
  /**
   * The name the engine calls it by: the import name on v2 and for a v4
   * unbound operation, the qualified name for a v4 bound one.
   */
  operation: string;
  /** Its local name: the name of its db action. */
  localName: string;
  /**
   * What a bound operation is bound to: the qualified name of the entity type (v2
   * `sap:action-for`, the v4 binding parameter) and whether it is called on the collection.
   * Absent for an unbound operation.
   */
  binding?: { type: string; collection: boolean };
  /**
   * A bound operation's level: `rows` when it is called on entities (v4 bound to an entity; v2
   * when every key property has a parameter of its name), `table` otherwise.
   */
  level?: "rows" | "table";
  /** A bound operation: the selected entity sets it is called on, in model order. */
  entitySets?: string[];
  /** `rows` on v2: the parameters the key of the row fills, which the form leaves out. */
  keyParameters?: string[];
  /**
   * `rows`: the availability path a row is checked by (`OperationModel.available`, a path to a
   * Boolean of the entity, `.` between segments): `false` there means the operation does not apply
   * to the row. Absent when the operation states none, or one no row can be checked by (listed in
   * `skipped`).
   */
  available?: string;
  /**
   * What it returns, as a type of the plan; `null` for a value with no Atscript type. Absent
   * when it returns nothing.
   */
  result?: PlanType | null;
}

/** Where a declaration comes from in the service model. */
export interface PlanSource {
  kind: "entityType" | "entitySet" | "complexType" | "enumType" | "operation";
  /**
   * Qualified type name, the entity set name for `entitySet`, the name the engine calls an
   * operation by for `operation` (`PlanOperation.operation`).
   */
  name: string;
  /**
   * Set for a declaration of a value-help service: its key in `ServiceModel.valueHelpServices`,
   * whose model `name` is of.
   */
  valueHelpService?: string;
}

export interface PlanInterface {
  /** Atscript identifier, unique in the plan. */
  name: string;
  /** Name of the interface this one extends. */
  extends?: string;
  /** Type-level annotations, in output order. */
  annotations: PlanAnnotation[];
  /** Own properties, in output order (inherited ones are not repeated). */
  props: PlanProp[];
  source: PlanSource;
}

export interface PlanAlias {
  /** Atscript identifier, unique in the plan. */
  name: string;
  annotations: PlanAnnotation[];
  type: PlanType;
  source: PlanSource;
}

export interface PlanProp {
  /** The OData property name, unchanged. */
  name: string;
  optional: boolean;
  type: PlanType;
  /** In output order. */
  annotations: PlanAnnotation[];
}

/**
 * A type expression.
 *
 * - `primitive`: an Atscript primitive (see `PLAN_PRIMITIVES` for its tags and implied annotations).
 * - `ref`: a declaration of this plan by name. With `path` it is a chain reference to a property
 *   of that interface (`Customer.Id`), the form a foreign key takes.
 * - `array`: `T[]`.
 * - `union`: a union of string literals (the definition of an enumeration alias).
 */
export type PlanType =
  | { kind: "primitive"; name: PlanPrimitive }
  | { kind: "ref"; name: string; path?: string[] }
  | { kind: "array"; of: PlanType }
  | { kind: "union"; literals: string[] };

/** The Atscript primitives a plan uses. */
export type PlanPrimitive =
  | "string"
  | "string.uuid"
  | "string.date"
  | "string.isoDate"
  | "boolean"
  | "decimal"
  | "long"
  | "number.double"
  | "number.single"
  | "number.timestamp"
  | "number.int.uint8"
  | "number.int.int8"
  | "number.int.int16"
  | "number.int.int32";

/**
 * One annotation occurrence: the key without `@` and the arguments in the positional order of the
 * annotation's spec, each with the name the spec gives it. A repeatable annotation occurs once per
 * value. `ANNOTATIONS[key]` says how the arguments become the metadata value.
 */
export interface PlanAnnotation {
  key: string;
  args: PlanArg[];
}

/**
 * One annotation argument. A `ref` value is the name of an interface of this plan. A `query`
 * value is a filter of `@ui.valueHelp`: its conditions, all of which must hold (`and`).
 */
export type PlanArg =
  | { name: string; type: "string"; value: string }
  | { name: string; type: "number"; value: number }
  | { name: string; type: "boolean"; value: boolean }
  | { name: string; type: "ref"; value: string }
  | { name: string; type: "query"; value: PlanCondition[] };

/**
 * One condition of a value-help filter, on a top-level field of the dictionary: equal to a
 * literal, or to a field of the host (`field = Host.field`, the interface declaring the bound
 * field; `host` is its name in this plan), which atscript-ui reads from the form.
 */
export type PlanCondition =
  | { field: string; value: string | number | boolean }
  | { field: string; host: { type: string; field: string } };

export type SkippedKind =
  | "singleton"
  | "type"
  | "property"
  | "navigation"
  | "valueList"
  | "annotation"
  | "operation";

/** Something the service model holds that the plan does not express. */
export interface SkippedItem {
  kind: SkippedKind;
  /**
   * The model element: `<Type>/<property>`, `<EntitySet>`, a qualified type name, an operation
   * as the engine names it.
   */
  where: string;
  /** What was left out. */
  what: string;
  /** Why it could not be expressed. */
  why: string;
}

/** Options of `planService`. */
export interface PlanOptions {
  /** Service name, written as `@db.space` on every entity set interface. */
  service: string;
  /**
   * Limits the plan to these entity sets and everything their interfaces reference: base types,
   * complex and enumeration types, foreign key and navigation targets, value help targets.
   * Everything is planned when omitted.
   */
  entitySets?: string[];
  /**
   * Operations left out of the plan: their import, local or qualified names. Draft lifecycle
   * operations are always left out.
   */
  operations?: { exclude?: string[] };
}
