import type { EnumTypeModel } from "../edm/model";

const INTEGER = /^-?\d+$/;

function memberValue(enumType: EnumTypeModel, index: number): bigint {
  return BigInt(enumType.members[index]!.value ?? index);
}

/** Member name(s) for a numeric enum value; a flags value becomes a comma-separated list. */
function namesOfNumber(numeric: bigint, enumType: EnumTypeModel): string | undefined {
  const exact = enumType.members.findIndex((_, index) => memberValue(enumType, index) === numeric);
  if (exact >= 0) return enumType.members[exact]!.name;
  if (!enumType.isFlags || numeric <= 0n) return undefined;
  const names: string[] = [];
  let rest = numeric;
  enumType.members.forEach((member, index) => {
    const bits = memberValue(enumType, index);
    if (bits > 0n && (numeric & bits) === bits && (rest & bits) !== 0n) {
      names.push(member.name);
      rest &= ~bits;
    }
  });
  return rest === 0n ? names.join(",") : undefined;
}

export type EnumText =
  | { kind: "names"; text: string }
  /** A number no member (or member combination) stands for. */
  | { kind: "number"; text: string }
  | undefined;

/**
 * Normalizes an enum value given as a member name, a comma-separated list or an array of names
 * (flags), or a number (also as a digit string). `undefined` when the value is neither, or names a
 * member the declaration does not have.
 */
export function enumText(value: unknown, enumType: EnumTypeModel | undefined): EnumText {
  let numeric: bigint | undefined;
  if (typeof value === "bigint") numeric = value;
  else if (typeof value === "number" && Number.isInteger(value)) numeric = BigInt(value);
  else if (typeof value === "string" && INTEGER.test(value.trim())) numeric = BigInt(value.trim());
  if (numeric !== undefined) {
    const names = enumType && namesOfNumber(numeric, enumType);
    return names ? { kind: "names", text: names } : { kind: "number", text: numeric.toString() };
  }

  const names = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",").map((name) => name.trim())
      : undefined;
  if (!names || names.length === 0) return undefined;
  for (const name of names) {
    if (typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return undefined;
    if (enumType && !enumType.members.some((member) => member.name === name)) return undefined;
  }
  if (names.length > 1 && enumType && !enumType.isFlags) return undefined;
  return { kind: "names", text: names.join(",") };
}
