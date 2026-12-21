import { own } from "../edm/names";
import { isIdentifier } from "./text";

/**
 * Names a declaration cannot take. Atscript's: its keywords, the primitives of Atscript core and
 * the primitive namespaces of the `@atscript/db` and `@atscript/ui` plugins. JavaScript's, since a
 * declaration becomes a class of the compiled module: its reserved words, the built-in globals a
 * class would shadow there (the module itself calls `new Map()`), and the names the compiled
 * declarations import or use (`Validator`, `Partial`, …).
 */
const RESERVED = new Set([
  // Atscript
  "interface",
  "type",
  "import",
  "from",
  "export",
  "annotate",
  "as",
  "string",
  "number",
  "decimal",
  "long",
  "boolean",
  "null",
  "void",
  "undefined",
  "unknown",
  "phantom",
  "never",
  "true",
  "false",
  "db",
  "ui",
  // JavaScript reserved words, strict mode and modules included
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "extends",
  "finally",
  "for",
  "function",
  "if",
  "in",
  "instanceof",
  "new",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "try",
  "typeof",
  "var",
  "while",
  "with",
  "yield",
  "let",
  "static",
  "implements",
  "package",
  "private",
  "protected",
  "public",
  "arguments",
  "eval",
  // Built-in globals a module-level class would shadow
  "Object",
  "Function",
  "Array",
  "String",
  "Number",
  "Boolean",
  "Symbol",
  "BigInt",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Date",
  "RegExp",
  "Error",
  "Promise",
  "JSON",
  "Math",
  "Reflect",
  "Proxy",
  "globalThis",
  "Infinity",
  "NaN",
  "Partial",
  "Record",
  // Imported by the compiled declarations
  "TAtscriptTypeObject",
  "TAtscriptTypeComplex",
  "TAtscriptTypeFinal",
  "TAtscriptTypeArray",
  "TAtscriptAnnotatedType",
  "TAtscriptField",
  "TMetadataMap",
  "Validator",
  "TValidatorOptions",
  "AtscriptMetadata",
]);

/**
 * Whether a field cannot have this name: `constructor`, `toString`, `valueOf` and the other members
 * every JavaScript object inherits. In the class a declaration is compiled to it would redefine the
 * inherited member, and Atscript refuses it.
 */
export function isInheritedName(name: string): boolean {
  return name in Object.prototype;
}

/** `name` as an identifier: characters an identifier cannot hold become `_`. */
export function identifier(name: string): string {
  const out = name.replace(/[^\p{ID_Continue}$]/gu, "_");
  return isIdentifier(out) ? out : `_${out}`;
}

/** Turns any name into a valid, non-reserved Atscript identifier. */
export function toIdentifier(name: string): string {
  const out = identifier(name);
  return RESERVED.has(out) ? `${out}_` : out;
}

/** Hands out unique identifiers. */
export class NameRegistry {
  private readonly taken = new Set<string>();

  /** Claims the first free candidate, or the last one with a numeric suffix. */
  claim(...candidates: string[]): string {
    const names = candidates.map(toIdentifier);
    let name = names.find((n) => !this.taken.has(n));
    if (!name) {
      const base = names.at(-1)!;
      let n = 2;
      while (this.taken.has(`${base}_${n}`)) n++;
      name = `${base}_${n}`;
    }
    this.taken.add(name);
    return name;
  }
}

export interface NamedType {
  /** Qualified name: `<Namespace>.<LocalName>`. */
  name: string;
  localName: string;
}

/**
 * Names the declarations of the service's types after their local names. A local name used by
 * several types (in different schemas) is ambiguous: each of them gets its schema in front, so
 * that no type's name depends on the order the types are listed in.
 *
 * @param known names decided already, by qualified name (`ServiceModel.declarations`)
 */
export function nameTypes(
  types: NamedType[],
  registry: NameRegistry,
  known: Record<string, string> = {},
): Map<string, string> {
  const uses = new Map<string, number>();
  const names = new Map<string, string>();
  const open = types.filter(({ name }) => {
    const given = own(known, name);
    if (given !== undefined) names.set(name, registry.claim(given));
    return given === undefined;
  });
  for (const type of open) {
    const id = toIdentifier(type.localName);
    uses.set(id, (uses.get(id) ?? 0) + 1);
  }
  const ambiguous: NamedType[] = [];
  for (const type of open) {
    if (uses.get(toIdentifier(type.localName)) === 1) {
      names.set(type.name, registry.claim(type.localName));
    } else {
      ambiguous.push(type);
    }
  }
  for (const type of ambiguous) {
    const namespace = type.name.endsWith(`.${type.localName}`)
      ? type.name.slice(0, -type.localName.length - 1)
      : "";
    const last = namespace.split(".").at(-1) ?? "";
    names.set(
      type.name,
      registry.claim(`${last}_${type.localName}`, `${namespace}_${type.localName}`),
    );
  }
  return names;
}
