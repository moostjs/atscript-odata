import { describe, expect, it } from "vite-plus/test";

import { draftDescriptor, draftWriteFacts } from "../../draft";
import { VOCABULARY } from "../../edm/names";
import { draftsV4, featuresV4, gatewayV2, model } from "../codec/helpers";
import { cap, changed, rap, NS } from "./helpers";

describe("draft descriptor", () => {
  it("describes a RAP root: its actions, PreserveChanges, the DiscardAction", () => {
    expect(draftDescriptor(rap(), "Projects")).toEqual({
      set: "Projects",
      entityType: `${NS}.ProjectsType`,
      kind: "root",
      flavour: "rap",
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
    // OData v2: phase 2.
    const v2 = changed(gatewayV2(), (m) => {
      m.entitySets.OrderSet!.capabilities.draft = "root";
    });
    expect(draftDescriptor(v2, "OrderSet")?.refused).toEqual({
      insert: expect.stringMatching(/^OData v2 draft writes are not supported yet/),
      update: expect.stringMatching(/^OData v2/),
      delete: expect.stringMatching(/^OData v2/),
    });
    // A draft root without IsActiveEntity in its key.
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
    // A NewAction: drafts are created through it, which is not supported; Edit works.
    const newAction = changed(cap(), (m) => {
      const record = m.entitySets.Boards!.annotations[`@${VOCABULARY.Common}.DraftRoot`] as Record<
        string,
        unknown
      >;
      record.NewAction = "BoardService.draftNew";
    });
    expect(draftDescriptor(newAction, "Boards")?.refused).toEqual({
      insert: "the service creates its drafts through a NewAction, which is not supported",
    });
    // A parent navigation that takes no new rows.
    const closed = changed(rap(), (m) => {
      const restrictions = m.entitySets.Projects!.annotations[
        `@${VOCABULARY.Capabilities}.NavigationRestrictions`
      ] as { RestrictedProperties: { InsertRestrictions: { Insertable: unknown } }[] };
      restrictions.RestrictedProperties[0]!.InsertRestrictions.Insertable = false;
    });
    expect(draftWriteFacts(closed, "Tasks").insertable).toBe(false);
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

  it("is undefined for a set that is not draft-enabled", () => {
    expect(draftDescriptor(model("northwind-v4.xml"), "Customers")).toBeUndefined();
    expect(draftWriteFacts(model("northwind-v4.xml"), "Customers")).toEqual({});
  });
});
