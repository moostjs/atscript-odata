import { describe, expect, it } from "vite-plus/test";

import { draftDescriptor } from "../../draft";
import { draftLocked, isDraftConflict, retargeted } from "../../draft/conflicts";
import { dbFailureOf } from "../../service/db-failure";
import { isODataWriteError } from "../../write";
import { cap, rap, refused } from "./helpers";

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
    const moved = retargeted(error, rap(), projects);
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
    const moved = retargeted(error, cap(), checks) as typeof error;
    expect(moved.details.map((detail) => detail.target)).toEqual(["label", undefined, undefined]);
    // A complex member keeps its path; anything that is no answer of the service passes.
    const boards = draftDescriptor(cap(), "Boards")!;
    const nested = retargeted(
      refused(400, "Bad city", { target: "in/address/city" }),
      cap(),
      boards,
    );
    expect(nested).toMatchObject({ target: "address/city" });
    const plain = new Error("x");
    expect(retargeted(plain, cap(), boards)).toBe(plain);
  });
});
