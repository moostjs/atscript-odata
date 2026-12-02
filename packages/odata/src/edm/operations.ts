import type {
  ComplexTypeModel,
  EntityTypeModel,
  OperationModel,
  ParameterModel,
  PropertyModel,
  ServiceModel,
} from "./model";
import type { ODataVersion } from "./version";

/** What a bound operation is bound to: an entity type by qualified name, or its collection. */
export interface OperationBinding {
  type: string;
  collection: boolean;
}

/**
 * The name the engine calls an operation by: the import name on OData v2 and for an unbound v4
 * operation, the qualified name for a bound v4 one (an import cannot name a bound operation).
 */
export function operationName(operation: OperationModel, version: ODataVersion): string {
  if (version === "v2" || !operation.bound) return operation.importName ?? operation.name;
  return operation.name;
}

/**
 * Whether `name` names the operation: its qualified, local or import name (a call's name, an
 * `operations.exclude` entry).
 */
export function answersTo(operation: OperationModel, name: string): boolean {
  return operation.name === name || operation.localName === name || operation.importName === name;
}

/** The binding of a bound operation; `undefined` for an unbound one. */
export function bindingOf(operation: OperationModel): OperationBinding | undefined {
  const binding = operation.binding;
  return operation.bound && binding
    ? { type: binding.type.name, collection: binding.collection }
    : undefined;
}

/** Whether two operations are bound to the same: both unbound, or the same type and collection-ness. */
export function sameBinding(
  a: OperationBinding | undefined,
  b: OperationBinding | undefined,
): boolean {
  return a === undefined || b === undefined
    ? a === b
    : a.type === b.type && a.collection === b.collection;
}

/**
 * An operation as a message names it: its name, and on v4 for a bound one its binding in the
 * notation of a CSDL annotation target (`Ns.Release(Ns.Order)`), which tells overloads apart.
 */
export function operationLabel(
  name: string,
  binding: OperationBinding | undefined,
  version: ODataVersion,
): string {
  if (version === "v2" || !binding) return name;
  return `${name}(${binding.collection ? `Collection(${binding.type})` : binding.type})`;
}

/** The parameters a caller gives: all but v2 `Mode="Out"` ones. */
export function callableParameters(operation: OperationModel): ParameterModel[] {
  return operation.parameters.filter((parameter) => parameter.mode !== "Out");
}

/**
 * Whether a call may leave the parameter out: it is nullable, or `Core.OptionalParameter`, and
 * its field control is not `Mandatory`.
 */
export function isOptionalParameter(parameter: ParameterModel): boolean {
  return (
    (parameter.nullable || parameter.optional === true) &&
    parameter.fieldControl?.static !== "Mandatory"
  );
}

/** The structural property `name` of an entity or complex type, its own or inherited. */
function propertyOf(model: ServiceModel, type: string, name: string): PropertyModel | undefined {
  const seen = new Set<string>();
  for (let current: string | undefined = type; current && !seen.has(current); ) {
    seen.add(current);
    const declared: EntityTypeModel | ComplexTypeModel | undefined =
      model.entityTypes[current] ?? model.complexTypes[current];
    if (!declared) return undefined;
    if (Object.hasOwn(declared.properties, name)) return declared.properties[name];
    current = declared.baseType;
  }
  return undefined;
}

/**
 * Why `path` (`.` between segments) is no Boolean property of entity type `type`, through single
 * complex properties: what an availability path (`OperationModel.available`) must be. `undefined`
 * when it is one.
 */
export function booleanPathProblem(
  model: ServiceModel,
  type: string,
  path: string,
): string | undefined {
  const segments = path.split(".");
  let holder = type;
  for (const [i, segment] of segments.entries()) {
    const prop = propertyOf(model, holder, segment);
    const so = segments.slice(0, i + 1).join(".");
    if (!prop) return `"${so}" is not a property of ${model.entityTypes[type]?.localName ?? type}`;
    if (prop.collection) return `"${so}" is a collection`;
    if (i === segments.length - 1) {
      return prop.type.kind === "primitive" && prop.type.name === "Boolean"
        ? undefined
        : `"${path}" is not a Boolean`;
    }
    if (prop.type.kind !== "complex") return `"${so}" is not a complex property`;
    holder = prop.type.name;
  }
  return `"${path}" is not a property path`;
}
