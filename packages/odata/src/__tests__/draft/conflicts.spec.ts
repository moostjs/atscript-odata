import { describe, expect, it } from "vite-plus/test";

import { draftDescriptor } from "../../draft";
import {
  DRAFT_REPLACED_MESSAGE,
  draftLocked,
  draftReplaced,
  isDraftConflict,
  retargeted,
} from "../../draft/conflicts";
import { dbFailureOf } from "../../service/db-failure";
import { isODataWriteError } from "../../write";
import type { ODataError } from "../../transport";
import { CARD, CHECK, cap, rap, refused, sadl } from "./helpers";
import { SAP_V2, SAP_V4, STD_V4 } from "../codec/helpers";

/** A message target at the `Port` of a new leg's draft, its `LegNo` not yet assigned. */
const newLeg = (uuid: string) =>
  `/ZC_VoyageLegTP(VoyageID='1',LegNo='',DraftUUID=guid'${uuid}',IsActiveEntity=false)/Port`;

describe("draft conflicts", () => {
  it("tells a draft or lock from other refusals", () => {
    expect(
      isDraftConflict(
        refused(409, "A draft for this entity already exists", { code: "DRAFT_ALREADY_EXISTS" }),
      ),
    ).toBe(true);
    expect(isDraftConflict(refused(423, "Locked"))).toBe(true);
    expect(
      isDraftConflict(
        refused(403, 'The entity is locked by user "x"', { code: "DRAFT_LOCKED_BY_ANOTHER_USER" }),
      ),
    ).toBe(true);
    // Edit not allowed on the row, a stale token, anything else: the service's own refusal.
    expect(
      isDraftConflict(refused(403, "You are not authorized", { code: "RAP_RUNTIME/026" })),
    ).toBe(false);
    expect(isDraftConflict(refused(412, "Precondition failed"))).toBe(false);
    expect(isDraftConflict(new Error("x"))).toBe(false);
  });

  it("answers a draft another save replaced as a 409 that says so, not with the 404's code", () => {
    const gone = refused(404, "Not Found", { code: "404" });
    const error = draftReplaced(gone, "Projects");
    expect(dbFailureOf(error)).toEqual({
      code: "CONFLICT",
      status: 409,
      message: DRAFT_REPLACED_MESSAGE,
      entries: [{ path: "", message: DRAFT_REPLACED_MESSAGE, code: "DRAFT_LOCKED" }],
    });
    // Any other refusal of a step stays the service's.
    const refusal = refused(400, "Bad budget");
    expect(draftReplaced(refusal, "Projects")).toBe(refusal);
  });

  it("answers DRAFT_LOCKED as both hosts answer a conflict: 409 with the service's message and code", () => {
    const answer = refused(409, "Locked by user OTHER", { code: "RAP/101" });
    const error = draftLocked(answer, "Projects");
    expect(isODataWriteError(error)).toBe(true);
    expect(error).toMatchObject({
      code: "DRAFT_LOCKED",
      path: "Projects",
      message: "Locked by user OTHER",
      cause: answer,
    });
    expect(dbFailureOf(error)).toEqual({
      code: "CONFLICT",
      status: 409,
      message: "Locked by user OTHER",
      entries: [{ path: "", message: "Locked by user OTHER", code: "RAP/101" }],
    });
    // The browser's message for an own draft replaces the service's.
    expect(draftLocked(answer, "Projects", "Mine").message).toBe("Mine");
  });

  it("keeps what the service says for itself in a 404 of a step, and drops the bare status", () => {
    const told = (error: ODataError) => dbFailureOf(draftReplaced(error, "Projects"))?.entries;
    const refusal = refused(404, "Supplier not found", { code: "404" });
    const message = `${DRAFT_REPLACED_MESSAGE} The service answered: Supplier not found`;
    expect(told(refusal)).toEqual([{ path: "", message, code: "DRAFT_LOCKED" }]);
    for (const bare of [
      // As SAP CAP answers a step on a draft that is gone; an answer without a body; its draft code.
      refused(404, "Not Found", { code: "404" }),
      refused(412, "Precondition Failed", { code: "412" }),
      refused(410, "HTTP 410 Gone"),
      refused(404, "No draft for this entity exists", { code: "DRAFT_NOT_EXISTING" }),
    ]) {
      expect(told(bare)).toEqual([
        { path: "", message: DRAFT_REPLACED_MESSAGE, code: "DRAFT_LOCKED" },
      ]);
    }
  });

  it("keeps the field messages of a 409, and says DRAFT_LOCKED where the service gives no code", () => {
    const context = { model: cap(), entitySet: "Boards" };
    const details = [{ message: "Card 7 is still open", code: "ZORD/8", target: "title" }];
    const field = { path: "title", message: "Card 7 is still open", code: "ZORD/8" };
    const refusal = { path: "", message: "The board cannot be deleted" };
    const coded = refused(409, refusal.message, { code: "ZORD/7", details });
    expect(dbFailureOf(draftLocked(coded, "Boards"), context)?.entries).toEqual([
      { ...refusal, code: "ZORD/7" },
      field,
    ]);
    const plain = refused(409, refusal.message, { details });
    expect(dbFailureOf(draftLocked(plain, "Boards"), context)?.entries).toEqual([
      { ...refusal, code: "DRAFT_LOCKED" },
      field,
    ]);
    // A conflict worded here is one entry: the service's details are about something else.
    expect(dbFailureOf(draftLocked(coded, "Boards", "Mine"), context)?.entries).toEqual([
      { path: "", message: "Mine", code: "ZORD/7" },
    ]);
  });

  it("takes an activation's message targets to the written row's fields", () => {
    const projects = draftDescriptor(rap(), "Projects")!;
    const error = refused(400, "Enter a project name.", {
      code: "ZPROJECTS/001",
      target: "$Parameter/_it/ProjectName",
      details: [
        { message: "Too high", target: "$Parameter/_it/Budget" },
        {
          message: "Task title missing",
          target: "$Parameter/_it/_Tasks(TaskUUID=1,IsActiveEntity=false)/Title",
        },
        { message: "Check the project", target: "$Parameter/_it" },
      ],
    });
    const moved = retargeted(error, { model: rap(), ctx: SAP_V4, descriptor: projects });
    expect(moved).toMatchObject({ status: 400, code: "ZPROJECTS/001", target: "ProjectName" });
    expect(dbFailureOf(moved, { model: rap(), entitySet: "Projects" })?.entries).toEqual([
      { path: "ProjectName", message: "Enter a project name.", code: "ZPROJECTS/001" },
      { path: "Budget", message: "Too high", code: "INVALID_QUERY" },
      // A target inside a node, or the draft as a whole: a message about the row.
      { path: "", message: "Task title missing", code: "INVALID_QUERY" },
      { path: "", message: "Check the project", code: "INVALID_QUERY" },
    ]);
  });

  it("takes SAP CAP's targets down to a node's own fields", () => {
    const checks = draftDescriptor(cap(), "Checks")!;
    const error = refused(400, "Multiple errors", {
      details: [
        {
          message: "Label missing",
          target: "in/cards(ID=1,IsActiveEntity=false)/checks(ID=2,IsActiveEntity=false)/label",
        },
        { message: "Title missing", target: "in/title" },
        { message: "Text missing", target: "in/cards(ID=1,IsActiveEntity=false)/text" },
      ],
    });
    const moved = retargeted(error, {
      model: cap(),
      ctx: STD_V4,
      descriptor: checks,
    }) as typeof error;
    expect(moved.details.map((detail) => detail.target)).toEqual(["label", undefined, undefined]);
    // A complex member keeps its path; anything that is no answer of the service passes.
    const boards = draftDescriptor(cap(), "Boards")!;
    const row = { model: cap(), ctx: STD_V4, descriptor: boards };
    const nested = retargeted(refused(400, "Bad city", { target: "in/address/city" }), row);
    expect(nested).toMatchObject({ target: "address/city" });
    const plain = new Error("x");
    expect(retargeted(plain, row)).toBe(plain);
  });

  it("makes a message about another child row a message about the written row", () => {
    const checks = draftDescriptor(cap(), "Checks")!;
    const at = (check: string) =>
      `in/cards(ID=${CARD},IsActiveEntity=false)/checks(ID=${check},IsActiveEntity=false)/label`;
    const other = "99999999-9999-4999-8999-999999999999";
    const error = refused(400, "Multiple errors", {
      details: [
        { message: "Mine", target: at(CHECK) },
        { message: "Another check's", target: at(other) },
        { message: "Upper case", target: at(CHECK.toUpperCase()) },
      ],
    });
    const row = { model: cap(), ctx: STD_V4, descriptor: checks, key: { ID: CHECK } };
    const moved = retargeted(error, row) as typeof error;
    expect(moved.details.map((detail) => detail.target)).toEqual(["label", undefined, "label"]);
  });

  it("takes OData v2's targets to the row: relative to the draft, or absolute from a set", () => {
    const draft = `DraftUUID=guid'11111111-1111-4111-8111-111111111111',IsActiveEntity=false`;
    // A root: relative to the draft the import acts on, or absolute from the root's set.
    const voyages = draftDescriptor(sadl(), "ZC_VoyageTP")!;
    const root = { model: sadl(), ctx: SAP_V2, descriptor: voyages, key: { VoyageID: "1" } };
    const atRoot = retargeted(
      refused(400, "Multiple errors", {
        target: "Title",
        details: [
          { message: "Absolute", target: `/ZC_VoyageTP(VoyageID='1',${draft})/Captain` },
          {
            message: "A leg's",
            target: `/ZC_VoyageTP(VoyageID='1',${draft})/to_Leg(VoyageID='1',LegNo='0010',${draft})/Port`,
          },
        ],
      }),
      root,
    ) as ODataError;
    expect(atRoot.target).toBe("Title");
    expect(atRoot.details.map((detail) => detail.target)).toEqual(["Captain", undefined]);
    // A node: its own set's segment names the row by its key; another leg's is the row's.
    const legs = draftDescriptor(sadl(), "ZC_VoyageLegTP")!;
    const row = {
      model: sadl(),
      ctx: SAP_V2,
      descriptor: legs,
      key: { VoyageID: "1", LegNo: "0010" },
    };
    const leg = (no: string) => `/ZC_VoyageLegTP(VoyageID='1',LegNo='${no}',${draft})/Port`;
    const atNode = retargeted(
      refused(400, "Multiple errors", {
        details: [
          { message: "Mine", target: leg("0010") },
          { message: "Another leg's", target: leg("0020") },
          {
            message: "Down from the root",
            target: `/ZC_VoyageTP(VoyageID='1',${draft})/to_Leg(VoyageID='1',LegNo='0010',${draft})/Port`,
          },
          { message: "The root's field", target: "Title" },
        ],
      }),
      row,
    ) as ODataError;
    expect(atNode.details.map((detail) => detail.target)).toEqual([
      "Port",
      undefined,
      "Port",
      undefined,
    ]);
    // The one note of a voyage, which has no parent navigation of its own to come down by.
    const notes = draftDescriptor(sadl(), "ZC_VoyageNoteTP")!;
    const note = { model: sadl(), ctx: SAP_V2, descriptor: notes, key: { VoyageID: "1" } };
    const atNote = retargeted(
      refused(400, "Text", { target: `/ZC_VoyageNoteTP(VoyageID='1',${draft})/Text` }),
      note,
    );
    expect(atNote).toMatchObject({ target: "Text" });
  });

  it("walks down from a set between the root and the written row's", () => {
    const D = "11111111-1111-4111-8111-111111111111";
    const leg = `/ZC_VoyageLegTP(VoyageID='1',LegNo='0010',DraftUUID=guid'${D}',IsActiveEntity=false)`;
    const stop = (no: string) =>
      `to_Stop(VoyageID='1',LegNo='0010',StopNo='${no}',DraftUUID=guid'${D}',IsActiveEntity=false)`;
    const stops = draftDescriptor(sadl(), "ZC_VoyageStopTP")!;
    const row = {
      model: sadl(),
      ctx: SAP_V2,
      descriptor: stops,
      key: { VoyageID: "1", LegNo: "0010", StopNo: "0001" },
    };
    const moved = retargeted(
      refused(400, "Multiple errors", {
        details: [
          { message: "Mine", target: `${leg}/${stop("0001")}/Harbour` },
          { message: "Another stop's", target: `${leg}/${stop("0002")}/Harbour` },
          { message: "The leg's", target: `${leg}/Port` },
        ],
      }),
      row,
    ) as ODataError;
    expect(moved.details.map((detail) => detail.target)).toEqual(["Harbour", undefined, undefined]);
  });

  it("tells a new row by its draft key while the service has yet to assign its app key", () => {
    const legs = draftDescriptor(sadl(), "ZC_VoyageLegTP")!;
    const mine = "11111111-1111-4111-8111-111111111111";
    const other = "22222222-2222-4222-8222-222222222222";
    const row = {
      model: sadl(),
      ctx: SAP_V2,
      descriptor: legs,
      draft: { VoyageID: "1", LegNo: "", DraftUUID: mine, IsActiveEntity: false },
    };
    const moved = retargeted(
      refused(400, "Multiple errors", {
        details: [
          { message: "Mine", target: newLeg(mine) },
          { message: "Another new leg's", target: newLeg(other) },
        ],
      }),
      row,
    ) as ODataError;
    expect(moved.details.map((detail) => detail.target)).toEqual(["Port", undefined]);
  });
});
