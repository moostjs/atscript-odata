import { structuredMembers } from "../codec/types";
import type { EntitySetModel, NavigationModel, OperationModel, ServiceModel } from "../edm/model";
import { isObject, own, typeChain, VOCABULARY } from "../edm/names";
import { answersTo } from "../edm/operations";
import type { EntitySetDescription, EntitySetWrite } from "../query/describe";
import { DRAFT_KEY, draftMembers, isDraftMember } from "./members";

/**
 * The draft descriptor of an entity set: what the draft steps of a write need to know about it,
 * derived from the service model (`Common.DraftRoot` / `Common.DraftNode`, the draft actions, the
 * navigations). The only place that reads the draft annotations.
 */

/**
 * Where the draft protocol comes from, as far as the metadata tells: `rap` an SAP service on
 * OData v4 (RAP), `cap` SAP CAP (its `draftEdit` / `draftActivate` actions), `v2` any OData v2
 * draft (SADL/BOPF, RAP on v2), `other` the rest. Informational: the steps follow the actions the
 * metadata declares, not the flavour.
 */
export type DraftFlavour = "rap" | "cap" | "v2" | "other";

/** The draft actions of a root, by qualified name, each bound to the root's entity type. */
export interface DraftActions {
  /** Makes a draft of an active entity (`EditAction`). */
  edit: string;
  /** Edit declares `PreserveChanges`: it is sent as `true`, as SAP's own clients send it. */
  preserveChanges: boolean;
  /** Turns the draft into the active entity (`ActivationAction`). */
  activate: string;
  /** `PreparationAction`, called before Activate where declared. */
  prepare?: string;
  /** `DiscardAction`; without one a draft is discarded with `DELETE` on its key. */
  discard?: string;
  /** The binding parameter of Activate (`_it`, SAP CAP's `in`): its messages' targets start with it. */
  bindingParameter?: string;
}

/** One step from a node towards its root: a to-one navigation to another draft-enabled set. */
export interface DraftHop {
  navigation: string;
  /** The draft-enabled entity set the navigation leads to. */
  set: string;
  /**
   * The target's app key by the source's own properties (target key property → source
   * property), where the navigation's referential constraint gives the whole of it.
   */
  key?: Record<string, string>;
}

/** Where the rows of a node are created: through a collection navigation of their parent. */
export interface DraftParent {
  /** The draft-enabled entity set of the parent: the root or another node. */
  set: string;
  /** The parent's collection navigation to the node's set. */
  navigation: string;
  /** The parent's app key by the node's own properties, its foreign key (parent → node property). */
  key: Record<string, string>;
}

export interface DraftDescriptor {
  set: string;
  /** Qualified name of the set's entity type. */
  entityType: string;
  kind: "root" | "node";
  flavour: DraftFlavour;
  /** The draft root's entity set: the set itself for a root. */
  root: string;
  /** The draft actions of the root; absent where the root declares no Edit or no activation. */
  actions?: DraftActions;
  /** For a node: the to-one navigations from it to its root, in order. Empty for a root. */
  route: DraftHop[];
  /** For a node: where its new rows are posted. */
  parent?: DraftParent;
  /**
   * For a node: whether its parent's navigation takes new rows (`Capabilities.NavigationRestrictions`
   * on the parent). A node's own `InsertRestrictions` speak of a create on the node's set, which
   * the draft steps never make.
   */
  insertable?: boolean;
  /** The writes the draft steps cannot carry, each with why. */
  refused: Partial<Record<EntitySetWrite, string>>;
}

const DRAFT_ROOT = `@${VOCABULARY.Common}.DraftRoot`;
const NAVIGATION_RESTRICTIONS = `@${VOCABULARY.Capabilities}.NavigationRestrictions`;
/** How far a node may be from its root. */
const MAX_DEPTH = 5;

const memo = new WeakMap<ServiceModel, Map<string, DraftDescriptor | undefined>>();

/**
 * The draft descriptor of an entity set; `undefined` for a set that is not draft-enabled
 * (`EntitySetCapabilities.draft`).
 */
export function draftDescriptor(
  model: ServiceModel,
  entitySet: string,
): DraftDescriptor | undefined {
  let sets = memo.get(model);
  if (!sets) memo.set(model, (sets = new Map()));
  if (sets.has(entitySet)) return sets.get(entitySet);
  const set = own(model.entitySets, entitySet);
  const descriptor = set?.capabilities.draft ? describe(model, set) : undefined;
  sets.set(entitySet, descriptor);
  return descriptor;
}

/** Every write refused, for the same reason. */
const all = (why: string): DraftDescriptor["refused"] => ({
  insert: why,
  update: why,
  delete: why,
});

function describe(model: ServiceModel, set: EntitySetModel): DraftDescriptor {
  const kind = set.capabilities.draft!;
  // A root's actions are read also where its writes are refused: `isDraftAction` keeps them.
  const actions = kind === "root" ? rootActions(model, set) : undefined;
  const descriptor: DraftDescriptor = {
    set: set.name,
    entityType: set.entityType,
    kind,
    flavour: flavourOf(model, actions),
    root: set.name,
    ...(actions ? { actions } : {}),
    route: [],
    refused: {},
  };
  const refuse = (refused: DraftDescriptor["refused"]) => Object.assign(descriptor, { refused });

  const unkeyed = keyRefusal(model, set);
  if (unkeyed !== undefined) return refuse(all(unkeyed));
  if (kind === "root") {
    if (!actions) {
      const why = "its draft root declares no Edit action or no activation action";
      return refuse({ insert: why, update: why });
    }
    const record = own(set.annotations, DRAFT_ROOT);
    return isObject(record) && record.NewAction !== undefined
      ? refuse({
          insert: "the service creates its drafts through a NewAction, which is not supported",
        })
      : descriptor;
  }

  // A node: its route to the root, whose draft carries every write of the node.
  const route = routeToRoot(model, set);
  if (!route) return refuse(all("no navigation leads from it to its draft root"));
  // The route ends at a draft root, which always has a descriptor.
  const root = draftDescriptor(model, route.at(-1)!.set)!;
  descriptor.route = route;
  descriptor.root = root.set;
  descriptor.flavour = root.flavour;
  if (root.actions) descriptor.actions = root.actions;
  if (root.refused.update !== undefined) {
    return refuse(all(`its draft root ${root.set} cannot be edited: ${root.refused.update}`));
  }
  const parent = parentOf(model, set);
  if (typeof parent === "string") return refuse({ insert: parent });
  descriptor.parent = parent;
  descriptor.insertable = navigationInsertable(model, parent);
  return descriptor;
}

/** Why the draft of a set cannot be addressed by the key the steps know; `undefined` when it can. */
function keyRefusal(model: ServiceModel, set: EntitySetModel): string | undefined {
  if (model.version === "v2") {
    return "OData v2 draft writes are not supported yet: a v2 draft has a key of its own, which only the service's answer tells";
  }
  const members = draftMembers(model, set.entityType);
  if (!members) return `its key has no ${DRAFT_KEY}, which tells a draft from its active entity`;
  if (members.draftKey.some((name) => name !== DRAFT_KEY)) {
    return `its draft has a key of its own (${members.draftKey.join(", ")}), which only the service's answer tells; not supported yet`;
  }
  return undefined;
}

function flavourOf(model: ServiceModel, actions: DraftActions | undefined): DraftFlavour {
  if (model.version === "v2") return "v2";
  if (model.vendor === "sap") return "rap";
  if (actions?.edit.endsWith(".draftEdit")) return "cap";
  return "other";
}

/** Whether an operation is bound to one entity of the type or a base type of it. */
function boundToEntityOf(operation: OperationModel, entityType: string, model: ServiceModel) {
  const binding = operation.binding;
  if (!operation.bound || !binding || binding.collection) return false;
  return typeChain(model.entityTypes, entityType).some((type) => type.name === binding.type.name);
}

/** The bound action a draft record names, by the name it gives. */
function actionNamed(
  model: ServiceModel,
  name: unknown,
  entityType: string,
): OperationModel | undefined {
  if (typeof name !== "string") return undefined;
  // `Ns.Action(Ns.Type)`: the binding in a reference is not compared (see `OperationModel.draft`).
  const bare = name.replace(/\(.*\)$/, "");
  return model.operations.find(
    (operation) =>
      operation.kind === "action" &&
      answersTo(operation, bare) &&
      boundToEntityOf(operation, entityType, model),
  );
}

/** The draft actions a root's `Common.DraftRoot` record names; `undefined` without Edit or activation. */
function rootActions(model: ServiceModel, root: EntitySetModel): DraftActions | undefined {
  const record = own(root.annotations, DRAFT_ROOT);
  if (!isObject(record)) return undefined;
  const edit = actionNamed(model, record.EditAction, root.entityType);
  const activate = actionNamed(model, record.ActivationAction, root.entityType);
  if (!edit || !activate) return undefined;
  const actions: DraftActions = {
    edit: edit.name,
    preserveChanges: edit.parameters.some((parameter) => parameter.name === "PreserveChanges"),
    activate: activate.name,
  };
  const prepare = actionNamed(model, record.PreparationAction, root.entityType);
  if (prepare) actions.prepare = prepare.name;
  const discard = actionNamed(model, record.DiscardAction, root.entityType);
  if (discard) actions.discard = discard.name;
  const binding = activate.entitySetPath?.split("/")[0];
  if (binding) actions.bindingParameter = binding;
  return actions;
}

/** The entity set a navigation of `set` leads to: its binding, else the only set of the type. */
function targetSet(
  model: ServiceModel,
  set: EntitySetModel,
  navigation: NavigationModel,
): EntitySetModel | undefined {
  const bound = own(set.navigationBindings, navigation.name);
  if (bound !== undefined) return own(model.entitySets, bound);
  const sets = Object.values(model.entitySets).filter((s) => s.entityType === navigation.target);
  return sets.length === 1 ? sets[0] : undefined;
}

/** The navigations of a set's entity type and its base types, draft machinery left out. */
function navigationsOf(model: ServiceModel, set: EntitySetModel): NavigationModel[] {
  const navigations = structuredMembers(set.entityType, "entity", model)?.navigations ?? {};
  return Object.values(navigations).filter(
    (navigation) => !isDraftMember(model, set.entityType, navigation.name),
  );
}

/** The app key of the entity type, where `pairs` (by its key properties) name the whole of it. */
function heldKey(
  model: ServiceModel,
  entityType: string,
  pairs: Record<string, string>,
): readonly string[] | undefined {
  const key = draftMembers(model, entityType)?.key ?? [];
  return key.length > 0 && key.every((name) => own(pairs, name) !== undefined) ? key : undefined;
}

/**
 * The target's app key by the source's own properties: what a navigation's referential
 * constraint gives, when it gives the whole of it (target key property → source property).
 */
function constraintKey(
  model: ServiceModel,
  navigation: NavigationModel,
  target: EntitySetModel,
): Record<string, string> | undefined {
  if (navigation.dependent !== "local") return undefined;
  const pairs: Record<string, string> = {};
  for (const { property, referencedProperty } of navigation.constraints) {
    pairs[referencedProperty] = property;
  }
  const key = heldKey(model, target.entityType, pairs);
  return key && Object.fromEntries(key.map((name) => [name, pairs[name]!]));
}

/** The shortest chain of to-one navigations from a node through draft-enabled sets to a root. */
function routeToRoot(model: ServiceModel, node: EntitySetModel): DraftHop[] | undefined {
  let paths: { at: EntitySetModel; hops: DraftHop[] }[] = [{ at: node, hops: [] }];
  const seen = new Set([node.name]);
  for (let depth = 0; depth < MAX_DEPTH && paths.length > 0; depth++) {
    const next: typeof paths = [];
    for (const { at, hops } of paths) {
      for (const navigation of navigationsOf(model, at)) {
        if (navigation.collection) continue;
        const target = targetSet(model, at, navigation);
        if (!target?.capabilities.draft || seen.has(target.name)) continue;
        const key = constraintKey(model, navigation, target);
        const hop: DraftHop = {
          navigation: navigation.name,
          set: target.name,
          ...(key ? { key } : {}),
        };
        if (target.capabilities.draft === "root") return [...hops, hop];
        next.push({ at: target, hops: [...hops, hop] });
      }
    }
    for (const { at } of next) seen.add(at.name);
    paths = next;
  }
  return undefined;
}

/** Where a node's rows are created, or why that cannot be told. */
function parentOf(model: ServiceModel, node: EntitySetModel): DraftParent | string {
  const candidates: { set: EntitySetModel; navigation: NavigationModel }[] = [];
  for (const set of Object.values(model.entitySets)) {
    if (!set.capabilities.draft) continue;
    for (const navigation of navigationsOf(model, set)) {
      if (navigation.collection && targetSet(model, set, navigation)?.name === node.name) {
        candidates.push({ set, navigation });
      }
    }
  }
  if (candidates.length === 0) {
    return "no draft-enabled set has a collection navigation to it, through which its rows are created";
  }
  if (candidates.length > 1) {
    const names = candidates.map(({ set, navigation }) => `${set.name}/${navigation.name}`);
    return `its rows are created through one of several navigations (${names.join(", ")}), which cannot be told apart`;
  }
  const [{ set, navigation }] = candidates as [(typeof candidates)[number]];
  // The node's foreign key to the parent: the partner's constraint, any to-one navigation's to the
  // parent, else the parent side's own.
  const back = navigationsOf(model, node).filter(
    (nav) => !nav.collection && targetSet(model, node, nav)?.name === set.name,
  );
  back.sort(
    (a, b) => Number(b.name === navigation.partner) - Number(a.name === navigation.partner),
  );
  for (const nav of back) {
    const key = constraintKey(model, nav, set);
    if (key) return { set: set.name, navigation: navigation.name, key };
  }
  if (navigation.dependent === "target") {
    const pairs: Record<string, string> = {};
    for (const { property, referencedProperty } of navigation.constraints) {
      pairs[property] = referencedProperty;
    }
    if (heldKey(model, set.entityType, pairs)) {
      return { set: set.name, navigation: navigation.name, key: pairs };
    }
  }
  return `its rows name their parent in ${set.name} by no foreign key the metadata declares`;
}

/** Whether the parent's `Capabilities.NavigationRestrictions` let rows be created through the navigation. */
function navigationInsertable(model: ServiceModel, parent: DraftParent): boolean {
  const set = own(model.entitySets, parent.set);
  const restrictions = own(set?.annotations, NAVIGATION_RESTRICTIONS);
  const restricted = isObject(restrictions) ? restrictions.RestrictedProperties : undefined;
  if (!Array.isArray(restricted)) return true;
  for (const entry of restricted) {
    if (!isObject(entry)) continue;
    const path = entry.NavigationProperty;
    const name = isObject(path) ? path.$NavigationPropertyPath : path;
    if (name !== parent.navigation) continue;
    const insert = entry.InsertRestrictions;
    // A path (`__CreateByAssociationControl/_Items`) decides per row: the service answers.
    if (isObject(insert) && insert.Insertable === false) return false;
  }
  return true;
}

/** The facts of a draft-enabled set that `writeRefusal` judges its writes by. */
export type DraftWriteFacts = Partial<Pick<EntitySetDescription, "draftRefused" | "insertable">>;

/** {@link DraftWriteFacts} of an entity set; empty for one that is not draft-enabled. */
export function draftWriteFacts(model: ServiceModel, entitySet: string): DraftWriteFacts {
  const descriptor = draftDescriptor(model, entitySet);
  if (!descriptor) return {};
  const facts: DraftWriteFacts = { draftRefused: { ...descriptor.refused } };
  if (descriptor.insertable !== undefined) facts.insertable = descriptor.insertable;
  return facts;
}

/**
 * The annotations of an entity set that the draft steps read, kept where a model is pruned for
 * shipping (`pruneModel` drops the rest): its `Common.DraftRoot` record and its
 * `Capabilities.NavigationRestrictions`.
 */
export function draftAnnotations(set: EntitySetModel): EntitySetModel["annotations"] {
  if (!set.capabilities.draft) return {};
  const kept: EntitySetModel["annotations"] = {};
  for (const key of [DRAFT_ROOT, NAVIGATION_RESTRICTIONS]) {
    const value = own(set.annotations, key);
    if (value !== undefined) kept[key] = value;
  }
  return kept;
}

/**
 * Whether an operation is a draft action the draft steps call (Edit, Activate, Prepare,
 * Discard of a root): never generated, yet kept where a model is pruned for shipping.
 */
export function isDraftAction(model: ServiceModel, operation: OperationModel): boolean {
  if (!operation.draft || !operation.binding) return false;
  return Object.values(model.entitySets).some((set) => {
    if (set.capabilities.draft !== "root") return false;
    const actions = draftDescriptor(model, set.name)?.actions;
    const names = [actions?.edit, actions?.activate, actions?.prepare, actions?.discard];
    return names.includes(operation.name) && boundToEntityOf(operation, set.entityType, model);
  });
}
