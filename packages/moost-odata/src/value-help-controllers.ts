import { isNavRelation, viewEntryType } from "@atscript/db";
import type { ODataSpace } from "@atscript/db-odata";
import {
  ReadableController,
  badRequest,
  findReadableBinding,
  type TDbRequestContext,
} from "@atscript/moost-db";
import { isAnnotatedType, type TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { getMoostMate } from "moost";

import { ODataReadableController } from "./readable-controller";

/** Options of {@link valueHelpControllers}. */
export interface ValueHelpControllerOptions {
  /** The route prefix of every value-help route: `api/vh`. */
  prefix: string;
  /**
   * The class every controller extends: `ODataReadableController` (the default), or a class of
   * the application's own between them, each marked `@Inherit()`. Where the application puts its
   * guards (`@Authenticate`, `@ArbacResource`, interceptors) and hooks for every value-help route.
   */
  base?: typeof ODataReadableController<any>;
  /**
   * The application's own controller classes. With it, the helper serves the `@ui.valueHelp`
   * targets of the types they serve (in the service or in a value-help service) and nothing
   * else, and never a set one of them serves already. Without it, every set of the service's
   * value-help services (`Common.ValueListReferences`).
   */
  own?: readonly Function[];
}

/** A route segment that is plain text: no parameter (`:`), wildcard (`*`) or escape. */
const SEGMENT = /^[A-Za-z0-9_.~-]+$/;

const metaOf = (type: TAtscriptAnnotatedType) => type.metadata as ReadonlyMap<string, unknown>;

/**
 * The routes made for each space, with the base each was made with. Moost takes a second handler
 * on one path without a word, and runs it when the first one throws: a request its guard refuses
 * would be answered by the twin. A route made again with the same base passes: a dev server that
 * reloads the app (`@moostjs/vite`) runs the entry again over the space its unchanged module
 * kept, the base made anew when its module changed (hence {@link sameBase}). A twin of one base
 * in one app answers nothing the first one's guard refuses, but Moost runs it after any throw, so
 * a stateful guard (a rate limit) counts twice and an upstream failure is read twice;
 * `disableDuplicatePath` refuses it at `app.init()`.
 */
const routesMade = new WeakMap<ODataSpace, ReadonlyMap<string, Function>>();

/**
 * One base: the same class, or one of the same name (a reload makes it anew); a class without a
 * name only as itself.
 */
const sameBase = (a: Function, b: Function) => a === b || (a.name !== "" && a.name === b.name);

/** A base as an error names it. */
const nameOf = (base: Function) => base.name || "(a class without a name)";

/** What tells an entity set apart: its service (`@db.space`), its value-help service, its name. */
function setKey(type: TAtscriptAnnotatedType): string | undefined {
  const metadata = metaOf(type);
  const entitySet = metadata.get("db.table");
  if (typeof entitySet !== "string") return undefined;
  const valueHelpService = metadata.get("odata.valueHelpService");
  return JSON.stringify([
    metadata.get("db.space"),
    typeof valueHelpService === "string" ? valueHelpService : "",
    entitySet,
  ]);
}

/**
 * The type a controller class serves, by moost-db's binding; `undefined` for another class. A
 * `@db.view.writable` view serves its entry's set: moost-db publishes its route for that set.
 */
function servedType(ctor: Function): TAtscriptAnnotatedType | undefined {
  const binding = findReadableBinding(ctor);
  if (!binding) return undefined;
  const type = binding.model ?? (binding.resolve().type as TAtscriptAnnotatedType);
  return (metaOf(type).has("db.view.writable") && viewEntryType(type)) || type;
}

/** The `@ui.valueHelp` targets on the properties of a type, nested objects and arrays included. */
function valueHelpTargets(
  type: TAtscriptAnnotatedType,
  into: Set<TAtscriptAnnotatedType>,
  seen = new Set<object>(),
): void {
  const def = type.type;
  if (seen.has(def)) return;
  seen.add(def);
  if (def.kind === "array") return valueHelpTargets(def.of, into, seen);
  if (def.kind !== "object") return;
  for (const prop of def.props.values()) {
    // A navigation leads to another entity type: not followed.
    if (isNavRelation(prop)) continue;
    const help = metaOf(prop).get("ui.valueHelp") as { target?: unknown } | undefined;
    const target =
      typeof help?.target === "function" ? (help.target as () => unknown)() : undefined;
    if (isAnnotatedType(target)) into.add(target);
    valueHelpTargets(prop, into, seen);
  }
}

/** Refuses a base whose controllers would serve writes, or would get no routes. */
function checkBase(base: typeof ODataReadableController<any>): void {
  if (base !== ODataReadableController && !(base.prototype instanceof ODataReadableController)) {
    throw new Error(
      `valueHelpControllers: \`base\` ${base.name} is no ODataReadableController: value-help routes are read-only, so the base extends ODataReadableController`,
    );
  }
  const mate = getMoostMate();
  for (let c: Function = base; c !== ODataReadableController; c = Object.getPrototypeOf(c)) {
    if (!mate.read(c)?.inherit) {
      throw new Error(
        `valueHelpControllers: ${c.name} carries no @Inherit(): Moost passes the routes of ODataReadableController down only through classes marked @Inherit(). Add @Inherit() to ${c.name}.`,
      );
    }
  }
}

/**
 * The read-only controllers of the value-help sets of a live space: call it after
 * `await space.connect()` and before `app.init()`, and register what it returns.
 *
 * ```ts
 * await space.connect();
 * const own = [OrderSetController];
 * app.registerControllers(
 *   ...own,
 *   ...valueHelpControllers(space, { prefix: "api/vh", base: SalesValueHelp, own }),
 * );
 * await app.init();
 * ```
 *
 * Which sets: without `own`, every set of the service's value-help services; with `own`, every
 * `@ui.valueHelp` target of the types those controllers serve, in the service or in a
 * value-help service, except the sets they serve. Taken from the live types, so a value-help set
 * only the live `$metadata` has is served too.
 *
 * Each controller is `class extends base {}`, named `<EntitySet>ValueHelpController`, bound with
 * moost-db's `@ReadableController` at `<prefix>/<service>/<EntitySet>` (a set of the service) or
 * `<prefix>/<service>/<value-help service>/<EntitySet>` (the reference path without `..`
 * segments). moost-db publishes that path as the target's `db.http.path`, so the `/meta` of the
 * parent carries it and Atscript UI offers the picker. `$with` and relational filters are refused
 * with `400`; there are no write routes.
 *
 * The reads are the space's own (its `init`): the service sees the server's technical user, never
 * the end user. Who may call these routes is the application's to decide, through `base` and its
 * global interceptors, as for every controller it declares.
 *
 * A set with a name that is no plain route segment (`[A-Za-z0-9_.~-]`) gets no route, with a
 * warning on the console.
 *
 * Each route has one base per space: a second call with the same prefix and a base of another
 * name throws, as do two value-help services whose references differ only by `.` or `..`
 * segments. A call made again with a base of the same name makes its routes again, as a dev
 * server's reload does (`@moostjs/vite` runs the entry again over the space it kept); a base
 * without a name counts only as itself. Bases are told apart by name, so give the classes a
 * factory makes distinct names; `disableDuplicatePath` is the guard that refuses duplicates at
 * `app.init()`. Two spaces with one service name and one prefix would make the same routes, which
 * the helper cannot see: give each space its own name, and let
 * `new MoostHttp({ router: { disableDuplicatePath: true } })` make `app.init()` refuse any path
 * registered twice.
 *
 * @throws Error before the space is connected, for a space over an engine at hand (it has no
 * types), for a `base` that is no `ODataReadableController` or misses `@Inherit()`, and for a
 * route made twice for the space (by a base of another name, or by references that differ only
 * by `.` or `..` segments).
 */
export function valueHelpControllers(
  space: ODataSpace,
  options: ValueHelpControllerOptions,
): Function[] {
  const { prefix, base = ODataReadableController, own } = options;
  if (!space.source) {
    throw new Error(
      "valueHelpControllers: the space is over an engine at hand, which has no types; create a live space (`createODataSpace({ baseUrl, model, types })`)",
    );
  }
  const connection = space.connection;
  if (!connection) {
    throw new Error(
      "valueHelpControllers: the OData space is not connected: call `await space.connect()` first",
    );
  }
  checkBase(base);

  const live = new Set(Object.values(connection.types));
  let targets: TAtscriptAnnotatedType[];
  if (own) {
    const served = own.map(servedType).filter((type) => type !== undefined);
    const skip = new Set(served.map(setKey));
    const found = new Set<TAtscriptAnnotatedType>();
    for (const type of served) valueHelpTargets(type, found);
    targets = [...found].filter((type) => {
      const key = setKey(type);
      return live.has(type) && key !== undefined && !skip.has(key);
    });
  } else {
    targets = [...live].filter(
      (type) =>
        typeof metaOf(type).get("odata.valueHelpService") === "string" &&
        setKey(type) !== undefined,
    );
  }

  const root = prefix.replace(/^\/+|\/+$/g, "");
  const planned = targets.flatMap((type) => {
    const metadata = metaOf(type);
    const entitySet = metadata.get("db.table") as string;
    const valueHelpService = metadata.get("odata.valueHelpService");
    const segments = [
      connection.name,
      ...(typeof valueHelpService === "string"
        ? valueHelpService.split("/").filter((s) => s !== "" && s !== "." && s !== "..")
        : []),
      entitySet,
    ];
    const odd = segments.find((segment) => !SEGMENT.test(segment));
    if (odd !== undefined) {
      console.warn(
        `valueHelpControllers: no route for the entity set "${entitySet}": "${odd}" is no plain route segment`,
      );
      return [];
    }
    return [{ type, entitySet, route: [root, ...segments].filter(Boolean).join("/") }];
  });

  const made = new Map(routesMade.get(space));
  const now = new Set<string>();
  for (const { route } of planned) {
    if (now.has(route)) {
      throw new Error(
        `valueHelpControllers: the route "${route}" is made twice for this space (value-help services whose references differ only by "." or ".." segments)`,
      );
    }
    const earlier = made.get(route);
    if (earlier !== undefined && !sameBase(earlier, base)) {
      throw new Error(
        `valueHelpControllers: the route "${route}" is made twice for this space, with the bases ${nameOf(earlier)} and ${nameOf(base)} (a second call with the same prefix): a request one base's guards refuse would be answered through the other`,
      );
    }
    now.add(route);
    made.set(route, base);
  }
  routesMade.set(space, made);

  return planned.map(({ type, entitySet, route }) => {
    const Controller = class extends base {
      protected override async prepareRequest(ctx: TDbRequestContext): Promise<void> {
        if (ctx.controls?.$with !== undefined) {
          throw badRequest("$with", "A value-help route reads no relations", "INVALID_QUERY");
        }
        if (ctx.hasRelationFilters) {
          throw badRequest("", "A value-help route takes no relational filter", "INVALID_QUERY");
        }
        await super.prepareRequest(ctx);
      }
    };
    Object.defineProperty(Controller, "name", { value: `${entitySet}ValueHelpController` });
    ReadableController(space.getTable(type), route)(Controller);
    return Controller;
  });
}
