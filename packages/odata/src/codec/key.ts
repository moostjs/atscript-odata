import type { EntityTypeModel, PropertyModel, ServiceModel } from "../edm/model";
import { own } from "../edm/names";
import { activeKey } from "../draft/keys";
import type { ProtocolContext } from "../protocol";
import { ODataValueError } from "./errors";
import { formatLiteral } from "./literal";
import { structuredMembers } from "./types";

/** The key properties of an entity type, in key order, inherited ones included. */
export function keyProperties(
  entityType: string | EntityTypeModel,
  model: ServiceModel,
): PropertyModel[] {
  const name = typeof entityType === "string" ? entityType : entityType.name;
  const members = structuredMembers(name, "entity", model);
  if (!members) {
    throw new ODataValueError("MISSING_KEY", `Entity type "${name}" is not declared in the model`);
  }
  if (members.key.length === 0) {
    throw new ODataValueError("MISSING_KEY", `Entity type "${name}" declares no key`);
  }
  return members.key.map((keyName) => {
    const property = members.properties[keyName];
    if (!property) {
      throw new ODataValueError(
        "MISSING_KEY",
        `Key property "${keyName}" of "${name}" is not a declared property`,
        { property: keyName },
      );
    }
    return property;
  });
}

/**
 * The key predicate of an entity, `(K1=v1,K2=v2)`: every key property by name, in key order, also
 * when there is only one. Not percent-encoded; see {@link encodePathSegment}. The key of a
 * draft-enabled type may leave out its draft parts: they are those of the active entity
 * (`IsActiveEntity=true`).
 *
 * @throws ODataValueError when a key property is missing, null, or not a valid literal.
 */
export function formatKey(
  entityType: string | EntityTypeModel,
  key: Record<string, unknown>,
  model: ServiceModel,
  ctx: ProtocolContext,
): string {
  const name = typeof entityType === "string" ? entityType : entityType.name;
  // An app's key of a draft-enabled type addresses the active entity (`IsActiveEntity=true`).
  const full = activeKey(model, name, key);
  const parts = keyProperties(entityType, model).map((property) => {
    const value = own(full, property.name);
    if (value === undefined || value === null) {
      throw new ODataValueError("MISSING_KEY", `Key property "${property.name}" is not provided`, {
        property: property.name,
      });
    }
    try {
      return `${property.name}=${formatLiteral(value, property, ctx, model)}`;
    } catch (error) {
      if (error instanceof ODataValueError) {
        throw new ODataValueError(error.code, `Key property "${property.name}": ${error.message}`, {
          edmType: error.edmType,
          property: property.name,
        });
      }
      throw error;
    }
  });
  return `(${parts.join(",")})`;
}

/**
 * Percent-encodes one segment of a resource path. Everything that is not safe inside a path
 * segment is encoded, `/`, `?`, `#`, `%`, `+` and spaces in particular; the characters that
 * structure a key predicate (`'`, `(`, `)`, `=`, `,`) and `:` are left readable.
 */
export function encodePathSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/%(3D|2C|3A)/g, decodeURIComponent);
}

/** `EntitySet(K1=v1,K2=v2)`, percent-encoded and ready for `ODataRequest.path`. */
export function formatEntityPath(
  entitySet: string,
  entityType: string | EntityTypeModel,
  key: Record<string, unknown>,
  model: ServiceModel,
  ctx: ProtocolContext,
): string {
  return encodePathSegment(`${entitySet}${formatKey(entityType, key, model, ctx)}`);
}
