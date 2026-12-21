import { draftAnnotations, isDraftAction } from "../draft/descriptor";
import { gatesDraftMember } from "../draft/members";
import { batchAnnotations } from "../edm/batch-support";
import { bindingOf, operationName, sameBinding } from "../edm/operations";
import type {
  ComplexTypeModel,
  EntitySetModel,
  EntityTypeModel,
  NavigationModel,
  OperationModel,
  PropertyModel,
  ServiceModel,
  SingletonModel,
  TypeRef,
} from "../edm/model";
import { declarationsOf } from "./declarations";
import { planService } from "./plan";
import type { ServicePlan } from "./types";

/** Options of {@link pruneModel}. */
export interface PruneModelOptions {
  /**
   * Limits the model to these entity sets and everything their interfaces reference: the closure
   * `planService` takes for the same option, so the types and the model cover the same part of
   * the service. Everything is kept when omitted.
   */
  entitySets?: string[];
  /** Operations left out, as `planService` takes them: their import, local or qualified names. */
  operations?: { exclude?: string[] };
}

/** The element without the annotations the parser left as it found them. */
function withoutAnnotations<T extends { annotations: unknown }>(element: T): T {
  return { ...element, annotations: {} };
}

/** What a selection of entity sets covers, by the keys of the model's records. */
interface Coverage {
  entitySets: Set<string>;
  entityTypes: Set<string>;
  complexTypes: Set<string>;
  enumTypes: Set<string>;
}

/**
 * Returns a smaller model for shipping to a browser: limited to a selection of entity sets, and
 * without the raw annotations. The result is a model in its own right: nothing in it refers to an
 * element that was left out. The given model is not changed.
 *
 * Without `entitySets`, the complex and enumeration types the generated types leave out (the
 * draft machinery's) are left out; everything else stays.
 *
 * With `entitySets`:
 * - entity sets, entity types, complex types and enumerations outside the closure are left out
 * - a navigation to an entity type that was left out is left out, and so is a navigation binding
 *   to an entity set that was left out
 * - a singleton stays when its entity type does
 * - a type definition stays when a property or parameter that stays uses it
 *
 * The operations are those `planService` selects (`ServicePlan.operations`): none
 * `operations.exclude` names, none it lists as skipped. Of the draft lifecycle operations, which
 * are never generated, only the actions the draft steps of a kept draft root call stay, and those
 * whose gate (`sap:applicable-path`) only they tell to be draft machinery (a copy's), and of
 * the raw annotations only those of a draft-enabled set that the draft steps read (`DraftRoot`,
 * `NavigationRestrictions`), and the container's word that it has no `$batch`. A property whose
 * complex or enumeration type is left out (the draft machinery's `DraftMessages`) is left out too.
 *
 * Of the value-help services (`valueHelpServices`) only those whose entity sets the generated
 * types bind stay, each limited to those sets the same way.
 */
export function pruneModel(model: ServiceModel, options: PruneModelOptions = {}): ServiceModel {
  const plan =
    options.entitySets || model.valueHelpServices || model.operations.length > 0
      ? planService(model, {
          service: "",
          entitySets: options.entitySets,
          ...(options.operations ? { operations: options.operations } : {}),
        })
      : undefined;
  return pruneByPlan(model, plan, options.entitySets);
}

/**
 * {@link pruneModel} by the plan of the model for the same `entitySets` and `operations` (of any
 * `service`), when there is one already: generation prunes by the plan it printed.
 */
export function pruneByPlan(
  model: ServiceModel,
  plan: ServicePlan | undefined,
  entitySets: string[] | undefined,
): ServiceModel {
  const planned = plan && coverageOf(plan);
  // Without a selection every entity set and type stays, and of the complex and enumeration types
  // those the plan leaves out (the draft machinery's) go.
  const covers = (kind: keyof Coverage, name: string) =>
    !planned ||
    (!entitySets && kind !== "complexTypes" && kind !== "enumTypes") ||
    planned[kind].has(name);

  const usedDefinitions = new Set<string>();
  const seen = (type: TypeRef) => {
    if (type.kind === "typeDefinition") usedDefinitions.add(type.name);
  };

  const property = (prop: PropertyModel): PropertyModel => {
    seen(prop.type);
    const pruned = withoutAnnotations(prop);
    delete pruned.valueListReferenceProblem;
    return pruned;
  };
  const navigations = (navs: Record<string, NavigationModel>) =>
    mapRecord(navs, (nav) =>
      covers("entityTypes", nav.target) ? withoutAnnotations(nav) : undefined,
    );
  const typeKept = (type: TypeRef) =>
    type.kind === "complex"
      ? covers("complexTypes", type.name)
      : type.kind !== "enum" || covers("enumTypes", type.name);
  const structured = <T extends EntityTypeModel | ComplexTypeModel>(type: T): T =>
    withoutAnnotations({
      ...type,
      properties: mapRecord(type.properties, (prop) =>
        typeKept(prop.type) ? property(prop) : undefined,
      ),
      navigations: navigations(type.navigations),
    });
  const bindings = (bound: Record<string, string>) =>
    mapRecord(bound, (target) => (covers("entitySets", target) ? target : undefined));
  const container = <T extends EntitySetModel | SingletonModel>(
    element: T,
    annotations: T["annotations"] = {},
  ): T | undefined =>
    covers("entityTypes", element.entityType)
      ? { ...element, navigationBindings: bindings(element.navigationBindings), annotations }
      : undefined;
  const selected = (op: OperationModel) => {
    const name = operationName(op, model.version);
    const binding = bindingOf(op);
    return (
      plan?.operations.some(
        (planned) => planned.operation === name && sameBinding(planned.binding, binding),
      ) ?? false
    );
  };
  // The draft steps' actions of a kept root, and a draft operation whose gate it alone tells to be
  // draft machinery (a copy's `Copy_ac`): bound to a kept type.
  const draftAction = (op: OperationModel) =>
    (isDraftAction(model, op) || gatesDraftMember(model, op)) &&
    covers("entityTypes", op.binding!.type.name);
  const operation = (op: OperationModel): OperationModel | undefined => {
    const chosen = selected(op);
    if (!chosen && !draftAction(op)) return undefined;
    const types = [op.binding?.type, op.returnType?.type, ...op.parameters.map((p) => p.type)];
    for (const type of types) if (type) seen(type);
    const kept = withoutAnnotations({
      ...op,
      parameters: op.parameters.map((p) => withoutAnnotations(p)),
    });
    // The draft steps never read a draft action's answer as its return type: one the types do
    // not cover (RAP's `DummyFunctionImportResult` on v2) is left out.
    if (!chosen && op.returnType && !typeKept(op.returnType.type)) delete kept.returnType;
    return kept;
  };

  const pruned: ServiceModel = {
    ...model,
    entityTypes: mapRecord(model.entityTypes, (type, name) =>
      covers("entityTypes", name) ? structured(type) : undefined,
    ),
    complexTypes: mapRecord(model.complexTypes, (type, name) =>
      covers("complexTypes", name) ? structured(type) : undefined,
    ),
    enumTypes: mapRecord(model.enumTypes, (type, name) =>
      covers("enumTypes", name) ? withoutAnnotations(type) : undefined,
    ),
    entitySets: mapRecord(model.entitySets, (set, name) =>
      covers("entitySets", name) ? container(set, draftAnnotations(set)) : undefined,
    ),
    singletons: mapRecord(model.singletons, (singleton) => container(singleton)),
    operations: model.operations.flatMap((op) => operation(op) ?? []),
    annotations: batchAnnotations(model),
  };
  pruned.typeDefinitions = mapRecord(model.typeDefinitions, (definition, name) =>
    !planned || !entitySets || usedDefinitions.has(name)
      ? withoutAnnotations(definition)
      : undefined,
  );
  delete pruned.detachedAnnotations;
  const declarations = plan && entitySets && declarationsOf(plan, pruned);
  if (declarations) pruned.declarations = declarations;
  const valueHelps = plan && model.valueHelpServices && boundValueHelps(model, plan);
  if (valueHelps) pruned.valueHelpServices = valueHelps;
  else delete pruned.valueHelpServices;
  return pruned;
}

/** The value-help services the plan's types are of, each pruned to the sets they are of. */
function boundValueHelps(
  model: ServiceModel,
  plan: ServicePlan,
): ServiceModel["valueHelpServices"] | undefined {
  const sets = new Map<string, string[]>();
  for (const iface of plan.interfaces) {
    const key = iface.source.valueHelpService;
    const set = iface.annotations.find((a) => a.key === "db.table")?.args[0];
    if (key === undefined || set?.type !== "string") continue;
    sets.set(key, [...(sets.get(key) ?? []), set.value]);
  }
  if (sets.size === 0) return undefined;
  const services: NonNullable<ServiceModel["valueHelpServices"]> = {};
  for (const [key, entitySets] of sets) {
    const { path, model: full } = model.valueHelpServices![key]!;
    const pruned = pruneModel(full, { entitySets });
    // Its declarations are named in this service's plan, not in one of its own.
    delete pruned.declarations;
    const declarations = declarationsOf(plan, pruned, key);
    if (declarations) pruned.declarations = declarations;
    services[key] = { path, model: pruned };
  }
  return services;
}

/** What the plan of a selection is made from. */
function coverageOf(plan: ServicePlan): Coverage {
  const coverage: Coverage = {
    entitySets: new Set(),
    entityTypes: new Set(),
    complexTypes: new Set(),
    enumTypes: new Set(),
  };
  for (const alias of plan.aliases) coverage.enumTypes.add(alias.source.name);
  for (const iface of plan.interfaces) {
    // A value-help service's declarations are covered in its own model.
    if (iface.source.valueHelpService !== undefined) continue;
    const { kind, name } = iface.source;
    if (kind === "complexType") coverage.complexTypes.add(name);
    else if (kind === "entityType") coverage.entityTypes.add(name);
    // Every table names its set: the interface of a set, and of an entity type with one set.
    const set = iface.annotations.find((a) => a.key === "db.table")?.args[0];
    if (set?.type === "string") coverage.entitySets.add(set.value);
  }
  return coverage;
}

/** A record with each value mapped, in the same order; `undefined` leaves the entry out. */
function mapRecord<T>(
  record: Record<string, T>,
  map: (value: T, key: string) => T | undefined,
): Record<string, T> {
  const entries: [string, T][] = [];
  for (const [key, value] of Object.entries(record)) {
    const mapped = map(value, key);
    if (mapped !== undefined) entries.push([key, mapped]);
  }
  return Object.fromEntries(entries);
}
