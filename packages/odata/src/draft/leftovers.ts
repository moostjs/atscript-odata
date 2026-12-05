import { isObject } from "../edm/names";

/**
 * What a draft write does when the service refuses its Edit because a draft of the row exists
 * already. Another user's draft is never touched: that is someone's unsaved work in another app.
 * An own draft is a leftover only when nobody works on it any more:
 *
 * - `report` (the browser client, where the SAP user is the person, whose own draft may be their
 *   unsaved Fiori work): an own draft is a conflict, "You have an unsaved draft of this record in
 *   another app."
 * - `reclaim` (a Moost server, where the service sees one technical user that never uses Fiori):
 *   an own draft last changed more than {@link RECLAIM_AFTER} ago is a crash's leftover; it is
 *   discarded and the Edit sent again, once. A younger one is a conflict with the service's
 *   message.
 */
export type DraftLeftovers = "report" | "reclaim";

/** How old an own draft must be before a Moost server (`reclaim`) discards it: ten minutes. */
export const RECLAIM_AFTER = 10 * 60 * 1000;

/** What the browser client (`report`) says about an own draft. */
export const OWN_DRAFT_MESSAGE = "You have an unsaved draft of this record in another app.";

/** What `DraftAdministrativeData` tells about a draft. */
export interface DraftAdministration {
  /** `DraftIsCreatedByMe`: the user of the call made it. */
  createdByMe: boolean;
  /** `LastChangeDateTime`, in milliseconds since the epoch; absent when not told. */
  lastChange?: number;
}

/** What to do about the draft that blocked an Edit. */
export type LeftoverVerdict =
  /** Discard it and send the Edit again, once. */
  | { reclaim: true }
  /** Report a conflict: with `message`, or with the service's own. */
  | { reclaim: false; message?: string };

/** A host's policy about leftover drafts, as a strategy the draft flows ask. */
export interface DraftLeftoverStrategy {
  /**
   * @param administration the draft's administrative data; `undefined` when it could not be read
   * @param now the time, in milliseconds since the epoch
   */
  judge(administration: DraftAdministration | undefined, now: number): LeftoverVerdict;
}

const conflict: LeftoverVerdict = { reclaim: false };

const report: DraftLeftoverStrategy = {
  judge: (administration) =>
    administration?.createdByMe ? { reclaim: false, message: OWN_DRAFT_MESSAGE } : conflict,
};

const reclaim: DraftLeftoverStrategy = {
  judge: (administration, now) =>
    administration?.createdByMe &&
    administration.lastChange !== undefined &&
    now - administration.lastChange > RECLAIM_AFTER
      ? { reclaim: true }
      : conflict,
};

/** The strategy of a host's policy; `report` when it names none. */
export function leftoverStrategy(policy: DraftLeftovers = "report"): DraftLeftoverStrategy {
  return policy === "reclaim" ? reclaim : report;
}

/** OData v2 JSON's date and time: `/Date(<ms since the epoch>[±hhmm])/`, the ms in UTC. */
const V2_DATE = /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/;

/**
 * Reads a `DraftAdministrativeData` row, as sent (v4 ISO text, v2 `/Date(…)/`) or decoded;
 * `undefined` when it is none.
 */
export function readAdministration(row: unknown): DraftAdministration | undefined {
  if (!isObject(row) || typeof row.DraftIsCreatedByMe !== "boolean") return undefined;
  const administration: DraftAdministration = { createdByMe: row.DraftIsCreatedByMe };
  const changed = row.LastChangeDateTime;
  const v2 = typeof changed === "string" ? V2_DATE.exec(changed) : null;
  const at = v2
    ? Number(v2[1])
    : typeof changed === "number"
      ? changed
      : typeof changed === "string" || changed instanceof Date
        ? new Date(changed).getTime()
        : Number.NaN;
  if (Number.isFinite(at)) administration.lastChange = at;
  return administration;
}
