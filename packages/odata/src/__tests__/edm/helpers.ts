import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { EntitySetCapabilities, ServiceModel } from "../../edm/model";
import { parseMetadata, type ParseWarning } from "../../edm/parse";
import { valueHelpReferences } from "../../edm/value-help";

export const FIXTURES_DIR = join(import.meta.dirname, "../fixtures/metadata");
export const VALUE_HELPS_DIR = join(import.meta.dirname, "../fixtures/value-helps");

/** The service of `value-helps/orders.xml` (the namespace of its types). */
export const ORDERS_NS = "com.sap.gateway.srvd.zdemo_vh_orders.v0001";

/**
 * The synthetic RAP service whose value helps are value-help services, and the documents its
 * references point to, by reference: each is the file named after the property in the
 * reference's `va` parameter (the one of `Carrier` is missing).
 */
export function valueHelpFixture(): {
  xml: string;
  model: ServiceModel;
  files: Record<string, string>;
  documents: Record<string, string>;
} {
  const xml = readFileSync(join(VALUE_HELPS_DIR, "orders.xml"), "utf8");
  const model = parseMetadata(xml);
  const files: Record<string, string> = {};
  const documents: Record<string, string> = {};
  for (const reference of valueHelpReferences(model)) {
    const file = join(VALUE_HELPS_DIR, `${/\.(\w+)'\/\$metadata$/.exec(reference)![1]}.xml`);
    if (!existsSync(file)) continue;
    files[reference] = file;
    documents[reference] = readFileSync(file, "utf8");
  }
  return { xml, model, files, documents };
}

export function readFixture(name: string): string {
  return readFileSync(join(FIXTURES_DIR, name), "utf8");
}

export function parseFixture(name: string): { model: ServiceModel; warnings: ParseWarning[] } {
  const warnings: ParseWarning[] = [];
  const model = parseMetadata(readFixture(name), { onWarning: (w) => warnings.push(w) });
  return { model, warnings };
}

/** What an entity set allows when the service says nothing about it. */
export function defaultCapabilities(version: "v2" | "v4"): EntitySetCapabilities {
  return {
    insertable: true,
    updatable: true,
    deletable: true,
    searchable: version === "v4",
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
  };
}

/** Vocabulary namespaces, for writing expected annotation keys. */
export const NS = {
  Common: "com.sap.vocabularies.Common.v1",
  UI: "com.sap.vocabularies.UI.v1",
  Core: "Org.OData.Core.V1",
  Capabilities: "Org.OData.Capabilities.V1",
  Measures: "Org.OData.Measures.V1",
  Aggregation: "Org.OData.Aggregation.V1",
} as const;
