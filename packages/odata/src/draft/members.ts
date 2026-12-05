import { structuredMembers } from "../codec/types";
import type {
  EntitySetModel,
  NavigationModel,
  OperationModel,
  ServiceModel,
  TypeRef,
} from "../edm/model";
import { isObject, own, typeChain, VOCABULARY } from "../edm/names";
import { answersTo } from "../edm/operations";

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

/** The properties and navigations of a draft-enabled entity type that are draft machinery. */
const DRAFT_MEMBERS: ReadonlySet<string> = new Set([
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
  // OData v2: whether a node's Preparation or a Validation can be called on the entity, which a
  // model pruned for shipping cannot tell from the operations (it keeps neither). The gates of
  // the other draft operations come from the set's record (see `recordGates`).
  "Preparation_ac",
  "Validation_ac",
  // Navigations.
  "DraftAdministrativeData",
  "SiblingEntity",
]);

/** The draft roots a node names it is activated through (it replaces `Common.DraftNode`). */
export const ACTIVATION_VIA = `@${VOCABULARY.Common}.DraftActivationVia`;

/** The entity set a navigation of `set` leads to: its binding, else the only set of the type. */
export function targetSet(
  model: ServiceModel,
  set: EntitySetModel,
  navigation: NavigationModel,
): EntitySetModel | undefined {
  const bound = own(set.navigationBindings, navigation.name);
  if (bound !== undefined) return own(model.entitySets, bound);
  const sets = Object.values(model.entitySets).filter((s) => s.entityType === navigation.target);
  return sets.length === 1 ? sets[0] : undefined;
}

/**
 * The draft roots a node is activated through (`Common.DraftActivationVia`, SADL and RAP on v2):
 * the entity sets it names that are draft roots (a name of another set says nothing).
 */
export function activationVia(model: ServiceModel, set: EntitySetModel): string[] {
  const named = own(set.annotations, ACTIVATION_VIA);
  return (Array.isArray(named) ? named : [named])
    .filter((name): name is string => typeof name === "string")
    .map((name) => name.replace(/^.*\//, ""))
    .filter((name) => own(model.entitySets, name)?.capabilities.draft === "root");
}

/**
 * Marks the draft nodes a service does not annotate: `Common.DraftNode` is deprecated in favour
 * of `Common.DraftActivationVia`, and a service may leave it out. A set no draft record is on
 * whose type is drafted (a Boolean `IsActiveEntity` in its key, and the draft navigations:
 * `SiblingEntity` or `DraftAdministrativeData`) is a node when it names a draft root in its
 * `Common.DraftActivationVia`, or when a navigation of a draft root or node holds its rows (its
 * composition parent chain: a collection, or the one row of a to-one composition). A set without `IsActiveEntity` in its key never is one,
 * nor one whose key only looks drafted (a helper set of a Gateway service without them).
 * Called once, as the model is read: every reader then goes by `EntitySetCapabilities.draft`.
 */
export function inferDraftNodes(model: ServiceModel): void {
  const sets = Object.values(model.entitySets);
  const candidate = (set: EntitySetModel) => {
    if (set.capabilities.draft) return false;
    const members = structuredMembers(set.entityType, "entity", model);
    const flag = own(members?.properties, DRAFT_KEY)?.type;
    return (
      members?.key.includes(DRAFT_KEY) === true &&
      flag?.kind === "primitive" &&
      flag.name === "Boolean" &&
      ["SiblingEntity", "DraftAdministrativeData"].some((name) => own(members.navigations, name))
    );
  };
  for (const set of sets) {
    if (candidate(set) && activationVia(model, set).length > 0) set.capabilities.draft = "node";
  }
  for (let grown = true; grown; ) {
    grown = false;
    for (const parent of sets) {
      if (!parent.capabilities.draft) continue;
      const navigations = structuredMembers(parent.entityType, "entity", model)?.navigations;
      for (const navigation of Object.values(navigations ?? {})) {
        // A to-one navigation whose source holds the foreign key is an association, not a
        // composition (the one child row a parent holds is one).
        if (!navigation.collection && navigation.dependent === "local") continue;
        const child = targetSet(model, parent, navigation);
        if (!child || !candidate(child)) continue;
        child.capabilities.draft = "node";
        grown = true;
      }
    }
  }
}

/**
 * The draft record terms, and their members that name a draft step's operation (one name, or a
 * collection of them: `AdditionalNewActions`).
 */
const DRAFT_RECORDS = [`@${VOCABULARY.Common}.DraftRoot`, `@${VOCABULARY.Common}.DraftNode`];
const RECORD_STEPS = [
  "EditAction",
  "PreparationAction",
  "ActivationAction",
  "ValidationFunction",
  "DiscardAction",
  "CopyAction",
  "NewAction",
  "AdditionalNewActions",
  "ResumeAction",
];

/**
 * The properties that gate the draft steps a set's draft record names: their v2
 * `sap:applicable-path` (`Edit_ac`, RAP's `Prepare_ac`, a copy's `Copy_ac`). A business
 * operation's gate stays (`Activate_ac` of an `…Activate` beside SADL's `…Activation`).
 */
function recordGates(model: ServiceModel, set: EntitySetModel): string[] {
  const chain = new Set(typeChain(model.entityTypes, set.entityType).map((type) => type.name));
  const gates: string[] = [];
  for (const term of DRAFT_RECORDS) {
    const record = own(set.annotations, term);
    if (!isObject(record)) continue;
    for (const member of RECORD_STEPS) {
      const value = record[member];
      for (const reference of Array.isArray(value) ? value : [value]) {
        if (typeof reference !== "string") continue;
        // `Ns.Container/Import`, `Ns.Action(Ns.Type)`.
        const name = reference.replace(/\(.*\)$/, "").replace(/^.*\//, "");
        for (const operation of model.operations) {
          const gate = operation.available;
          const bound = operation.binding && chain.has(operation.binding.type.name);
          if (gate && !gate.includes(".") && bound && answersTo(operation, name)) gates.push(gate);
        }
      }
    }
  }
  return gates;
}

/** The draft machinery of one draft-enabled entity type. */
export interface DraftMembers {
  /** Its properties and navigations that are draft machinery, as the type has them. */
  hidden: ReadonlySet<string>;
  /** Its key without the draft parts: the key an app knows, in key order. */
  key: readonly string[];
  /** The draft parts of its key (`IsActiveEntity`, `DraftUUID`), in key order. */
  draftKey: readonly string[];
}

const memo = new WeakMap<ServiceModel, Map<string, DraftMembers>>();

/**
 * The draft-enabled entity types of a model: the types of the entity sets a `Common.DraftRoot` or
 * `Common.DraftNode` is on whose key holds `IsActiveEntity`.
 */
function draftTypes(model: ServiceModel): Map<string, DraftMembers> {
  let types = memo.get(model);
  if (types) return types;
  types = new Map();
  // The gates of the draft steps the records of a type's sets name.
  const gates = new Map<string, Set<string>>();
  for (const set of Object.values(model.entitySets)) {
    if (!set.capabilities.draft) continue;
    const ofType = gates.get(set.entityType) ?? new Set();
    for (const gate of recordGates(model, set)) ofType.add(gate);
    gates.set(set.entityType, ofType);
  }
  for (const [entityType, gated] of gates) {
    const members = structuredMembers(entityType, "entity", model);
    if (!members?.key.includes(DRAFT_KEY)) continue;
    const { key, properties, navigations } = members;
    const hidden = new Set(
      [...Object.keys(properties), ...Object.keys(navigations)].filter(
        (name) => DRAFT_MEMBERS.has(name) || (gated.has(name) && own(properties, name)),
      ),
    );
    types.set(entityType, {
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

/**
 * Whether a draft operation alone tells that its gate is draft machinery: a gate no fixed name
 * covers (a copy's `Copy_ac`). A model pruned for shipping keeps such an operation, so that it
 * hides the same gate.
 */
export function gatesDraftMember(model: ServiceModel, operation: OperationModel): boolean {
  const gate = operation.available;
  return (
    operation.draft === true &&
    typeof gate === "string" &&
    !DRAFT_MEMBERS.has(gate) &&
    operation.binding !== undefined &&
    isDraftMember(model, operation.binding.type.name, gate)
  );
}

/**
 * The types the draft machinery of a model is made of: the entity types its navigations lead
 * to (`DraftAdministrativeData`'s), never a draft-enabled one (`SiblingEntity`'s), and the
 * complex and enumeration types of its properties (SAP CAP's `DraftMessages`) and of the draft
 * operations' returns and parameters (RAP-on-v2's `DummyFunctionImportResult`, SADL's
 * `DraftValidationResult`). Generation leaves them out unless something else references them.
 */
export function draftMachineryTypes(model: ServiceModel): ReadonlySet<string> {
  const types = draftTypes(model);
  const machinery = new Set<string>();
  const add = (type: TypeRef | undefined) => {
    if (type?.kind === "complex" || type?.kind === "enum") machinery.add(type.name);
  };
  for (const [entityType, { hidden }] of types) {
    const members = structuredMembers(entityType, "entity", model);
    for (const name of hidden) {
      const target = own(members?.navigations, name)?.target;
      if (target !== undefined && !types.has(target)) machinery.add(target);
      add(own(members?.properties, name)?.type);
    }
  }
  for (const operation of model.operations) {
    if (!operation.draft) continue;
    add(operation.returnType?.type);
    for (const parameter of operation.parameters) add(parameter.type);
  }
  return machinery;
}

// ---------------------------------------------------------------------------------------------
// Operations

/** The SAP draft suffixes of the lifecycle operations of a draft-enabled entity type. */
const DRAFT_SUFFIX = /(Edit|Activate|Preparation|Validation)$/;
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
