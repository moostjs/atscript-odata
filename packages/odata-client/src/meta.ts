import { serializeMetaType } from "@atscript/db/meta";
import type {
  FieldMeta,
  MetaResponse,
  RelationInfo,
  TCrudPermissions,
  TDbActionInfo,
} from "@atscript/db-client";
import {
  describeEntitySet,
  describeField,
  dialectFor,
  type EntitySetDescription,
  type FieldDescription,
  type ProtocolContext,
  type ServiceModel,
} from "@atscript/odata";
import type { TAtscriptAnnotatedType, TAtscriptTypeObject } from "@atscript/typescript/utils";

import { servedHosts, type ODataClientView } from "./views";
import { writeCrud } from "./writes";

export interface BuildMetaOptions {
  /** The service model the entity set belongs to. */
  model: ServiceModel;
  /** Entity set name, as in `model.entitySets`. */
  entitySet: string;
  /** The annotated type of the entity set: compiled from the generated `.as`, or built at runtime. */
  type: TAtscriptAnnotatedType;
  /**
   * OData version and dialect the capabilities are judged for: the service's `context`. Default:
   * the model's version with the dialect a service gets from that model (`sap` for SAP Gateway
   * and RAP metadata, `standard` otherwise).
   */
  context?: ProtocolContext;
  /**
   * The db actions of the entity set: the operations bound to its type, as a client lists them
   * (`ODataClient` passes those of its live service). Default: none.
   */
  actions?: readonly TDbActionInfo[];
  /**
   * When `type` is a thin view of the entity set (`ODataClientTarget.view`): its host fields are
   * listed as moost-db lists them, and the writes only when it is `@db.view.writable`.
   */
  view?: ODataClientView;
}

/** What a filterable field is taken to accept when the metadata lists no operators for it. */
const COMPARISONS: readonly string[] = [
  "$eq",
  "$ne",
  "$gt",
  "$gte",
  "$lt",
  "$lte",
  "$in",
  "$nin",
  "$exists",
];
const TEXT_COMPARISONS: readonly string[] = [...COMPARISONS, "$regex"];

/** The relation annotations atscript-db reads a navigation by, each with its `direction`. */
const RELATION_KINDS = [
  ["db.rel.to", "to"],
  ["db.rel.from", "from"],
  ["db.rel.via", "via"],
  ["db.rel.store", "store"],
] as const satisfies readonly (readonly [string, RelationInfo["direction"]])[];

/** The `direction` of a navigation, `undefined` for any other property. */
function relationKind(node: TAtscriptAnnotatedType): RelationInfo["direction"] | undefined {
  const metadata = node.metadata as ReadonlyMap<string, unknown>;
  return RELATION_KINDS.find(([key]) => metadata.has(key))?.[1];
}

/** Whether atscript-ui reads the node as text, the kind of value it offers pattern filters for. */
function isText(node: TAtscriptAnnotatedType): boolean {
  const def = node.type as { kind: string; designType?: string; items?: TAtscriptAnnotatedType[] };
  if (def.kind === "") return def.designType === "string";
  return def.kind === "union" && (def.items ?? []).every((item) => isText(item));
}

function fieldMeta(node: TAtscriptAnnotatedType, field: FieldDescription): FieldMeta {
  const meta: FieldMeta = { sortable: field.sortable, filterable: field.filterable };
  // As moost-db: `$groupBy` passes where the field can be filtered by (distinct-values pickers).
  if (field.groupable && field.filterable) meta.groupable = true;
  if (!field.filterable) return meta;
  // A filterable field is taken to accept every comparison, and patterns when it is text. Where
  // the service or the property's Edm type allows less, the operators left are listed.
  const allowed: readonly string[] = field.allowedFilterOps;
  const assumed = isText(node) ? TEXT_COMPARISONS : COMPARISONS;
  if (assumed.some((operator) => !allowed.includes(operator))) meta.filterOps = [...allowed];
  return meta;
}

function collectFields(
  type: TAtscriptTypeObject,
  prefix: string,
  context: {
    describe: (path: string) => FieldDescription;
    key: readonly string[];
    fields: Record<string, FieldMeta>;
    /** A view's host fields: no property of the entity set, listed apart. */
    hosts?: ReadonlyMap<string, readonly string[]>;
  },
): void {
  for (const [name, node] of type.props) {
    if (relationKind(node) || (prefix === "" && context.hosts?.has(name))) continue;
    // An `@db.ignore` field is no field of the read: neither it nor its children, as in moost-db.
    if ((node.metadata as ReadonlyMap<string, unknown>).has("db.ignore")) continue;
    const path = `${prefix}${name}`;
    if (node.type.kind === "object") {
      // A nested object is never listed itself: its leaves are the fields.
      collectFields(node.type as TAtscriptTypeObject, `${path}.`, context);
      continue;
    }
    const meta = fieldMeta(node, context.describe(path));
    if (prefix === "" && context.key.includes(name)) meta.indexed = true;
    context.fields[path] = meta;
  }
}

function relationsOf(type: TAtscriptTypeObject, set: EntitySetDescription): RelationInfo[] {
  const relations: RelationInfo[] = [];
  for (const [name, node] of type.props) {
    const direction = relationKind(node);
    if (!direction) continue;
    const navigation = set.navigations.find((candidate) => candidate.name === name);
    // A navigation the service does not expand cannot be loaded with `$with`.
    if (!navigation?.expandable) continue;
    const relation: RelationInfo = { name, direction, isArray: node.type.kind === "array" };
    if (navigation.filterable) relation.filterable = true;
    relations.push(relation);
  }
  return relations;
}

function listed(...controls: (string | false)[]): string[] {
  return controls.filter((control): control is string => control !== false);
}

/** The reads that work on the entity set, each with the controls it takes. */
function readCrudOf(set: EntitySetDescription, relations: RelationInfo[]): TCrudPermissions {
  if (!set.addressable) return {};
  const filter = set.filterable && "filter";
  const expand = relations.length > 0 && "with";
  const shared = listed(set.sortable && "sort", "select", set.searchable && "search", expand);
  // `$top` and `$skip` are sent whatever the set declares (`sap:pageable` is advisory).
  const groupBy = set.aggregateFns.length > 0 && "groupBy";
  return {
    query: listed(filter, "skip", "limit", set.countable && "count", ...shared, groupBy),
    one: listed("select", expand),
    // Also on a set that cannot count: its pages come with the count known by then (`pageRead`).
    pages: listed(filter, "page", "size", ...shared),
  };
}

/**
 * Builds the `/meta` response of an OData entity set: what `@atscript/moost-db` answers on
 * `GET /meta` for a table, computed from the service model and the entity set's annotated type.
 *
 * - `type`: serialized by `serializeMetaType` of `@atscript/db/meta`, the code moost-db serves
 *   `/meta` with, so the two are byte-identical for the same type. A property the service
 *   computes (`Core.Computed`, v2 `sap:creatable` and `sap:updatable` false, a store-generated
 *   column, and a key no create sets: a lone v2 `sap:creatable="false"`) carries `@meta.readonly`
 *   and, when it is a scalar, `@db.default.store` from the generator: forms show it read-only, and
 *   they and the insert preflight let an insert leave it out although the type requires it (a key
 *   the service assigns). A number an SAP service declares `Nullable="false"`, other than a key, a
 *   foreign key, a `Mandatory` one or one the entity set requires on create, carries
 *   `@db.default.store` without `@meta.readonly`: it stays writable (no `readOnly` in `fields`),
 *   and an insert may leave it out, which the service stores as 0. A property set on create only
 *   or never on create carries `@db.writable.create` / `.update`, which forms read (a scalar never
 *   set on create that is never null `@db.default.store` too); `fields` marks neither, as moost-db
 *   does.
 * - `fields`: one entry per scalar or collection leaf of the type, nested objects flattened with
 *   `.`; navigations, nested-object parents and `@db.ignore` fields (with their children) are not
 *   listed. `sortable` / `filterable` are the
 *   entity set's capabilities. `filterOps` is present where a filterable field accepts less than
 *   every comparison (and patterns, for text): a filter restriction of the service, or text that
 *   is no `Edm.String` and therefore takes no `$regex`. `readOnly` marks what is not in the write
 *   model, as moost-db marks it: only a view's host fields here (a thin view has no `@db.compute`
 *   field, an OData type no `@db.column.derived` one). A computed property is in the write model
 *   (a write drops it): its `@meta.readonly` is in `type` only.
 * - `primaryKeys` / `preferredId`: the entity key.
 * - `relations`: the navigations the type carries and the service expands, each with the
 *   `direction` of its annotation: `to` / `from` over a foreign key, `store` for one without
 *   (`@db.rel.store`, which the generator emits where the service declares no usable foreign
 *   key). All of them are read through `$expand`.
 * - `versionColumn`: the version token field (`@db.column.version.token`, the entity's ETag) of an
 *   entity set with optimistic concurrency; absent without one. atscript-ui keeps it out of the
 *   columns and forms, db-client's validator lifts it into `$cas`.
 * - `crud`: the reads that work, with their controls, and the writes the service allows:
 *   `insert` (insertable), `update` and `replace` (updatable), `remove` (deletable), each `[]`.
 *   An `@db.table.appendOnly` type lists `insert` alone.
 *   A set that is not addressable lists no write; a draft-enabled one those its draft steps
 *   carry (none on OData v2).
 * - aggregation: `aggregateFns` lists the functions of the set's `$apply` (none without it),
 *   `groupable` marks the filterable single values of such a set, and `crud.query` takes
 *   `groupBy`; expressions, conditions, field lists and two-level aggregates are off.
 *   `aggregateSearch: false` on a set that searches and aggregates, but not in one read.
 * - search, vector and geo: `searchable` follows the entity set, the rest is off.
 * - `actions`: the ones given (`options.actions`), else none.
 * - a view (`options.view`): `type` is the view's; each host field it serves is listed as
 *   `{ sortable: false, filterable: false, hostComputed: true, readOnly: true }`, and one whose
 *   input the type lacks is left out of `fields` and `type` alike; `crud` lists the entity set's
 *   writes only for a `@db.view.writable` view. Keys, relations, the version token and the
 *   actions are the entity set's.
 *
 * @throws Error when the model has no such entity set or the type is not an interface.
 */
export function buildMeta(options: BuildMetaOptions): MetaResponse {
  const { model, entitySet, type } = options;
  if (!Object.hasOwn(model.entitySets, entitySet)) {
    throw new Error(`The service model has no entity set "${entitySet}"`);
  }
  if (type.type.kind !== "object") {
    throw new Error(`The type of entity set "${entitySet}" is not an interface`);
  }
  const object = type.type as TAtscriptTypeObject;
  const context = options.context ?? { version: model.version, dialect: dialectFor(model) };
  const set = describeEntitySet(model, entitySet, context);

  const { view } = options;
  const fields: Record<string, FieldMeta> = {};
  const describe = (path: string) => describeField(model, entitySet, path, context);
  collectFields(object, "", { describe, key: set.key, fields, hosts: view?.hosts });
  const serialized = serializeMetaType(type);
  const served = view ? servedHosts(view, type) : [];
  for (const name of view?.hosts.keys() ?? []) {
    if (served.includes(name)) {
      fields[name] = { sortable: false, filterable: false, hostComputed: true, readOnly: true };
    } else {
      delete (serialized.type as { props?: Record<string, unknown> }).props?.[name];
    }
  }
  const relations = relationsOf(object, set);
  const primaryKeys = set.key.filter((name) => object.props.has(name));
  const versionColumn = [...object.props].find(([, prop]) =>
    (prop.metadata as ReadonlyMap<string, unknown>).has("db.column.version"),
  )?.[0];
  return {
    searchable: set.addressable && set.searchable,
    vectorSearchable: false,
    geoSearchable: false,
    searchIndexes: [],
    primaryKeys,
    preferredId: [...primaryKeys],
    relations,
    fields,
    type: serialized,
    actions: [...(options.actions ?? [])],
    crud: { ...readCrudOf(set, relations), ...writeCrud(set, { entitySet, type, view }) },
    ...(versionColumn === undefined ? {} : { versionColumn }),
    aggregateFns: [...set.aggregateFns],
    aggregateExpressions: false,
    conditionalAggregates: false,
    distinctFieldLists: false,
    nestedAggregates: false,
    ...(set.aggregateSearch === false ? { aggregateSearch: false as const } : {}),
  };
}
