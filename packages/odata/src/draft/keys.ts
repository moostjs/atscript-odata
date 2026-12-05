import { structuredMembers } from "../codec/types";
import type { ServiceModel } from "../edm/model";
import type { DraftDescriptor } from "./descriptor";
import { ACTIVE_KEY_VALUES, DRAFT_KEY, draftMembers } from "./members";

/** SADL's member naming the saved row's UUID on a type whose draft rows have a UUID of their own. */
const ACTIVE_UUID = "ActiveUUID";

/**
 * The key an app knows and the key on the wire. An app knows the business key alone
 * (`ContactId`); the service keys every row of a draft-enabled set with `IsActiveEntity` too, and
 * the active row with `IsActiveEntity=true` (and, on SADL, the zero `DraftUUID`).
 */

/**
 * The wire key of an active entity: `key` with the draft parts of a draft-enabled type that it
 * leaves out filled in with the active entity's values. `key` itself when there is nothing to
 * fill: a type that is not draft-enabled, or a key that names its draft parts (the draft steps
 * address a draft with `IsActiveEntity=false`).
 */
export function activeKey(
  model: ServiceModel,
  entityType: string,
  key: Record<string, unknown>,
): Record<string, unknown> {
  const members = draftMembers(model, entityType);
  const missing = members?.draftKey.filter((name) => key[name] === undefined) ?? [];
  if (missing.length === 0) return key;
  const full = { ...key };
  for (const name of missing) full[name] = ACTIVE_KEY_VALUES[name];
  return full;
}

/**
 * The wire key of the draft of an entity on OData v4, where a draft and its active entity share
 * the business key: `IsActiveEntity=false`. (OData v2 drafts have a key of their own, which only
 * the service's answer tells.)
 */
export function draftKey(key: Record<string, unknown>): Record<string, unknown> {
  return { ...key, [DRAFT_KEY]: false };
}

/**
 * The wire key of the draft of a row of the set, where its app key tells it (`draftKey: "same"`);
 * `undefined` where only the service's answer does.
 */
export function derivedDraftKey(
  descriptor: DraftDescriptor,
  app: Record<string, unknown>,
): Record<string, unknown> | undefined {
  return descriptor.draftKey === "same" ? draftKey(app) : undefined;
}

/** An empty value of a key part, as a service leaves one it has yet to assign. */
const unassigned = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === 0 ||
  (typeof value === "string" && /^[0-]*$/.test(value));

/**
 * The app key of a row a draft holds; `undefined` while a part the service assigns (a computed,
 * create-less or defaulted key property) is still empty there (`''`, zeros, the zero GUID): it
 * gets its value when the draft is activated, and a key with the empty one would name no row.
 * Also `undefined` on a type whose draft rows have a UUID of their own (SADL's `ActiveUUID`
 * shape): the draft's key is not the saved row's.
 */
export function assignedKey(
  model: ServiceModel,
  entityType: string,
  key: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (draftMembers(model, entityType)?.hidden.has(ACTIVE_UUID)) return undefined;
  const app = appKey(model, entityType, key);
  const properties = structuredMembers(entityType, "entity", model)?.properties ?? {};
  const empty = Object.keys(app).some((name) => {
    const property = properties[name];
    const assigned = property?.computed || property?.updateOnly || property?.computedDefault;
    return assigned === true && unassigned(app[name]);
  });
  return empty ? undefined : app;
}

/** The key an app knows: `key` without the draft parts of a draft-enabled type. */
export function appKey(
  model: ServiceModel,
  entityType: string,
  key: Record<string, unknown>,
): Record<string, unknown> {
  const members = draftMembers(model, entityType);
  if (!members) return key;
  const app: Record<string, unknown> = {};
  for (const name of members.key) if (Object.hasOwn(key, name)) app[name] = key[name];
  return app;
}

/** The key property names an app knows, in key order: `key` without the draft parts. */
export function appKeyNames(
  model: ServiceModel,
  entityType: string,
  key: readonly string[],
): string[] {
  const members = draftMembers(model, entityType);
  return members ? key.filter((name) => members.key.includes(name)) : [...key];
}

/**
 * The URL of an entity of a draft-enabled type with the draft parts left out of its key predicate
 * (`…/Papers(ID=1,IsActiveEntity=true)` → `…/Papers(ID=1)`): what the app knows of it. Any other
 * URL as it is.
 */
export function appLocation(model: ServiceModel, entityType: string, url: string): string {
  const members = draftMembers(model, entityType);
  const cut = url.search(/[?#]/);
  const path = cut < 0 ? url : url.slice(0, cut);
  const open = path.lastIndexOf("(");
  if (!members || open < 0 || !path.endsWith(")")) return url;
  let predicate = path.slice(open + 1, -1);
  for (const name of members.draftKey) {
    predicate = predicate.replace(new RegExp(`(^|,)\\s*${name}=[^,]*`), "");
  }
  return `${path.slice(0, open)}(${predicate.replace(/^,/, "")})${cut < 0 ? "" : url.slice(cut)}`;
}
