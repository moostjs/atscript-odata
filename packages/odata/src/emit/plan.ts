import { DURATION } from "../codec/temporal";
import { appKeyNames } from "../draft/keys";
import { draftMachineryTypes, isDraftMember } from "../draft/members";
import type {
  ComplexTypeModel,
  EdmPrimitive,
  EntitySetModel,
  EntityTypeModel,
  NavigationModel,
  OperationModel,
  ParameterModel,
  PropertyModel,
  ServiceModel,
  TextArrangement,
  TypedElement,
  TypeFacets,
  ValueBound,
  ValueListModel,
  ValueListParameter,
} from "../edm/model";
import { own } from "../edm/names";
import {
  answersTo,
  bindingOf,
  booleanPathProblem,
  callableParameters,
  isOptionalParameter,
  operationLabel,
  operationName,
  type OperationBinding,
} from "../edm/operations";
import { annotate } from "./annotations";
import { isInheritedName, NameRegistry, nameTypes } from "./names";
import { PLAN_PRIMITIVES, type PlanPrimitiveDef } from "./primitives";
import { isIdentifier, isPrintableText, printableText } from "./text";
import type {
  PlanAlias,
  PlanAnnotation,
  PlanCondition,
  PlanInterface,
  PlanOperation,
  PlanOptions,
  PlanPrimitive,
  PlanProp,
  PlanSource,
  PlanType,
  ServicePlan,
  SkippedItem,
  SkippedKind,
} from "./types";
import { VERSION_TOKEN } from "./version-token";

/** Why a part of a value-help service's type is left out. */
const VH_ONLY =
  "of a value-help service only the primitive properties of the entity types a value help binds are emitted";

/** Why a member is left out: see {@link isInheritedName}. */
const INHERITED =
  "every JavaScript object inherits a member of that name, so no type can declare it";

/**
 * Decides what to emit for a service: which interfaces and aliases, their properties, types and
 * annotations, and what is left out. All mapping decisions of the generator are taken here.
 */
export function planService(model: ServiceModel, options: PlanOptions): ServicePlan {
  return new Planner(model, options).plan();
}

/** An entity or complex type of the model, with the interface it becomes. */
interface TypeNode {
  kind: "entity" | "complex";
  model: EntityTypeModel | ComplexTypeModel;
  /** Interface name. */
  name: string;
  /** Entity sets serving the type. */
  sets: EntitySetModel[];
  /** The only entity set of the type: its interface is that set's `@db.table`. */
  table?: EntitySetModel;
  base?: TypeNode;
  /** Set for a type of a value-help service: its key in `ServiceModel.valueHelpServices`. */
  valueHelpService?: string;
}

/**
 * The entity set whose table the interface of its entity type is: the type's only one, also in the
 * model this one was cut from ({@link ServiceModel.declarations}).
 */
function onlySet(
  model: ServiceModel,
  type: string,
  sets: EntitySetModel[],
): EntitySetModel | undefined {
  return sets.length === 1 && !model.declarations?.shared?.includes(type) ? sets[0] : undefined;
}

/** A structural property resolved to an Atscript type. */
interface Element {
  /** Type of the property, or of one item when it is a collection. */
  type: PlanType;
  /** Set for a primitive: the Edm type with its facets, and the Atscript primitive it maps to. */
  scalar?: { edm: EdmPrimitive; primitive: PlanPrimitive; facets: TypeFacets };
  /** Set when the type is a complex type. */
  complex?: TypeNode;
}

/** A `@db.table` interface: an entity set with the entity type it serves. */
interface Table {
  set: EntitySetModel;
  type: TypeNode;
  /** Interface name: the type's when this is its only entity set, else one of the set's own. */
  name: string;
}

/**
 * A foreign key: properties declared by `holder` that hold the whole key of the `principal`
 * table. One group serves the to-one navigation of every table that has the properties, and the
 * to-many navigation of the principal table.
 */
interface FkGroup {
  holder: TypeNode;
  principal: Table;
  /** In the order of the principal's key. */
  pairs: { prop: string; ref: string }[];
  alias?: string;
  /** Name of the `@db.rel.to` navigation, per table declaring one. */
  to: Map<string, string>;
  /** Name of the `@db.rel.from` navigation on the principal table. */
  from?: string;
  /** The navigation that brought the group in, for messages. */
  origin: string;
}

/**
 * A navigation of a table that is a relation: over a foreign key (`to`, `from`), or without one
 * (`store`, `@db.rel.store`): the service correlates the rows when it expands the navigation.
 */
type Relation =
  | {
      kind: "to" | "from";
      group: FkGroup;
      /** The table the navigation leads to. */
      target: Table;
    }
  | { kind: "store"; target: Table };

interface Recorded {
  item: SkippedItem;
  /**
   * Declarations the item belongs to; none for an item of the service itself; `undefined` for an
   * operation the selection would have held, or a draft machinery set it names, which is always
   * listed.
   */
  owners: string[] | undefined;
}

/** A structural property or a parameter: what resolves to an Atscript type. */
type Typed = TypedElement & { dateOnly?: boolean };

/** An operation that passed the selection's rules, before overloads are compared. */
interface Candidate {
  op: OperationModel;
  /** The name the engine calls it by. */
  name: string;
  label: string;
  binding?: OperationBinding;
  /** A bound operation's type and the tables it is called on. */
  bound?: { node: TypeNode; tables: Table[] };
  params: PlanProp[];
  /** What the parameters declare and their properties do not express, by parameter name. */
  unapplied: (Unapplied & { parameter: string })[];
  result?: PlanType | null;
  /** Declarations the result names, which join the selection. */
  resultRefs: string[];
}

const DATE_PATTERN = "^\\d{4}-\\d{2}-\\d{2}$";

/** Numeric text (NUMC): digits, or empty, which services send for an unfilled one. */
const DIGITS_PATTERN = "^\\d*$";

function timePattern(fraction: number): string {
  const digits = Math.min(Math.max(Math.trunc(fraction), 0), 12);
  return `^(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d${digits > 0 ? `(?:\\.\\d{1,${digits}})?` : ""}$`;
}

/**
 * The Atscript primitive of each Edm type that has one. A date-only `DateTime` (v2
 * `sap:display-format="Date"`) is a `string.date`. An `Edm.String` stays a `string` whatever it
 * holds: an email address (`Communication.IsEmailAddress`, v2 `sap:semantics="email"`) gets no
 * `string.email`, whose pattern would refuse the `""` a service sends for an unfilled one.
 */
const PRIMITIVES = new Map<EdmPrimitive, PlanPrimitive>([
  ["String", "string"],
  ["Binary", "string"],
  ["Time", "string"],
  ["TimeOfDay", "string"],
  ["Duration", "string"],
  ["Boolean", "boolean"],
  ["Byte", "number.int.uint8"],
  ["SByte", "number.int.int8"],
  ["Int16", "number.int.int16"],
  ["Int32", "number.int.int32"],
  ["Int64", "long"],
  ["Decimal", "decimal"],
  ["Double", "number.double"],
  ["Single", "number.single"],
  ["Guid", "string.uuid"],
  ["DateTime", "number.timestamp"],
  ["DateTimeOffset", "string.isoDate"],
  ["Date", "string.date"],
]);

/** The Edm number types: what an SAP service stores 0 for when a create leaves it out. */
const NUMBER_EDM: ReadonlySet<EdmPrimitive> = new Set<EdmPrimitive>([
  "Byte",
  "SByte",
  "Int16",
  "Int32",
  "Int64",
  "Decimal",
  "Double",
  "Single",
]);

/** The key an entity type declares itself. */
function ownKey(node: TypeNode): string[] {
  return node.kind === "entity" ? (node.model as EntityTypeModel).key : [];
}

/** Property `name` the type declares; `undefined` for one its interface leaves out. */
function ownProp(node: TypeNode, name: string): PropertyModel | undefined {
  if (isInheritedName(name)) return undefined;
  return Object.hasOwn(node.model.properties, name) ? node.model.properties[name] : undefined;
}

function clean(text: string | undefined): string {
  return text === undefined ? "" : printableText(text);
}

/** A primitive value that is text in Atscript: what `@meta.required` refuses empty. */
function isText(scalar: Element["scalar"]): boolean {
  return scalar !== undefined && PLAN_PRIMITIVES[scalar.primitive].designType === "string";
}

function listName(list: ValueListModel): string {
  return list.qualifier ? `value list "${list.qualifier}"` : "value list";
}

/** Adds the declarations a type expression names. */
function collectTypeRefs(type: PlanType, into: Set<string>): void {
  if (type.kind === "ref") into.add(type.name);
  else if (type.kind === "array") collectTypeRefs(type.of, into);
}

/** Adds the declarations the `ref` arguments of annotations (and their filters' hosts) name. */
function collectRefArgs(annotations: PlanAnnotation[], into: Set<string>): void {
  for (const { args } of annotations) {
    for (const arg of args) {
      if (arg.type === "ref") into.add(arg.value);
      else if (arg.type === "query") {
        for (const condition of arg.value) if ("host" in condition) into.add(condition.host.type);
      }
    }
  }
}

/** A scalar property usable in a value help: its design type. */
type Design = PlanPrimitiveDef["designType"];

/**
 * What a code is bound to (value help or foreign key): the entity set it is picked from, its type,
 * and its field.
 */
interface Binding {
  table: Table;
  type: TypeNode;
  field: string;
}

/**
 * What the value help of a property writes besides the property itself; bound to the type it
 * lists, and the field of it the pick commits.
 */
interface ValueHelp extends Binding {
  annotations: PlanAnnotation[];
  /** Its fills: the property each writes, and the list property it is written from. */
  fills: Map<string, string>;
}

/** How atscript-ui shows a code with its text; `undefined` is its default, `textKey`. */
type Arrangement = "keyText" | "text" | undefined;

/**
 * `UI.TextArrangement` → the arrangement of `@ui.valueLabel`, `@ui.dict.label` and
 * `@ui.valueHelp.label`. `TextFirst` is their default (`textKey`), left out; `TextSeparate` gets
 * no `@ui.valueLabel`.
 */
const ARRANGEMENTS: Partial<Record<TextArrangement, Arrangement>> = {
  TextLast: "keyText",
  TextOnly: "text",
};

/** The field a dictionary's codes show their text from (`@ui.dict.label`), and how. */
interface DictLabel {
  field: string;
  arrangement: Arrangement;
}

/**
 * The text of a code through its to-one navigation, bound to the navigation's target: the
 * target's `field`, as its dictionary label or as the binding's (`@ui.valueHelp.label`).
 */
interface NavigationText extends DictLabel {
  /** The type of the code. */
  node: TypeNode;
  /** The annotations of the code. */
  annotations: PlanAnnotation[];
  target: TypeNode;
  /**
   * Set when the code is a key of its type: it takes no `@ui.valueHelp.label`, which passes to
   * every foreign key that references it. The code and the text, for the trailer.
   */
  key?: { code: string; path: string };
}

function arrangementOf(arrangement: TextArrangement | undefined): Arrangement {
  return arrangement && ARRANGEMENTS[arrangement];
}

/**
 * The literal a `ValueListParameterConstant` filters by, typed like the list property: text as
 * it is (when it can be written in a filter), a number or a boolean when it reads as one.
 */
function constantOf(
  constant: string | undefined,
  design: Design,
): string | number | boolean | undefined {
  if (constant === undefined) return undefined;
  switch (design) {
    case "number": {
      const number = Number(constant);
      return constant.trim() !== "" && Number.isFinite(number) ? number : undefined;
    }
    case "boolean":
      return constant === "true" ? true : constant === "false" ? false : undefined;
    default:
      return isPrintableText(constant) && !constant.includes("`") ? constant : undefined;
  }
}

/**
 * The annotations the Edm type and facets of a primitive value give it, each with what it says
 * (for the report of what a collection's items cannot carry). `checked`: the value constraints
 * (`@expect.*`) too.
 */
function scalarFacts(
  scalar: NonNullable<Element["scalar"]>,
  checked: boolean,
): { name: string; annotation: PlanAnnotation }[] {
  const { edm, facets } = scalar;
  const facts: { name: string; annotation: PlanAnnotation }[] = [];
  const fact = (applies: boolean, name: string, annotation: () => PlanAnnotation) => {
    if (applies) facts.push({ name, annotation: annotation() });
  };
  fact(checked && edm === "String" && (facets.maxLength ?? 0) > 0, "maximum length", () =>
    annotate("expect.maxLength", facets.maxLength),
  );
  fact(checked && edm === "Date", "date format", () =>
    annotate("expect.pattern", DATE_PATTERN, "", "Invalid date (expected YYYY-MM-DD)."),
  );
  fact(checked && (edm === "Time" || edm === "TimeOfDay"), "time format", () =>
    annotate(
      "expect.pattern",
      timePattern(edm === "TimeOfDay" ? (facets.precision ?? 0) : 0),
      "",
      "Invalid time (expected HH:MM:SS).",
    ),
  );
  fact(checked && edm === "Duration", "duration format", () =>
    annotate(
      "expect.pattern",
      DURATION.source,
      "",
      "Invalid duration (expected ISO 8601, like P1DT2H30M).",
    ),
  );
  const scale = facets.scale ?? 0;
  fact(
    edm === "Decimal" && facets.precision !== undefined && typeof scale === "number",
    "precision",
    () => annotate("db.column.precision", facets.precision, scale as number),
  );
  return facts;
}

/** Something of the service model a declaration does not express, and why. */
type Unapplied = Pick<SkippedItem, "what" | "why">;

/** The `@expect` key of an inclusive and of an exclusive bound, by side. */
const BOUND_KEYS = {
  minimum: ["expect.min", "expect.exclusiveMin"],
  maximum: ["expect.max", "expect.exclusiveMax"],
} as const;

/**
 * What the `Validation.Minimum` / `Validation.Maximum` of a value give it: `@expect.min` /
 * `@expect.max` on a number (`@expect.exclusiveMin` / `.exclusiveMax` for an exclusive bound),
 * each with what it says; and the bounds that cannot be annotated, of any other value (an enum or
 * a structured one has no `scalar`). An inclusive bound that is no narrower than the range the
 * primitive checks by itself (`number.int.uint8`, …) is left out: on the property it would
 * replace that range.
 */
function boundFacts(
  scalar: Element["scalar"],
  bounds: { minimum?: ValueBound; maximum?: ValueBound },
): { facts: { name: string; annotation: PlanAnnotation }[]; unapplied: Unapplied[] } {
  const facts: { name: string; annotation: PlanAnnotation }[] = [];
  const unapplied: Unapplied[] = [];
  const primitive = scalar && PLAN_PRIMITIVES[scalar.primitive];
  const design = primitive?.designType;
  for (const side of ["minimum", "maximum"] as const) {
    const bound = bounds[side];
    if (!bound) continue;
    const name = `${bound.exclusive ? "exclusive " : ""}${side} ${bound.value}`;
    if (!primitive || design !== "number") {
      const why =
        design === "decimal" || design === "long"
          ? `@expect.min and @expect.max check numbers, and a ${design} is text in Atscript`
          : "@expect.min and @expect.max check numbers only";
      unapplied.push({ what: name, why });
      continue;
    }
    if (typeof bound.value !== "number") {
      unapplied.push({ what: name, why: "the bound is not a JS number" });
      continue;
    }
    const min = side === "minimum";
    const key = BOUND_KEYS[side][bound.exclusive ? 1 : 0];
    const own = primitive.annotations.find((a) => a.key === key)?.args[0]?.value;
    if (typeof own === "number" && (min ? bound.value <= own : bound.value >= own)) continue;
    facts.push({ name, annotation: annotate(key, bound.value) });
  }
  return { facts, unapplied };
}

class Planner {
  private readonly registry = new NameRegistry();
  /** Entity and complex types by qualified name. */
  private readonly types = new Map<string, TypeNode>();
  /** The types some other type extends. */
  private readonly extended = new Set<TypeNode>();
  /** Enumeration aliases by qualified name. */
  private readonly enums = new Map<string, PlanAlias>();
  /** The `@db.table` interfaces by entity set name, in the order of their entity types. */
  private readonly tables = new Map<string, Table>();
  private readonly elements = new Map<Typed, Element | string>();
  private readonly groups: FkGroup[] = [];
  /** The group each foreign key property belongs to, per type declaring the property. */
  private readonly fkProps = new Map<TypeNode, Map<string, FkGroup>>();
  /** The navigations expressed as relations, per table interface name. */
  private readonly relations = new Map<string, Map<string, Relation>>();
  /**
   * The entity types of the value-help services, in model order, and their tables by service
   * key and entity set name. Kept apart from the service's own: an interface is emitted only for
   * a table a value help binds (`bound`).
   */
  private readonly valueHelpTypes: TypeNode[] = [];
  private readonly valueHelpTables = new Map<string, Map<string, Table>>();
  private readonly bound = new Set<Table>();
  /** The dictionary label of each type that has one (`@ui.dict.label`). */
  private readonly dictLabels = new Map<TypeNode, DictLabel>();
  /** The texts of codes through a navigation, labelled once the declarations are selected. */
  private readonly navigationTexts: NavigationText[] = [];
  private readonly recorded: Recorded[] = [];
  /** Every declaration planned, by name, and those the selection emits. */
  private readonly declarations = new Map<string, PlanAlias | PlanInterface>();
  private readonly included = new Set<string>();

  constructor(
    private readonly model: ServiceModel,
    private readonly options: PlanOptions,
  ) {}

  plan(): ServicePlan {
    this.declareTypes();
    this.planRelations();

    const aliases = [...this.enums.values()];
    const interfaces: PlanInterface[] = [];
    for (const node of this.types.values()) {
      if (node.kind === "complex") interfaces.push(this.planInterface(node));
    }
    for (const node of this.types.values()) {
      if (node.kind !== "entity") continue;
      interfaces.push(this.planInterface(node));
      if (!node.table) {
        for (const set of node.sets) interfaces.push(this.planSetInterface(node, set));
      }
    }
    // The tables of value-help services that a value help above binds, and nothing else of them.
    for (const node of this.valueHelpTypes) {
      const sets = node.sets.filter((set) => this.bound.has(this.tableOf(node, set.name)!));
      if (sets.length === 0) continue;
      interfaces.push(this.planInterface(node));
      if (!node.table) for (const set of sets) interfaces.push(this.planSetInterface(node, set));
    }
    for (const singleton of Object.values(this.model.singletons)) {
      this.skip("singleton", singleton.name, "singleton", "singletons are not emitted yet", []);
    }

    this.select(aliases, interfaces);
    this.labelNavigationTexts(interfaces);
    const operations = this.planOperations(interfaces);
    const { included } = this;
    const order = new Map<string, number>();
    for (const [i, declaration] of [...aliases, ...interfaces].entries()) {
      order.set(declaration.name, i);
    }
    // An item goes with its first declaration; one of none, after them all.
    const rank = (r: Recorded) =>
      Math.min(order.size, ...(r.owners ?? []).map((o) => order.get(o) ?? order.size));
    const skipped = this.recorded
      .filter((r) =>
        r.owners === undefined
          ? true
          : r.owners.length === 0
            ? !this.options.entitySets
            : r.owners.some((o) => included.has(o)),
      )
      .map((r) => ({ item: r.item, rank: rank(r) }))
      .toSorted((a, b) => a.rank - b.rank)
      .map(({ item }) => item);

    return {
      service: printableText(this.options.service),
      version: this.model.version,
      aliases: aliases.filter((a) => included.has(a.name)),
      interfaces: interfaces.filter((i) => included.has(i.name)),
      operations,
      skipped,
    };
  }

  // -------------------------------------------------------------------------------------------
  // Declarations

  private declareTypes(): void {
    const entityTypes = Object.values(this.model.entityTypes);
    const complexTypes = Object.values(this.model.complexTypes);
    const enumTypes = Object.values(this.model.enumTypes);
    const names = nameTypes(
      [...entityTypes, ...complexTypes, ...enumTypes],
      this.registry,
      this.model.declarations?.names,
    );

    const setsByType = new Map<string, EntitySetModel[]>();
    for (const set of Object.values(this.model.entitySets)) {
      const sets = setsByType.get(set.entityType) ?? [];
      sets.push(set);
      setsByType.set(set.entityType, sets);
    }

    for (const model of complexTypes) {
      this.types.set(model.name, {
        kind: "complex",
        model,
        name: names.get(model.name)!,
        sets: [],
      });
    }
    for (const model of entityTypes) {
      const sets = setsByType.get(model.name) ?? [];
      this.types.set(model.name, {
        kind: "entity",
        model,
        name: names.get(model.name)!,
        sets,
        table: onlySet(this.model, model.name, sets),
      });
    }
    for (const node of this.types.values()) {
      if (!node.model.baseType) continue;
      const base = this.types.get(node.model.baseType);
      // Circular when the node is the base itself or one of its ancestors.
      if (base && base.kind === node.kind && ![base, ...this.ancestors(base)].includes(node)) {
        node.base = base;
        this.extended.add(base);
      } else {
        this.skip(
          "type",
          node.model.name,
          `base type ${node.model.baseType}`,
          "the base type is not declared in this service (or the inheritance is circular)",
          [node.name],
        );
      }
    }
    for (const node of this.types.values()) this.withoutUnkeyed(node);
    for (const node of this.types.values()) {
      for (const set of node.sets) {
        const name = node.table ? node.name : this.claimSet(this.model, set);
        this.tables.set(set.name, { set, type: node, name });
      }
    }
    for (const set of Object.values(this.model.entitySets)) {
      if (!this.types.has(set.entityType)) {
        this.skip(
          "type",
          set.name,
          "entity set",
          `its entity type ${set.entityType} is not declared in this service`,
          [],
        );
      }
    }

    for (const model of enumTypes) {
      const name = names.get(model.name)!;
      const literals = model.members.map((m) => m.name);
      const usable =
        !model.isFlags && literals.length > 0 && literals.every((l) => printableText(l) === l);
      if (!usable) {
        this.skip(
          "type",
          model.name,
          "enumeration members",
          model.isFlags
            ? "a flags enumeration combines members in one value, which a union of literals cannot hold; emitted as string"
            : "the enumeration has no members that can be written as literals; emitted as string",
          [name],
        );
      }
      this.enums.set(model.name, {
        name,
        annotations: usable
          ? model.members.flatMap((m) => {
              const label = clean(m.label);
              return label ? [annotate("ui.literalLabel", m.name, label)] : [];
            })
          : [],
        type: usable ? { kind: "union", literals } : { kind: "primitive", name: "string" },
        source: { kind: "enumType", name: model.name },
      });
    }

    for (const [key, service] of Object.entries(this.model.valueHelpServices ?? {})) {
      this.declareValueHelpService(key, service.model);
    }
  }

  /**
   * The entity types and tables of a value-help service, named after the service's own types.
   * Their properties are planned like any (labels, lengths, texts); the types they use must be
   * primitive: complex and enumeration types, base types and navigations of a value-help
   * service are not followed.
   */
  private declareValueHelpService(key: string, model: ServiceModel): void {
    const types = Object.values(model.entityTypes);
    const names = nameTypes(types, this.registry, model.declarations?.names);
    const tables = new Map<string, Table>();
    for (const type of types) {
      const sets = Object.values(model.entitySets).filter((set) => set.entityType === type.name);
      const node: TypeNode = {
        kind: "entity",
        model: type,
        name: names.get(type.name)!,
        sets,
        table: onlySet(model, type.name, sets),
        valueHelpService: key,
      };
      this.valueHelpTypes.push(node);
      for (const set of sets) {
        const name = node.table ? node.name : this.claimSet(model, set);
        tables.set(set.name, { set, type: node, name });
      }
    }
    this.valueHelpTables.set(key, tables);
  }

  /**
   * Takes the entity sets off a type with a key property its interface cannot declare: a table
   * needs its whole key. The type stays as a plain interface.
   */
  private withoutUnkeyed(node: TypeNode): void {
    const member = this.wireKeyOf(node).find(isInheritedName);
    if (member === undefined) return;
    for (const { name } of node.sets) {
      const owners = this.options.entitySets?.includes(name) ? undefined : [];
      this.skip("type", name, "entity set", `its key property "${member}": ${INHERITED}`, owners);
    }
    node.sets = [];
    node.table = undefined;
  }

  /** The name of the interface an entity set of `model` has beside its type's. */
  private claimSet(model: ServiceModel, set: EntitySetModel): string {
    const known = own(model.declarations?.names, set.name);
    return this.registry.claim(...(known === undefined ? [set.name, `${set.name}Set`] : [known]));
  }

  /** The table of entity set `set` of the service `node` belongs to. */
  private tableOf(node: TypeNode, set: string): Table | undefined {
    return node.valueHelpService === undefined
      ? this.tables.get(set)
      : this.valueHelpTables.get(node.valueHelpService)?.get(set);
  }

  private planInterface(node: TypeNode): PlanInterface {
    const annotations: PlanAnnotation[] = [];
    if (node.table) {
      annotations.push(...this.tableAnnotations(node, node.table));
    } else {
      this.pushText(annotations, "meta.label", clean(node.model.label));
    }
    if (node.kind === "entity" && (node.model as EntityTypeModel).hasStream) {
      this.skip(
        "type",
        node.model.name,
        "media stream",
        "media entities are emitted as plain entities; the stream is not exposed yet",
        [node.name],
      );
    }

    const props: PlanProp[] = [];
    for (const prop of Object.values(node.model.properties)) {
      // The draft machinery of a draft-enabled type (`IsActiveEntity`, …) is no field of the app's.
      if (isDraftMember(this.model, node.model.name, prop.name)) continue;
      const planned = this.planProp(node, prop);
      if (planned) props.push(planned);
    }
    const table = node.table && this.tableOf(node, node.table.name);
    if (table) props.push(...this.versionToken(table), ...this.planNavigations(table));
    if (node.valueHelpService !== undefined) {
      if (node.model.baseType) {
        this.skip("type", node.model.name, `base type ${node.model.baseType}`, VH_ONLY, [
          node.name,
        ]);
      }
      for (const nav of Object.values(node.model.navigations)) {
        this.skip("navigation", `${node.model.name}/${nav.name}`, "navigation", VH_ONLY, [
          node.name,
        ]);
      }
    }
    return {
      name: node.name,
      ...(node.base ? { extends: node.base.name } : {}),
      annotations,
      props,
      source: this.sourceOf(node, {
        kind: node.kind === "entity" ? "entityType" : "complexType",
        name: node.model.name,
      }),
    };
  }

  /** The `@db.table` interface of one entity set of a type served by several sets. */
  private planSetInterface(node: TypeNode, set: EntitySetModel): PlanInterface {
    const table = this.tableOf(node, set.name)!;
    return {
      name: table.name,
      extends: node.name,
      annotations: this.tableAnnotations(node, set),
      // Its structural properties are the type's; the token and navigations are per table.
      props: [...this.versionToken(table), ...this.planNavigations(table)],
      source: this.sourceOf(node, { kind: "entitySet", name: set.name }),
    };
  }

  /** The source of a declaration, with the value-help service of a type of one. */
  private sourceOf(node: TypeNode, source: PlanSource): PlanSource {
    return node.valueHelpService === undefined
      ? source
      : { ...source, valueHelpService: node.valueHelpService };
  }

  /**
   * The version token of a table whose entity set declares optimistic concurrency: a property
   * {@link VERSION_TOKEN} the service model does not have, holding the entity's ETag. The hosts
   * fill it from the ETag of each entity read and send it back as `If-Match`; it is never sent as
   * a property. None when a base type's table carries it already, and none, reported, when the
   * entity type has a property of that name (the set's writes stay last-write-wins).
   */
  private versionToken(table: Table): PlanProp[] {
    const { set, type: node } = table;
    if (set.capabilities.optimisticConcurrency === undefined) return [];
    const inherited = this.ancestors(node).some(
      (base) => base.table?.capabilities.optimisticConcurrency !== undefined,
    );
    if (inherited) return [];
    if (this.inheritedProp(node, VERSION_TOKEN)) {
      this.skip(
        "property",
        set.name,
        `version token ${VERSION_TOKEN}`,
        `the entity type has a property named ${VERSION_TOKEN}; writes to the set are last-write-wins`,
        [table.name],
      );
      return [];
    }
    return [
      {
        name: VERSION_TOKEN,
        optional: false,
        type: { kind: "primitive", name: "string" },
        annotations: [annotate("db.column.version"), annotate("db.column.version.token")],
      },
    ];
  }

  private tableAnnotations(node: TypeNode, set: EntitySetModel): PlanAnnotation[] {
    const annotations = [
      annotate("db.table", set.name),
      annotate("db.space", printableText(this.options.service)),
    ];
    if (node.valueHelpService !== undefined) {
      annotations.push(annotate("odata.valueHelpService", node.valueHelpService));
    }
    const typeLabel = clean(node.model.label);
    const setLabel = clean(set.label);
    this.pushText(
      annotations,
      "meta.label",
      node.table ? typeLabel || setLabel : setLabel || typeLabel,
    );
    return annotations;
  }

  /** Adds a text annotation unless the (printable) text is empty. */
  private pushText(
    annotations: PlanAnnotation[],
    key: "meta.label" | "meta.description",
    text: string,
  ): void {
    if (text) annotations.push(annotate(key, text));
  }

  // -------------------------------------------------------------------------------------------
  // Types

  private ancestors(node: TypeNode): TypeNode[] {
    const out: TypeNode[] = [];
    for (let base = node.base; base && !out.includes(base); base = base.base) out.push(base);
    return out;
  }

  /** Property `name` of `node`, declared by the node itself or an ancestor. */
  private inheritedProp(node: TypeNode, name: string): PropertyModel | undefined {
    for (const type of [node, ...this.ancestors(node)]) {
      const prop = ownProp(type, name);
      if (prop) return prop;
    }
    return undefined;
  }

  /** The text property of `name` of the type (`Common.Text`, `sap:text`), when it is a plain name. */
  private textOf(node: TypeNode, name: string): string | undefined {
    const path = this.inheritedProp(node, name)?.text?.path;
    return path !== undefined && path !== name && isIdentifier(path) ? path : undefined;
  }

  /** The key of an entity type: its own, or the nearest ancestor's (with its draft parts). */
  private wireKeyOf(node: TypeNode): string[] {
    return [node, ...this.ancestors(node)].map(ownKey).find((key) => key.length > 0) ?? [];
  }

  /** The key an app knows of an entity type: a draft-enabled type's without its draft parts. */
  private keyOf(node: TypeNode): string[] {
    return appKeyNames(this.model, node.model.name, this.wireKeyOf(node));
  }

  /** Resolves a structural property or a parameter to an Atscript type, or says why it has none. */
  private element(prop: Typed): Element | string {
    let cached = this.elements.get(prop);
    if (cached === undefined) {
      cached = this.resolveElement(prop);
      this.elements.set(prop, cached);
    }
    return cached;
  }

  private resolveElement(prop: Typed): Element | string {
    const { type } = prop;
    switch (type.kind) {
      case "primitive":
        return this.scalarElement(type.name, prop);
      case "typeDefinition": {
        const definition = this.model.typeDefinitions[type.name];
        if (!definition) return `type definition ${type.name} is not declared in this service`;
        const facets: TypeFacets = { ...definition };
        for (const facet of ["maxLength", "precision", "scale", "unicode", "srid"] as const) {
          if (prop[facet] !== undefined) Object.assign(facets, { [facet]: prop[facet] });
        }
        return this.scalarElement(definition.underlyingType, prop, facets);
      }
      case "enum": {
        const alias = this.enums.get(type.name);
        return alias
          ? { type: { kind: "ref", name: alias.name } }
          : `enumeration type ${type.name} is not declared in this service`;
      }
      case "complex": {
        const complex = this.types.get(type.name);
        return complex?.kind === "complex"
          ? { type: { kind: "ref", name: complex.name }, complex }
          : `complex type ${type.name} is not declared in this service`;
      }
      default:
        return "a structural property cannot hold an entity; only navigation properties can";
    }
  }

  private scalarElement(
    edm: EdmPrimitive,
    prop: Typed,
    facets: TypeFacets = prop,
  ): Element | string {
    const primitive = edm === "DateTime" && prop.dateOnly ? "string.date" : PRIMITIVES.get(edm);
    if (!primitive) return `Edm.${edm} has no Atscript type`;
    return { type: { kind: "primitive", name: primitive }, scalar: { edm, primitive, facets } };
  }

  /** A property usable as a plain text sibling: a single `Edm.String`. */
  private isStringProp(prop: PropertyModel | undefined): boolean {
    if (!prop || prop.collection) return false;
    const element = this.element(prop);
    return typeof element !== "string" && element.scalar?.edm === "String";
  }

  // -------------------------------------------------------------------------------------------
  // Properties

  private planProp(node: TypeNode, prop: PropertyModel): PlanProp | undefined {
    const where = `${node.model.name}/${prop.name}`;
    const skip = (kind: SkippedKind, what: string, why: string) =>
      this.skip(kind, where, what, why, [node.name]);

    const element = isInheritedName(prop.name) ? INHERITED : this.element(prop);
    if (typeof element === "string") {
      skip("property", "property", element);
      return undefined;
    }
    const { scalar } = element;
    const isKey = ownKey(node).includes(prop.name);
    const fk = this.fkProps.get(node)?.get(prop.name);
    const single = !prop.collection;
    const isString = scalar?.edm === "String";
    const annotations: PlanAnnotation[] = [];

    if (isKey) annotations.push(annotate("meta.id"));
    // The heading stands in for a missing label.
    const label = clean(prop.label) || clean(prop.heading);
    this.pushText(annotations, "meta.label", label);
    // SAP's quick info first, else a `Core.Description` (SAP CAP's doc comments).
    const description = clean(prop.quickInfo) || clean(prop.description);
    this.pushText(annotations, "meta.description", description);
    // A static field control (`Common.FieldControl`): `Mandatory` requires the value (the property
    // is not optional, and a text must not be empty), unless the service fills it (computed);
    // `Hidden` and `Inapplicable` hide it as `UI.Hidden` does. `ReadOnly` made it computed but on
    // a key (normalize). `Optional` is what a field is anyway. A dynamic one (a path, as every v2
    // `sap:field-control`) is UI state per entity: neither applied nor listed, as the layout
    // annotations.
    const control = prop.fieldControl?.static;
    // A key no create sets (a lone v2 `sap:creatable="false"`): the service assigns it, and no
    // update changes a key, so it is the service's as a computed key is.
    const computed = prop.computed || (isKey && prop.updateOnly);
    const required = control === "Mandatory" && !computed;
    if (computed) annotations.push(annotate("meta.readonly"));
    if (required && single && isText(scalar)) annotations.push(annotate("meta.required"));
    // The write lifecycle (atscript-db 0.1.213): a property a create sets and no update changes
    // (`Core.Immutable`, a lone v2 `sap:updatable="false"`) is `@db.writable.create`, one a create
    // never sets (a lone v2 `sap:creatable="false"`) `@db.writable.update`. Forms show it
    // read-only in the other mode; a Moost server's table drops (or refuses) it there. Neither on
    // a computed property (no write sets it) nor on a key (atscript-db refuses the flags there; no
    // update changes a key). A complex type's member sits inside the table's object, where
    // atscript-db takes neither: listed.
    const writable =
      computed || isKey
        ? undefined
        : prop.immutable
          ? "create"
          : prop.updateOnly
            ? "update"
            : undefined;
    if (writable && node.kind === "entity") annotations.push(annotate(`db.writable.${writable}`));
    else if (writable) {
      skip(
        "annotation",
        `${writable} only`,
        "the write lifecycle (@db.writable.*) applies to a top-level field of a table, not to a complex type's member",
      );
    }
    // The service's default (`DefaultValue`) starts a new entity's form. `@meta.default` holds its
    // text as Atscript reads it: a string field's as it is, any other's as JSON (`3`, `true`).
    // A v2 `DateTime` default is no epoch millisecond count, and a structured value or a
    // collection takes none.
    if (
      prop.defaultValue !== undefined &&
      single &&
      !element.complex &&
      scalar?.edm !== "DateTime"
    ) {
      if (isPrintableText(prop.defaultValue)) {
        annotations.push(annotate("meta.default", prop.defaultValue));
      } else {
        skip("annotation", "default value", "it cannot be written as an Atscript string literal");
      }
    }
    // A value the service fills in when a create leaves it out: atscript-db then neither demands
    // it (insert validation, forms) nor needs it from the caller. A computed scalar is the
    // store's (`@db.default.store`; the engine drops a value given for it, and the service's key
    // is the answer). A GUID with a computed default, which a client may set, gets
    // `@db.default.uuid`: a Moost server's table layer generates one and the engine sends it. A
    // computed complex value or collection gets neither: atscript-db fills only a scalar column.
    // A number of an entity type an SAP service (Gateway, RAP) declares `Nullable="false"` is the
    // store's too: SAP stores its initial value, 0, when a create leaves it out. There
    // `Nullable="false"` means never null on the wire, not must-enter (that is `Mandatory`). It
    // stays required in the type: a read always carries it. Not a key, a computed, a `Mandatory`
    // or a foreign key (0 references nothing), nor one an entity set of the type lists as required
    // on create (`InsertRestrictions/RequiredProperties`). An update-only one gets it too: SAP
    // stores 0 on create all the same, and a replace may leave it out, as any other.
    const sapInitial =
      this.model.vendor === "sap" &&
      node.kind === "entity" &&
      !prop.nullable &&
      !isKey &&
      !computed &&
      !required &&
      !fk &&
      !node.sets.some((set) => set.capabilities.requiredOnInsert?.includes(prop.name)) &&
      scalar !== undefined &&
      NUMBER_EDM.has(scalar.edm);
    if (single && !element.complex) {
      if (computed || sapInitial) annotations.push(annotate("db.default.store"));
      else if (prop.computedDefault && scalar?.edm === "Guid") {
        annotations.push(annotate("db.default.uuid"));
      }
    }

    let type = element.type;
    // What a single value is annotated with, a collection's items cannot carry.
    const itemFacts: string[] = [];
    const itemFact = (name: string, annotation: PlanAnnotation) => {
      if (single) annotations.push(annotation);
      else itemFacts.push(name);
    };

    // A value the service computes is its own: no value constraint (`@expect.*`) on it. A form
    // still validates a read-only field, and a pick may fill it with a longer text than the
    // service declares (the engine drops it from writes either way). The type stays.
    if (scalar) {
      for (const fact of scalarFacts(scalar, !computed)) itemFact(fact.name, fact.annotation);
    }
    if (!computed) {
      const bounds = boundFacts(scalar, prop);
      for (const fact of bounds.facts) itemFact(fact.name, fact.annotation);
      for (const { what, why } of bounds.unapplied) skip("annotation", what, why);
      if (prop.digitSequence && isString) {
        itemFact("digits only", annotate("expect.pattern", DIGITS_PATTERN, "", "Digits only."));
      }
    }
    // Upper case on a value that is no text says nothing about it (SAP writes the flag onto every
    // field of a domain without lower case, Booleans too): dropped.
    if (prop.upperCase && isString) itemFact("upper case", annotate("normalize.uppercase"));
    if (itemFacts.length > 0) {
      skip(
        "annotation",
        itemFacts.join(", "),
        "constraints on the items of a collection cannot be annotated on the property",
      );
    }

    if (prop.unit) {
      const problem = this.unitProblem(node, prop, element);
      if (problem) {
        skip("annotation", `${prop.unit.kind} reference to ${prop.unit.path}`, problem);
      } else {
        annotations.push(
          annotate(
            prop.unit.kind === "currency" ? "db.amount.currency.ref" : "db.unit.ref",
            prop.unit.path,
          ),
        );
      }
    }
    if (prop.hidden || control === "Hidden" || control === "Inapplicable") {
      annotations.push(annotate("ui.table.exclude"), annotate("ui.form.hidden"));
    }

    const valueHelp = this.planValueHelp(node, prop, element);
    if (valueHelp) annotations.push(...valueHelp.annotations);
    // The principal's key field the foreign key holds in this property.
    const ref = fk?.pairs.find((p) => p.prop === prop.name)!.ref;
    // What the code is bound to: its value help, else its foreign key (as atscript-ui takes it).
    const binding =
      valueHelp ?? (fk && { table: fk.principal, type: fk.principal.type, field: ref! });
    // The form's input only: a table keeps its text column, sized by the maximum length. A bound
    // code keeps its picker or dropdown, which the form type would replace.
    if (prop.multiLineText && single && isString && !binding) {
      annotations.push(annotate("ui.form.type", "textarea"));
    }
    const valueLabel = this.planValueLabel(
      node,
      prop,
      computed,
      element,
      binding,
      annotations,
      valueHelp,
    );
    if (valueLabel) annotations.push(valueLabel);
    const keyText = this.keyTextOf(node, prop);
    if (keyText) {
      // Shown as the key is shown: its text's arrangement.
      const label = { field: prop.name, arrangement: arrangementOf(keyText.arrangement) };
      this.dictLabels.set(node, label);
      annotations.push(annotate("ui.dict.label", label.arrangement));
    }

    if (fk) {
      type = { kind: "ref", name: fk.principal.name, path: [ref!] };
      annotations.push(annotate("db.rel.FK", fk.alias));
    }

    // A computed collection or complex value, which no store default fills (RAP's
    // `SAP__Messages`): an insert leaves it out, so it is optional.
    const unfilled = computed && (!single || !!element.complex);
    return {
      name: prop.name,
      optional: (prop.nullable || unfilled) && !isKey && !required,
      type: single ? type : { kind: "array", of: type },
      annotations,
    };
  }

  /** Why the unit or currency reference of `prop` cannot be annotated, if it cannot. */
  private unitProblem(node: TypeNode, prop: PropertyModel, element: Element): string | undefined {
    const unit = prop.unit!;
    const annotation = unit.kind === "currency" ? "@db.amount.currency.ref" : "@db.unit.ref";
    if (prop.collection) return `${annotation} applies to a single value, not to a collection`;
    const design = element.scalar && PLAN_PRIMITIVES[element.scalar.primitive].designType;
    if (
      unit.kind === "currency"
        ? design !== "decimal"
        : design !== "decimal" && design !== "long" && design !== "number"
    ) {
      return `${annotation} needs a ${unit.kind === "currency" ? "decimal" : "decimal, long or number"} property`;
    }
    if (!this.isStringProp(this.inheritedProp(node, unit.path))) {
      return `${annotation} needs a text property of the same type; "${unit.path}" is not one`;
    }
    return undefined;
  }

  // -------------------------------------------------------------------------------------------
  // Value lists

  /**
   * The value help of a property, from its first value list (the unqualified one, else the first
   * qualified one): `@ui.valueHelp` on the list's entity set with the field its Out or InOut
   * parameter for the property returns, the filter its In, InOut and Constant parameters make,
   * `@ui.valueHelp.fill` for each Out or InOut parameter of another property (and of the code's
   * text from the committed field's own text, when the list names it), `@ui.valueHelp.column`
   * for the properties the list names, and `@ui.type 'select'` for fixed values. A parameter that cannot be expressed is left out and reported; a list that cannot be
   * bound yields nothing.
   */
  private planValueHelp(
    node: TypeNode,
    prop: PropertyModel,
    element: Element,
  ): ValueHelp | undefined {
    const where = `${node.model.name}/${prop.name}`;
    const skip = (what: string, why: string) =>
      this.skip("valueList", where, what, why, [node.name]);

    if (node.valueHelpService !== undefined) {
      if (prop.valueLists.length > 0 || prop.valueListReferences?.length) {
        skip("value list", VH_ONLY);
      }
      return undefined;
    }
    // Of the references, the first is read (`mergeValueHelps`); none when the property has a
    // value list in the service's own document.
    const references = prop.valueListReferences ?? [];
    const read = prop.valueLists.length === 0 || prop.valueLists[0].service !== undefined;
    if (prop.valueLists.length === 0 && references.length > 0) {
      skip(
        "value list",
        prop.valueListReferenceProblem ??
          `its mapping is in the value-help document ${references[0]}, which was not read`,
      );
    } else if (prop.valueLists.length === 0 && prop.valueListExternal) {
      skip("value list", "its mapping is in a separate annotation document");
    }
    for (const reference of references.slice(read ? 1 : 0)) {
      skip(
        `value list reference ${reference}`,
        read
          ? "only the first value-help document of a property is read"
          : "the property's value list in the service's own document is used",
      );
    }
    if (prop.valueLists.length === 0) return undefined;
    for (const extra of prop.valueLists.slice(1)) {
      skip(listName(extra), "only the first value list of a property is bound");
    }
    const list = prop.valueLists[0];
    const name = listName(list);
    const target = this.valueListTarget(prop, element, list);
    if (typeof target === "string") {
      skip(name, target);
      return undefined;
    }
    const { type } = target;
    const own = list.parameters.find(
      (p) => (p.kind === "Out" || p.kind === "InOut") && p.localProperty === prop.name,
    );
    if (!own) {
      skip(name, "no Out or InOut parameter returns this property's value");
      return undefined;
    }
    const field = own.valueListProperty;
    const design = PLAN_PRIMITIVES[element.scalar!.primitive].designType;
    const fieldDesign = this.dictionaryField(type, field);
    if (fieldDesign === undefined) {
      skip(name, `"${field}" is not a primitive property of ${type.model.name}`);
      return undefined;
    }
    if (fieldDesign !== design) {
      skip(name, `"${field}" of ${type.model.name} is a ${fieldDesign}, this property a ${design}`);
      return undefined;
    }

    // Each parameter is the target property's condition, fill or column, or it is dropped.
    const conditions: PlanCondition[] = [];
    const fills = new Map<string, string>();
    const columns: string[] = [];
    const dropped = (parameter: ValueListParameter, why: string) =>
      skip(`${name} ${parameter.kind} parameter ${parameter.valueListProperty}`, why);
    for (const parameter of list.parameters) {
      const listed = parameter.valueListProperty;
      const listedDesign = this.dictionaryField(type, listed);
      if (listedDesign === undefined) {
        dropped(parameter, `"${listed}" is not a primitive property of ${type.model.name}`);
        continue;
      }
      if (parameter.kind === "Constant") {
        const value = constantOf(parameter.constant, listedDesign);
        if (value === undefined) {
          dropped(parameter, `the constant cannot be written as a ${listedDesign} literal`);
        } else {
          conditions.push({ field: listed, value });
        }
        continue;
      }
      if (!columns.includes(listed)) columns.push(listed);
      if (parameter === own || parameter.kind === "DisplayOnly") continue;
      const local = parameter.localProperty ?? "";
      const problem = this.hostFieldProblem(node, prop, local, listedDesign);
      if (problem) {
        dropped(parameter, problem);
        continue;
      }
      if (parameter.kind !== "Out") {
        conditions.push({ field: listed, host: { type: node.name, field: local } });
      }
      // A read-only (computed) sibling is written too: atscript-ui's pick fills a `@meta.readonly`
      // field, as the text next to a code.
      if (parameter.kind !== "In" && !fills.has(local)) fills.set(local, listed);
    }
    // The code's text is the picked row's text of its key: the committed field's own text
    // property (`Common.Text`, `sap:text`), when the list names it (mostly DisplayOnly) and returns
    // nothing into the code's text itself.
    const hostText = prop.text?.path;
    const targetText = this.textOf(type, field);
    if (
      hostText !== undefined &&
      targetText !== undefined &&
      !fills.has(hostText) &&
      list.parameters.some((p) => p.valueListProperty === targetText)
    ) {
      const textDesign = this.dictionaryField(type, targetText);
      if (textDesign && !this.hostFieldProblem(node, prop, hostText, textDesign)) {
        fills.set(hostText, targetText);
      }
    }

    // Values must not repeat: the field is the only key of the list, or every other key member is
    // pinned by a constant, or (in a picker, not a dropdown, which commits a value, not a row, and
    // shows no columns) pinned by a host field the pick writes back or shown as a column, which
    // tells the rows apart (atscript-ui's VH6).
    const pinned = (member: string, dropdown: boolean) =>
      conditions.some((c) => {
        if (c.field !== member) return false;
        if (!("host" in c)) return true;
        return !dropdown && fills.get(c.host.field) === member;
      }) ||
      (!dropdown && columns.includes(member));
    const unique = (dropdown: boolean) => {
      const key = this.keyOf(type);
      return key.includes(field) && key.every((k) => k === field || pinned(k, dropdown));
    };
    if (!unique(false)) {
      skip(
        name,
        `"${field}" is not the only key of ${type.model.name}, and the parameters neither pin nor list the rest of the key, so the same value would be listed more than once`,
      );
      return undefined;
    }
    let select = prop.valueListFixed === true;
    if (select && !unique(true)) {
      select = false;
      skip(
        `${name} as fixed values`,
        "a dropdown commits a value, not a row, and the rest of the key is pinned only through the host or told apart by columns; shown as a search picker",
      );
    }

    this.bound.add(target);
    const annotations: PlanAnnotation[] = [
      annotate("ui.valueHelp", target.name, field, conditions.length > 0 ? conditions : undefined),
      ...[...fills].map(([local, listed]) => annotate("ui.valueHelp.fill", local, listed)),
      // A list of the committed field alone is the dialog's default view.
      ...(columns.some((c) => c !== field)
        ? columns.map((c) => annotate("ui.valueHelp.column", c))
        : []),
    ];
    if (select) annotations.push(annotate("ui.type", "select"));
    return { annotations, fills, table: target, type, field };
  }

  /**
   * The table a value list is over: of this service, or of the value-help service the list came
   * from; or why it is not one of this plan.
   */
  private valueListTarget(
    prop: PropertyModel,
    element: Element,
    list: ValueListModel,
  ): Table | string {
    if (list.collectionRoot) return `its values are in another service (${list.collectionRoot})`;
    if (prop.collection || !element.scalar) return "only a single primitive value can be bound";
    if (list.service !== undefined) {
      const table = this.valueHelpTables.get(list.service)?.get(list.collectionPath);
      return (
        table ??
        `entity set "${list.collectionPath}" is not part of value-help service ${list.service}`
      );
    }
    return (
      this.tables.get(list.collectionPath) ??
      `entity set "${list.collectionPath}" is not part of this service`
    );
  }

  /**
   * The design type of a top-level single primitive property of a value list's entity type,
   * which a filter, a fill or a column can name; `undefined` for anything else.
   */
  private dictionaryField(type: TypeNode, name: string): Design | undefined {
    if (!isIdentifier(name)) return undefined;
    const prop = this.inheritedProp(type, name);
    const element = prop && !prop.collection ? this.element(prop) : undefined;
    if (!element || typeof element === "string" || !element.scalar) return undefined;
    return PLAN_PRIMITIVES[element.scalar.primitive].designType;
  }

  /**
   * Why `local` cannot be the host field of a value list parameter of `prop`: atscript-ui reads
   * and writes a single primitive sibling of the bound property, declared or inherited by the
   * interface declaring it, of the design type of the list property.
   */
  private hostFieldProblem(
    node: TypeNode,
    prop: PropertyModel,
    local: string,
    design: Design,
  ): string | undefined {
    if (local === prop.name) return "it names the bound property itself";
    if (!isIdentifier(local)) return `"${local}" is not a property next to this one`;
    const own = this.dictionaryField(node, local);
    if (own === undefined) return `"${local}" is not a single primitive property next to this one`;
    return own === design ? undefined : `"${local}" is a ${own}, the list property a ${design}`;
  }

  /**
   * The text of the only key property of entity type `node`, when `prop` is it (`Common.Text`,
   * `sap:text` naming a string sibling): what a value-help picker lists the type's rows by
   * (`@ui.dict.label`; without it atscript-ui takes the first string property that is not a key).
   * One per type: a composite key has no single text.
   */
  private keyTextOf(node: TypeNode, prop: PropertyModel): PropertyModel["text"] {
    const key = this.keyOf(node);
    if (key.length !== 1 || this.textOf(node, key[0]!) !== prop.name || !this.isStringProp(prop)) {
      return undefined;
    }
    return this.inheritedProp(node, key[0]!)!.text;
  }

  /**
   * `@ui.valueLabel` from the text property of a code (`Common.Text`, `sap:text`): a string
   * sibling, shown with the code as `UI.TextArrangement` says (`TextSeparate`: not at all). A
   * code with a value help or a foreign key gets it only when its value help fills the text, so a
   * pick never leaves a stale text next to the new code. A text through a navigation is the
   * dictionary's (`planNavigationText`).
   */
  private planValueLabel(
    node: TypeNode,
    prop: PropertyModel,
    computed: boolean,
    element: Element,
    binding: Binding | undefined,
    annotations: PlanAnnotation[],
    valueHelp: ValueHelp | undefined,
  ): PlanAnnotation | undefined {
    const text = prop.text;
    if (!text) return undefined;
    const skip = (why: string) =>
      this.skip("annotation", `${node.model.name}/${prop.name}`, `text ${text.path}`, why, [
        node.name,
      ]);
    if (text.arrangement === "TextSeparate") return undefined;
    if (prop.collection || !element.scalar) {
      skip("only a single primitive value is shown with its text");
      return undefined;
    }
    if (text.path.includes("/")) {
      const problem = this.planNavigationText(node, prop.name, binding, annotations, text);
      if (problem) skip(problem);
      return undefined;
    }
    const sibling = isIdentifier(text.path) ? this.inheritedProp(node, text.path) : undefined;
    if (text.path === prop.name || !this.isStringProp(sibling)) {
      skip("the text is not a text property next to this one");
      return undefined;
    }
    // A code the service computes (`@meta.readonly`, a key it assigns included) is in no form:
    // never picked, its text never goes stale.
    if (binding && !computed && !valueHelp?.fills.has(text.path)) {
      skip(
        "a pick of the value help does not fill the text, which would then go stale (the value list does not return it)",
      );
      return undefined;
    }
    return annotate("ui.valueLabel", text.path, arrangementOf(text.arrangement));
  }

  /**
   * A code's text through its to-one navigation (SAP CAP's `author_ID @Common.Text: author.name`,
   * v2 `sap:text="to_Author/Name"`): the text of the row the navigation leads to. When the code
   * is bound (foreign key or value help) to that type by its single key, the row is the code's
   * dictionary row, and the text its dictionary label: recorded for
   * {@link labelNavigationTexts}. Else why it is not shown.
   */
  private planNavigationText(
    node: TypeNode,
    code: string,
    binding: Binding | undefined,
    annotations: PlanAnnotation[],
    text: NonNullable<PropertyModel["text"]>,
  ): string | undefined {
    const [name, field, ...rest] = text.path.split("/");
    const nav = this.navigationOf(node, name!);
    if (!nav) return "the text is not a text property next to this one";
    if (rest.length > 0) {
      return "the text is read through more than one navigation; only the text of the code's own dictionary row is shown";
    }
    if (nav.collection) return `${nav.name} is a to-many navigation`;
    const target = this.types.get(nav.target);
    if (!binding) return "the code has no foreign key or value help to read the text through";
    if (binding.type !== target) {
      return `the code is bound to ${binding.type.model.name}, not to ${nav.target}, the target of ${nav.name}`;
    }
    // Another entity set of the type than the one the navigation leads to lists other rows.
    const navTable = this.navigationTable(node, nav, target);
    if (navTable && navTable !== binding.table) {
      return `the code is bound to ${binding.table.set.name}, not to ${navTable.set.name}, the entity set of ${nav.name}`;
    }
    const key = this.keyOf(target);
    if (key.length !== 1 || key[0] !== binding.field) {
      return `the code is not the single key of ${nav.target}, by which atscript-ui reads the text`;
    }
    if (nav.constraints.length > 0 && !nav.constraints.some((c) => c.property === code)) {
      return `the referential constraint of ${nav.name} does not name this property`;
    }
    if (!isIdentifier(field!) || !this.isStringProp(this.inheritedProp(target, field!))) {
      return `"${field}" is not a text property of ${nav.target}`;
    }
    this.navigationTexts.push({
      node,
      annotations,
      target,
      field: field!,
      arrangement: arrangementOf(text.arrangement),
      ...(this.keyOf(node).includes(code) && { key: { code, path: text.path } }),
    });
    return undefined;
  }

  /**
   * The entity set navigation `nav` of `node` leads to (`NavigationPropertyBinding`, a v2
   * association set, else the only set of the target type), when every table of `node` agrees on
   * it; `undefined` when it is not known.
   */
  private navigationTable(
    node: TypeNode,
    nav: NavigationModel,
    target: TypeNode,
  ): Table | undefined {
    const tables = this.tablesOf(node).map((table) => this.navigationTarget(table, nav, target));
    return tables.every((table) => table === tables[0]) ? tables[0] : undefined;
  }

  /** The navigation `name` of an entity type, declared by the type itself or an ancestor. */
  private navigationOf(node: TypeNode, name: string): NavigationModel | undefined {
    for (const type of [node, ...this.ancestors(node)]) {
      if (Object.hasOwn(type.model.navigations, name)) return type.model.navigations[name];
    }
    return undefined;
  }

  /**
   * Labels the texts of codes through a navigation, once every type's own dictionary label is
   * known (that of its key's text): the target type's text field becomes its `@ui.dict.label`
   * when it has none (and takes no part in OData inheritance, where the label would apply to
   * other types too); a binding whose text or arrangement differs from the target's label gets
   * `@ui.valueHelp.label`. In model order: the first text of a type labels it. Only the texts of
   * selected declarations count: a type outside the selection labels nothing in it.
   */
  private labelNavigationTexts(interfaces: PlanInterface[]): void {
    for (const text of this.navigationTexts) {
      const { node, target, field, arrangement } = text;
      if (!this.included.has(node.name)) continue;
      const label = [target, ...this.ancestors(target)]
        .map((type) => this.dictLabels.get(type))
        .find(Boolean);
      const planned = interfaces
        .find((i) => i.name === target.name)
        ?.props.find((p) => p.name === field);
      if (!label && planned && !this.inherits(target)) {
        planned.annotations.push(annotate("ui.dict.label", arrangement));
        this.dictLabels.set(target, { field, arrangement });
        continue;
      }
      if (label?.field === field && label.arrangement === arrangement) continue;
      if (text.key) {
        const { code, path } = text.key;
        this.skip(
          "annotation",
          `${node.model.name}/${code}`,
          `text ${path}`,
          "the code is a key of its type, and @ui.valueHelp.label on it would reach every foreign key that references it",
          [node.name],
        );
        continue;
      }
      // Without an arrangement the binding takes the dictionary's: name the default when it differs.
      const own = arrangement ?? (label?.arrangement ? "textKey" : undefined);
      text.annotations.push(annotate("ui.valueHelp.label", field, own));
    }
  }

  // -------------------------------------------------------------------------------------------
  // Navigations

  /** The `@db.table` interfaces of an entity type: its own, or one per entity set serving it. */
  private tablesOf(node: TypeNode): Table[] {
    return node.sets.map((set) => this.tables.get(set.name)!);
  }

  /** Whether the entity type takes part in OData type inheritance: it has a base or derived types. */
  private inherits(node: TypeNode): boolean {
    return node.base !== undefined || this.extended.has(node);
  }

  /**
   * Decides, for the whole model, which navigations are relations atscript-db accepts and which
   * foreign keys they need. Independent of the `entitySets` selection.
   */
  private planRelations(): void {
    for (const table of this.tables.values()) {
      for (const nav of Object.values(table.type.model.navigations)) {
        // `DraftAdministrativeData` and `SiblingEntity` of a draft-enabled type: draft machinery.
        if (isDraftMember(this.model, table.type.model.name, nav.name)) continue;
        const problem = isInheritedName(nav.name) ? INHERITED : this.planRelation(table, nav);
        if (!problem) continue;
        this.skip(
          "navigation",
          `${table.type.model.name}/${nav.name}`,
          table.type.table ? "navigation" : `navigation on ${table.set.name}`,
          problem,
          [table.name],
        );
      }
    }
    // The navigations of a type with no table.
    for (const node of this.types.values()) {
      if (node.sets.length > 0) continue;
      for (const nav of Object.values(node.model.navigations)) {
        this.skip(
          "navigation",
          `${node.model.name}/${nav.name}`,
          "navigation",
          `${node.kind === "entity" ? `${node.model.name} has no entity set` : "a complex type is not a table"}; @db.rel.* needs a @db.table interface on both ends`,
          [node.name],
        );
      }
    }

    // Foreign keys of one type that name the same table must be told apart by an alias; a
    // composite one always needs its alias.
    const aliases = new Map<TypeNode, NameRegistry>();
    for (const group of this.groups) {
      const related = this.groups.filter(
        (g) => g.principal === group.principal && g.holder === group.holder,
      );
      if (group.pairs.length === 1 && related.length === 1) continue;
      let registry = aliases.get(group.holder);
      if (!registry) aliases.set(group.holder, (registry = new NameRegistry()));
      const [to] = group.to.values();
      group.alias = registry.claim(to ?? group.from ?? group.pairs[0].prop);
    }
  }

  /**
   * The table a navigation of `table` leads to: the entity set the service binds it to, else the
   * only entity set of the target type.
   */
  private navigationTarget(
    table: Table,
    nav: NavigationModel,
    target: TypeNode,
  ): Table | undefined {
    const bound = table.set.navigationBindings[nav.name];
    const boundTable = bound === undefined ? undefined : this.tables.get(bound);
    if (boundTable?.type === target) return boundTable;
    return target.table && this.tables.get(target.table.name);
  }

  /**
   * The table the rows of `dependent` reference through the foreign key `pairs`, seen from the
   * dependent side: by its own to-one navigation over the same properties when it has one, else
   * by the one table whose to-many navigation `inverse` leads to it.
   */
  private principalOf(
    dependent: Table,
    pairs: { prop: string; ref: string }[],
    inverse: { owner: TypeNode; nav: NavigationModel; target: TypeNode },
  ): Table | undefined {
    for (const nav of Object.values(dependent.type.model.navigations)) {
      const target = this.types.get(nav.target);
      const same =
        nav.dependent === "local" &&
        nav.constraints.length === pairs.length &&
        nav.constraints.every((c) =>
          pairs.some((p) => p.prop === c.property && p.ref === c.referencedProperty),
        );
      const table = same && target ? this.navigationTarget(dependent, nav, target) : undefined;
      if (table) return table;
    }
    const sources = this.tablesOf(inverse.owner).filter(
      (table) => this.navigationTarget(table, inverse.nav, inverse.target) === dependent,
    );
    return sources.length === 1 ? sources[0] : undefined;
  }

  /**
   * Registers the relation `nav` is on `table`, or returns why it cannot be one. A navigation
   * between two tables is a relation over a foreign key when its referential constraint is one
   * atscript-db accepts, and a `@db.rel.store` relation otherwise (no constraint, one that is no
   * such foreign key, or a type in an OData inheritance hierarchy): the adapter and the browser
   * client read both through `$expand`.
   */
  private planRelation(table: Table, nav: NavigationModel): string | undefined {
    const tableOnly = "@db.rel.* needs a @db.table interface on both ends";
    const target = this.types.get(nav.target);
    if (!target || target.kind !== "entity") {
      return `target type ${nav.target} is not declared in this service`;
    }
    const targetTable = this.navigationTarget(table, nav, target);
    if (!targetTable) {
      return target.sets.length === 0
        ? `target ${target.model.name} has no entity set; ${tableOnly}`
        : `target ${target.model.name} is served by several entity sets, and ${table.set.name} binds the navigation to none of them`;
    }
    const keyed = this.planForeignKey(table, nav, target, targetTable);
    const relation: Relation =
      typeof keyed === "string" ? { kind: "store", target: targetTable } : keyed;
    const relations = this.relations.get(table.name) ?? new Map<string, Relation>();
    relations.set(nav.name, relation);
    this.relations.set(table.name, relations);
    return undefined;
  }

  /**
   * The relation over the foreign key the referential constraint of `nav` declares, its group
   * registered; or why the constraint is no foreign key atscript-db accepts.
   */
  private planForeignKey(
    table: Table,
    nav: NavigationModel,
    target: TypeNode,
    targetTable: Table,
  ): Relation | string {
    const inheriting = [table.type, target].find((node) => this.inherits(node));
    if (inheriting) {
      return `${inheriting.model.name} has an OData base type or derived types, and foreign keys of types in an inheritance hierarchy are not emitted`;
    }
    if (nav.constraints.length === 0 || !nav.dependent) {
      return "the service declares no referential constraint";
    }
    if (nav.dependent === "target" && !nav.collection) {
      return "a to-one navigation whose foreign key is on the target is a singular @db.rel.from, which needs a unique foreign key";
    }
    if (nav.dependent === "local" && nav.collection) {
      return "a to-many navigation cannot have its foreign key on this side";
    }

    const local = nav.dependent === "local";
    const dependent = local ? table : targetTable;
    const principal = local ? targetTable : table;
    const pairs = nav.constraints.map((c) =>
      local
        ? { prop: c.property, ref: c.referencedProperty }
        : { prop: c.referencedProperty, ref: c.property },
    );

    // A draft-enabled type is referenced by its app key: its draft parts are no fields.
    const key = appKeyNames(this.model, principal.type.model.name, ownKey(principal.type));
    const refs = pairs.map((p) => p.ref);
    if (key.length === 0) return `${principal.type.model.name} has no key`;
    if (
      new Set(refs).size !== refs.length ||
      refs.length !== key.length ||
      !key.every((k) => refs.includes(k))
    ) {
      return `the constraint references ${refs.join(", ")}, not exactly the key of ${principal.type.model.name} (${key.join(", ")}); a foreign key must cover the whole primary key`;
    }
    if (new Set(pairs.map((p) => p.prop)).size !== pairs.length) {
      return "the constraint uses one property for several key properties";
    }
    const holder = dependent.type;
    const missing = pairs.find((p) => !ownProp(holder, p.prop));
    if (missing) return `${holder.model.name} has no property "${missing.prop}"`;
    for (const { prop, ref } of pairs) {
      const problem = this.pairProblem(holder, prop, principal.type, ref);
      if (problem) return problem;
    }
    pairs.sort((a, b) => key.indexOf(a.ref) - key.indexOf(b.ref));

    // The chain reference of a foreign key property names one table, for every table of the
    // type. It is only right when all of them reference that table.
    for (const other of this.tablesOf(holder)) {
      const theirs = local
        ? this.navigationTarget(other, nav, target)
        : this.principalOf(other, pairs, { owner: table.type, nav, target });
      if (theirs === principal) continue;
      const props = pairs.map((p) => p.prop).join(", ");
      return other === dependent
        ? `the rows of ${other.set.name} reference ${theirs ? theirs.set.name : "no single entity set"} through ${props}, not ${principal.set.name}`
        : `${props} of ${holder.model.name} is also a property of ${other.set.name}, where it ${theirs ? `references ${theirs.set.name}` : "is not this foreign key"}; a foreign key names one table for every table that has the property`;
    }

    const claimed = this.fkProps.get(holder) ?? new Map<string, FkGroup>();
    // A property belongs to one group of its holder: the group of this foreign key, if any.
    const existing = claimed.get(pairs[0].prop);
    let group =
      existing?.principal === principal &&
      existing.pairs.length === pairs.length &&
      existing.pairs.every((p, i) => p.prop === pairs[i].prop && p.ref === pairs[i].ref)
        ? existing
        : undefined;
    if (!group) {
      const taken = pairs.find((p) => claimed.has(p.prop));
      if (taken) {
        return `${holder.model.name}/${taken.prop} is already the foreign key of ${claimed.get(taken.prop)!.origin}, and a property can be one foreign key only`;
      }
      if (pairs.some((p) => this.chainReaches(principal.type, p.ref, holder, p.prop))) {
        return "the foreign key would reference a property that references it back";
      }
      group = {
        holder,
        principal,
        pairs,
        to: new Map(),
        origin: `${table.type.model.name}/${nav.name}`,
      };
      this.groups.push(group);
      for (const p of pairs) claimed.set(p.prop, group);
      this.fkProps.set(holder, claimed);
    }

    if (local) {
      const existing = group.to.get(table.name);
      if (existing !== undefined) {
        return `navigation ${existing} already uses the same foreign key, and atscript-db allows one @db.rel.to per foreign key`;
      }
      group.to.set(table.name, nav.name);
    } else {
      if (group.from !== undefined) {
        return `navigation ${group.from} already uses the same foreign key, and atscript-db allows one @db.rel.from per foreign key`;
      }
      group.from = nav.name;
    }
    return { kind: local ? "to" : "from", group, target: targetTable };
  }

  /** Why `holder.prop` cannot be a chain reference to `principal.ref`, if it cannot. */
  private pairProblem(
    holder: TypeNode,
    prop: string,
    principal: TypeNode,
    ref: string,
  ): string | undefined {
    const propModel = ownProp(holder, prop)!;
    const refModel = ownProp(principal, ref);
    if (!refModel) return `${principal.model.name} has no property "${ref}"`;
    if (!isIdentifier(ref)) return `"${ref}" cannot be written in a chain reference`;
    if (principal === holder && ownKey(principal).includes(prop)) {
      return "a key property cannot be a foreign key to its own key";
    }
    const a = this.element(propModel);
    const b = this.element(refModel);
    if (typeof a === "string" || typeof b === "string" || !a.scalar || !b.scalar) {
      return `"${prop}" and "${ref}" must both be primitive properties`;
    }
    if (propModel.collection || refModel.collection) {
      return `"${prop}" and "${ref}" must both be single values`;
    }
    if (a.scalar.edm !== b.scalar.edm || a.scalar.primitive !== b.scalar.primitive) {
      return `"${prop}" (Edm.${a.scalar.edm}) and "${ref}" (Edm.${b.scalar.edm}) have different types`;
    }
    return undefined;
  }

  /** Whether the chain references starting at `from.prop` lead to `to.target`. */
  private chainReaches(from: TypeNode, prop: string, to: TypeNode, target: string): boolean {
    const seen = new Set<FkGroup>();
    let node = from;
    let name = prop;
    for (;;) {
      if (node === to && name === target) return true;
      const group = this.fkProps.get(node)?.get(name);
      if (!group || seen.has(group)) return false;
      seen.add(group);
      const current = name;
      name = group.pairs.find((p) => p.prop === current)!.ref;
      node = group.principal.type;
    }
  }

  /** The navigation properties a table declares: those of its entity type that are relations. */
  private planNavigations(table: Table): PlanProp[] {
    const props: PlanProp[] = [];
    for (const nav of Object.values(table.type.model.navigations)) {
      const relation = this.relations.get(table.name)?.get(nav.name);
      if (!relation) continue;
      const annotations: PlanAnnotation[] = [];
      this.pushText(annotations, "meta.label", clean(nav.label));
      annotations.push(
        relation.kind === "store"
          ? annotate("db.rel.store")
          : annotate(relation.kind === "to" ? "db.rel.to" : "db.rel.from", relation.group.alias),
      );
      const type: PlanType = { kind: "ref", name: relation.target.name };
      props.push({
        name: nav.name,
        optional: true,
        type: nav.collection ? { kind: "array", of: type } : type,
        annotations,
      });
    }
    return props;
  }

  // -------------------------------------------------------------------------------------------
  // Selection

  /**
   * Selects the declarations to emit: all, or those the selected entity sets reference. The draft
   * machinery's own types (`DraftAdministrativeData`, …) and their sets are never selected, like
   * the draft fields: only another declaration referencing one brings it in.
   */
  private select(aliases: PlanAlias[], interfaces: PlanInterface[]): void {
    for (const declaration of [...aliases, ...interfaces]) {
      this.declarations.set(declaration.name, declaration);
    }
    const machinery = draftMachineryTypes(this.model);
    const ofMachinery = ({ kind, name, valueHelpService }: PlanSource) =>
      valueHelpService === undefined &&
      machinery.has((kind === "entitySet" && this.model.entitySets[name]?.entityType) || name);
    if (!this.options.entitySets) {
      for (const [name, declaration] of this.declarations) {
        if (!ofMachinery(declaration.source)) this.include(name);
      }
      return;
    }
    for (const name of this.options.entitySets) {
      const iface = this.tables.get(name)?.name;
      const type = own(this.model.entitySets, name)?.entityType;
      // Its key cannot be declared (`withoutUnkeyed`): listed.
      if (type !== undefined && this.types.get(type)?.sets.length === 0) continue;
      if (!iface || !this.declarations.has(iface)) {
        const known = Object.keys(this.model.entitySets).join(", ");
        throw new Error(
          `Entity set "${name}" is not part of service "${this.options.service}". Entity sets: ${known}`,
        );
      }
      if (ofMachinery({ kind: "entitySet", name })) {
        const why = "it holds the draft machinery's records, which an app never sees";
        this.skip("type", name, "entity set", why, undefined);
        continue;
      }
      this.include(iface);
    }
  }

  /** Adds a declaration, and every one it references, to what is emitted. */
  private include(name: string): void {
    if (this.included.has(name)) return;
    this.included.add(name);
    const declaration = this.declarations.get(name);
    if (!declaration || !("props" in declaration)) return;
    const refs = new Set<string>();
    if (declaration.extends) refs.add(declaration.extends);
    collectRefArgs(declaration.annotations, refs);
    for (const prop of declaration.props) {
      collectTypeRefs(prop.type, refs);
      collectRefArgs(prop.annotations, refs);
    }
    for (const ref of refs) this.include(ref);
  }

  // -------------------------------------------------------------------------------------------
  // Operations

  /**
   * Selects the operations and plans the `<Name>Params` interface of each, appended to
   * `interfaces` and to the selection with the complex and enumeration types they use. See
   * {@link PlanOperation} for the rule.
   */
  private planOperations(interfaces: PlanInterface[]): PlanOperation[] {
    const exclude = this.options.operations?.exclude ?? [];
    // Overloads bound alike (or two unbound ones of one name) cannot be told apart by a call.
    const eligible = this.model.operations
      .filter(
        (op) => !op.draft && op.available !== false && !exclude.some((name) => answersTo(op, name)),
      )
      .map((op) => {
        const binding = bindingOf(op);
        const key = JSON.stringify([
          operationName(op, this.model.version),
          binding?.type ?? null,
          binding?.collection ?? null,
        ]);
        return { op, key };
      });
    const uses = new Map<string, number>();
    for (const { key } of eligible) uses.set(key, (uses.get(key) ?? 0) + 1);

    const operations: PlanOperation[] = [];
    const reported = new Set<string>();
    for (const { op, key } of eligible) {
      const c = this.operationCandidate(op);
      if (!c) continue;
      const overloads = uses.get(key)!;
      if (overloads > 1) {
        if (!reported.has(key)) {
          reported.add(key);
          this.skipOperation(
            c.label,
            `it has ${overloads} overloads ${c.binding ? "bound alike" : "of one name"}, which a call cannot tell apart`,
          );
        }
        continue;
      }
      const planned = this.planOperation(c);
      interfaces.push(planned.iface);
      this.declarations.set(planned.iface.name, planned.iface);
      this.include(planned.iface.name);
      for (const ref of c.resultRefs) this.include(ref);
      operations.push(planned.operation);
    }
    return operations;
  }

  /**
   * An operation the selection holds unless an overload is bound alike: its binding, parameters
   * and result resolved. `undefined` when it is not selected: bound to a type no selected entity
   * set serves (silently, under `entitySets`), or listed in `skipped` for a type or parameter the
   * plan or the engine cannot handle.
   */
  private operationCandidate(op: OperationModel): Candidate | undefined {
    const { version } = this.model;
    const v2 = version === "v2";
    const name = operationName(op, version);
    const binding = bindingOf(op);
    const label = operationLabel(name, binding, version);
    const skip = (why: string) => {
      this.skipOperation(label, why);
      return undefined;
    };

    let bound: Candidate["bound"];
    if (op.bound) {
      const node = binding && this.types.get(binding.type);
      if (!binding || !node || node.kind !== "entity") {
        return skip(
          `it is bound to ${binding?.type ?? "no type"}, which is not an entity type of this service`,
        );
      }
      const tables = [...this.tables.values()].filter(
        (table) =>
          this.included.has(table.name) &&
          (table.type === node || this.ancestors(table.type).includes(node)),
      );
      if (tables.length === 0) {
        return this.options.entitySets
          ? undefined
          : skip(`no entity set serves ${node.model.name}, the type it is bound to`);
      }
      bound = { node, tables };
    } else if (!v2 && op.importName === undefined) {
      return skip("the service does not expose it: it has no function or action import");
    }

    const params: PlanProp[] = [];
    const unapplied: Candidate["unapplied"] = [];
    for (const parameter of callableParameters(op)) {
      if (isInheritedName(parameter.name) && isOptionalParameter(parameter)) {
        unapplied.push({ parameter: parameter.name, what: "parameter", why: INHERITED });
        continue;
      }
      const planned = this.planParameter(parameter, op, unapplied);
      if (typeof planned === "string") return skip(`parameter ${parameter.name}: ${planned}`);
      params.push(planned);
    }

    let result: PlanType | null | undefined;
    const resultRefs: string[] = [];
    const returned = op.returnType;
    if (returned) {
      let item: PlanType | null;
      if (returned.type.kind === "entity") {
        const node = this.types.get(returned.type.name);
        const table =
          op.returnEntitySet === undefined ? undefined : this.tables.get(op.returnEntitySet);
        const target = table ? table.name : node?.kind === "entity" ? node.name : undefined;
        if (!node || node.kind !== "entity" || !target || !this.included.has(target)) {
          return skip(
            `it returns entities of ${op.returnEntitySet ?? returned.type.name}, which is not part of the selected entity sets`,
          );
        }
        item = { kind: "ref", name: target };
      } else {
        const element = this.element(returned);
        if (typeof element === "string") {
          if (returned.type.kind !== "primitive") return skip(`its result: ${element}`);
          item = null;
        } else {
          item = element.type;
          if (item.kind === "ref") resultRefs.push(item.name);
        }
      }
      result = item && returned.collection ? { kind: "array", of: item } : item;
    }
    return { op, name, label, binding, bound, params, unapplied, result, resultRefs };
  }

  /**
   * A parameter as a property of the operation's interface, or why the call cannot take it.
   * What the parameter declares and the property does not express is added to `unapplied`.
   */
  private planParameter(
    parameter: ParameterModel,
    op: OperationModel,
    unapplied: Candidate["unapplied"],
  ): PlanProp | string {
    const v2 = this.model.version === "v2";
    if (isInheritedName(parameter.name)) return INHERITED;
    if (parameter.type.kind === "entity") return "an entity parameter is not supported";
    const element = this.element(parameter);
    if (typeof element === "string") return element;
    if (v2 && (parameter.collection || !element.scalar)) {
      return "an OData v2 function import takes primitive parameters only";
    }
    if (op.kind === "function" && (parameter.collection || element.complex)) {
      return "an OData v4 function takes primitive parameters in the URL only";
    }
    const note = ({ what, why }: Unapplied) =>
      unapplied.push({ parameter: parameter.name, what, why });
    const annotations: PlanAnnotation[] = [];
    this.pushText(annotations, "meta.label", clean(parameter.label));
    // Of a static field control, only `Mandatory` applies to a parameter: it is required
    // (`isOptionalParameter`), and a text one must not be empty.
    const control = parameter.fieldControl?.static;
    if (control && control !== "Mandatory" && control !== "Optional") {
      note({ what: `field control ${control}`, why: "only Mandatory applies to a parameter" });
    }
    if (control === "Mandatory" && !parameter.collection && isText(element.scalar)) {
      annotations.push(annotate("meta.required"));
    }
    const bounds = boundFacts(element.scalar, parameter);
    for (const item of bounds.unapplied) note(item);
    const facts = [...(element.scalar ? scalarFacts(element.scalar, true) : []), ...bounds.facts];
    if (!parameter.collection) {
      for (const fact of facts) annotations.push(fact.annotation);
    } else if (facts.length > 0) {
      note({
        what: facts.map((fact) => fact.name).join(", "),
        why: "constraints on the items of a collection cannot be annotated on the parameter",
      });
    }
    return {
      name: parameter.name,
      optional: isOptionalParameter(parameter),
      type: parameter.collection ? { kind: "array", of: element.type } : element.type,
      annotations,
    };
  }

  /** The `<Name>Params` interface of an operation and what the hosts call it by. */
  private planOperation(c: Candidate): { iface: PlanInterface; operation: PlanOperation } {
    const { op, bound } = c;
    const v2 = this.model.version === "v2";
    let level: PlanOperation["level"];
    let keyParameters: string[] | undefined;
    if (bound) {
      if (!v2) {
        level = c.binding!.collection ? "table" : "rows";
      } else {
        // The whole key: a v2 import takes a draft type's draft parts too, which the engine fills.
        const key = this.wireKeyOf(bound.node);
        const covered = key.length > 0 && key.every((k) => c.params.some((p) => p.name === k));
        level = covered ? "rows" : "table";
        if (covered) keyParameters = key;
      }
    }
    // A bound v4 operation is named after its type: `Order` and `release` give `OrderRelease`.
    const local = op.localName.charAt(0).toUpperCase() + op.localName.slice(1);
    const base = bound && !v2 ? `${bound.node.name}${local}` : (op.importName ?? op.localName);
    const known = own(this.model.declarations?.names, c.label);
    const type = this.registry.claim(known ?? `${base}Params`);

    // The operation's facts stay in the model (`OperationModel.available`, `.grouping`): the hosts
    // take them from there. What the gate of a row cannot use is listed.
    let available: string | undefined;
    if (typeof op.available === "string") {
      const problem =
        level === "rows"
          ? booleanPathProblem(this.model, bound!.node.model.name, op.available)
          : level === "table"
            ? "it is called on the entity set, with no row to check the path on"
            : "it is bound to no entity, so there is no row to check the path on";
      if (problem) this.skip("operation", c.label, `availability ${op.available}`, problem, [type]);
      else available = op.available;
    }
    const annotations: PlanAnnotation[] = [];
    this.pushText(annotations, "meta.label", clean(op.label));
    for (const { parameter, what, why } of c.unapplied) {
      if (keyParameters?.includes(parameter)) continue;
      this.skip("annotation", `${c.label}/${parameter}`, what, why, [type]);
    }

    const props = keyParameters
      ? c.params.filter((p) => !keyParameters!.includes(p.name))
      : c.params;
    const operation: PlanOperation = {
      type,
      operation: c.name,
      localName: op.localName,
      ...(c.binding ? { binding: c.binding } : {}),
      ...(level ? { level } : {}),
      ...(bound ? { entitySets: bound.tables.map((table) => table.set.name) } : {}),
      ...(keyParameters ? { keyParameters } : {}),
      ...(available !== undefined ? { available } : {}),
      ...(c.result !== undefined ? { result: c.result } : {}),
    };
    return {
      iface: { name: type, annotations, props, source: { kind: "operation", name: c.name } },
      operation,
    };
  }

  /** An operation the selection would have held, left out: always listed. */
  private skipOperation(label: string, why: string): void {
    this.recorded.push({
      item: { kind: "operation", where: label, what: "operation", why },
      owners: undefined,
    });
  }

  private skip(
    kind: SkippedKind,
    where: string,
    what: string,
    why: string,
    owners: string[] | undefined,
  ): void {
    this.recorded.push({ item: { kind, where, what, why }, owners });
  }
}
