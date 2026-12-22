import { describe, expect, it } from "vite-plus/test";

import { draftDescriptor, OWN_DRAFT_MESSAGE } from "../../draft";
import { DRAFT_REPLACED_MESSAGE } from "../../draft/conflicts";
import { draftChange, draftCreate, draftRemove } from "../../draft/flows";
import type { ODataResponse } from "../../protocol";
import { ODataError } from "../../transport";
import { VOCABULARY } from "../../edm/names";
import { isODataWriteError, writeFailureOf } from "../../write";
import { dbFailureOf } from "../../service";
import { rejection } from "../service/helpers";
import {
  BOARD,
  CAP,
  CARD,
  changed,
  CHECK,
  fakeFlow,
  noContent,
  NS,
  ok,
  PROJECT,
  RAP,
  refused,
  SADL,
  TASK,
} from "./helpers";

const NEW = "66666666-6666-4666-8666-666666666666";
const PROJECT_AT = `Projects(ProjectUUID=${PROJECT},IsActiveEntity=true)`;
const DRAFT_AT = `Projects(ProjectUUID=${PROJECT},IsActiveEntity=false)`;
const BOARD_AT = `Boards(ID=${BOARD},IsActiveEntity=true)`;
const BOARD_DRAFT = `Boards(ID=${BOARD},IsActiveEntity=false)`;

/** A RAP project as the service answers it. */
const project = (id: string, active: boolean, extra: Record<string, unknown> = {}) => ({
  "@odata.etag": `W/"${active ? "a" : "d"}"`,
  ProjectUUID: id,
  ProjectName: "Lab",
  Budget: "10.00",
  IsActiveEntity: active,
  HasActiveEntity: !active,
  HasDraftEntity: false,
  ...extra,
});
const board = (active: boolean) => ({ ID: BOARD, title: "B", IsActiveEntity: active });

const projects = () => draftDescriptor(RAP.model(), "Projects")!;
const tasks = () => draftDescriptor(RAP.model(), "Tasks")!;
const boards = () => draftDescriptor(CAP.model(), "Boards")!;

describe("draft flows: a RAP root", () => {
  it("updates: Edit with the caller's token, PATCH, Prepare, Activate", async () => {
    const flow = fakeFlow(RAP, [
      ok(project(PROJECT, false)),
      ok(project(PROJECT, false)),
      noContent(),
      ok(project(PROJECT, true, { ProjectName: "New" })),
    ]);
    const result = await draftChange(
      flow.context,
      projects(),
      { ProjectUUID: PROJECT },
      { ProjectName: "New" },
      "update",
      'W/"a"',
    );
    expect(flow.sent).toEqual([
      `POST ${PROJECT_AT}/${NS}.Edit [W/"a"] {"PreserveChanges":true}`,
      `PATCH ${DRAFT_AT} [*] {"ProjectName":"New"}`,
      `POST ${DRAFT_AT}/${NS}.Prepare [*] {}`,
      `POST ${DRAFT_AT}/${NS}.Activate [*] {}`,
    ]);
    // The active row, without the draft machinery; the app's key.
    expect(result).toEqual({
      row: { ProjectUUID: PROJECT, ProjectName: "New", Budget: "10.00" },
      etag: 'W/"a"',
      key: { ProjectUUID: PROJECT },
    });
    flow.done();
  });

  it("answers the URL and the messages of the saved row as the app knows them", async () => {
    const activated: ODataResponse = {
      ...ok(project(PROJECT, true), {
        location: `Projects(ProjectUUID=${PROJECT},IsActiveEntity=true)`,
      }),
      messages: [
        { message: "Budget is high", severity: "warning", target: "$Parameter/_it/Budget" },
      ],
    };
    const flow = fakeFlow(RAP, [ok(project(PROJECT, false)), ok({}), noContent(), activated]);
    const result = await draftChange(
      flow.context,
      projects(),
      { ProjectUUID: PROJECT },
      { Budget: "1" },
      "update",
      undefined,
    );
    expect(result.location).toBe(`Projects(ProjectUUID=${PROJECT})`);
    expect(result.messages).toEqual([
      { message: "Budget is high", severity: "warning", target: "Budget" },
    ]);
  });

  it("replaces with PUT on the draft, and sends nothing when nothing is left to write", async () => {
    const flow = fakeFlow(RAP, [
      ok(project(PROJECT, false)),
      ok(project(PROJECT, false)),
      noContent(),
      ok(project(PROJECT, true)),
    ]);
    const key = { ProjectUUID: PROJECT, IsActiveEntity: true };
    await draftChange(flow.context, projects(), key, { ProjectName: "X" }, "replace", undefined);
    expect(flow.sent[0]).toBe(`POST ${PROJECT_AT}/${NS}.Edit {"PreserveChanges":true}`);
    expect(flow.sent[1]).toBe(`PUT ${DRAFT_AT} [*] {"ProjectName":"X"}`);
    const idle = fakeFlow(RAP, []);
    const skipped = await draftChange(
      idle.context,
      projects(),
      key,
      { LocalLastChangedAt: "2026-01-01T00:00:00Z" },
      "update",
      undefined,
    );
    expect(skipped).toEqual({ dropped: ["LocalLastChangedAt"], skipped: true });
    expect(idle.sent).toEqual([]);
  });

  it("inserts: POST makes a draft, Prepare, Activate; the key is Activate's (late numbering)", async () => {
    const flow = fakeFlow(RAP, [
      ok(project(PROJECT, false), { location: DRAFT_AT }, 201),
      noContent(),
      ok(project(NEW, true)),
    ]);
    const result = await draftCreate(flow.context, projects(), {
      ProjectUUID: "ignored",
      ProjectName: "Lab",
    });
    expect(flow.sent).toEqual([
      'POST Projects {"ProjectName":"Lab"}',
      `POST ${DRAFT_AT}/${NS}.Prepare [*] {}`,
      `POST ${DRAFT_AT}/${NS}.Activate [*] {}`,
    ]);
    expect(result.key).toEqual({ ProjectUUID: NEW });
    expect(result.dropped).toEqual(["ProjectUUID"]);
  });

  it("deletes the active entity with a plain DELETE", async () => {
    const flow = fakeFlow(RAP, [noContent()]);
    await draftRemove(flow.context, projects(), { ProjectUUID: PROJECT }, 'W/"a"');
    expect(flow.sent).toEqual([`DELETE ${PROJECT_AT} [W/"a"]`]);
  });

  it("discards the draft when a step fails, and reports the step's failure", async () => {
    const discard = `POST ${DRAFT_AT}/${NS}.Discard [*] {}`;
    for (const failing of [1, 2, 3]) {
      const replies = [
        ok(project(PROJECT, false)),
        ok({}),
        noContent(),
        ok(project(PROJECT, true)),
      ];
      const failure = refused(400, `step ${failing} failed`);
      replies[failing] = failure as never;
      const flow = fakeFlow(RAP, [...replies.slice(0, failing + 1), noContent()]);
      const error = await rejection(() =>
        draftChange(
          flow.context,
          projects(),
          { ProjectUUID: PROJECT },
          { Budget: "1" },
          "update",
          undefined,
        ),
      );
      expect(error).toMatchObject({ status: 400, message: `step ${failing} failed` });
      expect(flow.sent.at(-1)).toBe(discard);
      flow.done();
    }
    // A failed insert discards the draft its POST made.
    const insert = fakeFlow(RAP, [
      ok(project(PROJECT, false), { location: DRAFT_AT }, 201),
      noContent(),
      refused(400, "Enter a project name.", { target: "$Parameter/_it/ProjectName" }),
      noContent(),
    ]);
    const error = await rejection(() =>
      draftCreate(insert.context, projects(), { ProjectName: "" }),
    );
    expect(error).toMatchObject({ status: 400, target: "ProjectName" });
    expect(insert.sent.at(-1)).toBe(discard);
  });

  it("reports a save whose Activate answer cannot be read, and discards nothing", async () => {
    // A collection where an entity is due: the answer says nothing readable of the saved row.
    const unreadable = ok({ value: [] });
    const flow = fakeFlow(RAP, [ok(project(PROJECT, false)), ok({}), noContent(), unreadable]);
    const result = await draftChange(
      flow.context,
      projects(),
      { ProjectUUID: PROJECT },
      { Budget: "1" },
      "update",
      undefined,
    );
    expect(result).toEqual({ key: { ProjectUUID: PROJECT } });
    expect(flow.sent.some((line) => line.includes(".Discard"))).toBe(false);
    flow.done();
    // An insert reads its key from Activate's Location then.
    const insert = fakeFlow(RAP, [
      ok(project(PROJECT, false), { location: DRAFT_AT }, 201),
      noContent(),
      ok({ value: [] }, { location: `Projects(ProjectUUID=${NEW},IsActiveEntity=true)` }),
    ]);
    expect(await draftCreate(insert.context, projects(), { ProjectName: "Lab" })).toEqual({
      key: { ProjectUUID: NEW },
    });
    insert.done();
  });

  it("reports the failure when the discard fails too, and tells the host", async () => {
    const flow = fakeFlow(RAP, [
      ok(project(PROJECT, false)),
      refused(400, "Bad budget"),
      refused(500, "Discard failed"),
    ]);
    const error = await rejection(() =>
      draftChange(
        flow.context,
        projects(),
        { ProjectUUID: PROJECT },
        { Budget: "1" },
        "update",
        undefined,
      ),
    );
    expect(error).toMatchObject({ message: "Bad budget" });
    expect(flow.discardFailures).toMatchObject([{ message: "Discard failed" }]);
  });

  it("passes a stale token's 412 on, with no draft to discard", async () => {
    const stale = refused(412, "Precondition failed", { ifMatch: 'W/"old"' });
    const flow = fakeFlow(RAP, [stale]);
    const error = await rejection(() =>
      draftChange(
        flow.context,
        projects(),
        { ProjectUUID: PROJECT },
        { Budget: "1" },
        "update",
        'W/"old"',
      ),
    );
    expect(error).toBe(stale);
    flow.done();
  });
});

describe("draft flows: a RAP node", () => {
  const taskAt = `Tasks(TaskUUID=${TASK},IsActiveEntity=true)`;
  const taskDraft = `Tasks(TaskUUID=${TASK},IsActiveEntity=false)`;

  it("updates: the root's key read, Edit of the root with *, PATCH of the node's draft", async () => {
    const flow = fakeFlow(RAP, [
      ok({ ProjectUUID: PROJECT, IsActiveEntity: true }),
      ok(project(PROJECT, false)),
      ok({}),
      noContent(),
      ok(project(PROJECT, true)),
    ]);
    const result = await draftChange(
      flow.context,
      tasks(),
      { TaskUUID: TASK },
      { Done: true },
      "update",
      'W/"t"',
    );
    expect(flow.sent).toEqual([
      `GET ${taskAt}/_Project?$select=ProjectUUID`,
      // The caller's token is the task's: the root gets none of it.
      `POST ${PROJECT_AT}/${NS}.Edit [*] {"PreserveChanges":true}`,
      `PATCH ${taskDraft} [*] {"Done":true}`,
      `POST ${DRAFT_AT}/${NS}.Prepare [*] {}`,
      `POST ${DRAFT_AT}/${NS}.Activate [*] {}`,
    ]);
    expect(result).toEqual({});
  });

  it("inserts through the parent draft's navigation, by the row's foreign key", async () => {
    const flow = fakeFlow(RAP, [
      ok(project(PROJECT, false)),
      ok({ TaskUUID: NEW, ProjectUUID: PROJECT, IsActiveEntity: false }, {}, 201),
      noContent(),
      ok(project(PROJECT, true)),
    ]);
    const result = await draftCreate(flow.context, tasks(), {
      ProjectUUID: PROJECT,
      Title: "T",
      Done: false,
    });
    expect(flow.sent).toEqual([
      `POST ${PROJECT_AT}/${NS}.Edit [*] {"PreserveChanges":true}`,
      `POST ${DRAFT_AT}/_Tasks {"Title":"T","Done":false}`,
      `POST ${DRAFT_AT}/${NS}.Prepare [*] {}`,
      `POST ${DRAFT_AT}/${NS}.Activate [*] {}`,
    ]);
    expect(result).toEqual({ key: { TaskUUID: NEW } });
    // A row that names no parent is refused before any call.
    const none = fakeFlow(RAP, []);
    const error = await rejection(() => draftCreate(none.context, tasks(), { Title: "T" }));
    expect(error).toMatchObject({
      name: "ODataWriteError",
      code: "INVALID_VALUE",
      path: "ProjectUUID",
    });
    expect(none.sent).toEqual([]);
  });

  it("deletes the node's draft, then activates the root", async () => {
    const flow = fakeFlow(RAP, [
      ok({ ProjectUUID: PROJECT }),
      ok(project(PROJECT, false)),
      noContent(),
      noContent(),
      ok(project(PROJECT, true)),
    ]);
    await draftRemove(flow.context, tasks(), { TaskUUID: TASK }, undefined);
    expect(flow.sent.slice(2)).toEqual([
      `DELETE ${taskDraft} [*]`,
      `POST ${DRAFT_AT}/${NS}.Prepare [*] {}`,
      `POST ${DRAFT_AT}/${NS}.Activate [*] {}`,
    ]);
  });

  it("reports a node that is gone as the service does, and discards the root's draft", async () => {
    const flow = fakeFlow(RAP, [
      ok({ ProjectUUID: PROJECT }),
      ok(project(PROJECT, false)),
      refused(404, "Not found"),
      refused(404, "Not found"),
      noContent(),
    ]);
    const error = await rejection(() =>
      draftRemove(flow.context, tasks(), { TaskUUID: TASK }, undefined),
    );
    expect(error).toMatchObject({ name: "ODataError", status: 404 });
    expect(flow.sent.slice(-2)).toEqual([
      `GET ${taskAt}?$select=TaskUUID`,
      `POST ${DRAFT_AT}/${NS}.Discard [*] {}`,
    ]);
    flow.done();
  });

  it("reports a node whose saved row is there as a conflict: its draft was replaced", async () => {
    const flow = fakeFlow(RAP, [
      ok({ ProjectUUID: PROJECT }),
      ok(project(PROJECT, false)),
      refused(404, "Not found"),
      ok({ TaskUUID: TASK }),
      noContent(),
    ]);
    const error = await rejection(() =>
      draftChange(flow.context, tasks(), { TaskUUID: TASK }, { Done: true }, "update", undefined),
    );
    expect(error).toMatchObject({
      code: "DRAFT_LOCKED",
      message: DRAFT_REPLACED_MESSAGE,
      path: "Tasks",
    });
    flow.done();
  });
});

/** A warning of a draft step, and an answer that carries some. */
const told = (message: string, target?: string) => ({
  message,
  severity: "warning",
  ...(target === undefined ? {} : { target }),
});
const saying = (answer: ODataResponse, ...messages: ReturnType<typeof told>[]) => ({
  ...answer,
  messages,
});

describe("draft flows: messages of a save", () => {
  it("collects those of the change, Prepare and Activate, each once, at the written row", async () => {
    const flow = fakeFlow(CAP, [
      saying(ok(board(false), {}, 201), told("Edit's own")),
      saying(ok({}), told("Long title", `/${BOARD_DRAFT}/title`), told("Same", "title")),
      saying(ok(board(false)), told("From Prepare", "in/title"), told("Same", "in/title")),
      saying(ok(board(true)), told("From Activate"), told("Same", "title")),
    ]);
    const result = await draftChange(
      flow.context,
      boards(),
      { ID: BOARD },
      { title: "T" },
      "update",
      undefined,
    );
    expect(result.messages).toEqual([
      told("Long title", "title"),
      told("Same", "title"),
      told("From Prepare", "title"),
      told("From Activate"),
    ]);
  });

  it("takes a child row's own messages at its fields, the root's as about the row", async () => {
    const flow = fakeFlow(CAP, [
      ok(board(false), {}, 201),
      saying(ok({ ID: CARD, IsActiveEntity: false }, {}, 201), told("Short text", "text")),
      saying(ok(board(false)), told("The board's", "in/title")),
      ok(board(true)),
    ]);
    const cards = draftDescriptor(CAP.model(), "Cards")!;
    const result = await draftCreate(flow.context, cards, { board_ID: BOARD, text: "C" });
    expect(result.messages).toEqual([told("Short text", "text"), told("The board's")]);
  });
});

describe("draft flows: an Edit without an answer", () => {
  const lost = (kind: "aborted" | "network" | "http", method = "POST") =>
    new ODataError({ kind, status: 0, message: kind, request: { method, url: "x" } });
  const save = (flow: ReturnType<typeof fakeFlow>) =>
    rejection(() =>
      draftChange(flow.context, boards(), { ID: BOARD }, { title: "T" }, "update", undefined),
    );

  it("discards the draft it may have made, and reports the call's own failure", async () => {
    for (const kind of ["aborted", "network"] as const) {
      for (const answer of [noContent(), refused(404, "Not Found"), refused(403, "Not yours")]) {
        const failure = lost(kind);
        const flow = fakeFlow(CAP, [failure, answer]);
        expect(await save(flow)).toBe(failure);
        expect(flow.sent.at(-1)).toBe(`DELETE ${BOARD_DRAFT} [*]`);
        expect(flow.discardFailures).toEqual([]);
        flow.done();
      }
    }
  });

  it("discards nothing when Edit never went out: the call ended while the CSRF token was fetched", async () => {
    for (const kind of ["aborted", "network"] as const) {
      const flow = fakeFlow(CAP, [lost(kind, "HEAD")]);
      expect(await save(flow)).toMatchObject({ kind });
      expect(flow.sent).toHaveLength(1);
    }
  });

  it("leaves it where own drafts are kept, where its key is not known, and after a refusal", async () => {
    const kept = fakeFlow(CAP, [lost("aborted")], { leftovers: "report" });
    expect(await save(kept)).toMatchObject({ kind: "aborted" });
    expect(kept.sent).toHaveLength(1);
    const refusal = fakeFlow(CAP, [refused(400, "No")]);
    await save(refusal);
    expect(refusal.sent).toHaveLength(1);
    const voyages = draftDescriptor(SADL.model(), "ZC_VoyageTP")!;
    const answered = fakeFlow(SADL, [lost("aborted")]);
    await rejection(() =>
      draftChange(
        answered.context,
        voyages,
        { VoyageID: "1" },
        { Title: "T" },
        "update",
        undefined,
      ),
    );
    expect(answered.sent).toHaveLength(1);
  });
});

describe("draft flows: another save of the same user replaced the draft", () => {
  const taken = { code: "DRAFT_LOCKED", message: DRAFT_REPLACED_MESSAGE, path: "Boards" };
  const steps = () => [
    ok(board(false), { location: `../${BOARD_DRAFT}` }, 201),
    ok({}),
    ok(board(false)),
    ok(board(true)),
  ];

  it("is a conflict at every step after Edit, never a missing row", async () => {
    for (const status of [404, 410, 412]) {
      for (const failing of [1, 2, 3]) {
        const gone = refused(status, "Not Found", { ifMatch: "*" });
        const flow = fakeFlow(CAP, [...steps().slice(0, failing), gone]);
        const error = await rejection(() =>
          draftChange(flow.context, boards(), { ID: BOARD }, { title: "T" }, "update", undefined),
        );
        expect(error).toMatchObject(taken);
        expect((error as Error).cause).toMatchObject({ status, message: "Not Found" });
        expect(writeFailureOf(error)).toBeUndefined();
        // No discard: a draft there by now is the other save's.
        expect(flow.sent.some((sent) => sent.startsWith("DELETE"))).toBe(false);
        flow.done();
      }
    }
  });

  it("still discards after a 404 with a text of its own: the service refused, the draft is there", async () => {
    for (const failing of [1, 2, 3]) {
      const refusal = refused(404, "Supplier not found", { code: "404" });
      const replies = [...steps().slice(0, failing), refusal, noContent()];
      const flow = fakeFlow(CAP, replies);
      const error = await rejection(() =>
        draftChange(flow.context, boards(), { ID: BOARD }, { title: "T" }, "update", undefined),
      );
      expect((error as Error).message).toContain("Supplier not found");
      expect(flow.sent.at(-1)).toBe(`DELETE ${BOARD_DRAFT} [*]`);
      flow.done();
    }
  });

  it("keeps a missing row's 404 of Edit", async () => {
    const flow = fakeFlow(CAP, [refused(404, "Not Found")]);
    const error = await rejection(() =>
      draftChange(flow.context, boards(), { ID: BOARD }, { title: "T" }, "update", undefined),
    );
    expect(writeFailureOf(error)).toBe("not-found");
  });

  it("is a conflict for a new child row the other save already stored", async () => {
    const flow = fakeFlow(CAP, [
      ok(board(false), { location: `../${BOARD_DRAFT}` }, 201),
      ok({ ID: CARD, board_ID: BOARD, IsActiveEntity: false }, {}, 201),
      refused(404, "Not Found"),
    ]);
    const cards = draftDescriptor(CAP.model(), "Cards")!;
    const error = await rejection(() =>
      draftCreate(flow.context, cards, { board_ID: BOARD, text: "C" }),
    );
    expect(error).toMatchObject({ ...taken, path: "Cards" });
    flow.done();
  });
});

/** SAP CAP's Boards with a NewAction (`cds.fiori.draft_new_action`). */
const withNew = {
  ...CAP,
  model: () =>
    changed(CAP.model(), (m) => {
      const record = m.entitySets.Boards!.annotations[`@${VOCABULARY.Common}.DraftRoot`];
      (record as Record<string, unknown>).NewAction = "BoardService.draftNew";
    }),
};

describe("draft flows: SAP CAP", () => {
  it("updates a root, its draft key from Edit's Location, and discards with DELETE", async () => {
    const flow = fakeFlow(CAP, [
      ok(undefined, { location: `../${BOARD_DRAFT}` }, 201),
      refused(400, "Title too long", { target: "title" }),
      noContent(),
    ]);
    const error = await rejection(() =>
      draftChange(flow.context, boards(), { ID: BOARD }, { title: "x" }, "update", 'W/"b"'),
    );
    expect(error).toMatchObject({ status: 400 });
    expect(flow.sent).toEqual([
      `POST ${BOARD_AT}/BoardService.draftEdit [W/"b"] {"PreserveChanges":true}`,
      `PATCH ${BOARD_DRAFT} [*] {"title":"x"}`,
      `DELETE ${BOARD_DRAFT} [*]`,
    ]);
  });

  it("inserts a node two levels down: the parent's root key read, POST to the parent's draft", async () => {
    const cardAt = `Cards(ID=${CARD},IsActiveEntity=true)`;
    const flow = fakeFlow(CAP, [
      ok({ ID: BOARD, IsActiveEntity: true }),
      ok(board(false), { location: `../${BOARD_DRAFT}` }, 201),
      ok(
        { ID: CHECK, card_ID: CARD, IsActiveEntity: false },
        { location: `../Checks(ID=${CHECK},IsActiveEntity=false)` },
        201,
      ),
      ok(board(false)),
      ok(board(true)),
    ]);
    const result = await draftCreate(flow.context, draftDescriptor(CAP.model(), "Checks")!, {
      card_ID: CARD,
      label: "L",
    });
    expect(flow.sent).toEqual([
      `GET ${cardAt}/board?$select=ID`,
      `POST ${BOARD_AT}/BoardService.draftEdit [*] {"PreserveChanges":true}`,
      `POST Cards(ID=${CARD},IsActiveEntity=false)/checks {"label":"L"}`,
      `POST ${BOARD_DRAFT}/BoardService.draftPrepare [*] {}`,
      `POST ${BOARD_DRAFT}/BoardService.draftActivate [*] {}`,
    ]);
    expect(result).toEqual({ key: { ID: CHECK } });
  });

  it("reads the root key of a node two levels down in one request", async () => {
    const flow = fakeFlow(CAP, [
      ok({ ID: BOARD }),
      ok(board(false)),
      ok({}),
      ok(board(false)),
      ok(board(true)),
    ]);
    await draftChange(
      flow.context,
      draftDescriptor(CAP.model(), "Checks")!,
      { ID: CHECK },
      { done: true },
      "update",
      undefined,
    );
    expect(flow.sent[0]).toBe(`GET Checks(ID=${CHECK},IsActiveEntity=true)/card/board?$select=ID`);
    expect(flow.sent[2]).toBe(`PATCH Checks(ID=${CHECK},IsActiveEntity=false) [*] {"done":true}`);
  });

  it("inserts a root with SAP CAP's NewAction in one plain POST; edits still go through the draft", async () => {
    // `cds.fiori.draft_new_action`: a plain POST saves the row, as SAP CAP answers it.
    const flow = fakeFlow(withNew, [
      ok({ "@odata.etag": 'W/"n"', ID: BOARD, title: "B" }, {}, 201),
      refused(400, "Title not allowed", { target: "title" }),
    ]);
    const root = draftDescriptor(flow.context.model, "Boards")!;
    const result = await draftCreate(flow.context, root, { title: "B" });
    expect(result).toEqual({ row: { ID: BOARD, title: "B" }, etag: 'W/"n"', key: { ID: BOARD } });
    // The service's refusal of the POST as it is: no draft to discard.
    const error = await rejection(() => draftCreate(flow.context, root, { title: "x" }));
    expect(error).toMatchObject({ status: 400, target: "title" });
    expect(flow.sent).toEqual([`POST Boards {"title":"B"}`, `POST Boards {"title":"x"}`]);
    flow.done();

    const edit = fakeFlow(withNew, [
      ok(board(false), { location: `../${BOARD_DRAFT}` }, 201),
      ok(board(false)),
      ok(board(false)),
      ok(board(true)),
    ]);
    const boardsWithNew = draftDescriptor(edit.context.model, "Boards")!;
    await draftChange(
      edit.context,
      boardsWithNew,
      { ID: BOARD },
      { title: "C" },
      "update",
      undefined,
    );
    expect(edit.sent).toEqual([
      `POST ${BOARD_AT}/BoardService.draftEdit {"PreserveChanges":true}`,
      `PATCH ${BOARD_DRAFT} [*] {"title":"C"}`,
      `POST ${BOARD_DRAFT}/BoardService.draftPrepare [*] {}`,
      `POST ${BOARD_DRAFT}/BoardService.draftActivate [*] {}`,
    ]);
  });

  it("with a NewAction, saves a POST that answers a draft by Prepare and Activate, and discards it on failure", async () => {
    // An older SAP CAP declares a NewAction while its plain POST still makes a draft.
    const root = () => draftDescriptor(withNew.model(), "Boards")!;
    const draft = { ...board(false), "@odata.etag": 'W/"d"' };
    const flow = fakeFlow(withNew, [
      ok(draft, {}, 201),
      ok(draft),
      ok({ ...board(true), "@odata.etag": 'W/"a"' }),
    ]);
    const result = await draftCreate(flow.context, root(), { title: "B" });
    expect(flow.sent).toEqual([
      `POST Boards {"title":"B"}`,
      `POST ${BOARD_DRAFT}/BoardService.draftPrepare [*] {}`,
      `POST ${BOARD_DRAFT}/BoardService.draftActivate [*] {}`,
    ]);
    expect(result).toEqual({ row: { ID: BOARD, title: "B" }, etag: 'W/"a"', key: { ID: BOARD } });
    flow.done();

    const failing = fakeFlow(withNew, [
      ok(draft, {}, 201),
      ok(draft),
      refused(400, "Title not allowed", { target: "title" }),
      noContent(),
    ]);
    const error = await rejection(() => draftCreate(failing.context, root(), { title: "x" }));
    expect(error).toMatchObject({ status: 400 });
    expect(failing.sent.at(-1)).toBe(`DELETE ${BOARD_DRAFT} [*]`);
    failing.done();

    // A POST that answers the saved row (SAP CAP 10 names IsActiveEntity true) is read as saved.
    const saved = fakeFlow(withNew, [ok({ ...board(true), "@odata.etag": 'W/"n"' }, {}, 201)]);
    expect(await draftCreate(saved.context, root(), { title: "B" })).toEqual({
      row: { ID: BOARD, title: "B" },
      etag: 'W/"n"',
      key: { ID: BOARD },
    });
    expect(saved.sent).toEqual([`POST Boards {"title":"B"}`]);
    saved.done();
  });

  it("answers a delete another user's draft blocks as DRAFT_LOCKED", async () => {
    const flow = fakeFlow(CAP, [
      refused(403, "Entity cannot be deleted because a draft exists", {
        code: "DRAFT_ACTIVE_DELETE_FORBIDDEN_DRAFT_EXISTS",
      }),
      ok({ DraftIsCreatedByMe: false, LastChangeDateTime: "2020-01-01T00:00:00Z" }),
    ]);
    const error = await rejection(() =>
      draftRemove(flow.context, boards(), { ID: BOARD }, undefined),
    );
    expect(error).toMatchObject({ name: "ODataWriteError", code: "DRAFT_LOCKED", path: "Boards" });
  });
});

describe("draft flows: an existing draft", () => {
  const conflict = () =>
    refused(409, "A draft for this entity already exists", { code: "DRAFT_ALREADY_EXISTS" });
  const administration = (createdByMe: boolean) =>
    ok({
      DraftIsCreatedByMe: createdByMe,
      LastChangeDateTime: "2026-12-04T11:59:00Z",
      InProcessByUser: "u",
    });
  const edit = `POST ${BOARD_AT}/BoardService.draftEdit {"PreserveChanges":true}`;
  const admin = `GET ${BOARD_AT}/DraftAdministrativeData`;

  it("discards an own draft, however young, and edits again once: the save goes through (the default)", async () => {
    const flow = fakeFlow(CAP, [
      conflict(),
      administration(true),
      noContent(),
      ok(board(false), { location: `../${BOARD_DRAFT}` }, 201),
      ok({}),
      ok(board(false)),
      ok(board(true)),
    ]);
    await draftChange(flow.context, boards(), { ID: BOARD }, { title: "T" }, "update", undefined);
    expect(flow.sent.slice(0, 5)).toEqual([
      edit,
      admin,
      `DELETE ${BOARD_DRAFT} [*]`,
      edit,
      `PATCH ${BOARD_DRAFT} [*] {"title":"T"}`,
    ]);
    flow.done();
  });

  it("reports another user's draft, an unread one, or a second refusal, and discards no other's", async () => {
    for (const [replies, discarded] of [
      [[conflict(), administration(false)], 0],
      [[conflict(), refused(404, "No draft")], 0],
      [[conflict(), administration(true), noContent(), conflict()], 1],
    ] as const) {
      const flow = fakeFlow(CAP, [...replies]);
      const error = await rejection(() =>
        draftChange(flow.context, boards(), { ID: BOARD }, { title: "T" }, "update", undefined),
      );
      expect(isODataWriteError(error)).toBe(true);
      expect(error).toMatchObject({
        code: "DRAFT_LOCKED",
        message: "A draft for this entity already exists",
        path: "Boards",
      });
      expect((error as Error).cause).toBeInstanceOf(ODataError);
      // Only an own draft is discarded, once.
      expect(flow.sent.filter((sent) => sent.startsWith("DELETE")).length).toBe(discarded);
      flow.done();
    }
  });

  it("reports the root's refusal of a child row's write as about the row, not at a field of it", async () => {
    const flow = fakeFlow(CAP, [
      refused(409, "The board is closed", { code: "ZB/1", target: "text" }),
      administration(false),
    ]);
    const cards = draftDescriptor(CAP.model(), "Cards")!;
    const error = await rejection(() =>
      draftCreate(flow.context, cards, { board_ID: BOARD, text: "C" }),
    );
    expect(dbFailureOf(error, { model: CAP.model(), entitySet: "Cards" })?.entries).toEqual([
      { path: "", message: "The board is closed", code: "ZB/1" },
    ]);
  });

  it("deletes past an own draft: discarded, the DELETE sent again once", async () => {
    const remove = `DELETE ${BOARD_AT} [W/"b"]`;
    const flow = fakeFlow(CAP, [conflict(), administration(true), noContent(), noContent()]);
    await draftRemove(flow.context, boards(), { ID: BOARD }, 'W/"b"');
    expect(flow.sent).toEqual([remove, admin, `DELETE ${BOARD_DRAFT} [*]`, remove]);
    flow.done();
    // A second refusal: a conflict; under report the user's own draft says so.
    for (const [replies, leftovers, message] of [
      [
        [conflict(), administration(true), noContent(), conflict()],
        "discard",
        "A draft for this entity already exists",
      ],
      [[conflict(), administration(true)], "report", OWN_DRAFT_MESSAGE],
    ] as const) {
      const refusedFlow = fakeFlow(CAP, [...replies], { leftovers });
      const error = await rejection(() =>
        draftRemove(refusedFlow.context, boards(), { ID: BOARD }, 'W/"b"'),
      );
      expect(error).toMatchObject({ code: "DRAFT_LOCKED", message });
      refusedFlow.done();
    }
  });

  it("under report, answers an own draft as a conflict with its own message and keeps it", async () => {
    const flow = fakeFlow(CAP, [conflict(), administration(true)], { leftovers: "report" });
    const error = await rejection(() =>
      draftChange(flow.context, boards(), { ID: BOARD }, { title: "T" }, "update", undefined),
    );
    expect(error).toMatchObject({ code: "DRAFT_LOCKED", message: OWN_DRAFT_MESSAGE });
    expect(flow.sent).toEqual([edit, admin]);
  });

  it("reports the conflict when the own draft's discard fails, and tells the host", async () => {
    const flow = fakeFlow(CAP, [conflict(), administration(true), refused(500, "No")]);
    const error = await rejection(() =>
      draftChange(flow.context, boards(), { ID: BOARD }, { title: "T" }, "update", undefined),
    );
    expect(error).toMatchObject({
      code: "DRAFT_LOCKED",
      message: "A draft for this entity already exists",
    });
    expect(flow.discardFailures).toMatchObject([{ status: 500 }]);
  });
});
