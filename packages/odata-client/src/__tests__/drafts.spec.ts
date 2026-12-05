import { describe, expect, it } from "vite-plus/test";

import { ClientError } from "@atscript/db-client";

import { ODataClient } from "../index";
import { empty, fixture, json, model, rejection, type Reply } from "./helpers";

const ROOT = "/sap/opu/odata4/sap/zui_projects/0001";
const NS = "com.sap.gateway.srvd.zui_projects.v0001";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const ACTIVE = `${ROOT}/Projects(ProjectUUID=${PROJECT},IsActiveEntity=true)`;
const DRAFT = `${ROOT}/Projects(ProjectUUID=${PROJECT},IsActiveEntity=false)`;

const project = (active: boolean, name = "Lab") => ({
  ProjectUUID: PROJECT,
  ProjectName: name,
  IsActiveEntity: active,
  HasActiveEntity: !active,
  HasDraftEntity: false,
});

function projects(script: Reply[]) {
  const drafts = fixture(model("drafts-rap-v4-synthetic.xml"), ROOT, script, { csrf: false });
  const client = (entitySet: string, type: string) =>
    new ODataClient({ service: drafts.service, entitySet, type: drafts.types[type]! });
  return {
    ...drafts,
    projects: client("Projects", "ProjectsType"),
    tasks: client("Tasks", "TasksType"),
  };
}

describe("the browser client over a draft-enabled set", () => {
  it("offers its writes in /meta, its key without IsActiveEntity", async () => {
    const { projects: root, tasks } = projects([]);
    const meta = await root.meta();
    expect(meta.primaryKeys).toEqual(["ProjectUUID"]);
    expect(Object.keys(meta.fields)).not.toContain("IsActiveEntity");
    expect(meta.crud).toMatchObject({ insert: [], update: [], replace: [], remove: [] });
    // A node's rows are created through its parent: its own `Insertable false` does not apply.
    expect((await tasks.meta()).crud).toMatchObject({ insert: [], update: [], remove: [] });
  });

  it("saves an update as the draft steps", async () => {
    const { projects: root, net } = projects([
      // The ETag the set wants, read first (last-write-wins without the caller's token).
      json({ ...project(true), "@odata.etag": 'W/"1"' }),
      json(project(false)),
      json(project(false, "New")),
      empty(),
      json(project(true, "New")),
    ]);
    expect(await root.update({ ProjectUUID: PROJECT, ProjectName: "New" } as never)).toEqual({
      matchedCount: 1,
      modifiedCount: 1,
    });
    expect(net.calls.map((call) => `${call.method} ${decodeURIComponent(call.url)}`)).toEqual([
      `GET ${ACTIVE}`,
      `POST ${ACTIVE}/${NS}.Edit`,
      `PATCH ${DRAFT}`,
      `POST ${DRAFT}/${NS}.Prepare`,
      `POST ${DRAFT}/${NS}.Activate`,
    ]);
  });

  it("returns a new node row, read once after Activate", async () => {
    const TASK = "22222222-2222-4222-8222-222222222222";
    const task = { TaskUUID: TASK, ProjectUUID: PROJECT, Title: "T", Done: false };
    const { tasks, net } = projects([
      json(project(false)),
      json({ ...task, IsActiveEntity: false }, { status: 201 }),
      empty(),
      json(project(true)),
      json({ ...task, IsActiveEntity: true }),
    ]);
    const answer = await tasks.insert({ ProjectUUID: PROJECT, Title: "T", Done: false } as never, {
      returning: true,
    });
    expect(answer).toEqual({ insertedId: TASK, row: task });
    expect(decodeURIComponent(net.calls.at(-1)!.url)).toBe(
      `${ROOT}/Tasks(TaskUUID=${TASK},IsActiveEntity=true)`,
    );
  });

  it("reports an own draft as a conflict, whatever its age, and discards nothing", async () => {
    const { projects: root, net } = projects([
      json({ ...project(true), "@odata.etag": 'W/"1"' }),
      json(
        { error: { code: "RAP/102", message: "Project Lab already has a draft" } },
        { status: 409 },
      ),
      json({ DraftIsCreatedByMe: true, LastChangeDateTime: "2020-01-01T00:00:00Z" }),
    ]);
    const error = await rejection(() =>
      root.update({ ProjectUUID: PROJECT, ProjectName: "New" } as never),
    );
    expect(error).toBeInstanceOf(ClientError);
    expect(error).toMatchObject({
      status: 409,
      body: {
        code: "CONFLICT",
        message: "You have an unsaved draft of this record in another app.",
      },
    });
    expect(net.calls.some((call) => call.url.includes("Discard"))).toBe(false);
  });
});
