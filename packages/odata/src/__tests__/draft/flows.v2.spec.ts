import { describe, expect, it } from "vite-plus/test";

import { draftDescriptor } from "../../draft";
import { draftChange, draftCreate, draftRemove } from "../../draft/flows";
import type { ODataError } from "../../transport";
import { isODataWriteError } from "../../write";
import { rejection } from "../service/helpers";
import {
  CAP2,
  CARD,
  fakeFlow,
  noContent,
  ok,
  RAP2,
  refused,
  SADL,
  ZERO,
  type FakeReply,
} from "./helpers";

/**
 * The draft flows on OData v2, over a fake `send` that answers as SAP's own v2 mock
 * (DraftEnabledMockServer) does: Edit makes a draft with a DraftUUID of its own, Activation
 * answers the active row with the zero DraftUUID (keeping the draft's stale `__metadata.uri`),
 * a draft's DELETE drops it. SAP CAP's adapter shares the key and answers `201` with `Location`.
 */

const ID = "4500000001";
/** The DraftUUID Edit (or POST) gives the voyage's draft; a leg's, a stop's, a note's. */
const D = "11111111-1111-4111-8111-111111111111";
const N = "22222222-2222-4222-8222-222222222222";
const KITE = "33333333-3333-4333-8333-333333333333";
const LINE = "44444444-4444-4444-8444-444444444444";

const draftKeys = (uuid: string) => `DraftUUID=guid'${uuid}'&IsActiveEntity=false`;
const ACTIVE = `ZC_VoyageTP(VoyageID='${ID}',DraftUUID=guid'${ZERO}',IsActiveEntity=true)`;
const DRAFT = `ZC_VoyageTP(VoyageID='${ID}',DraftUUID=guid'${D}',IsActiveEntity=false)`;
const EDIT = `POST ZC_VoyageTPEdit?VoyageID='${ID}'&DraftUUID=guid'${ZERO}'&IsActiveEntity=true&PreserveChanges=true`;
const PREPARE = `POST ZC_VoyageTPPreparation?VoyageID='${ID}'&${draftKeys(D)}`;
const ACTIVATE = `POST ZC_VoyageTPActivation?VoyageID='${ID}'&${draftKeys(D)}`;
const DISCARD = `DELETE ${DRAFT} [*]`;

const uri = (set: string, predicate: string) => ({
  uri: `https://example.com/sap/opu/odata/sap/ZVOYAGE_SRV/${set}(${predicate})`,
});
/** A voyage as the service answers it, `{ d: … }`. */
const voyage = (active: boolean, extra: Record<string, unknown> = {}) => ({
  d: {
    __metadata: uri("ZC_VoyageTP", `VoyageID='${ID}',DraftUUID=guid'${D}',IsActiveEntity=false`),
    VoyageID: ID,
    DraftUUID: active ? ZERO : D,
    IsActiveEntity: active,
    HasActiveEntity: !active,
    HasDraftEntity: false,
    Edit_ac: active,
    Title: "Northbound",
    Captain: "Ahab",
    ...extra,
  },
});
const leg = (active: boolean, extra: Record<string, unknown> = {}) => ({
  d: {
    VoyageID: ID,
    LegNo: "0010",
    DraftUUID: active ? ZERO : N,
    IsActiveEntity: active,
    Port: "Oslo",
    ...extra,
  },
});

const voyages = () => draftDescriptor(SADL.model(), "ZC_VoyageTP")!;
const descriptor = (set: string) => draftDescriptor(SADL.model(), set)!;

describe("draft flows on OData v2: a SADL root", () => {
  it("updates: Edit gives the draft's own key, MERGE, Preparation, Activation; JSON declared", async () => {
    const flow = fakeFlow(SADL, [
      ok(voyage(false)),
      noContent(),
      ok(voyage(false)),
      ok(voyage(true, { Title: "Southbound" })),
    ]);
    const result = await draftChange(
      flow.context,
      voyages(),
      { VoyageID: ID },
      { Title: "Southbound" },
      "update",
      undefined,
    );
    expect(flow.sent).toEqual([EDIT, `MERGE ${DRAFT} {"Title":"Southbound"}`, PREPARE, ACTIVATE]);
    // The draft imports declare JSON (the sap dialect alone would not); the MERGE has a body.
    expect(flow.requests.map((request) => request.headers?.["Content-Type"])).toEqual([
      "application/json",
      undefined,
      "application/json",
      "application/json",
    ]);
    // The saved row by its properties (Activation keeps the draft's stale __metadata.uri).
    expect(result).toEqual({
      row: { VoyageID: ID, Title: "Southbound", Captain: "Ahab" },
      key: { VoyageID: ID },
    });
    flow.done();
  });

  it("inserts: POST makes a draft with an empty VoyageID; Activation's answer gives the number", async () => {
    const flow = fakeFlow(SADL, [
      ok(voyage(false, { VoyageID: "" }), {}, 201),
      ok(voyage(false, { VoyageID: "" })),
      ok(voyage(true)),
    ]);
    const result = await draftCreate(flow.context, voyages(), { Title: "New", Captain: "Nemo" });
    expect(flow.sent).toEqual([
      'POST ZC_VoyageTP {"Title":"New","Captain":"Nemo"}',
      `POST ZC_VoyageTPPreparation?VoyageID=''&${draftKeys(D)}`,
      `POST ZC_VoyageTPActivation?VoyageID=''&${draftKeys(D)}`,
    ]);
    expect(result.key).toEqual({ VoyageID: ID });
    flow.done();
  });

  it("deletes the active row: a plain DELETE with the zero DraftUUID", async () => {
    const flow = fakeFlow(SADL, [noContent()]);
    await draftRemove(flow.context, voyages(), { VoyageID: ID }, undefined);
    expect(flow.sent).toEqual([`DELETE ${ACTIVE}`]);
  });

  it("finds the draft through SiblingEntity when Edit's answer names none", async () => {
    const flow = fakeFlow(SADL, [
      noContent(),
      ok(voyage(false)),
      noContent(),
      ok(voyage(false)),
      ok(voyage(true)),
    ]);
    await draftChange(
      flow.context,
      voyages(),
      { VoyageID: ID },
      { Title: "x" },
      "update",
      undefined,
    );
    expect(flow.sent.slice(0, 3)).toEqual([
      EDIT,
      `GET ${ACTIVE}/SiblingEntity?$select=VoyageID,DraftUUID,IsActiveEntity`,
      `MERGE ${DRAFT} {"Title":"x"}`,
    ]);
    // An Edit whose draft cannot be found at all: an error, nothing discarded blindly.
    const lost = fakeFlow(SADL, [noContent(), noContent()]);
    const error = await rejection(() =>
      draftChange(lost.context, voyages(), { VoyageID: ID }, { Title: "x" }, "update", undefined),
    );
    expect((error as Error).message).toMatch(/made a draft and named no key of it/);
    lost.done();
  });

  it("discards the draft by its own key when a step fails, and reports the step's failure", async () => {
    for (const failing of [1, 2, 3]) {
      const replies: FakeReply[] = [
        ok(voyage(false)),
        noContent(),
        ok(voyage(false)),
        ok(voyage(true)),
      ];
      replies[failing] = refused(400, `step ${failing} failed`);
      const flow = fakeFlow(SADL, [...replies.slice(0, failing + 1), noContent()]);
      const error = await rejection(() =>
        draftChange(flow.context, voyages(), { VoyageID: ID }, { Title: "x" }, "update", undefined),
      );
      expect(error).toMatchObject({ status: 400, message: `step ${failing} failed` });
      expect(flow.sent.at(-1)).toBe(DISCARD);
      flow.done();
    }
    // An insert's draft, by the key its POST answered.
    const insert = fakeFlow(SADL, [
      ok(voyage(false, { VoyageID: "" }), {}, 201),
      refused(400, "Captain missing"),
      noContent(),
    ]);
    await rejection(() => draftCreate(insert.context, voyages(), { Title: "New" }));
    expect(insert.sent.at(-1)).toBe(
      `DELETE ZC_VoyageTP(VoyageID='',DraftUUID=guid'${D}',IsActiveEntity=false) [*]`,
    );
  });

  it("takes Activation's messages, relative to the draft or absolute, to the written row", async () => {
    const flow = fakeFlow(SADL, [
      ok(voyage(false)),
      noContent(),
      ok(voyage(false)),
      refused(400, "Multiple errors", {
        target: "Captain",
        details: [{ message: "Title missing", target: `/${DRAFT}/Title` }],
      }),
      noContent(),
    ]);
    const error = await rejection(() =>
      draftChange(flow.context, voyages(), { VoyageID: ID }, { Title: "" }, "update", undefined),
    );
    expect(error).toMatchObject({ target: "Captain", details: [{ target: "Title" }] });
  });
});

describe("draft flows on OData v2: SADL nodes", () => {
  const LEG_ACTIVE = `ZC_VoyageLegTP(VoyageID='${ID}',LegNo='0010',DraftUUID=guid'${ZERO}',IsActiveEntity=true)`;
  const LEG_DRAFT = `ZC_VoyageLegTP(VoyageID='${ID}',LegNo='0010',DraftUUID=guid'${N}',IsActiveEntity=false)`;
  const LEG_SIBLING = `GET ${LEG_ACTIVE}/SiblingEntity?$select=VoyageID,LegNo,DraftUUID,IsActiveEntity`;

  it("updates a leg: Edit of its voyage (no If-Match: no ETag), its draft by SiblingEntity, MERGE", async () => {
    const flow = fakeFlow(SADL, [
      ok(voyage(false)),
      ok(leg(false)),
      noContent(),
      ok(voyage(false)),
      ok(voyage(true)),
    ]);
    const result = await draftChange(
      flow.context,
      descriptor("ZC_VoyageLegTP"),
      { VoyageID: ID, LegNo: "0010" },
      { Port: "Bergen" },
      "update",
      undefined,
    );
    // The voyage's key from the leg's own (the constraint): no read.
    expect(flow.sent).toEqual([
      EDIT,
      LEG_SIBLING,
      `MERGE ${LEG_DRAFT} {"Port":"Bergen"}`,
      PREPARE,
      ACTIVATE,
    ]);
    expect(result).toEqual({});
    flow.done();
  });

  it("deletes a leg's draft (If-Match *), Activation deletes the active one", async () => {
    const flow = fakeFlow(SADL, [
      ok(voyage(false)),
      ok(leg(false)),
      noContent(),
      ok(voyage(false)),
      ok(voyage(true)),
    ]);
    await draftRemove(
      flow.context,
      descriptor("ZC_VoyageLegTP"),
      { VoyageID: ID, LegNo: "0010" },
      undefined,
    );
    expect(flow.sent).toEqual([EDIT, LEG_SIBLING, `DELETE ${LEG_DRAFT} [*]`, PREPARE, ACTIVATE]);
  });

  it("a leg with no draft in its voyage's draft: INVALID_KEY, the voyage's draft discarded", async () => {
    const flow = fakeFlow(SADL, [ok(voyage(false)), noContent(), noContent()]);
    const error = await rejection(() =>
      draftChange(
        flow.context,
        descriptor("ZC_VoyageLegTP"),
        { VoyageID: ID, LegNo: "0010" },
        { Port: "x" },
        "update",
        undefined,
      ),
    );
    expect(isODataWriteError(error) && error.code).toBe("INVALID_KEY");
    expect((error as Error).message).toBe(
      "The ZC_VoyageLegTP row has no draft in its root's draft",
    );
    expect(flow.sent).toEqual([EDIT, LEG_SIBLING, DISCARD]);
    flow.done();
  });

  it("inserts a leg through the voyage draft's navigation; its key only once the service numbered it", async () => {
    const insert = (LegNo: string) =>
      fakeFlow(SADL, [
        ok(voyage(false)),
        ok(leg(false, { LegNo }), {}, 201),
        ok(voyage(false)),
        ok(voyage(true)),
      ]);
    const unnumbered = insert("");
    const result = await draftCreate(unnumbered.context, descriptor("ZC_VoyageLegTP"), {
      VoyageID: ID,
      Port: "Oslo",
    });
    expect(unnumbered.sent).toEqual([
      EDIT,
      `POST ${DRAFT}/to_Leg {"Port":"Oslo"}`,
      PREPARE,
      ACTIVATE,
    ]);
    expect(result.key).toBeUndefined();
    const numbered = insert("0020");
    expect(
      (
        await draftCreate(numbered.context, descriptor("ZC_VoyageLegTP"), {
          VoyageID: ID,
          Port: "Oslo",
        })
      ).key,
    ).toEqual({ VoyageID: ID, LegNo: "0020" });
  });

  it("inserts a stop under a leg: the leg's draft by SiblingEntity, inside the voyage's draft", async () => {
    const flow = fakeFlow(SADL, [
      ok(voyage(false)),
      ok(leg(false)),
      ok(
        { d: { VoyageID: ID, LegNo: "0010", StopNo: "0001", DraftUUID: N, IsActiveEntity: false } },
        {},
        201,
      ),
      ok(voyage(false)),
      ok(voyage(true)),
    ]);
    const result = await draftCreate(flow.context, descriptor("ZC_VoyageStopTP"), {
      VoyageID: ID,
      LegNo: "0010",
      StopNo: "0001",
      Harbour: "Tromsø",
    });
    expect(flow.sent).toEqual([
      EDIT,
      LEG_SIBLING,
      `POST ${LEG_DRAFT}/to_Stop {"StopNo":"0001","Harbour":"Tromsø"}`,
      PREPARE,
      ACTIVATE,
    ]);
    expect(result.key).toEqual({ VoyageID: ID, LegNo: "0010", StopNo: "0001" });
  });

  it("updates a stop, whose route starts without a navigation: the root's key from its own", async () => {
    const STOP_ACTIVE = `ZC_VoyageStopTP(VoyageID='${ID}',LegNo='0010',StopNo='0001',DraftUUID=guid'${ZERO}',IsActiveEntity=true)`;
    const flow = fakeFlow(SADL, [
      ok(voyage(false)),
      ok({
        d: { VoyageID: ID, LegNo: "0010", StopNo: "0001", DraftUUID: N, IsActiveEntity: false },
      }),
      noContent(),
      ok(voyage(false)),
      ok(voyage(true)),
    ]);
    await draftChange(
      flow.context,
      descriptor("ZC_VoyageStopTP"),
      { VoyageID: ID, LegNo: "0010", StopNo: "0001" },
      { Harbour: "Bodø" },
      "update",
      undefined,
    );
    expect(flow.sent.slice(0, 3)).toEqual([
      EDIT,
      `GET ${STOP_ACTIVE}/SiblingEntity?$select=VoyageID,LegNo,StopNo,DraftUUID,IsActiveEntity`,
      `MERGE ZC_VoyageStopTP(VoyageID='${ID}',LegNo='0010',StopNo='0001',DraftUUID=guid'${N}',IsActiveEntity=false) {"Harbour":"Bodø"}`,
    ]);
  });

  it("a stop's key without the part its route reads (LegNo): MISSING_KEY, nothing sent", async () => {
    const flow = fakeFlow(SADL, []);
    const error = await rejection(() =>
      draftRemove(
        flow.context,
        descriptor("ZC_VoyageStopTP"),
        { VoyageID: ID, StopNo: "0001" },
        undefined,
      ),
    );
    expect(error).toMatchObject({ code: "MISSING_KEY", property: "LegNo" });
    expect(flow.sent).toEqual([]);
  });

  it("updates a voyage's one note through the voyage's draft", async () => {
    const flow = fakeFlow(SADL, [
      ok(voyage(false)),
      ok({ d: { VoyageID: ID, DraftUUID: N, IsActiveEntity: false, Text: "old" } }),
      noContent(),
      ok(voyage(false)),
      ok(voyage(true)),
    ]);
    await draftChange(
      flow.context,
      descriptor("ZC_VoyageNoteTP"),
      { VoyageID: ID },
      { Text: "new" },
      "update",
      undefined,
    );
    expect(flow.sent.slice(1, 3)).toEqual([
      `GET ZC_VoyageNoteTP(VoyageID='${ID}',DraftUUID=guid'${ZERO}',IsActiveEntity=true)/SiblingEntity?$select=VoyageID,DraftUUID,IsActiveEntity`,
      `MERGE ZC_VoyageNoteTP(VoyageID='${ID}',DraftUUID=guid'${N}',IsActiveEntity=false) {"Text":"new"}`,
    ]);
  });

  it("takes an absolute target in the leg's own set to its field", async () => {
    const flow = fakeFlow(SADL, [
      ok(voyage(false)),
      ok(leg(false)),
      noContent(),
      ok(voyage(false)),
      refused(400, "Port unknown", { target: `/${LEG_DRAFT}/Port` }),
      noContent(),
    ]);
    const error = await rejection(() =>
      draftChange(
        flow.context,
        descriptor("ZC_VoyageLegTP"),
        { VoyageID: ID, LegNo: "0010" },
        { Port: "?" },
        "update",
        undefined,
      ),
    );
    expect(error).toMatchObject({ status: 400, target: "Port" });
    expect(flow.sent.at(-1)).toBe(DISCARD);
  });

  it("an insert's failing activation: a message about the new leg at its field, another new leg's about the row", async () => {
    const OTHER = "77777777-7777-4777-8777-777777777777";
    const target = (uuid: string) =>
      `/ZC_VoyageLegTP(VoyageID='${ID}',LegNo='',DraftUUID=guid'${uuid}',IsActiveEntity=false)/Port`;
    const flow = fakeFlow(SADL, [
      ok(voyage(false)),
      ok(leg(false, { LegNo: "" }), {}, 201),
      ok(voyage(false)),
      refused(400, "Multiple errors", {
        details: [
          { message: "Port unknown", target: target(N) },
          { message: "Port taken", target: target(OTHER) },
        ],
      }),
      noContent(),
    ]);
    const error = await rejection(() =>
      draftCreate(flow.context, descriptor("ZC_VoyageLegTP"), { VoyageID: ID, Port: "?" }),
    );
    expect((error as ODataError).details.map((detail) => detail.target)).toEqual([
      "Port",
      undefined,
    ]);
    expect(flow.sent.at(-1)).toBe(DISCARD);
  });

  it("inserts a crew member (ActiveUUID shape): no key, the draft row's UUID is not the saved row's", async () => {
    const CREW = "88888888-8888-4888-8888-888888888888";
    const DRAFT_MEMBER = "99999999-9999-4999-8999-999999999999";
    const flow = fakeFlow(SADL, [
      ok({ d: { CrewUUID: D, ActiveUUID: CREW, IsActiveEntity: false, CrewName: "Blue" } }),
      ok(
        { d: { MemberUUID: DRAFT_MEMBER, ActiveUUID: null, CrewUUID: D, IsActiveEntity: false } },
        {},
        201,
      ),
      ok({ d: { CrewUUID: D, IsActiveEntity: false } }),
      ok({ d: { CrewUUID: CREW, IsActiveEntity: true, CrewName: "Blue" } }),
    ]);
    const result = await draftCreate(flow.context, descriptor("ZC_CrewMemberTP"), {
      CrewUUID: CREW,
      MemberName: "Ishmael",
    });
    expect(flow.sent).toEqual([
      `POST ZC_CrewTPEdit?CrewUUID=guid'${CREW}'&IsActiveEntity=true&PreserveChanges=true`,
      `POST ZC_CrewTP(CrewUUID=guid'${D}',IsActiveEntity=false)/to_Member {"MemberName":"Ishmael"}`,
      `POST C0FFEE1234567890ABCDEF0123Preparation?CrewUUID=guid'${D}'&IsActiveEntity=false`,
      `POST ZC_CrewTPActivation?CrewUUID=guid'${D}'&IsActiveEntity=false`,
    ]);
    expect(result).not.toHaveProperty("key");
    flow.done();
  });
});

describe("draft flows on OData v2: leftovers", () => {
  const NOW = Date.parse("2026-12-05T12:00:00Z");
  const admin = (minutesAgo: number, mine = true) =>
    ok({
      d: {
        DraftIsCreatedByMe: mine,
        InProcessByUser: "",
        LastChangeDateTime: `/Date(${NOW - minutesAgo * 60_000}+0000)/`,
      },
    });
  const locked = () => refused(409, "Voyage is locked by user OTHER");

  it("reclaims an own draft left over ten minutes ago: found by SiblingEntity, discarded, Edit again", async () => {
    const flow = fakeFlow(
      SADL,
      [
        locked(),
        admin(11),
        ok(voyage(false)),
        noContent(),
        ok(voyage(false)),
        noContent(),
        ok(voyage(false)),
        ok(voyage(true)),
      ],
      { leftovers: "reclaim", now: NOW },
    );
    await draftChange(
      flow.context,
      voyages(),
      { VoyageID: ID },
      { Title: "x" },
      "update",
      undefined,
    );
    expect(flow.sent.slice(0, 5)).toEqual([
      EDIT,
      `GET ${ACTIVE}/DraftAdministrativeData`,
      `GET ${ACTIVE}/SiblingEntity?$select=VoyageID,DraftUUID,IsActiveEntity`,
      DISCARD,
      EDIT,
    ]);
    flow.done();
  });

  it("a young own draft, another user's, or one that cannot be found: DRAFT_LOCKED, nothing discarded", async () => {
    for (const replies of [
      [locked(), admin(5)],
      [locked(), admin(60, false)],
      [locked(), admin(60), noContent()],
    ]) {
      const flow = fakeFlow(SADL, replies, { leftovers: "reclaim", now: NOW });
      const error = await rejection(() =>
        draftChange(flow.context, voyages(), { VoyageID: ID }, { Title: "x" }, "update", undefined),
      );
      expect(isODataWriteError(error) && error.code).toBe("DRAFT_LOCKED");
      expect(flow.sent.some((sent) => sent.startsWith("DELETE"))).toBe(false);
      flow.done();
    }
  });
});

describe("draft flows on OData v2: RAP and SAP CAP", () => {
  const kite = (active: boolean, extra: Record<string, unknown> = {}) => ({
    d: {
      __metadata: { etag: `W/"datetimeoffset'2026-12-05T10%3A00%3A00Z'"` },
      KiteUUID: KITE,
      IsActiveEntity: active,
      KiteName: "Hawk",
      Colour: "red",
      ...extra,
    },
  });
  const KITE_DRAFT = `KiteUUID=guid'${KITE}'&IsActiveEntity=false`;

  it("RAP on v2: If-Match * on every step of the root's draft (an ETag), discarded with its DiscardAction", async () => {
    const kites = draftDescriptor(RAP2.model(), "ZC_KiteTP")!;
    const flow = fakeFlow(RAP2, [
      ok(kite(false)),
      noContent(),
      ok({ d: {} }),
      refused(400, "Colour unknown", { target: "Colour" }),
      ok({ d: {} }),
    ]);
    const error = await rejection(() =>
      draftChange(flow.context, kites, { KiteUUID: KITE }, { Colour: "x" }, "update", 'W/"token"'),
    );
    expect(error).toMatchObject({ status: 400, target: "Colour" });
    expect(flow.sent).toEqual([
      `POST ZC_KiteTPEdit?KiteUUID=guid'${KITE}'&IsActiveEntity=true&PreserveChanges=true [W/"token"]`,
      `MERGE ZC_KiteTP(KiteUUID=guid'${KITE}',IsActiveEntity=false) [*] {"Colour":"x"}`,
      `POST ZC_KiteTPPrepare?${KITE_DRAFT} [*]`,
      `POST ZC_KiteTPActivate?${KITE_DRAFT} [*]`,
      `POST ZC_KiteTPDiscard?${KITE_DRAFT} [*]`,
    ]);
  });

  it("RAP on v2: a node without an ETag is changed without If-Match, under Edit [*] of its root", async () => {
    const lines = draftDescriptor(RAP2.model(), "ZC_KiteLineTP")!;
    const flow = fakeFlow(RAP2, [
      ok({ d: { KiteUUID: KITE } }),
      ok(kite(false)),
      ok({ d: { LineUUID: LINE, KiteUUID: KITE, IsActiveEntity: false, Length: 3 } }),
      noContent(),
      ok({ d: {} }),
      ok(kite(true)),
    ]);
    await draftChange(flow.context, lines, { LineUUID: LINE }, { Length: 4 }, "update", undefined);
    expect(flow.sent).toEqual([
      `GET ZC_KiteLineTP(LineUUID=guid'${LINE}',IsActiveEntity=true)/to_Kite?$select=KiteUUID`,
      `POST ZC_KiteTPEdit?KiteUUID=guid'${KITE}'&IsActiveEntity=true&PreserveChanges=true [*]`,
      `GET ZC_KiteLineTP(LineUUID=guid'${LINE}',IsActiveEntity=true)/SiblingEntity?$select=LineUUID,IsActiveEntity`,
      `MERGE ZC_KiteLineTP(LineUUID=guid'${LINE}',IsActiveEntity=false) {"Length":4}`,
      `POST ZC_KiteTPPrepare?${KITE_DRAFT} [*]`,
      `POST ZC_KiteTPActivate?${KITE_DRAFT} [*]`,
    ]);
  });

  const BOARD = "55555555-5555-4555-8555-555555555555";
  const board = (active: boolean) => ({
    d: {
      __metadata: { etag: 'W/"2026-12-05T10:00:00Z"' },
      ID: BOARD,
      title: "B",
      IsActiveEntity: active,
    },
  });
  const BOARD_DRAFT = `ID=guid'${BOARD}'&IsActiveEntity=false`;

  it("SAP CAP over v2: Edit answered 201 with Location, the steps with If-Match *, JSON declared", async () => {
    const boards = draftDescriptor(CAP2.model(), "Boards")!;
    const flow = fakeFlow(CAP2, [
      ok(board(false), { location: `Boards(ID=guid'${BOARD}',IsActiveEntity=false)` }, 201),
      ok(board(false)),
      ok(board(false)),
      ok(board(true)),
    ]);
    const result = await draftChange(
      flow.context,
      boards,
      { ID: BOARD },
      { title: "C" },
      "update",
      'W/"t"',
    );
    expect(flow.sent).toEqual([
      `POST Boards_draftEdit?ID=guid'${BOARD}'&IsActiveEntity=true&PreserveChanges=true [W/"t"]`,
      `MERGE Boards(ID=guid'${BOARD}',IsActiveEntity=false) [*] {"title":"C"}`,
      `POST Boards_draftPrepare?${BOARD_DRAFT} [*]`,
      `POST Boards_draftActivate?${BOARD_DRAFT} [*]`,
    ]);
    for (const at of [0, 2, 3]) {
      expect(flow.requests[at]!.headers?.["Content-Type"]).toBe("application/json");
    }
    expect(result.key).toEqual({ ID: BOARD });
  });

  it("SAP CAP over v2: a card's board read by navigation, its draft by SiblingEntity", async () => {
    const cards = draftDescriptor(CAP2.model(), "Cards")!;
    const flow = fakeFlow(CAP2, [
      ok({ d: { ID: BOARD } }),
      ok(board(false), {}, 201),
      ok({ d: { ID: CARD, IsActiveEntity: false, text: "t" } }),
      ok({ d: { ID: CARD, IsActiveEntity: false, text: "u" } }),
      ok(board(false)),
      ok(board(true)),
    ]);
    await draftChange(flow.context, cards, { ID: CARD }, { text: "u" }, "update", undefined);
    expect(flow.sent).toEqual([
      `GET Cards(ID=guid'${CARD}',IsActiveEntity=true)/board?$select=ID`,
      `POST Boards_draftEdit?ID=guid'${BOARD}'&IsActiveEntity=true&PreserveChanges=true [*]`,
      `GET Cards(ID=guid'${CARD}',IsActiveEntity=true)/SiblingEntity?$select=ID,IsActiveEntity`,
      `MERGE Cards(ID=guid'${CARD}',IsActiveEntity=false) {"text":"u"}`,
      `POST Boards_draftPrepare?${BOARD_DRAFT} [*]`,
      `POST Boards_draftActivate?${BOARD_DRAFT} [*]`,
    ]);
  });

  it("SAP CAP over v2: a delete past an own leftover draft, found by SiblingEntity", async () => {
    const NOW = Date.parse("2026-12-05T12:00:00Z");
    const boards = draftDescriptor(CAP2.model(), "Boards")!;
    const blocked = () =>
      refused(403, "Draft exists", { code: "DRAFT_ACTIVE_DELETE_FORBIDDEN_DRAFT_EXISTS" });
    const flow = fakeFlow(
      CAP2,
      [
        blocked(),
        ok({
          d: { DraftIsCreatedByMe: true, LastChangeDateTime: `/Date(${NOW - 3_600_000}+0000)/` },
        }),
        ok(board(false)),
        noContent(),
        noContent(),
      ],
      { leftovers: "reclaim", now: NOW },
    );
    await draftRemove(flow.context, boards, { ID: BOARD }, 'W/"t"');
    expect(flow.sent).toEqual([
      `DELETE Boards(ID=guid'${BOARD}',IsActiveEntity=true) [W/"t"]`,
      `GET Boards(ID=guid'${BOARD}',IsActiveEntity=true)/DraftAdministrativeData`,
      `GET Boards(ID=guid'${BOARD}',IsActiveEntity=true)/SiblingEntity?$select=ID,IsActiveEntity`,
      `DELETE Boards(ID=guid'${BOARD}',IsActiveEntity=false) [*]`,
      `DELETE Boards(ID=guid'${BOARD}',IsActiveEntity=true) [W/"t"]`,
    ]);
    flow.done();
  });
});
