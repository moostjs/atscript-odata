import type { AssociationSetEntry, ParseContext, ParseWarning } from "./context";
import { readAnnotations } from "./expression";
import type {
  AnnotationMap,
  ComplexTypeModel,
  EntityTypeModel,
  NavigationModel,
  OperationModel,
  PropertyModel,
  ReferenceModel,
  SchemaInfo,
  ServiceModel,
} from "./model";
import { createNameResolver, own, put, typeChain, VOCABULARY, type NameResolver } from "./names";
import {
  applyCapabilityAnnotations,
  applyOperationAnnotations,
  applyPropertyAnnotations,
  applyPropertyRestrictions,
  applyTypeAnnotations,
  containerDeclaresApply,
  foldValueLists,
  isRecord,
  operationLocalName,
  readOperationRecords,
  takeLabel,
  typeTextArrangement,
} from "./normalize";
import { readContainers, readSchemaTypes, type OperationImport } from "./read";
import { attachAnnotationBlocks } from "./targets";
import { odataVersionFromEdmx } from "./version";
import { childrenOf, parseXml, SAP_NS, type XmlElement } from "./xml";

export type { ParseWarning, ParseWarningCode } from "./context";

/** Options of {@link parseMetadata}. */
export interface ParseMetadataOptions {
  /**
   * Called for everything the parser tolerated instead of failing on: an annotation target that
   * names no element, a navigation property with a missing association, an import of an operation
   * that is not declared, an undeclared type.
   */
  onWarning?: (warning: ParseWarning) => void;
}

type StructuredType = EntityTypeModel | ComplexTypeModel;

/** Complex properties are followed this deep when collecting per-property restrictions. */
const MAX_PROPERTY_DEPTH = 4;

/**
 * Parses an OData `$metadata` document (EDMX, v2 or v4) into the normalized {@link ServiceModel}.
 *
 * Unknown elements and attributes are ignored.
 *
 * @throws Error when the input is not an EDMX document, has no `Schema`, or declares an EDMX
 *   version other than 1.0 / 4.0 / 4.01.
 */
export function parseMetadata(xml: string, options: ParseMetadataOptions = {}): ServiceModel {
  const root = readRoot(xml);
  const schemas = childrenOf(root, "DataServices")
    .concat(root)
    .flatMap((parent) => childrenOf(parent, "Schema"));
  if (schemas.length === 0) throw new Error("EDMX document has no Schema element");

  // A missing `Version` is inferred from the EDMX namespace.
  const edmxVersion = (
    root.attrs.Version ?? (root.ns?.includes("docs.oasis-open.org") ? "4.0" : "1.0")
  ).trim();

  const references = readReferences(root);
  const schemaInfos = schemas.map(readSchemaInfo);
  const namespaces = new Set(schemaInfos.map((schema) => schema.namespace));
  const aliases = new Map<string, string>();
  const schemaAliases = new Map<string, string>();
  for (const reference of references) {
    for (const include of reference.includes) {
      namespaces.add(include.namespace);
      if (include.alias) aliases.set(include.alias, include.namespace);
    }
  }
  // CSDL v2/v3 declares aliases of other schemas with `Using`.
  for (const using of [root, ...root.children, ...schemas].flatMap((el) =>
    childrenOf(el, "Using"),
  )) {
    if (using.attrs.Alias && using.attrs.Namespace) {
      aliases.set(using.attrs.Alias, using.attrs.Namespace);
    }
  }
  for (const schema of schemaInfos) {
    if (!schema.alias) continue;
    aliases.set(schema.alias, schema.namespace);
    schemaAliases.set(schema.alias, schema.namespace);
  }

  const version = odataVersionFromEdmx(edmxVersion);
  const names = createNameResolver(namespaces, aliases);
  const sap =
    version === "v2"
      ? declaresNamespace(root, SAP_NS) && !isCapDocument(schemas, references, names)
      : isSapV4Document(schemaInfos, references);
  const model: ServiceModel = {
    version,
    edmxVersion,
    ...(sap ? { vendor: "sap" as const } : {}),
    schemas: schemaInfos,
    entityTypes: {},
    complexTypes: {},
    enumTypes: {},
    typeDefinitions: {},
    entitySets: {},
    singletons: {},
    operations: [],
    references,
    annotations: {},
  };
  const ctx: ParseContext = {
    names,
    model,
    kinds: new Map(),
    associations: new Map(),
    associationSets: [],
    operations: [],
    containers: new Set(),
    schemaNamespaces: new Set(schemaInfos.map((schema) => schema.namespace)),
    schemaAliases,
    detached: new Map(),
    warn: (code, message) => options.onWarning?.({ code, message }),
  };

  // Declarations first, so that references between schemas resolve whatever their order.
  schemas.forEach((schema, index) => declare(schema, schemaInfos[index]!.namespace, ctx));
  schemas.forEach((schema, index) => {
    readSchemaTypes(schema, schemaInfos[index]!.namespace, ctx);
    readSchemaAnnotations(schema, ctx);
  });
  const imports = schemas.flatMap((schema) => readContainers(schema, ctx));
  linkImports(imports, ctx);
  model.operations = ctx.operations.map((entry) => entry.model);
  bindAssociationSets(ctx);
  derivePrincipalConstraints(model);

  for (const schema of schemas) attachAnnotationBlocks(schema, ctx);
  fold(ctx);
  return model;
}

function readRoot(xml: string): XmlElement {
  let root: XmlElement | undefined;
  try {
    root = parseXml(xml);
  } catch (error) {
    throw new Error(
      `Not an EDMX document: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!root) throw new Error("Not an EDMX document: no XML root element found");
  if (root.name !== "Edmx") {
    throw new Error(`Not an EDMX document: root element is <${root.name}>, expected <edmx:Edmx>`);
  }
  return root;
}

/**
 * A v4 document served by SAP Gateway or RAP lives in a `com.sap.gateway.` namespace or references
 * its vocabularies under `SAP__` aliases. CAP uses the SAP vocabularies too, under plain aliases,
 * and is not an SAP document in this sense.
 */
function isSapV4Document(schemas: SchemaInfo[], references: ReferenceModel[]): boolean {
  return (
    schemas.some((schema) => schema.namespace.startsWith("com.sap.gateway.")) ||
    references.some((reference) =>
      reference.includes.some((include) => include.alias?.startsWith("SAP__")),
    )
  );
}

const CORE_LINKS = `@${VOCABULARY.Core}.Links`;
const CAP_HOME = /^https?:\/\/cap\.cloud\.sap(\/|$)/i;
const PUBLIC_VOCABULARIES = /^https?:\/\/(sap|oasis-tcs)\.github\.io\/odata-vocabularies\//i;

/**
 * CAP's v2 output imitates SAP Gateway metadata, SAP data namespace included, but the server
 * follows the specification on the wire. Two things give it away:
 *
 * - the CDS compiler signs every schema it generates with a `Core.Links` annotation whose `href`
 *   is `https://cap.cloud.sap`;
 * - it references vocabularies at their public `github.io` addresses, where SAP Gateway serves
 *   them from its own catalog service. This also catches a document without the signature.
 */
function isCapDocument(
  schemas: XmlElement[],
  references: ReferenceModel[],
  names: NameResolver,
): boolean {
  if (references.some((reference) => PUBLIC_VOCABULARIES.test(reference.uri))) return true;
  return schemas.some((schema) => {
    const annotations: AnnotationMap = {};
    readAnnotations(schema, names, annotations);
    const links = own(annotations, CORE_LINKS);
    return (
      Array.isArray(links) &&
      links.some(
        (link) =>
          isRecord(link) && typeof link.href === "string" && CAP_HOME.test(link.href.trim()),
      )
    );
  });
}

function declaresNamespace(element: XmlElement, uri: string): boolean {
  return (
    element.declares?.includes(uri) === true ||
    element.children.some((child) => declaresNamespace(child, uri))
  );
}

function readSchemaInfo(schema: XmlElement): SchemaInfo {
  const info: SchemaInfo = { namespace: schema.attrs.Namespace ?? "" };
  if (schema.attrs.Alias) info.alias = schema.attrs.Alias;
  return info;
}

function readReferences(root: XmlElement): ReferenceModel[] {
  return childrenOf(root, "Reference").map((reference) => ({
    uri: reference.attrs.Uri ?? reference.attrs.Url ?? "",
    includes: childrenOf(reference, "Include")
      .filter((include) => include.attrs.Namespace)
      .map((include) => {
        const entry: ReferenceModel["includes"][number] = { namespace: include.attrs.Namespace! };
        if (include.attrs.Alias) entry.alias = include.attrs.Alias;
        return entry;
      }),
  }));
}

/** Registers what a schema declares: type kinds, associations, containers. */
function declare(schema: XmlElement, namespace: string, ctx: ParseContext): void {
  for (const element of schema.children) {
    const name = `${namespace}.${element.attrs.Name ?? ""}`;
    if (element.name === "EntityType") ctx.kinds.set(name, "entity");
    else if (element.name === "ComplexType") ctx.kinds.set(name, "complex");
    else if (element.name === "EnumType") ctx.kinds.set(name, "enum");
    else if (element.name === "TypeDefinition") ctx.kinds.set(name, "typeDefinition");
    else if (element.name === "Association") ctx.associations.set(name, element);
    else if (element.name === "EntityContainer") {
      ctx.containers.add(name);
      if (ctx.model.container === undefined || isDefaultContainer(element)) {
        ctx.model.container = name;
      }
    }
  }
}

function isDefaultContainer(container: XmlElement): boolean {
  return (
    container.meta.IsDefaultEntityContainer === "true" ||
    container.attrs.IsDefaultEntityContainer === "true"
  );
}

/** Schema-level `sap:*` attributes (`sap:schema-version`, …) and inline annotations. */
function readSchemaAnnotations(schema: XmlElement, ctx: ParseContext): void {
  const { annotations } = ctx.model;
  for (const [name, value] of Object.entries(schema.sap)) annotations[`@sap.${name}`] = value;
  readAnnotations(schema, ctx.names, annotations);
}

/** Gives every imported v4 operation its import name, entity set and import annotations. */
function linkImports(imports: OperationImport[], ctx: ParseContext): void {
  for (const item of imports) {
    const overloads = ctx.operations.filter((entry) => entry.model.name === item.operation);
    if (overloads.length === 0) {
      ctx.warn(
        "unresolved-operation-import",
        `Import "${item.name}": operation "${item.operation}" is not declared in this document`,
      );
    }
    // Only unbound overloads can be imported; a document that imports a bound one is taken at
    // its word.
    const unbound = overloads.filter((entry) => !entry.model.bound);
    for (const { model } of unbound.length > 0 ? unbound : overloads) {
      if (model.importName !== undefined) continue;
      model.importName = item.name;
      if (item.entitySet) model.returnEntitySet = item.entitySet;
      for (const [key, value] of Object.entries(item.annotations)) {
        if (!Object.hasOwn(model.annotations, key)) model.annotations[key] = value;
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Type graph helpers

/** The entity types, then the complex types. */
function structuredTypes(model: ServiceModel): StructuredType[] {
  return [...Object.values(model.entityTypes), ...Object.values(model.complexTypes)];
}

function navigationsOf(model: ServiceModel, typeName: string): NavigationModel[] {
  return typeChain(model.entityTypes, typeName).flatMap((type) => Object.values(type.navigations));
}

function visitProperties(
  model: ServiceModel,
  types: StructuredType[],
  visit: (path: string, property: PropertyModel) => void,
  prefix = "",
  depth = 0,
): void {
  for (const type of types) {
    for (const property of Object.values(type.properties)) {
      const path = prefix + property.name;
      visit(path, property);
      if (property.type.kind !== "complex" || property.collection) continue;
      if (depth >= MAX_PROPERTY_DEPTH) continue;
      const nested = typeChain(model.complexTypes, property.type.name);
      visitProperties(model, nested, visit, `${path}/`, depth + 1);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Navigation

/** v2: navigation bindings of every entity set, from the association sets. */
function bindAssociationSets(ctx: ParseContext): void {
  const { model } = ctx;
  if (ctx.associationSets.length === 0) return;
  const byAssociation = new Map<string, AssociationSetEntry[]>();
  for (const entry of ctx.associationSets) {
    const entries = byAssociation.get(entry.association);
    if (entries) entries.push(entry);
    else byAssociation.set(entry.association, [entry]);
  }
  for (const set of Object.values(model.entitySets)) {
    for (const navigation of navigationsOf(model, set.entityType)) {
      const association = navigation.association;
      if (!association) continue;
      for (const candidate of byAssociation.get(association.name) ?? []) {
        const from = candidate.ends.find(
          (end) => end.role === association.fromRole && end.entitySet === set.name,
        );
        const to = candidate.ends.find((end) => end !== from && end.role === association.toRole);
        if (!from || !to?.entitySet) continue;
        put(set.navigationBindings, navigation.name, to.entitySet);
        break;
      }
    }
  }
}

/**
 * v4 writes a referential constraint on the dependent side only. Gives the principal side the
 * same constraint, seen from its end, when the two navigation properties are partners.
 */
function derivePrincipalConstraints(model: ServiceModel): void {
  for (const type of structuredTypes(model)) {
    for (const navigation of Object.values(type.navigations)) {
      if (navigation.association || navigation.constraints.length > 0) continue;
      const candidates = navigationsOf(model, navigation.target);
      const partner =
        navigation.partner === undefined
          ? candidates.find((item) => item.partner === navigation.name && item.target === type.name)
          : candidates.find((item) => item.name === navigation.partner);
      if (partner?.dependent !== "local") continue;
      navigation.constraints = partner.constraints.map((constraint) => ({
        property: constraint.referencedProperty,
        referencedProperty: constraint.property,
      }));
      navigation.dependent = "target";
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Folding annotations into model fields

function fold(ctx: ParseContext): void {
  const { model } = ctx;
  // Before the value lists: a value list mapping takes its search support from its entity set.
  foldCapabilities(model);

  for (const type of structuredTypes(model)) {
    applyTypeAnnotations(type);
    const arrangement = typeTextArrangement(type.annotations);
    // Units stated by `Measures.ISOCurrency` / `Measures.Unit`, whose kind is certain.
    const statedUnits = new Set<PropertyModel>();
    const key = "key" in type ? type.key : [];
    for (const property of Object.values(type.properties)) {
      const before = property.unit;
      applyPropertyAnnotations(
        property,
        arrangement,
        model.entitySets,
        key.includes(property.name),
      );
      if (property.unit && property.unit !== before) statedUnits.add(property);
    }
    settleUnits(type, statedUnits);
    for (const navigation of Object.values(type.navigations)) foldLabel(navigation);
  }

  for (const type of Object.values(model.enumTypes)) {
    for (const member of type.members) {
      const annotations = ctx.detached.get(`${type.name}/${member.name}`);
      const label = annotations && takeLabel(annotations);
      if (label !== undefined) member.label = label;
    }
  }

  for (const { model: operation, bindingParameter } of ctx.operations) {
    applyOperationAnnotations(operation, bindingParameter);
  }

  for (const [path, annotations] of ctx.detached) {
    if (Object.keys(annotations).length === 0) continue;
    model.detachedAnnotations ??= {};
    const valueLists = foldValueLists(annotations, model.entitySets);
    put(model.detachedAnnotations, path, { valueLists, annotations });
  }
  foldOperationRecords(model);
}

/** Moves a plain-string `Common.Label` into `label`, over the v2 `sap:label`. */
function foldLabel(element: { label?: string; annotations: AnnotationMap }): void {
  const label = takeLabel(element.annotations);
  if (label !== undefined) element.label = label;
}

/**
 * Reconciles each amount with the property holding its currency or unit. A v4 annotation states
 * the kind, so the referenced property holds a currency code or a unit of measure whether or not
 * the service says so on it. `sap:unit` does not state the kind; the referenced property does.
 */
function settleUnits(type: StructuredType, statedUnits: Set<PropertyModel>): void {
  for (const property of Object.values(type.properties)) {
    const unit = property.unit;
    const referenced = unit && own(type.properties, unit.path);
    if (!unit || !referenced) continue;
    if (statedUnits.has(property)) {
      referenced.semantics ??= unit.kind === "currency" ? "currency-code" : "unit-of-measure";
    } else if (referenced.semantics === "currency-code") {
      unit.kind = "currency";
    }
  }
}

function foldCapabilities(model: ServiceModel): void {
  const containerApply = containerDeclaresApply(model.annotations);
  // Capability annotations written on an entity type apply to every set of that type; they are
  // removed from the type only once a set has taken them over.
  const takenFromType = new Map<EntityTypeModel, Set<string>>();

  for (const set of Object.values(model.entitySets)) {
    const capabilities = set.capabilities;
    const chain = typeChain(model.entityTypes, set.entityType);
    const navigations = chain.flatMap((type) => Object.keys(type.navigations));

    visitProperties(model, chain, (path, property) => {
      applyPropertyRestrictions(capabilities, path, property);
    });
    if (containerApply) capabilities.applySupported = true;
    for (const type of chain) {
      const consumed = applyCapabilityAnnotations(capabilities, type.annotations, navigations);
      const taken = takenFromType.get(type) ?? new Set<string>();
      for (const key of consumed) taken.add(key);
      takenFromType.set(type, taken);
    }
    for (const key of applyCapabilityAnnotations(capabilities, set.annotations, navigations)) {
      delete set.annotations[key];
    }
    // SAP services (RAP, Gateway) declare `Core.OptimisticConcurrency` with no property on sets
    // whose entities carry no ETag: there an empty list means no version token.
    if (model.vendor === "sap" && capabilities.optimisticConcurrency?.length === 0) {
      delete capabilities.optimisticConcurrency;
    }
    foldLabel(set);
  }

  for (const [type, keys] of takenFromType) {
    for (const key of keys) delete type.annotations[key];
  }
}

/** The SAP draft suffixes of the lifecycle operations of a draft-enabled entity type. */
const DRAFT_SUFFIX = /(Edit|Activate|Preparation|Validation|Resume)$/;
/** RAP's draft resume, which the services' draft records do not name. */
const RESUME_SUFFIX = /Resume$/;

/** The names a record may give an operation by: its local name, and its import name. */
function namesOf(operation: OperationModel): string[] {
  return operation.importName === undefined
    ? [operation.localName]
    : [operation.localName, operation.importName];
}

/**
 * What records elsewhere in the model say about the operations: the draft ones, and the label
 * and grouping of the `UI.DataFieldForAction` naming them.
 *
 * Draft: an operation a `Common.DraftRoot` / `DraftNode` record names; else, bound to an entity
 * type with `IsActiveEntity`, one named `…Resume`, or, on a type no draft record is on, one with
 * an SAP draft suffix. A record decides for its type: SADL names its activation `…Activation`, so
 * an `…Activate` beside it is a business action.
 */
function foldOperationRecords(model: ServiceModel): void {
  if (model.operations.length === 0) return;
  const records = readOperationRecords([
    { annotations: model.annotations },
    ...Object.values(model.entityTypes).map((type) => ({
      annotations: type.annotations,
      entityType: type.name,
    })),
    ...Object.values(model.complexTypes).map((type) => ({ annotations: type.annotations })),
    ...[...Object.values(model.entitySets), ...Object.values(model.singletons)].map((element) => ({
      annotations: element.annotations,
      entityType: element.entityType,
    })),
    ...Object.values(model.detachedAnnotations ?? {}).map((detached) => ({
      annotations: detached.annotations,
    })),
  ]);
  const draftType = (name: string): boolean =>
    typeChain(model.entityTypes, name).some((type) => own(type.properties, "IsActiveEntity"));
  const draftBySuffix = (operation: OperationModel): boolean => {
    const type = operation.binding?.type;
    if (type?.kind !== "entity" || !draftType(type.name)) return false;
    if (RESUME_SUFFIX.test(operation.localName)) return true;
    return !records.draftTypes.has(type.name) && DRAFT_SUFFIX.test(operation.localName);
  };

  for (const operation of model.operations) {
    if (namesOf(operation).some((name) => records.draft.has(name)) || draftBySuffix(operation)) {
      operation.draft = true;
    }
  }
  for (const { action, label, grouping } of records.actions) {
    const name = operationLocalName(action);
    for (const operation of model.operations) {
      if (!namesOf(operation).includes(name)) continue;
      if (label !== undefined) operation.label ??= label;
      if (grouping !== undefined) operation.grouping ??= grouping;
    }
  }
}
