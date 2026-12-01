import { decodeValue, keyProperties } from "../codec";
import type { PropertyModel, ServiceModel } from "../edm/model";
import type { ProtocolContext } from "../protocol";

const NUMERIC_SUFFIX = /^(-?[\d.]+(?:e[+-]?\d+)?)[lmdf]$/i;
const SUFFIXED = new Set(["Int64", "Decimal", "Double", "Single"]);

/** Splits at `separator` wherever it stands outside a quoted string. */
function splitOutsideQuotes(text: string, separator: string): string[] {
  const parts: string[] = [];
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "'") quoted = !quoted;
    else if (char === separator && !quoted) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** The Atscript-side value of a key literal as a URL writes it. */
function literalValue(
  literal: string,
  property: PropertyModel,
  ctx: ProtocolContext,
  model: ServiceModel,
): unknown {
  const text = literal.trim();
  // 'text', guid'…', datetime'…', Namespace.Enum'Member': the value is what the quotes hold.
  const quoted = /^[\w.]*'([\s\S]*)'$/.exec(text);
  if (quoted) return decodeValue(quoted[1]!.replace(/''/g, "'"), property, ctx, model);
  const suffixed = SUFFIXED.has(property.type.name) ? NUMERIC_SUFFIX.exec(text) : null;
  return decodeValue(suffixed ? suffixed[1] : text, property, ctx, model);
}

/**
 * Reads the key of an entity from its URL, as a `Location` or `OData-EntityId` header gives it:
 * the key predicate of the last path segment (`…/Orders(1)`, `…/Items(OrderId='1',ItemNo='10')`),
 * with the values converted to their Atscript-side form.
 *
 * @returns `undefined` when the URL does not end in a key predicate that fits the entity type.
 */
export function parseEntityKey(
  url: string,
  entityType: string,
  model: ServiceModel,
  ctx: ProtocolContext,
): Record<string, unknown> | undefined {
  let properties: PropertyModel[];
  let segment: string;
  try {
    properties = keyProperties(entityType, model);
    const path = url.split(/[?#]/, 1)[0]!.replace(/\/+$/, "");
    segment = decodeURIComponent(path.slice(path.lastIndexOf("/") + 1));
  } catch {
    return undefined;
  }
  const open = segment.indexOf("(");
  if (open < 0 || !segment.endsWith(")")) return undefined;
  const parts = splitOutsideQuotes(segment.slice(open + 1, -1), ",");
  if (parts.length !== properties.length) return undefined;

  const key: Record<string, unknown> = {};
  for (const part of parts) {
    const [first, ...rest] = splitOutsideQuotes(part, "=");
    const named = rest.length > 0;
    const property = named
      ? properties.find((candidate) => candidate.name === first!.trim())
      : properties.length === 1
        ? properties[0]
        : undefined;
    if (!property || Object.hasOwn(key, property.name)) return undefined;
    key[property.name] = literalValue(named ? rest.join("=") : first!, property, ctx, model);
  }
  return key;
}
