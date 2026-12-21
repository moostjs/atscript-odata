import type { EdmPrimitive, ServiceModel } from "../edm/model";
import type { ProtocolContext } from "../protocol";
import { base64ToHex, base64ToUrl, toBase64 } from "./binary";
import { enumText } from "./enum";
import { invalidValue } from "./errors";
import { floatText, toBoolean, toDecimalText, toFloat, toIntegerText } from "./numeric";
import {
  formatDate,
  formatLocalDateTime,
  formatOffsetDateTime,
  formatTimeOfDay,
  formatV2Time,
  isDuration,
  toInstant,
  toTimeParts,
} from "./temporal";
import { resolveType, type CodecType } from "./types";

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A string literal: single quotes, with a quote inside written twice. */
export function quoteString(text: string): string {
  return `'${text.replace(/'/g, "''")}'`;
}

function toText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean" || typeof value === "bigint") return String(value);
  throw invalidValue(value, "Edm.String");
}

export function toGuid(value: unknown): string {
  if (typeof value === "string" && GUID.test(value.trim())) return value.trim();
  throw invalidValue(value, "Edm.Guid");
}

/** A floating-point literal; with a v2 suffix it always shows a fraction or an exponent. */
function floatLiteral(value: number, suffix: string): string {
  const text = floatText(value);
  if (!suffix || !Number.isFinite(value)) return text;
  return `${/[.e]/.test(text) ? text : `${text}.0`}${suffix}`;
}

function primitiveLiteral(
  value: unknown,
  name: EdmPrimitive,
  type: CodecType,
  ctx: ProtocolContext,
): string {
  const v2 = ctx.version === "v2";
  const suffixed = v2 && ctx.dialect.v2NumericSuffixes;
  switch (name) {
    case "String":
      return quoteString(toText(value));
    case "Boolean":
      return toBoolean(value) ? "true" : "false";
    case "Byte":
    case "SByte":
    case "Int16":
    case "Int32":
      return toIntegerText(value, name);
    case "Int64":
      // A long compared with a JS number beyond 2^53 would be compared with a rounded value:
      // refused, as Atscript DB refuses it (`canonicalLong`). Its text is exact.
      if (typeof value === "number" && !Number.isSafeInteger(value)) {
        throw invalidValue(value, "Edm.Int64", "no safe integer: write a long as its text");
      }
      return `${toIntegerText(value, name)}${suffixed ? "L" : ""}`;
    case "Decimal":
      return `${toDecimalText(value)}${suffixed ? "M" : ""}`;
    case "Double":
      return floatLiteral(toFloat(value, "Edm.Double"), suffixed ? "d" : "");
    case "Single":
      return floatLiteral(toFloat(value, "Edm.Single"), suffixed ? "f" : "");
    // v4 writes a GUID and a date-time offset bare (SAP services too); v2 prefixes them.
    case "Guid":
      return v2 ? `guid'${toGuid(value)}'` : toGuid(value);
    case "DateTime": {
      const { ms } = toInstant(value, "Edm.DateTime", type.dateOnly);
      const body = type.dateOnly
        ? `${formatDate(ms, "Edm.DateTime")}T00:00:00`
        : formatLocalDateTime(ms);
      return `datetime'${body}'`;
    }
    case "DateTimeOffset": {
      const body = formatOffsetDateTime(toInstant(value, "Edm.DateTimeOffset"));
      return v2 ? `datetimeoffset'${body}'` : body;
    }
    case "Date":
      return formatDate(toInstant(value, "Edm.Date", true).ms);
    case "TimeOfDay":
      return formatTimeOfDay(toTimeParts(value, "Edm.TimeOfDay"));
    case "Time":
      return `time'${formatV2Time(toTimeParts(value, "Edm.Time"))}'`;
    case "Duration":
      if (!isDuration(value)) throw invalidValue(value, "Edm.Duration");
      return `duration'${value}'`;
    case "Binary": {
      const base64 = toBase64(value);
      return `binary'${v2 ? base64ToHex(base64) : base64ToUrl(base64)}'`;
    }
    default:
      throw invalidValue(value, `Edm.${name}`, "the type has no literal form");
  }
}

/**
 * Writes a value as a literal without a declared type (not percent-encoded): a finite number, a
 * bigint or a boolean bare, a string in single quotes with a quote inside written twice, `null`
 * as `null`. For a name an OData v2 function import does not declare.
 *
 * @throws ODataValueError for anything else (an object, an array, a date, a number that is not
 * finite).
 */
export function untypedLiteral(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return quoteString(value);
  if (
    typeof value === "boolean" ||
    typeof value === "bigint" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return String(value);
  }
  throw invalidValue(value, "untyped", "only a string, a number, a boolean or null can be written");
}

/**
 * Writes a value as an OData literal for a `$filter` expression or a key predicate (not
 * percent-encoded). The value is the Atscript-side value of the type; other unambiguous forms are
 * accepted too (a number as a digit string, a `Date` or an ISO string for a timestamp, …).
 *
 * `model` is needed to follow a type definition to its primitive and to turn a numeric enum value
 * into member names.
 *
 * @throws ODataValueError when the value cannot be a literal of the type.
 */
export function formatLiteral(
  value: unknown,
  type: CodecType,
  ctx: ProtocolContext,
  model?: ServiceModel,
): string {
  if (value === null) return "null";
  if (type.collection) {
    throw invalidValue(value, `Collection(${type.type.name})`, "a collection has no literal form");
  }
  const resolved = resolveType(type.type, model);
  if (resolved.kind === "primitive") return primitiveLiteral(value, resolved.name, type, ctx);
  if (resolved.kind === "enum") {
    const text = enumText(value, resolved.enumType);
    if (!text) throw invalidValue(value, resolved.name);
    return `${resolved.name}'${text.text}'`;
  }
  throw invalidValue(value, resolved.name, "a structured type has no literal form");
}
