import { isObject } from "../edm/names";

/**
 * What a draft write does when the service refuses its Edit, or a root's `DELETE`, because a
 * draft of the row exists already. Another user's draft is never touched: that is someone's
 * unsaved work in another app. An own draft:
 *
 * - `discard` (the default, on both hosts): it is discarded and the request sent again, once, so
 *   the save goes through with what was sent (owner, 2026-12-05: "just save what was sent").
 * - `report`: a conflict, "You have an unsaved draft of this record in another app.", for an app
 *   that keeps a person's unsaved work in another app (an SAP Fiori app's draft) instead.
 */
export type DraftLeftovers = "discard" | "report";

/** What `report` says about an own draft. */
export const OWN_DRAFT_MESSAGE = "You have an unsaved draft of this record in another app.";

/** What `DraftAdministrativeData` tells about a draft. */
export interface DraftAdministration {
  /** `DraftIsCreatedByMe`: the user of the call made it. */
  createdByMe: boolean;
}

/** What to do about the draft that blocked the request. */
export type LeftoverVerdict =
  /** Discard it and send the request again, once. */
  | { discard: true }
  /** Report a conflict: with `message`, or with the service's own. */
  | { discard: false; message?: string };

/** A host's policy about own drafts, as a strategy the draft flows ask. */
export interface DraftLeftoverStrategy {
  /** @param administration the draft's administrative data; `undefined` when it could not be read */
  judge(administration: DraftAdministration | undefined): LeftoverVerdict;
}

const conflict: LeftoverVerdict = { discard: false };

const strategies: Record<DraftLeftovers, DraftLeftoverStrategy> = {
  discard: {
    judge: (administration) => (administration?.createdByMe ? { discard: true } : conflict),
  },
  report: {
    judge: (administration) =>
      administration?.createdByMe ? { discard: false, message: OWN_DRAFT_MESSAGE } : conflict,
  },
};

/** The strategy of a host's policy; `discard` when it names none. */
export function leftoverStrategy(policy: DraftLeftovers = "discard"): DraftLeftoverStrategy {
  return strategies[policy];
}

/** Reads a `DraftAdministrativeData` row, as sent or decoded; `undefined` when it is none. */
export function readAdministration(row: unknown): DraftAdministration | undefined {
  if (!isObject(row) || typeof row.DraftIsCreatedByMe !== "boolean") return undefined;
  return { createdByMe: row.DraftIsCreatedByMe };
}
