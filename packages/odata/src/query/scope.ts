import { structuredMembers, type StructuredMembers } from "../codec/types";
import type { EntitySetModel, NavigationModel, PropertyModel, ServiceModel } from "../edm/model";
import { isDraftMember } from "../draft/members";
import { own } from "../edm/names";
import type { ProtocolContext } from "../protocol";
import { ODataQueryError } from "./errors";

export interface QueryEnv {
  model: ServiceModel;
  ctx: ProtocolContext;
  /** Add the unit or currency property of every selected amount or quantity to `$select`. */
  selectUnits: boolean;
  /**
   * The engine's own condition on a draft-enabled set's draft machinery (`IsActiveEntity eq
   * true`): only then may a path name it. A caller's path naming it is an unknown property.
   */
  draftMachinery?: true;
}

/** An entity set whose capability lists may name a path of the current scope. */
export interface Owner {
  set: EntitySetModel;
  /** OData path from the set's entity type to the scope's type: empty, or ending with `/`. */
  prefix: string;
}

/** The structured type property paths are resolved against, and who restricts its use. */
export interface Scope {
  /** Absent when the type is not in the model. */
  members?: StructuredMembers;
  /** Outermost first. */
  owners: Owner[];
  /** Caller-side path of the scope for error reporting: empty, or ending with `.`. */
  label: string;
}

export interface ResolvedPath {
  /** The path as the caller wrote it, with the scope label in front. */
  label: string;
  /** OData spelling relative to the scope the path was resolved in (`Address/City`). */
  odata: string;
  /** The structural property the path ends at, when the model knows it. */
  property?: PropertyModel;
  /** The navigation property the path ends at. */
  navigation?: NavigationModel;
  /** Scope holding the last segment. */
  parent: Scope;
  /** OData path to that scope: empty, or ending with `/`. */
  parentPath: string;
  viaNavigation: boolean;
  viaComplex: boolean;
}

export function rootScope(set: EntitySetModel, model: ServiceModel): Scope {
  return {
    members: structuredMembers(set.entityType, "entity", model),
    owners: [{ set, prefix: "" }],
    label: "",
  };
}

/** The entity set a navigation of the scope leads to, by the innermost binding that names it. */
function boundSet(
  scope: Scope,
  navigation: string,
  model: ServiceModel,
): EntitySetModel | undefined {
  for (let i = scope.owners.length - 1; i >= 0; i--) {
    const owner = scope.owners[i]!;
    const target = own(owner.set.navigationBindings, `${owner.prefix}${navigation}`);
    const set = target === undefined ? undefined : own(model.entitySets, target);
    if (set) return set;
  }
  return undefined;
}

/**
 * The scope of a navigation target.
 *
 * - `path`: the navigation is a segment of a longer path (`Category/Name` in a filter), so the
 *   sets above keep a say through their path-based capability lists.
 * - `resource`: the target is addressed on its own (the options of a v4 `$expand`); only the set
 *   it is bound to applies.
 */
export function navigationScope(
  scope: Scope,
  navigation: NavigationModel,
  name: string,
  mode: "path" | "resource",
  model: ServiceModel,
): Scope {
  const bound = boundSet(scope, name, model);
  const owners =
    mode === "path"
      ? scope.owners.map((owner) => ({ set: owner.set, prefix: `${owner.prefix}${name}/` }))
      : [];
  if (bound) owners.push({ set: bound, prefix: "" });
  return {
    members: structuredMembers(navigation.target, "entity", model),
    owners,
    label: `${scope.label}${name}.`,
  };
}

function complexScope(scope: Scope, property: PropertyModel, model: ServiceModel): Scope {
  return {
    members: structuredMembers(property.type.name, "complex", model),
    owners: scope.owners.map((owner) => ({
      set: owner.set,
      prefix: `${owner.prefix}${property.name}/`,
    })),
    label: `${scope.label}${property.name}.`,
  };
}

/**
 * Resolves a `.`-separated property path through complex types and to-one navigations.
 *
 * @throws ODataQueryError `UNKNOWN_PROPERTY` for a segment the model does not declare (also on an
 * open type: undeclared properties cannot be used), `UNSUPPORTED_FILTER` for a path that runs
 * through a collection.
 */
export function resolvePath(scope: Scope, path: string, env: QueryEnv): ResolvedPath {
  const label = `${scope.label}${path}`;
  const segments = path.split(".");
  if (segments.includes("")) {
    throw new ODataQueryError("UNKNOWN_PROPERTY", `"${label}" is not a property path`, {
      path: label,
    });
  }
  const odata = segments.join("/");
  let current = scope;
  let parentPath = "";
  let viaNavigation = false;
  let viaComplex = false;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    const last = i === segments.length - 1;
    const { members } = current;
    if (!members) break;
    // The draft machinery of a draft-enabled type is no member of the app's.
    if (!env.draftMachinery && isDraftMember(env.model, members.name, segment)) {
      throw new ODataQueryError(
        "UNKNOWN_PROPERTY",
        `"${label}": ${members.name} has no property "${segment}" (draft machinery is no field)`,
        { path: label },
      );
    }

    const property = own(members.properties, segment);
    if (property) {
      if (last) {
        return { label, odata, parent: current, parentPath, viaNavigation, viaComplex, property };
      }
      if (property.type.kind !== "complex") {
        throw new ODataQueryError(
          "UNKNOWN_PROPERTY",
          `"${label}": "${segment}" is not a structured property, it has no "${segments[i + 1]}"`,
          { path: label },
        );
      }
      if (property.collection) {
        throw new ODataQueryError(
          "UNSUPPORTED_FILTER",
          `"${label}" runs through the collection "${segment}"; a collection cannot be part of a property path`,
          { path: label },
        );
      }
      current = complexScope(current, property, env.model);
      parentPath += `${segment}/`;
      viaComplex = true;
      continue;
    }

    const navigation = own(members.navigations, segment);
    if (navigation) {
      if (last) {
        return { label, odata, parent: current, parentPath, viaNavigation, viaComplex, navigation };
      }
      if (navigation.collection) {
        throw new ODataQueryError(
          "UNSUPPORTED_FILTER",
          `"${label}" runs through the to-many navigation "${segment}"; use a $some / $none predicate on it`,
          { path: label },
        );
      }
      current = navigationScope(current, navigation, segment, "path", env.model);
      parentPath += `${segment}/`;
      viaNavigation = true;
      continue;
    }

    throw new ODataQueryError(
      "UNKNOWN_PROPERTY",
      `"${label}": ${members.name} has no property "${segment}"`,
      { path: label },
    );
  }
  throw new ODataQueryError("UNKNOWN_PROPERTY", `"${label}" is not a property path`, {
    path: label,
  });
}

/** `path`, or one of its parents, is named in a capability list. */
export function isListed(list: readonly string[], path: string): boolean {
  return list.some((entry) => {
    const listed = entry.replace(/\./g, "/");
    return path === listed || path.startsWith(`${listed}/`);
  });
}

/** The entity set that says a path may not be used the given way, if any does. */
export function restrictedBy(
  resolved: ResolvedPath,
  list: "nonFilterable" | "nonSortable",
): EntitySetModel | undefined {
  const tail = resolved.odata.slice(resolved.parentPath.length);
  return resolved.parent.owners.find((owner) =>
    isListed(owner.set.capabilities[list], `${owner.prefix}${tail}`),
  )?.set;
}

/**
 * A path ends at a single value the service lets a read be sorted by. The set-level `sortable`
 * flag is checked by the caller.
 */
export function sortableBy(resolved: ResolvedPath): boolean {
  const { property } = resolved;
  return (
    !resolved.navigation &&
    !property?.collection &&
    property?.type.kind !== "complex" &&
    restrictedBy(resolved, "nonSortable") === undefined &&
    property?.sortable !== false
  );
}
