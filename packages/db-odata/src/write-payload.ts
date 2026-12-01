import { isPlainObject } from "@atscript/db";

type Row = Record<string, unknown>;

/** The members of a structured value at a path (`Address`, `Address.Geo`), by name. */
export type MembersOf = (path: string) => readonly string[] | undefined;

/**
 * A value that replaces a complex value as a whole, with every member it leaves out set to
 * `null`: OData merges a complex value sent with `PATCH` / `MERGE` into the stored one, so an
 * omitted member would otherwise keep its stored value.
 */
function wholeValue(value: Row, path: string, membersOf: MembersOf): Row {
  const whole: Row = {};
  for (const [name, member] of Object.entries(value)) {
    whole[name] = isPlainObject(member) ? wholeValue(member, `${path}.${name}`, membersOf) : member;
  }
  for (const name of membersOf(path) ?? []) {
    if (!Object.hasOwn(whole, name)) whole[name] = null;
  }
  return whole;
}

/**
 * The payload of an OData partial update (`PATCH` on v4, `MERGE` on v2) for a patch as the table
 * layer hands it to `updateOne`:
 *
 * - a top-level member is set as it is; a complex value (an object) replaces the stored one,
 *   which is what the table layer means by it (`@db.patch.strategy "replace"`, the default), so
 *   the members it leaves out are sent as `null`
 * - a dot path (`Address.City`, from a `@db.patch.strategy "merge"` object) is written into its
 *   complex value, whose other members the service keeps: OData merges complex values in a
 *   partial update
 * - an array is a collection, which OData replaces as a whole
 */
export function patchPayload(data: Row, membersOf: MembersOf): Row {
  const payload: Row = {};
  const paths: [string[], unknown][] = [];
  for (const [name, value] of Object.entries(data)) {
    if (name.includes(".")) paths.push([name.split("."), value]);
    else payload[name] = isPlainObject(value) ? wholeValue(value, name, membersOf) : value;
  }
  for (const [segments, value] of paths) {
    let target = payload;
    for (const segment of segments.slice(0, -1)) {
      const next = target[segment];
      target = isPlainObject(next) ? next : (target[segment] = {});
    }
    target[segments.at(-1)!] = isPlainObject(value)
      ? wholeValue(value, segments.join("."), membersOf)
      : value;
  }
  return payload;
}
