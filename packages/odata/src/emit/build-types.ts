import {
  $ak,
  $nr,
  defineAnnotatedType,
  isAnnotatedType,
  registerUserText,
  type TAnnotatedTypeHandle,
  type TAtscriptAnnotatedType,
} from "@atscript/typescript/utils";

import type { ServiceModel } from "../edm/model";
import { ANNOTATIONS, annotationDef, annotationValue, type AnnotationDef } from "./annotations";
import { planService } from "./plan";
import { PLAN_PRIMITIVES } from "./primitives";
import type {
  PlanAlias,
  PlanAnnotation,
  PlanInterface,
  PlanOptions,
  PlanProp,
  PlanType,
  ServicePlan,
} from "./types";

/** The types of a plan by declaration name, aliases first, in plan order. */
export type BuiltTypes = Record<string, TAtscriptAnnotatedType>;

/** Options of {@link buildTypes}. */
export interface BuildTypesOptions {
  /**
   * Existing declarations to build into, by name: the classes of a compiled module. A declaration
   * of the plan with an annotated type of its name here is rebuilt in place, as the compiled
   * module fills its classes (the same object, its own metadata dropped); one without gets a new
   * object. References between declarations then point to these objects.
   */
  into?: Record<string, unknown>;
}

/**
 * Tells the Atscript runtime how the annotations a plan may hold behave across references: which
 * are concatenated (`append`), which stay on the annotated node (`passedWhenReferred: false`) and
 * which hold user-facing text. A compiled module does the same in its first statements. The
 * registries are global to the runtime and the calls idempotent.
 */
function registerAnnotations(): void {
  const append: string[] = [];
  const notReferred: string[] = [];
  for (const [key, def] of Object.entries<AnnotationDef>(ANNOTATIONS)) {
    if (def.append) append.push(key);
    if (!def.passedWhenReferred) notReferred.push(key);
    const texts = def.args.filter((arg) => arg.userText).map((arg) => arg.name);
    if (texts.length === 0) continue;
    if (def.shape === "object") registerUserText(key, texts);
    else registerUserText(key);
  }
  $ak(...append);
  $nr(...notReferred);
}

/** A node typed by a chain reference (`Customer.Id`), filled once its target exists. */
interface PendingChain {
  handle: TAnnotatedTypeHandle;
  target: string;
  path: string[];
  /** For error messages. */
  where: string;
  state: "waiting" | "resolving" | "done";
}

class TypeBuilder {
  private readonly handles = new Map<string, TAnnotatedTypeHandle>();
  private readonly interfaces = new Map<string, PlanInterface>();
  private readonly filled = new Set<string>();
  /** Chain references by the node they fill. */
  private readonly pending = new Map<TAtscriptAnnotatedType, PendingChain>();

  constructor(
    private readonly plan: ServicePlan,
    private readonly into?: Record<string, unknown>,
  ) {}

  /** The existing object to build declaration `name` into, its metadata dropped; else none. */
  private base(name: string): TAtscriptAnnotatedType | undefined {
    const existing = this.into && Object.hasOwn(this.into, name) ? this.into[name] : undefined;
    if (!isAnnotatedType(existing)) return undefined;
    // An empty plain map is replaced by the builder: nothing of the old metadata stays.
    (existing as { metadata: unknown }).metadata = new Map();
    return existing;
  }

  build(): BuiltTypes {
    registerAnnotations();
    // Every declaration exists before anything refers to it: the type graph is cyclic.
    for (const alias of this.plan.aliases) this.declare(alias.name, this.aliasShell(alias));
    for (const iface of this.plan.interfaces) {
      this.declare(iface.name, defineAnnotatedType("object", this.base(iface.name)));
      this.interfaces.set(iface.name, iface);
    }
    for (const alias of this.plan.aliases) {
      const handle = this.handles.get(alias.name)!;
      this.annotate(handle, alias.annotations);
      this.imply(handle, alias.type);
    }
    for (const iface of this.plan.interfaces) {
      this.annotate(this.handles.get(iface.name)!, iface.annotations);
    }
    for (const iface of this.plan.interfaces) this.fill(iface, []);
    // A chain reference takes the definition of its target property, so that one comes first.
    for (const chain of this.pending.values()) this.resolve(chain);

    const types: BuiltTypes = {};
    for (const [name, handle] of this.handles) types[name] = handle.$type;
    return types;
  }

  private declare(name: string, handle: TAnnotatedTypeHandle): void {
    if (this.handles.has(name)) throw new Error(`The plan declares "${name}" more than once`);
    this.handles.set(name, handle.id(name));
  }

  private typeOf(name: string, where: string): TAtscriptAnnotatedType {
    const handle = this.handles.get(name);
    if (!handle) throw new Error(`${where} refers to "${name}", which the plan does not declare`);
    return handle.$type;
  }

  /** An alias has its definition from the start: a reference reads it when it is made. */
  private aliasShell(alias: PlanAlias): TAnnotatedTypeHandle {
    const { type } = alias;
    if (containsRef(type)) {
      throw new Error(
        `Alias "${alias.name}" refers to another declaration, which the runtime builder does not support`,
      );
    }
    return this.shape(type, alias.name, this.base(alias.name));
  }

  /** Gives an interface its properties: those of its base (the same nodes), then its own. */
  private fill(iface: PlanInterface, path: string[]): void {
    if (this.filled.has(iface.name)) return;
    if (path.includes(iface.name)) {
      throw new Error(`Interfaces extend each other: ${[...path, iface.name].join(" → ")}`);
    }
    const handle = this.handles.get(iface.name)!;
    if (iface.extends) {
      const base = this.interfaces.get(iface.extends);
      if (!base) {
        throw new Error(
          `"${iface.name}" extends "${iface.extends}", which is not an interface of the plan`,
        );
      }
      this.fill(base, [...path, iface.name]);
      for (const [name, node] of this.handles.get(base.name)!.$def.props) handle.prop(name, node);
    }
    for (const prop of iface.props) handle.prop(prop.name, this.prop(iface, prop));
    this.filled.add(iface.name);
  }

  private prop(iface: PlanInterface, prop: PlanProp): TAtscriptAnnotatedType {
    const where = `${iface.name}.${prop.name}`;
    const handle = this.shape(prop.type, where);
    this.annotate(handle, prop.annotations);
    this.imply(handle, prop.type);
    if (prop.optional) handle.optional();
    return handle.$type;
  }

  /**
   * The node of a type expression, without the annotations its primitive implies: on a property
   * they follow the property's own (see {@link imply}). An array's items have them.
   */
  private shape(
    type: PlanType,
    where: string,
    base?: TAtscriptAnnotatedType,
  ): TAnnotatedTypeHandle {
    switch (type.kind) {
      case "primitive": {
        const primitive = PLAN_PRIMITIVES[type.name];
        return defineAnnotatedType("", base)
          .designType(primitive.designType)
          .tags(...primitive.tags);
      }
      case "union": {
        const [first, ...rest] = type.literals;
        if (first === undefined) throw new Error(`${where} is a union of no literals`);
        if (rest.length === 0) return literal(first, base);
        const handle = defineAnnotatedType("union", base);
        for (const value of type.literals) handle.item(literal(value).$type);
        return handle;
      }
      case "array": {
        const array = defineAnnotatedType("array", base);
        const item = this.shape(type.of, where);
        this.imply(item, type.of);
        return array.of(item.$type);
      }
      case "ref": {
        if (!type.path?.length) return defineAnnotatedType().ref(this.typeOf(type.name, where));
        this.typeOf(type.name, where);
        const handle = defineAnnotatedType();
        this.pending.set(handle.$type, {
          handle,
          target: type.name,
          path: type.path,
          where,
          state: "waiting",
        });
        return handle;
      }
    }
  }

  /**
   * Adds what a primitive implies after the node's own annotations, as the compiler orders them:
   * a repeatable annotation is appended, any other one yields to the node's own.
   */
  private imply(handle: TAnnotatedTypeHandle, type: PlanType): void {
    if (type.kind !== "primitive") return;
    const own = handle.$metadata as Map<string, unknown>;
    this.annotate(
      handle,
      PLAN_PRIMITIVES[type.name].annotations.filter(
        (a) => annotationDef(a.key).multiple || !own.has(a.key),
      ),
    );
  }

  private annotate(handle: TAnnotatedTypeHandle, annotations: PlanAnnotation[]): void {
    for (const annotation of annotations) {
      handle.annotate(
        annotation.key as never,
        annotationValue(annotation, (name) => {
          // The compiler stores a type reference as a function returning the type.
          const target = this.typeOf(name, `@${annotation.key}`);
          return () => target;
        }),
        annotationDef(annotation.key).multiple,
      );
    }
  }

  private resolve(chain: PendingChain): void {
    if (chain.state === "done") return;
    const reference = `${chain.target}.${chain.path.join(".")}`;
    if (chain.state === "resolving") {
      throw new Error(`${chain.where}: chain reference ${reference} refers back to itself`);
    }
    chain.state = "resolving";
    const target = this.handles.get(chain.target)!.$type;
    let node: TAtscriptAnnotatedType | undefined = target;
    for (const step of chain.path) {
      node = node.type.kind === "object" ? node.type.props.get(step) : undefined;
      if (!node) {
        throw new Error(`${chain.where}: ${reference} is not a property of the plan`);
      }
      // A step through a property that is itself a chain reference reads that one's definition.
      const before = this.pending.get(node);
      if (before) this.resolve(before);
    }
    chain.handle.ref(target, chain.path);
    chain.state = "done";
  }
}

function literal(value: string, base?: TAtscriptAnnotatedType): TAnnotatedTypeHandle {
  return defineAnnotatedType("", base).designType("string").value(value);
}

function containsRef(type: PlanType): boolean {
  return type.kind === "ref" || (type.kind === "array" && containsRef(type.of));
}

/**
 * Builds the annotated types of a plan in memory: the types the Atscript compiler produces from
 * the `.as` text `printAs` writes for the same plan, without a compiler or a file. Every
 * interface and alias is returned by its plan name; references between them (foreign keys,
 * navigations, value helps) point to the returned objects.
 *
 * Each call builds new types, or rebuilds the declarations of `options.into` in place. The only
 * shared state it touches is the Atscript runtime's annotation registry (`$ak`, `$nr`,
 * `registerUserText`), which a compiled module writes too.
 */
export function buildTypes(plan: ServicePlan, options: BuildTypesOptions = {}): BuiltTypes {
  return new TypeBuilder(plan, options.into).build();
}

/** Plans a service and builds its types: `planService` then `buildTypes`. */
export function buildServiceTypes(
  model: ServiceModel,
  options: PlanOptions,
): { types: BuiltTypes; plan: ServicePlan } {
  const plan = planService(model, options);
  return { types: buildTypes(plan), plan };
}
