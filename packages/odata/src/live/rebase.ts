import {
  invalidateCompiledValidators,
  isSameProp,
  type AtscriptRef,
  type TAtscriptAnnotatedType,
} from "@atscript/typescript/utils";

import { copyEntries, realias, replayOverlay, type OverlayEntry } from "./overlay";

type Node = TAtscriptAnnotatedType;

/** What the views of a rebuilt module are rebased with. */
export interface RebaseState {
  /** The compiled properties of each generated interface, before the rebuild. */
  compiled: ReadonlyMap<Node, ReadonlyMap<string, Node>>;
  /** Whether an annotation value refers only to declarations the live service has. */
  keep: (value: unknown) => boolean;
  /**
   * The views seen, each with its properties as compiled (what its copies are judged against);
   * `undefined` for one left as it was.
   */
  rebased: WeakMap<Node, ReadonlyMap<string, Node> | undefined>;
}

/**
 * The view an `annotate … as` copy (or an alias) of a view is a copy of (`ref.field === ""`, as
 * Atscript DB reads a copy's fields); `undefined` for any other type.
 */
function copiedView(type: Node): Node | undefined {
  const source = type.ref?.field === "" ? type.ref.type() : undefined;
  return source?.metadata.has("db.view.for" as never) ? source : undefined;
}

/** `ODataConnection.rebase` over a rebuilt module. */
export function rebase(state: RebaseState, view: Node): void {
  const { compiled, rebased } = state;
  if (rebased.has(view)) return;
  const source = copiedView(view);
  if (source) return rebaseCopy(state, view, source);
  rebased.set(view, undefined);
  // `@db.view.for` as the compiler stores a type reference (atscript-db's `viewEntryType`).
  const ref = view.metadata.get("db.view.for" as never) as AtscriptRef | undefined;
  const target = ref && (typeof ref === "function" ? ref : ref.type)();
  const before = target && compiled.get(target);
  if (!before || view.type.kind !== "object" || target.type.kind !== "object") return;
  const { props } = view.type;
  rebased.set(view, new Map(props));
  const own: [string, Node][] = [];
  const changes: OverlayEntry[] = [];
  for (const [name, node] of props) {
    const old = before.get(name);
    if (!old || !isSameProp(old, node)) own.push([name, node]);
    // An `annotate` block's node over the inherited one: its changes, for the live one.
    else if (node !== old) changes.push(...copyEntries(node, old, [[name, 1]]));
  }
  props.clear();
  for (const [name, node] of target.type.props) props.set(name, node);
  for (const [name, node] of own) props.set(name, node);
  replayOverlay(view.id ?? "view", view, changes, state.keep);
  invalidateCompiledValidators();
}

/**
 * A copy of a view follows its view: once the view is rebased, the copy is made a copy of it
 * again (as `copies` does for a copy of a generated declaration), with the annotations it adds to
 * the view as compiled. A copy that adds none to properties shares its view's and follows it
 * already.
 */
function rebaseCopy(state: RebaseState, copy: Node, view: Node): void {
  rebase(state, view);
  const before = state.rebased.get(view);
  if (!before || copy.type === view.type || copy.type.kind !== "object") {
    state.rebased.set(copy, before);
    return;
  }
  state.rebased.set(copy, new Map(copy.type.props));
  const compiledView = { metadata: view.metadata, type: { ...view.type, props: before } } as Node;
  realias(copy.id ?? "copy", copy, view, copyEntries(copy, compiledView), state.keep);
  invalidateCompiledValidators();
}
