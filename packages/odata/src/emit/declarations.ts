import type { ServiceModel, ServiceModelDeclarations } from "../edm/model";
import { localNameOf } from "../edm/names";
import { operationLabel } from "../edm/operations";
import { toIdentifier } from "./names";
import type { ServicePlan } from "./types";

/**
 * What the plan of a full model decided that a model pruned by it no longer tells
 * ({@link ServiceModel.declarations}): `undefined` when the pruned model tells it all.
 *
 * @param pruned the pruned model, or that of the value-help service `valueHelpService`
 */
export function declarationsOf(
  plan: ServicePlan,
  pruned: ServiceModel,
  valueHelpService?: string,
): ServiceModelDeclarations | undefined {
  const names: Record<string, string> = {};
  const shared: string[] = [];
  const setsOf = (type: string) =>
    Object.values(pruned.entitySets).filter((set) => set.entityType === type).length;
  const labels = new Map(
    plan.operations.map((op) => [op.type, operationLabel(op.operation, op.binding, plan.version)]),
  );
  for (const { name, source } of [...plan.aliases, ...plan.interfaces]) {
    if (source.valueHelpService !== valueHelpService) continue;
    if (source.kind === "operation") {
      // `<Name>Params`, with a number behind it when another declaration had the name.
      if (!name.endsWith("Params")) names[labels.get(name)!] = name;
      continue;
    }
    if (source.kind === "entitySet") {
      const type = pruned.entitySets[source.name]!.entityType;
      if (setsOf(type) === 1) shared.push(type);
    }
    if (name !== toIdentifier(localNameOf(source.name))) names[source.name] = name;
  }
  if (Object.keys(names).length === 0 && shared.length === 0) return undefined;
  return {
    ...(Object.keys(names).length > 0 ? { names } : {}),
    ...(shared.length > 0 ? { shared } : {}),
  };
}
