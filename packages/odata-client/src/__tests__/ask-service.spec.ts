import { ClientError, TransportError } from "@atscript/db-client";
import { getMetaEntry, resetMetaCache } from "@atscript/ui";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createODataClientFactory } from "../index";
import {
  empty,
  fixture,
  fixtureXml,
  gateway,
  GATEWAY_ROOT,
  model,
  rejection,
  scriptedFetch,
  text,
  TRIPPIN,
  type RecordedCall,
  type Reply,
} from "./helpers";

afterEach(() => {
  resetMetaCache();
  vi.unstubAllGlobals();
});

const noAnswer = () => new TypeError("Failed to fetch");

/** Atscript UI asks a server whether it is there with `invalidateMeta()` and then `meta()`. */
describe.each([
  { version: "v2", root: GATEWAY_ROOT, sets: ["OrderSet", "CustomerSet"] },
  { version: "v4", root: TRIPPIN, sets: ["Airlines", "People"] },
] as const)("meta() after invalidateMeta(), on OData $version", ({ version, root, sets }) => {
  const [first, second] = sets;

  const shop = (...script: Reply[]) => {
    const { service, types, net } =
      version === "v2"
        ? gateway(script)
        : fixture(model("TripPinRESTierService.xml"), root, script, { csrf: false });
    const factory = createODataClientFactory({
      services: [{ name: "shop", service, types }],
      call: { headers: { Authorization: "Bearer me" } },
    });
    const client = (set: string) => factory(`/odata/shop/${set}`, { locale: "de" });
    return { client, calls: net.calls };
  };
  const shown = ({ method, url }: RecordedCall) => `${method} ${url.replace(/\/$/, "")}`;
  const ASKED = `HEAD ${root}`;

  it("asks the service once, and never without it", async () => {
    const { client, calls } = shop(empty(200), empty(200));
    const orders = client(first);
    const before = await orders.meta();
    expect(await orders.meta()).toBe(before);
    expect(calls).toEqual([]);

    orders.invalidateMeta();
    const after = await orders.meta();
    expect(after).toEqual(before);
    expect(after).not.toBe(before);
    expect(await client(first).meta()).toBe(after);
    expect(calls.map(shown)).toEqual([ASKED]);
    // As a data call of the client, and no fetch of a CSRF token.
    expect(calls[0]!.headers).toMatchObject({
      authorization: "Bearer me",
      "accept-language": "de",
    });
    expect(calls[0]!.headers).not.toHaveProperty("x-csrf-token");

    orders.invalidateMeta();
    await orders.meta();
    expect(calls).toHaveLength(2);
  });

  it("takes one request for all who ask at the same moment", async () => {
    const { client, calls } = shop(empty(200));
    const ask = (set: string) => {
      const own = client(set);
      own.invalidateMeta();
      return own.meta();
    };
    const [a, b, c] = await Promise.all([ask(first), ask(second), ask(first)]);
    expect(c).toBe(a);
    expect(b).not.toEqual(a);
    expect(calls.map(shown)).toEqual([ASKED]);
  });

  it("takes one request per service after Atscript UI has dropped its metadata", async () => {
    vi.stubGlobal("window", {});
    const { client, calls } = shop(empty(200));
    const load = (set: string) => getMetaEntry(`/odata/shop/${set}`, () => client(set)).meta;
    await Promise.all([load(first), load(second)]);
    expect(calls).toEqual([]);
    resetMetaCache();
    // One set after the other, as a page and its value helps load them.
    await load(first);
    await load(second);
    await load(first);
    expect(calls.map(shown)).toEqual([ASKED]);
  });

  it.each([200, 401, 403, 404, 405, 429, 500, 501])(
    "takes a %i for an answer: the reads that follow say what is wrong",
    async (status) => {
      const { client, calls } = shop(empty(status));
      const orders = client(first);
      orders.invalidateMeta();
      expect(await orders.meta()).toMatchObject({ searchable: expect.any(Boolean) });
      await orders.meta();
      expect(calls).toHaveLength(1);
    },
  );

  it.each([
    [502, 502, "STORE_FAILED"],
    [503, 502, "STORE_FAILED"],
    [504, 504, "STORE_TIMEOUT"],
  ])("rejects for a %i of a proxy with %i %s, and asks again", async (status, answered, code) => {
    const { client, calls } = shop(empty(status), empty(status), empty(200));
    const orders = client(first);
    orders.invalidateMeta();
    for (let i = 1; i <= 2; i++) {
      const error = (await rejection(() => orders.meta())) as ClientError;
      expect(error).toBeInstanceOf(ClientError);
      expect([error.status, error.body.code]).toEqual([answered, code]);
      expect(calls).toHaveLength(i);
    }
    expect(await orders.meta()).toMatchObject({ searchable: expect.any(Boolean) });
    expect(calls.map(shown)).toEqual([ASKED, ASKED, ASKED]);
  });

  it("rejects with a TransportError when there is no answer, for all who asked, and asks again", async () => {
    const { client, calls } = shop(noAnswer(), empty(200));
    const [orders, others] = [client(first), client(second)];
    orders.invalidateMeta();
    others.invalidateMeta();
    const errors = await Promise.all([
      rejection(() => orders.meta()),
      rejection(() => others.meta()),
    ]);
    for (const error of errors) {
      expect(error).toBeInstanceOf(TransportError);
      expect(error).toMatchObject({ aborted: false });
    }
    expect(calls).toHaveLength(1);
    await Promise.all([orders.meta(), others.meta()]);
    expect(calls).toHaveLength(2);
  });

  it("does not wait for an earlier question that hangs", async () => {
    let answer!: (response: Response) => void;
    const hanging = new Promise<Response>((resolve) => (answer = resolve));
    const { client, calls } = shop(() => hanging, empty(200));
    const orders = client(first);
    orders.invalidateMeta();
    const early = orders.meta();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    orders.invalidateMeta();
    const meta = await orders.meta();
    expect(calls).toHaveLength(2);
    // Its answer is late, and changes nothing.
    answer(empty(502));
    await rejection(() => early);
    expect(await orders.meta()).toBe(meta);
    expect(calls).toHaveLength(2);
  });

  it("sends nothing for the validator and the checks of a write", async () => {
    const { client, calls } = shop(empty(200));
    const orders = client(first);
    const validator = await orders.getValidator();
    orders.invalidateMeta();
    expect(await orders.getValidator()).not.toBe(validator);
    await rejection(() => orders.preflight({ Nope: 1 } as never, "insert"));
    expect(calls).toEqual([]);
    // What they have built is no answer of the service.
    await orders.meta();
    expect(calls.map(shown)).toEqual([ASKED]);
  });
});

describe("meta() after invalidateMeta() of a client that is not connected yet", () => {
  const live = (...script: Reply[]) => {
    const net = scriptedFetch(...script);
    const services = [{ name: "shop", baseUrl: GATEWAY_ROOT, fetch: net.fetch }];
    const factory = createODataClientFactory({ services });
    const ask = () => {
      const client = factory("/odata/shop/OrderSet");
      client.invalidateMeta();
      return client.meta();
    };
    return { factory, ask, methods: () => net.calls.map(({ method }) => method) };
  };
  const document = () => text(fixtureXml("gateway-v2-synthetic.xml"), "application/xml");

  it("asks a service that is connected", async () => {
    const { factory, ask, methods } = live(document(), empty(200), noAnswer(), empty(503));
    await factory.connect();
    await factory("/odata/shop/OrderSet").meta();
    expect(methods()).toEqual(["GET"]);
    await ask();
    expect(await rejection(ask)).toBeInstanceOf(TransportError);
    expect(await rejection(ask)).toMatchObject({ status: 502 });
    expect(methods()).toEqual(["GET", "HEAD", "HEAD", "HEAD"]);
  });

  it("rejects as a call does when the $metadata cannot be read", async () => {
    const { ask } = live(noAnswer(), empty(503));
    expect(await rejection(ask)).toBeInstanceOf(TransportError);
    expect(await rejection(ask)).toMatchObject({ status: 502 });
  });
});
