/** Namespaces of the vocabularies the parser understands. */
export const VOCABULARY = {
  Core: "Org.OData.Core.V1",
  Capabilities: "Org.OData.Capabilities.V1",
  Measures: "Org.OData.Measures.V1",
  Aggregation: "Org.OData.Aggregation.V1",
  Validation: "Org.OData.Validation.V1",
  Display: "Org.OData.Display.V1",
  Common: "com.sap.vocabularies.Common.v1",
  UI: "com.sap.vocabularies.UI.v1",
  Analytics: "com.sap.vocabularies.Analytics.v1",
  Communication: "com.sap.vocabularies.Communication.v1",
  CodeList: "com.sap.vocabularies.CodeList.v1",
} as const;

/**
 * Aliases services use for the standard vocabularies. They only apply when the document does not
 * declare the alias itself (SAP Gateway v2 annotations and hand-written documents often omit the
 * `edmx:Reference`).
 */
const WELL_KNOWN_ALIASES: Record<string, string> = {
  Core: VOCABULARY.Core,
  Capabilities: VOCABULARY.Capabilities,
  Measures: VOCABULARY.Measures,
  Aggregation: VOCABULARY.Aggregation,
  Validation: VOCABULARY.Validation,
  Authorization: "Org.OData.Authorization.V1",
  JSON: "Org.OData.JSON.V1",
  Repeatability: "Org.OData.Repeatability.V1",
  Temporal: "Org.OData.Temporal.V1",
  Common: VOCABULARY.Common,
  UI: VOCABULARY.UI,
  Analytics: VOCABULARY.Analytics,
  Communication: VOCABULARY.Communication,
  CodeList: VOCABULARY.CodeList,
  PersonalData: "com.sap.vocabularies.PersonalData.v1",
  Session: "com.sap.vocabularies.Session.v1",
  Hierarchy: "com.sap.vocabularies.Hierarchy.v1",
  HTML5: "com.sap.vocabularies.HTML5.v1",
  PDF: "com.sap.vocabularies.PDF.v1",
  ODM: "com.sap.vocabularies.ODM.v1",
  DataIntegration: "com.sap.vocabularies.DataIntegration.v1",
  DirectEdit: "com.sap.vocabularies.DirectEdit.v1",
  EntityRelationship: "com.sap.vocabularies.EntityRelationship.v1",
  Graph: "com.sap.vocabularies.Graph.v1",
  Offline: "com.sap.vocabularies.Offline.v1",
  SAP__core: VOCABULARY.Core,
  SAP__capabilities: VOCABULARY.Capabilities,
  // As SAP RAP's value-help services write it.
  SAP__capabilties: VOCABULARY.Capabilities,
  SAP__measures: VOCABULARY.Measures,
  SAP__aggregation: VOCABULARY.Aggregation,
  SAP__validation: VOCABULARY.Validation,
  SAP__common: VOCABULARY.Common,
  SAP__UI: VOCABULARY.UI,
  SAP__analytics: VOCABULARY.Analytics,
  SAP__communication: VOCABULARY.Communication,
  SAP__CodeList: VOCABULARY.CodeList,
  SAP__PersonalData: "com.sap.vocabularies.PersonalData.v1",
  SAP__session: "com.sap.vocabularies.Session.v1",
  SAP__hierarchy: "com.sap.vocabularies.Hierarchy.v1",
  SAP__HTML5: "com.sap.vocabularies.HTML5.v1",
  SAP__PDF: "com.sap.vocabularies.PDF.v1",
};

/** Resolves alias-qualified names of one document to namespace-qualified names. */
export interface NameResolver {
  /** `Alias.Name` → `Full.Namespace.Name`. Names that are not alias-qualified are returned as is. */
  name(qualified: string): string;
  /** Like {@link name}, for a type reference that may be wrapped in `Collection(...)`. */
  type(type: string): string;
  /** Resolves the type casts and `@Term` segments of an annotation path. */
  path(path: string): string;
}

/**
 * @param namespaces namespaces known to the document (its schemas and the included ones); a name in
 *   one of them is already resolved.
 * @param aliases alias → namespace, as declared by the document.
 */
export function createNameResolver(
  namespaces: ReadonlySet<string>,
  aliases: ReadonlyMap<string, string>,
): NameResolver {
  function name(qualified: string): string {
    const dot = qualified.lastIndexOf(".");
    if (dot <= 0) return qualified;
    const qualifier = qualified.slice(0, dot);
    if (namespaces.has(qualifier)) return qualified;
    const namespace = aliases.get(qualifier) ?? own(WELL_KNOWN_ALIASES, qualifier);
    return namespace === undefined ? qualified : namespace + qualified.slice(dot);
  }

  function type(typeName: string): string {
    const { name: element, collection } = splitCollection(typeName);
    const resolved = name(element);
    return collection ? `Collection(${resolved})` : resolved;
  }

  function term(segment: string): string {
    const hash = segment.indexOf("#");
    return hash < 0 ? name(segment) : name(segment.slice(0, hash)) + segment.slice(hash);
  }

  function path(value: string): string {
    if (!value.includes(".")) return value;
    return value
      .split("/")
      .map((segment) => {
        if (!segment.includes(".")) return segment;
        const [head = "", ...terms] = segment.split("@");
        return [name(head), ...terms.map(term)].join("@");
      })
      .join("/");
  }

  return { name, type, path };
}

/** Splits `Collection(X)` into `X` and a flag. */
export function splitCollection(type: string): { name: string; collection: boolean } {
  const trimmed = type.trim();
  if (trimmed.startsWith("Collection(") && trimmed.endsWith(")")) {
    return { name: trimmed.slice(11, -1).trim(), collection: true };
  }
  return { name: trimmed, collection: false };
}

/** The part of a qualified name after the last dot. */
export function localNameOf(qualified: string): string {
  return qualified.slice(qualified.lastIndexOf(".") + 1);
}

/** Own-property lookup, safe against names such as `constructor`. */
export function own<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** A JSON object: no `null`, no array. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The entity or complex type `name` of `types` and its base types, the root first. A base type
 * that is not there, or one already in the chain, ends it.
 */
export function typeChain<T extends { baseType?: string }>(
  types: Record<string, T>,
  name: string,
): T[] {
  const chain: T[] = [];
  let current = own(types, name);
  while (current && !chain.includes(current)) {
    chain.unshift(current);
    current = current.baseType === undefined ? undefined : own(types, current.baseType);
  }
  return chain;
}

/** Assignment that ignores the one key a plain object cannot hold. */
export function put<T>(record: Record<string, T>, key: string, value: T): void {
  if (key !== "__proto__") record[key] = value;
}
