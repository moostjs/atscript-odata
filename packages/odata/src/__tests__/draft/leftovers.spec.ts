import { describe, expect, it } from "vite-plus/test";

import { leftoverStrategy, OWN_DRAFT_MESSAGE, RECLAIM_AFTER } from "../../draft";
import { readAdministration } from "../../draft/leftovers";

const NOW = Date.parse("2026-12-04T12:00:00Z");
const own = (minutesAgo: number) => ({ createdByMe: true, lastChange: NOW - minutesAgo * 60_000 });

describe("leftover drafts", () => {
  it("reclaims an own draft older than ten minutes on a Moost server, once", () => {
    const reclaim = leftoverStrategy("reclaim");
    expect(RECLAIM_AFTER).toBe(10 * 60_000);
    expect(reclaim.judge(own(11), NOW)).toEqual({ reclaim: true });
    // A young own draft, another user's, or one nothing is known about: the service's conflict.
    expect(reclaim.judge(own(9), NOW)).toEqual({ reclaim: false });
    expect(reclaim.judge({ createdByMe: false, lastChange: NOW - 3_600_000 }, NOW)).toEqual({
      reclaim: false,
    });
    expect(reclaim.judge({ createdByMe: true }, NOW)).toEqual({ reclaim: false });
    expect(reclaim.judge(undefined, NOW)).toEqual({ reclaim: false });
  });

  it("reports an own draft in the browser, whatever its age", () => {
    const report = leftoverStrategy("report");
    expect(report.judge(own(600), NOW)).toEqual({ reclaim: false, message: OWN_DRAFT_MESSAGE });
    expect(report.judge({ createdByMe: false }, NOW)).toEqual({ reclaim: false });
    expect(leftoverStrategy()).toBe(report);
    expect(OWN_DRAFT_MESSAGE).toBe("You have an unsaved draft of this record in another app.");
  });

  it("reads the administrative data a service answers", () => {
    expect(
      readAdministration({
        DraftIsCreatedByMe: true,
        LastChangeDateTime: "2026-12-04T11:00:00Z",
        InProcessByUser: "me",
      }),
    ).toEqual({ createdByMe: true, lastChange: NOW - 3_600_000 });
    // OData v2 JSON writes the time as `/Date(<ms>[±offset])/`, the ms in UTC.
    for (const v2 of [`/Date(${NOW - 3_600_000})/`, `/Date(${NOW - 3_600_000}+0000)/`]) {
      expect(readAdministration({ DraftIsCreatedByMe: true, LastChangeDateTime: v2 })).toEqual({
        createdByMe: true,
        lastChange: NOW - 3_600_000,
      });
    }
    expect(readAdministration({ DraftIsCreatedByMe: false })).toEqual({ createdByMe: false });
    expect(readAdministration(undefined)).toBeUndefined();
    expect(readAdministration({ DraftUUID: "x" })).toBeUndefined();
  });
});
