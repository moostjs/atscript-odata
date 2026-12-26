import { describe, expect, it } from "vite-plus/test";

import {
  json,
  northwindV2,
  northwindV4,
  NORTHWIND_V2,
  NORTHWIND_V4,
  scriptedFetch,
  serviceOf,
  urls,
} from "./helpers";

/** A filter no entity can pass. */
const NEVER = { $in: [] };

describe("an expansion whose filter matches nothing", () => {
  it("is left out of the request, and every entity has it empty: [] to many", async () => {
    const net = scriptedFetch(
      json({ value: [{ OrderID: 10248, Customer: { CustomerID: "VINET" } }, { OrderID: 10249 }] }),
    );
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    const result = await service.read({
      entitySet: "Orders",
      top: 2,
      expand: [
        { navigation: "Order_Details", filter: { Quantity: NEVER } },
        { navigation: "Customer", select: ["CustomerID"] },
      ],
    });
    expect(urls(net)).toEqual([
      `${NORTHWIND_V4}/Orders?$top=2&$expand=Customer($select=CustomerID)`,
    ]);
    expect(result.rows).toEqual([
      { OrderID: 10248, Customer: { CustomerID: "VINET" }, Order_Details: [] },
      { OrderID: 10249, Order_Details: [] },
    ]);
    // What the read sends, without that expansion.
    expect(
      service.url({
        entitySet: "Orders",
        expand: [{ navigation: "Order_Details", filter: { Quantity: NEVER } }],
      }),
    ).toBe(`${NORTHWIND_V4}/Orders`);
  });

  it("is null to one, at its own depth, also on a read by key", async () => {
    const net = scriptedFetch(
      json({ OrderID: 10248, Order_Details: [{ OrderID: 10248, ProductID: 11 }] }),
    );
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    const found = await service.readOne({
      entitySet: "Orders",
      key: { OrderID: 10248 },
      expand: [
        {
          navigation: "Order_Details",
          expand: [{ navigation: "Product", filter: { ProductID: NEVER } }],
        },
      ],
    });
    expect(urls(net)).toEqual([`${NORTHWIND_V4}/Orders(OrderID=10248)?$expand=Order_Details`]);
    expect(found?.row).toEqual({
      OrderID: 10248,
      Order_Details: [{ OrderID: 10248, ProductID: 11, Product: null }],
    });
  });

  it("is refused to many on OData v2, as any filter there, without a call", async () => {
    const net = scriptedFetch();
    const service = serviceOf(northwindV2(), NORTHWIND_V2, net);
    await expect(
      service.read({
        entitySet: "Orders",
        expand: [{ navigation: "Order_Details", filter: { Quantity: NEVER } }],
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_ON_V2", path: "Order_Details" });
    expect(urls(net)).toEqual([]);
  });
});

describe("inline counts of expansions", () => {
  it("come beside the rows, only when a row has any", async () => {
    const net = scriptedFetch(
      json({
        value: [
          {
            CustomerID: "VINET",
            "Orders@odata.count": 5,
            Orders: [{ OrderID: 10248, "Order_Details@odata.count": 3, Order_Details: [] }],
          },
          { CustomerID: "TOMSP", Orders: [] },
        ],
      }),
      json({ value: [{ CustomerID: "VINET", Orders: [] }] }),
    );
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    const spec = {
      entitySet: "Customers",
      expand: [
        {
          navigation: "Orders",
          count: true,
          top: 1,
          expand: [{ navigation: "Order_Details", count: true }],
        },
      ],
    };
    const counted = await service.read(spec);
    expect(counted.expandCounts).toEqual([{ Orders: 5 }, undefined]);
    expect(counted.rows).toEqual([
      { CustomerID: "VINET", Orders: [{ OrderID: 10248, Order_Details: [] }] },
      { CustomerID: "TOMSP", Orders: [] },
    ]);
    expect(await service.read(spec)).toEqual({ rows: [{ CustomerID: "VINET", Orders: [] }] });
  });

  it("come with a single entity", async () => {
    const net = scriptedFetch(
      json({ "@odata.etag": 'W/"1"', CustomerID: "VINET", "Orders@odata.count": 5, Orders: [] }),
    );
    const service = serviceOf(northwindV4(), NORTHWIND_V4, net);
    const found = await service.readOne({
      entitySet: "Customers",
      key: { CustomerID: "VINET" },
      expand: [{ navigation: "Orders", count: true, top: 0 }],
    });
    expect(found).toEqual({
      row: { CustomerID: "VINET", Orders: [] },
      etag: 'W/"1"',
      expandCounts: { Orders: 5 },
    });
  });
});
