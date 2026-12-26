import {
  invalidateCompiledValidators,
  isAnnotatedType,
  type TAtscriptAnnotatedType,
} from "@atscript/typescript/utils";

import type { ServiceModel, ServiceModelBuild } from "../edm/model";
import { buildTypes, type BuiltTypes } from "../emit/build-types";
import { planService } from "../emit/plan";
import type { ServicePlan } from "../emit/types";
import { selectionIn } from "../operations/select";
import { goneTables } from "./drift";
import {
  copyEntries,
  overlayEntries,
  realias,
  replayOverlay,
  type DroppedEntry,
  type OverlayEntry,
} from "./overlay";
import type { RebaseState } from "./rebase";

type Node = TAtscriptAnnotatedType;

/** A generated module and what it was generated from. */
export interface GeneratedModule {
  /** The name of the service, for messages. */
  name: string;
  /** The saved model. */
  model: ServiceModel;
  build: ServiceModelBuild;
  /** The generated `.as` module: its classes are rebuilt in place. */
  module: Record<string, unknown>;
  /** The app's `annotate X as Y` copies (`ODataSourceOptions.copies`). */
  copies: readonly TAtscriptAnnotatedType[];
}

/** A generated module rebuilt from a live model. */
export interface Rebuilt {
  /** The live model, and the saved one. */
  model: ServiceModel;
  saved: ServiceModel;
  types: BuiltTypes;
  /** The plans of both models. */
  plan: ServicePlan;
  savedPlan: ServicePlan;
  /** The app's `annotate` changes that could not be carried over. */
  dropped: string[];
  /** What the app's own views are rebased with. */
  views: RebaseState;
}

/** The type references (functions) inside an annotation value. */
function referencesIn(
  value: unknown,
  out: TAtscriptAnnotatedType[] = [],
): TAtscriptAnnotatedType[] {
  if (typeof value === "function") {
    const type = (value as () => unknown)();
    if (isAnnotatedType(type)) out.push(type);
  } else if (Array.isArray(value)) {
    for (const item of value) referencesIn(item, out);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) referencesIn(item, out);
  }
  return out;
}

const droppedText = (entries: DroppedEntry[]): string[] =>
  entries.map(({ path, keys }) => `${path} (${keys.join(", ")})`);

/** The slow path over the generated module: overlay, rebuild in place, replay. */
export function rebuild(model: ServiceModel, generated: GeneratedModule): Rebuilt {
  const { name, model: saved, build, module, copies } = generated;
  const savedPlan = planService(saved, selectionIn(saved, build));
  const baseline = buildTypes(savedPlan);
  const names = [...savedPlan.aliases, ...savedPlan.interfaces]
    .map((declaration) => declaration.name)
    .filter((declaration) => isAnnotatedType(module[declaration]));
  const entries = new Map<string, OverlayEntry[]>();
  for (const declaration of names) {
    const found = overlayEntries(
      declaration,
      module[declaration] as TAtscriptAnnotatedType,
      baseline[declaration]!,
      savedPlan,
      module,
    );
    if (found.length > 0) entries.set(declaration, found);
  }
  const copied = copies.map((copy) => {
    const target = copy.ref?.type();
    const of = names.find((declaration) => module[declaration] === target);
    if (!of || copy.ref?.field) {
      throw new Error(
        `OData service "${name}": "${copy.id ?? "a copy"}" in \`copies\` is no \`annotate … as\` copy of a declaration of its generated module`,
      );
    }
    return { copy, of, entries: copyEntries(copy, target!) };
  });

  // What an owned view of a declaration took at import: its properties, before the rebuild.
  const before = new Map<Node, ReadonlyMap<string, Node>>();
  for (const { name: declaration } of savedPlan.interfaces) {
    const type = module[declaration];
    if (isAnnotatedType(type) && type.type.kind === "object") {
      before.set(type, new Map(type.type.props));
    }
  }
  const livePlan = planService(model, selectionIn(model, build));
  const gone = goneTables(savedPlan, livePlan);
  // A table the live service no longer has keeps its class as compiled. Its entity type may still
  // be there, without a set: what lives and refers to that gets a declaration of its own.
  const into = Object.fromEntries(Object.entries(module).filter(([name]) => !gone.has(name)));
  const types = buildTypes(livePlan, { into });
  const live = new Set(Object.keys(types).filter((name) => !gone.has(name)));
  const known = new Set(names);
  const keep = (value: unknown) =>
    referencesIn(value).every((type) => !known.has(type.id ?? "") || live.has(type.id!));
  const dropped: DroppedEntry[] = [];
  for (const [declaration, found] of entries) {
    if (live.has(declaration))
      dropped.push(...replayOverlay(declaration, types[declaration]!, found, keep));
  }
  for (const { copy, of, entries: own } of copied) {
    if (live.has(of)) dropped.push(...realias(copy.id ?? of, copy, types[of]!, own, keep));
  }
  invalidateCompiledValidators();
  return {
    model,
    saved,
    types,
    plan: livePlan,
    savedPlan,
    dropped: droppedText(dropped),
    views: { compiled: before, keep, rebased: new WeakMap() },
  };
}
