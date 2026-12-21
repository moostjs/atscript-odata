import type { ServiceModel, ServiceModelBuild } from "../edm/model";
import { own } from "../edm/names";
import {
  failedInPassing,
  valueHelpTarget,
  type ValueHelpDocument,
} from "../edm/value-help-document";

type Documents = Record<string, ValueHelpDocument | undefined>;

/**
 * The value-help references whose document failed in passing (`failedInPassing`) and that the
 * build read: a busy service says nothing about the document, so it counts as unchanged, and its
 * fields keep the saved value help.
 */
export function takenAsSaved(documents: Documents, build: ServiceModelBuild): ReadonlySet<string> {
  return new Set(
    Object.keys(documents).filter(
      (reference) =>
        failedInPassing(documents[reference]) &&
        typeof own(build.valueHelps, reference) === "string",
    ),
  );
}

/**
 * The value-help documents the live service did not give and the build does not know as such, each
 * with the reason and what became of its fields: what the drift reports as `unreadable`.
 */
export function unreadableDocuments(
  documents: Documents,
  build: ServiceModelBuild,
  saved: ReadonlySet<string>,
): string[] {
  return Object.entries(documents).flatMap(([reference, document]) => {
    if (typeof document !== "object" || own(build.valueHelps, reference) === null) return [];
    const effect = saved.has(reference) ? "the saved one is used" : "its fields have no value help";
    const status = document.status ? `HTTP ${document.status}: ` : "";
    return [`${reference}: ${status}${document.error} (${effect})`];
  });
}

/**
 * Gives the properties of the live model `merged` (of `mergeValueHelps`, changed in place) whose
 * first reference is one of `references` the value lists of the saved model, with the value-help
 * services they are in where no live document gave them.
 */
export function keepSavedValueHelps(
  merged: ServiceModel,
  saved: ServiceModel,
  references: ReadonlySet<string>,
): void {
  if (references.size === 0) return;
  for (const kind of ["entityTypes", "complexTypes"] as const) {
    for (const type of Object.values(merged[kind])) {
      for (const prop of Object.values(type.properties)) {
        const reference = prop.valueListReferences?.[0];
        if (reference === undefined || !references.has(reference)) continue;
        if (prop.valueLists.length > 0) continue;
        const before = own(own(saved[kind], type.name)?.properties, prop.name);
        const key = valueHelpTarget(reference)!.key;
        const service = own(merged.valueHelpServices, key) ?? own(saved.valueHelpServices, key);
        if (before?.valueListReferences?.[0] !== reference || !service) continue;
        const lists = before.valueLists.filter(
          (list) => list.service === key && own(service.model.entitySets, list.collectionPath),
        );
        if (lists.length === 0) continue;
        prop.valueLists = lists;
        delete prop.valueListReferenceProblem;
        (merged.valueHelpServices ??= {})[key] = service;
      }
    }
  }
}
