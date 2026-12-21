import type { EdmPrimitive, NavigationModel, ServiceModel } from "../edm/model";
import { isObject, own } from "../edm/names";
import { draftMembers } from "../draft/members";
import type { ProtocolContext } from "../protocol";
import { toBase64 } from "./binary";
import { enumText } from "./enum";
import { invalidValue, ODataValueError } from "./errors";
import { toGuid } from "./literal";
import { floatText, toBoolean, toDecimalText, toFloat, toIntegerText, toLongText } from "./numeric";
import {
  formatDate,
  formatOffsetDateTime,
  formatTimeOfDay,
  formatV2Date,
  formatV2Time,
  isDuration,
  parseIso,
  parseV2Date,
  toInstant,
  toTimeParts,
  type Instant,
} from "./temporal";
import { resolveType, structuredMembers, type CodecType } from "./types";

type Json = Record<string, unknown>;

const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------------------------
// Wire → Atscript

function wireInstant(wire: unknown): Instant | undefined {
  if (typeof wire === "string") return parseV2Date(wire) ?? parseIso(wire);
  if (wire instanceof Date && !Number.isNaN(wire.getTime())) return { ms: wire.getTime() };
  return undefined;
}

function decodePrimitive(
  wire: unknown,
  name: EdmPrimitive,
  type: CodecType,
  ctx: ProtocolContext,
): unknown {
  switch (name) {
    case "Boolean":
      return wire === "true" ? true : wire === "false" ? false : wire;
    case "Byte":
    case "SByte":
    case "Int16":
    case "Int32":
    case "Double":
    case "Single":
      if (typeof wire !== "string") return wire;
      try {
        return toFloat(wire, `Edm.${name}`);
      } catch {
        return wire;
      }
    // A long: its canonical integer text, never a JS number. v2 sends a string, and so does v4
    // (asked for IEEE754Compatible=true); a number from a service ignoring that is written out.
    case "Int64":
      try {
        return toIntegerText(wire, name);
      } catch {
        return wire;
      }
    case "Decimal":
      if (typeof wire !== "number") return wire;
      return Number.isFinite(wire) ? toDecimalText(wire) : wire;
    case "DateTime": {
      const instant = wireInstant(wire);
      if (!instant) return wire;
      return type.dateOnly ? formatDate(instant.ms, "Edm.DateTime") : instant.ms;
    }
    case "DateTimeOffset": {
      const instant = wireInstant(wire);
      return instant ? formatOffsetDateTime(instant) : wire;
    }
    case "Time":
      try {
        return formatTimeOfDay(toTimeParts(wire, "Edm.Time"));
      } catch {
        return wire;
      }
    case "Binary":
      if (ctx.version !== "v4") return wire;
      try {
        return toBase64(wire);
      } catch {
        return wire;
      }
    default:
      return wire;
  }
}

function decodeSingle(
  wire: unknown,
  type: CodecType,
  ctx: ProtocolContext,
  model?: ServiceModel,
): unknown {
  if (wire === null || wire === undefined) return wire;
  const resolved = resolveType(type.type, model);
  switch (resolved.kind) {
    case "primitive":
      return decodePrimitive(wire, resolved.name, type, ctx);
    case "enum": {
      if (typeof wire !== "number" && !(typeof wire === "string" && /^-?\d+$/.test(wire))) {
        return wire;
      }
      const text = enumText(wire, resolved.enumType);
      return text?.kind === "names" ? text.text : wire;
    }
    default:
      return isObject(wire) && model
        ? decodeStructured(wire, resolved.name, resolved.kind, model, ctx)
        : wire;
  }
}

/**
 * Converts a value from an OData payload into the Atscript-side value of its type (as the
 * generated types declare it). Reading is tolerant: a value that does not have the wire shape of
 * its type is returned as it came.
 *
 * `model` is needed for complex types, type definitions and numeric enum values.
 */
export function decodeValue(
  wire: unknown,
  type: CodecType,
  ctx: ProtocolContext,
  model?: ServiceModel,
): unknown {
  if (!type.collection) return decodeSingle(wire, type, ctx, model);
  const items = isObject(wire) && Array.isArray(wire.results) ? wire.results : wire;
  return Array.isArray(items) ? items.map((item) => decodeSingle(item, type, ctx, model)) : wire;
}

function isDeferred(value: unknown): boolean {
  return isObject(value) && "__deferred" in value;
}

/** The type a payload object says it is, when the model knows that type. */
function declaredType(
  wire: Json,
  kind: "entity" | "complex",
  model: ServiceModel,
): string | undefined {
  const metadata = wire.__metadata;
  const stated = wire["@odata.type"] ?? wire["@type"] ?? (isObject(metadata) ? metadata.type : "");
  if (typeof stated !== "string" || stated === "") return undefined;
  const name = stated.startsWith("#") ? stated.slice(1) : stated;
  return own(kind === "entity" ? model.entityTypes : model.complexTypes, name) ? name : undefined;
}

/** A count as a service sends it: a number, or a string under IEEE754Compatible and in v2. */
export function toCount(value: unknown): number | undefined {
  const count = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof count === "number" && Number.isFinite(count) ? count : undefined;
}

/**
 * An expanded to-many navigation of which the service sent only a first page: its paging link is
 * v4 `Nav@odata.nextLink`, v2 `Nav.__next`.
 */
export interface PartialExpansion {
  /** The navigation names from the entity decoded to the expansion. */
  path: string[];
  /** Qualified name of the entity type of the related rows. */
  target: string;
  /** The related rows decoded so far: the array the decoded entity holds, for the rest to join. */
  rows: unknown[];
  /** The paging link to the next page. */
  link: string;
}

/** Where what a payload says about its expansions, beside their rows, is collected. */
export interface ExpansionSink {
  /**
   * The inline counts, keyed by navigation path. Absent below a to-many expansion, where one path
   * would stand for the counts of several entities.
   */
  counts?: Record<string, number>;
  partial: PartialExpansion[];
  /** The navigation names from the entity decoded first to the one being decoded. */
  path: string[];
}

/** Keeps the inline count of the expansion `name` of the entity being decoded. */
function keepCount(sink: ExpansionSink | undefined, name: string, value: unknown): void {
  if (!sink?.counts) return;
  const count = toCount(value);
  if (count !== undefined) sink.counts[[...sink.path, name].join(".")] = count;
}

/** Keeps the paging link of the expansion `navigation`, when there is one. */
function keepLink(
  sink: ExpansionSink | undefined,
  navigation: NavigationModel,
  rows: unknown,
  link: unknown,
): void {
  if (!sink || !Array.isArray(rows) || typeof link !== "string" || link === "") return;
  const { name, target } = navigation;
  sink.partial.push({ path: [...sink.path, name], target, rows, link });
}

function decodeNavigation(
  wire: unknown,
  navigation: NavigationModel,
  model: ServiceModel,
  ctx: ProtocolContext,
  sink?: ExpansionSink,
): unknown {
  const path = sink && [...sink.path, navigation.name];
  const decode = (item: unknown, itemSink?: ExpansionSink): unknown =>
    isObject(item)
      ? decodeStructured(item, navigation.target, "entity", model, ctx, itemSink)
      : item;
  const decodeAll = (items: unknown[]): unknown[] => {
    // Counts below a to-one expansion still have one path; below a to-many they would not.
    const itemSink = sink && { partial: sink.partial, path: path! };
    return items.map((item) => decode(item, itemSink));
  };
  if (Array.isArray(wire)) return decodeAll(wire);
  if (isObject(wire) && Array.isArray(wire.results)) {
    keepCount(sink, navigation.name, wire.__count);
    const rows = decodeAll(wire.results);
    keepLink(sink, navigation, rows, wire.__next);
    return rows;
  }
  return decode(wire, sink && { ...sink, path: path! });
}

/** An annotation of an expansion this layer reads: `Nav@odata.count`, `Nav@odata.nextLink`. */
const EXPANSION_ANNOTATION = /^([^@]+)@(?:odata\.)?(count|nextLink)$/;

/**
 * Decodes an entity or a complex value: control information is dropped (`__metadata`, every
 * `@…` and `Property@…` member, the v4 advertisements of actions and functions, `#Ns.Action`,
 * deferred navigation stubs), expanded navigations are unwrapped and
 * decoded, declared properties are decoded by type, anything else passes through. With a `sink`,
 * the inline counts of expanded navigations (`Nav@odata.count`, v2 `Nav.__count`) are kept there,
 * and the expansions the service sent only a part of (`Nav@odata.nextLink`, v2 `Nav.__next`).
 */
export function decodeStructured(
  wire: Json,
  typeName: string,
  kind: "entity" | "complex",
  model: ServiceModel,
  ctx: ProtocolContext,
  sink?: ExpansionSink,
): Json {
  const members = structuredMembers(declaredType(wire, kind, model) ?? typeName, kind, model);
  // The draft machinery of a draft-enabled type (`IsActiveEntity`, …) is no data of the app's.
  const hidden =
    kind === "entity" && members ? draftMembers(model, members.name)?.hidden : undefined;
  const data: Json = {};
  const links: [navigation: string, link: unknown][] = [];
  for (const [name, value] of Object.entries(wire)) {
    if (name === "__metadata" || name.startsWith("#") || hidden?.has(name)) continue;
    if (name.includes("@")) {
      const [, of, term] = (sink && EXPANSION_ANNOTATION.exec(name)) ?? [];
      if (term === "count") keepCount(sink, of!, value);
      else if (term) links.push([of!, value]);
      continue;
    }
    const navigation = members && own(members.navigations, name);
    if (navigation) {
      if (value !== undefined && !isDeferred(value)) {
        data[name] = decodeNavigation(value, navigation, model, ctx, sink);
      }
      continue;
    }
    const property = members && own(members.properties, name);
    if (property) data[name] = decodeValue(value, property, ctx, model);
    else if (!isDeferred(value)) data[name] = value;
  }
  // The annotation may stand before the rows it is about.
  for (const [name, link] of links) {
    const navigation = members && own(members.navigations, name);
    if (navigation) keepLink(sink, navigation, data[name], link);
  }
  return data;
}

// ---------------------------------------------------------------------------------------------
// Atscript → wire

function encodePrimitive(
  value: unknown,
  name: EdmPrimitive,
  type: CodecType,
  ctx: ProtocolContext,
): unknown {
  const v2 = ctx.version === "v2";
  switch (name) {
    case "String":
      if (typeof value === "string") return value;
      if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
        return String(value);
      }
      throw invalidValue(value, "Edm.String");
    case "Boolean":
      return toBoolean(value);
    case "Byte":
    case "SByte":
    case "Int16":
    case "Int32":
      return Number(toIntegerText(value, name));
    // Strings on v2, and on v4, which is always asked for IEEE754Compatible=true.
    case "Int64":
      return toLongText(value);
    case "Decimal":
      return toDecimalText(value);
    case "Double":
    case "Single": {
      const float = toFloat(value, `Edm.${name}`);
      return v2 || !Number.isFinite(float) ? floatText(float) : float;
    }
    case "Guid":
      return toGuid(value);
    case "DateTime": {
      const { ms } = toInstant(value, "Edm.DateTime", type.dateOnly);
      return formatV2Date(type.dateOnly ? Math.floor(ms / DAY_MS) * DAY_MS : ms);
    }
    case "DateTimeOffset": {
      const instant = toInstant(value, "Edm.DateTimeOffset");
      return v2 ? formatV2Date(instant.ms) : formatOffsetDateTime(instant);
    }
    case "Date":
      return formatDate(toInstant(value, "Edm.Date", true).ms);
    case "TimeOfDay":
      return formatTimeOfDay(toTimeParts(value, "Edm.TimeOfDay"));
    case "Time":
      return formatV2Time(toTimeParts(value, "Edm.Time"));
    case "Duration":
      if (!isDuration(value)) throw invalidValue(value, "Edm.Duration");
      return value;
    case "Binary":
      return toBase64(value);
    default:
      return value;
  }
}

function encodeSingle(
  value: unknown,
  type: CodecType,
  ctx: ProtocolContext,
  model?: ServiceModel,
): unknown {
  if (value === null || value === undefined) return value;
  const resolved = resolveType(type.type, model);
  switch (resolved.kind) {
    case "primitive":
      return encodePrimitive(value, resolved.name, type, ctx);
    case "enum": {
      const text = enumText(value, resolved.enumType);
      if (!text) throw invalidValue(value, resolved.name);
      return text.text;
    }
    default:
      if (!isObject(value)) throw invalidValue(value, resolved.name, "expected an object");
      return model ? encodeStructured(value, resolved.name, resolved.kind, model, ctx) : value;
  }
}

/**
 * Converts an Atscript-side value into what an OData request payload carries for its type. Other
 * unambiguous input forms are accepted as for literals.
 *
 * @throws ODataValueError when the value cannot be a value of the type.
 */
export function encodeValue(
  value: unknown,
  type: CodecType,
  ctx: ProtocolContext,
  model?: ServiceModel,
): unknown {
  if (value === null || value === undefined) return value;
  if (!type.collection) return encodeSingle(value, type, ctx, model);
  if (!Array.isArray(value)) {
    throw invalidValue(value, `Collection(${type.type.name})`, "expected an array");
  }
  return value.map((item) => encodeSingle(item, type, ctx, model));
}

/**
 * Encodes an entity or a complex value for a write payload: declared properties by type,
 * navigation properties left out, undeclared members passed through, `undefined` members dropped.
 */
export function encodeStructured(
  data: Json,
  typeName: string,
  kind: "entity" | "complex",
  model: ServiceModel,
  ctx: ProtocolContext,
): Json {
  const members = structuredMembers(typeName, kind, model);
  const wire: Json = {};
  for (const [name, value] of Object.entries(data)) {
    if (value === undefined || (members && own(members.navigations, name))) continue;
    const property = members && own(members.properties, name);
    try {
      wire[name] = property ? encodeValue(value, property, ctx, model) : value;
    } catch (error) {
      if (!(error instanceof ODataValueError)) throw error;
      const path = error.property ? `${name}.${error.property}` : name;
      throw new ODataValueError(error.code, `${name}: ${error.message}`, {
        edmType: error.edmType,
        property: path,
      });
    }
  }
  return wire;
}
