import { resolveType, structuredMembers } from "../codec/types";
import type {
  EntitySetModel,
  FilterRestriction,
  NavigationModel,
  PropertyModel,
  ServiceModel,
} from "../edm/model";
import type { AggregateFunction, ProtocolContext } from "../protocol";
import { draftWriteFacts } from "../draft/descriptor";
import { appKeyNames } from "../draft/keys";
import { isDraftMember } from "../draft/members";
import { ODataWriteError, type ODataWriteErrorCode } from "../write/errors";
import { aggregateFunctions, aggregatesSearch } from "./aggregate";
import { ODataQueryError } from "./errors";
import { findSet } from "./read";
import {
  isListed,
  resolvePath,
  restrictedBy,
  rootScope,
  sortableBy,
  type QueryEnv,
  type ResolvedPath,
  type Scope,
} from "./scope";

/** The filter operators of a Uniquery: comparisons on a property, predicates on a navigation. */
export type FieldOperator =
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

/** An entity set by name, or an entity type that is read through no set of its own. */
export type FieldTarget = string | { entityType: string };

/**
 * What a read may do with one property path, by the rules `planRead` enforces with its default
 * options. "Yes" here is exactly "`planRead` accepts it".
 */
export interface FieldDescription {
  /** The path as asked for, `.` between segments. */
  path: string;
  /**
   * - `property`: a structural property the model declares
   * - `navigation`: a navigation property
   * - `unknown`: not a declared path of the type (an undeclared member of an open type included),
   *   or one that runs through a collection or a to-many navigation: a read naming it is refused
   */
  kind: "property" | "navigation" | "unknown";
  /** The declaration the path ends at. */
  property?: PropertyModel;
  navigation?: NavigationModel;
  /** At least one operator can be used on the path in a filter. */
  filterable: boolean;
  /** The path can be sorted by. */
  sortable: boolean;
  /**
   * A grouped read of the entity set may group by the path: the set aggregates
   * (`EntitySetDescription.aggregateFns`) and the path ends at a single value of the entity
   * itself (through complex types, not through a navigation). Which properties the service
   * really groups by it alone knows.
   */
  groupable: boolean;
  /**
   * The operators a filter may use on the path: those the query layer can translate for the
   * property's type on this OData version, when the service lets the path be filtered at all.
   * A navigation takes `$some` / `$none` (and `$exists` when to-one) on v4 and nothing on v2;
   * `$regex` is for strings only; a type with no literal form takes `$exists` only.
   */
  filterOps: FieldOperator[];
  /**
   * `filterOps` narrowed by the filter restriction the service declares for the path: what a
   * filter UI should offer. The same list when there is no restriction. `planRead` does not
   * enforce restrictions: the service judges the filter.
   */
  allowedFilterOps: FieldOperator[];
  /** The restriction behind `allowedFilterOps`, when the service declares one. */
  filterRestriction?: FilterRestriction;
  /** The entity set declares that every read must compare this path. Advisory, not enforced. */
  requiredInFilter: boolean;
  /**
   * A case-insensitive pattern (`/x/i`) is accepted on the path: `$regex` applies. How it is sent
   * (as written, upper-cased, `tolower`) is the dialect's `caseInsensitive` switch.
   */
  caseInsensitivePatterns: boolean;
}

export interface NavigationDescription {
  name: string;
  /** Qualified name of the target entity type. */
  target: string;
  /** To-many. */
  collection: boolean;
  /** The navigation can be named in an expansion of a read of the set. */
  expandable: boolean;
  /** Relational predicates (`$some` / `$none`) can be used on it: v4, and the set allows it. */
  filterable: boolean;
}

/** The set-level facts of an entity set that a host's metadata is built from. */
export interface EntitySetDescription {
  name: string;
  /** Qualified name of the entity type. */
  entityType: string;
  /**
   * The set can be read from the service root. Otherwise its entities are reached only through
   * an expansion of a navigation leading to it.
   */
  addressable: boolean;
  /** A filter is accepted at all. */
  filterable: boolean;
  /** A sort order is accepted at all. */
  sortable: boolean;
  /** Free-text search is accepted. */
  searchable: boolean;
  /** A total count can be asked for, inline and as `/$count`. */
  countable: boolean;
  /**
   * The aggregate functions a grouped read (`$apply`) of the set may use; empty when the set
   * cannot be aggregated (OData v2, no `Aggregation.ApplySupported`, not addressable). An SAP
   * service offers `sum`, `min`, `max` and `avg` (RAP answers `$count` and `countdistinct` with
   * `501`), any other also `count` (of rows) and `countDistinct`.
   */
  aggregateFns: AggregateFunction[];
  /**
   * `false` on a set that can search and can be aggregated, but not in one read: a grouped read
   * with a search is refused (its `Aggregation.ApplySupported` does not list `search`). Absent on
   * any other.
   */
  aggregateSearch?: false;
  /**
   * The set declares that a read needs a filter that restricts something. Advisory: reads are
   * sent without one, and the service decides.
   */
  requiresFilter: boolean;
  /** Property paths (`.` between segments) the set declares every read must filter on. Advisory. */
  requiredFilters: string[];
  /** Key property names, in key order, inherited ones included. */
  key: string[];
  /**
   * The key properties the set can be sorted by, in key order: what a paged read is ordered by
   * so that consecutive pages neither overlap nor skip rows. Empty when the set cannot sort.
   */
  sortableKey: string[];
  /** The navigation properties of the entity type, in declaration order. */
  navigations: NavigationDescription[];
  /**
   * The service lets you create entities in the set (`sap:creatable`,
   * `Capabilities.InsertRestrictions`). For a node of a draft-enabled set: its parent's
   * navigation takes new rows (`Capabilities.NavigationRestrictions` of the parent), which is
   * where its rows are created.
   */
  insertable: boolean;
  /** The service lets you change entities (`sap:updatable`, `Capabilities.UpdateRestrictions`). */
  updatable: boolean;
  /** The service lets you delete entities (`sap:deletable`, `Capabilities.DeleteRestrictions`). */
  deletable: boolean;
  /**
   * Draft handling is enabled on the set (`Common.DraftRoot` / `Common.DraftNode`). A read lists
   * and addresses the active entities (`IsActiveEntity eq true`, `IsActiveEntity=true` in a key);
   * the draft machinery (`IsActiveEntity`, `DraftAdministrativeData`, …) is no part of `key`,
   * `navigations` or the decoded rows. A write runs the service's draft steps inside one save,
   * unless `draftRefused` names it.
   */
  draft?: "root" | "node";
  /**
   * The writes of a draft-enabled set its draft steps cannot carry, each with why: an insert of a
   * root the service creates through a NewAction (but SAP CAP's), the writes of a node with no way to its root,
   * an insert of a node whose rows name no parent. Absent on other sets.
   */
  draftRefused?: Partial<Record<EntitySetWrite, string>>;
  /**
   * How optimistic concurrency is declared: the property paths forming the ETag
   * (`Core.OptimisticConcurrency`, v2 `ConcurrencyMode="Fixed"`). Absent when not declared; an
   * empty array declares it without naming the properties. Test for presence, not length: either
   * way the service requires `If-Match` on a write. (An SAP service's empty list is not kept: see
   * `EntitySetCapabilities.optimisticConcurrency`.)
   */
  optimisticConcurrency?: string[];
  /**
   * The set holds the parameters of a parameterized view (`EntityTypeModel.parameters`): its
   * entities are parameter values, its rows are read through a navigation, and nothing is
   * written to it.
   */
  parameters: boolean;
}

/** The kinds of write an entity set can allow, by the names `allowedWrites` gives them. */
export type EntitySetWrite = "insert" | "update" | "delete";

const WRITE_RULES: Record<
  EntitySetWrite,
  [flag: "insertable" | "updatable" | "deletable", code: ODataWriteErrorCode, what: string]
> = {
  insert: ["insertable", "NOT_INSERTABLE", "creating entities"],
  update: ["updatable", "NOT_UPDATABLE", "changing entities"],
  delete: ["deletable", "NOT_DELETABLE", "deleting entities"],
};

/**
 * Why a write of the kind `write` is refused on an entity set, as the engine's `ODataWriteError`
 * (its `path` is the entity set): `NOT_ADDRESSABLE` for a set that cannot be addressed directly,
 * `DRAFT_NOT_SUPPORTED` for a write of a draft-enabled one its draft steps cannot carry
 * (`draftRefused`), else `NOT_INSERTABLE`, `NOT_UPDATABLE` or `NOT_DELETABLE` for a set that holds
 * the parameters of a parameterized view or that the service does not let you write to that way.
 * `undefined` when the write is allowed.
 *
 * The one rule both hosts and the engine's write planning refuse writes by. It reads only those
 * facts of the set's description (`describeEntitySet`), so a caller may pass just them.
 */
export function writeRefusal(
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
): ODataWriteError | undefined {
  const { name } = set;
  const refuse = (code: ODataWriteErrorCode, message: string) =>
    new ODataWriteError(code, message, { path: name });
  const [flag, code, what] = WRITE_RULES[write];
  if (!set.addressable) {
    return refuse(
      "NOT_ADDRESSABLE",
      `${name} cannot be addressed directly, only through a navigation`,
    );
  }
  // Fail closed: a draft-enabled set whose facts do not say which writes its draft steps carry
  // (a description made by other means) takes none.
  const draftRefused = set.draftRefused
    ? set.draftRefused[write]
    : "the description does not say which writes its draft steps carry";
  if (set.draft && draftRefused !== undefined) {
    return refuse(
      "DRAFT_NOT_SUPPORTED",
      `${name} is draft-enabled, and its draft steps cannot carry ${what}: ${draftRefused}`,
    );
  }
  if (set.parameters) {
    return refuse(
      code,
      `${name} holds the parameters of a parameterized view and does not allow ${what}`,
    );
  }
  if (!set[flag]) return refuse(code, `${name} does not allow ${what}`);
  return undefined;
}

/**
 * {@link writeRefusal} of a write to an entity set of the model, judged by the facts
 * `describeEntitySet` states (without describing the whole set).
 */
export function refusalOf(
  model: ServiceModel,
  entitySet: string,
  write: EntitySetWrite,
): ODataWriteError | undefined {
  const set = findSet(entitySet, model);
  const { addressable, draft, insertable, updatable, deletable } = set.capabilities;
  const parameters = model.entityTypes[set.entityType]?.parameters === true;
  return writeRefusal(
    {
      name: set.name,
      addressable,
      draft,
      parameters,
      insertable,
      updatable,
      deletable,
      ...draftWriteFacts(model, set.name),
    },
    write,
  );
}

/**
 * The writes a host may offer on an entity set: those {@link writeRefusal} does not refuse. What
 * the service allows (`insertable`, `updatable`, `deletable`), and nothing at all on a set that
 * cannot be addressed directly or holds the parameters of a parameterized view; on a
 * draft-enabled set, what its draft steps carry.
 */
export function allowedWrites(set: EntitySetDescription): Record<EntitySetWrite, boolean> {
  return {
    insert: !writeRefusal(set, "insert"),
    update: !writeRefusal(set, "update"),
    delete: !writeRefusal(set, "delete"),
  };
}

const COMPARISONS: readonly FieldOperator[] = [
  "$eq",
  "$ne",
  "$gt",
  "$gte",
  "$lt",
  "$lte",
  "$in",
  "$nin",
];

const RESTRICTED: Record<FilterRestriction, readonly FieldOperator[]> = {
  "single-value": ["$eq"],
  "multi-value": ["$eq", "$in"],
  interval: ["$eq", "$gt", "$gte", "$lt", "$lte"],
};

/** Edm types with no literal form: nothing but a null check can be written for them. */
const NO_LITERAL = new Set(["Stream", "Geography", "Geometry", "Untyped"]);

interface Described {
  set: EntitySetModel | undefined;
  scope: Scope;
  env: QueryEnv;
}

function open(model: ServiceModel, target: FieldTarget, ctx: ProtocolContext): Described {
  const env: QueryEnv = { model, ctx };
  if (typeof target !== "string") {
    const members = structuredMembers(target.entityType, "entity", model);
    if (!members) {
      throw new ODataQueryError(
        "UNKNOWN_ENTITY_SET",
        `The service has no entity type "${target.entityType}"`,
        { path: target.entityType },
      );
    }
    return { set: undefined, scope: { members, owners: [], label: "" }, env };
  }
  const set = findSet(target, model);
  return { set, scope: rootScope(set, model), env };
}

/** The operators the filter translator has a form for, by what the path ends at. */
function translatable(resolved: ResolvedPath, env: QueryEnv): FieldOperator[] {
  const { property, navigation } = resolved;
  if (navigation) {
    if (env.ctx.version === "v2") return [];
    return navigation.collection ? ["$some", "$none"] : ["$exists", "$some", "$none"];
  }
  if (!property || property.collection) return [];
  const type = resolveType(property.type, env.model);
  if (type.kind === "enum") return [...COMPARISONS, "$exists"];
  if (type.kind !== "primitive") return [];
  if (NO_LITERAL.has(type.name)) return ["$exists"];
  return type.name === "String"
    ? [...COMPARISONS, "$exists", "$regex"]
    : [...COMPARISONS, "$exists"];
}

function describeResolved(
  path: string,
  resolved: ResolvedPath,
  described: Described,
): FieldDescription {
  const { set, env } = described;
  const { property, navigation } = resolved;
  const capabilities = set?.capabilities;

  const refused =
    capabilities?.filterable === false ||
    restrictedBy(resolved, "nonFilterable") !== undefined ||
    property?.filterable === false;
  const filterOps = refused ? [] : translatable(resolved, env);

  const odata = resolved.odata;
  const filterRestriction = capabilities
    ? Object.entries(capabilities.filterRestrictions).find(
        ([listed]) => listed.replace(/\./g, "/") === odata,
      )?.[1]
    : property?.filterRestriction;
  const allowedFilterOps = filterRestriction
    ? filterOps.filter((op) => RESTRICTED[filterRestriction].includes(op))
    : [...filterOps];

  const scalar = !navigation && !property?.collection && property?.type.kind !== "complex";
  const groupable =
    scalar &&
    !resolved.viaNavigation &&
    set !== undefined &&
    aggregateFunctions(set, env.model).length > 0;
  const sortable = capabilities?.sortable !== false && sortableBy(resolved);

  const description: FieldDescription = {
    path,
    kind: navigation ? "navigation" : "property",
    filterable: filterOps.length > 0,
    sortable,
    groupable,
    filterOps,
    allowedFilterOps,
    requiredInFilter: capabilities
      ? capabilities.requiredInFilter.some((listed) => listed.replace(/\./g, "/") === odata)
      : property?.requiredInFilter === true,
    caseInsensitivePatterns: filterOps.includes("$regex"),
  };
  if (property) description.property = property;
  if (navigation) description.navigation = navigation;
  if (filterRestriction) description.filterRestriction = filterRestriction;
  return description;
}

/**
 * Describes what a read may do with one property path of an entity set, or of an entity type
 * that has no set (then only the marks on the properties themselves apply).
 *
 * The path uses `.` between segments and may run through complex types and to-one navigations
 * (`Address.City`, `Category.Name`), as in a `ReadSpec`. The answer follows the rules `planRead`
 * enforces with default options, for the OData version and dialect of `ctx`: `filterOps` lists
 * exactly the operators a filter on this path is accepted with, `sortable` says whether an
 * `orderBy` on it is accepted. A path `planRead` refuses as unknown is described as `unknown`,
 * with nothing allowed; it does not throw.
 *
 * Two things a single path cannot tell: the service may still refuse a read for a mandatory
 * filter it declares on another path (`requiredInFilter`, {@link EntitySetDescription.requiresFilter};
 * the engine sends the read anyway), and a value still has to fit the property's type.
 *
 * @throws ODataQueryError `UNKNOWN_ENTITY_SET` when the model has no such set or type.
 */
export function describeField(
  model: ServiceModel,
  target: FieldTarget,
  path: string,
  ctx: ProtocolContext,
): FieldDescription {
  const described = open(model, target, ctx);
  let resolved: ResolvedPath;
  try {
    resolved = resolvePath(described.scope, path, described.env);
  } catch (error) {
    if (!(error instanceof ODataQueryError)) throw error;
    return {
      path,
      kind: "unknown",
      filterable: false,
      sortable: false,
      groupable: false,
      filterOps: [],
      allowedFilterOps: [],
      requiredInFilter: false,
      caseInsensitivePatterns: false,
    };
  }
  return describeResolved(path, resolved, described);
}

/**
 * Describes an entity set as a whole: what a read of it may ask for, its key, the key properties
 * it can be sorted by, and its navigations. Per-property facts come from {@link describeField}.
 *
 * @throws ODataQueryError `UNKNOWN_ENTITY_SET` when the model has no such set.
 */
export function describeEntitySet(
  model: ServiceModel,
  entitySet: string,
  ctx: ProtocolContext,
): EntitySetDescription {
  const described = open(model, entitySet, ctx);
  const set = described.set!;
  const { members } = described.scope;
  const { capabilities } = set;
  const field = (name: string): FieldDescription =>
    describeResolved(name, resolvePath(described.scope, name, described.env), described);
  // The key and navigations an app knows: a draft-enabled set's draft machinery left out.
  const key = appKeyNames(model, set.entityType, members?.key ?? []);
  const navigations = Object.values(members?.navigations ?? {}).filter(
    (navigation) => !isDraftMember(model, set.entityType, navigation.name),
  );
  return {
    name: set.name,
    entityType: set.entityType,
    addressable: capabilities.addressable,
    filterable: capabilities.filterable,
    sortable: capabilities.sortable,
    searchable: capabilities.searchable,
    countable: capabilities.countable,
    aggregateFns: aggregateFunctions(set, model),
    ...(aggregatesSearch(set, model) ? {} : { aggregateSearch: false as const }),
    requiresFilter: capabilities.requiresFilter,
    requiredFilters: capabilities.requiredInFilter.map((listed) => listed.replace(/\//g, ".")),
    key,
    sortableKey: key.filter(
      (name) => members?.properties[name] !== undefined && field(name).sortable,
    ),
    navigations: navigations.map((navigation) => ({
      name: navigation.name,
      target: navigation.target,
      collection: navigation.collection,
      expandable: !isListed(capabilities.nonExpandable, navigation.name),
      filterable: field(navigation.name).filterOps.includes("$some"),
    })),
    insertable: capabilities.insertable,
    updatable: capabilities.updatable,
    deletable: capabilities.deletable,
    ...(capabilities.draft ? { draft: capabilities.draft } : {}),
    ...draftWriteFacts(model, set.name),
    ...(capabilities.optimisticConcurrency
      ? { optimisticConcurrency: [...capabilities.optimisticConcurrency] }
      : {}),
    parameters: model.entityTypes[set.entityType]?.parameters === true,
  };
}
