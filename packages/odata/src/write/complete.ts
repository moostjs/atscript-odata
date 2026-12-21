import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";

import { isStoredField } from "../declared";

type Row = Record<string, unknown>;
type Node = TAtscriptAnnotatedType;
type Members = ReadonlyMap<string, Node>;

const has = (node: Node, key: string): boolean =>
  (node.metadata as ReadonlyMap<string, unknown>).has(key);

const merges = (node: Node): boolean =>
  (node.metadata as ReadonlyMap<string, unknown>).get("db.patch.strategy") === "merge";

/** The members of a complex value's type; `undefined` for any other type. */
function membersOf(node: Node | undefined): Members | undefined {
  return node?.type.kind === "object" ? (node.type.props as Members) : undefined;
}

/** A plain object, as a payload holds a complex value: not an array, a date or another class. */
function isPlainObject(value: unknown): value is Row {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Whether the member is `@db.writeOnly` or holds one that is: nobody reads it back to send it. */
function holdsWriteOnly(node: Node, seen: ReadonlySet<Members> = new Set()): boolean {
  if (has(node, "db.writeOnly")) return true;
  const members = membersOf(node);
  if (!members || seen.has(members)) return false;
  const within = new Set(seen).add(members);
  return [...members.values()].some(
    (member) => isStoredField(member) && holdsWriteOnly(member, within),
  );
}

/**
 * A member's value as a merging write sends it; `undefined` to leave the member out (a merged value
 * that sets nothing).
 *
 * @param sealed the member is inside a `@db.writeOnly` one
 */
function memberValue(value: unknown, node: Node | undefined, sealed: boolean): unknown {
  const members = membersOf(node);
  if (!node || !members || !isPlainObject(value)) return value;
  const merge = merges(node);
  const writeOnly = sealed || has(node, "db.writeOnly");
  const sent: Row = {};
  for (const [name, member] of Object.entries(value)) {
    const next = memberValue(member, members.get(name), writeOnly);
    if (next !== undefined) sent[name] = next;
  }
  if (merge) return Object.keys(sent).length > 0 ? sent : undefined;
  if (writeOnly) return sent;
  for (const [name, member] of members) {
    const given = Object.hasOwn(value, name) && value[name] !== undefined;
    if (given || !member.optional || !isStoredField(member)) continue;
    if (!holdsWriteOnly(member)) sent[name] = null;
  }
  return sent;
}

/**
 * The payload of a partial update (`PATCH`, `MERGE`) for a patch in Atscript DB's terms. OData
 * merges a complex value sent in one into the stored value, while Atscript DB replaces it unless
 * its type says otherwise, so what a complex value leaves out has to be said:
 *
 * - an optional member it leaves out (or gives as `undefined`) is sent as `null`, at every level;
 * - a `@db.writeOnly` member it leaves out stays out, and so does one inside or around a
 *   `@db.writeOnly` member: the caller never read it, so it cannot send it back. The service keeps
 *   it; an explicit `null` clears it;
 * - under `@db.patch.strategy "merge"` every member it leaves out stays out, and a value that sets
 *   nothing is no part of the payload.
 *
 * A member at the top level is sent as given, a collection as a whole, its items untouched. A dot
 * path (`Address.City`, as Atscript DB's table layer hands over a merged value) is written into its
 * complex value. The patch is not changed.
 *
 * @param type the Atscript type of the entity set
 */
export function completePatch(patch: Row, type: Node): Row {
  const payload: Row = {};
  const paths: [string[], unknown][] = [];
  for (const [name, value] of Object.entries(patch)) {
    if (name.includes(".")) paths.push([name.split("."), value]);
    else {
      const sent = memberValue(value, membersOf(type)?.get(name), false);
      if (sent !== undefined) payload[name] = sent;
    }
  }
  for (const [segments, value] of paths) {
    let target = payload;
    let node: Node | undefined = type;
    let sealed = false;
    const last = segments.pop()!;
    for (const segment of segments) {
      const next = target[segment];
      target = target[segment] = isPlainObject(next) ? { ...next } : {};
      node = membersOf(node)?.get(segment);
      sealed ||= node !== undefined && has(node, "db.writeOnly");
    }
    const sent = memberValue(value, membersOf(node)?.get(last), sealed);
    if (sent !== undefined) target[last] = sent;
  }
  return payload;
}
