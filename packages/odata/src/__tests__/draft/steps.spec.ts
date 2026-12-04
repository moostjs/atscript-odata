import { describe, expect, it } from "vite-plus/test";

import { draftDescriptor, draftKey } from "../../draft";
import * as steps from "../../draft/steps";
import { CAP, CARD, line, NS, PROJECT, RAP, TASK } from "./helpers";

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
    expect(
      line(steps.changeStep("Tasks", draft, { Title: "x" }, "update", rapContext()).request),
    ).toBe(`PATCH ${at} [*] {"Title":"x"}`);
    expect(
      line(steps.changeStep("Tasks", draft, { Title: "x" }, "replace", rapContext()).request),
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
