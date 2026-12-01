export type ODataValueErrorCode = "INVALID_VALUE" | "MISSING_KEY";

/** A value that cannot be written as an OData literal or payload value of the requested type. */
export class ODataValueError extends Error {
  override readonly name = "ODataValueError";
  readonly code: ODataValueErrorCode;
  /** Edm type (or qualified type name) the value was meant for. */
  readonly edmType?: string;
  /** Key property the error is about, for `MISSING_KEY` and key values. */
  readonly property?: string;

  constructor(
    code: ODataValueErrorCode,
    message: string,
    details: { edmType?: string; property?: string } = {},
  ) {
    super(message);
    this.code = code;
    this.edmType = details.edmType;
    this.property = details.property;
  }
}

/** A response body that does not have the envelope its OData version prescribes. */
export class ODataPayloadError extends Error {
  override readonly name = "ODataPayloadError";
  readonly code = "INVALID_PAYLOAD";
}

export function isNamedError(value: unknown, name: string): value is Error & { code: unknown } {
  return value instanceof Error && value.name === name && "code" in value;
}

/** Also true for an `ODataValueError` created by another copy of this package. */
export function isODataValueError(value: unknown): value is ODataValueError {
  if (value instanceof ODataValueError) return true;
  return isNamedError(value, "ODataValueError") && typeof value.code === "string";
}

/** Also true for an `ODataPayloadError` created by another copy of this package. */
export function isODataPayloadError(value: unknown): value is ODataPayloadError {
  if (value instanceof ODataPayloadError) return true;
  return isNamedError(value, "ODataPayloadError") && value.code === "INVALID_PAYLOAD";
}

/** Short, safe rendering of an offending value for an error message. */
function describeValue(value: unknown): string {
  if (typeof value === "string") {
    return JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value);
  }
  if (value === null || value === undefined) return String(value);
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "Invalid Date" : "a Date";
  if (Array.isArray(value)) return "an array";
  return `a ${typeof value}`;
}

export function invalidValue(value: unknown, edmType: string, why?: string): ODataValueError {
  return new ODataValueError(
    "INVALID_VALUE",
    `${describeValue(value)} is not a valid ${edmType} value${why ? `: ${why}` : ""}`,
    { edmType },
  );
}
