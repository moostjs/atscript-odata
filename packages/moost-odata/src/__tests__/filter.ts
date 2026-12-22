/** The operands of an operator of a `$filter`, outside parentheses. */
function parts(text: string, by: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")") depth--;
    else if (depth === 0 && text.startsWith(by, i)) {
      found.push(text.slice(from, i));
      from = i + by.length;
    }
  }
  return [...found, text.slice(from)];
}

/**
 * Whether a row matches a `$filter` of comparisons with `eq` and `ne`, `and`, `or`, `not` and
 * parentheses, for a fake service. `read` gives the value at a path of the row
 * (`Order/RegionCode`), `null` or `undefined` when there is none.
 */
export function matches(filter: string, read: (path: string) => unknown): boolean {
  const any = parts(filter, " or ");
  if (any.length > 1) return any.some((part) => matches(part, read));
  const all = parts(filter, " and ");
  if (all.length > 1) return all.every((part) => matches(part, read));
  if (filter.startsWith("not ")) return !matches(filter.slice(4), read);
  if (filter.startsWith("(")) return matches(filter.slice(1, -1), read);
  const comparison = /^([\w/]+) (eq|ne) (.+)$/.exec(filter);
  if (!comparison) throw new Error(`The fake service cannot read "${filter}"`);
  const [, path, op, literal] = comparison;
  const value = read(path!);
  const wanted = literal!.replace(/^'(.*)'$/, "$1");
  const equal =
    value === null || value === undefined ? wanted === "null" : String(value as string) === wanted;
  return equal === (op === "eq");
}
