import type { ServiceModel } from "../edm/model";
import { isObject } from "../edm/names";
import type { ProtocolContext } from "../protocol";
import { ODataPayloadError } from "./errors";
import { decodeStructured, encodeStructured, type PartialExpansion } from "./value";

export interface DecodedEntity {
  /** The entity with Atscript-side values and no protocol control information. */
  data: Record<string, unknown>;
  /** The entity's ETag (`__metadata.etag` / `@odata.etag`), when the service sent one. */
  etag?: string;
  /**
   * Inline counts of expanded to-many navigations (v4 `Nav@odata.count`, v2 `Nav.__count`), keyed
   * by navigation path from this entity with `.` between segments (`Orders`, `Customer.Orders`).
   * Counts below a to-many expansion belong to its single entities and are not reported; neither
   * are the ETags of expanded entities.
   */
  counts?: Record<string, number>;
  /**
   * The expanded to-many navigations the service sent only a first page of, at every depth, each
   * with its paging link (v4 `Nav@odata.nextLink`, v2 `Nav.__next`). `service.read` and `readOne`
   * read the rest. Absent when every expansion is whole.
   */
  partial?: PartialExpansion[];
}

/**
 * Turns one entity of a response payload into its Atscript-side form.
 *
 * - v2 `__metadata` is stripped (its `etag` is returned), `__deferred` navigation stubs are dropped
 * - v4 control information (`@odata.*`, `Property@odata.*`, and their 4.01 short forms) is dropped,
 *   `@odata.etag` is returned as the ETag
 * - expanded navigations are unwrapped (v2 `{ results: [...] }` or a bare array for to-many, an
 *   object or `null` for to-one) and decoded recursively
 * - every declared property is decoded by its type, inherited ones included; when the payload
 *   names a derived type the model knows, that type is used
 * - members the model does not know pass through untouched
 * - the inline counts of expanded navigations, and the expansions the service sent only a first
 *   page of, are returned beside the data, not in it
 */
export function decodeEntity(
  wire: unknown,
  entityTypeName: string,
  model: ServiceModel,
  ctx: ProtocolContext,
): DecodedEntity {
  if (!isObject(wire)) throw new ODataPayloadError("An entity payload must be a JSON object");
  const counts: Record<string, number> = {};
  const partial: PartialExpansion[] = [];
  const sink = { counts, partial, path: [] };
  const decoded: DecodedEntity = {
    data: decodeStructured(wire, entityTypeName, "entity", model, ctx, sink),
  };
  const metadata = wire.__metadata;
  const etag = wire["@odata.etag"] ?? wire["@etag"] ?? (isObject(metadata) ? metadata.etag : "");
  if (typeof etag === "string" && etag !== "") decoded.etag = etag;
  if (Object.keys(counts).length > 0) decoded.counts = counts;
  if (partial.length > 0) decoded.partial = partial;
  return decoded;
}

/**
 * Turns Atscript-side entity data into a write payload: declared properties are encoded by type,
 * navigation properties are left out, members the model does not know pass through, `undefined`
 * members are dropped.
 *
 * @throws ODataValueError when a property value cannot be a value of its type.
 */
export function encodeEntity(
  data: Record<string, unknown>,
  entityTypeName: string,
  model: ServiceModel,
  ctx: ProtocolContext,
): Record<string, unknown> {
  return encodeStructured(data, entityTypeName, "entity", model, ctx);
}
