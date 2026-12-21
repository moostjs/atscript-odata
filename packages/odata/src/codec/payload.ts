import { isObject } from "../edm/names";
import type { CollectionPayload, ProtocolContext } from "../protocol";
import { ODataPayloadError } from "./errors";
import { toCount } from "./value";

/**
 * The paging link of a collection response, whatever its items are: v4 `@odata.nextLink`, v2
 * `d.__next`. `undefined` when the answer is whole (or no collection).
 */
export function collectionLink(body: unknown, ctx: ProtocolContext): string | undefined {
  if (!isObject(body)) return undefined;
  const { d } = body;
  const link =
    ctx.version === "v2" ? isObject(d) && d.__next : (body["@odata.nextLink"] ?? body["@nextLink"]);
  return typeof link === "string" && link !== "" ? link : undefined;
}

function collection(items: unknown[], count: unknown, nextLink?: string): CollectionPayload {
  if (!items.every(isObject)) {
    throw new ODataPayloadError("A collection payload must hold JSON objects");
  }
  const payload: CollectionPayload = { items };
  const total = toCount(count);
  if (total !== undefined) payload.count = total;
  if (nextLink !== undefined) payload.nextLink = nextLink;
  return payload;
}

/**
 * Reads the envelope of a collection response: v2 `{ d: { results, __count, __next } }` (or the
 * old `{ d: [...] }`), v4 `{ value, @odata.count, @odata.nextLink }`. Entities are returned raw.
 */
export function readCollection(body: unknown, ctx: ProtocolContext): CollectionPayload {
  if (isObject(body)) {
    if (ctx.version === "v2") {
      const { d } = body;
      if (Array.isArray(d)) return collection(d, undefined);
      if (isObject(d) && Array.isArray(d.results))
        return collection(d.results, d.__count, collectionLink(body, ctx));
    } else if (Array.isArray(body.value)) {
      return collection(
        body.value,
        body["@odata.count"] ?? body["@count"],
        collectionLink(body, ctx),
      );
    }
  }
  throw new ODataPayloadError(
    ctx.version === "v2"
      ? 'Not an OData v2 collection response: expected { "d": { "results": [...] } }'
      : 'Not an OData v4 collection response: expected { "value": [...] }',
  );
}

/**
 * Whether an object is the envelope of a collection: its `list` member an array, and nothing else
 * but control information (v4 `@…` annotations, v2 `__count` / `__next`). An entity has its own
 * properties beside a property of that name.
 */
function isCollection(envelope: Record<string, unknown>, list: "value" | "results"): boolean {
  const control = (name: string) => (list === "value" ? name.includes("@") : name.startsWith("__"));
  return (
    Array.isArray(envelope[list]) &&
    Object.keys(envelope).every((name) => name === list || control(name))
  );
}

/**
 * Reads the envelope of a single-entity response: v2 `{ d: {...} }`, v4 the object itself. A
 * collection answer (v4 `{ "value": [...] }`, v2 `{ "d": { "results": [...] } }`) is refused: it
 * is no entity, whatever request it answered.
 *
 * @returns the raw entity; `undefined` when the answer holds none, which is how an empty to-one
 * navigation reads (no body after `204 No Content`, `null`, v2 `{ "d": null }`, or v4
 * `@odata.null: true`, `@null` in 4.01, as services built on ODataLib answer a null result).
 */
export function readEntity(
  body: unknown,
  ctx: ProtocolContext,
): Record<string, unknown> | undefined {
  if (body === undefined || body === null) return undefined;
  if (isObject(body)) {
    if (ctx.version !== "v2") {
      if (body["@odata.null"] === true || body["@null"] === true) return undefined;
      if (isCollection(body, "value")) {
        throw new ODataPayloadError(
          'Not an OData v4 entity response: received a collection ({ "value": [...] })',
        );
      }
      return body;
    }
    if (body.d === null) return undefined;
    if (isObject(body.d)) {
      if (isCollection(body.d, "results")) {
        throw new ODataPayloadError(
          'Not an OData v2 entity response: received a collection ({ "d": { "results": [...] } })',
        );
      }
      return body.d;
    }
  }
  throw new ODataPayloadError(
    ctx.version === "v2"
      ? 'Not an OData v2 entity response: expected { "d": {...} }'
      : "Not an OData v4 entity response: expected a JSON object",
  );
}

/**
 * Reads the answer of a `/$count` request: the number as plain text (a byte order mark and
 * surrounding whitespace tolerated) or as a JSON number.
 *
 * @throws ODataPayloadError for anything that is not a non-negative whole number.
 */
export function readCount(body: unknown, _ctx?: ProtocolContext): number {
  const count =
    typeof body === "number"
      ? body
      : typeof body === "string" && /^\d+$/.test(body.trim())
        ? Number(body.trim())
        : undefined;
  if (count === undefined || !Number.isSafeInteger(count) || count < 0) {
    throw new ODataPayloadError("Not a $count response: expected a non-negative whole number");
  }
  return count;
}
