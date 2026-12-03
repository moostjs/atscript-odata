import type {
  ComplexTypeModel,
  EdmPrimitive,
  EntitySetCapabilities,
  EntitySetModel,
  EntityTypeModel,
  EnumTypeModel,
  NavigationModel,
  PropertyModel,
  ServiceModel,
  SingletonModel,
  TypeDefinitionModel,
  TypeRef,
  ValueListModel,
  ValueListParameter,
} from "../../edm/model";
import type { ODataVersion } from "../../edm/version";

export const NS = "NS";

/** Qualified name of a type of the test namespace. */
export const q = (localName: string): string => `${NS}.${localName}`;

function keyed<T extends { name: string }>(items: T[] = []): Record<string, T> {
  return Object.fromEntries(items.map((item) => [item.name, item]));
}

export function prop(
  name: string,
  type: EdmPrimitive | TypeRef = "String",
  extra: Partial<PropertyModel> = {},
): PropertyModel {
  return {
    name,
    type: typeof type === "string" ? { kind: "primitive", name: type } : type,
    collection: false,
    nullable: true,
    computed: false,
    immutable: false,
    updateOnly: false,
    valueLists: [],
    annotations: {},
    ...extra,
  };
}

export const complexRef = (localName: string): TypeRef => ({ kind: "complex", name: q(localName) });
export const enumRef = (localName: string): TypeRef => ({ kind: "enum", name: q(localName) });

/** A navigation to a type of the test namespace; `constraints` as `[property, referencedProperty]`. */
export function nav(
  name: string,
  target: string,
  extra: Partial<Omit<NavigationModel, "constraints">> & { constraints?: [string, string][] } = {},
): NavigationModel {
  const { constraints = [], ...rest } = extra;
  return {
    name,
    target: q(target),
    collection: false,
    nullable: true,
    annotations: {},
    ...rest,
    constraints: constraints.map(([property, referencedProperty]) => ({
      property,
      referencedProperty,
    })),
  };
}

type TypeExtra = { navs?: NavigationModel[]; namespace?: string } & Partial<EntityTypeModel>;

/** An entity type; its key properties are made non-nullable. */
export function entity(
  localName: string,
  key: string[],
  props: PropertyModel[],
  extra: TypeExtra = {},
): EntityTypeModel {
  const { navs, namespace = NS, ...rest } = extra;
  return {
    name: `${namespace}.${localName}`,
    localName,
    key,
    properties: keyed(props.map((p) => (key.includes(p.name) ? { ...p, nullable: false } : p))),
    navigations: keyed(navs),
    annotations: {},
    ...rest,
    ...(rest.baseType ? { baseType: q(rest.baseType) } : {}),
  };
}

export function complex(
  localName: string,
  props: PropertyModel[],
  extra: Partial<ComplexTypeModel> & { namespace?: string } = {},
): ComplexTypeModel {
  const { namespace = NS, ...rest } = extra;
  return {
    name: `${namespace}.${localName}`,
    localName,
    properties: keyed(props),
    navigations: {},
    annotations: {},
    ...rest,
    ...(rest.baseType ? { baseType: q(rest.baseType) } : {}),
  };
}

export function enumeration(
  localName: string,
  members: (string | { name: string; label?: string })[],
  extra: Partial<EnumTypeModel> = {},
): EnumTypeModel {
  return {
    name: q(localName),
    localName,
    underlyingType: "Int32",
    isFlags: false,
    members: members.map((m) => (typeof m === "string" ? { name: m } : m)),
    annotations: {},
    ...extra,
  };
}

export function capabilities(extra: Partial<EntitySetCapabilities> = {}): EntitySetCapabilities {
  return {
    insertable: true,
    updatable: true,
    deletable: true,
    searchable: false,
    countable: true,
    topSupported: true,
    skipSupported: true,
    addressable: true,
    filterable: true,
    sortable: true,
    requiresFilter: false,
    nonFilterable: [],
    nonSortable: [],
    requiredInFilter: [],
    filterRestrictions: {},
    nonExpandable: [],
    applySupported: false,
    ...extra,
  };
}

/** An entity set of a type of the test namespace. */
export function entitySet(
  name: string,
  type: string,
  caps: Partial<EntitySetCapabilities> = {},
  extra: Partial<EntitySetModel> = {},
): EntitySetModel {
  return {
    name,
    entityType: type.includes(".") ? type : q(type),
    navigationBindings: {},
    capabilities: capabilities(caps),
    annotations: {},
    ...extra,
  };
}

export function valueList(
  collectionPath: string,
  parameters: ValueListParameter[],
  extra: Partial<ValueListModel> = {},
): ValueListModel {
  return { collectionPath, searchSupported: false, parameters, ...extra };
}

export interface ServiceParts {
  version?: ODataVersion;
  /** `sap`: a document an SAP Gateway or RAP service produced. */
  vendor?: "sap";
  entityTypes?: EntityTypeModel[];
  complexTypes?: ComplexTypeModel[];
  enumTypes?: EnumTypeModel[];
  typeDefinitions?: TypeDefinitionModel[];
  sets?: EntitySetModel[];
  singletons?: SingletonModel[];
}

export function service(parts: ServiceParts = {}): ServiceModel {
  const version = parts.version ?? "v2";
  return {
    version,
    edmxVersion: version === "v2" ? "1.0" : "4.0",
    ...(parts.vendor ? { vendor: parts.vendor } : {}),
    schemas: [{ namespace: NS }],
    container: q("Container"),
    entityTypes: keyed(parts.entityTypes),
    complexTypes: keyed(parts.complexTypes),
    enumTypes: keyed(parts.enumTypes),
    typeDefinitions: keyed(parts.typeDefinitions),
    entitySets: keyed(parts.sets),
    singletons: keyed(parts.singletons),
    operations: [],
    references: [],
    annotations: {},
  };
}
