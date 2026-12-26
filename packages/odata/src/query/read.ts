import type { FilterExpr } from "@uniqu/core";

import { ODataValueError } from "../codec/errors";
import { encodePathSegment, formatKey } from "../codec/key";
import { appKeyNames } from "../draft/keys";
import { DRAFT_KEY, isDraftMember } from "../draft/members";
import type { EntitySetModel, ServiceModel } from "../edm/model";
import { own } from "../edm/names";
import type { ExpandSpec, ODataRequest, OrderBySpec, ProtocolContext, ReadSpec } from "../protocol";
import { filteredListOnV2, ODataQueryError, onlyV4, type ODataQueryErrorCode } from "./errors";
import { translateFilter } from "./filter";
import {
  isListed,
  navigationScope,
  resolvePath,
  restrictedBy,
  rootScope,
  sortableBy,
  type QueryEnv,
  type Scope,
} from "./scope";

type QueryOption = [name: string, value: string];

interface ExpandNode {
  name: string;
  /** OData path from the root (`Orders/Items`). */
  path: string;
  /** Caller-side path from the root (`Orders.Items`). */
  label: string;
  /** The navigation is to many. */
  collection: boolean;
  spec: ExpandSpec;
  /** Target scope as part of a path from the root: the sets above keep their say. */
  pathScope: Scope;
  /** Target scope addressed on its own, as the options of a v4 `$expand` see it. */
  resourceScope: Scope;
  /**
   * The filter of a to-many expansion, translated relative to the target. Absent when it restricts
   * nothing; that of a to-one expansion is a {@link RelatedFilter} of the plan.
   */
  filter?: string;
  children: ExpandNode[];
}

// ---------------------------------------------------------------------------------------------
// Capability gates

const GATES = {
  filterable: ["NOT_FILTERABLE", "filtering"],
  sortable: ["NOT_SORTABLE", "sorting"],
  searchable: ["NOT_SEARCHABLE", "free-text search"],
  countable: ["NOT_COUNTABLE", "counting"],
} satisfies Record<string, [code: ODataQueryErrorCode, what: string]>;

/** The entity set a scope's entities live in, when the model binds one. */
function setOf(scope: Scope): EntitySetModel | undefined {
  const owner = scope.owners.at(-1);
  return owner?.prefix === "" ? owner.set : undefined;
}

/** @internal Refuses what the entity set of the scope says it does not allow. */
export function gate(scope: Scope, flag: keyof typeof GATES): void {
  const set = setOf(scope);
  if (set && !set.capabilities[flag]) {
    const [code, what] = GATES[flag];
    const path = scope.label === "" ? undefined : scope.label.slice(0, -1);
    throw new ODataQueryError(code, `${set.name} does not support ${what}`, { path });
  }
}

/** @internal A `$top` or `$skip` value, checked. */
export function pageSize(value: number | undefined, option: "$top" | "$skip"): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < 0) {
    throw new ODataQueryError("INVALID_VALUE", `${option} must be a non-negative integer`, {
      path: option,
    });
  }
  return value;
}

// ---------------------------------------------------------------------------------------------
// $select, $orderby

/**
 * The paths a `select` asks for, with the key added, and an object once: as a whole where a part of
 * it is asked for too.
 */
function selectList(
  scope: Scope,
  select: string[] | undefined,
  env: QueryEnv,
): string[] | undefined {
  if (!select) return undefined;
  const paths = new Set<string>();
  for (const path of select) {
    const resolved = resolvePath(scope, path, env);
    if (resolved.viaNavigation || resolved.navigation) {
      throw new ODataQueryError(
        "UNSUPPORTED_SELECT",
        `"${resolved.label}" belongs to a related entity; select it in an expansion`,
        { path: resolved.label },
      );
    }
    // v2 can select a complex property only as a whole.
    const whole = env.ctx.version === "v2" && resolved.viaComplex;
    paths.add(whole ? resolved.odata.slice(0, resolved.odata.indexOf("/")) : resolved.odata);
  }
  for (const key of scope.members?.key ?? []) paths.add(key);
  const isPart = (path: string) => [...paths].some((whole) => path.startsWith(`${whole}/`));
  return [...paths].filter((path) => !isPart(path));
}

function orderByText(
  orderBy: OrderBySpec[] | undefined,
  scope: Scope,
  env: QueryEnv,
): string | undefined {
  if (!orderBy || orderBy.length === 0) return undefined;
  gate(scope, "sortable");
  return orderBy
    .map(({ path, desc }) => {
      const resolved = resolvePath(scope, path, env);
      if (!sortableBy(resolved)) {
        throw new ODataQueryError("NOT_SORTABLE", `"${resolved.label}" cannot be sorted by`, {
          path: resolved.label,
        });
      }
      return `${resolved.odata} ${desc ? "desc" : "asc"}`;
    })
    .join(",");
}

// ---------------------------------------------------------------------------------------------
// $expand

function resolveExpands(
  specs: ExpandSpec[] | undefined,
  parent: Scope,
  parentPath: string,
  env: QueryEnv,
): ExpandNode[] {
  const seen = new Set<string>();
  return (specs ?? []).map((spec) => {
    const name = spec.navigation;
    const label = `${parent.label}${name}`;
    if (seen.has(name)) {
      throw new ODataQueryError("UNSUPPORTED_EXPAND", `"${label}" is expanded twice`, {
        path: label,
      });
    }
    seen.add(name);
    const members = parent.members;
    // `DraftAdministrativeData`, `SiblingEntity`: draft machinery, no navigation of the app's.
    const navigation =
      members && !isDraftMember(env.model, members.name, name)
        ? own(members.navigations, name)
        : undefined;
    if (!navigation) {
      throw new ODataQueryError(
        "UNKNOWN_NAVIGATION",
        `"${label}": ${parent.members?.name ?? "the entity type"} has no navigation property "${name}"`,
        { path: label },
      );
    }
    const refusing = parent.owners.find((owner) =>
      isListed(owner.set.capabilities.nonExpandable, `${owner.prefix}${name}`),
    );
    if (refusing) {
      throw new ODataQueryError(
        "NOT_EXPANDABLE",
        `"${label}" cannot be expanded on ${refusing.set.name}`,
        { path: label },
      );
    }
    const pathScope = navigationScope(parent, navigation, name, "path", env.model);
    const path = `${parentPath}${name}`;
    return {
      name,
      path,
      label,
      collection: navigation.collection,
      spec,
      pathScope,
      resourceScope: navigationScope(parent, navigation, name, "resource", env.model),
      children: resolveExpands(spec.expand, pathScope, `${path}/`, env),
    };
  });
}

/**
 * A filter on a to-one expansion. It is no part of the request: the OData standard does not say
 * what `$filter` in the expansion of a single-valued navigation does, and a service may ignore it.
 * The related rows are read without it, then the entity set they live in is asked which of them
 * match (`applyRelatedFilters`).
 */
export interface RelatedFilter {
  /** The navigation names from the entity set read. */
  path: string[];
  /** The entity set the related rows live in. */
  entitySet: string;
  /** Its key properties, as the rows hold them. */
  key: string[];
  filter: FilterExpr;
}

/** The {@link RelatedFilter} of an expansion; refused when its entity set cannot be asked by key. */
function relatedFilterOf(node: ExpandNode, path: string[], env: QueryEnv): RelatedFilter {
  const { label, resourceScope: scope } = node;
  const { members } = scope;
  const sets = Object.values(env.model.entitySets).filter((s) => s.entityType === members?.name);
  const set = setOf(scope) ?? (sets.length === 1 ? sets[0] : undefined);
  const refuse = (code: ODataQueryErrorCode, why: string): ODataQueryError =>
    new ODataQueryError(
      code,
      `"${label}" cannot be filtered: ${why}, and only that set can tell which related rows ` +
        "match. Read the relation without a filter",
      { path: label },
    );
  if (!set) throw refuse("NOT_ADDRESSABLE", "the service names no entity set for its rows");
  if (!set.capabilities.addressable) {
    throw refuse("NOT_ADDRESSABLE", `${set.name} cannot be read directly`);
  }
  const key = appKeyNames(env.model, set.entityType, members?.key ?? []);
  const asked = (name: string): boolean => {
    const resolved = resolvePath(scope, name, env);
    return resolved.property?.filterable !== false && !restrictedBy(resolved, "nonFilterable");
  };
  if (key.length === 0 || !key.every(asked)) {
    throw refuse("NOT_FILTERABLE", `${set.name} cannot be filtered by its key`);
  }
  return { path, entitySet: set.name, key, filter: node.spec.filter! };
}

/**
 * Translates the filters of the expansions, and lists those of the to-one ones: they leave the
 * request ({@link RelatedFilter}).
 *
 * @throws ODataQueryError `MATCHES_NOTHING`, with the expansion's path, for a filter that can
 * never match (an empty `$in`, a contradiction): the relation would be empty whatever the service
 * holds. The service engine leaves the expansion out and answers it empty.
 */
function settleExpandFilters(
  nodes: ExpandNode[],
  env: QueryEnv,
  parent: string[] = [],
): RelatedFilter[] {
  return nodes.flatMap((node) => {
    const path = [...parent, node.name];
    const filter = translateFilter(node.spec.filter, node.resourceScope, env, node.label);
    if (filter !== undefined) gate(node.resourceScope, "filterable");
    if (node.collection) node.filter = filter;
    return [
      ...(filter === undefined || node.collection ? [] : [relatedFilterOf(node, path, env)]),
      ...settleExpandFilters(node.children, env, path),
    ];
  });
}

/** v4: every expansion carries its own options, `Nav($filter=…;$select=…;$expand=…)`. */
function renderV4Expand(node: ExpandNode, env: QueryEnv): string {
  const { spec, resourceScope: scope } = node;
  const options: string[] = [];
  if (node.filter !== undefined) options.push(`$filter=${node.filter}`);
  const select = selectList(scope, spec.select, env);
  if (select) options.push(`$select=${select.join(",")}`);
  const top = pageSize(spec.top, "$top");
  if (top !== undefined) options.push(`$top=${top}`);
  const skip = pageSize(spec.skip, "$skip");
  if (skip) options.push(`$skip=${skip}`);
  const orderBy = orderByText(spec.orderBy, scope, env);
  if (orderBy !== undefined) options.push(`$orderby=${orderBy}`);
  if (spec.count) {
    gate(scope, "countable");
    options.push("$count=true");
  }
  if (node.children.length > 0) {
    options.push(`$expand=${node.children.map((child) => renderV4Expand(child, env)).join(",")}`);
  }
  return options.length > 0 ? `${node.name}(${options.join(";")})` : node.name;
}

/**
 * v2: `$expand` takes paths only, one per innermost navigation. Everything else an expansion may
 * ask for (a filter, paging, a sort order, a count) has no v2 form.
 */
function v2ExpandPaths(nodes: ExpandNode[]): string[] {
  return nodes.flatMap((node) => {
    const { spec, label } = node;
    if (spec.top !== undefined || spec.skip) throw onlyV4(label, "paging an expansion");
    if (spec.orderBy && spec.orderBy.length > 0) throw onlyV4(label, "sorting an expansion");
    if (spec.count) throw onlyV4(label, "counting an expansion");
    if (node.filter !== undefined) throw filteredListOnV2(label);
    return node.children.length === 0 ? [node.path] : v2ExpandPaths(node.children);
  });
}

const hasSelect = (nodes: ExpandNode[]): boolean =>
  nodes.some((node) => node.spec.select !== undefined || hasSelect(node.children));

/**
 * v2: the selects of expansions join the root `$select` as `Nav/Property`. Once `$select` is
 * present it has to name everything wanted, so a level that selects nothing itself is written as
 * `*` (root), `Nav` (innermost) or `Nav/*`.
 */
function v2ExpandSelects(nodes: ExpandNode[], env: QueryEnv): string[] {
  return nodes.flatMap((node) => {
    const selected = selectList(node.pathScope, node.spec.select, env);
    const paths = selected
      ? selected.map((path) => `${node.path}/${path}`)
      : [node.children.length > 0 ? `${node.path}/*` : node.path];
    return [...paths, ...v2ExpandSelects(node.children, env)];
  });
}

// ---------------------------------------------------------------------------------------------
// Requests

/** @internal The entity set of the name, also one that cannot be read from the service root. */
export function findSet(name: string, model: ServiceModel): EntitySetModel {
  const set = own(model.entitySets, name);
  if (!set) {
    throw new ODataQueryError("UNKNOWN_ENTITY_SET", `The service has no entity set "${name}"`, {
      path: name,
    });
  }
  return set;
}

/** @internal The entity set a read addresses, from the service root. */
export function openSet(name: string, env: QueryEnv): EntitySetModel {
  const set = findSet(name, env.model);
  if (!set.capabilities.addressable) {
    throw new ODataQueryError(
      "NOT_ADDRESSABLE",
      `${name} cannot be read directly, only through a navigation`,
      { path: name },
    );
  }
  return set;
}

function keyPredicate(key: Record<string, unknown>, scope: Scope, env: QueryEnv): string {
  try {
    return formatKey(scope.members?.name ?? "", key, env.model, env.ctx);
  } catch (error) {
    if (!(error instanceof ODataValueError)) throw error;
    throw new ODataQueryError("INVALID_KEY", error.message, {
      path: error.property,
      cause: error,
    });
  }
}

/**
 * The `$filter` of a collection read or a count.
 *
 * - A filter the set makes mandatory (`sap:requires-filter`, `sap:required-in-filter`,
 *   `Capabilities.FilterRestrictions`) is advisory: the read is sent without it, most services
 *   answer it, and one that does not answers `400`.
 * - A draft-enabled set (`Common.DraftRoot` / `DraftNode`) is read for its active entities,
 *   `IsActiveEntity eq true`: the service would list the user's drafts next to them. A caller's
 *   filter naming the draft machinery is refused as an unknown property.
 *
 * @internal Also the `filter()` step of a grouped read.
 */
export function rootFilter(
  spec: Pick<ReadSpec, "filter">,
  scope: Scope,
  env: QueryEnv,
): string | undefined {
  const draft =
    setOf(scope)?.capabilities.draft !== undefined &&
    scope.members?.properties[DRAFT_KEY] !== undefined;
  // The caller's filter first, alone: one naming the draft machinery is refused.
  let filter = translateFilter(spec.filter, scope, env);
  if (draft) {
    filter = translateFilter({ ...spec.filter, [DRAFT_KEY]: true }, scope, {
      ...env,
      draftMachinery: true,
    });
  }
  if (filter !== undefined) gate(scope, "filterable");
  return filter;
}

/**
 * A search term as one v4 search phrase: `"…"`, searched for literally, so that quotes and the
 * words `AND`, `OR`, `NOT` in it are not read as search syntax. OData 4.0 has no way to write a
 * double quote or a backslash inside a phrase (4.01 escapes them), so each becomes a space; runs
 * of whitespace collapse to one space and the ends are trimmed. `undefined` when nothing is left
 * to search for.
 */
export function searchPhrase(term: string): string | undefined {
  const words = term.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim();
  return words === "" ? undefined : `"${words}"`;
}

/** @internal The term of a free-text search as the dialect writes it, `undefined` for none. */
export function searchTerm(search: string, { ctx }: QueryEnv): string | undefined {
  const phrase = ctx.version === "v4" && ctx.dialect.v4SearchTerm === "phrase";
  return phrase ? searchPhrase(search) : search;
}

function searchOption(spec: ReadSpec, scope: Scope, env: QueryEnv): QueryOption | undefined {
  if (spec.search === undefined || spec.search === "") return undefined;
  const term = searchTerm(spec.search, env);
  if (term === undefined) return undefined;
  gate(scope, "searchable");
  // SAP Gateway's custom query option on v2.
  return [env.ctx.version === "v2" ? "search" : "$search", term];
}

/** What a read addresses, as the caller needs it to decode the answer. */
export interface ReadTarget {
  /** Qualified name of the entity type of the rows. */
  entityType: string;
  /** The entity set the read addresses. */
  entitySet: string;
  /** The answer is one entity (a key read). */
  single: boolean;
}

/** Everything one read comes down to. */
export interface ReadPlan {
  request: ODataRequest;
  target: ReadTarget;
  /**
   * The filters on to-one expansions, which the request does not hold: the read applies them to
   * the rows it answers. Absent when there are none.
   */
  related?: RelatedFilter[];
}

/**
 * Plans a read: the request and what its answer holds. A collection read, or a single-entity read
 * when `spec.key` is set (then only `select` and `expand` apply). `$format` and `Accept` are the
 * transport's business.
 *
 * @throws ODataQueryError when the read cannot be expressed or the service model refuses it;
 * `MATCHES_NOTHING` when the filter of the read itself can match no entity, and (with the
 * expansion's path) when the filter of an expansion can match none.
 */
export function planRead(spec: ReadSpec, model: ServiceModel, ctx: ProtocolContext): ReadPlan {
  const env: QueryEnv = { model, ctx };
  const set = openSet(spec.entitySet, env);
  const scope = rootScope(set, model);
  const path = encodePathSegment(spec.entitySet);
  const single = spec.key !== undefined;
  const target: ReadTarget = { entityType: scope.members?.name ?? "", entitySet: set.name, single };

  const v2 = ctx.version === "v2";
  const expands = resolveExpands(spec.expand, scope, "", env);
  // Before the filters of the expansions: a read whose own filter matches nothing is answered
  // empty, whatever the expansions ask for.
  const filter = single ? undefined : rootFilter(spec, scope, env);
  const related = settleExpandFilters(expands, env);
  const planned = (sent: ODataRequest): ReadPlan =>
    related.length > 0 ? { request: sent, target, related } : { request: sent, target };
  const expand = v2
    ? v2ExpandPaths(expands).join(",")
    : expands.map((node) => renderV4Expand(node, env)).join(",");

  let select = selectList(scope, spec.select, env);
  if (v2 && (select || hasSelect(expands))) {
    select = [...new Set([...(select ?? ["*"]), ...v2ExpandSelects(expands, env)])];
  }

  const query: QueryOption[] = [];
  if (single) {
    if (select) query.push(["$select", select.join(",")]);
    if (expand) query.push(["$expand", expand]);
    const key = encodePathSegment(keyPredicate(spec.key!, scope, env));
    return planned(request(`${path}${key}`, query));
  }

  // Sent also where the set declares no paging (`sap:pageable="false"`, `TopSupported` false):
  // services honour it there, and the service engine never returns more rows than `top`.
  const top = pageSize(spec.top, "$top");
  if (top !== undefined) query.push(["$top", String(top)]);
  const skip = pageSize(spec.skip, "$skip");
  if (skip) query.push(["$skip", String(skip)]);
  if (filter !== undefined) query.push(["$filter", filter]);
  if (select) query.push(["$select", select.join(",")]);
  const search = searchOption(spec, scope, env);
  if (search) query.push(search);
  const orderBy = orderByText(spec.orderBy, scope, env);
  if (orderBy !== undefined) query.push(["$orderby", orderBy]);
  if (spec.count) {
    gate(scope, "countable");
    query.push(v2 ? ["$inlinecount", "allpages"] : ["$count", "true"]);
  }
  if (expand) query.push(["$expand", expand]);
  return planned(request(path, query));
}

/**
 * The request of {@link planRead}, for callers that want nothing else.
 *
 * @throws ODataQueryError as {@link planRead}; `UNSUPPORTED_EXPAND` for a filter on a to-one
 * expansion, which takes more than this request ({@link ReadPlan.related}).
 */
export function buildReadRequest(
  spec: ReadSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
): ODataRequest {
  const { request, related } = planRead(spec, model, ctx);
  if (related) {
    const path = related[0]!.path.join(".");
    throw new ODataQueryError(
      "UNSUPPORTED_EXPAND",
      `"${path}": a filter on a to-one expansion takes a second request; read through the service`,
      { path },
    );
  }
  return request;
}

function request(path: string, query: QueryOption[]): ODataRequest {
  return query.length > 0 ? { method: "GET", path, query } : { method: "GET", path };
}

/** `/$count` answers in plain text; JSON stays acceptable so that an error arrives as JSON. */
const COUNT_ACCEPT = "text/plain, application/json;q=0.5";

/**
 * Builds the `/$count` request for a read: the number of entities matching `filter` and `search`,
 * as plain text (the request asks for it in its own `Accept` header; read the answer with
 * `readCount`). Everything else in the spec is ignored.
 *
 * @throws ODataQueryError as {@link buildReadRequest}.
 */
export function buildCountRequest(
  spec: ReadSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
): ODataRequest {
  const env: QueryEnv = { model, ctx };
  const set = openSet(spec.entitySet, env);
  const scope = rootScope(set, model);
  gate(scope, "countable");
  const query: QueryOption[] = [];
  const filter = rootFilter(spec, scope, env);
  if (filter !== undefined) query.push(["$filter", filter]);
  const search = searchOption(spec, scope, env);
  if (search) query.push(search);
  return {
    ...request(`${encodePathSegment(spec.entitySet)}/$count`, query),
    headers: { Accept: COUNT_ACCEPT },
  };
}
