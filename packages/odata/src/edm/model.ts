import type { PlanOperation } from "../emit/types";
import type { ODataVersion } from "./version";

/**
 * The normalized, version-neutral model of one OData service, as produced from its `$metadata`
 * document. Everything above the `edm/` layer works on this model and never on raw EDMX.
 *
 * The model is plain JSON: no classes, no maps, no functions, no cycles. It can be snapshot-tested,
 * cached, and shipped to a browser in place of the XML.
 *
 * Names: a "qualified name" is `<SchemaNamespace>.<Name>` with the namespace written in full (schema
 * aliases are resolved while parsing).
 */
export interface ServiceModel {
  version: ODataVersion;
  /** The `Version` attribute of `edmx:Edmx` as written (`1.0`, `4.0`, `4.01`). */
  edmxVersion: string;
  /**
   * Who produced the document, when it can be told. `sap` for an SAP Gateway or RAP service;
   * absent otherwise (CAP and other servers included, even when they use SAP vocabularies or
   * imitate Gateway metadata). Hosts use it to pick the default dialect.
   *
   * - v2: `sap` when the document declares the SAP data namespace
   *   (`http://www.sap.com/Protocols/SAPData`, under any prefix, on any element) and does not
   *   carry a CAP marker. CAP's v2 output declares that namespace too; its markers are a
   *   schema-level `Org.OData.Core.V1.Links` annotation with an `href` at `https://cap.cloud.sap`,
   *   or an `edmx:Reference` whose `Uri` is a public vocabulary address
   *   (`https://sap.github.io/odata-vocabularies/…`,
   *   `https://oasis-tcs.github.io/odata-vocabularies/…`). SAP Gateway references vocabularies
   *   too, but serves them from its own catalog service, so a reference as such is not a marker.
   * - v4: `sap` when a schema namespace of the document starts with `com.sap.gateway.` or an
   *   `edmx:Include` alias starts with `SAP__`.
   */
  vendor?: "sap";
  /** Schemas declared in this document (not the referenced vocabularies). */
  schemas: SchemaInfo[];
  /** Qualified name of the entity container, when the document has one. */
  container?: string;
  /** Keyed by qualified name. */
  entityTypes: Record<string, EntityTypeModel>;
  /** Keyed by qualified name. */
  complexTypes: Record<string, ComplexTypeModel>;
  /** Keyed by qualified name. */
  enumTypes: Record<string, EnumTypeModel>;
  /** v4 `TypeDefinition`s, keyed by qualified name. */
  typeDefinitions: Record<string, TypeDefinitionModel>;
  /** Keyed by entity set name (container-local). */
  entitySets: Record<string, EntitySetModel>;
  /** v4 singletons, keyed by name. */
  singletons: Record<string, SingletonModel>;
  /** Functions and actions, bound and unbound, imported or not. */
  operations: OperationModel[];
  /** `edmx:Reference` elements: other documents this one points to. */
  references: ReferenceModel[];
  /** Annotations targeting the container or a schema. */
  annotations: AnnotationMap;
  /**
   * Annotations whose target is not an element of this model, keyed by the target path with
   * aliases resolved (`<Namespace>.<Type>/<Property>`, `<Namespace>.<Enum>/<Member>`,
   * `<Namespace>.<Operation>(<types>)/$ReturnType`, …). Absent when there are none.
   *
   * Two kinds of target end up here: elements of another document (a RAP value-help service
   * annotates the properties of the service it serves through the `SAP__ParentService` alias, and
   * that is where its `Common.ValueListMapping` lives), and elements of this document the model
   * has no annotation map for (enum members beyond their label, return types, binding parameters,
   * properties reached through a path).
   */
  detachedAnnotations?: Record<string, DetachedAnnotations>;
  /**
   * The value-help services the value lists of this service are in (v4
   * `Common.ValueListReferences`, as SAP RAP serves value helps), keyed by the name a
   * {@link ValueListModel.service} gives. Absent until `mergeValueHelps` added the documents the
   * references point to.
   */
  valueHelpServices?: Record<string, ValueHelpServiceModel>;
  /**
   * What the generator built this model from, written into the model module: the hosts compare
   * the live documents with it (the fast path) and plan the live model the same way. Absent on a
   * model the parser gives.
   */
  build?: ServiceModelBuild;
  /**
   * How the generated types declare what this model holds, where it alone would not tell: written
   * by `pruneModel` (so into the model module, and into its value-help services), taken by
   * `planService`, so that a part of a service plans to the declarations the whole gave. Absent
   * when there is nothing to tell, as on a model the parser gives.
   */
  declarations?: ServiceModelDeclarations;
}

/** See {@link ServiceModel.declarations}. */
export interface ServiceModelDeclarations {
  /**
   * The declarations not named after their element's local name, by qualified type name, entity
   * set name or operation (as messages name it): two schemas had a type of the name, or another
   * declaration had taken it.
   */
  names?: Record<string, string>;
  /**
   * The entity types of which this model holds one entity set of several: each set has an
   * interface of its own that extends the type's.
   */
  shared?: string[];
}

/** See {@link ServiceModel.build}. */
export interface ServiceModelBuild {
  /** The name the types were generated with (`@db.space`). */
  service: string;
  /** The entity sets the generation was limited to; absent: all of them. */
  entitySets?: string[];
  /** The operations the generation left out (the plugin's `operations`); absent: none named. */
  operations?: { exclude: string[] };
  /**
   * The operations the generation selected (`ServicePlan.operations`): what the hosts offer on
   * the fast path. Absent: they plan the model for them.
   */
  selected?: PlanOperation[];
  /**
   * The language the documents were saved in (the plugin's `language`), asked for with every
   * metadata read. Absent: none was named.
   */
  language?: string;
  /** `metadataDigest` of the saved `$metadata`. */
  metadata: string;
  /**
   * For every value-help reference of the full model (`valueHelpReferences`), the
   * `metadataDigest` of the document the generator read; `null` when it read none.
   */
  valueHelps: Record<string, string | null>;
}

/** See {@link ServiceModel.valueHelpServices}. */
export interface ValueHelpServiceModel {
  /**
   * The root of the value-help service relative to the root of the service that references it:
   * the reference URL of the first property that names the service, without `/$metadata`
   * (`../../srvd_f4/sap/country_vh/0001;ps='…';va='…'`). Its entity sets are read there.
   */
  path: string;
  /** The service model of its `$metadata`, without the annotations it holds for other services. */
  model: ServiceModel;
}

/** See {@link ServiceModel.detachedAnnotations}. */
export interface DetachedAnnotations {
  /**
   * `Common.ValueList` / `Common.ValueListMapping` on the target, normalized exactly like
   * {@link PropertyModel.valueLists}.
   */
  valueLists: ValueListModel[];
  /** The remaining annotations. */
  annotations: AnnotationMap;
}

export interface SchemaInfo {
  namespace: string;
  alias?: string;
}

export interface ReferenceModel {
  uri: string;
  includes: { namespace: string; alias?: string }[];
}

// ---------------------------------------------------------------------------------------------
// Types

/** Edm primitive type names without the `Edm.` prefix. */
export type EdmPrimitive =
  | "Binary"
  | "Boolean"
  | "Byte"
  | "Date"
  | "DateTime"
  | "DateTimeOffset"
  | "Decimal"
  | "Double"
  | "Duration"
  | "Guid"
  | "Int16"
  | "Int32"
  | "Int64"
  | "SByte"
  | "Single"
  | "Stream"
  | "String"
  | "Time"
  | "TimeOfDay"
  | "Geography"
  | "Geometry"
  | "Untyped";

/**
 * A reference to a type.
 *
 * - `primitive`: `name` is an {@link EdmPrimitive}. Geo subtypes (`Edm.GeographyPoint`, …) collapse
 *   to `Geography` / `Geometry`; an unknown `Edm.*` name becomes `Untyped`.
 * - `complex` / `enum` / `typeDefinition` / `entity`: `name` is the qualified name, a key of the
 *   matching record in {@link ServiceModel}.
 */
export type TypeRef =
  | { kind: "primitive"; name: EdmPrimitive }
  | { kind: "complex" | "enum" | "typeDefinition" | "entity"; name: string };

/** Type facets, as written on a property, parameter or return type. */
export interface TypeFacets {
  maxLength?: number;
  /** v2 `FixedLength`. */
  fixedLength?: boolean;
  precision?: number;
  /** `variable` is v4 `Scale="variable"` and v2 `sap:variable-scale="true"`. */
  scale?: number | "variable" | "floating";
  unicode?: boolean;
  srid?: string;
}

export interface TypedElement extends TypeFacets {
  type: TypeRef;
  /** `Collection(...)`. */
  collection: boolean;
  nullable: boolean;
}

export interface EntityTypeModel {
  /** Qualified name. */
  name: string;
  /** Name without the namespace. */
  localName: string;
  /** Qualified name of the base type, when declared. Inherited members are NOT copied down. */
  baseType?: string;
  abstract?: boolean;
  /** v4 `OpenType`. */
  open?: boolean;
  /** v2 `m:HasStream` / v4 `HasStream`: the entity is a media entity. */
  hasStream?: boolean;
  /** Key property names, in declaration order. Empty when inherited or absent. */
  key: string[];
  /** Structural properties, keyed by name, in declaration order. */
  properties: Record<string, PropertyModel>;
  /** Navigation properties, keyed by name, in declaration order. */
  navigations: Record<string, NavigationModel>;
  /** `sap:label` / `Common.Label` on the type, or `UI.HeaderInfo.TypeName`. */
  label?: string;
  /** `UI.HeaderInfo.TypeNamePlural`. */
  labelPlural?: string;
  /** `Common.SemanticKey`: property names. */
  semanticKey?: string[];
  /**
   * The type holds the input parameters of a parameterized view: an entity is one set of
   * parameter values (`Partners(YEAR='2023')`), and the rows are read through a navigation of it
   * (`Partners(YEAR='2023')/Set`). Only a v2 document says so (`sap:semantics="parameters"`); a v4
   * type is never marked. Nothing can be written to such an entity set.
   */
  parameters?: true;
  /** Annotations on the type that were not folded into a field above. */
  annotations: AnnotationMap;
}

export interface ComplexTypeModel {
  name: string;
  localName: string;
  baseType?: string;
  abstract?: boolean;
  open?: boolean;
  properties: Record<string, PropertyModel>;
  navigations: Record<string, NavigationModel>;
  label?: string;
  annotations: AnnotationMap;
}

export interface EnumTypeModel {
  name: string;
  localName: string;
  /** Edm integer type holding the value; `Int32` by default. */
  underlyingType: EdmPrimitive;
  isFlags: boolean;
  members: { name: string; value?: number; label?: string }[];
  annotations: AnnotationMap;
}

export interface TypeDefinitionModel extends TypeFacets {
  name: string;
  localName: string;
  underlyingType: EdmPrimitive;
  annotations: AnnotationMap;
}

// ---------------------------------------------------------------------------------------------
// Properties

export interface PropertyModel extends TypedElement {
  name: string;
  defaultValue?: string;

  /** `sap:label` / `Common.Label`, else `Org.OData.Display.V1.DisplayName`. */
  label?: string;
  /** `sap:heading` / `Common.Heading`: short column header. */
  heading?: string;
  /** `sap:quickinfo` / `Common.QuickInfo`. */
  quickInfo?: string;
  /** `Core.Description` (SAP CAP's doc comments). */
  description?: string;

  /**
   * The property is server-maintained and never written by a client (`Core.Computed`,
   * `sap:creatable="false"` with `sap:updatable="false"`, a static `Common.FieldControl`
   * `ReadOnly` on a property that is no key).
   */
  computed: boolean;
  /**
   * A client may give a value on create and update; a create that leaves it out gets one the
   * service computes (`Core.ComputedDefaultValue`, which CAP puts on every `cuid` key). Unlike
   * {@link computed}, the property is written when the payload has it.
   */
  computedDefault?: boolean;
  /** Writable on create only (`Core.Immutable`, `sap:updatable="false"` alone). */
  immutable: boolean;
  /** Writable on update only (`sap:creatable="false"` alone). */
  updateOnly: boolean;

  /**
   * This amount or quantity is measured in the unit held by another property (`sap:unit`,
   * `Measures.ISOCurrency`, `Measures.Unit`). `path` is that property's name (or path).
   */
  unit?: { kind: "currency" | "unit"; path: string };
  /** What this property itself holds (`sap:semantics`, `Common.IsCurrency`, `Common.IsUnit`, …). */
  semantics?: PropertySemantics;
  /** The property holding the human-readable text for this code (`sap:text`, `Common.Text`). */
  text?: { path: string; arrangement?: TextArrangement };
  /** `sap:display-format="UpperCase"` / `Common.IsUpperCase`. */
  upperCase?: boolean;
  /** `sap:display-format="NonNegative"` / `Common.IsDigitSequence`: numeric text (NUMC). */
  digitSequence?: boolean;
  /** `UI.MultiLineText`: a text shown on several lines. */
  multiLineText?: boolean;
  /** `sap:display-format="Date"` on a v2 `Edm.DateTime`: a calendar date with no time part. */
  dateOnly?: boolean;
  /** `sap:field-control` / `Common.FieldControl`. */
  fieldControl?: FieldControl;
  /** `Validation.Minimum`, with `Validation.Exclusive`. */
  minimum?: ValueBound;
  /** `Validation.Maximum`, with `Validation.Exclusive`. */
  maximum?: ValueBound;
  /** `sap:visible="false"` / `UI.Hidden`. */
  hidden?: boolean;
  /** v2 `ConcurrencyMode="Fixed"`: the property takes part in the ETag. */
  concurrencyToken?: boolean;
  /** `sap:aggregation-role` / `Analytics.Dimension` / `Analytics.Measure`. */
  aggregationRole?: "dimension" | "measure";

  /**
   * Type-level filter and sort facts written on the property itself (v2 `sap:*` attributes). The
   * authoritative, per-entity-set view is {@link EntitySetCapabilities}, which already includes
   * these; they are kept here for complex types and for entity types with no set.
   */
  sortable?: boolean;
  filterable?: boolean;
  requiredInFilter?: boolean;
  filterRestriction?: FilterRestriction;

  /**
   * Value lists attached to the property, the default (unqualified) one first.
   * Empty when there are none or when they are only referenced (see `valueListReferences`).
   */
  valueLists: ValueListModel[];
  /**
   * The value list is a short fixed set, to be shown as a dropdown
   * (`sap:value-list="fixed-values"`, `Common.ValueListWithFixedValues`).
   */
  valueListFixed?: boolean;
  /**
   * v4 `Common.ValueListReferences`: URLs (relative to the `$metadata` URL) of `$metadata`
   * documents that hold the value list mappings for this property. Resolved outside the parser,
   * by `mergeValueHelps`, which moves the mappings of the first one into `valueLists`.
   */
  valueListReferences?: string[];
  /**
   * Set by `mergeValueHelps` when the first of `valueListReferences` gave the property no value
   * list: why (the document was not given or could not be read, it holds no mapping for the
   * property, …).
   */
  valueListReferenceProblem?: string;
  /**
   * v2 `sap:value-list="standard"` with no `Common.ValueList` in this document: the mapping lives
   * in a separate annotation document and is not available from `$metadata` alone.
   */
  valueListExternal?: boolean;

  /** Annotations on the property that were not folded into a field above. */
  annotations: AnnotationMap;
}

export type PropertySemantics =
  | "currency-code"
  | "unit-of-measure"
  | "email"
  | "tel"
  | "url"
  | "language"
  | "timezone"
  | "fiscal-year"
  | "calendar-year"
  | "year-month"
  | "year-month-day";

export type TextArrangement = "TextFirst" | "TextLast" | "TextOnly" | "TextSeparate";

export type FilterRestriction = "single-value" | "multi-value" | "interval";

/** Static value, or the path of the property holding the dynamic field-control code. */
export interface FieldControl {
  static?: "Mandatory" | "Optional" | "ReadOnly" | "Inapplicable" | "Hidden";
  path?: string;
}

/**
 * A bound of the values a property or parameter takes (`Validation.Minimum`,
 * `Validation.Maximum`): a number, or text (a date, a number no JS number holds exactly).
 * `exclusive`: the bound itself is not allowed (`Validation.Exclusive`).
 */
export interface ValueBound {
  value: number | string;
  exclusive?: true;
}

// ---------------------------------------------------------------------------------------------
// Navigation

export interface NavigationModel {
  name: string;
  /** Qualified name of the target entity type. */
  target: string;
  /** To-many. */
  collection: boolean;
  /** To-one navigation that may be empty (v2 multiplicity `0..1`, v4 `Nullable` not false). */
  nullable: boolean;
  /** v4 `Partner`: name of the opposite navigation on the target type. */
  partner?: string;
  /** v4 `ContainsTarget`. */
  containsTarget?: boolean;
  /**
   * Referential constraint, normalized so that `property` is on THIS type and `referencedProperty`
   * on the target type, whichever side is the dependent. Empty when the service declares none.
   */
  constraints: { property: string; referencedProperty: string }[];
  /**
   * Which side holds the foreign key: `local` when this type's properties reference the target's
   * key, `target` when the target's properties reference this type's key. Absent with no
   * constraint.
   */
  dependent?: "local" | "target";
  /** v2 only: qualified association name and the role of the target end. */
  association?: { name: string; toRole: string; fromRole: string };
  label?: string;
  annotations: AnnotationMap;
}

// ---------------------------------------------------------------------------------------------
// Container

export interface EntitySetModel {
  name: string;
  /** Qualified name of the entity type. */
  entityType: string;
  /** Navigation property path → target entity set name (v2 association sets, v4 bindings). */
  navigationBindings: Record<string, string>;
  capabilities: EntitySetCapabilities;
  /** `sap:label` on the set. */
  label?: string;
  annotations: AnnotationMap;
}

export interface SingletonModel {
  name: string;
  entityType: string;
  navigationBindings: Record<string, string>;
  annotations: AnnotationMap;
}

/**
 * What an entity set allows, with v2 `sap:*` attributes (on the set and on the properties of its
 * type) and v4 `Capabilities.*` annotations normalized into one shape. A field is the service's
 * statement when present; when the service says nothing, the default below applies.
 */
export interface EntitySetCapabilities {
  /** Default `true`. `sap:creatable`, `Capabilities.InsertRestrictions.Insertable`. */
  insertable: boolean;
  /** Default `true`. `sap:updatable`, `Capabilities.UpdateRestrictions.Updatable`. */
  updatable: boolean;
  /** Default `true`. `sap:deletable`, `Capabilities.DeleteRestrictions.Deletable`. */
  deletable: boolean;
  /**
   * Free-text search. Default `false` on v2 (`sap:searchable`), `true` on v4 unless
   * `Capabilities.SearchRestrictions.Searchable` is false.
   */
  searchable: boolean;
  /**
   * The metadata states `searchable` itself (`sap:searchable`, a
   * `Capabilities.SearchRestrictions` record, whose `Searchable` defaults to true); absent where
   * it is the version's default. A service created with `search: false` keeps search only where
   * this is set.
   */
  searchDeclared?: true;
  /** Default `true`. `sap:countable`, `Capabilities.CountRestrictions.Countable`. */
  countable: boolean;
  /**
   * Default `true`. `sap:pageable`, `Capabilities.TopSupported`. Advisory: reads send `$top`
   * anyway (SAP Gateway honours it on sets marked `sap:pageable="false"`).
   */
  topSupported: boolean;
  /** Default `true`. `sap:pageable`, `Capabilities.SkipSupported`. Advisory, as `topSupported`. */
  skipSupported: boolean;
  /** `sap:addressable="false"`: the set cannot be queried directly, only reached by navigation. */
  addressable: boolean;
  /** Default `true`. `Capabilities.FilterRestrictions.Filterable`. */
  filterable: boolean;
  /** Default `true`. `Capabilities.SortRestrictions.Sortable`. */
  sortable: boolean;
  /**
   * `sap:requires-filter`, `Capabilities.FilterRestrictions.RequiresFilter`. Advisory: reads are
   * sent without a filter all the same (SAP Gateway answered most of them).
   */
  requiresFilter: boolean;
  /** Property paths that cannot be used in `$filter`. */
  nonFilterable: string[];
  /** Property paths that cannot be used in `$orderby`. */
  nonSortable: string[];
  /** Property paths that must appear in `$filter` (`sap:required-in-filter`). Advisory too. */
  requiredInFilter: string[];
  /**
   * Property paths a create must give (`Capabilities.InsertRestrictions/RequiredProperties`, as
   * RAP declares `mandatory:create`). Absent when the set lists none.
   */
  requiredOnInsert?: string[];
  /** Property path → the only kind of filter expression allowed on it. */
  filterRestrictions: Record<string, FilterRestriction>;
  /** Navigation property paths that cannot be expanded. */
  nonExpandable: string[];
  /** The service declares it supports `$apply` on this set (`Aggregation.ApplySupported`). */
  applySupported: boolean;
  /** That declaration lists the transformation `search` (`Transformations`). Absent when not. */
  applySearch?: true;
  /**
   * How optimistic concurrency is declared: property paths forming the ETag
   * (`Core.OptimisticConcurrency`, v2 `ConcurrencyMode="Fixed"`). Absent when not declared;
   * an empty array means "ETag in use, properties not named" (CAP and other services). On an SAP
   * service (`ServiceModel.vendor`) an empty list is dropped: RAP and Gateway declare it on sets
   * whose entities carry no ETag.
   */
  optimisticConcurrency?: string[];
  /** Draft handling is enabled on the set (`Common.DraftRoot` / `Common.DraftNode`). */
  draft?: "root" | "node";
}

// ---------------------------------------------------------------------------------------------
// Operations

export interface OperationModel {
  /** Qualified name for v4 operations; for v2 function imports, the import name. */
  name: string;
  localName: string;
  kind: "function" | "action";
  /**
   * How the operation is invoked. v2 function imports carry it in `m:HttpMethod` (default `GET`);
   * v4 functions are `GET`, actions `POST`.
   */
  httpMethod: "GET" | "POST" | "PUT" | "PATCH" | "MERGE" | "DELETE";
  /** v4 `IsBound`, or v2 `sap:action-for`. */
  bound: boolean;
  /**
   * For a bound operation, the type it is bound to (the first parameter in v4, which is NOT repeated
   * in `parameters`; the `sap:action-for` entity type in v2, whose key parameters stay in
   * `parameters`).
   */
  binding?: { type: TypeRef; collection: boolean };
  parameters: ParameterModel[];
  returnType?: TypedElement;
  /** Entity set the returned entities belong to, when declared. */
  returnEntitySet?: string;
  /** Name under which the operation is exposed in the container (function / action import). */
  importName?: string;
  /** v4 `IsComposable`. */
  composable?: boolean;
  /**
   * v4 `EntitySetPath` of a bound operation: the path, starting with the binding parameter's name,
   * that leads to the entity set of the returned entities.
   */
  entitySetPath?: string;
  /**
   * `sap:label` / `Common.Label`; else the `Label` of a `UI.DataFieldForAction` record that names
   * the operation.
   */
  label?: string;
  /**
   * Whether the operation can be called on an entity, as the service states it:
   *
   * - a path to a Boolean property of the bound entity, segments joined with `.`: v2
   *   `sap:applicable-path`; v4 `Core.OperationAvailable` with its binding parameter left out
   *   (`_it/__OperationControl/Release` → `__OperationControl.Release`). A v4 path that does not
   *   start with the binding parameter is kept as written;
   * - `false`: `Core.OperationAvailable` is the constant `false`.
   *
   * Absent: the service states nothing (or the constant `true`), the operation is available.
   */
  available?: string | false;
  /**
   * `InvocationGrouping` of a `UI.DataFieldForAction` record that names the operation: several
   * calls of it in one changeset (`changeSet`) or each on its own (`isolated`). A record of a
   * `UI.LineItem` (the table's) wins over the others. Absent when no record says.
   */
  grouping?: "isolated" | "changeSet";
  /**
   * A draft lifecycle operation:
   *
   * - named by a member of a `Common.DraftRoot` or `Common.DraftNode` record (`EditAction`,
   *   `AdditionalNewActions`, `ValidationFunction`, …);
   * - else, bound to an entity type with `IsActiveEntity`: named `…Resume` (RAP's resume, which
   *   the records seldom name), or, on a type no draft record is on, named with an SAP draft
   *   suffix (`Edit`, `Activate`, `Preparation`, `Validation`).
   *
   * Limitation, also for `label` and `grouping`: a record names an operation by its local or
   * import name. The binding in a reference (`Ns.Action(Ns.Type)`) and the set a draft record is
   * on are not compared, so every operation of that name takes the record's facts.
   */
  draft?: true;
  annotations: AnnotationMap;
}

export interface ParameterModel extends TypedElement {
  name: string;
  /** v2 `Mode` (`In` by default). */
  mode?: "In" | "Out" | "InOut";
  label?: string;
  /** `Core.OptionalParameter`: a call may leave the parameter out although it is not nullable. */
  optional?: true;
  /** `sap:display-format="Date"` on a v2 `Edm.DateTime`: a calendar date with no time part. */
  dateOnly?: boolean;
  /** `Common.FieldControl`. */
  fieldControl?: FieldControl;
  /** `Validation.Minimum`, with `Validation.Exclusive`. */
  minimum?: ValueBound;
  /** `Validation.Maximum`, with `Validation.Exclusive`. */
  maximum?: ValueBound;
  annotations: AnnotationMap;
}

// ---------------------------------------------------------------------------------------------
// Value lists

export interface ValueListModel {
  /** Annotation qualifier; absent for the default value list. */
  qualifier?: string;
  label?: string;
  /** Entity set holding the values. */
  collectionPath: string;
  /** Service root of that entity set when it is not this service (`CollectionRoot`). */
  collectionRoot?: string;
  /**
   * The value-help service the entity set is in, a key of
   * {@link ServiceModel.valueHelpServices}: the list came from a `Common.ValueListReferences`
   * document. Absent for a list of this service.
   */
  service?: string;
  searchSupported: boolean;
  parameters: ValueListParameter[];
}

/**
 * One row of a value list mapping.
 *
 * - `In`: the local property's current value filters the list.
 * - `Out`: picking a row writes the list property into the local property.
 * - `InOut`: both.
 * - `DisplayOnly`: an extra column of the list, bound to nothing.
 * - `Constant`: the list is filtered by a fixed value.
 */
export interface ValueListParameter {
  kind: "In" | "Out" | "InOut" | "DisplayOnly" | "Constant";
  /** Property path on the entity carrying the value list. Absent for `DisplayOnly` and `Constant`. */
  localProperty?: string;
  /** Property of the value list entity. */
  valueListProperty: string;
  /** For `Constant`. */
  constant?: string;
}

// ---------------------------------------------------------------------------------------------
// Annotations

/**
 * Annotations of one model element, in the shape of the OData CSDL JSON representation:
 *
 * - key: `@<Full.Vocabulary.Namespace>.<Term>` plus `#<Qualifier>` when qualified, e.g.
 *   `@com.sap.vocabularies.UI.v1.LineItem#Simple`. Vocabulary aliases are resolved to namespaces.
 * - value: an {@link AnnotationValue}.
 *
 * v2 `sap:*` attributes that have no normalized field are kept under the pseudo-namespace `sap`,
 * e.g. `@sap.content-version`, with their string value.
 */
export type AnnotationMap = Record<string, AnnotationValue>;

/**
 * A constant or dynamic annotation expression, CSDL JSON style:
 *
 * - constants: `string`, `number`, `boolean`, `null`
 * - enum member(s): `string` (member names, space-separated for flags, without the type prefix)
 * - collection: array
 * - record: object with property names as keys, optional `@type` (qualified), and nested
 *   annotations under `@…` keys
 * - paths: `{ $Path }`, `{ $PropertyPath }`, `{ $NavigationPropertyPath }`, `{ $AnnotationPath }`
 * - a dynamic expression (`Apply`, `If`, an operator, …): its operands under its name,
 *   `{ $If: [...] }`, `{ $Eq: [...] }`; nothing more is read of it.
 */
export type AnnotationValue =
  | string
  | number
  | boolean
  | null
  | AnnotationValue[]
  | { [key: string]: AnnotationValue };
