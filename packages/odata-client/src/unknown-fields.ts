import { buildDbValidator, type ValidatorMode } from "@atscript/db/validator";
import type { ClientValidator, MetaResponse } from "@atscript/db-client";
import { copied } from "@atscript/odata";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";

type Node = TAtscriptAnnotatedType;

/** A valid payload of a write (a row or an array of rows) without the unknown fields its type drops. */
export type UnknownFields = (data: unknown, mode: ValidatorMode) => unknown;

/** Whether the type, a nested or a related one says `@expect.unknownProps 'strip'`. */
function drops(node: Node, seen = new Set<unknown>()): boolean {
  if ((node.metadata as ReadonlyMap<string, unknown>).get("expect.unknownProps") === "strip") {
    return true;
  }
  const def = node.type;
  if (seen.has(def)) return false;
  seen.add(def);
  if (def.kind === "object") return [...def.props.values()].some((prop) => drops(prop, seen));
  if (def.kind === "array") return drops(def.of, seen);
  return "items" in def && def.items.some((item) => drops(item, seen));
}

/**
 * What drops the unknown fields of an object with `@expect.unknownProps 'strip'`; `undefined` for a
 * type that drops none. db-client's validator only checks a payload and leaves them to its server.
 * There is none behind this client, and a service refuses a field it does not know: so what a Moost
 * server drops them with (atscript-db's validator) runs here, over a copy of the payload that
 * `checked` has passed, with the type and the context `checked` has.
 */
export function unknownFields(
  type: Node,
  checked: ClientValidator,
  meta: MetaResponse,
): UnknownFields | undefined {
  if (!drops(type)) return undefined;
  const { flatMap, navFields } = checked;
  const served = flatMap.get("")!;
  // The fields a replace may leave out.
  const kept = new Set(Object.keys(meta.fields).filter((path) => meta.fields[path]!.readOnly));
  return (data, mode) => {
    const validator = buildDbValidator(served, mode);
    const context = { mode, flatMap, navFields, ...(mode === "replace" ? { kept } : {}) };
    const sent = copied(data);
    for (const row of Array.isArray(sent) ? sent : [sent]) validator.validate(row, false, context);
    return sent;
  };
}
