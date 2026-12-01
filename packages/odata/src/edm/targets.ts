import { detachedMap, type OperationEntry, type ParseContext } from "./context";
import { readAnnotations } from "./expression";
import type { AnnotationMap } from "./model";
import { localNameOf, own } from "./names";
import { childrenOf, type XmlElement } from "./xml";

interface Target {
  /** Qualified name of the first path segment, without an operation signature. */
  name: string;
  /** Parameter types of an operation overload: `Name(Type,Type)`. */
  signature?: string[];
  /** Path segments after the first one. */
  rest: string[];
  /** The whole target, aliases resolved. */
  path: string;
}

/**
 * Applies the `<Annotations Target="…">` blocks of a schema to the model elements they name. A
 * block whose target is not an element of the model is kept in `ctx.detached`.
 */
export function attachAnnotationBlocks(schema: XmlElement, ctx: ParseContext): void {
  for (const block of childrenOf(schema, "Annotations")) {
    const annotations: AnnotationMap = {};
    readAnnotations(block, ctx.names, annotations, block.attrs.Qualifier);
    const target = parseTarget(block.attrs.Target ?? "", ctx);
    const maps = findTargets(target, ctx);
    if (maps.length === 0) {
      Object.assign(detachedMap(ctx, target.path), annotations);
      if (isUnexpectedlyUnresolved(target, ctx)) {
        ctx.warn(
          "unresolved-annotation-target",
          `Annotation target "${target.path}" names no element of this document`,
        );
      }
      continue;
    }
    maps.forEach((map, index) => {
      Object.assign(map, index === 0 ? annotations : structuredClone(annotations));
    });
  }
}

function parseTarget(raw: string, ctx: ParseContext): Target {
  const { names } = ctx;
  const target = raw.trim();
  const close = target.lastIndexOf(")");
  const slash = target.indexOf("/", Math.max(close, 0));
  const head = slash < 0 ? target : target.slice(0, slash);
  const rest =
    slash < 0
      ? []
      : target
          .slice(slash + 1)
          .split("/")
          .map((segment) => names.path(segment));

  const open = head.indexOf("(");
  if (open < 0 || close < open) {
    const name = resolveHead(head, ctx);
    return { name, rest, path: [name, ...rest].join("/") };
  }
  const name = resolveHead(head.slice(0, open), ctx);
  const signature = head
    .slice(open + 1, close)
    .split(",")
    .map((type) => type.trim())
    .filter(Boolean)
    .map((type) => names.type(type));
  return { name, signature, rest, path: [`${name}(${signature.join(",")})`, ...rest].join("/") };
}

function resolveHead(head: string, ctx: ParseContext): string {
  const schema = ctx.schemaAliases.get(head);
  if (schema !== undefined) return schema;
  const resolved = ctx.names.name(head);
  const [container] = ctx.containers;
  if (container === undefined || ctx.containers.size !== 1) return resolved;
  if (ctx.containers.has(resolved) || isDeclared(resolved, ctx)) return resolved;
  // SAP Gateway targets its container as `<Namespace>.<Namespace>_Entities`, and some services
  // keep the container in another schema than the one the target is qualified with. A name in
  // one of this document's namespaces that matches either way means the container.
  const dot = resolved.lastIndexOf(".");
  const namespace = resolved.slice(0, Math.max(dot, 0));
  const local = resolved.slice(dot + 1);
  if (!ctx.schemaNamespaces.has(namespace)) return resolved;
  return local === localNameOf(container) || local === `${namespace}_Entities`
    ? container
    : resolved;
}

function isDeclared(name: string, ctx: ParseContext): boolean {
  return ctx.kinds.has(name) || ctx.operations.some((entry) => entry.model.name === name);
}

function findTargets(target: Target, ctx: ParseContext): AnnotationMap[] {
  const { model } = ctx;
  const [first, second] = target.rest;

  const structured = own(model.entityTypes, target.name) ?? own(model.complexTypes, target.name);
  if (structured) {
    if (first === undefined) return [structured.annotations];
    if (second !== undefined) return [];
    const member = own(structured.properties, first) ?? own(structured.navigations, first);
    return member ? [member.annotations] : [];
  }

  const simple = own(model.enumTypes, target.name) ?? own(model.typeDefinitions, target.name);
  // Enum members have no annotation map of their own: they stay detached.
  if (simple) return first === undefined ? [simple.annotations] : [];

  if (ctx.containers.has(target.name)) return containerTargets(target.rest, ctx);

  const overloads = matchOverloads(
    ctx.operations.filter((entry) => entry.model.name === target.name),
    target.signature,
  );
  if (overloads.length > 0) {
    if (first === undefined) return overloads.map((entry) => entry.model.annotations);
    if (second !== undefined) return [];
    return parameterTargets(overloads, first);
  }

  // CSDL 4.01 lets an annotation target the schema itself, by namespace or alias.
  if (first === undefined && ctx.schemaNamespaces.has(target.name)) return [model.annotations];
  return [];
}

function containerTargets(rest: string[], ctx: ParseContext): AnnotationMap[] {
  const { model } = ctx;
  const [first, second, third] = rest;
  if (first === undefined) return [model.annotations];
  const set = own(model.entitySets, first) ?? own(model.singletons, first);
  if (set) return second === undefined ? [set.annotations] : [];

  const imported = ctx.operations.filter((entry) => entry.model.importName === first);
  if (second === undefined) return imported.map((entry) => entry.model.annotations);
  return third === undefined ? parameterTargets(imported, second) : [];
}

function parameterTargets(entries: OperationEntry[], parameter: string): AnnotationMap[] {
  return entries.flatMap((entry) => {
    const found = entry.model.parameters.find((item) => item.name === parameter);
    return found ? [found.annotations] : [];
  });
}

/**
 * Picks the overloads an operation target means. A function overload is identified by all its
 * parameter types, an action overload by its binding parameter type alone, and a target with no
 * signature means every overload.
 */
function matchOverloads(candidates: OperationEntry[], signature?: string[]): OperationEntry[] {
  if (!signature) return candidates;
  const exact = candidates.filter(
    (entry) =>
      entry.signature.length === signature.length &&
      entry.signature.every((type, index) => type === signature[index]),
  );
  if (exact.length > 0) return exact;
  const byBinding = candidates.filter(
    (entry) => (entry.model.bound ? entry.signature[0] : undefined) === signature[0],
  );
  return byBinding.length > 0 ? byBinding : candidates;
}

/**
 * A target inside one of this document's own namespaces should have resolved, unless it names
 * something the model deliberately keeps detached (enum member, return type, binding parameter).
 */
function isUnexpectedlyUnresolved(target: Target, ctx: ParseContext): boolean {
  const local = [...ctx.schemaNamespaces].some((namespace) =>
    target.name.startsWith(`${namespace}.`),
  );
  if (!local) return false;
  if (own(ctx.model.enumTypes, target.name) && target.rest.length === 1) return false;
  const isOperation = ctx.operations.some((entry) => entry.model.name === target.name);
  return !(isOperation && target.rest.length === 1);
}
