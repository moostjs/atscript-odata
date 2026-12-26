---
outline: [2, 3]
---

# `@atscript/odata`: Building Blocks

For a host or a tool of your own, or to see what would be sent. These are the parts the [service engine](./odata#service-engine) and the two hosts are made of; an application does not need them, since [`@atscript/odata-client`](./odata-client) and [`@atscript/db-odata`](./db-odata) already use them.

| For                                                                               | Exports                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Metadata](#metadata): read a `$metadata` document                                | [`parseMetadata`](#parsemetadata), [`odataVersionFromEdmx`](#odataversionfromedmx), [`mergeValueHelps`](#mergevaluehelps), [`valueHelpReferences`](#valuehelpreferences), [`valueHelpTarget`](#valuehelptarget)                                                                                                                             |
| [Types at runtime](#types-at-runtime): build the annotated types, print the files | [`buildServiceTypes`](#buildservicetypes), [`buildTypes`](#buildtypes), [`planService`](#planservice), [`printAs`](#printas), [`printModelModule`](#printmodelmodule), [`printControllersModule`](#printcontrollersmodule), [`opsLayout`](#opslayout), [`pruneModel`](#prunemodel), [`ServiceModelDeclarations`](#servicemodeldeclarations) |
| [Dialects](#dialects)                                                             | [`dialectFor`](#dialectfor), [`defaultDialectName`](#defaultdialectname), [`resolveDialect`](#resolvedialect), [`ODataDialectName`](#odatadialectname), [`ODataDialect`](#odatadialect), [`ProtocolContext`](#protocolcontext)                                                                                                              |
| [Capabilities and write rules](#capabilities-and-write-rules)                     | [`describeEntitySet`](#describeentityset), [`EntitySetDescription`](#entitysetdescription), [`describeField`](#describefield), [`FieldDescription`](#fielddescription), [`aggregateFunctions`](#aggregatefunctions), [`writeRefusal`](#writerefusal), [`allowedWrites`](#allowedwrites)                                                     |
| [Read planning](#read-planning)                                                   | `readSpecFromUniquery`, `planRead`, `buildReadRequest`, `buildCountRequest`                                                                                                                                                                                                                                                                 |
| [Aggregation planning](#aggregation-planning)                                     | `aggregateSpecFromUniquery`, `planAggregate`, `readAggregateRow`, `emptyAggregateRow`                                                                                                                                                                                                                                                       |
| [Write planning](#write-planning)                                                 | `planCreate`, `planUpdate`, `planReplace`, `planDelete`, `buildCreateRequest`, `buildUpdateRequest`, `buildReplaceRequest`, `buildDeleteRequest`, `readWriteResponse`, `parseEntityKey`                                                                                                                                                     |
| [Operation planning](#operation-planning)                                         | `planOperation`, `buildOperationRequest`, `readOperationResponse`                                                                                                                                                                                                                                                                           |
| [Codecs](#codecs)                                                                 | `formatLiteral`, `quoteString`, `formatKey`, `formatEntityPath`, `encodePathSegment`, `keyProperties`, `structuredMembers`, `decodeValue`, `encodeValue`, `decodeEntity`, `encodeEntity`, `readCollection`, `readEntity`, `readCount`                                                                                                       |
| [Declared fields](#declared-fields)                                               | `declaredFields`, `declaredSelect`, `keepDeclared`, `dropHidden`, `rowShapeOf`, `shapeRows`, `hidesFields`                                                                                                                                                                                                                                  |
| [Transport](#transport)                                                           | `createTransport`, `parseErrorBody`, `parseSapMessages`, `encodeQueryValue`, `encodeQueryName`, `headersKey`, `credentialHeaders`, `withLocale`, `DEFAULT_BATCH_PARTS`                                                                                                                                                                      |
| [Annotation and emitter internals](#annotation-and-emitter-internals)             | `ANNOTATIONS`, `annotationDef`, `annotationValue`, `annotationsMetadata`, `PLAN_PRIMITIVES`                                                                                                                                                                                                                                                 |
| [Annotations](#annotations) of the generated models                               | [`ODATA_ANNOTATIONS`](#odata-annotations), [`ODataAnnotationDef`](#odataannotationdef)                                                                                                                                                                                                                                                      |
| [Model and plan types](#model-and-plan-types)                                     | `ServiceModel`, `ServicePlan` and the types they are made of, [`ServiceModelBuild`](#servicemodelbuild)                                                                                                                                                                                                                                     |

A type that belongs to one of them is declared in its entry. What a value looks like on the Atscript side, and what "an SAP® service" means here, is on the [first page](./odata) of the package.

## Metadata

### `parseMetadata`

```ts
function parseMetadata(xml: string, options?: ParseMetadataOptions): ServiceModel;

interface ParseMetadataOptions {
  /** Called for everything the parser tolerated instead of failing on. */
  onWarning?: (warning: ParseWarning) => void;
}

interface ParseWarning {
  code: ParseWarningCode;
  message: string;
}

type ParseWarningCode =
  | "unresolved-annotation-target"
  | "unresolved-navigation"
  | "unresolved-operation-import"
  | "unresolved-type";
```

Parses a `$metadata` document (EDMX, OData v2 or v4) into the normalized, version-neutral [`ServiceModel`](#model-and-plan-types). Unknown elements and attributes are ignored. Throws `Error` for input that is not EDMX, has no `Schema`, or declares an EDMX version other than 1.0, 4.0 or 4.01. The hosts parse the live document only on the slow path of a [live source](./odata#createodatasource): when it matches the saved one, nothing is parsed.

### `odataVersionFromEdmx`

```ts
function odataVersionFromEdmx(edmxVersion: string): ODataVersion;

type ODataVersion = "v2" | "v4";
```

Maps the `Version` attribute of `edmx:Edmx` to the protocol generation: `1.0` is v2, `4.0` and `4.01` are v4.

### `mergeValueHelps`

```ts
function mergeValueHelps(
  model: ServiceModel,
  documents: Record<string, ValueHelpDocument | undefined>,
): ServiceModel;

type ValueHelpDocument = string | { error: string; status?: number };
```

Adds the value lists of `Common.ValueListReferences` documents (SAP RAP value-help services) to a model and returns a new model; the given one is unchanged. The documents are keyed by the reference as the `$metadata` writes it; one that could not be read says why (`error`) and with which HTTP status it was answered (`status`, `0` for no answer). A property whose first reference's document is missing, unreadable or holds no mapping keeps no value list and says why in `valueListReferenceProblem`; nothing fails. The plugin and the hosts do this for you. See [Value helps](/guide/value-helps).

### `valueHelpReferences`

```ts
function valueHelpReferences(model: ServiceModel): string[];
```

The value-help documents a model needs: the first `Common.ValueListReferences` URL of every property that has no value list of its own, each once, in model order.

### `valueHelpTarget`

```ts
function valueHelpTarget(reference: string): ValueHelpTarget | undefined;

interface ValueHelpTarget {
  /** The root of the value-help service relative to the referencing service's root. */
  path: string;
  /** Its name in ServiceModel.valueHelpServices: the path without matrix parameters. */
  key: string;
}
```

Where a value-list reference leads; `undefined` when it is no URL of a `$metadata` document.

## Types at runtime

The plugin writes `.as` files at build time. These functions build the same annotated types in memory: what a [live source](./odata#createodatasource) uses for runtime-only mode (a registration without `model`) and, on the slow path, to rebuild the generated classes in place.

### `buildServiceTypes`

```ts
function buildServiceTypes(
  model: ServiceModel,
  options: PlanOptions,
): { types: BuiltTypes; plan: ServicePlan };

interface PlanOptions {
  /** Service name, written as @db.space on every entity set interface. */
  service: string;
  /** Limit to these entity sets and what their interfaces reference. Default: all. */
  entitySets?: string[];
  /** Operations left out: import, local or qualified names. Drafts are always left out. */
  operations?: { exclude?: string[] };
}

type BuiltTypes = Record<string, TAtscriptAnnotatedType>;
```

Plans a service and builds its types: `planService` then `buildTypes`. The types are those the Atscript compiler produces from the `.as` file the plugin writes for the same model, the operation types (`<Name>Params`) included; `plan.skipped` lists what they leave out, `plan.operations` the [selected operations](./odata#selectoperations).

```ts
import { buildServiceTypes, createODataService, parseMetadata } from "@atscript/odata";

const model = parseMetadata(xml);
const service = createODataService({
  model,
  baseUrl: "https://host/sap/opu/odata/sap/ZDEMO_ORDERS_SRV",
});
const { types } = buildServiceTypes(model, { service: "sales" });
// types.Order, types.Customer, ...
```

### `buildTypes`

```ts
function buildTypes(plan: ServicePlan, options?: BuildTypesOptions): BuiltTypes;

interface BuildTypesOptions {
  /** Existing declarations to build into, by name: the classes of a compiled module. */
  into?: Record<string, unknown>;
}
```

Builds the annotated types of a plan. Without `into`, each call builds new type objects. With `into`, a declaration of the plan that has an annotated type of its name there is rebuilt in place (the same object, its own metadata replaced), as the compiled module fills its classes; one without gets a new object. References between the declarations (foreign keys, navigations, value helps) point to the returned objects. A live source builds into the generated module on the slow path.

### `planService`

```ts
function planService(model: ServiceModel, options: PlanOptions): ServicePlan;
```

Decides what to emit for a service: interfaces, aliases, their properties, types and annotations, and what is left out. Every mapping decision of the generator is taken here; `printAs` and `buildTypes` only render the plan.

### `printAs`

```ts
function printAs(
  plan: ServicePlan,
  options?: { notes?: readonly string[]; source?: string },
): string;
```

Writes a plan as Atscript source: the `.as` file the plugin writes, including the trailing list of what the types cannot express. `notes` are lines of the trailer after that list, each written as `// Note: …` (the plugin adds one when a service names no `language`). `source` is the path of the saved `$metadata` from the written file (`./sales.xml`), which the header names. The same plan and notes always give the same text.

### `printModelModule`

```ts
function printModelModule(
  model: ServiceModel,
  service: string,
  options?: PrintModelOptions,
): string;

interface PrintModelOptions {
  /** The plan the .as file was printed from: its operations become the ops handles. */
  plan?: ServicePlan;
  /** How the module imports the .as file, type-only ("./sales.as"). Required with a plan that has operations. */
  types?: string;
  /** The saved $metadata file, relative to the module ("./sales.xml"): named in the header. */
  source?: string;
}
```

Writes a model as the TypeScript module the plugin writes (`export const model: ServiceModel`, also the default export). The model is held as JSON text and parsed when the module loads, a parse marked pure. With a `plan`, the module also exports `ops`: an [`ODataOperationRef`](./odata#odataoperationref) per selected operation with its `paramsType`, typed by the declarations of `types`, imported type-only as a namespace (`import type * as T`), so no declaration name of the service collides with the module's own. The plugin sets `model.build` before it writes the module (see [`ServiceModelBuild`](#servicemodelbuild)).

### `printControllersModule`

```ts
function printControllersModule(
  plan: ServicePlan,
  model: ServiceModel,
  options: PrintControllersOptions,
): PrintedControllers;

interface PrintControllersOptions {
  /** How the module imports the .as file ("./sales.as"). */
  types: string;
  /** How the module imports the model module ("./sales.model.gen"), for the ops handles. */
  model: string;
  /** Entity sets whose base extends ODataTableController; the others ODataReadableController. */
  writable?: readonly string[];
  /** The saved $metadata file, relative to the module ("./sales.xml"): named in the header. */
  source?: string;
}

interface PrintedControllers {
  text: string;
  /** Every db action of the set bases. */
  actions: PrintedAction[];
  /** Every route of the operations base. */
  operations: PrintedRoute[];
}
interface PrintedAction {
  entitySet: string;
  route: string; // below the controller's prefix: actions/<Name>
  operation: string; // as the engine calls it
  level: "rows" | "table";
}
interface PrintedRoute {
  route: string; // below the controller's prefix: the import name
  operation: string;
}
```

Writes the controllers module of a Moost server, as the plugin's `controllers` option does: a base per entity set with operations bound to its type (`<EntitySet>Base`, its db actions `op_<Name>` at `actions/<Name>`, with Moost DB's decorators and [`@ODataOperation`](./moost-odata#odataoperation)) and, when the service has unbound operations, its operations base (`<Service>OperationsBase`, a POST route `<Name>` each). `model` is the model the plan was made of: the operations' grouping and the sets' required filters come from it. See [Operations on a Moost Server](/guide/operations-server#the-controllers-module).

### `opsLayout`

```ts
function opsLayout(plan: Pick<ServicePlan, "operations">): OpsLayout;

interface OpsLayout {
  /** Unbound operations, keyed by import name. */
  unbound: { key: string; op: PlanOperation }[];
  /** Bound operations by entity set: the set's key, and each operation's key by local name. */
  sets: { entitySet: string; key: string; entries: { key: string; op: PlanOperation }[] }[];
}
```

Where each selected operation stands in the model module's `ops`: an unbound one by import name, a bound one under its entity set by local name, `_` appended to a taken name (the entity sets claim their keys first). A bound operation's key is also the name of its db action, on a Moost server's generated base and in the browser client. Pass a plan, or `{ operations: operationsOf(connection) }` for what a connection runs.

### `ServiceModelDeclarations`

```ts
interface ServiceModelDeclarations {
  /** Declarations not named after their element: by qualified type name, entity set or operation. */
  names?: Record<string, string>;
  /** Entity types of which this model holds one entity set of several. */
  shared?: string[];
}
```

Written by [`pruneModel`](#prunemodel), read by [`planService`](#planservice): a model limited to some entity sets gives the declarations the whole service gave. `Orders` stays an interface of its own beside `Order` when the service has a second set of the type that was left out, and a type keeps the schema in its name when the other type of that name was left out. Absent when there is nothing to tell.

### `pruneModel`

```ts
function pruneModel(model: ServiceModel, options?: PruneModelOptions): ServiceModel;

interface PruneModelOptions {
  /** Limit to these entity sets and their closure, as planService does. */
  entitySets?: string[];
  /** Operations left out, as planService takes them. */
  operations?: { exclude?: string[] };
}
```

A smaller model for shipping to a browser: limited to a selection of entity sets and without raw annotations. Its operations are exactly the [selected ones](./odata#selectoperations): no draft lifecycle operation, none excluded, none the plan lists as skipped. The result is self-consistent, and it plans to the same declarations as the given model with the same selection; the given model is unchanged. The plugin applies it to the model module.

## Dialects

### `dialectFor`

```ts
function dialectFor(model: Pick<ServiceModel, "vendor">, name?: ODataDialectName): ODataDialect;
```

The dialect to use for a service: the preset named, else the one the model fits. This is what the engine applies when `dialect` is not given.

### `defaultDialectName`

```ts
function defaultDialectName(model: Pick<ServiceModel, "vendor">): ODataDialectName;
```

`"sap"` for a document an SAP Gateway or RAP service produced (`model.vendor === "sap"`), `"standard"` for every other service, SAP CAP included.

### `resolveDialect`

```ts
function resolveDialect(name?: ODataDialectName): ODataDialect;
```

The switches of a preset, as a fresh object. Without a name it answers the `standard` preset, as `dialectFor` does for a model that is no SAP document; use `dialectFor` to follow the model.

### `ODataDialectName`

```ts
type ODataDialectName = "sap" | "standard";
```

### `ODataDialect`

```ts
interface ODataDialect {
  caseInsensitive: "ignore" | "tolower";
  emptyStringIsNull: boolean;
  v2NumericSuffixes: boolean;
  v4SearchTerm: "raw" | "phrase";
  v2OperationContentType: boolean;
}
```

| Switch                   | `sap`      | `standard`  | Decides                                                                                                                |
| ------------------------ | ---------- | ----------- | ---------------------------------------------------------------------------------------------------------------------- |
| `caseInsensitive`        | `"ignore"` | `"tolower"` | How a case-insensitive pattern is sent: as written (upper-cased for upper-case-only fields), or wrapped in `tolower()` |
| `emptyStringIsNull`      | `true`     | `false`     | `$exists` on a string also tests `''` (ABAP character fields are never null)                                           |
| `v2NumericSuffixes`      | `false`    | `true`      | v2 numeric literals carry `L` / `M` / `d` / `f`                                                                        |
| `v4SearchTerm`           | `"raw"`    | `"phrase"`  | v4 `$search` sends the term as typed, or as one quoted phrase                                                          |
| `v2OperationContentType` | `false`    | `true`      | A v2 function import that is no `GET` declares `Content-Type: application/json`                                        |

Presets only: there are no partial overrides. See [Dialects and vendors](/guide/dialects).

### `ProtocolContext`

```ts
interface ProtocolContext {
  version: ODataVersion;
  dialect: ODataDialect;
}
```

What a codec or planning function needs to know about the service: `service.context`.

## Capabilities and write rules

### `describeEntitySet`

```ts
function describeEntitySet(
  model: ServiceModel,
  entitySet: string,
  ctx: ProtocolContext,
): EntitySetDescription;
```

The set-level facts a host's metadata is built from: what a read may ask for, the key and the key properties it can be sorted by, the navigations, the writes the service declares, draft, optimistic concurrency and aggregation. Throws `ODataQueryError` `UNKNOWN_ENTITY_SET`.

### `describeField`

```ts
function describeField(
  model: ServiceModel,
  target: FieldTarget,
  path: string,
  ctx: ProtocolContext,
): FieldDescription;

type FieldTarget = string | { entityType: string };
```

What a read may do with one property path: whether it can be filtered, sorted and grouped by, and with which operators. "Yes" here is exactly "the read planner accepts it". An unknown path is described as `unknown` with nothing allowed; it does not throw. An unknown entity set or type throws `ODataQueryError` `UNKNOWN_ENTITY_SET`.

### `writeRefusal`

```ts
function writeRefusal(
  set: Pick<
    EntitySetDescription,
    | "name"
    | "addressable"
    | "draft"
    | "draftRefused"
    | "parameters"
    | "insertable"
    | "updatable"
    | "deletable"
  >,
  write: EntitySetWrite,
): ODataWriteError | undefined;

type EntitySetWrite = "insert" | "update" | "delete";
```

Why a write is refused on an entity set, as an `ODataWriteError` (`NOT_ADDRESSABLE`, `DRAFT_NOT_SUPPORTED`, `NOT_INSERTABLE`, `NOT_UPDATABLE`, `NOT_DELETABLE`), or `undefined` when it is allowed. The one rule the engine, the browser client and the Moost server refuse writes by. It reads eight facts of the set's [`describeEntitySet`](#describeentityset) description: pass the description, or just those. A draft-enabled set also refuses the writes its `draftRefused` names (`DRAFT_NOT_SUPPORTED`, with the reason), and every write when `draftRefused` is missing.

### `allowedWrites`

```ts
function allowedWrites(set: EntitySetDescription): Record<EntitySetWrite, boolean>;
```

The writes a host may offer: those `writeRefusal` does not refuse. The browser client's meta and `ODataTableController`'s `/meta` list exactly these in `crud`.

### `EntitySetDescription`

```ts
interface EntitySetDescription {
  name: string;
  entityType: string;
  /** Readable from the service root; otherwise only through an expansion. */
  addressable: boolean;
  filterable: boolean;
  sortable: boolean;
  searchable: boolean;
  countable: boolean;
  /** Functions of a grouped read; empty when the set cannot be aggregated. */
  aggregateFns: AggregateFunction[];
  /** false: the set can search and be aggregated, but not in one read. */
  aggregateSearch?: false;
  /** Advisory: reads are sent without the filter. */
  requiresFilter: boolean;
  requiredFilters: string[];
  /** On a draft-enabled set, the business key: no IsActiveEntity, no DraftUUID. */
  key: string[];
  /** The key properties the set can be sorted by: what paged reads are ordered by. */
  sortableKey: string[];
  navigations: NavigationDescription[];
  /** Creates allowed; for a draft-enabled node, by its parent navigation (NavigationRestrictions). */
  insertable: boolean;
  updatable: boolean;
  deletable: boolean;
  /** Draft-enabled (Common.DraftRoot / DraftNode): saved rows read, writes through the draft steps. */
  draft?: "root" | "node";
  /** The writes of a draft-enabled set its draft steps cannot carry, each with why. */
  draftRefused?: Partial<Record<EntitySetWrite, string>>;
  /** Optimistic concurrency: present when declared (an empty list declares it without properties). */
  optimisticConcurrency?: string[];
  /** Holds the parameters of a parameterized view. */
  parameters: boolean;
}

interface NavigationDescription {
  name: string;
  target: string;
  collection: boolean;
  expandable: boolean;
  /** $some / $none can be used on it (v4, and the set allows it). */
  filterable: boolean;
}
```

### `FieldDescription`

```ts
interface FieldDescription {
  path: string;
  kind: "property" | "navigation" | "unknown";
  property?: PropertyModel;
  navigation?: NavigationModel;
  filterable: boolean;
  sortable: boolean;
  groupable: boolean;
  /** Operators the query layer can translate for this property on this OData version. */
  filterOps: FieldOperator[];
  /** filterOps narrowed by the service's filter restriction: what a filter UI should offer. */
  allowedFilterOps: FieldOperator[];
  filterRestriction?: FilterRestriction;
  /** Advisory, not enforced. */
  requiredInFilter: boolean;
  caseInsensitivePatterns: boolean;
}

type FieldOperator =
  | "$eq"
  | "$ne"
  | "$gt"
  | "$gte"
  | "$lt"
  | "$lte"
  | "$in"
  | "$nin"
  | "$exists"
  | "$regex"
  | "$some"
  | "$none";
```

### `aggregateFunctions`

```ts
function aggregateFunctions(set: EntitySetModel, model: ServiceModel): AggregateFunction[];
```

The functions a grouped read of the set may use: none on OData v2, without `Aggregation.ApplySupported` or on a set that is not addressable; `sum`, `min`, `max`, `avg` on an SAP service; all six on any other.

## Requests and answers

Each function takes the model and the [`ProtocolContext`](#protocolcontext) (`service.context`) explicitly and does no I/O unless noted.

### Read planning

```ts
function readSpecFromUniquery(
  entitySet: string,
  query: Uniquery | undefined,
  options?: ReadSpecOptions,
): ReadSpec;
function planRead(spec: ReadSpec, model: ServiceModel, ctx: ProtocolContext): ReadPlan;
function buildReadRequest(spec: ReadSpec, model: ServiceModel, ctx: ProtocolContext): ODataRequest;
function buildCountRequest(spec: ReadSpec, model: ServiceModel, ctx: ProtocolContext): ODataRequest;

interface ReadSpecOptions {
  model?: ServiceModel; // needed for an exclusion $select; knows the currency or unit of an amount
  ignoreControls?: string[]; // controls the host handles itself
}
interface ReadPlan {
  request: ODataRequest;
  target: ReadTarget;
  related?: RelatedFilter[]; // filters on to-one expansions, which the request does not hold
}
interface RelatedFilter {
  path: string[]; // the navigations from the entity set read
  entitySet: string; // where the related rows live: the set to ask
  key: string[];
  filter: FilterExpr;
}
interface ReadTarget {
  entityType: string;
  entitySet: string;
  single: boolean;
}
```

| Export                 | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `readSpecFromUniquery` | Converts a Uniquery (`filter`, `$select`, `$sort`, `$skip`, `$limit`, `$count`, `$search`, `$with`) into a `ReadSpec`; refuses grouping controls with `UNSUPPORTED_CONTROL` and a `$sort` direction other than `1` or `-1` with `INVALID_VALUE`. With `options.model`, an amount or quantity the `$select` names brings its currency or unit, not in a `$with` entry. An exclusion `$select` (`{ "Address.City": 0 }`) becomes the properties that are left, needs `options.model`, and is refused for an unknown name (`UNKNOWN_PROPERTY`) and for a member of a complex value the service reads as a whole, unless the value itself is left out too (`UNSUPPORTED_CONTROL`). |
| `planRead`             | The request of a read and what its answer holds; throws `ODataQueryError`. A filter on a to-one expansion is in `related`: ask that entity set by key which of the related rows match. `createODataService` does it for you.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `buildReadRequest`     | The request of `planRead` alone; refuses a filter on a to-one expansion (`UNSUPPORTED_EXPAND`), which one request cannot hold.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `buildCountRequest`    | The `/$count` request of a read.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

### Aggregation planning

```ts
function aggregateSpecFromUniquery(
  entitySet: string,
  query: Uniquery | undefined,
  options?: { ignoreControls?: readonly string[] },
): AggregateSpec;
function planAggregate(
  spec: AggregateSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
): AggregatePlan;
function readAggregateRow(
  item: Record<string, unknown>,
  plan: AggregatePlan,
  model: ServiceModel,
  ctx: ProtocolContext,
): Record<string, unknown>;
function emptyAggregateRow(plan: AggregatePlan): Record<string, unknown>;

interface AggregatePlan {
  request?: ODataRequest; // absent when nothing needs asking
  empty?: "rows" | "groups";
  target: { entityType: string; entitySet: string };
  groupBy: string[];
  columns: AggregateColumn[];
}
interface AggregateColumn {
  alias: string;
  odata: string;
  type: CodecType;
}
```

| Export                      | Does                                                                                                                                                                                                                        |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `aggregateSpecFromUniquery` | Converts db-client's `aggregate()` query into an `AggregateSpec`.                                                                                                                                                           |
| `planAggregate`             | The `$apply` request and how its rows decode; refuses with `UNSUPPORTED_AGGREGATE` what the set cannot answer, with `INVALID_VALUE` a `sum` / `avg` of what is no number and a `$having` or `$sort` key outside the groups. |
| `readAggregateRow`          | Decodes one row of the answer under the caller's aliases.                                                                                                                                                                   |
| `emptyAggregateRow`         | The one row an ungrouped read answers over no matching row (counts `0`, the rest `null`).                                                                                                                                   |

### Write planning

```ts
function planCreate(
  spec: CreateSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): WritePlan;
function planUpdate(
  spec: UpdateSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): WritePlan;
function planReplace(
  spec: UpdateSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): WritePlan;
function planDelete(
  spec: DeleteSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): WritePlan;
function buildCreateRequest(
  spec: CreateSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): ODataRequest;
function buildUpdateRequest(
  spec: UpdateSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): ODataRequest;
function buildReplaceRequest(
  spec: UpdateSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): ODataRequest;
function buildDeleteRequest(
  spec: DeleteSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): ODataRequest;
function readWriteResponse(
  response: ODataResponse,
  target: WriteTarget,
  model: ServiceModel,
  ctx: ProtocolContext,
): WriteResult;
function parseEntityKey(
  url: string,
  entityType: string,
  model: ServiceModel,
  ctx: ProtocolContext,
): Record<string, unknown> | undefined;

interface CreateSpec {
  entitySet: string;
  data: Record<string, unknown>;
}
interface UpdateSpec {
  entitySet: string;
  key: Record<string, unknown>;
  data: Record<string, unknown>;
  /** Sent as If-Match; "*" overwrites whatever is there. Without it no If-Match is sent. */
  etag?: string;
}
type DeleteSpec = Omit<UpdateSpec, "data">;
interface WriteTarget {
  entityType: string;
  entitySet: string;
}
interface WritePlan {
  request: ODataRequest;
  target: WriteTarget;
  dropped: string[];
  nothingToSend?: true;
}
```

| Export                               | Does                                                                                    |
| ------------------------------------ | --------------------------------------------------------------------------------------- |
| `planCreate`, `buildCreateRequest`   | `POST` of an entity; related entities in the payload are created with it (deep insert). |
| `planUpdate`, `buildUpdateRequest`   | `MERGE` (v2) or `PATCH` (v4) of the given properties.                                   |
| `planReplace`, `buildReplaceRequest` | `PUT` of the whole entity.                                                              |
| `planDelete`, `buildDeleteRequest`   | `DELETE` of one entity.                                                                 |
| `readWriteResponse`                  | Reads the answer of a create, update or replace: the entity, its ETag, its key.         |
| `parseEntityKey`                     | Reads a key from a `Location` / `OData-EntityId` URL.                                   |

The planners drop what may not be written and list it in `dropped`; they throw `ODataWriteError` when the model refuses the write ([`writeRefusal`](#writerefusal)). On v4 an entity of a type that takes part in inheritance (a base type, or a type derived from it in the model) carries `"@odata.type": "#Namespace.Type"` first, the related entities of a deep insert too; `nothingToSend` does not count it.

### Operation planning

```ts
function planOperation(
  spec: OperationSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): OperationPlan;
function buildOperationRequest(
  spec: OperationSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): ODataRequest;
function readOperationResponse(
  response: ODataResponse,
  operation: OperationModel,
  model: ServiceModel,
  ctx: ProtocolContext,
): OperationResult;

interface OperationPlan {
  request: ODataRequest;
  operation: OperationModel;
}
```

Plan and read the call of a v2 function import or a v4 function or action (`ODataService.call` uses them). [`runOperation`](./odata#runoperation) is the typed, validated runner over the operation types.

- A v2 function import is called at the service root under every dialect. With `bound`, the key of the entity fills the parameters of the same names the call does not give.
- A parameter name the operation does not declare: on v2 it is sent after the declared ones, untyped (a number or a boolean bare, a string quoted, `null`); any other value is refused with `INVALID_VALUE`, and a name starting with `$` or `sap-` (a query option of the service) with `UNKNOWN_PARAMETER`. On v4 it is refused with `UNKNOWN_PARAMETER`.
- A parameter that is neither nullable nor optional (`ParameterModel.optional`, from `Core.OptionalParameter`), or whose field control is `Mandatory`, is required: leaving it out is refused with `MISSING_PARAMETER`.
- A nullable parameter left out of a v4 function call is sent as `null` (`TopCustomers(count=3,region=null)`): the parameters in the URL say which overload is called. One with `Core.OptionalParameter` is left out, and so are a collection (OData knows no null collection) and any nullable parameter of an action or a v2 function import. `null` for a collection parameter of an action goes out as `[]`.
- `readOperationResponse` throws [`ODataPayloadError`](./odata-errors#odatapayloaderror) for an answer that does not fit the declared result: an entity or a collection of entities that is none, and on v4 a primitive value or a collection without its `{ "value": … }` envelope (control information alone is no value). A v4 null result, `@odata.null: true` (`@null` in 4.01) as services built on ODataLib send it, is `null` (an entity result none). The Moost server answers it `502` `STORE_FAILED`, the browser client a `TransportError`, as any payload that is no OData.

### Codecs

```ts
function formatLiteral(
  value: unknown,
  type: CodecType,
  ctx: ProtocolContext,
  model?: ServiceModel,
): string;
function quoteString(text: string): string;
function formatKey(
  entityType: string | EntityTypeModel,
  key: Record<string, unknown>,
  model: ServiceModel,
  ctx: ProtocolContext,
): string;
function formatEntityPath(
  entitySet: string,
  entityType: string | EntityTypeModel,
  key: Record<string, unknown>,
  model: ServiceModel,
  ctx: ProtocolContext,
): string;
function encodePathSegment(segment: string): string;
function keyProperties(entityType: string | EntityTypeModel, model: ServiceModel): PropertyModel[];
function decodeValue(
  wire: unknown,
  type: CodecType,
  ctx: ProtocolContext,
  model?: ServiceModel,
): unknown;
function encodeValue(
  value: unknown,
  type: CodecType,
  ctx: ProtocolContext,
  model?: ServiceModel,
): unknown;
function decodeEntity(
  wire: unknown,
  entityTypeName: string,
  model: ServiceModel,
  ctx: ProtocolContext,
): DecodedEntity;
function encodeEntity(
  data: Record<string, unknown>,
  entityTypeName: string,
  model: ServiceModel,
  ctx: ProtocolContext,
): Record<string, unknown>;
function readCollection(body: unknown, ctx: ProtocolContext): CollectionPayload;
function readEntity(body: unknown, ctx: ProtocolContext): Record<string, unknown> | undefined;
function readCount(body: unknown, ctx?: ProtocolContext): number;
function structuredMembers(
  name: string,
  kind: "entity" | "complex",
  model: ServiceModel,
): StructuredMembers | undefined;

type CodecType = TypedElement & { dateOnly?: boolean };
interface DecodedEntity {
  data: Record<string, unknown>;
  etag?: string;
  counts?: Record<string, number>;
  /** The expansions the service sent only a first page of, each with its paging link. */
  partial?: PartialExpansion[];
}
interface PartialExpansion {
  path: string[];
  target: string;
  rows: unknown[];
  link: string;
}
interface CollectionPayload {
  items: Record<string, unknown>[];
  count?: number;
  nextLink?: string;
}
interface StructuredMembers {
  name: string;
  kind: "entity" | "complex";
  properties: Record<string, PropertyModel>;
  navigations: Record<string, NavigationModel>;
  key: string[];
}
```

| Export                                      | Does                                                                             |
| ------------------------------------------- | -------------------------------------------------------------------------------- |
| `formatLiteral`, `quoteString`              | A value as a version-aware OData literal (v2 `guid'…'`, `datetime'…'`; v4 bare). |
| `formatKey`, `formatEntityPath`             | A key predicate `(K1=v1,K2=v2)`, and `EntitySet(…)` ready for a request path.    |
| `encodePathSegment`                         | Percent-encodes one path segment, keeping key predicate punctuation readable.    |
| `keyProperties`, `structuredMembers`        | Key properties and the members of a type with its base types folded in.          |
| `decodeValue`, `encodeValue`                | One value between the wire and its Atscript-side form.                           |
| `decodeEntity`, `encodeEntity`              | One entity, with control information stripped and expansions unwrapped.          |
| `readCollection`, `readEntity`, `readCount` | The envelopes of v2 and v4 responses.                                            |

### Declared fields

```ts
interface DeclaredFields {
  fields: ReadonlyMap<string, DeclaredFields | null>; // null: a value handed on whole
  relations: ReadonlyMap<string, DeclaredFields>;
  hidden: ReadonlySet<string>;
  veiled: ReadonlySet<string>; // optional nested objects that hold a hidden field
}
function declaredFields(type: TAtscriptAnnotatedType, sealed?: readonly string[]): DeclaredFields;
function declaredSelect(
  declared: DeclaredFields,
  model: ServiceModel,
  entityType: string,
  leftOut: "hidden" | "undeclared",
): string[] | undefined;
function keepDeclared(value: unknown, declared: DeclaredFields, expanded?: readonly string[]): void;
function dropHidden(value: unknown, declared: DeclaredFields, payload?: boolean): void;
function hidesFields(declared: DeclaredFields): boolean;

interface RowShape {
  projection?: string[][]; // the paths a row keeps, in segments; absent: everything
  omitted?: string[][]; // paths a row goes without
  declared?: DeclaredFields;
  relations?: { nav: string; shape: RowShape }[];
}
function rowShapeOf(spec: Pick<ReadSpec, "select" | "expand">, kept?: readonly string[]): RowShape;
function shapeRows(rows: Record<string, unknown>[], shape: RowShape): Record<string, unknown>[];
```

What an annotated type declares of an entity, and how a host keeps its rows to it.

| Export           | Does                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `declaredFields` | The stored fields and the navigations of a type; `@db.ignore` fields, and those with an annotation of `sealed` (`db.writeOnly`), are `hidden`.                                                                                                                                                                                                                                                                 |
| `declaredSelect` | The `$select` of a read of a type that leaves properties of the entity out; `undefined` when it leaves none out. `hidden` counts only hidden fields, `undeclared` also properties the type lacks and the generator would have emitted.                                                                                                                                                                         |
| `keepDeclared`   | Takes every undeclared member but the version token out of a row or rows, in place, nested ones too. `expanded` names the navigations kept as they are; without it each declared navigation is cut by its target type. An optional object that holds a hidden field and shows nothing without it is missing in the row, also where the service sent `null`: `{}` would tell that the hidden field has a value. |
| `dropHidden`     | Takes only the hidden fields out, in place, at any depth, and an optional object that shows nothing without them, as `keepDeclared` does. With `payload`, for rows that are written, the object stays as it was given.                                                                                                                                                                                         |
| `rowShapeOf`     | What the rows of a read hold: the paths its `select` names, at every level, and in the rows of the read itself the fields of `kept` (the key, the version token).                                                                                                                                                                                                                                              |
| `shapeRows`      | The rows cut to a shape, the related rows to theirs. Both hosts cut their rows with it: a service sends more than it was asked for (the key, a complex value as a whole on v2).                                                                                                                                                                                                                                |
| `hidesFields`    | Whether a hidden field can be anywhere in a row of the type, related rows included.                                                                                                                                                                                                                                                                                                                            |

### Transport

```ts
function createTransport(options: ODataTransportOptions): ODataTransport;
function parseErrorBody(body: unknown, contentType?: string): ParsedErrorBody;
function parseSapMessages(headers: Record<string, string>): ODataMessage[] | undefined;
function encodeQueryValue(value: string): string;
function encodeQueryName(name: string): string;
function headersKey(headers: Record<string, string> | undefined): string;
function credentialHeaders(headers: Record<string, string> | undefined): Record<string, string>;
function withLocale<I extends { headers?: Record<string, string> }>(
  init: I,
  locale: string | undefined,
): I;

interface ODataTransport {
  readonly root: string;
  readonly version: ODataVersion | undefined;
  readonly dialect: ODataDialect;
  readonly session?: ODataSession;
  readonly csrf?: boolean;
  readonly headersPerCall?: boolean;
  send(request: ODataRequest, init?: ODataSendInit): Promise<ODataResponse>;
  fetchMetadata(init?: ODataSendInit, language?: string): Promise<string>;
  url(request: ODataRequest): string;
  sendBatch(items: ODataBatchItem[], init?: ODataSendInit): Promise<ODataBatchOutcome[][]>;
}
interface ODataTransportOptions {
  baseUrl: string;
  version?: ODataVersion;
  dialect: ODataDialect;
  // fetch, headers, credentials, csrf, session, query, merge, batch: see ODataServiceTransportOptions
}
type ODataBatchItem = { request: ODataRequest } | { changeset: ODataRequest[] };
type ODataBatchOutcome = { ok: true; response: ODataResponse } | { ok: false; error: ODataError };
const DEFAULT_BATCH_PARTS = 100;
interface ODataRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "MERGE" | "DELETE" | "HEAD";
  path: string; // relative to the service root, percent-encoded
  query?: [name: string, value: string][];
  headers?: Record<string, string>;
  body?: unknown;
}
interface ODataResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  messages?: ODataMessage[];
}
interface ParsedErrorBody {
  message?: string;
  code?: string;
  target?: string;
  severity?: string;
  /** v4: @Core.ContentID of the error itself. */
  contentId?: string;
  details: ODataMessage[];
}
```

| Export                                | Does                                                                                                                                                                         |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createTransport`                     | The HTTP transport of one service: CSRF fetch and one retry, cookies in the call's session, error parsing into `ODataError`. The engine creates one for you.                 |
| `parseErrorBody`                      | Reads an error body of any shape: OData v2 JSON and XML, v4 JSON, other JSON, HTML, text.                                                                                    |
| `parseSapMessages`                    | Reads the `sap-message` (v2) or `sap-messages` (v4) response header.                                                                                                         |
| `encodeQueryValue`, `encodeQueryName` | Percent-encode a raw query option value or name.                                                                                                                             |
| `headersKey`                          | The headers of a call as one comparable text (names in lower case, sorted): calls with the same key may share one `$batch` request, which carries one set.                   |
| `credentialHeaders`                   | The headers of a call that may say who calls: all but `Accept-Language` and trace headers (`traceparent`, `tracestate`, `x-request-id`, `x-correlation-id`, `sap-passport`). |
| `withLocale`                          | `init` with the locale as `Accept-Language`, unless its headers name one (they win) or there is none: how both hosts send the locale.                                        |

`fetchMetadata` reads `$metadata` and resolves with the XML text, sent without version headers. With a `language` it asks for the document in it, as the query option `sap-language` (over one of the `query` option) and as `Accept-Language` (over one of the headers). It rejects with `ODataError` `unexpected-content` for an answer that is not XML.

`sendBatch` sends requests as one OData `$batch` and resolves one array of outcomes per item, in order: each the response `send` would resolve with, or the `ODataError` it would reject with, judged by the same rules (statuses, `sap-message`, ETags, `412`). A `changeset` item is applied by the service all or nothing. [`service.batch()`](./odata#odatabatch) is the typed API over it, which auto-batching and the browser client's `createBatch()` send through.

```ts
const transport = createTransport({ baseUrl, version: "v2", dialect: resolveDialect("sap") });
const [[page], [release, confirm]] = await transport.sendBatch(
  [
    { request: { method: "GET", path: "Orders", query: [["$top", "20"]] } },
    {
      changeset: [
        { method: "MERGE", path: "Orders('1')", body: { Status: "R" } },
        { method: "POST", path: "ConfirmOrder", query: [["OrderID", "'1'"]] },
      ],
    },
  ],
  { session },
);
if (!release.ok) console.log(release.error.message, release.error.changeset); // { size: 2 }
```

- The body is multipart/mixed on v2 and v4. The parts' request lines are relative to the service root and carry the `query` option; their headers are what a single call sends for itself (`Accept`, `If-Match`, a body's `Content-Type` and `Content-Length` in UTF-8 bytes) plus the call's `Accept-Language`. Credentials, cookies and the CSRF token go on the `$batch` request only; an `Accept`, `Content-Type` or `Prefer` in the call's headers does not reach it, the `$batch` request sets its own.
- The `$batch` request counts as a write: the CSRF token is fetched and, on `403` + `Required`, fetched again and the batch sent once more.
- v4 gives every changeset request a Content-ID and matches the answers by it; it sends `Prefer: odata.continue-on-error`, and requests a service still leaves unanswered in a complete answer are sent again in a further `$batch`. v2 sends no Content-ID and matches by position. The Content-IDs are the transport's, numbered per `$batch`: a request cannot refer to another one by Content-ID (`$1`).
- An answer that ends early on v2, or is cut off before its end, sends nothing again: each request it leaves without a part fails with `unexpected-content`, since it may have run.
- A changeset the service refused as a whole gives its error to every request in it, with `changeset` set; on v4 each request's `details` are the messages that name its Content-ID, and those that name none.
- More than `batch.maxParts` requests go out as several batches, one after the other; a changeset is never split.
- It rejects when the `$batch` request fails as a whole before any request has an answer: the network, `401`, a malformed body, a login page, a token still refused after the retry; `hint: "batch-unsupported"` for `404`, `405` and `501`. A further batch of the same `sendBatch` call that fails so gives its error to every item not answered yet, sent or not; a failure that is no `ODataError` (a `headers` hook that threw) is wrapped in one, kind `network`, with the original as `cause`.

`ODataTransportOptions` takes the options listed at [`ODataServiceTransportOptions`](./odata#odataservicetransportoptions), with `dialect` as an `ODataDialect` object and an optional `version`.

### Annotation and emitter internals

```ts
const ANNOTATIONS: { [key: string]: AnnotationDef }; // every annotation a plan may hold
type AnnotationKey = keyof typeof ANNOTATIONS;
function annotationDef(key: string): AnnotationDef;
function annotationValue(
  annotation: PlanAnnotation,
  resolveRef?: (name: string) => unknown,
): unknown;
function annotationsMetadata(
  annotations: PlanAnnotation[],
  resolveRef?: (name: string) => unknown,
): Map<string, unknown>;
const PLAN_PRIMITIVES: Record<PlanPrimitive, PlanPrimitiveDef>;

interface AnnotationDef {
  args: readonly AnnotationArgDef[];
  shape: "flag" | "value" | "object";
  multiple?: boolean;
  append?: boolean;
  passedWhenReferred: boolean;
}
interface AnnotationArgDef {
  name: string;
  type: PlanArg["type"];
  optional?: boolean;
  description?: string;
  userText?: boolean;
}
interface PlanPrimitiveDef {
  designType: "string" | "number" | "boolean" | "decimal" | "long";
  tags: string[];
  annotations: PlanAnnotation[];
}
```

How the runtime builder stores annotations and primitives the way the Atscript compiler does. `ANNOTATIONS` restates the specs of every annotation a plan may emit (`@odata.*`, and those of Atscript core, `@atscript/db` and `@atscript/ui` it uses).

## Annotations

### `ODATA_ANNOTATIONS`

```ts
const ODATA_ANNOTATIONS: {
  "odata.valueHelpService": ODataAnnotationDef; // on an interface
};
```

The `@odata.*` annotations the generated models carry: protocol facts no existing Atscript annotation holds. The plugin declares them (see [`odataAnnotations`](./odata-plugin#odataannotations)).

| Annotation                    | On        | Holds                                                                                                                                    |
| ----------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `@odata.valueHelpService '…'` | interface | The entity set is in a value-help service of the service (v4 `Common.ValueListReferences`), named by its root without matrix parameters. |

What each annotation of the generated types means, these and Atscript's own: [Annotations at a Glance](/guide/annotations).

Everything else is an annotation of Atscript DB or Atscript UI: the entity set is the interface's `@db.table`, and the service's name its `@db.space` (the space a Moost server registers with `provideDbSpace(space, name)`).

The operation types (`<Name>Params`) carry none of these: they are plain Atscript interfaces (`@meta.label`, `@expect.*`, `@db.column.precision`, `?`); an operation's facts stay in the service model.

### `ODataAnnotationDef`

```ts
interface ODataAnnotationDef extends AnnotationDef {
  description: string;
  /** Atscript source lines showing the annotation in use. */
  example: string[];
  nodeType: ("interface" | "prop" | "type")[];
}
```

## Model and plan types

The service model is plain JSON: no classes, maps, functions or cycles. It can be snapshot-tested, cached and shipped to a browser in place of the XML. Names are qualified (`<Namespace>.<Name>`) with schema aliases resolved.

| Type                    | Holds                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ServiceModel`          | One service: `version`, `vendor` (`"sap"` for Gateway and RAP), entity, complex and enum types, type definitions, entity sets, singletons, operations, references, annotations, `valueHelpServices`, in a model module `build` ([`ServiceModelBuild`](#servicemodelbuild)), and in a pruned model `declarations` ([`ServiceModelDeclarations`](#servicemodeldeclarations)). |
| `ValueHelpServiceModel` | A value-help service: its `path` relative to the service root and its own `model`.                                                                                                                                                                                                                                                                                          |
| `DetachedAnnotations`   | Value lists and annotations whose target is not an element of this model.                                                                                                                                                                                                                                                                                                   |
| `SchemaInfo`            | A schema namespace and its alias.                                                                                                                                                                                                                                                                                                                                           |
| `ReferenceModel`        | An `edmx:Reference` and its includes.                                                                                                                                                                                                                                                                                                                                       |
| `EdmPrimitive`          | Edm primitive type names without `Edm.`.                                                                                                                                                                                                                                                                                                                                    |
| `TypeRef`               | A primitive by name, or a complex, enum, type definition or entity type by qualified name.                                                                                                                                                                                                                                                                                  |
| `TypeFacets`            | `maxLength`, `fixedLength`, `precision`, `scale`, `unicode`, `srid`.                                                                                                                                                                                                                                                                                                        |
| `TypedElement`          | A `TypeRef` with facets, `collection` and `nullable`.                                                                                                                                                                                                                                                                                                                       |
| `EntityTypeModel`       | Key, properties, navigations, base type, label, parameters flag.                                                                                                                                                                                                                                                                                                            |
| `ComplexTypeModel`      | Properties and navigations of a complex type.                                                                                                                                                                                                                                                                                                                               |
| `EnumTypeModel`         | Members with values and labels.                                                                                                                                                                                                                                                                                                                                             |
| `TypeDefinitionModel`   | A v4 type definition over a primitive.                                                                                                                                                                                                                                                                                                                                      |
| `PropertyModel`         | One property with label, heading, quick info, computed / immutable / update-only marks, unit or currency, text, semantics, field control, value bounds, value lists.                                                                                                                                                                                                        |
| `PropertySemantics`     | `currency-code`, `unit-of-measure`, `email`, `tel`, `url`, `language`, `timezone`, and calendar semantics.                                                                                                                                                                                                                                                                  |
| `TextArrangement`       | `TextFirst`, `TextLast`, `TextOnly`, `TextSeparate`.                                                                                                                                                                                                                                                                                                                        |
| `FilterRestriction`     | `single-value`, `multi-value`, `interval`.                                                                                                                                                                                                                                                                                                                                  |
| `FieldControl`          | A static field-control value, or the path of the property holding it.                                                                                                                                                                                                                                                                                                       |
| `ValueBound`            | `Validation.Minimum` or `Validation.Maximum`: the bound, a number or text (a date, a number no JS number holds exactly), and `exclusive` from `Validation.Exclusive`.                                                                                                                                                                                                       |
| `NavigationModel`       | Target, cardinality, referential constraints, partner, containment.                                                                                                                                                                                                                                                                                                         |
| `EntitySetModel`        | Entity type, navigation bindings, capabilities, label.                                                                                                                                                                                                                                                                                                                      |
| `SingletonModel`        | A v4 singleton.                                                                                                                                                                                                                                                                                                                                                             |
| `EntitySetCapabilities` | Insert, update, delete, search (`searchable`, and `searchDeclared` where the metadata states it rather than the version's default: what `search: false` keeps), count, paging, per-property filter and sort, filter restrictions, `$apply`, optimistic concurrency, draft.                                                                                                  |
| `OperationModel`        | A function or action, bound or unbound, with parameters and return type; its label (also from a `UI.DataFieldForAction`), `available` (a path of the bound entity, or `false`), `grouping` (`isolated` or `changeSet`) and `draft` (a draft lifecycle operation).                                                                                                           |
| `ParameterModel`        | One operation parameter, with its label, `optional` (`Core.OptionalParameter`), `dateOnly` (v2 `sap:display-format="Date"` on an `Edm.DateTime`), field control and value bounds.                                                                                                                                                                                           |
| `ValueListModel`        | One value list: collection path, parameters, search support, label, value-help service.                                                                                                                                                                                                                                                                                     |
| `ValueListParameter`    | `In`, `Out`, `InOut`, `DisplayOnly` or `Constant`.                                                                                                                                                                                                                                                                                                                          |
| `AnnotationMap`         | Annotations not folded into a field, keyed by term.                                                                                                                                                                                                                                                                                                                         |
| `AnnotationValue`       | An annotation value in CSDL JSON shape.                                                                                                                                                                                                                                                                                                                                     |

### `ServiceModelBuild`

```ts
interface ServiceModel {
  // … the members above
  /** What the generator built this model from; absent on a model the parser gives. */
  build?: ServiceModelBuild;
  /** How the generated types declare what this model holds, where it alone would not tell. */
  declarations?: ServiceModelDeclarations;
}

interface ServiceModelBuild {
  /** The name the types were generated with (@db.space). */
  service: string;
  /** The entity sets the generation was limited to; absent: all of them. */
  entitySets?: string[];
  /** The operations the generation left out (the plugin's `operations`); absent: none named. */
  operations?: { exclude: string[] };
  /** The operations the generation selected; absent: the hosts plan the model for them. */
  selected?: PlanOperation[];
  /** The language the documents were saved in (the plugin's `language`). */
  language?: string;
  /** metadataDigest of the saved $metadata. */
  metadata: string;
  /** For every value-help reference, the digest of the document the generator read; null: none. */
  valueHelps: Record<string, string | null>;
}
```

The build record the plugin writes into the model of a model module. The app never writes it. A [live source](./odata#createodatasource) compares the live documents with these digests (the fast path), plans the live model with the same `service`, `entitySets` and `operations`, offers the operations in `selected` on the fast path, and reads the metadata in `language`.

The plan types describe what the generator emits (see [`planService`](#planservice)):

| Type             | Holds                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ServicePlan`    | `service`, `version`, `aliases`, `interfaces`, `operations` and `skipped`.                                                                                                                                                                                                                                                                                                                    |
| `PlanOperation`  | A selected operation: its `<Name>Params` `type`, the `operation` name the engine calls, `localName`, `binding`, `level` (`rows` / `table`), `entitySets`, `keyParameters` (v2 rows: filled by the row's key), `available` (rows: the availability path a row is checked by, a path to a Boolean of the entity, `.` between segments), `result`. Its other facts stay on its `OperationModel`. |
| `PlanInterface`  | One interface: name, `extends`, type-level annotations, own properties, source.                                                                                                                                                                                                                                                                                                               |
| `PlanAlias`      | One named type alias (an enumeration).                                                                                                                                                                                                                                                                                                                                                        |
| `PlanProp`       | One property: name, optional flag, type, annotations.                                                                                                                                                                                                                                                                                                                                         |
| `PlanType`       | A primitive, a reference (with a path for a chain reference), an array or a literal union.                                                                                                                                                                                                                                                                                                    |
| `PlanPrimitive`  | The Atscript primitives a plan uses (`string`, `string.uuid`, `decimal`, `number.int.int32`, …).                                                                                                                                                                                                                                                                                              |
| `PlanAnnotation` | One annotation occurrence: key and positional arguments.                                                                                                                                                                                                                                                                                                                                      |
| `PlanArg`        | One argument: string, number, boolean, reference or value-help filter.                                                                                                                                                                                                                                                                                                                        |
| `PlanCondition`  | One condition of a value-help filter: equal to a literal or to a host field.                                                                                                                                                                                                                                                                                                                  |
| `PlanSource`     | Where a declaration comes from in the model: an entity type, entity set, complex or enum type, or an operation.                                                                                                                                                                                                                                                                               |
| `PlanOptions`    | `service`, `entitySets` and `operations`: see [`buildServiceTypes`](#buildservicetypes).                                                                                                                                                                                                                                                                                                      |
| `SkippedItem`    | Something the plan does not express: `kind`, `where`, `what`, `why`. The trailer of a generated `.as` file lists these.                                                                                                                                                                                                                                                                       |
| `SkippedKind`    | `singleton`, `type`, `property`, `navigation`, `valueList`, `annotation`, `operation`.                                                                                                                                                                                                                                                                                                        |
