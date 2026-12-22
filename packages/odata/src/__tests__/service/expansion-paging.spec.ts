import { describe, expect, it } from "vite-plus/test";

import type { ServiceModel } from "../../edm/model";
import { createODataService } from "../../service";
import { server, type Handler, type ServerOptions } from "../batch-server";
import {
  featuresV4,
  gatewayV2,
  GATEWAY_ROOT,
  HOST,
  json,
  northwindV2,
  northwindV4,
  NORTHWIND_V2,
  NORTHWIND_V4,
  rejection,
} from "./helpers";

const orders = (...ids: number[]) => ids.map((OrderID) => ({ OrderID }));
const details = (...ids: number[]) => ids.map((ProductID) => ({ ProductID }));

/** A service answering each `METHOD resource` of the table, and nothing else. */
function answering(table: Record<string, unknown>): Handler {
  return ({ method, resource }) => {
    const body = table[`${method} ${resource}`];
    return body === undefined
      ? json({ error: { code: "E", message: `${method} ${resource}` } }, { status: 599 })
      : json(body);
  };
}

function over(
  model: ServiceModel,
  baseUrl: string,
  table: Record<string, unknown>,
  options: ServerOptions & { batch?: false; auto?: true; maxPages?: number } = {},
) {
  const net = server(baseUrl, answering(table), options);
  const service = createODataService({
    model,
    baseUrl,
    fetch: net.fetch,
    csrf: false,
    maxPages: options.maxPages,
    ...(options.auto ? { batch: { auto: true } } : {}),
  });
  return { net, service };
}

const EXPANDED = "Customers?$expand=Orders";
const WITH_ORDERS = { entitySet: "Customers", expand: [{ navigation: "Orders" }] };

describe("an expansion the service sends in pages", () => {
  it("is read to its end, the links of several rows as one $batch", async () => {
    const { net, service } = over(northwindV4(), NORTHWIND_V4, {
      [`GET ${EXPANDED}`]: {
        value: [
          {
            CustomerID: "A",
            Orders: orders(1, 2),
            "Orders@odata.nextLink": `${NORTHWIND_V4}/Customers('A')/Orders?$skiptoken=2`,
          },
          { CustomerID: "B", Orders: orders(7) },
          // The annotation may come first, and its link relative to the service root.
          {
            CustomerID: "C",
            "Orders@odata.nextLink": "Customers('C')/Orders?$skiptoken=8",
            Orders: orders(8),
          },
        ],
      },
      "GET Customers('A')/Orders?$skiptoken=2": {
        value: orders(3, 4),
        "@odata.nextLink": "Customers('A')/Orders?$skiptoken=4",
      },
      "GET Customers('A')/Orders?$skiptoken=4": { value: orders(5) },
      "GET Customers('C')/Orders?$skiptoken=8": { value: orders(9) },
    });
    const { rows } = await service.read(WITH_ORDERS);
    expect(rows).toEqual([
      { CustomerID: "A", Orders: orders(1, 2, 3, 4, 5) },
      { CustomerID: "B", Orders: orders(7) },
      { CustomerID: "C", Orders: orders(8, 9) },
    ]);
    expect(net.log).toEqual([
      `GET ${EXPANDED}`,
      "POST $batch",
      "GET Customers('A')/Orders?$skiptoken=4",
    ]);
    expect(net.batches).toEqual([
      ["GET Customers('A')/Orders?$skiptoken=2", "GET Customers('C')/Orders?$skiptoken=8"],
    ]);
  });

  it("is read to its end on OData v2 (`__next`), also on a read by key", async () => {
    const link = `${NORTHWIND_V2}/Customers('A')/Orders?$skiptoken=2`;
    const { service } = over(northwindV2(), NORTHWIND_V2, {
      "GET Customers(CustomerID='A')?$expand=Orders": {
        d: { CustomerID: "A", Orders: { results: orders(1, 2), __next: link } },
      },
      "GET Customers('A')/Orders?$skiptoken=2": { d: { results: orders(3) } },
    });
    const found = await service.readOne({ ...WITH_ORDERS, key: { CustomerID: "A" } });
    expect(found?.row).toEqual({ CustomerID: "A", Orders: orders(1, 2, 3) });
    const { rows } = await service.read({ ...WITH_ORDERS, key: { CustomerID: "A" } });
    expect(rows).toEqual([{ CustomerID: "A", Orders: orders(1, 2, 3) }]);
  });

  it("is read at every depth, below a to-one and in the pages followed", async () => {
    const { service } = over(northwindV4(), NORTHWIND_V4, {
      "GET Orders(OrderID=1)?$expand=Customer($expand=Orders($expand=Order_Details))": {
        OrderID: 1,
        Customer: {
          CustomerID: "A",
          Orders: [
            {
              OrderID: 1,
              Order_Details: details(1),
              "Order_Details@odata.nextLink": "Orders(1)/Order_Details?$skiptoken=1",
            },
          ],
          "Orders@odata.nextLink": "Customers('A')/Orders?$skiptoken=1",
        },
      },
      "GET Orders(1)/Order_Details?$skiptoken=1": { value: details(2) },
      "GET Customers('A')/Orders?$skiptoken=1": {
        value: [
          {
            OrderID: 2,
            Order_Details: details(3),
            "Order_Details@odata.nextLink": "Orders(2)/Order_Details?$skiptoken=3",
          },
        ],
      },
      "GET Orders(2)/Order_Details?$skiptoken=3": { value: details(4) },
    });
    const found = await service.readOne({
      entitySet: "Orders",
      key: { OrderID: 1 },
      expand: [
        {
          navigation: "Customer",
          expand: [{ navigation: "Orders", expand: [{ navigation: "Order_Details" }] }],
        },
      ],
    });
    expect(found?.row).toEqual({
      OrderID: 1,
      Customer: {
        CustomerID: "A",
        Orders: [
          { OrderID: 1, Order_Details: details(1, 2) },
          { OrderID: 2, Order_Details: details(3, 4) },
        ],
      },
    });
  });

  it("is read up to its own `top`, its count that of the first page", async () => {
    const expand = [{ navigation: "Orders", top: 3, count: true }];
    const { net, service } = over(northwindV4(), NORTHWIND_V4, {
      "GET Customers?$expand=Orders($top=3;$count=true)": {
        value: [
          {
            CustomerID: "A",
            "Orders@odata.count": 9,
            Orders: orders(1, 2),
            "Orders@odata.nextLink": "Customers('A')/Orders?$count=true&$skiptoken=2",
          },
          // Whole already: its link is not followed.
          {
            CustomerID: "B",
            "Orders@odata.count": 5,
            Orders: orders(4, 5, 6),
            "Orders@odata.nextLink": "Customers('B')/Orders?$count=true&$skiptoken=6",
          },
        ],
      },
      "GET Customers('A')/Orders?$count=true&$skiptoken=2": {
        "@odata.count": 9,
        value: orders(3, 4),
        "@odata.nextLink": "Customers('A')/Orders?$count=true&$skiptoken=4",
      },
    });
    const result = await service.read({ entitySet: "Customers", expand });
    expect(result.rows).toEqual([
      { CustomerID: "A", Orders: orders(1, 2, 3) },
      { CustomerID: "B", Orders: orders(4, 5, 6) },
    ]);
    expect(result.expandCounts).toEqual([{ Orders: 9 }, { Orders: 5 }]);
    expect(net.log).toHaveLength(2);
  });

  const endless = {
    [`GET ${EXPANDED}`]: {
      value: [
        {
          CustomerID: "A",
          Orders: orders(1),
          "Orders@odata.nextLink": "Customers('A')/Orders?$skiptoken=1",
        },
      ],
      "@odata.nextLink": "Customers?$expand=Orders&$skiptoken='A'",
    },
    "GET Customers?$expand=Orders&$skiptoken='A'": { value: [{ CustomerID: "B", Orders: [] }] },
    "GET Customers('A')/Orders?$skiptoken=1": {
      value: orders(2),
      "@odata.nextLink": "Customers('A')/Orders?$skiptoken=2",
    },
    "GET Customers('A')/Orders?$skiptoken=2": { value: orders(3) },
  };

  it("shares `maxPages` with the rows, and fails beyond it", async () => {
    const { service } = over(northwindV4(), NORTHWIND_V4, endless, { maxPages: 4 });
    expect((await service.read(WITH_ORDERS)).rows).toEqual([
      { CustomerID: "A", Orders: orders(1, 2, 3) },
      { CustomerID: "B", Orders: [] },
    ]);
    expect(await rejection(() => service.read(WITH_ORDERS, { maxPages: 3 }))).toMatchObject({
      name: "ODataServiceError",
      code: "PAGE_LIMIT",
      link: "Customers('A')/Orders?$skiptoken=2",
      message:
        'Reading "Customers" took 3 pages and the service has more "Orders". ' +
        'Ask for fewer rows with "top", or raise "maxPages".',
    });
  });

  it("follows no link out of the service", async () => {
    const { service } = over(northwindV4(), NORTHWIND_V4, {
      [`GET ${EXPANDED}`]: {
        value: [{ CustomerID: "A", Orders: [], "Orders@odata.nextLink": "/other/Orders" }],
      },
    });
    expect(await rejection(() => service.read(WITH_ORDERS))).toMatchObject({
      code: "PAGING_LINK",
    });
  });

  const two = {
    [`GET ${EXPANDED}`]: {
      value: ["A", "B"].map((id) => ({
        CustomerID: id,
        Orders: orders(1),
        "Orders@odata.nextLink": `Customers('${id}')/Orders?$skiptoken=1`,
      })),
    },
    "GET Customers('A')/Orders?$skiptoken=1": { value: orders(2) },
    "GET Customers('B')/Orders?$skiptoken=1": { value: orders(3) },
  };
  const twoRows = [
    { CustomerID: "A", Orders: orders(1, 2) },
    { CustomerID: "B", Orders: orders(1, 3) },
  ];

  it("is read one page after the other without $batch", async () => {
    const without = over(northwindV4(), NORTHWIND_V4, two, { batch: false });
    expect((await without.service.read(WITH_ORDERS)).rows).toEqual(twoRows);
    expect(without.net.log).toEqual([
      `GET ${EXPANDED}`,
      "POST $batch",
      "GET Customers('A')/Orders?$skiptoken=1",
      "GET Customers('B')/Orders?$skiptoken=1",
    ]);
    const { net, service } = over(northwindV4(), NORTHWIND_V4, two);
    expect((await service.read(WITH_ORDERS, { batch: false })).rows).toEqual(twoRows);
    expect(net.log).toHaveLength(3);
    expect(net.batches).toEqual([]);
  });

  it("is read after the batch its read was queued in, with that batch's options", async () => {
    const { net, service } = over(northwindV4(), NORTHWIND_V4, two);
    const batch = service.batch();
    const read = batch.read(WITH_ORDERS);
    await batch.send({ headers: { Authorization: "Bearer a" } });
    expect((await read).rows).toEqual(twoRows);
    expect(net.log).toEqual(["POST $batch", "POST $batch"]);
    expect(net.headers.map((headers) => headers.authorization)).toEqual(["Bearer a", "Bearer a"]);

    const auto = over(northwindV4(), NORTHWIND_V4, two, { auto: true });
    expect((await auto.service.read(WITH_ORDERS)).rows).toEqual(twoRows);
    expect(auto.net.log).toEqual([`GET ${EXPANDED}`, "POST $batch"]);
  });
});

describe("the collection an operation answers in pages", () => {
  /** The features model with the one `TopCustomers` overload that takes a region. */
  function shop(): ServiceModel {
    const model = structuredClone(featuresV4());
    model.operations = model.operations.filter(
      ({ localName, parameters }) => localName !== "topCustomers" || parameters.length === 2,
    );
    return model;
  }
  const ROOT = "https://shop.example.com/odata";

  it("is read to its end: a function's", async () => {
    const pages = {
      "GET TopCustomers(count=3,region=null)": {
        value: [{ name: "A" }],
        "@odata.nextLink": "TopCustomers(count=3,region=null)?$skiptoken=1",
      },
      "GET TopCustomers(count=3,region=null)?$skiptoken=1": {
        value: [{ name: "B" }],
        "@odata.nextLink": `${ROOT}/TopCustomers(count=3,region=null)?$skiptoken=2`,
      },
      "GET TopCustomers(count=3,region=null)?$skiptoken=2": { value: [{ name: "C" }] },
    };
    const { service } = over(shop(), ROOT, pages);
    const { value } = await service.call("TopCustomers", { count: 3 });
    expect(value).toEqual([{ name: "A" }, { name: "B" }, { name: "C" }]);

    const short = over(shop(), ROOT, pages, { maxPages: 2 });
    expect(await rejection(() => short.service.call("TopCustomers", { count: 3 }))).toMatchObject({
      code: "PAGE_LIMIT",
    });
  });

  it("is read to its end: a POST import's of primitive values, on OData v2", async () => {
    const model = structuredClone(gatewayV2());
    const release = model.operations.find(({ importName }) => importName === "ReleaseOrder")!;
    release.returnType = {
      type: { kind: "primitive", name: "String" },
      collection: true,
      nullable: false,
    };
    const { net, service } = over(model, `${HOST}${GATEWAY_ROOT}`, {
      "POST ReleaseOrder?OrderId='1'": {
        d: { results: ["a"], __next: `${HOST}${GATEWAY_ROOT}/ReleaseOrder?$skiptoken=1` },
      },
      "GET ReleaseOrder?$skiptoken=1": { d: { results: ["b"] } },
    });
    const { value } = await service.call("ReleaseOrder", { OrderId: "1" });
    expect(value).toEqual(["a", "b"]);
    expect(net.log).toHaveLength(2);
  });
});
