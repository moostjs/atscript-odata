import type {
  ComplexTypeModel,
  EdmPrimitive,
  EntityTypeModel,
  EnumTypeModel,
  NavigationModel,
  PropertyModel,
  ServiceModel,
  TypedElement,
  TypeRef,
} from "../edm/model";
import { own, typeChain } from "../edm/names";

/**
 * The type of a value as the codec needs it. A `PropertyModel` or `ParameterModel` is one; the
 * extra `dateOnly` flag tells a calendar-date `Edm.DateTime` from a timestamp.
 */
export type CodecType = TypedElement & { dateOnly?: boolean };

export type ResolvedType =
  | { kind: "primitive"; name: EdmPrimitive }
  | { kind: "enum"; name: string; enumType?: EnumTypeModel }
  | { kind: "complex" | "entity"; name: string };

/**
 * Follows a type definition to its underlying primitive and attaches the enum declaration. A type
 * definition that cannot be resolved (no model given, or not declared in it) becomes `Untyped`.
 */
export function resolveType(type: TypeRef, model?: ServiceModel): ResolvedType {
  switch (type.kind) {
    case "primitive":
      return type;
    case "typeDefinition": {
      const definition = model?.typeDefinitions[type.name];
      return { kind: "primitive", name: definition ? definition.underlyingType : "Untyped" };
    }
    case "enum":
      return { kind: "enum", name: type.name, enumType: model?.enumTypes[type.name] };
    default:
      return { kind: type.kind, name: type.name };
  }
}

/** The members of a structured type with those of its base types folded in, base first. */
export interface StructuredMembers {
  /** Qualified name of the type. */
  name: string;
  kind: "entity" | "complex";
  properties: Record<string, PropertyModel>;
  navigations: Record<string, NavigationModel>;
  /** Key property names of an entity type, in declaration order (inherited when not redeclared). */
  key: string[];
}

/**
 * The merged members of the types with a base type, by model: a decoder asks for them for every
 * row. A model is not changed once it is used (what alters one makes a new model).
 */
const merged = new WeakMap<
  ServiceModel,
  Map<EntityTypeModel | ComplexTypeModel, StructuredMembers>
>();

export function structuredMembers(
  name: string,
  kind: "entity" | "complex",
  model: ServiceModel,
): StructuredMembers | undefined {
  const types: Record<string, EntityTypeModel | ComplexTypeModel> =
    kind === "entity" ? model.entityTypes : model.complexTypes;
  const type = own(types, name);
  if (!type) return undefined;
  const ownKey = "key" in type ? type.key : [];
  if (!type.baseType) {
    return {
      name,
      kind,
      properties: type.properties,
      navigations: type.navigations,
      key: ownKey,
    };
  }

  let known = merged.get(model);
  if (!known) merged.set(model, (known = new Map()));
  const found = known.get(type);
  if (found) return found;
  const members: StructuredMembers = {
    name,
    kind,
    properties: {},
    navigations: {},
    key: [],
  };
  for (const link of typeChain(types, name)) {
    Object.assign(members.properties, link.properties);
    Object.assign(members.navigations, link.navigations);
    if ("key" in link && link.key.length > 0) members.key = link.key;
  }
  known.set(type, members);
  return members;
}

const NUMERIC = new Set([
  "Byte",
  "SByte",
  "Int16",
  "Int32",
  "Int64",
  "Decimal",
  "Double",
  "Single",
]);

export function isNumberType(type: TypeRef, model?: ServiceModel): boolean {
  const resolved = resolveType(type, model);
  return resolved.kind === "primitive" && NUMERIC.has(resolved.name);
}

export function isStringType(type: TypeRef, model?: ServiceModel): boolean {
  const resolved = resolveType(type, model);
  return resolved.kind === "primitive" && resolved.name === "String";
}
