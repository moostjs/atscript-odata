import { walkFilter, type FilterExpr, type FilterVisitor } from "@uniqu/core";

import { ODataValueError } from "../codec/errors";
import { formatLiteral, quoteString } from "../codec/literal";
import { isNumberType, isStringType } from "../codec/types";
import { own } from "../edm/names";
import { ODataQueryError, onlyV4 } from "./errors";
import { parsePattern } from "./regex";
import {
  navigationScope,
  resolvePath,
  restrictedBy,
  type QueryEnv,
  type ResolvedPath,
  type Scope,
} from "./scope";

/**
 * A translated sub-expression, or a constant when it is statically true or false.
 *
 * - `group`: parenthesized, safe anywhere
 * - `call`: a function call, a lambda or a bare path
 * - `binary`: `a eq b`, `a in (…)`; needs parentheses under `not`
 * - `not`: `not …`
 */
type Node = boolean | { text: string; kind: "group" | "call" | "binary" | "not" };

const COMPARISON: Record<string, string> = {
  $eq: "eq",
  $ne: "ne",
  $gt: "gt",
  $gte: "ge",
  $lt: "lt",
  $lte: "le",
};

function join(children: Node[], operator: "and" | "or"): Node {
  const neutral = operator === "and";
  const parts: string[] = [];
  for (const child of children) {
    if (typeof child !== "boolean") parts.push(child.text);
    else if (child !== neutral) return child;
  }
  if (parts.length === 0) return neutral;
  if (parts.length === 1) return children.find((child) => typeof child !== "boolean")!;
  return { text: `(${parts.join(` ${operator} `)})`, kind: "group" };
}

function negate(child: Node): Node {
  if (typeof child === "boolean") return !child;
  const operand = child.kind === "binary" || child.kind === "not" ? `(${child.text})` : child.text;
  return { text: `not ${operand}`, kind: "not" };
}

/** The body of a group without its parentheses, for places that delimit it themselves. */
function unwrapped(node: Exclude<Node, boolean>): string {
  return node.kind === "group" ? node.text.slice(1, -1) : node.text;
}

/** The operand of `$exists`: anything but `false`, `"false"` and `0` asks for a value. */
function present(value: unknown): boolean {
  return !(value === false || value === "false" || value === 0);
}

/** Why a pattern on a number is refused. */
const NO_NUMBER_PATTERN = "OData cannot match a text pattern against a number";

function isFieldOperand(value: unknown): value is { $field: string } {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as { $field?: unknown }).$field === "string"
  );
}

/** Why OData cannot compare the property at all, if it cannot. */
function uncomparable(resolved: ResolvedPath): string | undefined {
  if (resolved.property?.collection) return "a collection-valued property cannot be compared";
  if (resolved.property && ["complex", "entity"].includes(resolved.property.type.kind)) {
    return "a structured property cannot be compared; filter on its members";
  }
  return undefined;
}

interface Frame {
  scope: Scope;
  /** Written in front of every path: a to-one navigation path or a lambda variable, with `/`. */
  prefix: string;
  /** Lambda nesting depth, for variable names. */
  depth: number;
}

class FilterTranslator {
  constructor(private readonly env: QueryEnv) {}

  translate(filter: FilterExpr | undefined, frame: Frame): Node {
    if (!filter) return true;
    this.refuseLists(filter, frame);
    const visitor: FilterVisitor<Node> = {
      comparison: (field, op, value) => this.comparison(frame, field, op, value),
      and: (children) => join(children, "and"),
      or: (children) => join(children, "or"),
      not: (child) => negate(child ?? true),
      relation: (field, op, operand) => this.relation(frame, field, op, operand),
    };
    return walkFilter(filter, visitor) ?? true;
  }

  /**
   * A list as a field's value (`{ Status: ["O", "C"] }`), refused before the walk: uniqu's walker
   * would read it as an operator object, with operators `"0"`, `"1"`, …. A property OData cannot
   * compare at all keeps that refusal, from the walk.
   */
  private refuseLists(filter: FilterExpr, frame: Frame): void {
    for (const [key, value] of Object.entries(filter)) {
      if (key === "$and" || key === "$or" || key === "$not") {
        for (const child of [value].flat()) {
          if (child && typeof child === "object") this.refuseLists(child as FilterExpr, frame);
        }
      } else if (Array.isArray(value)) {
        const resolved = this.resolve(frame, key);
        if (resolved.navigation || uncomparable(resolved)) continue;
        throw new ODataQueryError(
          "INVALID_VALUE",
          `"${resolved.label}": a list is no filter value; use "$in" to match one of several`,
          { path: resolved.label },
        );
      }
    }
  }

  private resolve(frame: Frame, field: string): ResolvedPath {
    const resolved = resolvePath(frame.scope, field, this.env);
    const set = restrictedBy(resolved, "nonFilterable");
    if (set || resolved.property?.filterable === false) {
      throw new ODataQueryError(
        "NOT_FILTERABLE",
        `"${resolved.label}" cannot be used in a filter${set ? ` on ${set.name}` : ""}`,
        { path: resolved.label },
      );
    }
    return resolved;
  }

  private literal(resolved: ResolvedPath, value: unknown): string {
    if (value === undefined) {
      throw new ODataQueryError("INVALID_VALUE", `"${resolved.label}": no value to compare with`, {
        path: resolved.label,
      });
    }
    try {
      return formatLiteral(value, resolved.property!, this.env.ctx, this.env.model);
    } catch (error) {
      if (!(error instanceof ODataValueError)) throw error;
      throw new ODataQueryError("INVALID_VALUE", `"${resolved.label}": ${error.message}`, {
        path: resolved.label,
        cause: error,
      });
    }
  }

  private comparison(frame: Frame, field: string, op: string, value: unknown): Node {
    const resolved = this.resolve(frame, field);
    const path = `${frame.prefix}${resolved.odata}`;
    const unsupported = (why: string): ODataQueryError =>
      new ODataQueryError("UNSUPPORTED_FILTER", `"${resolved.label}": ${why}`, {
        path: resolved.label,
      });

    if (resolved.navigation) return this.navigationNullCheck(resolved, path, op, value);
    const why = uncomparable(resolved);
    if (why) throw unsupported(why);

    if (op === "$field" || isFieldOperand(value)) {
      const other = this.resolve(
        frame,
        op === "$field" ? String(value) : (value as { $field: string }).$field,
      );
      const operator = op === "$field" ? "eq" : own(COMPARISON, op);
      if (!operator || other.navigation) {
        throw unsupported(`"${op}" cannot compare two properties`);
      }
      return { text: `${path} ${operator} ${frame.prefix}${other.odata}`, kind: "binary" };
    }

    switch (op) {
      case "$eq":
      case "$ne":
        if (value instanceof RegExp) {
          const match = this.pattern(resolved, path, value);
          return op === "$eq" ? match : negate(match);
        }
        break;
      case "$gt":
      case "$gte":
      case "$lt":
      case "$lte":
        if (value === null) {
          throw new ODataQueryError(
            "INVALID_VALUE",
            `"${resolved.label}": "${op}" cannot compare with null`,
            { path: resolved.label },
          );
        }
        break;
      case "$in":
      case "$nin":
        return this.membership(resolved, path, op, value);
      case "$exists":
        return this.exists(resolved, path, present(value));
      case "$regex":
        return this.pattern(resolved, path, value);
      case "$integerRegex":
        // What Atscript DB hands an adapter for a `$regex` on a whole number.
        throw unsupported(NO_NUMBER_PATTERN);
      default:
        throw unsupported(`the operator "${op}" has no OData equivalent`);
    }
    return { text: `${path} ${COMPARISON[op]} ${this.literal(resolved, value)}`, kind: "binary" };
  }

  private membership(resolved: ResolvedPath, path: string, op: string, value: unknown): Node {
    if (!Array.isArray(value)) {
      throw new ODataQueryError("INVALID_VALUE", `"${resolved.label}": "${op}" needs a list`, {
        path: resolved.label,
      });
    }
    const literals = [...new Set(value.map((item) => this.literal(resolved, item)))];
    const negated = op === "$nin";
    if (literals.length === 0) return negated;
    if (literals.length === 1) {
      return { text: `${path} ${negated ? "ne" : "eq"} ${literals[0]}`, kind: "binary" };
    }
    const [operator, glue] = negated ? ["ne", "and"] : ["eq", "or"];
    return {
      text: `(${literals.map((literal) => `${path} ${operator} ${literal}`).join(` ${glue} `)})`,
      kind: "group",
    };
  }

  private exists(resolved: ResolvedPath, path: string, present: boolean): Node {
    const emptyIsNull =
      this.env.ctx.dialect.emptyStringIsNull &&
      resolved.property !== undefined &&
      isStringType(resolved.property.type, this.env.model);
    if (!emptyIsNull) return { text: `${path} ${present ? "ne" : "eq"} null`, kind: "binary" };
    return present
      ? { text: `(${path} ne '' and ${path} ne null)`, kind: "group" }
      : { text: `(${path} eq '' or ${path} eq null)`, kind: "group" };
  }

  private pattern(resolved: ResolvedPath, path: string, value: unknown): Node {
    const type = resolved.property?.type;
    if (type && !isStringType(type, this.env.model)) {
      const why = isNumberType(type, this.env.model)
        ? NO_NUMBER_PATTERN
        : "a pattern can only be matched against a string property";
      throw new ODataQueryError("UNSUPPORTED_REGEX", `"${resolved.label}": ${why}`, {
        path: resolved.label,
      });
    }
    const match = parsePattern(value, resolved.label);
    let operand = path;
    let term = quoteString(match.term);
    if (match.ignoreCase) {
      if (this.env.ctx.dialect.caseInsensitive === "tolower") {
        operand = `tolower(${path})`;
        term = `tolower(${term})`;
      } else if (resolved.property?.upperCase) {
        term = quoteString(match.term.toUpperCase());
      }
    }
    switch (match.kind) {
      case "eq":
        return { text: `${operand} eq ${term}`, kind: "binary" };
      case "startswith":
        return { text: `startswith(${operand},${term})`, kind: "call" };
      case "endswith":
        return { text: `endswith(${operand},${term})`, kind: "call" };
      default:
        return this.env.ctx.version === "v2"
          ? { text: `substringof(${term},${operand})`, kind: "call" }
          : { text: `contains(${operand},${term})`, kind: "call" };
    }
  }

  /** `Nav eq null` / `Nav ne null` on a to-one navigation; nothing else compares a navigation. */
  private navigationNullCheck(
    resolved: ResolvedPath,
    path: string,
    op: string,
    value: unknown,
  ): Node {
    let wanted: boolean | undefined;
    if (op === "$exists") wanted = present(value);
    else if (value === null && (op === "$eq" || op === "$ne")) wanted = op === "$ne";
    if (wanted === undefined || resolved.navigation!.collection) {
      throw new ODataQueryError(
        "UNSUPPORTED_FILTER",
        `"${resolved.label}" is a navigation property; filter on a property of its target or use a $some / $none predicate`,
        { path: resolved.label },
      );
    }
    this.requireV4(resolved, "A null check on a navigation property");
    return { text: `${path} ${wanted ? "ne" : "eq"} null`, kind: "binary" };
  }

  private requireV4(resolved: ResolvedPath, what: string): void {
    if (this.env.ctx.version === "v2") throw onlyV4(resolved.label, what);
  }

  private relation(frame: Frame, field: string, op: string, operand: FilterExpr): Node {
    const resolved = this.resolve(frame, field);
    const { navigation } = resolved;
    if (!navigation) {
      throw new ODataQueryError(
        "UNSUPPORTED_FILTER",
        `"${resolved.label}": "${op}" needs a navigation property`,
        { path: resolved.label },
      );
    }
    this.requireV4(resolved, `A relational predicate ("${op}")`);
    const path = `${frame.prefix}${resolved.odata}`;
    const target = navigationScope(
      resolved.parent,
      navigation,
      navigation.name,
      "path",
      this.env.model,
    );

    if (navigation.collection) {
      const variable = frame.depth === 0 ? "d" : `d${frame.depth}`;
      const inner = this.translate(operand, {
        scope: target,
        prefix: `${variable}/`,
        depth: frame.depth + 1,
      });
      const matches: Node =
        inner === false
          ? false
          : {
              text:
                inner === true ? `${path}/any()` : `${path}/any(${variable}:${unwrapped(inner)})`,
              kind: "call",
            };
      return op === "$some" ? matches : negate(matches);
    } else {
      const inner = this.translate(operand, { ...frame, scope: target, prefix: `${path}/` });
      if (inner === true) {
        return { text: `${path} ${op === "$some" ? "ne" : "eq"} null`, kind: "binary" };
      }
      // A related entity that matches: the path's own condition would also hold without one
      // (`null ne 'X'` is true), so it is guarded; `$none` is its negation, as `$not` of `$some`.
      const matches = join([{ text: `${path} ne null`, kind: "binary" }, inner], "and");
      return op === "$some" ? matches : negate(matches);
    }
  }
}

/**
 * Translates a filter into a `$filter` expression.
 *
 * @returns the expression, or a constant when the filter is statically decided: `true` when it
 * restricts nothing, `false` when it can match no entity (an empty `$in`, a contradiction).
 */
export function evaluateFilter(
  filter: FilterExpr | undefined,
  scope: Scope,
  env: QueryEnv,
): string | boolean {
  const node = new FilterTranslator(env).translate(filter, { scope, prefix: "", depth: 0 });
  return typeof node === "boolean" ? node : node.text;
}

/**
 * As {@link evaluateFilter}, for the filter of a read, or of the expansion `expansion` (its
 * caller-side path) of one.
 *
 * @returns the expression; `undefined` when the filter restricts nothing.
 * @throws ODataQueryError `MATCHES_NOTHING`, with the expansion's path, when the filter is false
 * for every entity.
 */
export function translateFilter(
  filter: FilterExpr | undefined,
  scope: Scope,
  env: QueryEnv,
  expansion?: string,
): string | undefined {
  const result = evaluateFilter(filter, scope, env);
  if (result === false) {
    const subject =
      expansion === undefined ? "The filter" : `The filter of the expansion "${expansion}"`;
    throw new ODataQueryError(
      "MATCHES_NOTHING",
      `${subject} can never match (an empty $in, or a contradiction)`,
      { path: expansion },
    );
  }
  return result === true ? undefined : result;
}
