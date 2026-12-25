import type { TAtscriptAnnotatedType, TAtscriptTypeObject } from "@atscript/typescript/utils";

import { structuredMembers } from "./codec/types";
import { draftMembers } from "./draft/members";
import type { PropertyModel, ServiceModel } from "./edm/model";
import { isObject, own } from "./edm/names";
import { propertyProblem } from "./emit/untyped";
import { VERSION_TOKEN } from "./emit/version-token";

/**
 * What an annotated type declares of an entity. A service returns more than that: properties a
 * hand-written type or an external view does not have, ones the app left out with `@db.ignore`,
 * undeclared ones of an open type. The hosts ask for and hand on what is declared.
 */
export interface DeclaredFields {
  /**
   * The stored fields by name: with the fields of a nested object (or of the items of a
   * collection of them), `null` for a value handed on whole.
   */
  readonly fields: ReadonlyMap<string, DeclaredFields | null>;
  /** The navigations by name, each with the fields of its target type. */
  readonly relations: ReadonlyMap<string, DeclaredFields>;
  /** The names left out by annotation: `@db.ignore`, and the ones `declaredFields` was given. */
  readonly hidden: ReadonlySet<string>;
  /**
   * The nested objects a row may lack that hold a hidden field, at any depth: optional ones, and
   * those inside an optional one. A row goes without one that shows nothing ({@link keepDeclared}).
   */
  readonly veiled: ReadonlySet<string>;
}

type Node = TAtscriptAnnotatedType;
type Row = Record<string, unknown>;

const IGNORED = "db.ignore";
const HOST_COMPUTED = "db.compute.host";
const RELATION_KEYS = ["db.rel.to", "db.rel.from", "db.rel.via", "db.rel.store"];

/** Whether a member is a stored field: no relation, not `@db.ignore`, not computed by the host. */
export function isStoredField(node: Node): boolean {
  const metadata = node.metadata as ReadonlyMap<string, unknown>;
  return ![HOST_COMPUTED, IGNORED, ...RELATION_KEYS].some((key) => metadata.has(key));
}

/** The interface a node holds, itself or as the items of an array; `undefined` for a value. */
function interfaceOf(node: Node): TAtscriptTypeObject | undefined {
  const def = node.type;
  if (def.kind === "array") return interfaceOf(def.of);
  return def.kind === "object" ? (def as TAtscriptTypeObject) : undefined;
}

/**
 * The fields a type declares, without the `@db.ignore` ones and those any annotation of `sealed`
 * (`db.writeOnly`) is on. Read from the type when first asked for, nested types and relations
 * each in turn (a type graph is cyclic): ask once a live source has rebuilt its types.
 */
export function declaredFields(type: Node, sealed: readonly string[] = []): DeclaredFields {
  const hiding = [IGNORED, ...sealed];
  /** By the interface; apart from it, as it is inside an optional object. */
  const known = [false, true].map(() => new Map<TAtscriptTypeObject, DeclaredFields>());
  const collect = (def: TAtscriptTypeObject, inOptional: boolean) => {
    const optional = new Set<string>();
    const fields = new Map<string, DeclaredFields | null>();
    const relations = new Map<string, DeclaredFields>();
    const hidden = new Set<string>();
    for (const [name, node] of def.props) {
      const metadata = node.metadata as ReadonlyMap<string, unknown>;
      // A host-computed field is filled after the read: nothing the service sends is it.
      if (metadata.has(HOST_COMPUTED)) continue;
      if (hiding.some((key) => metadata.has(key))) {
        hidden.add(name);
        continue;
      }
      const nested = interfaceOf(node);
      if (!RELATION_KEYS.some((key) => metadata.has(key))) {
        const lacking = node.type.kind === "object" && (inOptional || node.optional === true);
        fields.set(name, nested ? open(nested, lacking) : null);
        if (lacking) optional.add(name);
      } else if (nested) relations.set(name, open(nested));
    }
    return { fields, relations, hidden, optional };
  };
  const open = (def: TAtscriptTypeObject, inOptional = false): DeclaredFields => {
    const opened = known[Number(inOptional)]!;
    let found = opened.get(def);
    if (!found) {
      let parts: ReturnType<typeof collect> | undefined;
      const read = () => (parts ??= collect(def, inOptional));
      let veiled: ReadonlySet<string> | undefined;
      found = {
        get fields() {
          return read().fields;
        },
        get relations() {
          return read().relations;
        },
        get hidden() {
          return read().hidden;
        },
        get veiled() {
          const { optional, fields } = read();
          return (veiled ??= new Set(
            [...optional].filter((name) => hidesFields(fields.get(name)!)),
          ));
        },
      };
      opened.set(def, found);
    }
    return found;
  };
  const def = interfaceOf(type);
  if (def) return open(def);
  return { fields: new Map(), relations: new Map(), hidden: new Set(), veiled: new Set() };
}

/**
 * Takes the objects a row may lack that hold a hidden field out of it when they show nothing:
 * `{}` beside a `null` or a missing one would tell that the hidden field has a value.
 */
function dropVeiled(row: Row, { veiled }: DeclaredFields): void {
  for (const name of veiled) {
    const value = row[name];
    if (value === null || (isObject(value) && Object.keys(value).length === 0)) delete row[name];
  }
}

/**
 * Takes out of a row, or of rows, in place, every member `declared` does not hold, in nested
 * objects and collections too, and an optional object that holds a hidden field and shows nothing
 * without it (`null` too). The version token stays.
 *
 * @param expanded the navigations read with the rows, kept as they are (their rows are another
 * read's to cut); any other goes. Without it every declared navigation stays, its rows cut by its
 * target type.
 */
export function keepDeclared(
  value: unknown,
  declared: DeclaredFields,
  expanded?: readonly string[],
): void {
  if (Array.isArray(value)) {
    for (const item of value) keepDeclared(item, declared, expanded);
    return;
  }
  if (!isObject(value)) return;
  const { fields, relations } = declared;
  for (const name of Object.keys(value)) {
    const nested = fields.get(name);
    if (nested) keepDeclared(value[name], nested);
    if (nested !== undefined || name === VERSION_TOKEN || expanded?.includes(name)) continue;
    const related = expanded ? undefined : relations.get(name);
    if (related) keepDeclared(value[name], related);
    else delete value[name];
  }
  dropVeiled(value, declared);
}

/**
 * Takes the fields `declared` names as hidden out of a row, or of rows, in place, at any depth,
 * and an optional object that shows nothing without them, as {@link keepDeclared} does.
 *
 * @param payload the rows are written: an object stays as the caller gave it, `null` clears one
 */
export function dropHidden(value: unknown, declared: DeclaredFields, payload = false): void {
  if (Array.isArray(value)) {
    for (const item of value) dropHidden(item, declared, payload);
    return;
  }
  if (!isObject(value)) return;
  for (const name of declared.hidden) delete (value as Row)[name];
  for (const nested of [declared.fields, declared.relations]) {
    for (const [name, inner] of nested) {
      if (inner && value[name]) dropHidden(value[name], inner, payload);
    }
  }
  if (!payload) dropVeiled(value, declared);
}

/** Whether a field is hidden anywhere a row of the type can reach: nested, or related. */
export function hidesFields(declared: DeclaredFields, seen = new Set<DeclaredFields>()): boolean {
  if (seen.has(declared)) return false;
  seen.add(declared);
  if (declared.hidden.size > 0) return true;
  return [...declared.fields.values(), ...declared.relations.values()].some(
    (inner) => inner !== null && hidesFields(inner, seen),
  );
}

/**
 * What a read without `$select` asks for when the type leaves properties of the entity out: the
 * properties it declares, in its order. `undefined` when it leaves none out: the read asks for
 * everything, as a generated type's does. Only whole properties count: a complex one the type
 * declares in part is asked for whole (which tells an absent one from one without the declared
 * members) and cut after the read ({@link keepDeclared}).
 *
 * @param leftOut `hidden`: only a field hidden by annotation counts as left out; `undeclared`: also
 * a property the type does not have, but for those the generator never emits.
 */
export function declaredSelect(
  declared: DeclaredFields,
  model: ServiceModel,
  entityType: string,
  leftOut: "hidden" | "undeclared",
): string[] | undefined {
  const properties = structuredMembers(entityType, "entity", model)?.properties;
  if (!properties) return undefined;
  const { fields, hidden } = declared;
  const machinery = draftMembers(model, entityType)?.hidden;
  const lacks = (property: PropertyModel): boolean => {
    const { name } = property;
    if (fields.has(name)) return false;
    if (hidden.has(name)) return true;
    // One the generator emits nothing for is missing in every type: the app left nothing out.
    if (leftOut === "hidden" || machinery?.has(name)) return false;
    return propertyProblem(property, model) === undefined;
  };
  if (!Object.values(properties).some(lacks)) return undefined;
  return [...fields.keys()].filter((name) => own(properties, name) !== undefined);
}
