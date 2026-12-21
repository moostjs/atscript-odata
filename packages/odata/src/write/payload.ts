import {
  encodeEntity,
  isODataValueError,
  structuredMembers,
  type StructuredMembers,
} from "../codec";
import type { NavigationModel, PropertyModel } from "../edm/model";
import { isObject, own } from "../edm/names";
import { ODataWriteError } from "./errors";
import type { WriteEnv } from "./options";

export type WriteMode = "create" | "update" | "replace";

type Json = Record<string, unknown>;

/** Whether a property may not be part of a payload of the given kind. */
function isReadOnly(property: PropertyModel, mode: WriteMode): boolean {
  if (property.computed) return true;
  return mode === "create" ? property.updateOnly : property.immutable;
}

interface Pruned {
  /** The members that go into the payload, values still Atscript-side. */
  kept: Json;
  /** Related entities to insert with the entity (create only). */
  nested: { navigation: NavigationModel; value: unknown; label: string }[];
}

/**
 * Sorts the members of a structured value: writable properties are kept (complex values are
 * sorted the same way), read-only ones are dropped, navigations are set aside, members the type
 * does not declare are refused (also on an open type).
 */
function prune(
  data: Json,
  members: StructuredMembers | undefined,
  mode: WriteMode,
  env: WriteEnv,
  at: string,
  dropped: string[],
): Pruned {
  const pruned: Pruned = { kept: {}, nested: [] };
  for (const [name, value] of Object.entries(data)) {
    if (value === undefined) continue;
    const label = `${at}${name}`;
    const navigation = own(members?.navigations, name);
    if (navigation) {
      if (members?.kind !== "entity") {
        throw new ODataWriteError(
          "UNSUPPORTED_NAVIGATION",
          `"${label}" is a navigation inside a complex value; it cannot be written`,
          { path: label },
        );
      }
      if (mode !== "create") {
        throw new ODataWriteError(
          "UNSUPPORTED_DEEP_UPDATE",
          `"${label}" is a navigation: related entities can be sent with a create only; write them one by one`,
          { path: label },
        );
      }
      // Nothing related to insert.
      if (value !== null) pruned.nested.push({ navigation, value, label });
      continue;
    }

    const property = own(members?.properties, name);
    if (!property) {
      throw new ODataWriteError(
        "UNKNOWN_PROPERTY",
        `"${label}": ${members?.name ?? "the type"} has no property "${name}"`,
        { path: label },
      );
    }
    if (isReadOnly(property, mode)) {
      dropped.push(label);
      continue;
    }
    if (value === null && property.collection) {
      // A collection is never null (CSDL, Nullable): emptied, it is the empty one.
      pruned.kept[name] = [];
      continue;
    }
    pruned.kept[name] =
      property.type.kind === "complex"
        ? pruneComplex(value, property, mode, env, label, dropped)
        : value;
  }
  return pruned;
}

function pruneComplex(
  value: unknown,
  property: PropertyModel,
  mode: WriteMode,
  env: WriteEnv,
  label: string,
  dropped: string[],
): unknown {
  const members = structuredMembers(property.type.name, "complex", env.model);
  const one = (item: unknown, at: string): unknown =>
    isObject(item) ? prune(item, members, mode, env, at, dropped).kept : item;
  return Array.isArray(value)
    ? value.map((item, index) => one(item, `${label}.${index}.`))
    : one(value, `${label}.`);
}

/**
 * v4: the `@odata.type` of an entity payload of `typeName` when the type takes part in
 * inheritance (it has a base type, or another entity type of the model derives from it). A
 * service may then not take the type of a payload for granted: WCF Data Services refuse a create,
 * update or replace without it ("Type information must be specified for types that take part in
 * inheritance"). The type of the entity set (or of the navigation) is sent: a service takes it
 * for an entity of a type derived from it too.
 */
function typeAnnotation(typeName: string, env: WriteEnv): string | undefined {
  if (env.ctx.version !== "v4" || !typeName) return undefined;
  const { entityTypes } = env.model;
  const inherits =
    own(entityTypes, typeName)?.baseType !== undefined ||
    Object.values(entityTypes).some((type) => type.baseType === typeName);
  return inherits ? `#${typeName}` : undefined;
}

/**
 * Builds the JSON payload of one entity.
 *
 * - `undefined` members are left out
 * - `null` for a collection-valued property goes out as the empty collection, in a complex value too
 * - declared properties are encoded by type (`encodeEntity`), complex values included
 * - `computed` properties never go out; `immutable` ones not in an update or replace;
 *   `updateOnly` ones not in a create. They are dropped and listed in `dropped`
 * - a navigation member holds related entities to create with the entity (deep insert): an array
 *   for a to-many navigation, an object for a to-one. Each is built by the rules of a create.
 *   `null` means none and is left out. In an update or replace a navigation member is refused
 * - a member the type does not declare is refused, also on an open type
 * - v4: an entity of a type that takes part in inheritance carries its type as `@odata.type`,
 *   first (`typeAnnotation`); a related entity of a deep insert too
 *
 * @param at path of the entity in the caller's payload: empty, or ending with `.`
 */
export function entityPayload(
  data: Json,
  typeName: string,
  mode: WriteMode,
  env: WriteEnv,
  at: string,
  dropped: string[],
): Json {
  const members = typeName ? structuredMembers(typeName, "entity", env.model) : undefined;
  const { kept, nested } = prune(data, members, mode, env, at, dropped);
  let wire: Json;
  try {
    const type = typeAnnotation(typeName, env);
    const encoded = encodeEntity(kept, typeName, env.model, env.ctx);
    wire = type ? { "@odata.type": type, ...encoded } : encoded;
  } catch (error) {
    if (!isODataValueError(error)) throw error;
    const path = error.property ? `${at}${error.property}` : undefined;
    throw new ODataWriteError("INVALID_VALUE", `${at}${error.message}`, { path, cause: error });
  }
  for (const { navigation, value, label } of nested) {
    const one = (item: unknown, itemLabel: string): Json => {
      if (!isObject(item)) {
        throw new ODataWriteError(
          "INVALID_VALUE",
          `"${itemLabel}" has to be an object: an entity to create with its parent`,
          { path: itemLabel },
        );
      }
      return entityPayload(item, navigation.target, "create", env, `${itemLabel}.`, dropped);
    };
    if (navigation.collection !== Array.isArray(value)) {
      throw new ODataWriteError(
        "INVALID_VALUE",
        navigation.collection
          ? `"${label}" is a to-many navigation and takes an array of entities`
          : `"${label}" is a to-one navigation and takes one entity`,
        { path: label },
      );
    }
    wire[navigation.name] = Array.isArray(value)
      ? value.map((item, index) => one(item, `${label}.${index}`))
      : one(value, label);
  }
  return wire;
}
