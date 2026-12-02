import type { AnnotationMap, AnnotationValue } from "./model";
import type { NameResolver } from "./names";
import { childOf, type XmlElement } from "./xml";

const PATH_KINDS = new Set([
  "Path",
  "PropertyPath",
  "NavigationPropertyPath",
  "AnnotationPath",
  "ModelElementPath",
]);

/** Constant expressions whose value is kept as the string written. */
const STRING_CONSTANTS = new Set([
  "String",
  "Binary",
  "Date",
  "DateTimeOffset",
  "Duration",
  "Guid",
  "TimeOfDay",
]);

/**
 * Reads the `<Annotation>` children of an element into `into`, keyed the CSDL JSON way:
 * `@<Namespace>.<Term>[#Qualifier]`. An annotation nested in another one is keyed
 * `@Outer.Term@Inner.Term`.
 *
 * @param defaultQualifier the `Qualifier` of an enclosing `<Annotations>` element.
 */
export function readAnnotations(
  element: XmlElement,
  names: NameResolver,
  into: AnnotationMap,
  defaultQualifier?: string,
): void {
  collectAnnotations(element, names, into, "", defaultQualifier);
}

function collectAnnotations(
  element: XmlElement,
  names: NameResolver,
  into: AnnotationMap,
  prefix: string,
  defaultQualifier?: string,
): void {
  for (const child of element.children) {
    if (child.name !== "Annotation") continue;
    const term = child.attrs.Term;
    if (!term) continue;
    const qualifier = child.attrs.Qualifier ?? defaultQualifier;
    const key = `${prefix}@${names.name(term.trim())}${qualifier ? `#${qualifier}` : ""}`;
    into[key] = readValue(child, names);
    collectAnnotations(child, names, into, key);
  }
}

/**
 * The value of an element that carries an expression either as an attribute (`String="…"`,
 * `Path="…"`, …) or as a child element: `Annotation`, `PropertyValue`. With neither, the value
 * is `true` (a tagging term).
 */
function readValue(element: XmlElement, names: NameResolver): AnnotationValue {
  for (const [attribute, value] of Object.entries(element.attrs)) {
    const constant = readConstant(attribute, value, names);
    if (constant !== undefined) return constant;
  }
  const expression = element.children.find((child) => child.name !== "Annotation");
  return expression ? readExpression(expression, names) : true;
}

function readConstant(
  kind: string,
  text: string,
  names: NameResolver,
): AnnotationValue | undefined {
  if (STRING_CONSTANTS.has(kind)) return text;
  if (PATH_KINDS.has(kind)) return { [`$${kind}`]: names.path(text) };
  switch (kind) {
    case "Bool":
      return text.toLowerCase() === "true";
    case "Int":
      return readInteger(text);
    case "Decimal":
    case "Float":
      return readNumber(text);
    case "EnumMember":
      return readEnumMembers(text);
    default:
      return undefined;
  }
}

function readExpression(element: XmlElement, names: NameResolver): AnnotationValue {
  const kind = element.name;
  // Only a string constant keeps its surrounding whitespace.
  const text = kind === "String" ? element.text : element.text.trim();
  const constant = readConstant(kind, text, names);
  if (constant !== undefined) return constant;

  if (kind === "Collection") return operands(element, names);
  if (kind === "Record") return readRecord(element, names);
  if (kind === "Null" && !childOf(element, "Annotation")) return null;

  // A dynamic expression (`Apply`, `If`, an operator, ...), which nothing reads: its operands,
  // or its text, are kept under its name. An annotated `Null` is kept the same way, as `null`.
  let value: AnnotationValue = null;
  if (kind !== "Null") {
    const children = operands(element, names);
    value = children.length > 0 ? children : text;
  }
  const result: AnnotationMap = { [`$${kind}`]: value };
  collectAnnotations(element, names, result, "");
  return result;
}

function operands(element: XmlElement, names: NameResolver): AnnotationValue[] {
  return element.children
    .filter((child) => child.name !== "Annotation")
    .map((child) => readExpression(child, names));
}

function readRecord(element: XmlElement, names: NameResolver): AnnotationMap {
  const record: AnnotationMap = {};
  if (element.attrs.Type) record["@type"] = names.type(element.attrs.Type);
  for (const child of element.children) {
    if (child.name !== "PropertyValue") continue;
    const property = child.attrs.Property;
    if (!property || property === "__proto__") continue;
    record[property] = readValue(child, names);
    collectAnnotations(child, names, record, property);
  }
  collectAnnotations(element, names, record, "");
  return record;
}

function readInteger(text: string): number | string {
  const value = Number(text);
  return /^[+-]?\d+$/.test(text.trim()) && Number.isSafeInteger(value) ? value : text;
}

/**
 * A number when it survives the conversion exactly enough; otherwise the text (`INF`, `NaN`, long
 * decimals, `1e400` beyond a JS number).
 */
function readNumber(text: string): number | string {
  const trimmed = text.trim();
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) return text;
  const significantDigits = trimmed
    .replace(/[eE].*$/, "")
    .replace(/\D/g, "")
    .replace(/^0+/, "");
  const value = Number(trimmed);
  return significantDigits.length > 15 || !Number.isFinite(value) ? text : value;
}

/** `Namespace.Type/Member Namespace.Type/Other` → `Member Other`. */
function readEnumMembers(text: string): string {
  return text
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((member) => member.slice(member.lastIndexOf("/") + 1))
    .join(" ");
}
