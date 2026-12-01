import { XMLParser } from "fast-xml-parser";

import { own, put } from "./names";

/** One XML element, with namespace prefixes resolved away. */
export interface XmlElement {
  /** Local name (prefix stripped). */
  name: string;
  /** Namespace URI of the element, when declared. */
  ns?: string;
  /** Namespace URIs this element brings into scope with `xmlns` attributes, whatever the prefix. */
  declares?: string[];
  /** Attributes written without a prefix. */
  attrs: Record<string, string>;
  /** `sap:*` attributes (SAP Gateway annotation namespace), by local name. */
  sap: Record<string, string>;
  /** `m:*` attributes (data services metadata namespace), by local name. */
  meta: Record<string, string>;
  /** Attributes of any other namespace, by local name. */
  ext: Record<string, string>;
  children: XmlElement[];
  /**
   * Text content exactly as written, entities decoded. Empty for an element that has child
   * elements: the whitespace around them is layout, not content.
   */
  text: string;
}

/** Namespace of the `sap:*` attributes SAP Gateway writes into v2 documents. */
export const SAP_NS = "http://www.sap.com/Protocols/SAPData";
const METADATA_NS = "http://schemas.microsoft.com/ado/2007/08/dataservices/metadata";

const ATTRIBUTES_KEY = ":@";
const TEXT_KEY = "#text";
const CDATA_KEY = "#cdata";

type RawNode = Record<string, unknown>;

/**
 * Parses an XML document into a tree of {@link XmlElement}s and returns the root element, or
 * `undefined` when the input holds no element at all.
 */
export function parseXml(xml: string): XmlElement | undefined {
  // Entities are decoded here rather than by the parser: its expansion limits are meant for DOCTYPE
  // entities and would reject a large document with many `&amp;` in labels.
  const parser = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: "",
    parseTagValue: false,
    parseAttributeValue: false,
    processEntities: false,
    // Whitespace inside a `<String>` expression is content (the separators of `odata.concat`).
    trimValues: false,
    ignoreDeclaration: true,
    ignorePiTags: true,
    cdataPropName: CDATA_KEY,
    jPath: false,
    maxNestedTags: 1000,
  });
  const BYTE_ORDER_MARK = 0xfeff;
  const raw: unknown = parser.parse(xml.charCodeAt(0) === BYTE_ORDER_MARK ? xml.slice(1) : xml);
  if (!Array.isArray(raw)) return undefined;
  for (const node of raw) {
    if (isRawNode(node)) {
      const element = toElement(node, new Map());
      if (element) return element;
    }
  }
  return undefined;
}

function isRawNode(value: unknown): value is RawNode {
  return typeof value === "object" && value !== null;
}

function toElement(node: RawNode, scope: Map<string, string>): XmlElement | undefined {
  const tag = Object.keys(node).find((key) => key !== ATTRIBUTES_KEY);
  if (tag === undefined || tag === TEXT_KEY || tag === CDATA_KEY) return undefined;

  const rawAttrs = isRawNode(node[ATTRIBUTES_KEY]) ? node[ATTRIBUTES_KEY] : {};
  let ownScope = scope;
  const declared: string[] = [];
  for (const [key, value] of Object.entries(rawAttrs)) {
    if (key !== "xmlns" && !key.startsWith("xmlns:")) continue;
    if (ownScope === scope) ownScope = new Map(scope);
    ownScope.set(key === "xmlns" ? "" : key.slice(6), textOf(value));
    declared.push(textOf(value));
  }

  const [prefix, name] = splitPrefix(tag);
  const element: XmlElement = {
    name,
    ns: ownScope.get(prefix),
    attrs: {},
    sap: {},
    meta: {},
    ext: {},
    children: [],
    text: "",
  };
  if (declared.length > 0) element.declares = declared;

  for (const [key, value] of Object.entries(rawAttrs)) {
    if (key === "xmlns" || key.startsWith("xmlns:")) continue;
    const [attrPrefix, attrName] = splitPrefix(key);
    put(attributeBucket(element, attrPrefix, ownScope), attrName, decodeEntities(textOf(value)));
  }

  const content = node[tag];
  if (Array.isArray(content)) {
    const text: string[] = [];
    for (const child of content) {
      if (!isRawNode(child)) continue;
      if (TEXT_KEY in child) {
        text.push(decodeEntities(textOf(child[TEXT_KEY])));
      } else if (CDATA_KEY in child) {
        text.push(rawText(child[CDATA_KEY]));
      } else {
        const childElement = toElement(child, ownScope);
        if (childElement) element.children.push(childElement);
      }
    }
    if (element.children.length === 0) element.text = text.join("");
  }
  return element;
}

function attributeBucket(
  element: XmlElement,
  prefix: string,
  scope: Map<string, string>,
): Record<string, string> {
  if (prefix === "") return element.attrs;
  const uri = scope.get(prefix);
  // The conventional prefixes count too: documents use them undeclared, or bound to a variant of
  // the namespace URI.
  if (uri === SAP_NS || prefix === "sap") return element.sap;
  if (uri === METADATA_NS || prefix === "m") return element.meta;
  return element.ext;
}

function splitPrefix(qname: string): [prefix: string, local: string] {
  const colon = qname.indexOf(":");
  return colon < 0 ? ["", qname] : [qname.slice(0, colon), qname.slice(colon + 1)];
}

function rawText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content.map((part) => (isRawNode(part) ? textOf(part[TEXT_KEY]) : "")).join("");
}

/** The parser is configured to leave every value a string; anything else is not text. */
function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeEntities(value: string): string {
  if (!value.includes("&")) return value;
  return value.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body.startsWith("#")) {
      const hex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return own(NAMED_ENTITIES, body) ?? match;
  });
}

/** Child elements with the given local name. */
export function childrenOf(element: XmlElement, name: string): XmlElement[] {
  return element.children.filter((child) => child.name === name);
}

/** First child element with the given local name. */
export function childOf(element: XmlElement, name: string): XmlElement | undefined {
  return element.children.find((child) => child.name === name);
}
