import { $alias, $blk, type TAtscriptAnnotatedType } from "@atscript/typescript/utils";

import { appendsTo } from "../emit/annotations";
import type { PlanInterface, ServicePlan } from "../emit/types";

/**
 * One step of an overlay path, with the kind atscript's block runtime takes (`$blk`): `0` a node
 * of the declaration's own, `1` a property it inherits (the derived interface gets a node of its
 * own over it), `2` a step below a reference (into another declaration's def, copied first).
 */
type OverlayStep = [step: string, kind: 0 | 1 | 2];

/**
 * What an app's `annotate` blocks changed at one annotation of one node: its value (a list too,
 * which a block writes whole), or the elements of one that is added to the generated ones.
 */
type OverlayAnnotation =
  | { key: string; value: unknown }
  | { key: string; reset: true }
  | { key: string; added: unknown[]; removed: unknown[] };

/** The changes at one node, by its path from the declaration. */
export interface OverlayEntry {
  steps: OverlayStep[];
  annotations: OverlayAnnotation[];
}

type Node = TAtscriptAnnotatedType;

/** Keys a host writes itself: never part of an overlay. */
const HOST_KEYS: ReadonlySet<string> = new Set(["db.http.path"]);

/** Deep equality of annotation values; a type reference (a function) by the type's `id`. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "function" && typeof b === "function") {
    return (a as () => Node | undefined)()?.id === (b as () => Node | undefined)()?.id;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => sameValue(item, b[i]))
    );
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => sameValue((a as never)[key], (b as never)[key]))
    );
  }
  return false;
}

const asList = (value: unknown): unknown[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

/** The node a reference node reads through: its target, or the property a chain names. */
function referenced(node: Node): Node | undefined {
  if (!node.ref) return undefined;
  let target: Node | undefined = node.ref.type();
  for (const step of node.ref.field ? node.ref.field.split(".") : []) {
    target = target?.type.kind === "object" ? target.type.props.get(step) : undefined;
  }
  return target;
}

/** The annotations of `c` that differ from those of `b`. */
function annotationsOf(c: Node, b: Node, reference: boolean): OverlayAnnotation[] {
  // At a reference node, what both only read through from their targets is the targets' own.
  const cTarget = reference ? referenced(c) : undefined;
  const bTarget = reference ? referenced(b) : undefined;
  const out: OverlayAnnotation[] = [];
  const keys = new Set<string>([
    ...(c.metadata.keys() as Iterable<string>),
    ...(b.metadata.keys() as Iterable<string>),
  ]);
  for (const key of keys) {
    if (HOST_KEYS.has(key)) continue;
    const cv: unknown = c.metadata.get(key);
    const bv: unknown = b.metadata.get(key);
    if (sameValue(cv, bv)) continue;
    if (
      cTarget &&
      bTarget &&
      sameValue(cv, cTarget.metadata.get(key)) &&
      sameValue(bv, bTarget.metadata.get(key))
    ) {
      continue;
    }
    if (appendsTo(key)) {
      const cl = asList(cv);
      const bl = asList(bv);
      out.push({
        key,
        added: cl.filter((x) => !bl.some((y) => sameValue(x, y))),
        removed: bl.filter((y) => !cl.some((x) => sameValue(x, y))),
      });
    } else if (cv === undefined) {
      out.push({ key, reset: true });
    } else {
      out.push({ key, value: cv });
    }
  }
  return out;
}

/** The interface of the plan that declares `prop` for `iface`: itself or a base. */
function declaring(
  plan: ServicePlan,
  iface: PlanInterface,
  prop: string,
): PlanInterface | undefined {
  let current: PlanInterface | undefined = iface;
  while (current && !current.props.some((p) => p.name === prop)) {
    const base: string | undefined = current.extends;
    current = base === undefined ? undefined : plan.interfaces.find((i) => i.name === base);
  }
  return current;
}

/**
 * What the app's `annotate` blocks changed in one generated declaration: the compiled class `c`
 * (after the blocks ran) against `b`, the same declaration as the generator emitted it
 * (`buildTypes` of `plan`). Walks the root, its properties and array elements:
 *
 * - an inherited property only where `c` has a node of its own (atscript's shell for a block on
 *   the derived interface); else it is the base's, walked there;
 * - below a reference only the nodes of its own (a path annotate, `annotate Order { a.b }`);
 *   else the referenced declaration is walked at its own root.
 */
export function overlayEntries(
  name: string,
  c: Node,
  b: Node,
  plan: ServicePlan,
  compiled: Record<string, unknown>,
): OverlayEntry[] {
  const iface = plan.interfaces.find((i) => i.name === name);
  const own = new Set(iface?.props.map((p) => p.name) ?? []);
  const out: OverlayEntry[] = [];
  const visit = (cn: Node, bn: Node, steps: OverlayStep[], below: boolean): void => {
    const annotations = annotationsOf(cn, bn, steps.length > 0);
    if (annotations.length > 0) out.push({ steps, annotations });
    let under = below;
    if (steps.length > 0 && cn.ref) {
      // A reference whose def is its target's: the target is walked at its own root.
      if (referenced(cn)?.type === cn.type) return;
      under = true;
    }
    const def = cn.type;
    if (def.kind === "object") {
      const target = under ? referenced(cn) : undefined;
      for (const [prop, cp] of def.props) {
        const bp = bn.type.kind === "object" ? bn.type.props.get(prop) : undefined;
        if (!bp) continue;
        let kind: 0 | 1 | 2 = under ? 2 : 0;
        if (steps.length === 0 && !own.has(prop)) {
          const base = iface && declaring(plan, iface, prop);
          const shared = base && (compiled[base.name] as Node | undefined)?.type;
          if (shared && shared.kind === "object" && shared.props.get(prop) === cp) continue;
          kind = 1;
        }
        if (target?.type.kind === "object" && target.type.props.get(prop) === cp) continue;
        visit(cp, bp, [...steps, [prop, kind]], under);
      }
    } else if (def.kind === "array" && bn.type.kind === "array") {
      visit(def.of, bn.type.of, [...steps, ["[]", under ? 2 : 0]], under);
    }
  };
  visit(c, b, [], false);
  return out;
}

/**
 * What an `annotate X as Y` copy `copy` sets of its own over `target` (X, the compiled class):
 * its type-level entries and the properties it gave nodes of their own. With `at`, `copy` is an
 * `annotate` block's node over the node `target` at that path (an owned view's inherited
 * property): its entries, at that path.
 */
export function copyEntries(copy: Node, target: Node, at: OverlayStep[] = []): OverlayEntry[] {
  const out: OverlayEntry[] = [];
  const visit = (cn: Node, tn: Node, steps: OverlayStep[]): void => {
    const annotations = annotationsOf(cn, tn, false);
    if (annotations.length > 0) out.push({ steps, annotations });
    if (cn.type === tn.type || cn.type.kind !== "object" || tn.type.kind !== "object") return;
    for (const [prop, cp] of cn.type.props) {
      const tp = tn.type.props.get(prop);
      if (tp && cp !== tp) visit(cp, tp, [...steps, [prop, 2]]);
    }
  };
  visit(copy, target, at);
  return out;
}

/** The node at `steps` below `root`, `undefined` when the path does not exist. */
function nodeAt(root: Node, steps: readonly OverlayStep[]): Node | undefined {
  let node: Node | undefined = root;
  for (const [step] of steps) {
    if (!node) return undefined;
    const def: Node["type"] = node.type;
    node =
      step === "[]"
        ? def.kind === "array"
          ? def.of
          : undefined
        : def.kind === "object"
          ? def.props.get(step)
          : undefined;
  }
  return node;
}

/** What {@link replayOverlay} left out: the path, and the annotation keys of the entry. */
export interface DroppedEntry {
  path: string;
  keys: string[];
}

/** `Order.shipTo.city` for the entry's steps below `Order`. */
function entryPath(name: string, steps: readonly OverlayStep[]): string {
  return [name, ...steps.map(([step]) => step)].join(".");
}

/** A block entry of atscript's runtime: the annotations, then the path. */
type BlockEntry = [annotations: unknown[][], path: OverlayStep[]];

/**
 * Writes the entries on `type` as one block of atscript's own runtime (`$blk`), so shells,
 * appends and resets behave as for a compiled block. A list is written after a reset where it
 * takes the place of the type's own, or loses elements of it (the type's own without them, then
 * the added ones). An entry whose path `type` lacks, or whose value refers to a type `keep`
 * refuses, is left out and returned.
 */
export function replayOverlay(
  name: string,
  type: Node,
  entries: readonly OverlayEntry[],
  keep: (value: unknown) => boolean,
): DroppedEntry[] {
  const dropped: DroppedEntry[] = [];
  const block: BlockEntry[] = [];
  for (const { steps, annotations } of entries) {
    const node = nodeAt(type, steps);
    if (!node) {
      dropped.push({ path: entryPath(name, steps), keys: annotations.map((a) => a.key) });
      continue;
    }
    const usable = annotations.filter(
      (a) => "reset" in a || keep("value" in a ? a.value : a.added),
    );
    if (usable.length < annotations.length) {
      const keys = annotations.filter((a) => !usable.includes(a)).map((a) => a.key);
      dropped.push({ path: entryPath(name, steps), keys });
    }
    const written: unknown[][] = [];
    for (const annotation of usable) {
      if ("reset" in annotation) {
        written.push(["annotate.reset", annotation.key, 1]);
      } else if ("value" in annotation) {
        // The value read of an `append` annotation of the app's holds the inherited elements too.
        if (Array.isArray(annotation.value)) written.push(["annotate.reset", annotation.key, 1]);
        written.push([annotation.key, annotation.value]);
      } else if (annotation.removed.length > 0) {
        const own = asList(node.metadata.get(annotation.key)).filter(
          (x) => !annotation.removed.some((y) => sameValue(x, y)),
        );
        written.push(["annotate.reset", annotation.key, 1]);
        for (const value of [...own, ...annotation.added]) written.push([annotation.key, value, 1]);
      } else {
        for (const value of annotation.added) written.push([annotation.key, value, 1]);
      }
    }
    if (written.length > 0) block.push([written, steps]);
  }
  if (block.length > 0) {
    ($blk as unknown as (r: [number, string], i: number, t: unknown, e: BlockEntry[]) => void)(
      [0, "@atscript/odata:overlay"],
      0,
      type,
      block,
    );
  }
  return dropped;
}

/**
 * Makes an `annotate X as Y` copy a copy of `target` again (after `target` was rebuilt) and writes
 * its own entries on it by the rules of {@link replayOverlay}. What a host wrote on the copy itself
 * (a `db.http.path` of its own) stays.
 */
export function realias(
  name: string,
  copy: Node,
  target: Node,
  entries: readonly OverlayEntry[],
  keep: (value: unknown) => boolean,
): DroppedEntry[] {
  // What a host wrote on the copy itself (its own `db.http.path`), which no overlay carries.
  const hosted = [...HOST_KEYS]
    .map((key) => [key, copy.metadata.get(key as never)] as const)
    .filter(
      ([key, value]) => value !== undefined && !sameValue(value, target.metadata.get(key as never)),
    );
  (copy as { metadata: unknown }).metadata = new Map();
  $alias(copy, target);
  for (const [key, value] of hosted) (copy.metadata as Map<string, unknown>).set(key, value);
  return replayOverlay(name, copy, entries, keep);
}
