import type { OperationModel, ServiceModel } from "../edm/model";
import { own, typeChain } from "../edm/names";

/**
 * Which members of a draft-enabled entity type are the service's draft machinery: the parts of
 * its draft protocol, not of the business object. An app never sees them: the generated types,
 * `/meta`, the key a host knows and the decoded rows leave them out. The service model keeps them,
 * since the wire needs them (`IsActiveEntity` in every key the engine sends).
 */

/** The key property that tells a draft (`false`) from its active entity (`true`). */
export const DRAFT_KEY = "IsActiveEntity";

/**
 * The key properties that are draft machinery, each with the value the active entity has: SAP
 * draft sets key the active entity with `IsActiveEntity=true` and, on SADL (OData v2), with the
 * zero `DraftUUID`.
 */
export const ACTIVE_KEY_VALUES: Readonly<Record<string, unknown>> = {
  IsActiveEntity: true,
  DraftUUID: "00000000-0000-0000-0000-000000000000",
};

/** The properties of a draft-enabled entity type that are draft machinery. */
const DRAFT_PROPERTIES: ReadonlySet<string> = new Set([
  "IsActiveEntity",
  "HasActiveEntity",
  "HasDraftEntity",
  "DraftEntityCreationDateTime",
  "DraftEntityLastChangeDateTime",
  "DraftUUID",
  "ActiveUUID",
  "ParentDraftUUID",
  "RootDraftUUID",
  // SAP CAP 10: the messages kept with a draft; on v2 (its adapter) the foreign key of
  // `DraftAdministrativeData`.
  "DraftMessages",
  "DraftAdministrativeData_DraftUUID",
  // OData v2: whether a draft operation can be called on the entity.
  "Edit_ac",
  "Activation_ac",
  "Preparation_ac",
  "Validation_ac",
]);

/** The navigations of a draft-enabled entity type that are draft machinery. */
const DRAFT_NAVIGATIONS: ReadonlySet<string> = new Set([
  "DraftAdministrativeData",
  "SiblingEntity",
]);

/** The draft machinery of one draft-enabled entity type. */
export interface DraftMembers {
  /** Qualified name of the entity type. */
  type: string;
  /** Its properties and navigations that are draft machinery, as the type has them. */
  hidden: ReadonlySet<string>;
  /** Its key without the draft parts: the key an app knows, in key order. */
  key: readonly string[];
  /** The draft parts of its key (`IsActiveEntity`, `DraftUUID`), in key order. */
  draftKey: readonly string[];
}

const memo = new WeakMap<ServiceModel, Map<string, DraftMembers>>();

/** The members of an entity type and its base types. */
function membersOf(model: ServiceModel, name: string) {
  const chain = typeChain(model.entityTypes, name);
  // The type's own key, else the nearest base type's (the chain starts at the root).
  const key = chain.map((type) => type.key).findLast((names) => names.length > 0) ?? [];
  const names = new Set<string>();
  for (const type of chain) {
    for (const name of Object.keys(type.properties)) names.add(name);
    for (const name of Object.keys(type.navigations)) names.add(name);
  }
  return { key, names };
}

/**
 * The draft-enabled entity types of a model: the types of the entity sets a `Common.DraftRoot` or
 * `Common.DraftNode` is on whose key holds `IsActiveEntity`.
 */
function draftTypes(model: ServiceModel): Map<string, DraftMembers> {
  let types = memo.get(model);
  if (types) return types;
  types = new Map();
  for (const set of Object.values(model.entitySets)) {
    if (!set.capabilities.draft || types.has(set.entityType)) continue;
    const { key, names } = membersOf(model, set.entityType);
    if (!key.includes(DRAFT_KEY)) continue;
    const hidden = new Set(
      [...names].filter((name) => DRAFT_PROPERTIES.has(name) || DRAFT_NAVIGATIONS.has(name)),
    );
    types.set(set.entityType, {
      type: set.entityType,
      hidden,
      key: key.filter((name) => !Object.hasOwn(ACTIVE_KEY_VALUES, name)),
      draftKey: key.filter((name) => Object.hasOwn(ACTIVE_KEY_VALUES, name)),
    });
  }
  memo.set(model, types);
  return types;
}

/** The draft machinery of an entity type; `undefined` for a type that is not draft-enabled. */
export function draftMembers(model: ServiceModel, entityType: string): DraftMembers | undefined {
  return draftTypes(model).get(entityType);
}

/** Whether member `name` of the entity type is draft machinery, which an app never sees. */
export function isDraftMember(model: ServiceModel, entityType: string, name: string): boolean {
  return draftTypes(model).get(entityType)?.hidden.has(name) === true;
}

// ---------------------------------------------------------------------------------------------
// Operations

/** The SAP draft suffixes of the lifecycle operations of a draft-enabled entity type. */
const DRAFT_SUFFIX = /(Edit|Activate|Preparation|Validation|Resume)$/;
/** RAP's draft resume, which the services' draft records do not name. */
const RESUME_SUFFIX = /Resume$/;

/** What the `Common.DraftRoot` / `DraftNode` records of a model name. */
export interface DraftRecords {
  /** Local and import names of the operations a record names. */
  draft: ReadonlySet<string>;
  /** The entity types a record is on (by its set or itself). */
  draftTypes: ReadonlySet<string>;
}

/**
 * Whether an operation is a draft lifecycle operation, which is never generated or offered: one a
 * `Common.DraftRoot` / `DraftNode` record names (by `names`, its local and import name); else,
 * bound to an entity type with `IsActiveEntity`, one named `…Resume`, or, on a type no draft
 * record is on, one with an SAP draft suffix. A record decides for its type: SADL names its
 * activation `…Activation`, so an `…Activate` beside it is a business action.
 */
export function isDraftOperation(
  operation: OperationModel,
  names: readonly string[],
  records: DraftRecords,
  model: ServiceModel,
): boolean {
  if (names.some((name) => records.draft.has(name))) return true;
  const type = operation.binding?.type;
  if (type?.kind !== "entity") return false;
  const chain = typeChain(model.entityTypes, type.name);
  if (!chain.some((link) => own(link.properties, DRAFT_KEY))) return false;
  if (RESUME_SUFFIX.test(operation.localName)) return true;
  return !records.draftTypes.has(type.name) && DRAFT_SUFFIX.test(operation.localName);
}
