import { detachedMap, type OperationEntry, type ParseContext } from "./context";
import { readAnnotations } from "./expression";
import type {
  AnnotationMap,
  ComplexTypeModel,
  EdmPrimitive,
  EntitySetModel,
  EntityTypeModel,
  EnumTypeModel,
  NavigationModel,
  OperationModel,
  ParameterModel,
  PropertyModel,
  SingletonModel,
  TypeDefinitionModel,
  TypedElement,
  TypeFacets,
  TypeRef,
} from "./model";
import { put, splitCollection } from "./names";
import {
  applySapLabel,
  applySapPropertyAttributes,
  applySapSetAttributes,
  defaultCapabilities,
} from "./normalize";
import { childOf, childrenOf, type XmlElement } from "./xml";

const PRIMITIVES: ReadonlySet<string> = new Set<EdmPrimitive>([
  "Binary",
  "Boolean",
  "Byte",
  "Date",
  "DateTime",
  "DateTimeOffset",
  "Decimal",
  "Double",
  "Duration",
  "Guid",
  "Int16",
  "Int32",
  "Int64",
  "SByte",
  "Single",
  "Stream",
  "String",
  "Time",
  "TimeOfDay",
  "Geography",
  "Geometry",
  "Untyped",
]);

const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "MERGE", "DELETE"] as const;

/** An operation import of a v4 container, to be linked to its operation once all are read. */
export interface OperationImport {
  name: string;
  /** Qualified name of the imported function or action. */
  operation: string;
  entitySet?: string;
  annotations: AnnotationMap;
}

// ---------------------------------------------------------------------------------------------
// Types

function primitiveOf(edmName: string): EdmPrimitive {
  const name = edmName.startsWith("Edm.") ? edmName.slice(4) : edmName;
  if (PRIMITIVES.has(name)) return name as EdmPrimitive;
  if (name.startsWith("Geography")) return "Geography";
  if (name.startsWith("Geometry")) return "Geometry";
  return "Untyped";
}

function typeRef(name: string, ctx: ParseContext): TypeRef {
  if (name.startsWith("Edm.")) return { kind: "primitive", name: primitiveOf(name) };
  const kind = ctx.kinds.get(name);
  if (kind) return { kind, name };
  ctx.warn("unresolved-type", `Type "${name}" is not declared in this document`);
  return { kind: "primitive", name: "Untyped" };
}

function toInteger(value: string | undefined): number | undefined {
  return value !== undefined && /^\d+$/.test(value.trim()) ? Number(value) : undefined;
}

function toBoolean(value: string | undefined): boolean | undefined {
  return value === "true" ? true : value === "false" ? false : undefined;
}

function readFacets(element: XmlElement): TypeFacets {
  const facets: TypeFacets = {};
  // `MaxLength="Max"` states no limit.
  const maxLength = toInteger(element.attrs.MaxLength);
  if (maxLength !== undefined) facets.maxLength = maxLength;
  const fixedLength = toBoolean(element.attrs.FixedLength);
  if (fixedLength !== undefined) facets.fixedLength = fixedLength;
  const precision = toInteger(element.attrs.Precision);
  if (precision !== undefined) facets.precision = precision;
  const scale = element.attrs.Scale?.toLowerCase();
  const scaleFacet = scale === "variable" || scale === "floating" ? scale : toInteger(scale);
  if (scaleFacet !== undefined) facets.scale = scaleFacet;
  if (element.sap["variable-scale"] === "true") facets.scale = "variable";
  const unicode = toBoolean(element.attrs.Unicode);
  if (unicode !== undefined) facets.unicode = unicode;
  if (element.attrs.SRID !== undefined) facets.srid = element.attrs.SRID;
  return facets;
}

function readTyped(
  element: XmlElement,
  ctx: ParseContext,
  type = element.attrs.Type ?? "Edm.String",
): TypedElement {
  const { name, collection } = splitCollection(ctx.names.type(type));
  return {
    type: typeRef(name, ctx),
    collection,
    nullable: element.attrs.Nullable !== "false",
    ...readFacets(element),
  };
}

function readProperty(element: XmlElement, ctx: ParseContext): PropertyModel {
  const property: PropertyModel = {
    name: element.attrs.Name ?? "",
    ...readTyped(element, ctx),
    computed: false,
    immutable: false,
    updateOnly: false,
    valueLists: [],
    annotations: {},
  };
  if (element.attrs.DefaultValue !== undefined) property.defaultValue = element.attrs.DefaultValue;
  if (element.attrs.ConcurrencyMode === "Fixed") property.concurrencyToken = true;
  // Entity Framework services mark server-generated columns this way.
  const generated = element.ext.StoreGeneratedPattern;
  if (generated === "Identity" || generated === "Computed") property.computed = true;
  applySapPropertyAttributes(property, element.sap);
  readAnnotations(element, ctx.names, property.annotations);
  return property;
}

function readNavigation(
  element: XmlElement,
  owner: string,
  ctx: ParseContext,
): NavigationModel | undefined {
  const name = element.attrs.Name ?? "";
  const annotations: AnnotationMap = {};
  const label = applySapLabel(element.sap, annotations);
  readAnnotations(element, ctx.names, annotations);

  let navigation: NavigationModel;
  if (element.attrs.Relationship !== undefined) {
    const ends = readAssociationEnds(element, ctx);
    if (!ends) {
      ctx.warn(
        "unresolved-navigation",
        `Navigation property "${owner}/${name}": association "${element.attrs.Relationship}" or its "${element.attrs.ToRole}" end is missing`,
      );
      return undefined;
    }
    navigation = { name, ...ends, annotations };
  } else if (element.attrs.Type !== undefined) {
    const { name: target, collection } = splitCollection(ctx.names.type(element.attrs.Type));
    const constraints = childrenOf(element, "ReferentialConstraint")
      .filter((item) => item.attrs.Property && item.attrs.ReferencedProperty)
      .map((item) => ({
        property: item.attrs.Property!,
        referencedProperty: item.attrs.ReferencedProperty!,
      }));
    navigation = {
      name,
      target,
      collection,
      nullable: !collection && element.attrs.Nullable !== "false",
      constraints,
      annotations,
    };
    if (element.attrs.Partner) navigation.partner = element.attrs.Partner;
    if (element.attrs.ContainsTarget === "true") navigation.containsTarget = true;
    if (constraints.length > 0) navigation.dependent = "local";
  } else {
    ctx.warn("unresolved-navigation", `Navigation property "${owner}/${name}" has no target`);
    return undefined;
  }
  if (label !== undefined) navigation.label = label;
  return navigation;
}

type AssociationEnds = Pick<
  NavigationModel,
  "target" | "collection" | "nullable" | "constraints" | "dependent" | "association"
>;

/** Resolves a v2 navigation property through its association. */
function readAssociationEnds(element: XmlElement, ctx: ParseContext): AssociationEnds | undefined {
  const associationName = ctx.names.name(element.attrs.Relationship ?? "");
  const fromRole = element.attrs.FromRole ?? "";
  const toRole = element.attrs.ToRole ?? "";
  const association = ctx.associations.get(associationName);
  const toEnd = association?.children.find(
    (child) => child.name === "End" && child.attrs.Role === toRole,
  );
  if (!association || !toEnd?.attrs.Type) return undefined;

  const multiplicity = toEnd.attrs.Multiplicity;
  const result: AssociationEnds = {
    target: ctx.names.name(toEnd.attrs.Type),
    collection: multiplicity === "*" || multiplicity === "0..*",
    nullable: multiplicity === "0..1",
    constraints: [],
    association: { name: associationName, toRole, fromRole },
  };

  const constraint = childOf(association, "ReferentialConstraint");
  const principal = constraint && childOf(constraint, "Principal");
  const dependent = constraint && childOf(constraint, "Dependent");
  if (principal && dependent) {
    const principalRefs = propertyRefs(principal);
    const dependentRefs = propertyRefs(dependent);
    const pairs = Math.min(principalRefs.length, dependentRefs.length);
    const side =
      dependent.attrs.Role === fromRole && principal.attrs.Role === toRole
        ? "local"
        : principal.attrs.Role === fromRole && dependent.attrs.Role === toRole
          ? "target"
          : undefined;
    if (side) {
      const [local, remote] =
        side === "local" ? [dependentRefs, principalRefs] : [principalRefs, dependentRefs];
      for (let i = 0; i < pairs; i++) {
        result.constraints.push({ property: local[i]!, referencedProperty: remote[i]! });
      }
      if (pairs > 0) result.dependent = side;
    }
  }
  return result;
}

function propertyRefs(element: XmlElement): string[] {
  return childrenOf(element, "PropertyRef")
    .map((ref) => ref.attrs.Name)
    .filter((name): name is string => !!name);
}

function readMembers(
  element: XmlElement,
  typeName: string,
  ctx: ParseContext,
): Pick<EntityTypeModel, "properties" | "navigations"> {
  const properties: Record<string, PropertyModel> = {};
  const navigations: Record<string, NavigationModel> = {};
  for (const child of element.children) {
    if (child.name === "Property") {
      const property = readProperty(child, ctx);
      put(properties, property.name, property);
    } else if (child.name === "NavigationProperty") {
      const navigation = readNavigation(child, typeName, ctx);
      if (navigation) put(navigations, navigation.name, navigation);
    }
  }
  return { properties, navigations };
}

type Inheritance = Pick<EntityTypeModel, "baseType" | "abstract" | "open">;

function readInheritance(element: XmlElement, ctx: ParseContext): Inheritance {
  const result: Inheritance = {};
  if (element.attrs.BaseType) result.baseType = ctx.names.name(element.attrs.BaseType);
  if (element.attrs.Abstract === "true") result.abstract = true;
  if (element.attrs.OpenType === "true") result.open = true;
  return result;
}

function readEntityType(
  element: XmlElement,
  namespace: string,
  ctx: ParseContext,
): EntityTypeModel {
  const localName = element.attrs.Name ?? "";
  const name = `${namespace}.${localName}`;
  const annotations: AnnotationMap = {};
  const label = applySapLabel(element.sap, annotations);
  const key = childOf(element, "Key");
  const type: EntityTypeModel = {
    name,
    localName,
    ...readInheritance(element, ctx),
    key: key ? propertyRefs(key) : [],
    ...readMembers(element, name, ctx),
    annotations,
  };
  if (element.attrs.HasStream === "true" || element.meta.HasStream === "true") {
    type.hasStream = true;
  }
  if (element.sap.semantics?.trim() === "parameters") type.parameters = true;
  if (label !== undefined) type.label = label;
  readAnnotations(element, ctx.names, annotations);
  return type;
}

function readComplexType(
  element: XmlElement,
  namespace: string,
  ctx: ParseContext,
): ComplexTypeModel {
  const localName = element.attrs.Name ?? "";
  const name = `${namespace}.${localName}`;
  const annotations: AnnotationMap = {};
  const label = applySapLabel(element.sap, annotations);
  const type: ComplexTypeModel = {
    name,
    localName,
    ...readInheritance(element, ctx),
    ...readMembers(element, name, ctx),
    annotations,
  };
  if (label !== undefined) type.label = label;
  readAnnotations(element, ctx.names, annotations);
  return type;
}

function readEnumType(element: XmlElement, namespace: string, ctx: ParseContext): EnumTypeModel {
  const localName = element.attrs.Name ?? "";
  const name = `${namespace}.${localName}`;
  const members = childrenOf(element, "Member");
  // With no values written, members count up from zero in declaration order.
  const implicitValues = members.every((member) => member.attrs.Value === undefined);
  const type: EnumTypeModel = {
    name,
    localName,
    underlyingType: primitiveOf(element.attrs.UnderlyingType ?? "Edm.Int32"),
    isFlags: element.attrs.IsFlags === "true",
    members: members.map((member, index) => {
      const memberName = member.attrs.Name ?? "";
      const value = implicitValues ? index : Number(member.attrs.Value);
      if (childOf(member, "Annotation")) {
        readAnnotations(member, ctx.names, detachedMap(ctx, `${name}/${memberName}`));
      }
      return Number.isFinite(value) ? { name: memberName, value } : { name: memberName };
    }),
    annotations: {},
  };
  readAnnotations(element, ctx.names, type.annotations);
  return type;
}

function readTypeDefinition(
  element: XmlElement,
  namespace: string,
  ctx: ParseContext,
): TypeDefinitionModel {
  const localName = element.attrs.Name ?? "";
  const definition: TypeDefinitionModel = {
    name: `${namespace}.${localName}`,
    localName,
    underlyingType: primitiveOf(element.attrs.UnderlyingType ?? "Edm.String"),
    ...readFacets(element),
    annotations: {},
  };
  readAnnotations(element, ctx.names, definition.annotations);
  return definition;
}

// ---------------------------------------------------------------------------------------------
// Operations

function readParameter(element: XmlElement, ctx: ParseContext): ParameterModel {
  const parameter: ParameterModel = {
    name: element.attrs.Name ?? "",
    ...readTyped(element, ctx),
    annotations: {},
  };
  const mode = element.attrs.Mode;
  if (mode === "In" || mode === "Out" || mode === "InOut") parameter.mode = mode;
  const { "display-format": displayFormat, ...sap } = element.sap;
  // A calendar date, as on a property: `sap:display-format="Date"` on an `Edm.DateTime`.
  const date =
    displayFormat === "Date" &&
    parameter.type.kind === "primitive" &&
    parameter.type.name === "DateTime";
  if (date) parameter.dateOnly = true;
  const label = applySapLabel(date ? sap : element.sap, parameter.annotations);
  if (label !== undefined) parameter.label = label;
  readAnnotations(element, ctx.names, parameter.annotations);
  return parameter;
}

function parameterSignature(element: XmlElement, ctx: ParseContext): string[] {
  return childrenOf(element, "Parameter").map((parameter) =>
    ctx.names.type(parameter.attrs.Type ?? "Edm.String"),
  );
}

/** A v4 `Function` or `Action`. */
function readOperation(element: XmlElement, namespace: string, ctx: ParseContext): OperationEntry {
  const localName = element.attrs.Name ?? "";
  const name = `${namespace}.${localName}`;
  const kind = element.name === "Function" ? "function" : "action";
  const parameters = childrenOf(element, "Parameter").map((parameter) =>
    readParameter(parameter, ctx),
  );
  const signature = parameterSignature(element, ctx);
  const overload = `${name}(${signature.join(",")})`;
  const bound = element.attrs.IsBound === "true";
  const binding = bound ? parameters.shift() : undefined;
  const model: OperationModel = {
    name,
    localName,
    kind,
    httpMethod: kind === "function" ? "GET" : "POST",
    bound,
    parameters,
    annotations: {},
  };
  if (binding) {
    model.binding = { type: binding.type, collection: binding.collection };
    // The binding parameter is not kept as a parameter, so its annotations have no other home.
    if (Object.keys(binding.annotations).length > 0) {
      Object.assign(detachedMap(ctx, `${overload}/${binding.name}`), binding.annotations);
    }
  }
  const returnType = childOf(element, "ReturnType");
  if (returnType) {
    model.returnType = readTyped(returnType, ctx);
    if (childOf(returnType, "Annotation")) {
      readAnnotations(returnType, ctx.names, detachedMap(ctx, `${overload}/$ReturnType`));
    }
  }
  if (element.attrs.IsComposable === "true") model.composable = true;
  if (element.attrs.EntitySetPath) model.entitySetPath = element.attrs.EntitySetPath;
  readAnnotations(element, ctx.names, model.annotations);
  return { model, signature, bindingParameter: binding?.name };
}

/** A v2 `FunctionImport`, which is declaration and import in one. */
function readFunctionImport(element: XmlElement, ctx: ParseContext): OperationEntry {
  const name = element.attrs.Name ?? "";
  const written = (element.meta.HttpMethod ?? element.attrs.HttpMethod)?.toUpperCase();
  const httpMethod =
    HTTP_METHODS.find((method) => method === written) ??
    (written === undefined && element.attrs.IsSideEffecting === "true" ? "POST" : "GET");
  const { "action-for": actionFor, "applicable-path": applicablePath, ...sap } = element.sap;

  const model: OperationModel = {
    name,
    localName: name,
    kind: httpMethod === "GET" ? "function" : "action",
    httpMethod,
    bound: !!actionFor,
    parameters: childrenOf(element, "Parameter").map((parameter) => readParameter(parameter, ctx)),
    importName: name,
    annotations: {},
  };
  if (actionFor) {
    model.binding = { type: typeRef(ctx.names.name(actionFor), ctx), collection: false };
  }
  // A path of the entity the import acts on, written with `/` between segments.
  const available = applicablePath?.trim().split("/").join(".");
  if (available) model.available = available;
  const returnElement = childOf(element, "ReturnType");
  if (element.attrs.ReturnType) {
    model.returnType = readTyped(element, ctx, element.attrs.ReturnType);
  } else if (returnElement?.attrs.Type) {
    model.returnType = readTyped(returnElement, ctx);
  }
  if (element.attrs.EntitySet) model.returnEntitySet = element.attrs.EntitySet;
  if (element.attrs.IsComposable === "true") model.composable = true;
  const label = applySapLabel(sap, model.annotations);
  if (label !== undefined) model.label = label;
  readAnnotations(element, ctx.names, model.annotations);
  return { model, signature: parameterSignature(element, ctx) };
}

// ---------------------------------------------------------------------------------------------
// Schema and container

/** Reads the types and the v4 operations of one schema into the model. */
export function readSchemaTypes(schema: XmlElement, namespace: string, ctx: ParseContext): void {
  const { model } = ctx;
  for (const element of schema.children) {
    const name = `${namespace}.${element.attrs.Name ?? ""}`;
    switch (element.name) {
      case "EntityType":
        put(model.entityTypes, name, readEntityType(element, namespace, ctx));
        break;
      case "ComplexType":
        put(model.complexTypes, name, readComplexType(element, namespace, ctx));
        break;
      case "EnumType":
        put(model.enumTypes, name, readEnumType(element, namespace, ctx));
        break;
      case "TypeDefinition":
        put(model.typeDefinitions, name, readTypeDefinition(element, namespace, ctx));
        break;
      case "Function":
      case "Action":
        ctx.operations.push(readOperation(element, namespace, ctx));
        break;
      default:
    }
  }
}

function readBindings(element: XmlElement, ctx: ParseContext): Record<string, string> {
  const bindings: Record<string, string> = {};
  for (const binding of childrenOf(element, "NavigationPropertyBinding")) {
    const { Path: path, Target: target } = binding.attrs;
    if (path && target) put(bindings, ctx.names.path(path), entitySetName(target, ctx));
  }
  return bindings;
}

/** `Namespace.Container/Set` → `Set`; any other target path is kept as written. */
function entitySetName(target: string, ctx: ParseContext): string {
  const slash = target.indexOf("/");
  if (slash > 0 && ctx.containers.has(ctx.names.name(target.slice(0, slash)))) {
    return target.slice(slash + 1);
  }
  return target;
}

function readEntitySet(element: XmlElement, ctx: ParseContext): EntitySetModel {
  const set: EntitySetModel = {
    name: element.attrs.Name ?? "",
    entityType: ctx.names.name(element.attrs.EntityType ?? ""),
    navigationBindings: readBindings(element, ctx),
    capabilities: defaultCapabilities(ctx.model.version),
    annotations: {},
  };
  applySapSetAttributes(set, element.sap);
  readAnnotations(element, ctx.names, set.annotations);
  return set;
}

function readSingleton(element: XmlElement, ctx: ParseContext): SingletonModel {
  const singleton: SingletonModel = {
    name: element.attrs.Name ?? "",
    entityType: ctx.names.name(element.attrs.Type ?? ""),
    navigationBindings: readBindings(element, ctx),
    annotations: {},
  };
  readAnnotations(element, ctx.names, singleton.annotations);
  return singleton;
}

/**
 * Reads the entity containers of one schema into the model and returns the v4 operation imports
 * found in them.
 */
export function readContainers(schema: XmlElement, ctx: ParseContext): OperationImport[] {
  const { model } = ctx;
  const imports: OperationImport[] = [];
  for (const container of childrenOf(schema, "EntityContainer")) {
    applySapLabel(container.sap, model.annotations);
    readAnnotations(container, ctx.names, model.annotations);
    for (const element of container.children) {
      const name = element.attrs.Name ?? "";
      if (element.name === "EntitySet") {
        put(model.entitySets, name, readEntitySet(element, ctx));
      } else if (element.name === "Singleton") {
        put(model.singletons, name, readSingleton(element, ctx));
      } else if (element.name === "AssociationSet") {
        ctx.associationSets.push({
          association: ctx.names.name(element.attrs.Association ?? ""),
          ends: childrenOf(element, "End").map((end) => ({
            role: end.attrs.Role ?? "",
            entitySet: end.attrs.EntitySet ?? "",
          })),
        });
      } else if (element.name === "FunctionImport" || element.name === "ActionImport") {
        const operation = element.attrs.Function ?? element.attrs.Action;
        if (operation === undefined) {
          ctx.operations.push(readFunctionImport(element, ctx));
          continue;
        }
        const entry: OperationImport = {
          name,
          operation: ctx.names.name(operation),
          annotations: {},
        };
        if (element.attrs.EntitySet) entry.entitySet = entitySetName(element.attrs.EntitySet, ctx);
        readAnnotations(element, ctx.names, entry.annotations);
        imports.push(entry);
      }
    }
  }
  return imports;
}
