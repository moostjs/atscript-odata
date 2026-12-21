import { structuredMembers, type StructuredMembers } from "../codec/types";
import type { ServiceModel } from "../edm/model";
import { own } from "../edm/names";
import type { ODataMessage } from "../protocol";

/** What the messages of a failure are about, for mapping their targets to field paths. */
export interface ODataMessageContext {
  model?: ServiceModel;
  /** The entity set the failed call addressed. */
  entitySet?: string;
  /**
   * The parameters of the operation the failed call ran (`runParameters`; a v4 binding parameter
   * is none): a target that names one is reported at it, the field of the operation's input form.
   */
  parameters?: readonly string[];
}

/** One message of a failure as a host reports it: by the field it is about. */
export interface ODataMessageEntry {
  /** The field path (`.` between segments); `""` for a message about the request as a whole. */
  path: string;
  message: string;
  /** The service's code of the message, when it sent one. */
  code?: string;
  /** `{ id }`, the key of the row of an operation run on several rows the message names. */
  params?: Record<string, unknown>;
}

/** The messages of a failure: the leading one and its details, as `ODataError` holds them. */
export interface ODataMessages {
  message: string;
  code?: string;
  target?: string;
  details: readonly ODataMessage[];
}

/** A path at row `row` of a call on several rows: `[1].Note`, `[1]` for the row as a whole. */
export function rowPath(row: number, path: string): string {
  return path ? `[${row}].${path}` : `[${row}]`;
}

/**
 * Whether a message target names something: a target that is empty, or a pseudo target like
 * `/#TRANSIENT#` (which SAP Gateway and CAP's v2 adapter write for a message that names no
 * property), counts as none.
 */
export function hasMessageTarget(target: string | undefined): target is string {
  if (target === undefined) return false;
  const text = target.trim().replace(/^\/+/, "");
  return text !== "" && !text.startsWith("#");
}

/** Follows path segments through complex properties and navigations; the dotted path, or nothing. */
function resolveSegments(
  segments: string[],
  from: StructuredMembers,
  model: ServiceModel,
): string | undefined {
  let members: StructuredMembers | undefined = from;
  for (const [index, segment] of segments.entries()) {
    if (!members) return undefined;
    const last = index === segments.length - 1;
    const property = own(members.properties, segment);
    if (property) {
      if (last) break;
      if (property.type.kind !== "complex") return undefined;
      members = structuredMembers(property.type.name, "complex", model);
      continue;
    }
    const navigation = own(members.navigations, segment);
    if (!navigation) return undefined;
    members = structuredMembers(navigation.target, "entity", model);
  }
  return segments.join(".");
}

/**
 * Maps the target of a service message to a field path of the entity set: `CompanyCode`,
 * `/OrderSet('1')/NetAmount`, `Items(ItemNo='10')/Quantity` and `_it/Address/City` become
 * `CompanyCode`, `NetAmount`, `Items.Quantity` and `Address.City`. Key predicates are dropped, and
 * so are leading segments that are no property of the entity type (the entity set, a binding
 * parameter). A target that names no property of the entity type, no target and a pseudo target
 * (`/#TRANSIENT#`) yield `""`, the path of a message about the request as a whole. Without a model
 * the segments are joined as they are. A target whose first segment is one of the operation's
 * `parameters` is that parameter (`percent`, `address.City`), before anything else.
 */
export function messagePath(target: string | undefined, context: ODataMessageContext = {}): string {
  if (!hasMessageTarget(target)) return "";
  const segments = target
    .trim()
    .split("/")
    .map((segment) => segment.replace(/\(.*\)$/, ""))
    .filter((segment) => segment !== "");
  if (segments.length === 0) return "";
  const { model, entitySet, parameters } = context;
  if (parameters?.includes(segments[0]!)) return segments.join(".");
  const set = model && entitySet !== undefined ? own(model.entitySets, entitySet) : undefined;
  const members = model && set ? structuredMembers(set.entityType, "entity", model) : undefined;
  if (!model || !members) return segments.join(".");
  for (let start = 0; start < segments.length; start++) {
    const path = resolveSegments(segments.slice(start), members, model);
    if (path !== undefined) return path;
  }
  return "";
}

/** The codes of SAP Gateway's exception classes, which its framework reports next to the real message. */
const GATEWAY_EXCEPTION = "/IWBEP/CX_";

/**
 * Whether a detail is SAP Gateway's own remark that an exception was raised
 * (`/IWBEP/CX_MGW_BUSI_EXCEPTION`, "An exception was raised"): it names nothing, and the leading
 * message (one with a code that is not such an exception's) says what happened.
 */
function isFrameworkRemark(detail: ODataMessage, leading: ODataMessages): boolean {
  return (
    detail.code?.startsWith(GATEWAY_EXCEPTION) === true &&
    detail.row === undefined &&
    ![detail.target, ...(detail.additionalTargets ?? [])].some(hasMessageTarget) &&
    leading.code !== undefined &&
    !leading.code.startsWith(GATEWAY_EXCEPTION)
  );
}

/**
 * The messages of a failure as entries by field: the one rule both hosts report a service's
 * messages by, whatever the OData version.
 *
 * - The leading message is what the host answers with as its own message; it becomes an entry
 *   only when it has a target.
 * - Every message with a target becomes an entry at the path it maps to (one per target, with
 *   `additionalTargets`), `""` when the target names no property.
 * - A detail without a target becomes an entry at `""`, unless it repeats the leading message.
 * - An empty or pseudo target (`/#TRANSIENT#`) is no target.
 * - SAP Gateway's framework remark "An exception was raised" next to the real message is left out.
 * - Warnings and notes sent along with an error (a `severity` other than `error`) are left out,
 *   and so is a message that is already listed at the same path.
 * - A message that names a row of an operation run on several rows (`ODataMessage.row`) is
 *   reported at that row: `[1]`, `[1].Note`, with the row's key as `params.id`; it is listed even
 *   where it repeats the leading message.
 */
export function messageEntries(
  messages: ODataMessages,
  context: ODataMessageContext = {},
): ODataMessageEntry[] {
  const entries: ODataMessageEntry[] = [];
  const push = (path: string, message: ODataMessage): void => {
    if (entries.some((entry) => entry.path === path && entry.message === message.message)) return;
    const entry: ODataMessageEntry = { path, message: message.message };
    if (message.code !== undefined) entry.code = message.code;
    if (message.row !== undefined && message.id) entry.params = { id: message.id };
    entries.push(entry);
  };
  const add = (message: ODataMessage, leading: boolean): void => {
    if (!leading && message.severity !== undefined && message.severity !== "error") return;
    const { row } = message;
    const at = (path: string) => (row === undefined ? path : rowPath(row, path));
    const targets = [message.target, ...(message.additionalTargets ?? [])].filter(hasMessageTarget);
    if (targets.length > 0) {
      for (const target of targets) push(at(messagePath(target, context)), message);
    } else if (!leading && (row !== undefined || message.message !== messages.message)) {
      push(at(""), message);
    }
  };
  add({ message: messages.message, code: messages.code, target: messages.target }, true);
  for (const detail of messages.details) {
    if (!isFrameworkRemark(detail, messages)) add(detail, false);
  }
  return entries;
}
