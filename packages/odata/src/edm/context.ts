import type { AnnotationMap, OperationModel, ServiceModel } from "./model";
import type { NameResolver } from "./names";
import type { XmlElement } from "./xml";

export type ParseWarningCode =
  /** An `<Annotations Target>` of this document's own namespace that names no known element. */
  | "unresolved-annotation-target"
  /** A v2 navigation property whose association or association end is missing; it is skipped. */
  | "unresolved-navigation"
  /** A v4 function or action import whose operation the document does not declare; it is skipped. */
  | "unresolved-operation-import"
  /** A type name that no schema of the document declares; it is treated as `Edm.Untyped`. */
  | "unresolved-type";

/** Something the parser tolerated instead of failing on. */
export interface ParseWarning {
  code: ParseWarningCode;
  message: string;
}

export type TypeKind = "entity" | "complex" | "enum" | "typeDefinition";

export interface OperationEntry {
  model: OperationModel;
  /** Resolved types of all parameters as written, the binding parameter included. */
  signature: string[];
  /** v4: the name of the binding parameter of a bound operation, which `model` does not keep. */
  bindingParameter?: string;
}

export interface AssociationSetEntry {
  /** Qualified association name. */
  association: string;
  ends: { role: string; entitySet: string }[];
}

/** State of one `parseMetadata` call. */
export interface ParseContext {
  names: NameResolver;
  model: ServiceModel;
  /** Kind of every type the document declares, by qualified name. */
  kinds: Map<string, TypeKind>;
  /** v2 `Association` elements, by qualified name. */
  associations: Map<string, XmlElement>;
  associationSets: AssociationSetEntry[];
  operations: OperationEntry[];
  /** Qualified names of the entity containers. */
  containers: Set<string>;
  schemaNamespaces: Set<string>;
  /** Schema alias → namespace. */
  schemaAliases: Map<string, string>;
  /** Annotations with no model element to live on, by target path. */
  detached: Map<string, AnnotationMap>;
  warn(code: ParseWarningCode, message: string): void;
}

export function detachedMap(ctx: ParseContext, path: string): AnnotationMap {
  let map = ctx.detached.get(path);
  if (!map) {
    map = {};
    ctx.detached.set(path, map);
  }
  return map;
}
