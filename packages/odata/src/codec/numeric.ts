import { invalidValue } from "./errors";

const INTEGER = /^[+-]?\d+$/;
/** A decimal literal (`5`, `-1.5`, `.5`, `5.`, `1e3`): no hex, no `Infinity`. */
const FLOAT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const DECIMAL = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,3}))?$/;

const INTEGER_RANGES = {
  Byte: [0n, 255n],
  SByte: [-128n, 127n],
  Int16: [-32768n, 32767n],
  Int32: [-2147483648n, 2147483647n],
  Int64: [-9223372036854775808n, 9223372036854775807n],
} as const;

export type IntegerType = keyof typeof INTEGER_RANGES;

/** Canonical digits of an integer given as a number, a bigint or a digit string. */
export function toIntegerText(value: unknown, type: IntegerType): string {
  const edmType = `Edm.${type}`;
  let integer: bigint | undefined;
  if (typeof value === "bigint") integer = value;
  else if (typeof value === "number") {
    if (Number.isInteger(value)) integer = BigInt(value);
  } else if (typeof value === "string" && INTEGER.test(value.trim())) {
    integer = BigInt(value.trim());
  }
  if (integer === undefined) throw invalidValue(value, edmType);
  const [min, max] = INTEGER_RANGES[type];
  if (integer < min || integer > max) throw invalidValue(value, edmType, "out of range");
  return integer.toString();
}

/**
 * An `Edm.Int64` to send, as its text. A JS number beyond 2^53 has been rounded already: refused,
 * as Atscript DB refuses it (`canonicalLong`).
 */
export function toLongText(value: unknown): string {
  if (typeof value === "number" && !Number.isSafeInteger(value)) {
    throw invalidValue(value, "Edm.Int64", "no safe integer: write a long as its text");
  }
  return toIntegerText(value, "Int64");
}

/**
 * A decimal number in plain notation (no exponent, no leading `+`), digits kept exactly as given.
 * Accepts a finite number, a bigint, or a numeric string with an optional exponent.
 */
export function toDecimalText(value: unknown): string {
  let text: string | undefined;
  if (typeof value === "number") {
    if (Number.isFinite(value)) text = String(value);
  } else if (typeof value === "bigint") text = value.toString();
  else if (typeof value === "string") text = value.trim();
  const match = text === undefined ? null : DECIMAL.exec(text);
  if (!match || (match[2] === "" && (match[3] ?? "") === "")) {
    throw invalidValue(value, "Edm.Decimal");
  }

  let whole = match[2]!;
  let fraction = match[3] ?? "";
  const exponent = match[4] ? Number(match[4]) : 0;
  if (exponent > 0) {
    whole += fraction.slice(0, exponent).padEnd(exponent, "0");
    fraction = fraction.slice(exponent);
  } else if (exponent < 0) {
    const padded = whole.padStart(-exponent, "0");
    fraction = padded.slice(padded.length + exponent) + fraction;
    whole = padded.slice(0, padded.length + exponent);
  }
  whole = whole.replace(/^0+(?=\d)/, "") || "0";
  const negative = match[1] === "-" && /[1-9]/.test(whole + fraction);
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/**
 * A floating-point number from a number or a numeric string; `INF`, `-INF` and `NaN` included.
 * Numeric text no JS number holds (`1e400`) is refused, not read as an infinity.
 */
export function toFloat(value: unknown, edmType: string): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string") {
    const text = value.trim();
    if (text === "INF") return Number.POSITIVE_INFINITY;
    if (text === "-INF") return Number.NEGATIVE_INFINITY;
    if (text === "NaN") return Number.NaN;
    if (FLOAT.test(text)) {
      const number = Number(text);
      if (Number.isFinite(number)) return number;
      throw invalidValue(value, edmType, "out of range");
    }
  }
  throw invalidValue(value, edmType);
}

/** The OData spelling of a floating-point number. */
export function floatText(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  if (value === Number.POSITIVE_INFINITY) return "INF";
  if (value === Number.NEGATIVE_INFINITY) return "-INF";
  return String(value);
}

export function toBoolean(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === 0) return value === 1;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (text === "true" || text === "false") return text === "true";
  }
  throw invalidValue(value, "Edm.Boolean");
}
