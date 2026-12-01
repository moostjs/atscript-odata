import { ODataQueryError } from "./errors";

/** What a translatable pattern asks for. */
export interface PatternMatch {
  kind: "eq" | "startswith" | "endswith" | "contains";
  /** The literal text to look for, regex escapes removed. */
  term: string;
  ignoreCase: boolean;
}

const META = new Set([".", "*", "+", "?", "(", ")", "[", "]", "{", "}", "|", "^", "$"]);
/** Flags that do not change what a literal pattern matches. */
const NEUTRAL_FLAGS = new Set(["i", "g", "s", "u"]);

function split(value: unknown): { source: string; flags: string } | undefined {
  if (value instanceof RegExp) {
    return { source: value.source === "(?:)" ? "" : value.source, flags: value.flags };
  }
  if (typeof value !== "string") return undefined;
  const literal = /^\/(.*)\/([a-z]*)$/s.exec(value);
  return literal ? { source: literal[1]!, flags: literal[2]! } : { source: value, flags: "" };
}

/**
 * Reads a `$regex` operand (`"/^abc/i"`, a bare pattern string, or a `RegExp`) as one of the four
 * matches OData has a function for: what atscript-ui's filters send. Accepted: an optional `^`,
 * literal text in which a regex operator is escaped with a backslash (`\.`), an optional `$`.
 *
 * @throws ODataQueryError `UNSUPPORTED_REGEX` for anything else.
 */
export function parsePattern(value: unknown, path: string): PatternMatch {
  const reject = (why: string): never => {
    const shown = value instanceof RegExp ? String(value) : JSON.stringify(value);
    throw new ODataQueryError(
      "UNSUPPORTED_REGEX",
      `"${path}": the pattern ${shown} cannot be translated to OData (${why}); only literal text, optionally anchored with ^ and $, is supported`,
      { path },
    );
  };
  const parts = split(value);
  if (!parts) return reject("not a pattern");
  for (const flag of parts.flags) {
    if (!NEUTRAL_FLAGS.has(flag)) return reject(`flag "${flag}"`);
  }

  const { source } = parts;
  const start = source.startsWith("^");
  let position = start ? 1 : 0;
  let end = false;
  let term = "";
  while (position < source.length) {
    const char = source[position]!;
    if (char === "\\") {
      const next = source[position + 1];
      if (next === undefined) return reject("a trailing backslash");
      if (/[A-Za-z0-9]/.test(next)) return reject(`the escape "\\${next}"`);
      term += next;
      position += 2;
      continue;
    }
    if (char === "$" && position === source.length - 1) {
      end = true;
      break;
    }
    if (META.has(char)) return reject(`"${char}" is a regular expression operator`);
    term += char;
    position += 1;
  }

  return {
    kind: start ? (end ? "eq" : "startswith") : end ? "endswith" : "contains",
    term,
    ignoreCase: parts.flags.includes("i"),
  };
}
