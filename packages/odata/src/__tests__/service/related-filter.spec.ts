import { describe, expect, it } from "vite-plus/test";

import { buildReadRequest } from "../../query";
import type { ReadSpec } from "../../protocol";
import { createSession, isODataError } from "../../transport";
import { server, type Received } from "../batch-server";
import {
  json,
  model,
  northwindV2,
  northwindV4,
  NORTHWIND_V2,
  NORTHWIND_V4,
  rejection,
  scriptedFetch,
  serviceOf,
  urls,
} from "./helpers";

/** The orders of a page, each with its customer; the filter is the caller's. */
const ORDERS: ReadSpec = {
  entitySet: "Orders",
  top: 10,
  select: ["OrderID"],
  expand: [{ navigation: "Customer", filter: { Country: "Germany" }, select: ["CompanyName"] }],
};

const customer = (CustomerID: string) => ({ CustomerID, CompanyName: `Company ${CustomerID}` });
const order = (OrderID: number, Customer: unknown) => ({ OrderID, Customer });
const line = (OrderID: number, ProductID: number) => ({ OrderID, ProductID });

const PAGE = [
  order(1, customer("ALFKI")),
  order(2, customer("VINET")),
  order(3, null),
  order(4, customer("ALFKI")),
];

describe("a filter on a to-one expansion", () => {
  it("is asked of the related set, by the keys of the rows; a row that does not match is null", async () => {
    const net = scriptedFetch(json({ value: PAGE }), json({ value: [{ CustomerID: "ALFKI" }] }));
    const { rows } = await serviceOf(northwindV4(), NORTHWIND_V4, net).read(ORDERS);

    expect(urls(net)).toEqual([
      `${NORTHWIND_V4}/Orders?$top=10&$select=OrderID&$expand=Customer($select=CompanyName,CustomerID)`,
      `${NORTHWIND_V4}/Customers?$filter=(Country eq 'Germany' and (CustomerID eq 'ALFKI' or CustomerID eq 'VINET'))&$select=CustomerID`,
    ]);
    expect(rows).toEqual([
      order(1, customer("ALFKI")),
      order(2, null),
      order(3, null),
      order(4, customer("ALFKI")),
    ]);
  });

  it("works the same on OData v2, and on a read by key", async () => {
    const results = (rows: unknown[]) => json({ d: { results: rows } });
    const net = scriptedFetch(
      results(PAGE),
      results([{ CustomerID: "ALFKI" }]),
      json({ d: order(2, customer("VINET")) }),
      results([]),
    );
    const service = serviceOf(northwindV2(), NORTHWIND_V2, net);
    const { rows } = await service.read(ORDERS);
    const found = await service.readOne({ ...ORDERS, key: { OrderID: 2 } });

    expect(urls(net)).toEqual([
      `${NORTHWIND_V2}/Orders?$top=10&$select=OrderID,Customer/CompanyName,Customer/CustomerID&$expand=Customer`,
      `${NORTHWIND_V2}/Customers?$filter=(Country eq 'Germany' and (CustomerID eq 'ALFKI' or CustomerID eq 'VINET'))&$select=CustomerID`,
      `${NORTHWIND_V2}/Orders(OrderID=2)?$select=OrderID,Customer/CompanyName,Customer/CustomerID&$expand=Customer`,
      `${NORTHWIND_V2}/Customers?$filter=(Country eq 'Germany' and CustomerID eq 'VINET')&$select=CustomerID`,
    ]);
    expect(rows.map((row) => row.Customer)).toEqual([
      customer("ALFKI"),
      null,
      null,
      customer("ALFKI"),
    ]);
    expect(found?.row).toEqual(order(2, null));
  });

  it("asks nothing for rows without the relation; a row without a whole key is null", async () => {
    const net = scriptedFetch(
      json({ value: [order(1, null), { OrderID: 2 }, order(3, { CompanyName: "No key" })] }),
      json({ value: [] }),
    );
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    expect((await service.read(ORDERS)).rows).toEqual([
      order(1, null),
      { OrderID: 2 },
      order(3, null),
    ]);
    expect((await service.read(ORDERS)).rows).toEqual([]);
    expect(net.calls).toHaveLength(2);
  });

  it("is null for every row without a call for it when it can never match, on v2 too", async () => {
    const net = scriptedFetch(json({ d: { results: [{ OrderID: 1 }] } }));
    const service = serviceOf(northwindV2(), NORTHWIND_V2, net);
    const expand = [{ navigation: "Customer", filter: { Country: { $in: [] } } }];
    expect((await service.read({ entitySet: "Orders", expand })).rows).toEqual([order(1, null)]);
    expect(urls(net)).toEqual([`${NORTHWIND_V2}/Orders`]);
  });

  it("holds at every depth, every relation asked in one round trip", async () => {
    const net = server(NORTHWIND_V4, ({ resource }: Received) => {
      if (resource.startsWith("Orders")) {
        const products = [11, 42, 11];
        const Order_Details = products.map((ProductID) => ({ ProductID, Product: { ProductID } }));
        return json({ value: [{ ...order(1, customer("ALFKI")), Order_Details }] });
      }
      return json({ value: resource.startsWith("Products") ? [{ ProductID: 42 }] : [] });
    });
    const { rows } = await serviceOf(northwindV4(), NORTHWIND_V4, net as never).read({
      entitySet: "Orders",
      expand: [
        ...ORDERS.expand!,
        {
          navigation: "Order_Details",
          filter: { Quantity: { $gt: 5 } },
          expand: [{ navigation: "Product", filter: { Discontinued: false } }],
        },
      ],
    });

    expect(net.log[0]).toBe(
      "GET Orders?$expand=Customer($select=CompanyName,CustomerID),Order_Details($filter=Quantity gt 5;$expand=Product)",
    );
    expect(net.log.filter((line) => line === "POST $batch")).toHaveLength(1);
    expect(net.batches).toEqual([
      [
        "GET Customers?$filter=(Country eq 'Germany' and CustomerID eq 'ALFKI')&$select=CustomerID",
        "GET Products?$filter=(Discontinued eq false and (ProductID eq 11 or ProductID eq 42))&$select=ProductID",
      ],
    ]);
    const lines = rows[0]!.Order_Details as { Product: unknown }[];
    expect(rows[0]!.Customer).toBeNull();
    expect(lines.map((line) => line.Product)).toEqual([null, { ProductID: 42 }, null]);
  });

  it("names a row by its whole key", async () => {
    const service = structuredClone(northwindV4());
    // An order's customer led to one line of an order: a key of two parts.
    service.entityTypes["NorthwindModel.Order"]!.navigations.Customer!.target =
      "NorthwindModel.Order_Detail";
    service.entitySets.Orders!.navigationBindings.Customer = "Order_Details";
    const net = scriptedFetch(
      json({ value: [order(1, line(1, 11)), order(2, line(1, 42)), order(3, line(3, 11))] }),
      json({ value: [line(1, 42), line(3, 11)] }),
    );
    const { rows } = await serviceOf(service, NORTHWIND_V4, net).read({
      entitySet: "Orders",
      expand: [{ navigation: "Customer", filter: { Quantity: 1 } }],
    });
    expect(urls(net)[1]).toBe(
      `${NORTHWIND_V4}/Order_Details?$filter=(Quantity eq 1 and ((OrderID eq 1 and ProductID eq 11) or (OrderID eq 1 and ProductID eq 42) or (OrderID eq 3 and ProductID eq 11)))&$select=OrderID,ProductID`,
    );
    expect(rows.map((row) => row.Customer)).toEqual([null, line(1, 42), line(3, 11)]);
  });

  it("asks of many keys in several requests, and follows the paging links of the answers", async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `C${i}`);
    const asked: number[] = [];
    const net = server(
      NORTHWIND_V4,
      ({ resource }: Received) => {
        if (resource.startsWith("Orders")) {
          return json({ value: ids.map((id, i) => order(i, customer(id))) });
        }
        if (resource === "Customers?$skiptoken=1") return json({ value: [{ CustomerID: "C1" }] });
        const named = [...resource.matchAll(/CustomerID eq '(\w+)'/g)].map(([, id]) => id!);
        asked.push(named.length);
        // The first answer comes in two pages.
        const more = named.includes("C0") ? { "@odata.nextLink": "Customers?$skiptoken=1" } : {};
        return json({ value: [{ CustomerID: named[0] }], ...more });
      },
      { batch: false },
    );
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net as never, { batch: false });
    const { rows } = await service.read({ ...ORDERS, top: 120 });
    expect(asked).toEqual([50, 50, 20]);
    const left = rows.filter((row) => row.Customer !== null).map((row) => row.OrderID);
    expect(left).toEqual([0, 1, 50, 100]);
  });

  it("asks a draft-enabled set for its active entities", async () => {
    const [CARD, BOARD, OTHER] = [1, 2, 3].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
    const net = scriptedFetch(
      json({
        value: [{ ID: CARD, IsActiveEntity: true, board: { ID: BOARD, IsActiveEntity: true } }],
      }),
      json({ value: [{ ID: BOARD, IsActiveEntity: true }] }),
    );
    const service = serviceOf(model("drafts-cap-v4-synthetic.xml"), NORTHWIND_V4, net);
    const { rows } = await service.read({
      entitySet: "Cards",
      expand: [{ navigation: "board", filter: { ID: { $ne: OTHER } } }],
    });
    expect(urls(net)[1]).toContain("/Boards?$filter=");
    expect(urls(net)[1]).toContain("IsActiveEntity eq true");
    expect(rows).toEqual([{ ID: CARD, board: { ID: BOARD } }]);
  });
});

describe("the question a filter on a to-one expansion takes", () => {
  it("is sent as the read was: its headers, its session, its signal", async () => {
    const net = scriptedFetch(
      json({ value: PAGE }, { headers: { "set-cookie": "sid=s1; path=/" } }),
      json({ value: [] }),
    );
    const { signal } = new AbortController();
    await serviceOf(northwindV4(), NORTHWIND_V4, net).read(ORDERS, {
      headers: { Authorization: "Basic YTpi", "Accept-Language": "DE" },
      session: createSession(),
      signal,
    });
    const [, question] = net.calls;
    expect(question!.headers).toMatchObject({
      authorization: "Basic YTpi",
      "accept-language": "DE",
      cookie: "sid=s1",
    });
    expect(question!.signal).toBe(signal);
  });

  it("is not sent once the caller has aborted, and the read rejects", async () => {
    const controller = new AbortController();
    const answered: string[] = [];
    // A `fetch` rejects a call whose signal is aborted, without a request; so does this one.
    const net = server(NORTHWIND_V4, ({ resource }: Received) => {
      answered.push(resource.split("?")[0]!);
      controller.abort();
      return json({ value: PAGE });
    });
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net as never);
    const error = await rejection(() => service.read(ORDERS, { signal: controller.signal }));
    expect(isODataError(error) && error.kind).toBe("aborted");
    expect(answered).toEqual(["Orders"]);
  });

  it("fails the read when it fails: no row is answered unchecked", async () => {
    const net = scriptedFetch(json({ value: PAGE }), json({}, { status: 403 }));
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    expect(await rejection(() => service.read(ORDERS))).toMatchObject({ status: 403 });
  });

  it("refuses the read before any call when the related set cannot be asked", async () => {
    const net = scriptedFetch();
    const refused = async (capabilities: object) => {
      const service = structuredClone(northwindV4());
      Object.assign(service.entitySets.Customers!.capabilities, capabilities);
      return rejection(() => serviceOf(service, NORTHWIND_V4, net).read(ORDERS));
    };
    expect(await refused({ addressable: false })).toMatchObject({
      code: "NOT_ADDRESSABLE",
      path: "Customer",
      message:
        '"Customer" cannot be filtered: Customers cannot be read directly, and only that set can tell which related rows match. Read the relation without a filter',
    });
    expect(await refused({ nonFilterable: ["CustomerID"] })).toMatchObject({
      code: "NOT_FILTERABLE",
      path: "Customer",
    });
    // The filter itself is judged as everywhere, before the read.
    const unknown = { ...ORDERS, expand: [{ navigation: "Customer", filter: { Nope: 1 } }] };
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    expect(await rejection(() => service.read(unknown))).toMatchObject({
      code: "UNKNOWN_PROPERTY",
      path: "Customer.Nope",
    });
    expect(net.calls).toHaveLength(0);
  });

  it("is listed by the plan; a request alone cannot hold the filter and is refused", () => {
    const service = serviceOf(northwindV4(), NORTHWIND_V4, scriptedFetch());
    expect(service.plan(ORDERS).related).toEqual([
      {
        path: ["Customer"],
        entitySet: "Customers",
        key: ["CustomerID"],
        filter: { Country: "Germany" },
      },
    ]);
    expect(service.plan({ entitySet: "Orders" })).not.toHaveProperty("related");
    expect(() => buildReadRequest(ORDERS, service.model, service.context)).toThrow(
      '"Customer": a filter on a to-one expansion takes a second request; read through the service',
    );
  });
});
