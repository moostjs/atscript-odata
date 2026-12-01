// A view type as the compiler builds one, for the view specs of odata-client, db-odata and
// moost-odata (each imports this file by its relative path).
import { defineAnnotatedType, type TAtscriptAnnotatedType } from "@atscript/typescript/utils";

type Node = TAtscriptAnnotatedType;

export type ViewHandle = ReturnType<typeof defineAnnotatedType>;

export interface ViewOptions {
  /** The `@db.view` name. Default: the id. */
  name?: string;
  /** The entry's fields the view takes (a projection). Default: every one (an `extends`). */
  fields?: string[];
  /** `@db.view.writable`. */
  writable?: boolean;
  /** An optional number field per entry, `@db.compute.host` with those inputs. */
  hosts?: Record<string, string[]>;
  /** Annotations of the view's own (`@db.view.joins`, `@db.space`, …). */
  annotate?: (handle: ViewHandle) => void;
  /** Fields after the host fields. */
  extra?: (handle: ViewHandle) => void;
}

/** The properties of an interface type. */
export const propsOf = (type: Node) => (type.type as { props: Map<string, Node> }).props;

/**
 * A view of `entry` as the compiler builds `interface <id> extends <Entry> { … }` under
 * `@db.view name` and `@db.view.for <Entry>`: the entry's own nodes, then the host fields, then
 * `extra`.
 */
export function viewOf(entry: Node, id: string, options: ViewOptions = {}): Node {
  const handle = defineAnnotatedType("object")
    .annotate("db.view" as never, (options.name ?? id) as never)
    .annotate("db.view.for" as never, (() => entry) as never);
  if (options.writable) handle.annotate("db.view.writable" as never, true as never);
  options.annotate?.(handle);
  for (const [field, node] of propsOf(entry)) {
    if (!options.fields || options.fields.includes(field)) handle.prop(field, node);
  }
  for (const [field, inputs] of Object.entries(options.hosts ?? {})) {
    const host = defineAnnotatedType().designType("number").tags("number");
    for (const input of inputs) host.annotate("db.compute.host" as never, input as never, true);
    handle.prop(field, host.optional().$type);
  }
  options.extra?.(handle);
  return handle.id(id).$type;
}
