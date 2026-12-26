import { annotate } from "./annotations";
import type { PlanAnnotation, PlanPrimitive } from "./types";

/**
 * What an Atscript primitive carries at runtime besides its name: the design type, the tags (most
 * specific first) and the annotations it implies. The `.as` compiler adds these by itself; an
 * emitter that builds types directly has to add them. The table is checked against compiled
 * output by the tests.
 */
export interface PlanPrimitiveDef {
  designType: "string" | "number" | "boolean" | "decimal" | "long";
  tags: string[];
  annotations: PlanAnnotation[];
}

const integer = (tag: string, min: number, max: number): PlanPrimitiveDef => ({
  designType: "number",
  tags: [tag, "int", "number"],
  annotations: [annotate("expect.int"), annotate("expect.min", min), annotate("expect.max", max)],
});

const text = (tag: string, pattern: string, flags: string, message: string): PlanPrimitiveDef => ({
  designType: "string",
  tags: [tag, "string"],
  annotations: [annotate("expect.pattern", pattern, flags, message)],
});

export const PLAN_PRIMITIVES: Record<PlanPrimitive, PlanPrimitiveDef> = {
  string: { designType: "string", tags: ["string"], annotations: [] },
  "string.uuid": text(
    "uuid",
    "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    "i",
    "Invalid UUID format.",
  ),
  "string.day": text(
    "day",
    "^(?:\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|02-(?:0[1-9]|1\\d|2[0-8]))|(?:\\d{2}(?:0[48]|[2468][048]|[13579][26])|(?:[02468][048]|[13579][26])00)-02-29)$",
    "",
    "Expected a real day such as 2026-12-31.",
  ),
  "string.isoDate": text(
    "isoDate",
    "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?:Z|[+-]\\d{2}:\\d{2})$",
    "",
    "Invalid ISO date format.",
  ),
  boolean: { designType: "boolean", tags: ["boolean"], annotations: [] },
  decimal: { designType: "decimal", tags: ["decimal"], annotations: [] },
  long: { designType: "long", tags: ["long"], annotations: [] },
  "number.double": { designType: "number", tags: ["double", "number"], annotations: [] },
  "number.single": { designType: "number", tags: ["single", "number"], annotations: [] },
  "number.timestamp": {
    designType: "number",
    tags: ["timestamp", "number"],
    annotations: [annotate("expect.int")],
  },
  "number.int.uint8": integer("uint8", 0, 255),
  "number.int.int8": integer("int8", -128, 127),
  "number.int.int16": integer("int16", -32768, 32767),
  "number.int.int32": integer("int32", -2147483648, 2147483647),
};
