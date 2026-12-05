import type { ServiceModel } from "../../edm/model";
import { model, SAP_V2, SAP_V4, STD_V2, STD_V4 } from "../codec/helpers";

/** The RAP-shaped service: `Projects` (root, with a DiscardAction) and `Tasks` (node). */
export const rap = (): ServiceModel => model("drafts-rap-v4-synthetic.xml");
/** The SAP CAP-shaped service: `Boards` → `Cards` → `Checks`, and `Labels` (a root alone). */
export const cap = (): ServiceModel => model("drafts-cap-v4-synthetic.xml");
/**
 * The SADL-shaped OData v2 service: `ZC_VoyageTP` (root, late-numbered `VoyageID`, `DraftUUID`)
 * → `ZC_VoyageLegTP` → `ZC_VoyageStopTP` (no navigation back), `ZC_VoyageNoteTP` (the one note of
 * a voyage), and `ZC_CrewTP` (`ActiveUUID`, a hashed Preparation import).
 */
export const sadl = (): ServiceModel => model("drafts-v2-sadl-synthetic.xml");
/** RAP on OData v2: `ZC_KiteTP` (root, a DiscardAction, an ETag) and `ZC_KiteLineTP` (node). */
export const rapV2 = (): ServiceModel => model("drafts-v2-rap-synthetic.xml");
/** SAP CAP through its v2 adapter: `Boards` (root, an ETag) and `Cards` (node). */
export const capV2 = (): ServiceModel => model("drafts-cap-v2-synthetic.xml");

export const RAP = { model: rap, ctx: SAP_V4 };
export const CAP = { model: cap, ctx: STD_V4 };
export const SADL = { model: sadl, ctx: SAP_V2 };
export const RAP2 = { model: rapV2, ctx: SAP_V2 };
export const CAP2 = { model: capV2, ctx: STD_V2 };

/** The active row's `DraftUUID` on SADL. */
export const ZERO = "00000000-0000-0000-0000-000000000000";

export const NS = "com.sap.gateway.srvd.zui_projects.v0001";
export const PROJECT = "11111111-1111-4111-8111-111111111111";
export const TASK = "22222222-2222-4222-8222-222222222222";
export const BOARD = "33333333-3333-4333-8333-333333333333";
export const CARD = "44444444-4444-4444-8444-444444444444";
export const CHECK = "55555555-5555-4555-8555-555555555555";

/** A model with changes, the cached fixture left as it is. */
export function changed(base: ServiceModel, change: (model: ServiceModel) => void): ServiceModel {
  const copy = structuredClone(base);
  change(copy);
  return copy;
}

import type { ODataRequest, ODataResponse, ProtocolContext } from "../../protocol";
import { ODataError } from "../../transport";
import type { DraftFlowContext } from "../../draft/flows";
import { leftoverStrategy, type DraftLeftovers } from "../../draft/leftovers";

/** A reply of the fake `send`: an answer, or the service's refusal. */
export type FakeReply = ODataResponse | ODataError;

export const ok = (
  body?: unknown,
  headers: Record<string, string> = {},
  status = 200,
): ODataResponse => ({
  status,
  headers,
  body,
});
export const noContent = (): ODataResponse => ({ status: 204, headers: {}, body: undefined });

/** The service's refusal, as the transport throws it. */
export function refused(
  status: number,
  message: string,
  extra: { code?: string; target?: string; details?: ODataError["details"]; ifMatch?: string } = {},
): ODataError {
  return new ODataError({
    kind: "http",
    status,
    message,
    request: { method: "POST", url: "x", ...(extra.ifMatch ? { ifMatch: extra.ifMatch } : {}) },
    ...(extra.code ? { code: extra.code } : {}),
    ...(extra.target ? { target: extra.target } : {}),
    details: extra.details ?? [],
  });
}

/** `METHOD path?query [If-Match] body`, for reading what a flow sent. */
export function line(request: ODataRequest): string {
  const query = request.query?.map(([name, value]) => `${name}=${value}`).join("&");
  const ifMatch = request.headers?.["If-Match"];
  const body = request.body === undefined ? "" : ` ${JSON.stringify(request.body)}`;
  return `${request.method} ${decodeURIComponent(request.path)}${query ? `?${query}` : ""}${ifMatch ? ` [${ifMatch}]` : ""}${body}`;
}

/** A flow context over a fake `send` answering from a script, and what it sent. */
export function fakeFlow(
  base: { model: () => ServiceModel; ctx: ProtocolContext },
  replies: FakeReply[],
  options: { leftovers?: DraftLeftovers; now?: number } = {},
): {
  context: DraftFlowContext;
  sent: string[];
  requests: ODataRequest[];
  discardFailures: unknown[];
  done(): void;
} {
  const sent: string[] = [];
  const requests: ODataRequest[] = [];
  const discardFailures: unknown[] = [];
  const script = [...replies];
  const answer = async (request: ODataRequest): Promise<ODataResponse> => {
    sent.push(line(request));
    requests.push(request);
    const reply = script.shift();
    if (!reply) throw new Error(`Unscripted request: ${line(request)}`);
    if (reply instanceof ODataError) throw reply;
    return reply;
  };
  const context: DraftFlowContext = {
    model: base.model(),
    ctx: base.ctx,
    leftovers: leftoverStrategy(options.leftovers),
    now: () => options.now ?? Date.parse("2026-12-04T12:00:00Z"),
    onDiscardFailure: (error) => discardFailures.push(error),
    serialize: (_root, _key, _first, run) => run(),
    send: async (request) => answer(request),
    sendDiscard: async (request) => answer(request),
  };
  return {
    context,
    sent,
    requests,
    discardFailures,
    done: () => {
      if (script.length > 0) throw new Error(`${script.length} replies were never asked for`);
    },
  };
}
