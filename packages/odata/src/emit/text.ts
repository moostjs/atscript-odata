/**
 * Atscript string literals are raw: nothing is unescaped, a literal ends at its quote character or
 * at a line break, and a backslash before the closing quote keeps the literal open. So some texts
 * cannot be written at all. `printableText` maps any text to one that can, and `quoteText` writes
 * it. The plan stores printable text only, so both emitters produce the same value.
 */

const IDENTIFIER = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u;

/** Whether `name` can be written as a bare Atscript identifier. */
export function isIdentifier(name: string): boolean {
  return IDENTIFIER.test(name);
}

function trailingBackslashes(text: string): number {
  return /\\+$/.exec(text)?.[0].length ?? 0;
}

/** Whether an Atscript string literal can hold `text` exactly. */
export function isPrintableText(text: string): boolean {
  return (
    !/[\r\n\u2028\u2029]/.test(text) &&
    !(text.includes("'") && text.includes('"')) &&
    trailingBackslashes(text) % 2 === 0
  );
}

/**
 * The nearest text an Atscript string literal can hold: white space runs become one space, double
 * quotes become single ones when the text has both, and an unpaired trailing backslash is dropped.
 */
export function printableText(text: string): string {
  let out = text.replace(/\s+/g, " ").trim();
  if (out.includes("'") && out.includes('"')) out = out.replaceAll('"', "'");
  while (trailingBackslashes(out) % 2 === 1) out = out.slice(0, -1).trimEnd();
  return out;
}

/** Writes a printable text as an Atscript string literal. */
export function quoteText(text: string): string {
  if (!isPrintableText(text)) {
    throw new Error(
      `Text cannot be written as an Atscript string literal: ${JSON.stringify(text)}`,
    );
  }
  return text.includes("'") ? `"${text}"` : `'${text}'`;
}
