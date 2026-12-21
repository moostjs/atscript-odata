import { bindingOf, operationName, sameBinding } from "../edm/operations";
import type { OperationModel, ServiceModel, ServiceModelBuild } from "../edm/model";
import { planService } from "../emit/plan";
import type { PlanOperation } from "../emit/types";

/** What {@link selectOperations} selects by: the plugin's options, as the build record keeps them. */
export type OperationSelection = Partial<
  Pick<ServiceModelBuild, "service" | "entitySets" | "operations">
>;

/**
 * The operations a service model offers, by the one rule the generator, the model module and
 * both hosts apply (`ServicePlan.operations`): every operation but the draft lifecycle ones,
 * those `operations.exclude` names, those the service marks never available, those bound to a
 * type no selected entity set serves, and those the engine cannot call or whose types fall outside
 * the closure of `entitySets` (which the plan lists as skipped). Each with its `<Name>Params`
 * type, its binding, its level (`rows` or `table`) and the entity sets it is called on.
 *
 * @param build the selection; default: the model's build record (`model.build`), so a model
 * module's model selects what was generated.
 */
export function selectOperations(
  model: ServiceModel,
  build: OperationSelection = model.build ? selectionIn(model, model.build) : {},
): PlanOperation[] {
  // A build record is plan options as it is: `planService` reads only its selection.
  return planService(model, { ...build, service: build.service ?? "" }).operations;
}

/**
 * The build's selection as it applies to `model`: without the entity sets it does not have. The
 * live service may have dropped one (the drift reports it), and the saved model leaves out the
 * draft machinery's, which a selection may name.
 */
export function selectionIn(model: ServiceModel, build: ServiceModelBuild): ServiceModelBuild {
  const { entitySets } = build;
  if (!entitySets) return build;
  return { ...build, entitySets: entitySets.filter((set) => Object.hasOwn(model.entitySets, set)) };
}

/**
 * Whether a call of an operation writes: it is no `GET` (a v4 action, a v2 import that is not a
 * `GET`). Only such a call sends a row's version token (`__etag`) as `If-Match`, as Fiori Elements
 * does; every other call bound to a set with a version token (a function, an operation on the
 * collection) sends `If-Match: *` (see `runOperation`), so it needs no token and no row read.
 * `false` for no operation.
 */
export function operationWrites(operation: OperationModel | undefined): boolean {
  return operation !== undefined && operation.httpMethod !== "GET";
}

/**
 * Whether reads of an entity set must filter on a property outside its key (`requiredInFilter`:
 * `sap:required-in-filter`, `Capabilities.FilterRestrictions/RequiredProperties`): a read of rows
 * by their key alone would be refused by the service, so an operation's rows are not read first
 * (their ETags are read entity by entity).
 *
 * @param key the set's key properties
 */
export function demandsOtherFilter(
  model: ServiceModel,
  entitySet: string,
  key: readonly string[],
): boolean {
  const required = model.entitySets[entitySet]?.capabilities.requiredInFilter ?? [];
  return required.some((path) => !key.includes(path.replace(/\//g, ".")));
}

/**
 * The operation of the service model a selected operation is: the one of its name and binding.
 * Its facts are there: the HTTP method (a call writes unless it is a `GET`: a v4 action, a v2
 * import that is not a `GET`), the parameters, the availability, the grouping.
 */
export function operationOf(model: ServiceModel, op: PlanOperation): OperationModel | undefined {
  return model.operations.find(
    (o) =>
      operationName(o, model.version) === op.operation && sameBinding(bindingOf(o), op.binding),
  );
}
