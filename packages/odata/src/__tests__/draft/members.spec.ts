import { describe, expect, it } from "vite-plus/test";

import { draftDescriptor, draftMembers, draftWriteFacts, isDraftMember } from "../../draft";
import { parseMetadata } from "../../edm/parse";
import { readFixture } from "../edm/helpers";
import { own, VOCABULARY } from "../../edm/names";
import { pruneModel } from "../../emit/prune-model";
import { draftsV4, featuresV4 } from "../codec/helpers";
import { cap, changed, rap, rapV2, sadl, NS } from "./helpers";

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

  it("hides the gates of the draft steps a record names (v2 sap:applicable-path), never a business action's", () => {
    // RAP on v2 gates its Prepare with Prepare_ac; SADL its steps with Edit_ac, Activation_ac, ….
    const kites = "cds_zui_kites.ZC_KiteTPType";
    expect(isDraftMember(rapV2(), kites, "Prepare_ac")).toBe(true);
    expect(isDraftMember(rapV2(), kites, "Edit_ac")).toBe(true);
    const voyages = "ZVOYAGE_SRV.ZC_VoyageTPType";
    for (const gate of ["Edit_ac", "Activation_ac", "Preparation_ac", "Validation_ac"]) {
      expect(isDraftMember(sadl(), voyages, gate), gate).toBe(true);
    }
    // ZC_VoyageTPActivate is a business action beside the record's ZC_VoyageTPActivation.
    expect(isDraftMember(sadl(), voyages, "Activate_ac")).toBe(false);
    // A copy the record names among its AdditionalNewActions (a collection), as RAP on v2 does;
    // ZC_KiteTPFly is a business action.
    expect(isDraftMember(rapV2(), kites, "Copy_ac")).toBe(true);
    expect(isDraftMember(rapV2(), kites, "Fly_ac")).toBe(false);
    // The same import named as the record's CopyAction, NewAction or ResumeAction.
    for (const member of ["CopyAction", "NewAction", "ResumeAction"]) {
      const named = changed(rapV2(), (m) => {
        const record = m.entitySets.ZC_KiteTP!.annotations[
          `@${VOCABULARY.Common}.DraftRoot`
        ] as Record<string, unknown>;
        delete record.AdditionalNewActions;
        record[member] = "cds_zui_kites.cds_zui_kites_Entities/ZC_KiteTPCopy";
      });
      expect(isDraftMember(named, kites, "Copy_ac"), member).toBe(true);
    }
    // A model pruned for shipping hides the same properties: it keeps the root's records, its
    // draft actions and the copy, whose gate only the import tells (it leaves the
    // DraftAdministrativeData navigation out with its type).
    for (const [full, set, type, gate] of [
      [rapV2(), "ZC_KiteLineTP", kites, "Prepare_ac"],
      [rapV2(), "ZC_KiteLineTP", kites, "Copy_ac"],
      [sadl(), "ZC_VoyageStopTP", voyages, "Edit_ac"],
      [sadl(), "ZC_VoyageStopTP", "ZVOYAGE_SRV.ZC_VoyageLegTPType", "Preparation_ac"],
    ] as const) {
      const pruned = pruneModel(full, { entitySets: [set] });
      const properties = (model: typeof full) =>
        [...draftMembers(model, type)!.hidden]
          .filter((name) => own(model.entityTypes[type]!.properties, name))
          .toSorted();
      expect(properties(pruned)).toEqual(properties(full));
      expect(properties(pruned)).toContain(gate);
    }
  });
});

/** A fixture whose services leave `Common.DraftNode` out (deprecated, `DraftActivationVia` instead). */
const withoutDraftNode = (fixture: string) =>
  parseMetadata(
    readFixture(fixture).replace(
      /<Annotation Term="[\w.]*DraftNode"(?:\s*\/>|>[\s\S]*?<\/Annotation>)/g,
      "",
    ),
  );

describe("draft nodes no record names", () => {
  it("are found by their roots, and written and refused as with Common.DraftNode", () => {
    for (const fixture of [
      "drafts-cap-v4-synthetic.xml",
      "drafts-rap-v4-synthetic.xml",
      "drafts-v2-sadl-synthetic.xml",
      "drafts-v2-rap-synthetic.xml",
      "drafts-cap-v2-synthetic.xml",
    ]) {
      const full = parseMetadata(readFixture(fixture));
      const stripped = withoutDraftNode(fixture);
      expect(readFixture(fixture)).toMatch(/DraftNode|DraftRoot/);
      for (const [name, set] of Object.entries(full.entitySets)) {
        expect(stripped.entitySets[name]!.capabilities.draft, `${fixture} ${name}`).toBe(
          set.capabilities.draft,
        );
        if (!set.capabilities.draft) continue;
        expect(draftDescriptor(stripped, name), `${fixture} ${name}`).toEqual(
          draftDescriptor(full, name),
        );
        expect(draftWriteFacts(stripped, name)).toEqual(draftWriteFacts(full, name));
      }
    }
    // SAP CAP's lines, two levels down; SADL's legs (DraftActivationVia too), their stops, the one
    // note of a voyage (a to-one composition) and the crew members.
    const cap4 = withoutDraftNode("drafts-cap-v4-synthetic.xml");
    expect([
      cap4.entitySets.Cards!.capabilities.draft,
      cap4.entitySets.Checks!.capabilities.draft,
    ]).toEqual(["node", "node"]);
    const sadl2 = withoutDraftNode("drafts-v2-sadl-synthetic.xml");
    for (const name of [
      "ZC_VoyageLegTP",
      "ZC_VoyageStopTP",
      "ZC_VoyageNoteTP",
      "ZC_CrewMemberTP",
    ]) {
      expect(sadl2.entitySets[name]!.capabilities.draft, name).toBe("node");
    }
  });

  it("agree between a full model and one pruned for shipping", () => {
    const stripped = withoutDraftNode("drafts-v2-sadl-synthetic.xml");
    const pruned = pruneModel(stripped, { entitySets: ["ZC_VoyageStopTP", "ZC_VoyageNoteTP"] });
    for (const name of Object.keys(pruned.entitySets)) {
      expect(draftDescriptor(pruned, name), name).toEqual(draftDescriptor(stripped, name));
    }
  });

  it("never take a set whose key is not drafted: no IsActiveEntity, or no draft navigation", () => {
    // Checks loses its draft navigations; Cards stays drafted.
    const xml = readFixture("drafts-cap-v4-synthetic.xml")
      .replace(/<Annotation Term="Common\.DraftNode">[\s\S]*?<\/Annotation>/g, "")
      .replace(
        /(<EntityType Name="Checks">[\s\S]*?)<NavigationProperty Name="DraftAdministrativeData"[^>]*\/>\s*<NavigationProperty Name="SiblingEntity"[^>]*\/>/,
        "$1",
      );
    const plain = parseMetadata(xml);
    expect(Object.keys(plain.entityTypes["BoardService.Checks"]!.navigations)).toEqual(["card"]);
    expect(plain.entitySets.Cards!.capabilities.draft).toBe("node");
    expect(plain.entitySets.Checks!.capabilities.draft).toBeUndefined();
    // A set without IsActiveEntity in its key, whatever leads to it: a draft root's non-draft
    // child (SADL's administrative data is one too).
    expect(
      withoutDraftNode("drafts-v2-sadl-synthetic.xml").entitySets.I_DraftAdministrativeData!
        .capabilities.draft,
    ).toBeUndefined();
  });
});
