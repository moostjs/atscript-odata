import { describe, expect, it } from "vite-plus/test";

import type { ReadSpec } from "../../protocol";
import { buildReadRequest, planRead } from "../../query";
import {
  featuresV4,
  northwindV2,
  northwindV4,
  queryError,
  SAP_V2,
  SAP_V4,
  STD_V4,
  tripPin,
  urlOf,
} from "./helpers";

const NEVER = { $in: [] };

describe("planRead: the target of a read", () => {
  it("names the entity type and set of a collection read", () => {
    const plan = planRead({ entitySet: "Products", top: 5 }, northwindV4(), SAP_V4);
    expect(plan).toEqual({
      request: { method: "GET", path: "Products", query: [["$top", "5"]] },
      target: { entityType: "NorthwindModel.Product", entitySet: "Products", single: false },
    });
  });

  it("marks a key read as single", () => {
    const plan = planRead({ entitySet: "Orders", key: { OrderID: 1 } }, northwindV2(), SAP_V2);
    expect(plan.target).toEqual({
      entityType: "NorthwindModel.Order",
      entitySet: "Orders",
      single: true,
    });
    expect(plan.request.path).toBe("Orders(OrderID=1)");
  });

  it("names the declared type of a set of a derived type's base", () => {
    expect(planRead({ entitySet: "People" }, tripPin(), STD_V4).target.entityType).toBe(
      "Trippin.Person",
    );
    expect(planRead({ entitySet: "Customers" }, featuresV4(), STD_V4).target.entityType).toBe(
      "demo.shop.v1.Customer",
    );
  });
});

describe("planRead: expansions that can match nothing", () => {
  const refusal = (service: ReturnType<typeof northwindV4>, ctx: typeof SAP_V4, spec: ReadSpec) =>
    queryError(() => planRead(spec, service, ctx));

  it("are refused with MATCHES_NOTHING, naming the expansion (v4)", () => {
    const error = refusal(northwindV4(), SAP_V4, {
      entitySet: "Orders",
      filter: { ShipCountry: "France" },
      expand: [
        { navigation: "Customer" },
        { navigation: "Order_Details", filter: { Quantity: NEVER }, select: ["Quantity"] },
      ],
    });
    expect(error.code).toBe("MATCHES_NOTHING");
    expect(error.path).toBe("Order_Details");
    expect(error.message).toBe(
      'The filter of the expansion "Order_Details" can never match (an empty $in, or a contradiction)',
    );
    expect(
      refusal(northwindV4(), SAP_V4, {
        entitySet: "Products",
        expand: [{ navigation: "Category", filter: { $or: [] } }],
      }).path,
    ).toBe("Category");
  });

  it("name a nested expansion by its path", () => {
    const error = refusal(northwindV4(), STD_V4, {
      entitySet: "Customers",
      expand: [
        {
          navigation: "Orders",
          top: 3,
          expand: [
            { navigation: "Order_Details", filter: { ProductID: NEVER } },
            { navigation: "Employee" },
          ],
        },
      ],
    });
    expect(error.code).toBe("MATCHES_NOTHING");
    expect(error.path).toBe("Orders.Order_Details");
  });

  it("are refused in a single-entity read and on v2 too", () => {
    expect(
      refusal(northwindV4(), SAP_V4, {
        entitySet: "Orders",
        key: { OrderID: 1 },
        expand: [{ navigation: "Order_Details", filter: { Quantity: NEVER } }],
      }),
    ).toMatchObject({ code: "MATCHES_NOTHING", path: "Order_Details" });
    expect(
      refusal(northwindV2(), SAP_V2, {
        entitySet: "Orders",
        expand: [{ navigation: "Employee", filter: { $or: [] } }],
      }),
    ).toMatchObject({ code: "MATCHES_NOTHING", path: "Employee" });
    // A filter that can match something has no v2 form.
    expect(
      refusal(northwindV2(), SAP_V2, {
        entitySet: "Orders",
        expand: [{ navigation: "Order_Details", filter: { Quantity: 1 } }],
      }).code,
    ).toBe("UNSUPPORTED_ON_V2");
    // A filter that restricts nothing needs no form.
    expect(
      urlOf(
        planRead(
          {
            entitySet: "Orders",
            expand: [{ navigation: "Order_Details", filter: { Quantity: { $nin: [] } } }],
          },
          northwindV2(),
          SAP_V2,
        ).request,
      ),
    ).toBe("Orders?$expand=Order_Details");
  });

  it("still raises MATCHES_NOTHING, with no path, when the read itself can match nothing", () => {
    for (const [service, ctx] of [
      [northwindV2(), SAP_V2],
      [northwindV4(), SAP_V4],
    ] as const) {
      const error = queryError(() =>
        planRead(
          {
            entitySet: "Orders",
            filter: { OrderID: NEVER },
            expand: [{ navigation: "Order_Details", filter: { Quantity: NEVER } }],
          },
          service,
          ctx,
        ),
      );
      expect(error.code).toBe("MATCHES_NOTHING");
      expect(error.path).toBeUndefined();
      expect(error.message).toBe("The filter can never match (an empty $in, or a contradiction)");
    }
  });

  it("still validates the filter of an expansion before deciding", () => {
    const unknown = queryError(() =>
      planRead(
        {
          entitySet: "Orders",
          expand: [{ navigation: "Order_Details", filter: { Nope: NEVER } }],
        },
        northwindV4(),
        SAP_V4,
      ),
    );
    expect(unknown.code).toBe("UNKNOWN_PROPERTY");
    expect(unknown.path).toBe("Order_Details.Nope");
  });

  it("buildReadRequest is the request of the plan", () => {
    const spec: ReadSpec = { entitySet: "Orders", top: 2, expand: [{ navigation: "Customer" }] };
    expect(buildReadRequest(spec, northwindV4(), SAP_V4)).toEqual(
      planRead(spec, northwindV4(), SAP_V4).request,
    );
    expect(urlOf(buildReadRequest(spec, northwindV4(), SAP_V4))).toBe(
      "Orders?$top=2&$expand=Customer",
    );
  });
});
