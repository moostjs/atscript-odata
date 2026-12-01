import {
  encodePathSegment,
  formatKey,
  isODataValueError,
  structuredMembers,
  type StructuredMembers,
} from "../codec";
import type { EntitySetModel } from "../edm/model";
import { own } from "../edm/names";
import { ODataWriteError } from "./errors";
import type { WriteEnv } from "./options";

/** The collection a write addresses. */
export interface WriteCollection {
  /** The entity set whose capabilities apply. */
  set: EntitySetModel;
  /** The entity type of its entities; absent when the model does not declare it. */
  members?: StructuredMembers;
  /** Percent-encoded path of the collection, relative to the service root. */
  path: string;
}

/** The key predicate of an entity, `(K1=v1,K2=v2)`, not percent-encoded. */
function keyPredicate(
  members: StructuredMembers | undefined,
  key: Record<string, unknown>,
  env: WriteEnv,
): string {
  try {
    return formatKey(members?.name ?? "", key, env.model, env.ctx);
  } catch (error) {
    if (!isODataValueError(error)) throw error;
    throw new ODataWriteError("INVALID_KEY", error.message, { path: error.property, cause: error });
  }
}

/**
 * Resolves the entity set a write goes to: it has to exist, and to allow being addressed.
 *
 * @param addressed the request addresses the set itself (not so for a v2 function import that
 * only takes the key of one of its entities): it then has to be addressable
 */
export function openCollection(
  entitySet: string,
  env: WriteEnv,
  addressed = true,
): WriteCollection {
  const set = own(env.model.entitySets, entitySet);
  if (!set) {
    throw new ODataWriteError(
      "UNKNOWN_ENTITY_SET",
      `The service has no entity set "${entitySet}"`,
      {
        path: entitySet,
      },
    );
  }
  if (addressed && !set.capabilities.addressable) {
    throw new ODataWriteError(
      "NOT_ADDRESSABLE",
      `${entitySet} cannot be addressed directly, only through a navigation`,
      { path: entitySet },
    );
  }
  return {
    set,
    members: structuredMembers(set.entityType, "entity", env.model),
    path: encodePathSegment(entitySet),
  };
}

/** The percent-encoded path of one entity of a collection. */
export function entityPath(
  collection: WriteCollection,
  key: Record<string, unknown>,
  env: WriteEnv,
): string {
  return `${collection.path}${encodePathSegment(keyPredicate(collection.members, key, env))}`;
}
