import { describe, expect, it } from "vite-plus/test";

import { createODataService, type ODataService } from "../../service";
import { sendEach } from "../../service/batch";
import { createSession } from "../../transport";
import { server, type Received } from "../batch-server";
import { json } from "../service/helpers";
import { changed, NS, PROJECT, rap, sadl, TASK, ZERO } from "./helpers";

const ROOT = "https://sap.example.com/sap/opu/odata4/sap/zui_projects/0001";
const ACTIVE = `Projects(ProjectUUID=${PROJECT},IsActiveEntity=true)`;
const DRAFT = `Projects(ProjectUUID=${PROJECT},IsActiveEntity=false)`;

const project = (active: boolean, name = "Lab") => ({
  "@odata.etag": 'W/"1"',
  ProjectUUID: PROJECT,
  ProjectName: name,
  Budget: "10.00",
  IsActiveEntity: active,
  HasActiveEntity: !active,
  HasDraftEntity: false,
  DraftAdministrativeData: null,
});
const task = {
  TaskUUID: TASK,
  ProjectUUID: PROJECT,
  Title: "T",
  Done: false,
  IsActiveEntity: true,
};

/** A RAP service answering each draft step as recorded RAP traffic does. */
function rapService(): (request: Received) => Response {
  return (request) => {
    const line = `${request.method} ${request.resource}`;
    if (line.endsWith(`.Edit`)) return json(project(false));
    if (line.endsWith(`.Prepare`) || line.endsWith(`.Discard`))
      return new Response(null, { status: 204 });
    if (line.endsWith(`.Activate`)) return json(project(true, "New"));
    if (line.startsWith(`PATCH ${DRAFT}`)) return json(project(false, "New"));
    if (line.startsWith(`GET ${ACTIVE}`)) return json({ ...project(true), _Tasks: [task] });
    if (line.startsWith("GET Projects?")) return json({ value: [project(true)] });
    if (line.startsWith("GET I_DraftAdministrativeData")) return json({ value: [] });
    return new Response(`Unexpected ${line}`, { status: 500 });
  };
}

function engine(
  fetch: typeof globalThis.fetch | ((url: string, init: RequestInit) => Promise<Response>),
  auto = false,
): ODataService {
  return createODataService({
    model: rap(),
    baseUrl: ROOT,
    fetch,
    session: createSession(),
    ...(auto ? { batch: { auto: true } } : {}),
  });
}

describe("the service engine over a draft-enabled set", () => {
  it("reads the active entities by the app's key, without the draft machinery", async () => {
    const net = server(ROOT, rapService());
    const service = engine(net.fetch);
    const one = await service.readOne({
      entitySet: "Projects",
      key: { ProjectUUID: PROJECT },
      expand: [{ navigation: "_Tasks" }],
    });
    expect(one?.row).toEqual({
      ProjectUUID: PROJECT,
      ProjectName: "Lab",
      Budget: "10.00",
      _Tasks: [{ TaskUUID: TASK, ProjectUUID: PROJECT, Title: "T", Done: false }],
    });
    const all = await service.read({ entitySet: "Projects" });
    expect(all.rows).toEqual([{ ProjectUUID: PROJECT, ProjectName: "Lab", Budget: "10.00" }]);
    expect(net.log).toEqual([
      `GET ${ACTIVE}?$expand=_Tasks`,
      "GET Projects?$filter=IsActiveEntity eq true",
    ]);
  });

  it("runs an update as the draft steps, each alone", async () => {
    const net = server(ROOT, rapService());
    const result = await engine(net.fetch).update(
      "Projects",
      { ProjectUUID: PROJECT },
      { ProjectName: "New" },
      { etag: 'W/"1"' },
    );
    expect(net.log).toEqual([
      "HEAD ",
      `POST ${ACTIVE}/${NS}.Edit`,
      `PATCH ${DRAFT}`,
      `POST ${DRAFT}/${NS}.Prepare`,
      `POST ${DRAFT}/${NS}.Activate`,
    ]);
    expect(result).toMatchObject({ row: { ProjectName: "New" }, key: { ProjectUUID: PROJECT } });
  });

  it("never puts a draft write into a changeset: it runs alone after the batch", async () => {
    const net = server(ROOT, rapService());
    const service = engine(net.fetch);
    const batch = service.batch();
    const read = batch.read({ entitySet: "I_DraftAdministrativeData" });
    const written = batch
      .changeset()
      .update("Projects", { ProjectUUID: PROJECT }, { ProjectName: "New" });
    await batch.send();
    await read;
    expect(await written).toMatchObject({ row: { ProjectName: "New" } });
    expect(net.batches).toEqual([["GET I_DraftAdministrativeData"]]);
    expect(net.log).toEqual([
      "HEAD ",
      "POST $batch",
      `POST ${ACTIVE}/${NS}.Edit`,
      `PATCH ${DRAFT}`,
      `POST ${DRAFT}/${NS}.Prepare`,
      `POST ${DRAFT}/${NS}.Activate`,
    ]);
  });

  it("starts a draft write of a batch only once the $batch has been answered", async () => {
    const net = server(ROOT, rapService());
    const events: string[] = [];
    const fetch = async (url: string, init: RequestInit) => {
      const name = `${init.method ?? "GET"} ${decodeURIComponent(url.slice(ROOT.length + 1)).split("?")[0]}`;
      events.push(`> ${name}`);
      // The $batch is slow to answer.
      if (url.includes("$batch")) await new Promise((resolve) => setTimeout(resolve, 20));
      const response = await net.fetch(url, init);
      events.push(`< ${name}`);
      return response;
    };
    const service = engine(fetch);
    const batch = service.batch();
    void batch.read({ entitySet: "I_DraftAdministrativeData" });
    const written = batch
      .changeset()
      .update("Projects", { ProjectUUID: PROJECT }, { ProjectName: "New" });
    await batch.send();
    await written;
    const answered = events.indexOf("< POST $batch");
    expect(answered).toBeGreaterThan(-1);
    expect(events.indexOf(`> POST ${ACTIVE}/${NS}.Edit`)).toBeGreaterThan(answered);
    // Auto-batched: a lone read goes out alone, and the draft write after its answer.
    const auto = engine(fetch, true);
    events.length = 0;
    await Promise.all([
      auto.read({ entitySet: "I_DraftAdministrativeData" }),
      auto.update("Projects", { ProjectUUID: PROJECT }, { ProjectName: "Again" }),
    ]);
    expect(events.indexOf(`> POST ${ACTIVE}/${NS}.Edit`)).toBeGreaterThan(
      events.indexOf("< GET I_DraftAdministrativeData"),
    );
  });

  it("saves one record's writes one after the other (a double-click), others side by side", async () => {
    const net = server(ROOT, rapService());
    const service = engine(net.fetch);
    await Promise.all([
      service.update("Projects", { ProjectUUID: PROJECT }, { ProjectName: "A" }),
      service.update("Projects", { ProjectUUID: PROJECT.toUpperCase() }, { ProjectName: "B" }),
    ]);
    const steps = [
      `POST ${ACTIVE}/${NS}.Edit`,
      `PATCH ${DRAFT}`,
      `POST ${DRAFT}/${NS}.Prepare`,
      `POST ${DRAFT}/${NS}.Activate`,
    ];
    expect(
      net.log.filter((entry) => entry !== "HEAD ").map((entry) => entry.toLowerCase()),
    ).toEqual([...steps, ...steps].map((entry) => entry.toLowerCase()));
  });

  it("lets a write waiting for its record's turn give up on its own signal, the order kept", async () => {
    const net = server(ROOT, rapService());
    let release!: () => void;
    const hung = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sent: string[] = [];
    const fetch = async (url: string, init: RequestInit) => {
      const name = `${init.method ?? "GET"} ${decodeURIComponent(url.slice(ROOT.length + 1)).split("?")[0]}`;
      sent.push(name);
      // The first write's Edit hangs until released.
      if (name.endsWith(".Edit") && sent.filter((entry) => entry.endsWith(".Edit")).length === 1)
        await hung;
      return net.fetch(url, init);
    };
    const service = engine(fetch);
    const first = service.update("Projects", { ProjectUUID: PROJECT }, { ProjectName: "A" });
    await expect.poll(() => sent.at(-1)).toBe(`POST ${ACTIVE}/${NS}.Edit`);
    const before = sent.length;

    const started = performance.now();
    const second = service.update(
      "Projects",
      { ProjectUUID: PROJECT },
      { ProjectName: "B" },
      { signal: AbortSignal.timeout(100) },
    );
    const third = service.update("Projects", { ProjectUUID: PROJECT }, { ProjectName: "C" });
    await expect(second).rejects.toMatchObject({
      kind: "aborted",
      request: { method: "POST", url: `${ROOT}/${ACTIVE}/${NS}.Edit` },
    });
    const waited = performance.now() - started;
    expect(waited).toBeGreaterThanOrEqual(90);
    expect(waited).toBeLessThan(1000);
    // Nothing went out for the second, and the third still waits for the first.
    expect(sent.length).toBe(before);

    release();
    await first;
    await third;
    const steps = [
      `POST ${ACTIVE}/${NS}.Edit`,
      `PATCH ${DRAFT}`,
      `POST ${DRAFT}/${NS}.Prepare`,
      `POST ${DRAFT}/${NS}.Activate`,
    ];
    expect(sent.filter((entry) => entry !== "HEAD ")).toEqual([...steps, ...steps]);
  });

  it("runs the draft writes of one auto-batched pass alone, one after the other", async () => {
    const net = server(ROOT, rapService());
    const service = engine(net.fetch, true);
    await Promise.all([
      service.update("Projects", { ProjectUUID: PROJECT }, { ProjectName: "A" }),
      service.update("Projects", { ProjectUUID: PROJECT }, { ProjectName: "B" }),
    ]);
    const steps = [
      `POST ${ACTIVE}/${NS}.Edit`,
      `PATCH ${DRAFT}`,
      `POST ${DRAFT}/${NS}.Prepare`,
      `POST ${DRAFT}/${NS}.Activate`,
    ];
    expect(net.log).toEqual(["HEAD ", ...steps, ...steps]);
    expect(net.batches).toEqual([]);
  });

  it("runs several rows of one call (sendEach) in order, never in one $batch", async () => {
    const net = server(ROOT, rapService());
    const service = engine(net.fetch);
    const settled = await sendEach(service, 2, (index, target) =>
      target.batch
        ? target.batch.update("Projects", { ProjectUUID: PROJECT }, { ProjectName: `R${index}` })
        : service.update(
            "Projects",
            { ProjectUUID: PROJECT },
            { ProjectName: `R${index}` },
            target.init,
          ),
    );
    expect(settled.map((outcome) => outcome.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(net.batches).toEqual([]);
    expect(net.log.filter((entry) => entry.startsWith("PATCH")).length).toBe(2);
    expect(net.log.indexOf(`POST ${DRAFT}/${NS}.Activate`)).toBeLessThan(
      net.log.lastIndexOf(`POST ${ACTIVE}/${NS}.Edit`),
    );
  });

  it("logs a discard that failed through the service's warn, and reports the write's failure", async () => {
    const warned: string[] = [];
    const net = server(ROOT, (request) => {
      const line = `${request.method} ${request.resource}`;
      if (line.endsWith(".Edit")) return json(project(false));
      if (line.startsWith("PATCH"))
        return json({ error: { code: "E", message: "Bad budget" } }, { status: 400 });
      return json({ error: { code: "X", message: "Discard failed" } }, { status: 500 });
    });
    const service = createODataService({
      model: rap(),
      baseUrl: ROOT,
      fetch: net.fetch,
      session: createSession(),
      warn: (message) => warned.push(message),
    });
    await expect(
      service.update("Projects", { ProjectUUID: PROJECT }, { Budget: "1" }),
    ).rejects.toMatchObject({ status: 400, message: "Bad budget" });
    expect(warned).toEqual([
      expect.stringMatching(
        /^A draft could not be discarded; the service removes it later: .*Discard failed/,
      ),
    ]);
  });

  it("discards the draft also when the call's signal aborts after Edit", async () => {
    const controller = new AbortController();
    const net = server(ROOT, (request) => {
      const line = `${request.method} ${request.resource}`;
      if (line.endsWith(".Edit")) return json(project(false));
      if (line.startsWith("PATCH")) {
        // The call's time runs out while the draft is being changed.
        controller.abort(new Error("time limit"));
        return json(project(false, "New"));
      }
      if (line.endsWith(".Discard")) return new Response(null, { status: 204 });
      return new Response(`Unexpected ${line}`, { status: 500 });
    });
    const warned: string[] = [];
    const service = createODataService({
      model: rap(),
      baseUrl: ROOT,
      fetch: net.fetch,
      session: createSession(),
      warn: (message) => warned.push(message),
    });
    const update = service.update(
      "Projects",
      { ProjectUUID: PROJECT },
      { ProjectName: "New" },
      { signal: controller.signal },
    );
    await expect(update).rejects.toMatchObject({ kind: "aborted" });
    expect(net.log.at(-1)).toBe(`POST ${DRAFT}/${NS}.Discard`);
    // Its own signal: a time limit, not the call's.
    expect(net.signals.at(-1)).not.toBe(controller.signal);
    expect(net.signals.at(-1)?.aborted).toBe(false);
    expect(warned).toEqual([]);
  });

  it("refuses a write the draft steps cannot carry before any call, also in a batch", async () => {
    const net = server(ROOT, rapService());
    const refusing = createODataService({
      // An Activate that needs a parameter the draft steps cannot fill.
      model: changed(rap(), (m) => {
        const edit = m.operations.find((op) => op.name === `${NS}.Edit`)!;
        const activate = m.operations.find((op) => op.name === `${NS}.Activate`)!;
        activate.parameters.push({ ...edit.parameters[0]!, name: "Reason", nullable: false });
      }),
      baseUrl: ROOT,
      fetch: net.fetch,
    });
    const batch = refusing.batch();
    const refused = batch.update("Projects", { ProjectUUID: PROJECT }, { ProjectName: "X" });
    await expect(refused).rejects.toMatchObject({ code: "DRAFT_NOT_SUPPORTED" });
    await batch.send();
    expect(net.log).toEqual([]);
  });
});

describe("the service engine over an OData v2 draft-enabled set (SADL)", () => {
  const V2_ROOT = "https://sap.example.com/sap/opu/odata/sap/ZVOYAGE_SRV";
  const D = "11111111-1111-4111-8111-111111111111";
  const voyage = (active: boolean, VoyageID = "4500000001") => ({
    d: { VoyageID, DraftUUID: active ? ZERO : D, IsActiveEntity: active, Title: "T" },
  });
  /** SADL as SAP's own v2 mock answers: a draft with a DraftUUID of its own, activated to zero. */
  const sadlService = (request: Received): Response => {
    const line = `${request.method} ${request.resource}`;
    if (line.startsWith("POST ZC_VoyageTPEdit?")) return json(voyage(false));
    if (line === "POST ZC_VoyageTP") return json(voyage(false, ""), { status: 201 });
    if (line.startsWith("POST ZC_VoyageTPPreparation?")) return json(voyage(false));
    if (line.startsWith("POST ZC_VoyageTPActivation?")) return json(voyage(true));
    if (line.startsWith("MERGE ") || line.startsWith("DELETE ")) {
      return new Response(null, { status: 204 });
    }
    return new Response(`Unexpected ${line}`, { status: 500 });
  };

  it("runs the draft steps under the sap dialect, every draft import declaring JSON", async () => {
    const net = server(V2_ROOT, sadlService);
    const service = createODataService({
      model: sadl(),
      baseUrl: V2_ROOT,
      fetch: net.fetch,
      session: createSession(),
    });
    const result = await service.update(
      "ZC_VoyageTP",
      { VoyageID: "4500000001" },
      { Title: "New" },
    );
    expect(result.key).toEqual({ VoyageID: "4500000001" });
    const draft = `VoyageID='4500000001',DraftUUID=guid'${D}',IsActiveEntity=false`;
    expect(net.log).toEqual([
      "HEAD ",
      `POST ZC_VoyageTPEdit?VoyageID='4500000001'&DraftUUID=guid'${ZERO}'&IsActiveEntity=true&PreserveChanges=true`,
      `MERGE ZC_VoyageTP(${draft})`,
      `POST ZC_VoyageTPPreparation?${draft.replaceAll(",", "&")}`,
      `POST ZC_VoyageTPActivation?${draft.replaceAll(",", "&")}`,
    ]);
    // Without it SAP CAP's v2 adapter drops PreserveChanges: an Edit would take over another
    // user's expired draft. SAP's own DraftController sends it on every import.
    const imports = net.log.flatMap((line, at) => (line.startsWith("POST ") ? [at] : []));
    for (const at of imports) expect(net.headers[at]!["content-type"]).toBe("application/json");
    // A plain insert's draft and its key: Activation's.
    const created = await service.create("ZC_VoyageTP", { Title: "New" });
    expect(created.key).toEqual({ VoyageID: "4500000001" });
  });
});

describe("a save aborted under way", () => {
  /** A RAP service whose `slow` step and whose discard answer only when told to. */
  function slowService(slow: string) {
    const answer = rapService();
    const log: string[] = [];
    let release!: () => void;
    const discarded = new Promise<void>((resolve) => (release = resolve));
    const fetch = async (url: string, init: RequestInit): Promise<Response> => {
      const step = decodeURIComponent(url).replace(/^.*\.(\w+)$/, "$1");
      const name = /^\w+$/.test(step) ? step : init.method!;
      log.push(name);
      if (name === "HEAD") return new Response(null);
      if (name === "Discard") await discarded;
      else if (name === slow && !init.signal?.aborted && log.indexOf(name) === log.length - 1) {
        await new Promise((_, reject) =>
          init.signal?.addEventListener("abort", () => reject(init.signal!.reason)),
        );
      }
      const resource = decodeURIComponent(url).replace(`${ROOT}/`, "");
      return answer({ method: init.method!, resource, body: init.body } as Received);
    };
    return { log, release, service: engine(fetch as never) };
  }

  it.each(["Edit", "PATCH"])(
    "rejects at once (in %s); the record's next save waits for the discard",
    async (slow) => {
      const { log, release, service } = slowService(slow);
      const key = { ProjectUUID: PROJECT };
      const call = new AbortController();
      const first = service.update("Projects", key, { ProjectName: "A" }, { signal: call.signal });
      const second = service.update("Projects", key, { ProjectName: "B" });
      setTimeout(() => call.abort(), 5);
      await expect(first).rejects.toMatchObject({ kind: "aborted" });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(log.at(-1)).toBe("Discard");
      release();
      await second;
      expect(log.slice(-4)).toEqual(["Edit", "PATCH", "Prepare", "Activate"]);
    },
  );
});
