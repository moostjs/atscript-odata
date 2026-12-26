import type { EdmPrimitive, ServiceModel, TypedElement } from "../edm/model";
import { own } from "../edm/names";
import type { PlanPrimitive } from "./types";

/**
 * The Atscript primitive of each Edm type that has one. A date-only `DateTime` (v2
 * `sap:display-format="Date"`) is a `string.day`, as an `Edm.Date` is. An `Edm.String` stays a
 * `string` whatever it holds: an email address (`Communication.IsEmailAddress`, v2
 * `sap:semantics="email"`) gets no `string.email`, whose pattern would refuse the `""` a service
 * sends for an unfilled one.
 */
export const EDM_PRIMITIVES: ReadonlyMap<EdmPrimitive, PlanPrimitive> = new Map<
  EdmPrimitive,
  PlanPrimitive
>([
  ["String", "string"],
  ["Binary", "string"],
  ["Time", "string"],
  ["TimeOfDay", "string"],
  ["Duration", "string"],
  ["Boolean", "boolean"],
  ["Byte", "number.int.uint8"],
  ["SByte", "number.int.int8"],
  ["Int16", "number.int.int16"],
  ["Int32", "number.int.int32"],
  ["Int64", "long"],
  ["Decimal", "decimal"],
  ["Double", "number.double"],
  ["Single", "number.single"],
  ["Guid", "string.uuid"],
  ["DateTime", "number.timestamp"],
  ["DateTimeOffset", "string.isoDate"],
  ["Date", "string.day"],
]);

/** Why a member is left out for its name: see {@link isInheritedName}. */
export const INHERITED =
  "every JavaScript object inherits a member of that name, so no type can declare it";

/**
 * Whether a field cannot have this name: `constructor`, `toString`, `valueOf` and the other members
 * every JavaScript object inherits. In the class a declaration is compiled to it would redefine the
 * inherited member, and Atscript refuses it.
 */
export function isInheritedName(name: string): boolean {
  return name in Object.prototype;
}

/** Why a structural property or a parameter has no Atscript type; `undefined` when it has one. */
export function typeProblem({ type }: TypedElement, model: ServiceModel): string | undefined {
  switch (type.kind) {
    case "primitive":
      return EDM_PRIMITIVES.has(type.name) ? undefined : `Edm.${type.name} has no Atscript type`;
    case "typeDefinition": {
      const definition = own(model.typeDefinitions, type.name);
      if (!definition) return `type definition ${type.name} is not declared in this service`;
      const { underlyingType: name } = definition;
      return EDM_PRIMITIVES.has(name) ? undefined : `Edm.${name} has no Atscript type`;
    }
    case "enum":
      return own(model.enumTypes, type.name)
        ? undefined
        : `enumeration type ${type.name} is not declared in this service`;
    case "complex":
      return own(model.complexTypes, type.name)
        ? undefined
        : `complex type ${type.name} is not declared in this service`;
    default:
      return "a structural property cannot hold an entity; only navigation properties can";
  }
}

/**
 * Why the generated type of an entity or complex type has no property for `property`, its name or
 * its type; `undefined` when it has one. The one rule of the generator, which lists it, and of the
 * reads, which must not take such a property for one the app's type left out (`declaredSelect`).
 * Draft machinery is left out beside it (`isDraftMember`).
 */
export function propertyProblem(
  property: TypedElement & { name: string },
  model: ServiceModel,
): string | undefined {
  return isInheritedName(property.name) ? INHERITED : typeProblem(property, model);
}
