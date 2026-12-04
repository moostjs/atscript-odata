import { describe, expect, it } from "vite-plus/test";

import { formatKey } from "../../codec";
import { activeKey, appKey, appKeyNames, draftKey } from "../../draft";
import { featuresV4, SAP_V4, STD_V4 } from "../codec/helpers";
import { cap, rap, NS, PROJECT } from "./helpers";

const PROJECTS = `${NS}.ProjectsType`;

describe("draft keys", () => {
  it("fills the active entity's draft parts into an app key", () => {
    expect(activeKey(rap(), PROJECTS, { ProjectUUID: PROJECT })).toEqual({
      ProjectUUID: PROJECT,
      IsActiveEntity: true,
    });
    // A key that names its draft part keeps it: the draft steps address the draft.
    expect(activeKey(rap(), PROJECTS, draftKey({ ProjectUUID: PROJECT }))).toEqual({
      ProjectUUID: PROJECT,
      IsActiveEntity: false,
    });
    // Any other type's key is left as it is.
    const key = { ID: 1 };
    expect(activeKey(cap(), "BoardService.DraftAdministrativeData", key)).toBe(key);
  });

  it("serializes an app key as the active entity's wire key", () => {
    expect(formatKey(PROJECTS, { ProjectUUID: PROJECT }, rap(), SAP_V4)).toBe(
      `(ProjectUUID=${PROJECT},IsActiveEntity=true)`,
    );
    expect(formatKey("BoardService.Labels", { code: "X" }, cap(), STD_V4)).toBe(
      "(code='X',IsActiveEntity=true)",
    );
    expect(formatKey("BoardService.Labels", draftKey({ code: "X" }), cap(), STD_V4)).toBe(
      "(code='X',IsActiveEntity=false)",
    );
    // A draft-enabled set whose key has no IsActiveEntity: nothing is added.
    expect(() => formatKey("demo.shop.v1.Order", {}, featuresV4(), STD_V4)).toThrow(
      /is not provided/,
    );
  });

  it("takes the draft parts out of a wire key", () => {
    expect(appKey(rap(), PROJECTS, { ProjectUUID: PROJECT, IsActiveEntity: false })).toEqual({
      ProjectUUID: PROJECT,
    });
    expect(appKeyNames(rap(), PROJECTS, ["ProjectUUID", "IsActiveEntity"])).toEqual([
      "ProjectUUID",
    ]);
    expect(appKeyNames(cap(), "BoardService.DraftAdministrativeData", ["DraftUUID"])).toEqual([
      "DraftUUID",
    ]);
  });
});
