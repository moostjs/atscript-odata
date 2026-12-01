import { createSession, type ODataCallInit, type ODataSession } from "@atscript/odata";
import { describe, expect, it } from "vite-plus/test";

import { GATEWAY, NORTHWIND, json, rejection, stack, text, v2, v2One } from "./helpers";

const q = (filter: object = {}, controls: object = {}) => ({ filter, controls }) as never;

/** What a server would keep per end user and look up from its request context. */
interface User {
  name: string;
  session: ODataSession;
}

const user = (name: string): User => ({ name, session: createSession() });

describe("the context of a call", () => {
  it("passes what init returns at the time of each call to the transport", async () => {
    const anna = user("anna");
    const ben = user("ben");
    let current = anna;
    const withCookie = (id: string): Response =>
      json({ d: { results: [] } }, { headers: [["set-cookie", `SAP_SESSIONID=${id}; path=/`]] });
    const { table, net } = stack(
      "northwind-v2.xml",
      NORTHWIND,
      [
        withCookie("A1"),
        withCookie("B1"),
        v2([], { __count: "0" }),
        text("3"),
        v2One({ OrderID: 1 }),
      ],
      {
        space: {
          init: () => ({
            session: current.session,
            headers: { Authorization: `Bearer ${current.name}`, "sap-language": "EN" },
          }),
        },
      },
    );
    const orders = table("Order");

    await orders.findMany(q());
    current = ben;
    await orders.findMany(q());
    current = anna;
    await orders.findManyWithCount(q({}, { $limit: 1 }));
    current = ben;
    await orders.count();
    await orders.findById(1 as never);

    expect(net.calls.map((call) => [call.headers.authorization, call.headers.cookie])).toEqual([
      ["Bearer anna", undefined],
      ["Bearer ben", undefined],
      ["Bearer anna", "SAP_SESSIONID=A1"],
      ["Bearer ben", "SAP_SESSIONID=B1"],
      ["Bearer ben", "SAP_SESSIONID=B1"],
    ]);
    expect(net.calls.every((call) => call.headers["sap-language"] === "EN")).toBe(true);
    expect(anna.session.cookies).toEqual({ "https://sap.example.com": { SAP_SESSIONID: "A1" } });
    expect(ben.session.cookies).toEqual({ "https://sap.example.com": { SAP_SESSIONID: "B1" } });
  });

  it("reads the relations of $with in the one call of the read", async () => {
    let calls = 0;
    const { table, net } = stack(
      "northwind-v2.xml",
      NORTHWIND,
      [v2([{ OrderID: 1, CustomerID: "VINET", Customer: null, Order_Details: { results: [] } }])],
      { space: { init: () => ({ headers: { "x-call": String(++calls) } }) } },
    );

    await table("Order").findMany(
      q({}, { $with: [{ name: "Customer" }, { name: "Order_Details" }] }),
    );

    expect(net.calls.map((call) => call.headers["x-call"])).toEqual(["1"]);
  });

  it("waits for an asynchronous init and hands its signal on", async () => {
    const controller = new AbortController();
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [v2([])], {
      space: {
        init: async (): Promise<ODataCallInit> => {
          await Promise.resolve();
          return { signal: controller.signal, headers: { Authorization: "Basic dTpw" } };
        },
      },
    });

    await table("Order").findMany(q());

    expect(net.calls[0]!.headers.authorization).toBe("Basic dTpw");
    expect(net.calls[0]!.signal).toBe(controller.signal);
  });

  it("applies the read options and the page limit of a call", async () => {
    const options: ODataCallInit = { read: { selectUnits: true } };
    const { table, net } = stack(
      "gateway-v2-synthetic.xml",
      GATEWAY,
      [v2([]), v2([{ OrderId: "1" }], { __next: `${GATEWAY}/OrderSet?$skiptoken=1` })],
      { space: { init: () => options } },
    );
    const orders = table("Order");

    // The adapter leaves the unit of a selected amount out; the call's read options win.
    await orders.findMany(q({ CustomerId: "C1" }, { $select: ["NetAmount"] }));
    options.maxPages = 1;
    const error = await rejection(() => orders.findMany(q({ CustomerId: "C1" })));

    expect(net.urls()).toEqual([
      "OrderSet?$filter=CustomerId eq 'C1'&$select=NetAmount,Currency,OrderId",
      "OrderSet?$filter=CustomerId eq 'C1'",
    ]);
    expect(error).toMatchObject({ code: "INVALID_QUERY", errors: [{ path: "$limit" }] });
  });

  it("sends nothing of its own without init, or when init has nothing to say", async () => {
    const plain = stack("northwind-v2.xml", NORTHWIND, [v2([])]);
    await plain.table("Order").findMany(q());
    const silent = stack("northwind-v2.xml", NORTHWIND, [v2([])], {
      space: { init: () => undefined },
    });
    await silent.table("Order").findMany(q());

    for (const { net } of [plain, silent]) {
      expect(net.calls[0]!.headers.authorization).toBeUndefined();
      expect(net.calls[0]!.headers.cookie).toBeUndefined();
      expect(net.calls[0]!.signal).toBeUndefined();
    }
  });

  it("lets an error of init reach the caller unchanged, before any request", async () => {
    const denied = new Error("No user in this request");
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [], {
      space: {
        init: () => {
          throw denied;
        },
      },
    });

    expect(await rejection(() => table("Order").findMany(q()))).toBe(denied);
    expect(await rejection(() => table("Order").findById(1 as never))).toBe(denied);
    expect(net.calls).toHaveLength(0);
  });
});
