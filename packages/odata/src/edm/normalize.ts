import type {
  AnnotationMap,
  AnnotationValue,
  ComplexTypeModel,
  EntitySetCapabilities,
  EntitySetModel,
  EntityTypeModel,
  FieldControl,
  FilterRestriction,
  OperationModel,
  PropertyModel,
  PropertySemantics,
  TextArrangement,
  TypeDefinitionModel,
  TypedElement,
  ValueBound,
  ValueListModel,
  ValueListParameter,
} from "./model";
import { VOCABULARY, localNameOf, own, put } from "./names";
import type { ODataVersion } from "./version";

const {
  Common,
  Core,
  Capabilities,
  Measures,
  Aggregation,
  Analytics,
  Communication,
  Display,
  UI,
  Validation,
} = VOCABULARY;

const TERM = {
  label: `@${Common}.Label`,
  displayName: `@${Display}.DisplayName`,
  heading: `@${Common}.Heading`,
  quickInfo: `@${Common}.QuickInfo`,
  description: `@${Core}.Description`,
  computed: `@${Core}.Computed`,
  computedDefault: `@${Core}.ComputedDefaultValue`,
  immutable: `@${Core}.Immutable`,
  isoCurrency: `@${Measures}.ISOCurrency`,
  unit: `@${Measures}.Unit`,
  text: `@${Common}.Text`,
  textArrangement: `@${UI}.TextArrangement`,
  upperCase: `@${Common}.IsUpperCase`,
  digitSequence: `@${Common}.IsDigitSequence`,
  multiLineText: `@${UI}.MultiLineText`,
  fieldControl: `@${Common}.FieldControl`,
  hidden: `@${UI}.Hidden`,
  dimension: `@${Analytics}.Dimension`,
  measure: `@${Analytics}.Measure`,
  fixedValues: `@${Common}.ValueListWithFixedValues`,
  valueListReferences: `@${Common}.ValueListReferences`,
  semanticKey: `@${Common}.SemanticKey`,
  messages: `@${Common}.Messages`,
  headerInfo: `@${UI}.HeaderInfo`,
  optimisticConcurrency: `@${Core}.OptimisticConcurrency`,
  draftRoot: `@${Common}.DraftRoot`,
  draftNode: `@${Common}.DraftNode`,
  applySupported: `@${Aggregation}.ApplySupported`,
  applySupportedDefaults: `@${Aggregation}.ApplySupportedDefaults`,
  operationAvailable: `@${Core}.OperationAvailable`,
  optionalParameter: `@${Core}.OptionalParameter`,
  minimum: `@${Validation}.Minimum`,
  maximum: `@${Validation}.Maximum`,
  exclusive: `@${Validation}.Exclusive`,
} as const;

const VALUE_LIST = `${Common}.ValueList`;
const VALUE_LIST_MAPPING = `${Common}.ValueListMapping`;
const CUSTOM_AGGREGATE = `${Aggregation}.CustomAggregate`;

const SEMANTIC_TERMS: [key: string, semantics: PropertySemantics][] = [
  [`@${Common}.IsCurrency`, "currency-code"],
  [`@${Common}.IsUnit`, "unit-of-measure"],
  [`@${Common}.IsLanguageIdentifier`, "language"],
  [`@${Common}.IsTimezone`, "timezone"],
  [`@${Common}.IsFiscalYear`, "fiscal-year"],
  [`@${Common}.IsCalendarYear`, "calendar-year"],
  [`@${Common}.IsCalendarYearMonth`, "year-month"],
  [`@${Common}.IsCalendarDate`, "year-month-day"],
  [`@${Communication}.IsEmailAddress`, "email"],
  [`@${Communication}.IsPhoneNumber`, "tel"],
  [`@${Core}.IsURL`, "url"],
];

const SAP_SEMANTICS: Record<string, PropertySemantics> = {
  "currency-code": "currency-code",
  "unit-of-measure": "unit-of-measure",
  email: "email",
  tel: "tel",
  url: "url",
  year: "calendar-year",
  yearmonth: "year-month",
  yearmonthday: "year-month-day",
  fiscalyear: "fiscal-year",
};

const FILTER_RESTRICTIONS: Record<string, FilterRestriction> = {
  "single-value": "single-value",
  "multi-value": "multi-value",
  interval: "interval",
  SingleValue: "single-value",
  MultiValue: "multi-value",
  // As SAP RAP's value-help services write it.
  Multivalue: "multi-value",
  SingleRange: "interval",
};

const TEXT_ARRANGEMENTS: ReadonlySet<string> = new Set([
  "TextFirst",
  "TextLast",
  "TextOnly",
  "TextSeparate",
]);

const FIELD_CONTROLS: ReadonlySet<string> = new Set([
  "Mandatory",
  "Optional",
  "ReadOnly",
  "Inapplicable",
  "Hidden",
]);

/** Numeric values of `Common.FieldControlType`, as a service may send them in place of the names. */
const FIELD_CONTROL_CODES: Record<string, NonNullable<FieldControl["static"]>> = {
  "7": "Mandatory",
  "3": "Optional",
  "1": "ReadOnly",
  "0": "Inapplicable",
};

const VALUE_LIST_PARAMETER_KINDS: Record<string, ValueListParameter["kind"]> = {
  [`${Common}.ValueListParameterIn`]: "In",
  [`${Common}.ValueListParameterOut`]: "Out",
  [`${Common}.ValueListParameterInOut`]: "InOut",
  [`${Common}.ValueListParameterDisplayOnly`]: "DisplayOnly",
  [`${Common}.ValueListParameterConstant`]: "Constant",
};

// ---------------------------------------------------------------------------------------------
// Annotation value helpers

export function isRecord(value: AnnotationValue | undefined): value is AnnotationMap {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const PATH_KEYS: ReadonlySet<string> = new Set([
  "$Path",
  "$PropertyPath",
  "$NavigationPropertyPath",
]);

/** The path of a path expression (or of a plain string, which older documents use in its place). */
function pathOf(value: AnnotationValue | undefined, allowString = false): string | undefined {
  if (allowString && typeof value === "string") return value;
  if (!isRecord(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== 1 || !PATH_KEYS.has(keys[0]!)) return undefined;
  const path = value[keys[0]!];
  return typeof path === "string" ? path : undefined;
}

function pathList(value: AnnotationValue | undefined): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const paths: string[] = [];
  for (const item of value) {
    const path = pathOf(item, true);
    if (path === undefined) return undefined;
    paths.push(path);
  }
  return paths;
}

/** Removes and returns a string annotation; anything else (a path, a record) is left in place. */
function takeString(annotations: AnnotationMap, key: string): string | undefined {
  const value = own(annotations, key);
  if (typeof value !== "string") return undefined;
  delete annotations[key];
  return value;
}

function takeBoolean(annotations: AnnotationMap, key: string): boolean | undefined {
  const value = own(annotations, key);
  if (typeof value !== "boolean") return undefined;
  delete annotations[key];
  return value;
}

/** Splits a top-level annotation key into term and qualifier; `undefined` for a nested `@a@b` key. */
function splitKey(key: string): { term: string; qualifier?: string } | undefined {
  if (!key.startsWith("@") || key.includes("@", 1)) return undefined;
  const hash = key.indexOf("#");
  return hash < 0
    ? { term: key.slice(1) }
    : { term: key.slice(1, hash), qualifier: key.slice(hash + 1) };
}

function addUnique(target: string[], values: Iterable<string>): void {
  for (const value of values) if (!target.includes(value)) target.push(value);
}

function isTextArrangement(value: AnnotationValue | undefined): value is TextArrangement {
  return typeof value === "string" && TEXT_ARRANGEMENTS.has(value);
}

// ---------------------------------------------------------------------------------------------
// v2 `sap:*` attributes

/** Reads `sap:*` attributes one by one; what is not taken ends up under `@sap.<name>`. */
function sapReader(sap: Record<string, string>) {
  const rest = { ...sap };
  return {
    text(name: string): string | undefined {
      const value = rest[name];
      delete rest[name];
      return value;
    },
    flag(name: string): boolean | undefined {
      const value = rest[name];
      if (value !== "true" && value !== "false") return undefined;
      delete rest[name];
      return value === "true";
    },
    peek: (name: string): string | undefined => rest[name],
    drop(name: string): void {
      delete rest[name];
    },
    keepRest(annotations: AnnotationMap): void {
      for (const [name, value] of Object.entries(rest)) annotations[`@sap.${name}`] = value;
    },
  };
}

/** Keeps every `sap:*` attribute except `sap:label`, which is returned. */
export function applySapLabel(
  sap: Record<string, string>,
  annotations: AnnotationMap,
): string | undefined {
  const reader = sapReader(sap);
  const label = reader.text("label");
  reader.keepRest(annotations);
  return label;
}

/** Folds the `sap:*` attributes of a v2 `Property` into the model fields. */
export function applySapPropertyAttributes(
  property: PropertyModel,
  sap: Record<string, string>,
): void {
  const reader = sapReader(sap);
  assign(property, "label", reader.text("label"));
  assign(property, "heading", reader.text("heading"));
  assign(property, "quickInfo", reader.text("quickinfo"));

  const creatable = reader.flag("creatable");
  const updatable = reader.flag("updatable");
  if (creatable === false && updatable === false) property.computed = true;
  else if (updatable === false) property.immutable = true;
  else if (creatable === false) property.updateOnly = true;

  assign(property, "sortable", reader.flag("sortable"));
  assign(property, "filterable", reader.flag("filterable"));
  assign(property, "requiredInFilter", reader.flag("required-in-filter"));
  const restriction = own(FILTER_RESTRICTIONS, reader.peek("filter-restriction") ?? "");
  if (restriction) {
    property.filterRestriction = restriction;
    reader.drop("filter-restriction");
  }

  const unit = reader.text("unit");
  // The kind is settled once the referenced property's own semantics are known.
  if (unit) property.unit = { kind: "unit", path: unit };

  const semantics = reader.peek("semantics");
  if (semantics !== undefined) {
    // `email;type=work` is an e-mail address, but only the plain value is fully represented.
    const mapped = own(SAP_SEMANTICS, semantics.split(";")[0]!.trim());
    if (mapped) property.semantics = mapped;
    if (mapped && !semantics.includes(";")) reader.drop("semantics");
  }

  const text = reader.text("text");
  if (text) property.text = { path: text };

  const displayFormat = reader.peek("display-format");
  if (displayFormat === "UpperCase") {
    property.upperCase = true;
    reader.drop("display-format");
  } else if (displayFormat === "NonNegative") {
    property.digitSequence = true;
    reader.drop("display-format");
  } else if (
    displayFormat === "Date" &&
    property.type.kind === "primitive" &&
    property.type.name === "DateTime"
  ) {
    property.dateOnly = true;
    reader.drop("display-format");
  }

  const fieldControl = reader.text("field-control");
  if (fieldControl) property.fieldControl = { path: fieldControl };

  if (reader.flag("visible") === false) property.hidden = true;

  const valueList = reader.peek("value-list");
  if (valueList === "fixed-values" || valueList === "standard") {
    if (valueList === "fixed-values") property.valueListFixed = true;
    // Withdrawn later when a `Common.ValueList` for the property turns up in the document.
    property.valueListExternal = true;
    reader.drop("value-list");
  } else if (valueList === "none") {
    reader.drop("value-list");
  }

  const role = reader.peek("aggregation-role");
  if (role === "dimension" || role === "measure") {
    property.aggregationRole = role;
    reader.drop("aggregation-role");
  }

  // `sap:variable-scale` is read with the type facets.
  reader.flag("variable-scale");
  reader.keepRest(property.annotations);
}

/** Folds the `sap:*` attributes of a v2 `EntitySet` into the set and its capabilities. */
export function applySapSetAttributes(set: EntitySetModel, sap: Record<string, string>): void {
  const reader = sapReader(sap);
  const capabilities = set.capabilities;
  assign(set, "label", reader.text("label"));
  assign(capabilities, "insertable", reader.flag("creatable"));
  assign(capabilities, "updatable", reader.flag("updatable"));
  assign(capabilities, "deletable", reader.flag("deletable"));
  const searchable = reader.flag("searchable");
  assign(capabilities, "searchable", searchable);
  if (searchable !== undefined) capabilities.searchDeclared = true;
  assign(capabilities, "countable", reader.flag("countable"));
  assign(capabilities, "addressable", reader.flag("addressable"));
  assign(capabilities, "requiresFilter", reader.flag("requires-filter"));
  const pageable = reader.flag("pageable");
  assign(capabilities, "topSupported", pageable);
  assign(capabilities, "skipSupported", pageable);
  assign(capabilities, "topSupported", reader.flag("topable"));
  reader.keepRest(set.annotations);
}

function assign<T, K extends keyof T>(target: T, key: K, value: T[K] | undefined): void {
  if (value !== undefined) target[key] = value;
}

// ---------------------------------------------------------------------------------------------
// Vocabulary annotations: type definitions

/** What a value takes over from its type definition: the terms that state one fact, per fact. */
const DEFINITION_TERMS: readonly (readonly string[])[] = [
  [TERM.label, TERM.displayName],
  [TERM.heading],
  [TERM.quickInfo],
  [TERM.description],
  [TERM.minimum],
  [TERM.maximum],
];

/**
 * Gives a property or parameter of a type definition the labels, texts and value bounds of the
 * definition it does not state itself, as annotations of its own (CSDL lets a type definition's
 * label propagate to the properties using it). Before its annotations are folded.
 */
export function inheritFromDefinition(
  element: TypedElement & { annotations: AnnotationMap },
  definitions: Record<string, TypeDefinitionModel>,
): void {
  if (element.type.kind !== "typeDefinition") return;
  const stated = own(definitions, element.type.name)?.annotations;
  const { annotations } = element;
  for (const terms of DEFINITION_TERMS) {
    if (terms.some((term) => own(annotations, term) !== undefined)) continue;
    // A bound goes with its `Validation.Exclusive`.
    for (const key of terms.flatMap((term) => [term, term + TERM.exclusive])) {
      const value = own(stated, key);
      if (value !== undefined) annotations[key] = value;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Vocabulary annotations: properties

/**
 * Folds the vocabulary annotations of a property into the model fields and removes the ones that
 * are fully represented.
 *
 * @param typeArrangement `UI.TextArrangement` of the owning type, the default for its properties.
 * @param entitySets the entity sets of the service, capabilities folded: a value list mapping
 *   takes its search support from its set.
 * @param isKey the property is a key of its entity type.
 */
// oxlint-disable-next-line max-params
export function applyPropertyAnnotations(
  property: PropertyModel,
  typeArrangement: TextArrangement | undefined,
  entitySets: Record<string, EntitySetModel>,
  isKey: boolean,
): void {
  const annotations = property.annotations;
  assign(property, "label", takeString(annotations, TERM.label));
  // The standard vocabulary's name of a property, where neither Common.Label nor sap:label gave one.
  if (property.label === undefined) {
    assign(property, "label", takeString(annotations, TERM.displayName));
  }
  assign(property, "heading", takeString(annotations, TERM.heading));
  assign(property, "quickInfo", takeString(annotations, TERM.quickInfo));
  assign(property, "description", takeString(annotations, TERM.description));

  if (takeBoolean(annotations, TERM.computed)) property.computed = true;
  if (takeBoolean(annotations, TERM.computedDefault)) property.computedDefault = true;
  if (takeBoolean(annotations, TERM.immutable)) property.immutable = true;

  for (const [key, kind] of [
    [TERM.isoCurrency, "currency"],
    [TERM.unit, "unit"],
  ] as const) {
    const path = pathOf(own(annotations, key));
    if (path === undefined) continue;
    property.unit = { kind, path };
    delete annotations[key];
  }

  for (const [key, semantics] of SEMANTIC_TERMS) {
    if (takeBoolean(annotations, key)) property.semantics = semantics;
  }

  const textPath = pathOf(own(annotations, TERM.text));
  if (textPath !== undefined) {
    property.text = { path: textPath };
    delete annotations[TERM.text];
  }
  if (property.text) {
    const nested = TERM.text + TERM.textArrangement;
    for (const key of [nested, TERM.textArrangement]) {
      const arrangement = own(annotations, key);
      if (!isTextArrangement(arrangement)) continue;
      property.text.arrangement ??= arrangement;
      delete annotations[key];
    }
    if (typeArrangement !== undefined) property.text.arrangement ??= typeArrangement;
  }

  if (takeBoolean(annotations, TERM.upperCase)) property.upperCase = true;
  if (takeBoolean(annotations, TERM.digitSequence)) property.digitSequence = true;
  if (takeBoolean(annotations, TERM.multiLineText)) property.multiLineText = true;
  if (takeBoolean(annotations, TERM.hidden)) property.hidden = true;

  assign(property, "fieldControl", takeFieldControl(annotations));
  // A static `ReadOnly` is `Core.Computed` to the service (SAP CAP ignores the value on input),
  // but on a key, which a create still sets.
  if (property.fieldControl?.static === "ReadOnly" && !isKey) property.computed = true;
  assign(property, "minimum", takeBound(annotations, TERM.minimum));
  assign(property, "maximum", takeBound(annotations, TERM.maximum));

  if (takeBoolean(annotations, TERM.dimension)) property.aggregationRole = "dimension";
  if (takeBoolean(annotations, TERM.measure)) property.aggregationRole = "measure";
  // RAP marks a measure by putting `Aggregation.CustomAggregate` on the property itself; the
  // annotation stays, it also names the result type.
  if (
    property.aggregationRole === undefined &&
    Object.keys(annotations).some((key) => splitKey(key)?.term === CUSTOM_AGGREGATE)
  ) {
    property.aggregationRole = "measure";
  }

  property.valueLists.push(...foldValueLists(annotations, entitySets));
  if (takeBoolean(annotations, TERM.fixedValues)) property.valueListFixed = true;
  const references = own(annotations, TERM.valueListReferences);
  if (Array.isArray(references) && references.every((item) => typeof item === "string")) {
    property.valueListReferences = references.map((item) => String(item).trim());
    delete annotations[TERM.valueListReferences];
  }
  if (property.valueLists.length > 0 || property.valueListReferences) {
    delete property.valueListExternal;
  }
}

/** Removes and returns `Common.FieldControl`: a static value (by name or code) or a path. */
function takeFieldControl(annotations: AnnotationMap): FieldControl | undefined {
  const control = readFieldControl(own(annotations, TERM.fieldControl));
  if (control) delete annotations[TERM.fieldControl];
  return control;
}

function readFieldControl(value: AnnotationValue | undefined): FieldControl | undefined {
  if (typeof value === "string" && FIELD_CONTROLS.has(value)) {
    return { static: value as FieldControl["static"] };
  }
  const coded = typeof value === "number" ? own(FIELD_CONTROL_CODES, String(value)) : undefined;
  if (coded) return { static: coded };
  const path = pathOf(value);
  return path === undefined ? undefined : { path };
}

/**
 * Removes and returns `Validation.Minimum` or `Validation.Maximum` (`key`) with the
 * `Validation.Exclusive` it carries. A bound that is no constant (a path, an expression) is left
 * in place.
 */
function takeBound(annotations: AnnotationMap, key: string): ValueBound | undefined {
  const value = own(annotations, key);
  if (typeof value !== "number" && typeof value !== "string") return undefined;
  delete annotations[key];
  const bound: ValueBound = { value };
  if (takeBoolean(annotations, key + TERM.exclusive)) bound.exclusive = true;
  return bound;
}

// ---------------------------------------------------------------------------------------------
// Value lists

/**
 * Turns every `Common.ValueList` and `Common.ValueListMapping` in `annotations` into a
 * {@link ValueListModel}, the unqualified one first, and removes the annotations that are fully
 * represented by it.
 *
 * @param entitySets the entity sets of the service, capabilities folded.
 */
export function foldValueLists(
  annotations: AnnotationMap,
  entitySets: Record<string, EntitySetModel>,
): ValueListModel[] {
  const lists: ValueListModel[] = [];
  for (const key of Object.keys(annotations)) {
    const parsed = splitKey(key);
    if (!parsed || (parsed.term !== VALUE_LIST && parsed.term !== VALUE_LIST_MAPPING)) continue;
    const record = annotations[key];
    if (!isRecord(record) || typeof record.CollectionPath !== "string") continue;

    const list: ValueListModel = {
      collectionPath: record.CollectionPath,
      searchSupported: true,
      parameters: [],
    };
    if (parsed.qualifier !== undefined) list.qualifier = parsed.qualifier;
    let complete = true;
    let searchStated = false;
    for (const [name, value] of Object.entries(record)) {
      if (name === "CollectionPath" || name === "@type") continue;
      if (name === "Label" && typeof value === "string") {
        list.label = value;
      } else if (name === "CollectionRoot" && typeof value === "string") {
        list.collectionRoot = value;
      } else if (name === "SearchSupported" && typeof value === "boolean") {
        list.searchSupported = value;
        searchStated = true;
      } else if (name === "Parameters" && Array.isArray(value)) {
        for (const item of value) {
          const parameter = readValueListParameter(item);
          if (parameter) list.parameters.push(parameter.model);
          if (!parameter?.complete) complete = false;
        }
      } else {
        complete = false;
      }
    }
    // `ValueListMapping` has no `SearchSupported`: the answer is the search capability of the
    // value list's entity set.
    if (!searchStated && parsed.term === VALUE_LIST_MAPPING) {
      list.searchSupported = own(entitySets, list.collectionPath)?.capabilities.searchable ?? false;
    }

    if (list.qualifier === undefined) lists.unshift(list);
    else lists.push(list);
    if (complete) delete annotations[key];
  }
  return lists;
}

function readValueListParameter(
  value: AnnotationValue,
): { model: ValueListParameter; complete: boolean } | undefined {
  if (!isRecord(value) || typeof value["@type"] !== "string") return undefined;
  const kind = own(VALUE_LIST_PARAMETER_KINDS, value["@type"]);
  if (!kind || typeof value.ValueListProperty !== "string") return undefined;

  const model: ValueListParameter = { kind, valueListProperty: value.ValueListProperty };
  let complete = true;
  for (const [name, item] of Object.entries(value)) {
    if (name === "@type" || name === "ValueListProperty") continue;
    const local = name === "LocalDataProperty" ? pathOf(item, true) : undefined;
    if (local !== undefined && kind !== "DisplayOnly" && kind !== "Constant") {
      model.localProperty = local;
    } else if (name === "Constant" && kind === "Constant" && isPrimitive(item)) {
      model.constant = String(item);
    } else {
      complete = false;
    }
  }
  return { model, complete };
}

function isPrimitive(value: AnnotationValue): value is string | number | boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

// ---------------------------------------------------------------------------------------------
// Vocabulary annotations: types and labels

/** Removes and returns `Common.Label` when it is a plain string. */
export function takeLabel(annotations: AnnotationMap): string | undefined {
  return takeString(annotations, TERM.label);
}

/** The type-level `UI.TextArrangement`, the default arrangement for the type's text properties. */
export function typeTextArrangement(annotations: AnnotationMap): TextArrangement | undefined {
  const value = own(annotations, TERM.textArrangement);
  return isTextArrangement(value) ? value : undefined;
}

/** Folds label, plural label and semantic key of an entity or complex type. */
export function applyTypeAnnotations(type: EntityTypeModel | ComplexTypeModel): void {
  const annotations = type.annotations;
  assign(type, "label", takeLabel(annotations));
  if (!("key" in type)) return;

  const header = own(annotations, TERM.headerInfo);
  if (isRecord(header)) {
    const { TypeName: singular, TypeNamePlural: plural } = header;
    if (typeof singular === "string") type.label ??= singular;
    if (typeof plural === "string") type.labelPlural = plural;
    const represented = Object.entries(header).every(
      ([name, value]) =>
        name === "@type" ||
        (name === "TypeName" && value === type.label) ||
        (name === "TypeNamePlural" && value === type.labelPlural),
    );
    if (represented) delete annotations[TERM.headerInfo];
  }

  const semanticKey = pathList(own(annotations, TERM.semanticKey));
  if (semanticKey) {
    type.semanticKey = semanticKey;
    delete annotations[TERM.semanticKey];
  }

  // The property the service keeps its state messages in (RAP's `SAP__Messages`): the
  // service's, which no client writes.
  const messages = own(type.properties, pathOf(own(annotations, TERM.messages)) ?? "");
  if (messages) messages.computed = true;
}

// ---------------------------------------------------------------------------------------------
// Operations

const DRAFT_TERMS: ReadonlySet<string> = new Set([`${Common}.DraftRoot`, `${Common}.DraftNode`]);
const DATA_FIELD_FOR_ACTION = `${UI}.DataFieldForAction`;
const GROUPINGS: Record<string, NonNullable<OperationModel["grouping"]>> = {
  Isolated: "isolated",
  ChangeSet: "changeSet",
};

/**
 * Folds the vocabulary annotations of an operation and its parameters into the model fields:
 * labels, `Core.OperationAvailable`, `Core.OptionalParameter`.
 *
 * @param bindingParameter the name of a v4 bound operation's binding parameter, which an
 * availability path starts with.
 */
export function applyOperationAnnotations(
  operation: OperationModel,
  bindingParameter: string | undefined,
): void {
  const annotations = operation.annotations;
  assign(operation, "label", takeLabel(annotations));

  const available = own(annotations, TERM.operationAvailable);
  const path = pathOf(available);
  if (typeof available === "boolean" || path !== undefined) {
    if (available === false) operation.available = false;
    else if (path !== undefined) operation.available = availablePath(path, bindingParameter);
    delete annotations[TERM.operationAvailable];
  }

  for (const parameter of operation.parameters) {
    assign(parameter, "label", takeLabel(parameter.annotations));
    assign(parameter, "fieldControl", takeFieldControl(parameter.annotations));
    assign(parameter, "minimum", takeBound(parameter.annotations, TERM.minimum));
    assign(parameter, "maximum", takeBound(parameter.annotations, TERM.maximum));
    const optional = own(parameter.annotations, TERM.optionalParameter);
    if (!isStated(optional)) continue;
    parameter.optional = true;
    if (isBareStatement(optional)) delete parameter.annotations[TERM.optionalParameter];
  }
}

/** A path from the binding parameter, as a dot path of the bound entity; any other as written. */
function availablePath(path: string, bindingParameter: string | undefined): string {
  const [first, ...rest] = path.split("/");
  return first === bindingParameter && rest.length > 0 ? rest.join(".") : path;
}

/** An annotation map to read records from, and the entity type its element is of. */
export interface RecordSource {
  annotations: AnnotationMap;
  /** The entity type of the set, singleton or type the annotations are on; absent otherwise. */
  entityType?: string;
}

/** What the records of a model say about its operations. */
export interface OperationRecords {
  /** Local names of the operations a `Common.DraftRoot` / `DraftNode` record names. */
  draft: Set<string>;
  /** The entity types a `Common.DraftRoot` / `DraftNode` record is on (by its set or itself). */
  draftTypes: Set<string>;
  /**
   * `UI.DataFieldForAction` records: those of a `UI.LineItem` first (the table's, which calls
   * an operation on several rows), then the others, each in the order found.
   */
  actions: { action: string; label?: string; grouping?: OperationModel["grouping"] }[];
}

const LINE_ITEM = `${UI}.LineItem`;

/**
 * Collects the draft records and the `UI.DataFieldForAction` records (at any depth: in a
 * `UI.LineItem`, a `UI.FieldGroup`, …) of the given annotation maps. Every member of a draft
 * record names an operation (`EditAction`, `AdditionalNewActions`, `ValidationFunction`, …).
 */
export function readOperationRecords(sources: Iterable<RecordSource>): OperationRecords {
  const draft = new Set<string>();
  const draftTypes = new Set<string>();
  const lineItem: OperationRecords["actions"] = [];
  const other: OperationRecords["actions"] = [];
  const visit = (value: AnnotationValue, into: OperationRecords["actions"]): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, into);
      return;
    }
    if (!isRecord(value)) return;
    if (value["@type"] === DATA_FIELD_FOR_ACTION && typeof value.Action === "string") {
      const action: OperationRecords["actions"][number] = { action: value.Action };
      if (typeof value.Label === "string") action.label = value.Label;
      const grouping =
        typeof value.InvocationGrouping === "string" && own(GROUPINGS, value.InvocationGrouping);
      if (grouping) action.grouping = grouping;
      into.push(action);
    }
    for (const item of Object.values(value)) visit(item, into);
  };
  for (const { annotations, entityType } of sources) {
    for (const [key, value] of Object.entries(annotations)) {
      const term = splitKey(key)?.term;
      if (term !== undefined && DRAFT_TERMS.has(term) && isRecord(value)) {
        if (entityType !== undefined) draftTypes.add(entityType);
        for (const [name, item] of Object.entries(value)) {
          if (name.includes("@")) continue;
          for (const reference of Array.isArray(item) ? item : [item]) {
            if (typeof reference === "string") draft.add(operationLocalName(reference));
          }
        }
      }
      visit(value, term === LINE_ITEM ? lineItem : other);
    }
  }
  return { draft, draftTypes, actions: [...lineItem, ...other] };
}

/**
 * The name an operation reference ends in: `Ns.Container/Import` → `Import`,
 * `Ns.Action(Ns.Type)` → `Action`.
 */
export function operationLocalName(reference: string): string {
  const name = reference.trim().replace(/\(.*\)$/, "");
  return localNameOf(name.slice(name.lastIndexOf("/") + 1));
}

// ---------------------------------------------------------------------------------------------
// Entity set capabilities

export function defaultCapabilities(version: ODataVersion): EntitySetCapabilities {
  return {
    insertable: true,
    updatable: true,
    deletable: true,
    searchable: version === "v4",
    countable: true,
    topSupported: true,
    skipSupported: true,
    addressable: true,
    filterable: true,
    sortable: true,
    requiresFilter: false,
    nonFilterable: [],
    nonSortable: [],
    requiredInFilter: [],
    filterRestrictions: {},
    nonExpandable: [],
    applySupported: false,
  };
}

/** Folds the filter and sort facts written on one property (v2 `sap:*`) into the set's lists. */
export function applyPropertyRestrictions(
  capabilities: EntitySetCapabilities,
  path: string,
  property: PropertyModel,
): void {
  if (property.sortable === false) addUnique(capabilities.nonSortable, [path]);
  if (property.filterable === false) addUnique(capabilities.nonFilterable, [path]);
  if (property.requiredInFilter) addUnique(capabilities.requiredInFilter, [path]);
  if (property.filterRestriction) {
    put(capabilities.filterRestrictions, path, property.filterRestriction);
  }
  if (property.concurrencyToken) {
    capabilities.optimisticConcurrency ??= [];
    addUnique(capabilities.optimisticConcurrency, [path]);
  }
}

type PropertyHandler = (value: AnnotationValue) => boolean;

/** Handles a record property that must be a boolean constant. */
function flag(set: (value: boolean) => void): PropertyHandler {
  return (value) => {
    if (typeof value !== "boolean") return false;
    set(value);
    return true;
  };
}

/**
 * Applies the capability terms found in `annotations` (of an entity set or of an entity type) and
 * returns the keys of the annotations that are now fully represented by `capabilities`.
 *
 * @param navigations the navigation property names of the set's type, for `Expandable: false`.
 */
export function applyCapabilityAnnotations(
  capabilities: EntitySetCapabilities,
  annotations: AnnotationMap,
  navigations: string[],
): string[] {
  const consumed: string[] = [];

  const paths =
    (target: string[]): PropertyHandler =>
    (value) => {
      const list = pathList(value);
      if (list) addUnique(target, list);
      return list !== undefined;
    };
  const record = (term: string, handlers: Record<string, PropertyHandler>): void => {
    const key = `@${Capabilities}.${term}`;
    const value = own(annotations, key);
    if (!isRecord(value)) return;
    let complete = true;
    for (const [name, item] of Object.entries(value)) {
      if (name === "@type") continue;
      const handler = own(handlers, name);
      if (!handler?.(item)) complete = false;
    }
    if (complete) consumed.push(key);
  };
  const term = (key: string, set: (value: boolean) => void): void => {
    const value = own(annotations, key);
    if (typeof value !== "boolean") return;
    set(value);
    consumed.push(key);
  };

  record("InsertRestrictions", {
    Insertable: flag((value) => (capabilities.insertable = value)),
    RequiredProperties: (value) => {
      const list = pathList(value);
      if (list && list.length > 0) addUnique((capabilities.requiredOnInsert ??= []), list);
      return list !== undefined;
    },
  });
  record("UpdateRestrictions", { Updatable: flag((value) => (capabilities.updatable = value)) });
  record("DeleteRestrictions", { Deletable: flag((value) => (capabilities.deletable = value)) });
  // A SearchRestrictions record states search, also without `Searchable` (which then defaults to
  // true): the set is searchable by its metadata, not only by the v4 default.
  if (isRecord(own(annotations, `@${Capabilities}.SearchRestrictions`))) {
    capabilities.searchDeclared = true;
  }
  record("SearchRestrictions", { Searchable: flag((value) => (capabilities.searchable = value)) });
  record("CountRestrictions", { Countable: flag((value) => (capabilities.countable = value)) });
  record("FilterRestrictions", {
    Filterable: flag((value) => (capabilities.filterable = value)),
    RequiresFilter: flag((value) => (capabilities.requiresFilter = value)),
    RequiredProperties: paths(capabilities.requiredInFilter),
    NonFilterableProperties: paths(capabilities.nonFilterable),
    FilterExpressionRestrictions: (value) =>
      Array.isArray(value) &&
      value
        .map((item) => applyFilterExpressionRestriction(capabilities, item))
        .every((understood) => understood),
  });
  record("SortRestrictions", {
    Sortable: flag((value) => (capabilities.sortable = value)),
    NonSortableProperties: paths(capabilities.nonSortable),
  });
  record("ExpandRestrictions", {
    Expandable: flag((value) => {
      if (!value) addUnique(capabilities.nonExpandable, navigations);
    }),
    NonExpandableProperties: paths(capabilities.nonExpandable),
  });
  term(`@${Capabilities}.TopSupported`, (value) => (capabilities.topSupported = value));
  term(`@${Capabilities}.SkipSupported`, (value) => (capabilities.skipSupported = value));

  const concurrency = pathList(own(annotations, TERM.optimisticConcurrency));
  if (concurrency) {
    // Added to what `ConcurrencyMode="Fixed"` properties declared, never replacing it.
    addUnique((capabilities.optimisticConcurrency ??= []), concurrency);
    consumed.push(TERM.optimisticConcurrency);
  }

  for (const [key, draft] of [
    [TERM.draftNode, "node"],
    [TERM.draftRoot, "root"],
  ] as const) {
    const value = own(annotations, key);
    if (!isStated(value)) continue;
    capabilities.draft = draft;
    if (isBareStatement(value)) consumed.push(key);
  }

  const apply = own(annotations, TERM.applySupported);
  if (isStated(apply)) {
    declareApply(capabilities, apply);
    if (isBareStatement(apply)) consumed.push(TERM.applySupported);
  }
  return consumed;
}

/** `Aggregation.ApplySupported` on the container: the default for every entity set (RAP). */
export function applyContainerDefaults(
  capabilities: EntitySetCapabilities,
  annotations: AnnotationMap,
): void {
  for (const term of [TERM.applySupportedDefaults, TERM.applySupported]) {
    const apply = own(annotations, term);
    if (isStated(apply)) declareApply(capabilities, apply);
  }
}

/** Takes over an `ApplySupported`; one that lists no transformations leaves the list before it. */
function declareApply(capabilities: EntitySetCapabilities, apply: AnnotationValue): void {
  capabilities.applySupported = true;
  const listed = isRecord(apply) ? apply.Transformations : undefined;
  if (!Array.isArray(listed)) return;
  if (listed.includes("search")) capabilities.applySearch = true;
  else delete capabilities.applySearch;
}

function applyFilterExpressionRestriction(
  capabilities: EntitySetCapabilities,
  value: AnnotationValue,
): boolean {
  if (!isRecord(value)) return false;
  const path = pathOf(value.Property, true);
  // Older vocabulary versions allowed a collection here.
  const allowed = Array.isArray(value.AllowedExpressions)
    ? value.AllowedExpressions.length === 1
      ? value.AllowedExpressions[0]
      : undefined
    : value.AllowedExpressions;
  const restriction = typeof allowed === "string" ? own(FILTER_RESTRICTIONS, allowed) : undefined;
  if (path === undefined || path === "__proto__" || !restriction) return false;
  capabilities.filterRestrictions[path] = restriction;
  return Object.keys(value).every(
    (name) => name === "Property" || name === "AllowedExpressions" || name === "@type",
  );
}

/** A tagging annotation is present and not explicitly switched off. */
function isStated(value: AnnotationValue | undefined): value is AnnotationValue {
  return value !== undefined && value !== null && value !== false;
}

/** The annotation says nothing beyond "yes". */
function isBareStatement(value: AnnotationValue): boolean {
  return value === true || (isRecord(value) && Object.keys(value).length === 0);
}
