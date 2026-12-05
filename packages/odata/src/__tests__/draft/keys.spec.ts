import { describe, expect, it } from "vite-plus/test";

import { formatKey } from "../../codec";
import { activeKey, appKey, appKeyNames, draftDescriptor, draftKey } from "../../draft";
import { appLocation, assignedKey, derivedDraftKey } from "../../draft/keys";
import { featuresV4, SAP_V2, SAP_V4, STD_V4 } from "../codec/helpers";
import { cap, rap, sadl, NS, PROJECT, ZERO } from "./helpers";

const PROJECTS = `${NS}.ProjectsType`;

describe("draft keys", () => {
  it("fills the active entity's draft parts into an app key", () => {
    expect(activeKey(rap(), PROJECTS, { ProjectUUID: PROJECT })).toEqual({
      ProjectUUID: PROJECT,
      IsActiveEntity: true,
    });
    // A key that names its draft part keeps it: the draft steps address the draft.
    expect(activeKey(rap(), PROJECTS, draftKey({ ProjectUUID: PROJECT }))).toEqual({
      ProjectUUID: PROJECT,
      IsActiveEntity: false,
    });
    // Any other type's key is left as it is.
    const key = { ID: 1 };
    expect(activeKey(cap(), "BoardService.DraftAdministrativeData", key)).toBe(key);
  });

  it("serializes an app key as the active entity's wire key", () => {
    expect(formatKey(PROJECTS, { ProjectUUID: PROJECT }, rap(), SAP_V4)).toBe(
      `(ProjectUUID=${PROJECT},IsActiveEntity=true)`,
    );
    expect(formatKey("BoardService.Labels", { code: "X" }, cap(), STD_V4)).toBe(
      "(code='X',IsActiveEntity=true)",
    );
    expect(formatKey("BoardService.Labels", draftKey({ code: "X" }), cap(), STD_V4)).toBe(
      "(code='X',IsActiveEntity=false)",
    );
    // A draft-enabled set whose key has no IsActiveEntity: nothing is added.
    expect(() => formatKey("demo.shop.v1.Order", {}, featuresV4(), STD_V4)).toThrow(
      /is not provided/,
    );
  });

  it("takes the draft parts out of a URL's key", () => {
    const at = `Papers(ID=${PROJECT},IsActiveEntity=true)`;
    expect(
      appLocation(rap(), PROJECTS, `../Projects(ProjectUUID=${PROJECT},IsActiveEntity=true)`),
    ).toBe(`../Projects(ProjectUUID=${PROJECT})`);
    expect(
      appLocation(rap(), PROJECTS, `Projects(IsActiveEntity=false,ProjectUUID=${PROJECT})?x=1`),
    ).toBe(`Projects(ProjectUUID=${PROJECT})?x=1`);
    // Any other type's URL, or one without a key, as it is.
    expect(appLocation(cap(), "BoardService.DraftAdministrativeData", at)).toBe(at);
    expect(appLocation(rap(), PROJECTS, "Projects")).toBe("Projects");
  });

  it("takes the draft parts out of a wire key", () => {
    expect(appKey(rap(), PROJECTS, { ProjectUUID: PROJECT, IsActiveEntity: false })).toEqual({
      ProjectUUID: PROJECT,
    });
    expect(appKeyNames(rap(), PROJECTS, ["ProjectUUID", "IsActiveEntity"])).toEqual([
      "ProjectUUID",
    ]);
    expect(appKeyNames(cap(), "BoardService.DraftAdministrativeData", ["DraftUUID"])).toEqual([
      "DraftUUID",
    ]);
  });

  it("derives a draft's key from the app key only where it is the same (OData v4)", () => {
    const projects = draftDescriptor(rap(), "Projects")!;
    expect(derivedDraftKey(projects, { ProjectUUID: PROJECT })).toEqual({
      ProjectUUID: PROJECT,
      IsActiveEntity: false,
    });
    // SADL: the draft has a DraftUUID of its own, which only the service tells.
    const voyages = draftDescriptor(sadl(), "ZC_VoyageTP")!;
    expect(derivedDraftKey(voyages, { VoyageID: "1" })).toBeUndefined();
    // The active row's wire key carries the zero DraftUUID.
    expect(formatKey("ZVOYAGE_SRV.ZC_VoyageTPType", { VoyageID: "1" }, sadl(), SAP_V2)).toBe(
      `(VoyageID='1',DraftUUID=guid'${ZERO}',IsActiveEntity=true)`,
    );
  });

  it("names a new row by its draft's key only once the parts the service assigns are filled", () => {
    const legs = "ZVOYAGE_SRV.ZC_VoyageLegTPType";
    const draft = { VoyageID: "4500000001", DraftUUID: "d", IsActiveEntity: false };
    expect(assignedKey(sadl(), legs, { ...draft, LegNo: "0020" })).toEqual({
      VoyageID: "4500000001",
      LegNo: "0020",
    });
    // LegNo is the service's (sap:creatable="false"): empty or zero, the row has no key yet.
    for (const LegNo of ["", "0000", null]) {
      expect(assignedKey(sadl(), legs, { ...draft, LegNo })).toBeUndefined();
    }
    // A client-given part is never judged: the stop's StopNo.
    const stops = "ZVOYAGE_SRV.ZC_VoyageStopTPType";
    expect(
      assignedKey(sadl(), stops, { ...draft, VoyageID: "1", LegNo: "0010", StopNo: "0000" }),
    ).toEqual({ VoyageID: "1", LegNo: "0010", StopNo: "0000" });
    expect(assignedKey(sadl(), "ZVOYAGE_SRV.ZC_CrewTPType", { CrewUUID: ZERO })).toBeUndefined();
    // SADL's ActiveUUID shape: a draft row's UUID is its own, never the saved row's key.
    const members = "ZVOYAGE_SRV.ZC_CrewMemberTPType";
    const member = "77777777-7777-4777-8777-777777777777";
    expect(
      assignedKey(sadl(), members, { MemberUUID: member, IsActiveEntity: false }),
    ).toBeUndefined();
  });
});
