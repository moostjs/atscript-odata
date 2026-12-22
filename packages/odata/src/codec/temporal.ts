import { invalidValue } from "./errors";

/** A point in time: epoch milliseconds plus what the source said beyond them. */
export interface Instant {
  ms: number;
  /** Offset from UTC in minutes, when the source carried one. */
  offsetMinutes?: number;
  /** Fractional-second digits as written (may exceed millisecond precision). */
  fraction?: string;
}

const ISO =
  /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,12}))?)?)?(Z|z|[+-]\d{2}:?\d{2})?$/;
const V2_DATE = /^\/Date\((-?\d+)(?:([+-])(\d{1,4}))?\)\/$/;
const EPOCH_TEXT = /^-?\d{5,}$/;
const TIME_OF_DAY = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,12}))?)?$/;
const DURATION_TIME = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(?:\.(\d{1,12}))?S)?)?$/i;
/** An `Edm.Duration` in its ISO 8601 form. */
export const DURATION = /^-?P(?=\d|T\d)(?:\d+D)?(?:T(?=\d)(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?)?$/;

const pad = (value: number, length = 2): string => String(value).padStart(length, "0");

/** `Date.UTC` maps years 0–99 to 1900–1999; SAP sends `0001-01-01`. */
function utcMs(year: number, month: number, day: number, h = 0, mi = 0, s = 0, ms = 0): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(h, mi, s, ms);
  return date.getTime();
}

function parseOffset(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  if (text === "Z" || text === "z") return 0;
  const digits = text.slice(1).replace(":", "");
  const minutes = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2));
  return text.startsWith("-") ? -minutes : minutes;
}

/**
 * Parses an ISO 8601 date or date-time. A value with no zone designator is read as UTC, so the
 * result always carries an offset.
 */
export function parseIso(text: string): Instant | undefined {
  const match = ISO.exec(text.trim());
  if (!match) return undefined;
  const [, y, mo, d, h, mi, s, fraction, zone] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hours = h === undefined ? 0 : Number(h);
  const minutes = mi === undefined ? 0 : Number(mi);
  const seconds = s === undefined ? 0 : Number(s);
  if (month < 1 || month > 12 || hours > 23 || minutes > 59 || seconds > 59) return undefined;
  const millis = fraction ? Number(fraction.padEnd(3, "0").slice(0, 3)) : 0;
  const local = utcMs(year, month, day, hours, minutes, seconds, millis);
  // A day the month does not have rolls over into the next month.
  if (new Date(local).getUTCDate() !== day || day < 1) return undefined;
  const offsetMinutes = parseOffset(zone) ?? 0;
  return { ms: local - offsetMinutes * 60_000, offsetMinutes, fraction };
}

/** Parses the v2 JSON form `/Date(ms)/` or `/Date(ms+offset)/` (offset in minutes). */
export function parseV2Date(text: string): Instant | undefined {
  const match = V2_DATE.exec(text.trim());
  if (!match) return undefined;
  const ms = Number(match[1]);
  if (!Number.isFinite(ms)) return undefined;
  if (match[2] === undefined) return { ms };
  const minutes = Number(match[3]);
  return { ms, offsetMinutes: match[2] === "-" ? -minutes : minutes };
}

/**
 * Reads a point in time from what a caller or a service may hand over: epoch milliseconds (number
 * or digit string), a `Date`, an ISO string, or the v2 `/Date(…)/` form. For a calendar date
 * (`dateOnly`) a number or a digit string is refused: `20240131`, ABAP's own form of a date, which
 * a URL query hands over as a number, is no epoch.
 */
export function toInstant(value: unknown, edmType: string, dateOnly = false): Instant {
  if (typeof value === "number") {
    if (!dateOnly && Number.isFinite(value)) return { ms: Math.trunc(value) };
  } else if (value instanceof Date) {
    if (!Number.isNaN(value.getTime())) return { ms: value.getTime() };
  } else if (typeof value === "string") {
    const text = value.trim();
    const instant =
      parseIso(text) ??
      parseV2Date(text) ??
      (!dateOnly && EPOCH_TEXT.test(text) ? { ms: Number(text) } : undefined);
    if (instant) return instant;
  }
  throw invalidValue(value, edmType);
}

function isoParts(ms: number, edmType: string): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) throw invalidValue(ms, edmType);
  const text = date.toISOString();
  if (text.length !== 24) throw invalidValue(ms, edmType, "the year is out of range");
  return text;
}

/** `YYYY-MM-DD` of the instant in UTC. */
export function formatDate(ms: number, edmType = "Edm.Date"): string {
  return isoParts(ms, edmType).slice(0, 10);
}

/** `YYYY-MM-DDTHH:MM:SS[.fff]` in UTC, with no zone designator (the v2 `datetime` literal body). */
export function formatLocalDateTime(ms: number): string {
  const text = isoParts(ms, "Edm.DateTime");
  return text.endsWith(".000Z") ? text.slice(0, 19) : text.slice(0, 23);
}

/**
 * ISO 8601 date-time with a zone designator. An instant read from an ISO string keeps its offset
 * and its fractional digits; one with no zone information (epoch milliseconds, a `Date`) is written
 * in UTC as `Date#toISOString` does.
 */
export function formatOffsetDateTime(instant: Instant): string {
  const { ms, offsetMinutes } = instant;
  if (offsetMinutes === undefined) return isoParts(ms, "Edm.DateTimeOffset");
  const text = isoParts(ms + offsetMinutes * 60_000, "Edm.DateTimeOffset");
  const millis = text.slice(20, 23);
  const fraction = instant.fraction ?? (millis === "000" ? undefined : millis);
  const abs = Math.abs(offsetMinutes);
  const zone =
    offsetMinutes === 0
      ? "Z"
      : `${offsetMinutes < 0 ? "-" : "+"}${pad(Math.trunc(abs / 60))}:${pad(abs % 60)}`;
  return `${text.slice(0, 19)}${fraction ? `.${fraction}` : ""}${zone}`;
}

/**
 * The v2 JSON form of an instant. Never with an offset, which readers take in different ways (SAP
 * CAP's OData v2 adapter adds it to the instant): without one they all agree.
 */
export function formatV2Date(ms: number): string {
  return `/Date(${ms})/`;
}

/** A time of day. `fraction` holds the fractional-second digits as written. */
export interface TimeParts {
  hours: number;
  minutes: number;
  seconds: number;
  fraction?: string;
}

/**
 * Reads a time of day from `HH:MM[:SS[.f]]` or from the v2 `Edm.Time` duration form
 * (`PT12H30M00S`).
 */
export function toTimeParts(value: unknown, edmType: string): TimeParts {
  if (typeof value === "string") {
    const text = value.trim();
    const clock = TIME_OF_DAY.exec(text);
    if (clock) {
      const parts = {
        hours: Number(clock[1]),
        minutes: Number(clock[2]),
        seconds: clock[3] === undefined ? 0 : Number(clock[3]),
        fraction: clock[4],
      };
      if (parts.hours <= 24 && parts.minutes <= 59 && parts.seconds <= 59) return parts;
    }
    const duration = text.length > 1 && text !== "PT" ? DURATION_TIME.exec(text) : null;
    if (duration) {
      const parts = {
        hours: Number(duration[1] ?? 0) * 24 + Number(duration[2] ?? 0),
        minutes: Number(duration[3] ?? 0),
        seconds: Number(duration[4] ?? 0),
        fraction: duration[5],
      };
      if (parts.minutes <= 59 && parts.seconds <= 59) return parts;
    }
  }
  throw invalidValue(value, edmType);
}

/** `HH:MM:SS[.f]`. */
export function formatTimeOfDay(time: TimeParts): string {
  const base = `${pad(time.hours)}:${pad(time.minutes)}:${pad(time.seconds)}`;
  return time.fraction ? `${base}.${time.fraction}` : base;
}

/** `PT12H30M00S`, the way SAP Gateway writes a v2 `Edm.Time`. */
export function formatV2Time(time: TimeParts): string {
  const seconds = time.fraction ? `${pad(time.seconds)}.${time.fraction}` : pad(time.seconds);
  return `PT${pad(time.hours)}H${pad(time.minutes)}M${seconds}S`;
}

export function isDuration(value: unknown): value is string {
  return typeof value === "string" && DURATION.test(value);
}
