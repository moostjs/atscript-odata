import type { OperationModel, ParameterModel, ServiceModel } from "../edm/model";
import {
  bindingOf,
  booleanPathProblem,
  callableParameters,
  isOptionalParameter,
  operationLabel,
  operationName,
  sameBinding,
  type OperationBinding,
} from "../edm/operations";
import type { PlanOperation, ServicePlan } from "../emit/types";
import { operationOf } from "./select";

/**
 * What became of an operation of the build on the live service.
 *
 * - `compatible`: a call the build makes still fits it. Facets, labels, the result and the v2
 *   method may have changed: calls follow the live metadata. The grouping is no part of the
 *   verdict: the Moost server batches by the build's (its generated base, which a subclass
 *   overrides), the browser by the live metadata's.
 * - `gone`: the live service no longer has it, or has it bound to something else.
 * - `incompatible`: a call the build makes no longer fits: a parameter removed, retyped or made
 *   required, a new required parameter, the availability path changed or no longer a Boolean,
 *   overloads the live service binds alike, or the live service no longer offers it as one.
 */
export interface ODataOperationVerdict {
  verdict: "compatible" | "gone" | "incompatible";
  /** The operation as the build selected it. */
  operation: PlanOperation;
  /** The operation as messages name it: `ReleaseOrder`, on v4 `Ns.Release(Ns.Order)` when bound. */
  label: string;
  /** Why it is gone or incompatible. */
  reason?: string;
}

/** A plan of a service with the model it was planned from. */
export interface PlannedModel {
  plan: ServicePlan;
  model: ServiceModel;
}

function typeText(parameter: ParameterModel): string {
  const { type } = parameter;
  const edm = type.kind === "primitive" ? `Edm.${type.name}` : type.name;
  // A v2 calendar date (`sap:display-format="Date"`) is another Atscript type than a timestamp.
  const name = parameter.dateOnly ? `${edm} (date)` : edm;
  return parameter.collection ? `Collection(${name})` : name;
}

/** An availability as a message writes it. */
const show = (path: string | false | undefined) =>
  path === undefined ? "none" : path === false ? "never" : path;

function bindingText(binding: OperationBinding | undefined): string {
  if (!binding) return "unbound";
  return binding.collection ? `Collection(${binding.type})` : binding.type;
}

/** Why a call the build makes no longer fits the live operation; `undefined` when it does. */
// oxlint-disable-next-line max-params
function incompatibility(
  saved: OperationModel,
  live: OperationModel,
  planned: PlanOperation,
  liveModel: ServiceModel,
): string | undefined {
  const now = new Map(callableParameters(live).map((p) => [p.name, p]));
  const before = new Set<string>();
  for (const parameter of callableParameters(saved)) {
    before.add(parameter.name);
    const current = now.get(parameter.name);
    if (!current) return `parameter ${parameter.name} removed`;
    const was = typeText(parameter);
    const is = typeText(current);
    if (was !== is) return `parameter ${parameter.name} ${was} → ${is}`;
    if (isOptionalParameter(parameter) && !isOptionalParameter(current)) {
      return `parameter ${parameter.name} made required`;
    }
  }
  for (const [name, parameter] of now) {
    if (!before.has(name) && !isOptionalParameter(parameter)) {
      return `new required parameter ${name}`;
    }
  }
  if (planned.level === "rows") {
    // The fact the build takes from the model for a call on rows: the availability it gates by,
    // a path to a Boolean of the entity, `false`, or none (a path that names no Boolean gives
    // none). The saved plan holds the build's (`PlanOperation.available`).
    const type = planned.binding!.type;
    const was = planned.available;
    const is =
      typeof live.available === "string" && booleanPathProblem(liveModel, type, live.available)
        ? undefined
        : live.available;
    if (was !== is) {
      if (typeof was === "string" && live.available === was) {
        return `availability ${was}: ${booleanPathProblem(liveModel, type, was)}`;
      }
      return `availability ${show(was)} → ${show(live.available)}`;
    }
  }
  return undefined;
}

/** Why the live plan does not select an operation the live model has. */
function unselected(live: PlannedModel, op: OperationModel, label: string): string {
  const skipped = live.plan.skipped.find(
    (item) => item.kind === "operation" && item.what === "operation" && item.where === label,
  );
  if (skipped) return skipped.why;
  if (op.available === false) return "the service marks it never available";
  if (op.draft) return "it is a draft lifecycle operation";
  return "the live selection leaves it out";
}

/**
 * The verdict of every operation the build selected (`saved.plan.operations`) against the live
 * metadata, by its `<Name>Params` type. Both plans are planned with the same options (the build
 * record's), the models are the ones they were planned from. Rules by shape: see
 * {@link ODataOperationVerdict}.
 */
export function operationVerdicts(
  saved: PlannedModel,
  live: PlannedModel,
): Record<string, ODataOperationVerdict> {
  const { version } = saved.model;
  const verdicts: Record<string, ODataOperationVerdict> = {};
  for (const planned of saved.plan.operations) {
    const label = operationLabel(planned.operation, planned.binding, version);
    const verdict = (kind: ODataOperationVerdict["verdict"], reason?: string) => {
      verdicts[planned.type] = {
        verdict: kind,
        operation: planned,
        label,
        ...(reason === undefined ? {} : { reason }),
      };
    };
    const named = live.model.operations.filter(
      (op) => operationName(op, live.model.version) === planned.operation,
    );
    const same = named.filter((op) => sameBinding(bindingOf(op), planned.binding));
    if (named.length === 0) {
      verdict("gone", "the service no longer has it");
      continue;
    }
    if (same.length === 0) {
      const now = [...new Set(named.map((op) => bindingText(bindingOf(op))))].join(", ");
      verdict("gone", `its binding changed: ${bindingText(planned.binding)} → ${now}`);
      continue;
    }
    if (same.length > 1) {
      verdict("incompatible", `it has ${same.length} overloads bound alike`);
      continue;
    }
    const [current] = same;
    const before = operationOf(saved.model, planned);
    const problem = before ? incompatibility(before, current!, planned, live.model) : undefined;
    if (problem) {
      verdict("incompatible", problem);
      continue;
    }
    const selected = live.plan.operations.find(
      (op) => op.operation === planned.operation && sameBinding(op.binding, planned.binding),
    );
    if (!selected) {
      verdict("incompatible", unselected(live, current!, label));
      continue;
    }
    // The live plan names the forms in model order: a new operation ahead of this one takes its
    // `<Name>Params`, and the compiled class is rebuilt as that operation's form.
    if (selected.type !== planned.type) {
      const holder = live.plan.operations.find((op) => op.type === planned.type);
      const now = holder
        ? `the form of ${operationLabel(holder.operation, holder.binding, version)}`
        : "no operation's form";
      verdict(
        "incompatible",
        `its type ${planned.type} is now ${now}; its form is ${selected.type}`,
      );
      continue;
    }
    verdict("compatible");
  }
  return verdicts;
}

/**
 * The operations part of the drift: operations only the live service selects (`added`), those
 * gone (`removed`), and those incompatible with their reason (`ReleaseOrder: parameter Note
 * Edm.String → Edm.Int32`).
 */
export function operationsDrift(
  verdicts: Record<string, ODataOperationVerdict>,
  saved: ServicePlan,
  live: ServicePlan,
): { added: string[]; removed: string[]; incompatible: string[] } {
  const known = (op: PlanOperation) =>
    saved.operations.some(
      (before) => before.operation === op.operation && sameBinding(before.binding, op.binding),
    );
  const all = Object.values(verdicts);
  return {
    added: live.operations
      .filter((op) => !known(op))
      .map((op) => operationLabel(op.operation, op.binding, live.version)),
    removed: all.filter((v) => v.verdict === "gone").map((v) => v.label),
    incompatible: all
      .filter((v) => v.verdict === "incompatible")
      .map((v) => `${v.label}: ${v.reason}`),
  };
}
