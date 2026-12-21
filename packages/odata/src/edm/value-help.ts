import type {
  ComplexTypeModel,
  EntityTypeModel,
  ServiceModel,
  ValueHelpServiceModel,
  ValueListModel,
} from "./model";
import { own } from "./names";
import { parseMetadata } from "./parse";

/**
 * A value-help document as `mergeValueHelps` takes it: the `$metadata` XML a
 * `Common.ValueListReferences` URL points to, or why it could not be read, with the HTTP status of
 * the answer (`0`: there was none).
 */
export type ValueHelpDocument = string | { error: string; status?: number };

/**
 * Whether a document could not be read for a reason that may be gone a moment later: no answer,
 * `408`, `429` or `5xx`. After a refusal (`401`, `403`), a `404` or an answer that is no XML the
 * same would come again.
 */
export function failedInPassing(document: ValueHelpDocument | undefined): boolean {
  if (typeof document !== "object" || document.status === undefined) return false;
  const { status } = document;
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

/** Where a value-list reference leads. */
export interface ValueHelpTarget {
  /**
   * The root of the value-help service relative to the root of the referencing service: the
   * reference without `/$metadata`.
   */
  path: string;
  /**
   * The name of the service in {@link ServiceModel.valueHelpServices}: the path without its
   * matrix parameters. SAP RAP writes a reference per property (`;ps='…';va='<property>'`) to
   * one service with the same entity sets, so the properties of one service share its key.
   */
  key: string;
}

/**
 * The value-help service a `Common.ValueListReferences` URL names, or `undefined` when it is no
 * URL of a `$metadata` document.
 */
export function valueHelpTarget(reference: string): ValueHelpTarget | undefined {
  const match = /^(.+?)\/\$metadata(?:\?.*)?$/.exec(reference.trim());
  if (!match) return undefined;
  const path = match[1]!;
  const key = path
    .split("/")
    .map((segment) => segment.split(";", 1)[0])
    .join("/");
  // The key is written into the generated types as it is.
  return /^[^\s'"`\\]+$/.test(key) ? { path, key } : undefined;
}

function structuredTypes(model: ServiceModel): (EntityTypeModel | ComplexTypeModel)[] {
  return [...Object.values(model.entityTypes), ...Object.values(model.complexTypes)];
}

/**
 * The value-help documents a service model needs: the first `Common.ValueListReferences` URL of
 * every property that has no value list in the model itself, each once, in model order. The
 * other references of a property are not read.
 */
export function valueHelpReferences(model: ServiceModel): string[] {
  const references = new Set<string>();
  for (const type of structuredTypes(model)) {
    for (const prop of Object.values(type.properties)) {
      const [first] = prop.valueListReferences ?? [];
      if (first !== undefined && prop.valueLists.length === 0) references.add(first);
    }
  }
  return [...references];
}

/** The entity set a mapping names: exactly, else the only one of that name in another case. */
function entitySetName(model: ServiceModel, path: string): string | undefined {
  if (own(model.entitySets, path)) return path;
  const lower = path.toLowerCase();
  const matches = Object.keys(model.entitySets).filter((name) => name.toLowerCase() === lower);
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * The value list mappings a value-help document holds for `type/prop`: those that target the
 * property. Without one, the document's only mappings for a property of that name on a type the
 * service does not declare: RAP may name the CDS entity of the parent service in the target
 * instead of the type it exposes (notsapodata looks there too).
 */
function mappingsFor(
  document: ServiceModel,
  parent: ServiceModel,
  type: string,
  prop: string,
): ValueListModel[] {
  const detached = document.detachedAnnotations ?? {};
  const exact = own(detached, `${type}/${prop}`)?.valueLists ?? [];
  if (exact.length > 0) return exact;
  const others = Object.entries(detached).filter(([path, entry]) => {
    if (entry.valueLists.length === 0 || !path.endsWith(`/${prop}`)) return false;
    const owner = path.slice(0, -prop.length - 1);
    return !own(parent.entityTypes, owner) && !own(parent.complexTypes, owner);
  });
  return others.length === 1 ? others[0]![1].valueLists : [];
}

/**
 * Adds the value lists of `Common.ValueListReferences` documents to a service model: the model
 * with, for every property whose first reference's document is given and maps it, the value
 * lists of that document in `valueLists` (each naming its service in `service`), and the
 * value-help services they are in under `valueHelpServices`. The given model is not changed.
 *
 * The documents are keyed by the reference as the `$metadata` writes it ({@link
 * valueHelpReferences} lists them). A property keeps no value list, and says why in
 * `valueListReferenceProblem`, when its first reference names no `$metadata` URL, its document
 * is missing, unreadable or no EDMX document, holds no mapping for the property, or the entity
 * set of the mapping is not in it. Nothing fails: such a property is reported by the generator
 * like any value list it cannot bind.
 *
 * Properties whose references lead to one service (same key, see {@link valueHelpTarget})
 * share it: its model is the first document's, its path the first property's reference.
 */
export function mergeValueHelps(
  model: ServiceModel,
  documents: Record<string, ValueHelpDocument | undefined>,
): ServiceModel {
  if (valueHelpReferences(model).length === 0) return model;
  const merged = structuredClone(model);
  const services: Record<string, ValueHelpServiceModel> = { ...merged.valueHelpServices };
  const parsed = new Map<string, ServiceModel | string>();

  const documentModel = (reference: string): ServiceModel | string => {
    let known = parsed.get(reference);
    if (known === undefined) {
      const document = own(documents, reference);
      if (document === undefined) {
        known = `the value-help document ${reference} was not given`;
      } else if (typeof document !== "string") {
        known = `the value-help document ${reference} could not be read: ${document.error}`;
      } else {
        try {
          known = parseMetadata(document);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          known = `the value-help document ${reference} is no $metadata document: ${reason}`;
        }
      }
      parsed.set(reference, known);
    }
    return known;
  };

  const resolve = (type: string, prop: string, reference: string): ValueListModel[] | string => {
    const target = valueHelpTarget(reference);
    if (!target) return `the reference ${reference} is no URL of a $metadata document`;
    const document = documentModel(reference);
    if (typeof document === "string") return document;
    const lists = mappingsFor(document, model, type, prop);
    if (lists.length === 0) {
      return `the value-help document ${reference} holds no value list mapping for ${type}/${prop}`;
    }
    const service = services[target.key]?.model ?? document;
    const resolved: ValueListModel[] = [];
    for (const list of lists) {
      const set = entitySetName(service, list.collectionPath);
      if (set === undefined) continue;
      const found = { ...list, collectionPath: set, service: target.key };
      // The parser read a mapping's search support from the set of the name as written.
      if (set !== list.collectionPath) {
        found.searchSupported = service.entitySets[set]!.capabilities.searchable;
      }
      resolved.push(found);
    }
    if (resolved.length === 0) {
      return `the entity set "${lists[0]!.collectionPath}" of its mapping is not in the value-help document ${reference}`;
    }
    if (!services[target.key]) {
      // Its mappings are for the parent service and are taken from there.
      const stored = { ...document };
      delete stored.detachedAnnotations;
      services[target.key] = { path: target.path, model: stored };
    }
    return resolved;
  };

  for (const type of structuredTypes(merged)) {
    for (const prop of Object.values(type.properties)) {
      const [reference] = prop.valueListReferences ?? [];
      if (reference === undefined || prop.valueLists.length > 0) continue;
      const lists = resolve(type.name, prop.name, reference);
      if (typeof lists === "string") {
        prop.valueListReferenceProblem = lists;
      } else {
        prop.valueLists = lists;
        delete prop.valueListReferenceProblem;
      }
    }
  }
  if (Object.keys(services).length > 0) merged.valueHelpServices = services;
  return merged;
}
