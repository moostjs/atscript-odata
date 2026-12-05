import { describe, expect, it } from "vite-plus/test";

import { draftDescriptor } from "../../draft";
import { planService } from "../../emit/plan";
import { pruneModel } from "../../emit/prune-model";
import { printAs } from "../../emit/print-as";
import { planRead } from "../../query";
import { allowedWrites, describeEntitySet, writeRefusal } from "../../query/describe";
import { planOperation } from "../../write";
import { gatewayV2, SAP_V2, SAP_V4, STD_V4 } from "../codec/helpers";
import { cap, capV2, changed, NS, PROJECT, rap, rapV2, sadl } from "./helpers";

describe("what an app sees of a draft-enabled set", () => {
  it("describes it with the app's key and navigations, and its writes allowed", () => {
    const projects = describeEntitySet(rap(), "Projects", SAP_V4);
    expect(projects).toMatchObject({
      key: ["ProjectUUID"],
      sortableKey: ["ProjectUUID"],
      draft: "root",
      draftRefused: {},
    });
    expect(projects.navigations.map((navigation) => navigation.name)).toEqual(["_Tasks"]);
    expect(allowedWrites(projects)).toEqual({ insert: true, update: true, delete: true });
    // A node's rows are created through its parent's navigation, which its own
    // `Insertable false` does not speak of.
    const tasks = describeEntitySet(rap(), "Tasks", SAP_V4);
    expect(tasks).toMatchObject({ key: ["TaskUUID"], insertable: true, draft: "node" });
    expect(allowedWrites(tasks)).toEqual({ insert: true, update: true, delete: true });
    expect(allowedWrites(describeEntitySet(cap(), "Checks", STD_V4))).toEqual({
      insert: true,
      update: true,
      delete: true,
    });
  });

  it("refuses every write of a draft-enabled set whose description does not say what its steps carry", () => {
    const { draftRefused: _facts, ...described } = describeEntitySet(rap(), "Projects", SAP_V4);
    expect(allowedWrites(described)).toEqual({ insert: false, update: false, delete: false });
    expect(writeRefusal(described, "update")).toMatchObject({
      code: "DRAFT_NOT_SUPPORTED",
      message:
        "Projects is draft-enabled, and its draft steps cannot carry changing entities: the description does not say which writes its draft steps carry",
    });
  });

  it("refuses the writes of a draft set whose key has no IsActiveEntity, with why", () => {
    const v2 = changed(gatewayV2(), (m) => {
      m.entitySets.OrderSet!.capabilities.draft = "root";
    });
    const set = describeEntitySet(v2, "OrderSet", SAP_V2);
    expect(allowedWrites(set)).toEqual({ insert: false, update: false, delete: false });
    expect(writeRefusal(set, "update")).toMatchObject({
      code: "DRAFT_NOT_SUPPORTED",
      message:
        "OrderSet is draft-enabled, and its draft steps cannot carry changing entities: its key has no IsActiveEntity, which tells a draft from its active entity",
    });
  });

  it("offers an OData v2 draft set's writes, by the app's key", () => {
    const set = describeEntitySet(sadl(), "ZC_VoyageTP", SAP_V2);
    expect(set.key).toEqual(["VoyageID"]);
    expect(allowedWrites(set)).toEqual({ insert: true, update: true, delete: true });
    // The one note of a voyage: changed and deleted through the voyage's draft, never created.
    const notes = describeEntitySet(sadl(), "ZC_VoyageNoteTP", SAP_V2);
    expect(allowedWrites(notes)).toEqual({ insert: false, update: true, delete: true });
    expect(writeRefusal(notes, "insert")?.message).toMatch(/which the service creates$/);
  });

  it("generates no draft machinery: no draft fields, relations or key parts", () => {
    const text = printAs(planService(rap(), { service: "projects" }));
    const projects = text.slice(text.indexOf("export interface ProjectsType"));
    const body = projects.slice(0, projects.indexOf("\n}"));
    for (const name of [
      "IsActiveEntity",
      "HasActiveEntity",
      "HasDraftEntity",
      "DraftAdministrativeData",
      "SiblingEntity",
    ]) {
      expect(body).not.toContain(name);
    }
    expect(body.match(/@meta\.id/g)).toHaveLength(1);
    expect(body).toContain("ProjectUUID");
    // RAP's messages (`Common.Messages`) are the service's: read-only, and an insert leaves
    // them out.
    expect(body).toMatch(/@meta\.readonly\s+SAP__Messages\?: SAP__Message\[\]/);
    // Its single business key has a text: the dictionary label a picker lists the rows by.
    expect(body).toMatch(/@ui\.dict\.label\s+ProjectName: string/);
    // Its composition is a relation by the foreign key, which now covers the app's key.
    expect(body).toMatch(/@db\.rel\.from\s+_Tasks\?: TasksType\[\]/);
    expect(text).toMatch(/@db\.rel\.to\s+_Project\?: ProjectsType/);
    const boards = printAs(planService(cap(), { service: "boards" }));
    expect(boards).not.toMatch(/DraftMessages|IsActiveEntity|SiblingEntity/);
    expect(boards).toContain("board_ID");
  });

  it("generates none of the draft machinery's own types, nor their sets", () => {
    for (const [model, kept] of [
      [rap(), "ProjectsType"],
      [cap(), "Boards"],
      [sadl(), "ZC_VoyageTPType"],
      [rapV2(), "ZC_KiteTPType"],
      [capV2(), "Boards"],
    ] as const) {
      const text = printAs(planService(model, { service: "svc" }));
      expect(text).toContain(`export interface ${kept} `);
      // `DraftAdministrativeData` (SAP CAP), `I_DraftAdministrativeDataType` (RAP, SADL), and
      // the type of SAP CAP's `DraftMessages`; the gates of the draft steps (RAP v2's `Prepare_ac`,
      // its copy's `Copy_ac`).
      expect(text).not.toMatch(
        /DraftAdministrativeData|DRAFT_|DraftUUID|Prepare_ac|Edit_ac|Copy_ac/,
      );
      // The draft operations' own types: RAP-on-v2's Prepare and Discard return, SADL's Validation.
      expect(text).not.toMatch(/DummyFunctionImportResult|DraftValidationResult/);
      // Nor does a model shipped without a selection hold them.
      const shipped = pruneModel(model);
      expect(Object.keys(shipped.complexTypes)).not.toEqual(
        expect.arrayContaining(["cds_zui_kites.DummyFunctionImportResult"]),
      );
      expect(planService(shipped, { service: "svc" }).interfaces).toEqual(
        planService(model, { service: "svc" }).interfaces,
      );
    }
    // A business action returning the same type keeps it.
    const launch = changed(rapV2(), (m) => {
      const prepare = m.operations.find((op) => op.name === "ZC_KiteTPPrepare")!;
      const { draft: _draft, available: _gate, ...business } = prepare;
      m.operations.push({
        ...business,
        name: "ZC_KiteTPLaunch",
        localName: "ZC_KiteTPLaunch",
        importName: "ZC_KiteTPLaunch",
      });
    });
    expect(printAs(planService(launch, { service: "svc" }))).toContain(
      "export interface DummyFunctionImportResult",
    );
    // A business action's gate is a field as any other.
    expect(printAs(planService(sadl(), { service: "svc" }))).toMatch(/Activate_ac\?: boolean/);
    expect(printAs(planService(rapV2(), { service: "svc" }))).toMatch(/Fly_ac\?: boolean/);
    // Named in a selection, a set of them is not generated either: the report says why.
    const asked = planService(sadl(), {
      service: "svc",
      entitySets: ["ZC_VoyageTP", "I_DraftAdministrativeData"],
    });
    expect(printAs(asked)).not.toMatch(/@db\.table 'I_DraftAdministrativeData'|DataType/);
    expect(asked.skipped).toContainEqual({
      kind: "type",
      where: "I_DraftAdministrativeData",
      what: "entity set",
      why: "it holds the draft machinery's records, which an app never sees",
    });
  });

  it("keeps what the draft steps need in a model pruned for shipping", () => {
    for (const [full, sets] of [
      [rap(), ["Tasks"]],
      [cap(), ["Checks"]],
      [sadl(), ["ZC_VoyageStopTP", "ZC_VoyageNoteTP"]],
      [rapV2(), ["ZC_KiteLineTP"]],
      [capV2(), ["Cards"]],
    ] as const) {
      const pruned = pruneModel(full, { entitySets: [...sets] });
      for (const name of Object.keys(pruned.entitySets)) {
        expect(draftDescriptor(pruned, name)).toEqual(draftDescriptor(full, name));
      }
      // The draft actions stay, no other lifecycle operation (RAP's Resume) does.
      expect(pruned.operations.some((op) => op.localName === "Resume")).toBe(false);
    }
    expect(
      pruneModel(rap(), { entitySets: ["Tasks"] })
        .operations.map((op) => op.localName)
        .toSorted(),
    ).toEqual(["Activate", "Discard", "Edit", "Prepare"]);
    // OData v2: the imports its draft records name with their container, a dummy return left out;
    // the copy, whose gate (Copy_ac) only it tells to be draft machinery; the business action.
    expect(
      pruneModel(rapV2(), { entitySets: ["ZC_KiteLineTP"] }).operations.map((op) => [
        op.name,
        op.returnType?.type.name,
      ]),
    ).toEqual([
      ["ZC_KiteTPEdit", "cds_zui_kites.ZC_KiteTPType"],
      ["ZC_KiteTPActivate", "cds_zui_kites.ZC_KiteTPType"],
      ["ZC_KiteTPPrepare", undefined],
      ["ZC_KiteTPDiscard", undefined],
      ["ZC_KiteTPCopy", "cds_zui_kites.ZC_KiteTPType"],
      ["ZC_KiteTPFly", "cds_zui_kites.ZC_KiteTPType"],
    ]);
  });

  it("refuses an expansion of the draft machinery, as an unknown navigation", () => {
    expect(() =>
      planRead(
        { entitySet: "Projects", expand: [{ navigation: "DraftAdministrativeData" }] },
        rap(),
        SAP_V4,
      ),
    ).toThrow(expect.objectContaining({ code: "UNKNOWN_NAVIGATION" }));
    expect(() =>
      planRead(
        { entitySet: "Projects", expand: [{ navigation: "_Tasks", select: ["IsActiveEntity"] }] },
        rap(),
        SAP_V4,
      ),
    ).toThrow(expect.objectContaining({ code: "UNKNOWN_PROPERTY" }));
  });

  it("calls an app's own bound operation on the active entity", () => {
    const { request } = planOperation(
      { operation: "BoardService.pin", bound: { entitySet: "Boards", key: { ID: PROJECT } } },
      cap(),
      STD_V4,
    );
    expect(decodeURIComponent(request.path)).toBe(
      `Boards(ID=${PROJECT},IsActiveEntity=true)/BoardService.pin`,
    );
    expect(NS).toBeTruthy();
  });
});
