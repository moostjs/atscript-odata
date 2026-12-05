import { describe, expect, it } from "vite-plus/test";

import { draftDescriptor, draftKey } from "../../draft";
import * as steps from "../../draft/steps";
import { CAP, CAP2, CARD, line, NS, PROJECT, RAP, RAP2, SADL, TASK, ZERO } from "./helpers";

const rapContext = () => ({ model: RAP.model(), ctx: RAP.ctx });
const capContext = () => ({ model: CAP.model(), ctx: CAP.ctx });
const projects = () => draftDescriptor(RAP.model(), "Projects")!;
const boards = () => draftDescriptor(CAP.model(), "Boards")!;
const key = { ProjectUUID: PROJECT };

describe("draft steps", () => {
  it("builds RAP's Edit with the mandatory PreserveChanges and the caller's If-Match", () => {
    const { request } = steps.editStep(projects(), key, 'W/"1"', rapContext());
    expect(line(request)).toBe(
      `POST Projects(ProjectUUID=${PROJECT},IsActiveEntity=true)/${NS}.Edit [W/"1"] {"PreserveChanges":true}`,
    );
    // A node's write: no version check of the root.
    expect(line(steps.editStep(projects(), key, "*", rapContext()).request)).toContain("[*]");
  });

  it("builds Prepare, Activate and Discard on the draft, If-Match *", () => {
    const draft = draftKey(key);
    const at = `Projects(ProjectUUID=${PROJECT},IsActiveEntity=false)`;
    expect(line(steps.prepareStep(projects(), draft, rapContext())!.request)).toBe(
      `POST ${at}/${NS}.Prepare [*] {}`,
    );
    expect(line(steps.activateStep(projects(), draft, rapContext()).request)).toBe(
      `POST ${at}/${NS}.Activate [*] {}`,
    );
    expect(line(steps.discardStep(projects(), draft, rapContext()))).toBe(
      `POST ${at}/${NS}.Discard [*] {}`,
    );
  });

  it("discards an SAP CAP draft with DELETE, which has no DiscardAction", () => {
    const draft = draftKey({ ID: CARD });
    expect(line(steps.discardStep(boards(), draft, capContext()))).toBe(
      `DELETE Boards(ID=${CARD},IsActiveEntity=false) [*]`,
    );
    expect(line(steps.editStep(boards(), { ID: CARD }, undefined, capContext()).request)).toBe(
      `POST Boards(ID=${CARD},IsActiveEntity=true)/BoardService.draftEdit {"PreserveChanges":true}`,
    );
  });

  it("changes and deletes a draft, If-Match *", () => {
    const draft = draftKey({ TaskUUID: TASK });
    const at = `Tasks(TaskUUID=${TASK},IsActiveEntity=false)`;
    const tasks = draftDescriptor(RAP.model(), "Tasks")!;
    expect(
      line(steps.changeStep(tasks, draft, { Title: "x" }, "update", rapContext()).request),
    ).toBe(`PATCH ${at} [*] {"Title":"x"}`);
    expect(
      line(steps.changeStep(tasks, draft, { Title: "x" }, "replace", rapContext()).request),
    ).toBe(`PUT ${at} [*] {"Title":"x"}`);
    expect(line(steps.deleteStep("Tasks", draft, "*", rapContext()))).toBe(`DELETE ${at} [*]`);
    // A root's active entity is deleted with the caller's token, or none.
    expect(line(steps.deleteStep("Projects", key, undefined, rapContext()))).toBe(
      `DELETE Projects(ProjectUUID=${PROJECT},IsActiveEntity=true)`,
    );
  });

  it("creates a root without IsActiveEntity, a child through its parent draft's navigation", () => {
    expect(line(steps.createStep("Projects", { ProjectName: "P" }, rapContext()).request)).toBe(
      'POST Projects {"ProjectName":"P"}',
    );
    const tasks = draftDescriptor(RAP.model(), "Tasks")!;
    const planned = steps.createChildStep(
      tasks,
      draftKey(key),
      { ProjectUUID: PROJECT, Title: "T", Done: false },
      rapContext(),
    );
    // The foreign key is the navigation's to set.
    expect(line(planned.request)).toBe(
      `POST Projects(ProjectUUID=${PROJECT},IsActiveEntity=false)/_Tasks {"Title":"T","Done":false}`,
    );
    expect(planned.target).toEqual({ entityType: `${NS}.TasksType`, entitySet: "Tasks" });
  });

  it("reads a node's root key, and the root's administrative data", () => {
    const tasks = draftDescriptor(RAP.model(), "Tasks")!;
    expect(line(steps.rootKeyStep("Tasks", { TaskUUID: TASK }, tasks.route, rapContext()))).toBe(
      `GET Tasks(TaskUUID=${TASK},IsActiveEntity=true)/_Project?$select=ProjectUUID`,
    );
    const checks = draftDescriptor(CAP.model(), "Checks")!;
    expect(line(steps.rootKeyStep("Checks", { ID: CARD }, checks.route, capContext()))).toBe(
      `GET Checks(ID=${CARD},IsActiveEntity=true)/card/board?$select=ID`,
    );
    expect(line(steps.administrationStep(projects(), key, rapContext()))).toBe(
      `GET Projects(ProjectUUID=${PROJECT},IsActiveEntity=true)/DraftAdministrativeData`,
    );
  });
});

const contentType = (request: { headers?: Record<string, string> }) =>
  request.headers?.["Content-Type"];

describe("draft steps on OData v2", () => {
  const sadlContext = () => ({ model: SADL.model(), ctx: SADL.ctx });
  const voyages = () => draftDescriptor(SADL.model(), "ZC_VoyageTP")!;
  const D = "11111111-1111-4111-8111-111111111111";
  const draft = { VoyageID: "4500000001", DraftUUID: D, IsActiveEntity: false };

  it("calls SADL's imports with every key property in the URL, the zero DraftUUID on the active row", () => {
    const edit = steps.editStep(voyages(), { VoyageID: "4500000001" }, undefined, sadlContext());
    expect(line(edit.request)).toBe(
      `POST ZC_VoyageTPEdit?VoyageID='4500000001'&DraftUUID=guid'${ZERO}'&IsActiveEntity=true&PreserveChanges=true`,
    );
    const keys = `VoyageID='4500000001'&DraftUUID=guid'${D}'&IsActiveEntity=false`;
    expect(line(steps.prepareStep(voyages(), draft, sadlContext())!.request)).toBe(
      `POST ZC_VoyageTPPreparation?${keys}`,
    );
    expect(line(steps.activateStep(voyages(), draft, sadlContext()).request)).toBe(
      `POST ZC_VoyageTPActivation?${keys}`,
    );
    // No DiscardAction: DELETE on the draft's key, If-Match *.
    expect(line(steps.discardStep(voyages(), draft, sadlContext()))).toBe(
      `DELETE ZC_VoyageTP(VoyageID='4500000001',DraftUUID=guid'${D}',IsActiveEntity=false) [*]`,
    );
  });

  it("declares JSON on every draft import, also under the sap dialect, as SAP's DraftController does", () => {
    const context = sadlContext();
    expect(context.ctx.dialect.v2OperationContentType).toBe(false);
    for (const request of [
      steps.editStep(voyages(), { VoyageID: "1" }, undefined, context).request,
      steps.prepareStep(voyages(), draft, context)!.request,
      steps.activateStep(voyages(), draft, context).request,
      steps.discardStep(
        draftDescriptor(RAP2.model(), "ZC_KiteTP")!,
        { KiteUUID: D, IsActiveEntity: false },
        { model: RAP2.model(), ctx: RAP2.ctx },
      ),
    ]) {
      expect(contentType(request)).toBe("application/json");
      expect(request.body).toBeUndefined();
    }
    // Under standard (SAP CAP's adapter) as before; a v4 action's JSON body is the transport's.
    const boards = draftDescriptor(CAP2.model(), "Boards")!;
    const cap2 = { model: CAP2.model(), ctx: CAP2.ctx };
    expect(contentType(steps.editStep(boards, { ID: CARD }, undefined, cap2).request)).toBe(
      "application/json",
    );
    expect(
      contentType(steps.editStep(projects(), key, undefined, rapContext()).request),
    ).toBeUndefined();
  });

  it("sends If-Match * on a step on the draft only where the set declares an ETag", () => {
    // SADL declares none: no If-Match on the change, Prepare or Activate; a DELETE of a draft keeps *.
    expect(
      line(steps.changeStep(voyages(), draft, { Title: "x" }, "update", sadlContext()).request),
    ).toBe(
      `MERGE ZC_VoyageTP(VoyageID='4500000001',DraftUUID=guid'${D}',IsActiveEntity=false) {"Title":"x"}`,
    );
    expect(
      steps.activateStep(voyages(), draft, sadlContext()).request.headers?.["If-Match"],
    ).toBeUndefined();
    // RAP on v2: the root declares one (the change, Prepare, Activate, Discard: *); its node none.
    const rap2 = { model: RAP2.model(), ctx: RAP2.ctx };
    const kites = draftDescriptor(RAP2.model(), "ZC_KiteTP")!;
    const kite = { KiteUUID: D, IsActiveEntity: false };
    expect(line(steps.changeStep(kites, kite, { Colour: "red" }, "update", rap2).request)).toBe(
      `MERGE ZC_KiteTP(KiteUUID=guid'${D}',IsActiveEntity=false) [*] {"Colour":"red"}`,
    );
    expect(line(steps.prepareStep(kites, kite, rap2)!.request)).toBe(
      `POST ZC_KiteTPPrepare?KiteUUID=guid'${D}'&IsActiveEntity=false [*]`,
    );
    expect(line(steps.discardStep(kites, kite, rap2))).toBe(
      `POST ZC_KiteTPDiscard?KiteUUID=guid'${D}'&IsActiveEntity=false [*]`,
    );
    const lines = draftDescriptor(RAP2.model(), "ZC_KiteLineTP")!;
    expect(
      line(
        steps.changeStep(
          lines,
          { LineUUID: D, IsActiveEntity: false },
          { Length: 3 },
          "update",
          rap2,
        ).request,
      ),
    ).toBe(`MERGE ZC_KiteLineTP(LineUUID=guid'${D}',IsActiveEntity=false) {"Length":3}`);
  });

  it("reads a row's draft by its SiblingEntity, every key property selected", () => {
    const legs = draftDescriptor(SADL.model(), "ZC_VoyageLegTP")!;
    expect(line(steps.siblingStep(legs, { VoyageID: "1", LegNo: "0010" }, sadlContext()))).toBe(
      `GET ZC_VoyageLegTP(VoyageID='1',LegNo='0010',DraftUUID=guid'${ZERO}',IsActiveEntity=true)/SiblingEntity?$select=VoyageID,LegNo,DraftUUID,IsActiveEntity`,
    );
    const cards = draftDescriptor(CAP2.model(), "Cards")!;
    expect(
      line(steps.siblingStep(cards, { ID: CARD }, { model: CAP2.model(), ctx: CAP2.ctx })),
    ).toBe(
      `GET Cards(ID=guid'${CARD}',IsActiveEntity=true)/SiblingEntity?$select=ID,IsActiveEntity`,
    );
  });

  it("never reads along a hop that has no navigation", () => {
    const stops = draftDescriptor(SADL.model(), "ZC_VoyageStopTP")!;
    expect(() =>
      steps.rootKeyStep("ZC_VoyageStopTP", { VoyageID: "1" }, stops.route, sadlContext()),
    ).toThrow(/has no way to its draft root/);
  });
});
