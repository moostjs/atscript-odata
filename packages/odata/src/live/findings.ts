import {
  operationsDrift,
  operationVerdicts,
  type ODataOperationVerdict,
} from "../operations/verdict";
import { driftOf, noDrift, type ODataDrift } from "./drift";
import type { Rebuilt } from "./rebuild";

/** What a source asks to be told about the live service. */
export interface FindingsWanted {
  /** The drift report (`ODataSourceOptions.onDrift`). */
  drift: boolean;
  /** The operation verdicts (`ODataSourceOptions.verdicts`). */
  verdicts: boolean;
  /** The value-help documents that could not be read (`ODataDrift.unreadable`). */
  unreadable: string[];
}

/** What the live service changed against the build: see the same members of `ODataConnection`. */
export interface Findings {
  drift?: ODataDrift;
  refusals?: Record<string, ODataOperationVerdict>;
}

/** Computed once per rebuilt module, for every source over it. */
const verdictsOf = new WeakMap<Rebuilt, Record<string, ODataOperationVerdict>>();
const driftsOf = new WeakMap<Rebuilt, ODataDrift>();

function once<K extends object, V>(known: WeakMap<K, V>, key: K, compute: () => V): V {
  let value = known.get(key);
  if (value === undefined) known.set(key, (value = compute()));
  return value;
}

/** The findings over a module: `rebuilt` on the slow path, none on the fast one. */
export function findingsOf(rebuilt: Rebuilt | undefined, wanted: FindingsWanted): Findings {
  const findings: Findings = {};
  if (rebuilt) {
    const { model, saved, plan, savedPlan, dropped } = rebuilt;
    const before = { plan: savedPlan, model: saved };
    const after = { plan, model };
    const verdicts = wanted.verdicts
      ? once(verdictsOf, rebuilt, () => operationVerdicts(before, after))
      : undefined;
    if (verdicts) {
      findings.refusals = Object.fromEntries(
        Object.entries(verdicts).filter(([, v]) => v.verdict !== "compatible"),
      );
    }
    if (wanted.drift) {
      findings.drift = {
        ...once(driftsOf, rebuilt, () => driftOf(before, after, dropped)),
        ...(verdicts ? { operations: operationsDrift(verdicts, savedPlan, plan) } : {}),
      };
    }
  }
  if (wanted.drift && wanted.unreadable.length > 0) {
    findings.drift = { ...(findings.drift ?? noDrift()), unreadable: wanted.unreadable };
  }
  return findings;
}
