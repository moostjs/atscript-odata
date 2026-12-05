import { describe, expect, it } from "vite-plus/test";

import { draftDescriptor, draftWriteFacts } from "../../draft";
import type { ServiceModel } from "../../edm/model";
import { pruneModel } from "../../emit/prune-model";
import { VOCABULARY } from "../../edm/names";
import { draftsV4, featuresV4, gatewayV2, model } from "../codec/helpers";
import { cap, capV2, changed, rap, rapV2, sadl, NS } from "./helpers";

/** The model with a root's `Common.DraftRoot` record naming a NewAction. */
function withNewAction(base: ServiceModel, root: string, action: string): ServiceModel {
  return changed(base, (m) => {
    const record = m.entitySets[root]!.annotations[`@${VOCABULARY.Common}.DraftRoot`];
    (record as Record<string, unknown>).NewAction = action;
  });
}

describe("draft descriptor", () => {
  it("describes a RAP root: its actions, PreserveChanges, the DiscardAction", () => {
    expect(draftDescriptor(rap(), "Projects")).toEqual({
      set: "Projects",
      entityType: `${NS}.ProjectsType`,
      kind: "root",
      flavour: "rap",
      draftKey: "same",
      sibling: true,
      draftMatch: "*",
      insert: "draft",
      root: "Projects",
      actions: {
        edit: `${NS}.Edit`,
        preserveChanges: true,
        activate: `${NS}.Activate`,
        prepare: `${NS}.Prepare`,
        discard: `${NS}.Discard`,
        bindingParameter: "_it",
      },
      route: [],
      refused: {},
    });
  });

  it("describes a RAP node: its route, its parent, the parent navigation's insert rule", () => {
    const tasks = draftDescriptor(rap(), "Tasks")!;
    expect(tasks).toMatchObject({
      kind: "node",
      root: "Projects",
      route: [{ navigation: "_Project", set: "Projects", key: { ProjectUUID: "ProjectUUID" } }],
      parent: { set: "Projects", navigation: "_Tasks", key: { ProjectUUID: "ProjectUUID" } },
      // `__CreateByAssociationControl/_Tasks`: decided per row, by the service.
      insertable: true,
      refused: {},
    });
    // Its own `Insertable false` speaks of a create on Tasks, which is never made.
    expect(draftWriteFacts(rap(), "Tasks")).toEqual({ draftRefused: {}, insertable: true });
  });

  it("describes SAP CAP's nodes, two levels down, by their foreign keys", () => {
    expect(draftDescriptor(cap(), "Boards")).toMatchObject({
      flavour: "cap",
      actions: {
        edit: "BoardService.draftEdit",
        preserveChanges: true,
        activate: "BoardService.draftActivate",
        prepare: "BoardService.draftPrepare",
        bindingParameter: "in",
      },
    });
    expect(draftDescriptor(cap(), "Boards")?.actions?.discard).toBeUndefined();
    expect(draftDescriptor(cap(), "Checks")).toMatchObject({
      kind: "node",
      root: "Boards",
      route: [
        { navigation: "card", set: "Cards", key: { ID: "card_ID" } },
        { navigation: "board", set: "Boards", key: { ID: "board_ID" } },
      ],
      parent: { set: "Cards", navigation: "checks", key: { ID: "card_ID" } },
      refused: {},
    });
  });

  it("refuses what the draft steps cannot carry", () => {
    // A draft root without IsActiveEntity in its key, on v2 as on v4.
    const v2 = changed(gatewayV2(), (m) => {
      m.entitySets.OrderSet!.capabilities.draft = "root";
    });
    expect(draftDescriptor(v2, "OrderSet")?.refused).toEqual({
      insert: "its key has no IsActiveEntity, which tells a draft from its active entity",
      update: "its key has no IsActiveEntity, which tells a draft from its active entity",
      delete: "its key has no IsActiveEntity, which tells a draft from its active entity",
    });
    expect(draftDescriptor(featuresV4(), "Orders")?.refused.update).toMatch(
      /has no IsActiveEntity/,
    );
    // A root without an Edit action, and its node, which has no way to it.
    expect(draftDescriptor(draftsV4(), "Notes")?.refused).toEqual({
      insert: "its draft root declares no Edit action or no activation action",
      update: "its draft root declares no Edit action or no activation action",
    });
    expect(draftDescriptor(draftsV4(), "NoteItems")?.refused.update).toBe(
      "no navigation leads from it to its draft root through Notes",
    );
    // A NewAction outside SAP CAP: drafts are created through it, which is not supported; Edit works.
    for (const [base, root, action] of [
      [rap(), "Projects", `${NS}.New`],
      [sadl(), "ZC_VoyageTP", "ZVOYAGE_SRV.ZVOYAGE_SRV_Entities/ZC_VoyageTPNew"],
    ] as const) {
      const newAction = withNewAction(base, root, action);
      expect(draftDescriptor(newAction, root)).toMatchObject({
        insert: "draft",
        refused: {
          insert: "the service creates its drafts through a NewAction, which is not supported",
        },
      });
    }
    // A parent navigation that takes no new rows.
    const closed = changed(rap(), (m) => {
      const restrictions = m.entitySets.Projects!.annotations[
        `@${VOCABULARY.Capabilities}.NavigationRestrictions`
      ] as { RestrictedProperties: { InsertRestrictions: { Insertable: unknown } }[] };
      restrictions.RestrictedProperties[0]!.InsertRestrictions.Insertable = false;
    });
    expect(draftWriteFacts(closed, "Tasks").insertable).toBe(false);
  });

  it("takes SAP CAP's NewAction as a POST that saves the row; its nodes and edits keep the draft", () => {
    // `cds.fiori.draft_new_action`: drafts through `draftNew`, a plain POST saves the row.
    const newAction = withNewAction(cap(), "Boards", "BoardService.draftNew");
    expect(draftDescriptor(newAction, "Boards")).toMatchObject({
      flavour: "cap",
      insert: "active",
      actions: { edit: "BoardService.draftEdit", activate: "BoardService.draftActivate" },
      refused: {},
    });
    expect(draftDescriptor(newAction, "Cards")).toMatchObject({ insert: "draft", refused: {} });
    expect(draftWriteFacts(newAction, "Boards")).toEqual({ draftRefused: {} });
    // A model pruned for shipping keeps the record: the same.
    const pruned = pruneModel(newAction, { entitySets: ["Boards"] });
    expect(draftDescriptor(pruned, "Boards")).toEqual(draftDescriptor(newAction, "Boards"));
    // Without one, a POST makes a draft.
    expect(draftDescriptor(cap(), "Boards")?.insert).toBe("draft");
  });

  it("refuses a node's insert when its parent cannot be told apart, or its row names none", () => {
    // A second collection navigation to Checks: which one creates a row cannot be told.
    const twice = changed(cap(), (m) => {
      const cards = m.entityTypes["BoardService.Cards"]!;
      cards.navigations.extra = { ...cards.navigations.checks!, name: "extra", partner: undefined };
      m.entitySets.Cards!.navigationBindings.extra = "Checks";
    });
    expect(draftDescriptor(twice, "Checks")?.refused).toEqual({
      insert:
        "its rows are created through one of several navigations (Cards/checks, Cards/extra), which cannot be told apart",
    });
    // No foreign key: the row cannot name its parent.
    const loose = changed(cap(), (m) => {
      m.entityTypes["BoardService.Cards"]!.navigations.board!.constraints = [];
      m.entityTypes["BoardService.Boards"]!.navigations.cards!.constraints = [];
    });
    expect(draftDescriptor(loose, "Cards")).toMatchObject({
      route: [{ navigation: "board", set: "Boards" }],
      refused: {
        insert: "its rows name their parent in Boards by no foreign key the metadata declares",
      },
    });
  });

  it("routes a node along its composition parents, never by an association to another root", () => {
    // Cards gets a to-one navigation to Labels (another draft root), declared first.
    const associated = changed(cap(), (m) => {
      const cards = m.entityTypes["BoardService.Cards"]!;
      const label = { ...cards.navigations.board!, name: "label", target: "BoardService.Labels" };
      label.constraints = [];
      delete (label as { partner?: string }).partner;
      cards.navigations = { label, ...cards.navigations };
      m.entitySets.Cards!.navigationBindings = {
        label: "Labels",
        ...m.entitySets.Cards!.navigationBindings,
      };
    });
    expect(draftDescriptor(associated, "Cards")).toMatchObject({
      root: "Boards",
      route: [{ navigation: "board", set: "Boards", key: { ID: "board_ID" } }],
      refused: {},
    });
    // A node whose rows belong to no draft-enabled set's composition: refused, with why.
    const orphan = changed(cap(), (m) => {
      delete m.entityTypes["BoardService.Boards"]!.navigations.cards;
      delete m.entitySets.Boards!.navigationBindings.cards;
    });
    expect(draftDescriptor(orphan, "Cards")?.refused).toEqual({
      insert: "it is the composition child of no draft-enabled set",
      update: "it is the composition child of no draft-enabled set",
      delete: "it is the composition child of no draft-enabled set",
    });
  });

  it("a draft whose key is its own (DraftUUID, also on v4) is answered by the service", () => {
    const uuid = changed(rap(), (m) => {
      const type = m.entityTypes[`${NS}.ProjectsType`]!;
      type.key.push("DraftUUID");
      type.properties.DraftUUID = { ...type.properties.ProjectUUID!, name: "DraftUUID" };
    });
    expect(draftDescriptor(uuid, "Projects")).toMatchObject({
      draftKey: "answered",
      draftMatch: "*",
      refused: {},
    });
  });

  it("is undefined for a set that is not draft-enabled", () => {
    expect(draftDescriptor(model("northwind-v4.xml"), "Customers")).toBeUndefined();
    expect(draftWriteFacts(model("northwind-v4.xml"), "Customers")).toEqual({});
  });
});

describe("draft descriptor on OData v2", () => {
  const ROOT_ACTIONS = {
    edit: "ZC_VoyageTPEdit",
    preserveChanges: true,
    activate: "ZC_VoyageTPActivation",
    prepare: "ZC_VoyageTPPreparation",
  };

  it("describes a SADL root: the imports its record names with their container, no ETag", () => {
    expect(draftDescriptor(sadl(), "ZC_VoyageTP")).toEqual({
      set: "ZC_VoyageTP",
      entityType: "ZVOYAGE_SRV.ZC_VoyageTPType",
      kind: "root",
      flavour: "v2",
      draftKey: "answered",
      sibling: true,
      insert: "draft",
      root: "ZC_VoyageTP",
      actions: ROOT_ACTIONS,
      route: [],
      refused: {},
    });
    // A hashed import name resolves through the record; a root keyed by its own UUID (ActiveUUID).
    expect(draftDescriptor(sadl(), "ZC_CrewTP")).toMatchObject({
      draftKey: "answered",
      actions: { prepare: "C0FFEE1234567890ABCDEF0123Preparation" },
      refused: {},
    });
  });

  it("routes SADL nodes: by their navigation back, without one by the parent's constraint, and a 1:1 child", () => {
    expect(draftDescriptor(sadl(), "ZC_VoyageLegTP")).toMatchObject({
      kind: "node",
      root: "ZC_VoyageTP",
      draftKey: "answered",
      sibling: true,
      route: [{ navigation: "to_Voyage", set: "ZC_VoyageTP", key: { VoyageID: "VoyageID" } }],
      parent: { set: "ZC_VoyageTP", navigation: "to_Leg", key: { VoyageID: "VoyageID" } },
      insertable: true,
      refused: {},
    });
    // No navigation back to the legs: the legs' constraint names the parent by the stop's key.
    expect(draftDescriptor(sadl(), "ZC_VoyageStopTP")).toMatchObject({
      route: [
        { set: "ZC_VoyageLegTP", key: { VoyageID: "VoyageID", LegNo: "LegNo" } },
        { navigation: "to_Voyage", set: "ZC_VoyageTP", key: { VoyageID: "VoyageID" } },
      ],
      parent: { set: "ZC_VoyageLegTP", navigation: "to_Stop" },
      refused: {},
    });
    expect(draftDescriptor(sadl(), "ZC_VoyageStopTP")!.route[0]!.navigation).toBeUndefined();
    // The one note of a voyage: changed and deleted through the voyage's draft, created by the service.
    expect(draftDescriptor(sadl(), "ZC_VoyageNoteTP")).toMatchObject({
      route: [{ navigation: "to_Voyage", set: "ZC_VoyageTP" }],
      refused: {
        insert:
          "it is the one ZC_VoyageNoteTP row of its parent in ZC_VoyageTP, which the service creates",
      },
    });
    expect(draftDescriptor(sadl(), "ZC_VoyageNoteTP")!.refused.update).toBeUndefined();
  });

  it("describes RAP on v2: a DiscardAction, an ETag on the root and none on the node", () => {
    expect(draftDescriptor(rapV2(), "ZC_KiteTP")).toMatchObject({
      draftKey: "answered",
      draftMatch: "*",
      actions: {
        edit: "ZC_KiteTPEdit",
        activate: "ZC_KiteTPActivate",
        prepare: "ZC_KiteTPPrepare",
        discard: "ZC_KiteTPDiscard",
      },
      refused: {},
    });
    const lines = draftDescriptor(rapV2(), "ZC_KiteLineTP")!;
    expect(lines.draftMatch).toBeUndefined();
    // Declared without naming its properties, as a service that is no SAP one may: still an ETag.
    const unnamed = changed(capV2(), (m) => {
      m.entitySets.Boards!.capabilities.optimisticConcurrency = [];
    });
    expect(draftDescriptor(unnamed, "Boards")?.draftMatch).toBe("*");
    expect(lines).toMatchObject({
      parent: { set: "ZC_KiteTP", navigation: "to_Line" },
      refused: {},
    });
  });

  it("describes SAP CAP over v2: no foreign key from a card to its board, so no insert of one", () => {
    expect(draftDescriptor(capV2(), "Boards")).toMatchObject({
      flavour: "v2",
      draftKey: "answered",
      draftMatch: "*",
      actions: { edit: "Boards_draftEdit", activate: "Boards_draftActivate" },
      refused: {},
    });
    expect(draftDescriptor(capV2(), "Cards")).toMatchObject({
      route: [{ navigation: "board", set: "Boards" }],
      refused: {
        insert: "its rows name their parent in Boards by no foreign key the metadata declares",
      },
    });
  });

  it("refuses a write whose draft cannot be found, or whose imports the steps cannot call", () => {
    // No SiblingEntity on a node: its draft cannot be found; nor that of a parent under it.
    const blind = changed(sadl(), (m) => {
      delete m.entityTypes["ZVOYAGE_SRV.ZC_VoyageLegTPType"]!.navigations.SiblingEntity;
    });
    const why = "its draft has a key of its own, and its type has no SiblingEntity to find it by";
    expect(draftDescriptor(blind, "ZC_VoyageLegTP")?.refused).toEqual({ update: why, delete: why });
    expect(draftDescriptor(blind, "ZC_VoyageStopTP")?.refused).toEqual({
      insert: "its parent ZC_VoyageLegTP has no SiblingEntity to find its draft by",
    });
    // An import that leaves a key property out, or needs a parameter the steps cannot fill.
    const keyless = changed(sadl(), (m) => {
      const edit = m.operations.find((op) => op.name === "ZC_VoyageTPEdit")!;
      edit.parameters = edit.parameters.filter((parameter) => parameter.name !== "DraftUUID");
    });
    expect(draftDescriptor(keyless, "ZC_VoyageTP")?.refused).toEqual({
      insert: "its ZC_VoyageTPEdit takes no parameter for the key property DraftUUID",
      update: "its ZC_VoyageTPEdit takes no parameter for the key property DraftUUID",
    });
    const demanding = changed(sadl(), (m) => {
      const activate = m.operations.find((op) => op.name === "ZC_VoyageTPActivation")!;
      activate.parameters.push({ ...activate.parameters[0]!, name: "Reason", nullable: false });
    });
    expect(draftDescriptor(demanding, "ZC_VoyageTP")?.refused.update).toBe(
      "its ZC_VoyageTPActivation needs the parameter Reason, which the draft steps cannot fill",
    );
    // Writable: the facts writeRefusal judges by.
    expect(draftWriteFacts(sadl(), "ZC_VoyageLegTP")).toEqual({
      draftRefused: {},
      insertable: true,
    });
  });

  it("refuses a node whose route ends at another root than the one it is activated through", () => {
    const VIA = `@${VOCABULARY.Common}.DraftActivationVia`;
    // The fixture's leg names its voyage: the route agrees.
    expect(sadl().entitySets.ZC_VoyageLegTP!.annotations[VIA]).toEqual([
      "ZVOYAGE_SRV.ZVOYAGE_SRV_Entities/ZC_VoyageTP",
    ]);
    expect(draftDescriptor(sadl(), "ZC_VoyageLegTP")?.refused).toEqual({});
    const via = (...names: string[]) =>
      changed(sadl(), (m) => {
        m.entitySets.ZC_VoyageLegTP!.annotations[VIA] = names.map(
          (name) => `ZVOYAGE_SRV.ZVOYAGE_SRV_Entities/${name}`,
        );
      });
    const why =
      "its composition parents lead to the draft root ZC_VoyageTP, but it is activated through ZC_CrewTP";
    expect(draftDescriptor(via("ZC_CrewTP"), "ZC_VoyageLegTP")?.refused).toEqual({
      insert: why,
      update: why,
      delete: why,
    });
    // One of several, or a name that is no draft root (a value help's), says nothing against it.
    expect(draftDescriptor(via("ZC_CrewTP", "ZC_VoyageTP"), "ZC_VoyageLegTP")?.refused).toEqual({});
    expect(draftDescriptor(via("I_DraftAdministrativeData"), "ZC_VoyageLegTP")?.refused).toEqual(
      {},
    );
  });
});
