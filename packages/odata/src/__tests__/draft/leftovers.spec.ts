import { describe, expect, it } from "vite-plus/test";

import { leftoverStrategy, OWN_DRAFT_MESSAGE } from "../../draft";
import { readAdministration } from "../../draft/leftovers";

const mine = { createdByMe: true };
const theirs = { createdByMe: false };

describe("own drafts", () => {
  it("discards an own draft by default, whatever its age; never another user's", () => {
    const discard = leftoverStrategy();
    expect(leftoverStrategy("discard")).toBe(discard);
    expect(discard.judge(mine)).toEqual({ discard: true });
    // Another user's, or one nothing is known about: the service's conflict.
    expect(discard.judge(theirs)).toEqual({ discard: false });
    expect(discard.judge(undefined)).toEqual({ discard: false });
  });

  it("reports an own draft under report, with its own message", () => {
    const report = leftoverStrategy("report");
    expect(report.judge(mine)).toEqual({ discard: false, message: OWN_DRAFT_MESSAGE });
    expect(report.judge(theirs)).toEqual({ discard: false });
    expect(OWN_DRAFT_MESSAGE).toBe("You have an unsaved draft of this record in another app.");
  });

  it("reads who made the draft from the administrative data a service answers", () => {
    expect(
      readAdministration({
        DraftIsCreatedByMe: true,
        LastChangeDateTime: "/Date(1796434175240+0000)/",
        InProcessByUser: "me",
      }),
    ).toEqual(mine);
    expect(readAdministration({ DraftIsCreatedByMe: false })).toEqual(theirs);
    expect(readAdministration(undefined)).toBeUndefined();
    expect(readAdministration({ DraftUUID: "x" })).toBeUndefined();
  });
});
