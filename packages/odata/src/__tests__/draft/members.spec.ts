import { describe, expect, it } from "vite-plus/test";

import { draftMembers, isDraftMember } from "../../draft";
import { draftsV4, featuresV4 } from "../codec/helpers";
import { cap, changed, rap, NS } from "./helpers";

describe("draft members", () => {
  it("lists the draft machinery a RAP type has, and its app key", () => {
    const members = draftMembers(rap(), `${NS}.ProjectsType`)!;
    expect([...members.hidden].toSorted()).toEqual([
      "DraftAdministrativeData",
      "HasActiveEntity",
      "HasDraftEntity",
      "IsActiveEntity",
      "SiblingEntity",
    ]);
    expect(members.key).toEqual(["ProjectUUID"]);
    expect(members.draftKey).toEqual(["IsActiveEntity"]);
    // RAP's controls and messages are no draft machinery.
    expect(isDraftMember(rap(), `${NS}.ProjectsType`, "__OperationControl")).toBe(false);
    expect(isDraftMember(rap(), `${NS}.ProjectsType`, "SAP__Messages")).toBe(false);
    expect(isDraftMember(rap(), `${NS}.ProjectsType`, "_Tasks")).toBe(false);
  });

  it("drops SAP CAP's draft messages and leaves the business members", () => {
    expect(isDraftMember(cap(), "BoardService.Cards", "DraftMessages")).toBe(true);
    // The v2 adapter's foreign key of the administrative data.
    const v2 = changed(cap(), (m) => {
      const cards = m.entityTypes["BoardService.Cards"]!;
      cards.properties.DraftAdministrativeData_DraftUUID = {
        ...cards.properties.ID!,
        name: "DraftAdministrativeData_DraftUUID",
      };
    });
    expect(isDraftMember(v2, "BoardService.Cards", "DraftAdministrativeData_DraftUUID")).toBe(true);
    expect(isDraftMember(cap(), "BoardService.Cards", "board_ID")).toBe(false);
    expect(draftMembers(cap(), "BoardService.Checks")?.key).toEqual(["ID"]);
  });

  it("knows only the types of draft-enabled sets whose key holds IsActiveEntity", () => {
    // The administrative data is no draft-enabled type.
    expect(draftMembers(cap(), "BoardService.DraftAdministrativeData")).toBeUndefined();
    expect(draftMembers(rap(), `${NS}.I_DraftAdministrativeDataType`)).toBeUndefined();
    expect(draftMembers(draftsV4(), "demo.notes.v1.Note")?.key).toEqual(["ID"]);
    // A draft-enabled set whose key has no IsActiveEntity: nothing is draft machinery.
    expect(draftMembers(featuresV4(), "demo.shop.v1.Order")).toBeUndefined();
  });
});
