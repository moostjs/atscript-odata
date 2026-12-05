import { structuredMembers } from "../codec/types";
import type { EntitySetModel, NavigationModel, OperationModel, ServiceModel } from "../edm/model";
import { isObject, own, typeChain, VOCABULARY } from "../edm/names";
import { answersTo, callableParameters, isOptionalParameter } from "../edm/operations";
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
 * draft (SADL/BOPF, RAP on v2, SAP CAP over its v2 adapter), `other` the rest. Informational: the
 * steps follow the actions the metadata declares, not the flavour.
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

/**
 * One step from a node towards its root: its to-one navigation back to its composition parent.
 * A node's first hop may have none where `key` gives the parent's whole app key from the node's
 * own app key.
 */
export interface DraftHop {
  navigation?: string;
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
  /**
   * How the key of a row's draft is known: `same` the app key with `IsActiveEntity=false` (OData
   * v4 whose draft key part is `IsActiveEntity` alone); `answered` only the service tells it (OData
   * v2, a key with `DraftUUID`): Edit's or the `POST`'s answer, else `SiblingEntity`.
   */
  draftKey: "same" | "answered";
  /** The type has a `SiblingEntity` navigation: an active row leads to its draft. */
  sibling: boolean;
  /**
   * The `If-Match` of a step on the draft (a change of this set's draft; Prepare, Activate and a
   * DiscardAction on a root's): `*` on OData v4; on v2 only where the set declares an ETag, as
   * SAP's v2 DraftController sends it. Absent: none.
   */
  draftMatch?: "*";
  /** The draft root's entity set: the set itself for a root. */
  root: string;
  /** The draft actions of the root; absent where the root declares no Edit or no activation. */
  actions?: DraftActions;
  /** For a node: the navigations from it up its composition parents to its root. Empty for a root. */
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
const ACTIVATION_VIA = `@${VOCABULARY.Common}.DraftActivationVia`;
const NAVIGATION_RESTRICTIONS = `@${VOCABULARY.Capabilities}.NavigationRestrictions`;
/** The navigation from a row to its sibling: the draft of an active row, the active of a draft. */
const SIBLING = "SiblingEntity";
/** How far a node may be from its root, in composition levels. */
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

/** A draft with a key of its own, which only `SiblingEntity` finds, on a type without one. */
const unfindable = (draft: DraftDescriptor) => draft.draftKey === "answered" && !draft.sibling;

function describe(model: ServiceModel, set: EntitySetModel): DraftDescriptor {
  const kind = set.capabilities.draft!;
  // A root's actions are read also where its writes are refused: `isDraftAction` keeps them.
  const actions = kind === "root" ? rootActions(model, set) : undefined;
  const descriptor: DraftDescriptor = {
    set: set.name,
    entityType: set.entityType,
    kind,
    flavour: flavourOf(model, actions),
    draftKey: draftKeyOf(model, set),
    sibling:
      own(structuredMembers(set.entityType, "entity", model)?.navigations, SIBLING) !== undefined,
    ...(draftMatchOf(model, set) ? { draftMatch: "*" as const } : {}),
    root: set.name,
    ...(actions ? { actions } : {}),
    route: [],
    refused: {},
  };
  const refuse = (refused: DraftDescriptor["refused"]) => Object.assign(descriptor, { refused });

  if (!draftMembers(model, set.entityType)) {
    return refuse(all(`its key has no ${DRAFT_KEY}, which tells a draft from its active entity`));
  }
  if (kind === "root") {
    const why = actions
      ? unfillable(model, set, actions)
      : "its draft root declares no Edit action or no activation action";
    if (why !== undefined) return refuse({ insert: why, update: why });
    const record = own(set.annotations, DRAFT_ROOT);
    return isObject(record) && record.NewAction !== undefined
      ? refuse({
          insert: "the service creates its drafts through a NewAction, which is not supported",
        })
      : descriptor;
  }

  // A node: its route to the root along its composition parents; the root's draft carries every
  // write of the node.
  const route = routeToRoot(model, set);
  if (typeof route === "string") return refuse(all(route));
  // The route ends at a draft root, which always has a descriptor.
  const root = draftDescriptor(model, route.at(-1)!.set)!;
  // Where the node names the roots it is activated through, the route must end at one of them.
  const via = activationVia(model, set);
  if (via.length > 0 && !via.includes(root.set)) {
    return refuse(
      all(
        `its composition parents lead to the draft root ${root.set}, but it is activated through ${via.join(", ")}`,
      ),
    );
  }
  descriptor.route = route;
  descriptor.root = root.set;
  descriptor.flavour = root.flavour;
  if (root.actions) descriptor.actions = root.actions;
  if (root.refused.update !== undefined) {
    return refuse(all(`its draft root ${root.set} cannot be edited: ${root.refused.update}`));
  }
  const { refused } = descriptor;
  if (unfindable(descriptor)) {
    const why = "its draft has a key of its own, and its type has no SiblingEntity to find it by";
    Object.assign(refused, { update: why, delete: why });
  }
  const parent = parentOf(model, set);
  if (typeof parent === "string") {
    refused.insert = parent;
    return descriptor;
  }
  const above = draftDescriptor(model, parent.set)!;
  if (above.kind === "node" && unfindable(above)) {
    refused.insert = `its parent ${parent.set} has no SiblingEntity to find its draft by`;
  }
  descriptor.parent = parent;
  descriptor.insertable = navigationInsertable(model, parent);
  return descriptor;
}

/**
 * The draft roots a node is activated through (`Common.DraftActivationVia`, SADL and RAP on v2):
 * the entity sets it names that are draft roots (a name of another set says nothing).
 */
function activationVia(model: ServiceModel, set: EntitySetModel): string[] {
  const named = own(set.annotations, ACTIVATION_VIA);
  return (Array.isArray(named) ? named : [named])
    .filter((name): name is string => typeof name === "string")
    .map((name) => name.replace(/^.*\//, ""))
    .filter((name) => own(model.entitySets, name)?.capabilities.draft === "root");
}

/** {@link DraftDescriptor.draftKey} of a set. */
function draftKeyOf(model: ServiceModel, set: EntitySetModel): DraftDescriptor["draftKey"] {
  const members = draftMembers(model, set.entityType);
  return model.version === "v4" && members?.draftKey.every((name) => name === DRAFT_KEY)
    ? "same"
    : "answered";
}

/**
 * Whether a step on the set's draft carries `If-Match: *` (see `DraftDescriptor.draftMatch`): on
 * v2 where the set declares optimistic concurrency, also without naming its properties, as the
 * engine takes it on any write.
 */
function draftMatchOf(model: ServiceModel, set: EntitySetModel): boolean {
  return model.version === "v4" || set.capabilities.optimisticConcurrency !== undefined;
}

/**
 * Why the steps cannot fill the parameters of a root's draft operation; `undefined` when they
 * can. A v2 import takes the key as parameters, every key property included; any parameter but
 * the key and `PreserveChanges` must be one a call may leave out (SAP's v2 BaseController checks
 * the same before it calls one).
 */
function unfillable(
  model: ServiceModel,
  root: EntitySetModel,
  actions: DraftActions,
): string | undefined {
  const key = structuredMembers(root.entityType, "entity", model)?.key ?? [];
  for (const name of [actions.edit, actions.activate, actions.prepare, actions.discard]) {
    const operation = model.operations.find(
      (op) => op.name === name && boundToEntityOf(op, root.entityType, model),
    );
    if (!operation) continue;
    const parameters = callableParameters(operation);
    const missing = key.filter((part) => !parameters.some(({ name }) => name === part));
    if (model.version === "v2" && missing.length > 0) {
      return `its ${operation.localName} takes no parameter for the key property ${missing.join(", ")}`;
    }
    const unfilled = parameters.find(
      (parameter) =>
        !key.includes(parameter.name) &&
        parameter.name !== "PreserveChanges" &&
        !isOptionalParameter(parameter),
    );
    if (unfilled) {
      return `its ${operation.localName} needs the parameter ${unfilled.name}, which the draft steps cannot fill`;
    }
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
  // `Ns.Action(Ns.Type)`: the binding in a reference is not compared (see `OperationModel.draft`);
  // a v2 import is named with its container (`Ns.Container/Import`).
  const bare = name.replace(/\(.*\)$/, "").replace(/^.*\//, "");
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

/**
 * A composition parent of a node: a draft-enabled set whose collection navigation holds its rows;
 * for a node that has none, one whose to-one navigation holds its one row (a 1:1 child).
 */
interface ParentLink {
  set: EntitySetModel;
  /** The parent's navigation to the node's set: a collection, or to-one for a 1:1 child. */
  navigation: NavigationModel;
  /** The node's to-one navigation back to the parent (the partner first). */
  back?: NavigationModel;
  /** The parent's app key by the node's own properties, its foreign key (parent → node property). */
  key?: Record<string, string>;
}

/**
 * The composition parents of a node, in model order: through a collection navigation; where there
 * is none, through a to-one navigation (a 1:1 child).
 */
function parentLinks(model: ServiceModel, node: EntitySetModel): ParentLink[] {
  const links: ParentLink[] = [];
  const oneRow: ParentLink[] = [];
  const toOne = navigationsOf(model, node).filter((nav) => !nav.collection);
  for (const set of Object.values(model.entitySets)) {
    if (!set.capabilities.draft) continue;
    for (const navigation of navigationsOf(model, set)) {
      // A to-one navigation whose source holds the foreign key is an association to the node,
      // not a composition of it.
      if (!navigation.collection && navigation.dependent === "local") continue;
      if (targetSet(model, set, navigation)?.name !== node.name) continue;
      const backs = toOne
        .filter((nav) => targetSet(model, node, nav)?.name === set.name)
        .toSorted(
          (a, b) => Number(b.name === navigation.partner) - Number(a.name === navigation.partner),
        );
      const link: ParentLink = { set, navigation };
      if (backs[0]) link.back = backs[0];
      const key = foreignKey(model, set, navigation, backs);
      if (key) link.key = key;
      (navigation.collection ? links : oneRow).push(link);
    }
  }
  return links.length > 0 ? links : oneRow;
}

/**
 * The parent's app key by a node's own properties: a back navigation's referential constraint,
 * else the parent side's own constraint.
 */
function foreignKey(
  model: ServiceModel,
  parent: EntitySetModel,
  navigation: NavigationModel,
  backs: readonly NavigationModel[],
): Record<string, string> | undefined {
  for (const back of backs) {
    const key = constraintKey(model, back, parent);
    if (key) return key;
  }
  if (navigation.dependent !== "target") return undefined;
  const pairs: Record<string, string> = {};
  for (const { property, referencedProperty } of navigation.constraints) {
    pairs[property] = referencedProperty;
  }
  return heldKey(model, parent.entityType, pairs) ? pairs : undefined;
}

/**
 * The route from a node to its draft root along the composition parent chain: each hop the
 * node's to-one navigation back to its parent. Another to-one navigation (an association to
 * another draft root) is never taken. The node's own first hop needs none where its app key
 * holds the parent's foreign key (the parent's constraint names it). Why there is none, where
 * there is none.
 */
function routeToRoot(
  model: ServiceModel,
  node: EntitySetModel,
  seen: ReadonlySet<string> = new Set(),
): DraftHop[] | string {
  const links = parentLinks(model, node);
  if (links.length === 0) return "it is the composition child of no draft-enabled set";
  if (seen.size >= MAX_DEPTH || seen.has(node.name)) {
    return "its composition parents lead to no draft root";
  }
  const app = draftMembers(model, node.entityType)?.key ?? [];
  const routes: DraftHop[][] = [];
  for (const { set, back, key } of links) {
    // Without a navigation back, only a first hop whose parent key the app key holds: the root's
    // key is then known without a read along the route.
    const held = seen.size === 0 && key && Object.values(key).every((at) => app.includes(at));
    if (!back && !held) continue;
    const hop: DraftHop = {
      ...(back ? { navigation: back.name } : {}),
      set: set.name,
      ...(key ? { key } : {}),
    };
    const rest =
      set.capabilities.draft === "root"
        ? []
        : routeToRoot(model, set, new Set([...seen, node.name]));
    if (Array.isArray(rest)) routes.push([hop, ...rest]);
  }
  const parents = links.map(({ set }) => set.name).join(", ");
  if (routes.length === 0)
    return `no navigation leads from it to its draft root through ${parents}`;
  const roots = [...new Set(routes.map((route) => route.at(-1)!.set))];
  if (roots.length > 1)
    return `its composition parents belong to several draft roots (${roots.join(", ")})`;
  return routes[0]!;
}

/** Where a node's rows are created, or why that cannot be told. */
function parentOf(model: ServiceModel, node: EntitySetModel): DraftParent | string {
  const links = parentLinks(model, node);
  if (links.length > 1) {
    const names = links.map(({ set, navigation }) => `${set.name}/${navigation.name}`);
    return `its rows are created through one of several navigations (${names.join(", ")}), which cannot be told apart`;
  }
  // The route to the root went through the one link.
  const link = links[0]!;
  if (!link.navigation.collection) {
    return `it is the one ${node.name} row of its parent in ${link.set.name}, which the service creates`;
  }
  if (!link.key) {
    return `its rows name their parent in ${link.set.name} by no foreign key the metadata declares`;
  }
  return { set: link.set.name, navigation: link.navigation.name, key: link.key };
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
 * shipping (`pruneModel` drops the rest): its `Common.DraftRoot` record, its
 * `Capabilities.NavigationRestrictions` and its `Common.DraftActivationVia`.
 */
export function draftAnnotations(set: EntitySetModel): EntitySetModel["annotations"] {
  if (!set.capabilities.draft) return {};
  const kept: EntitySetModel["annotations"] = {};
  for (const key of [DRAFT_ROOT, NAVIGATION_RESTRICTIONS, ACTIVATION_VIA]) {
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
