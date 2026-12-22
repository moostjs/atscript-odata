import { readFileSync } from "node:fs";

import {
  buildServiceTypes,
  metadataDigest,
  parseMetadata,
  pruneModel,
  type ServiceModel,
} from "@atscript/odata";
import { DbError } from "@atscript/db";
import { describe, expect, it, vi } from "vite-plus/test";

import { createODataSpace } from "../index";
import {
  HOST,
  json,
  noContent,
  rejection,
  scriptedFetch,
  text,
  type ScriptedFetch,
} from "./helpers";

const XML = readFileSync(
  new URL(
    "../../../odata/src/__tests__/fixtures/metadata/drafts-rap-v4-synthetic.xml",
    import.meta.url,
  ),
  "utf8",
);
const ROOT = `${HOST}/sap/opu/odata4/sap/zui_projects/0001`;
const NS = "com.sap.gateway.srvd.zui_projects.v0001";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const ACTIVE = `Projects(ProjectUUID=${PROJECT},IsActiveEntity=true)`;
const DRAFT = `Projects(ProjectUUID=${PROJECT},IsActiveEntity=false)`;

/** The model module the generator writes (pruned), and its types. */
function saved(): { model: ServiceModel; types: Record<string, unknown> } {
  const model: ServiceModel = {
    ...pruneModel(parseMetadata(XML), { entitySets: ["Projects", "Tasks"] }),
    build: { service: "projects", metadata: metadataDigest(XML), valueHelps: {} },
  };
  return { model, types: buildServiceTypes(model, { service: "projects" }).types };
}

const project = (active: boolean, name = "Lab") => ({
  "@odata.etag": 'W/"1"',
  ProjectUUID: PROJECT,
  ProjectName: name,
  IsActiveEntity: active,
  HasActiveEntity: !active,
  HasDraftEntity: false,
});
const token = () => new Response(null, { status: 200, headers: { "x-csrf-token": "T" } });
const xml = () => text(XML, { headers: { "content-type": "application/xml" } });
const exists = (status = 409) =>
  json({ error: { code: "RAP/101", message: "Project Lab already has a draft" } }, { status });
const administration = (mine = true) =>
  json({
    DraftIsCreatedByMe: mine,
    LastChangeDateTime: new Date().toISOString(),
    InProcessByUser: mine ? "TECH" : "OTHER",
  });

async function live(
  net: ScriptedFetch,
  logger?: { warn: (message: string) => void },
  draftLeftovers?: "discard" | "report",
) {
  const { model, types } = saved();
  const space = createODataSpace({
    baseUrl: ROOT,
    fetch: net.fetch,
    model,
    types,
    ...(logger ? { logger: logger as never } : {}),
    ...(draftLeftovers ? { draftLeftovers } : {}),
  });
  await space.connect();
  return {
    projects: space.getTable(types.ProjectsType as never),
    tasks: space.getTable(types.TasksType as never),
  };
}

const sent = (net: ScriptedFetch) =>
  net.calls.map((call, i) => `${call.method} ${net.urls()[i]}`).slice(1);

describe("a Moost server's writes to a draft-enabled set", () => {
  it("discards an own draft, however young, and saves what was sent (the default)", async () => {
    const net = scriptedFetch(
      ROOT,
      xml(),
      json(project(true)),
      token(),
      exists(),
      administration(),
      noContent(),
      json(project(false)),
      json(project(false, "New")),
      noContent(),
      json(project(true, "New")),
    );
    const { projects } = await live(net);
    const result = await projects.updateOne({ ProjectUUID: PROJECT, ProjectName: "New" } as never);
    expect(result).toMatchObject({ matchedCount: 1, modifiedCount: 1 });
    expect(sent(net)).toEqual([
      `GET ${ACTIVE}`,
      "HEAD ",
      `POST ${ACTIVE}/${NS}.Edit`,
      `GET ${ACTIVE}/DraftAdministrativeData`,
      `POST ${DRAFT}/${NS}.Discard`,
      `POST ${ACTIVE}/${NS}.Edit`,
      `PATCH ${DRAFT}`,
      `POST ${DRAFT}/${NS}.Prepare`,
      `POST ${DRAFT}/${NS}.Activate`,
    ]);
    // The token read first goes with the Edit.
    expect(net.calls[3]!.headers["if-match"]).toBe('W/"1"');
  });

  it("answers another user's draft as a conflict with the service's message, and discards nothing", async () => {
    const net = scriptedFetch(
      ROOT,
      xml(),
      json(project(true)),
      token(),
      exists(),
      administration(false),
    );
    const { projects } = await live(net);
    const error = await rejection(() =>
      projects.updateOne({ ProjectUUID: PROJECT, ProjectName: "New" } as never),
    );
    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({
      code: "CONFLICT",
      message: "Project Lab already has a draft",
      errors: [{ path: "", message: "Project Lab already has a draft", code: "RAP/101" }],
    });
    expect(sent(net).some((line) => line.includes("Discard"))).toBe(false);
  });

  it("deletes past an own draft: discarded, the row deleted", async () => {
    const net = scriptedFetch(
      ROOT,
      xml(),
      json(project(true)),
      token(),
      exists(),
      administration(),
      noContent(),
      noContent(),
    );
    const { projects } = await live(net);
    expect(await projects.deleteOne(PROJECT as never)).toEqual({ deletedCount: 1 });
    expect(sent(net)).toEqual([
      `GET ${ACTIVE}`,
      "HEAD ",
      `DELETE ${ACTIVE}`,
      `GET ${ACTIVE}/DraftAdministrativeData`,
      `POST ${DRAFT}/${NS}.Discard`,
      `DELETE ${ACTIVE}`,
    ]);
  });

  it("deletes a row of a scope with the same steps, once the active row is found in it", async () => {
    const net = scriptedFetch(
      ROOT,
      xml(),
      json({ value: [project(true)] }),
      token(),
      exists(),
      administration(),
      noContent(),
      noContent(),
    );
    const { projects } = await live(net);
    const scope = { ProjectName: "Lab" };
    expect(await projects.deleteOne(PROJECT as never, { scope } as never)).toEqual({
      deletedCount: 1,
    });
    const [read, ...steps] = sent(net);
    expect(read).toContain("IsActiveEntity eq true");
    expect(read).toContain("ProjectName eq 'Lab'");
    expect(steps).toEqual([
      "HEAD ",
      `DELETE ${ACTIVE}`,
      `GET ${ACTIVE}/DraftAdministrativeData`,
      `POST ${DRAFT}/${NS}.Discard`,
      `DELETE ${ACTIVE}`,
    ]);
  });

  it("answers an own draft as a conflict that says so under draftLeftovers: report", async () => {
    const net = scriptedFetch(
      ROOT,
      xml(),
      json(project(true)),
      token(),
      exists(),
      administration(),
    );
    const { projects } = await live(net, undefined, "report");
    const error = await rejection(() =>
      projects.updateOne({ ProjectUUID: PROJECT, ProjectName: "New" } as never),
    );
    expect(error).toMatchObject({
      code: "CONFLICT",
      message: "You have an unsaved draft of this record in another app.",
    });
    expect(sent(net).some((line) => line.includes("Discard"))).toBe(false);
  });

  it("logs a discard that failed to the space's logger, and answers the write's failure", async () => {
    const warn = vi.fn();
    const refusal = (status: number, message: string) =>
      json({ error: { code: "E", message } }, { status });
    const net = scriptedFetch(
      ROOT,
      xml(),
      json(project(true)),
      token(),
      json(project(false)),
      refusal(400, "Bad name"),
      refusal(500, "Discard failed"),
    );
    const { projects } = await live(net, { warn });
    const error = await rejection(() =>
      projects.updateOne({ ProjectUUID: PROJECT, ProjectName: "New" } as never),
    );
    expect(error).toMatchObject({ code: "INVALID_QUERY", message: "Bad name" });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^A draft could not be discarded/));
  });

  it("inserts the rows of one call one after the other, never in a $batch", async () => {
    const task = (id: string) => ({
      TaskUUID: id,
      ProjectUUID: PROJECT,
      Title: "T",
      IsActiveEntity: false,
    });
    const one = "22222222-2222-4222-8222-222222222221";
    const two = "22222222-2222-4222-8222-222222222222";
    const row = (ids: string) => [
      json(project(false)),
      json(task(ids), { status: 201 }),
      noContent(),
      json(project(true)),
    ];
    const net = scriptedFetch(ROOT, xml(), token(), ...row(one), ...row(two));
    const { tasks } = await live(net);
    const result = await tasks.insertMany([
      { ProjectUUID: PROJECT, Title: "A", Done: false },
      { ProjectUUID: PROJECT, Title: "B", Done: false },
    ] as never);
    expect(result).toEqual({ insertedCount: 2, insertedIds: [one, two] });
    const steps = [
      `POST ${ACTIVE}/${NS}.Edit`,
      `POST ${DRAFT}/_Tasks`,
      `POST ${DRAFT}/${NS}.Prepare`,
      `POST ${DRAFT}/${NS}.Activate`,
    ];
    expect(sent(net)).toEqual(["HEAD ", ...steps, ...steps]);
  });
});
