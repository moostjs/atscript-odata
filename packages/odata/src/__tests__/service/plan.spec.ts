import { describe, expect, it } from "vite-plus/test";

import { ODataQueryError } from "../../query";
import { isODataServiceError, ODataServiceError } from "../../service";
import { ODataError } from "../../transport";
import {
  gatewayV2,
  GATEWAY_ROOT,
  HOST,
  json,
  northwindV4,
  NORTHWIND_V4,
  rejection,
  scriptedFetch,
  serviceOf,
} from "./helpers";

describe("plan and url", () => {
  it("describe the read the service would make, without making it", async () => {
    const net = scriptedFetch(json({ d: { results: [] } }));
    const service = serviceOf(gatewayV2(), `${HOST}${GATEWAY_ROOT}/`, net, {
      query: { "sap-client": "100" },
    });
    const spec = {
      entitySet: "OrderSet",
      filter: { CustomerId: { $in: ["C0001", "C0002"] } },
      select: ["NetAmount"],
      top: 5,
    };
    expect(service.plan(spec)).toEqual({
      request: {
        method: "GET",
        path: "OrderSet",
        query: [
          ["$top", "5"],
          ["$filter", "(CustomerId eq 'C0001' or CustomerId eq 'C0002')"],
          ["$select", "NetAmount,Currency,OrderId"],
        ],
      },
      target: { entityType: "ZDEMO_ORDERS_SRV.Order", entitySet: "OrderSet", single: false },
    });
    const url = service.url(spec);
    expect(url).toBe(
      `${HOST}${GATEWAY_ROOT}/OrderSet?$top=5` +
        "&$filter=(CustomerId%20eq%20'C0001'%20or%20CustomerId%20eq%20'C0002')" +
        "&$select=NetAmount,Currency,OrderId&sap-client=100",
    );
    expect(net.calls).toEqual([]);

    await service.read(spec);
    expect(net.calls.map((call) => call.url)).toEqual([url]);
  });

  it("describe a single-entity read", () => {
    const service = serviceOf(northwindV4(), NORTHWIND_V4, scriptedFetch());
    const spec = { entitySet: "Customers", key: { CustomerID: "A/B" } };
    expect(service.url(spec)).toBe(`${NORTHWIND_V4}/Customers(CustomerID='A%2FB')`);
    expect(service.plan(spec).target).toEqual({
      entityType: "NorthwindModel.Customer",
      entitySet: "Customers",
      single: true,
    });
  });

  it("use the read options of the service, and of the call over them", () => {
    const net = scriptedFetch();
    const spec = { entitySet: "OrderSet", filter: { CustomerId: "C1" }, select: ["NetAmount"] };
    const filter = `${GATEWAY_ROOT}/OrderSet?$filter=CustomerId%20eq%20'C1'`;
    const units = `${filter}&$select=NetAmount,Currency,OrderId`;
    const plain = `${filter}&$select=NetAmount,OrderId`;
    const service = serviceOf(gatewayV2(), GATEWAY_ROOT, net);
    expect(service.url(spec)).toBe(units);
    expect(service.url(spec, { read: { selectUnits: false } })).toBe(plain);

    const withoutUnits = serviceOf(gatewayV2(), GATEWAY_ROOT, net, {
      read: { selectUnits: false },
    });
    expect(withoutUnits.url(spec)).toBe(plain);
    expect(withoutUnits.plan(spec).request.query).toEqual([
      ["$filter", "CustomerId eq 'C1'"],
      ["$select", "NetAmount,OrderId"],
    ]);
    expect(withoutUnits.url(spec, { read: { selectUnits: true } })).toBe(units);
    expect(() => service.plan({ entitySet: "CustomerSet", filter: { Nope: 1 } })).toThrow(
      ODataQueryError,
    );
  });

  it("have no request to describe when the filter matches nothing", () => {
    const service = serviceOf(northwindV4(), NORTHWIND_V4, scriptedFetch());
    const spec = { entitySet: "Orders", filter: { OrderID: { $in: [] } } };
    for (const run of [() => service.plan(spec), () => service.url(spec)]) {
      let error: unknown;
      try {
        run();
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toMatchObject({ name: "ODataQueryError", code: "MATCHES_NOTHING" });
    }
  });
});

describe("isODataServiceError", () => {
  it("tells an error of the engine from the others", async () => {
    const net = scriptedFetch(
      json({ value: [{ CustomerID: "A" }], "@odata.nextLink": "https://elsewhere.example/x" }),
      json({ error: { code: "X", message: "No" } }, { status: 500 }),
    );
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    const paging = await rejection(() => service.read({ entitySet: "Customers" }));
    expect(isODataServiceError(paging)).toBe(true);
    if (isODataServiceError(paging)) expect(paging.code).toBe("PAGING_LINK");

    const http = await rejection(() => service.read({ entitySet: "Customers" }));
    expect(http).toBeInstanceOf(ODataError);
    expect(isODataServiceError(http)).toBe(false);
    const query = await rejection(() => service.read({ entitySet: "Nope" }));
    expect(isODataServiceError(query)).toBe(false);
    for (const other of [new Error("PAGE_LIMIT"), { name: "ODataServiceError" }, null, "x"]) {
      expect(isODataServiceError(other)).toBe(false);
    }
  });

  it("recognizes an error of another copy of the package", () => {
    const foreign = Object.assign(new Error("too many pages"), {
      name: "ODataServiceError",
      code: "PAGE_LIMIT",
    });
    expect(foreign).not.toBeInstanceOf(ODataServiceError);
    expect(isODataServiceError(foreign)).toBe(true);
    expect(isODataServiceError(new ODataServiceError("PAGING_LINK", "x"))).toBe(true);
  });
});
