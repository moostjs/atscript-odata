import type { Uniquery } from "@uniqu/core";
import { describe, expect, it } from "vite-plus/test";

import { buildReadRequest, readSpecFromUniquery } from "../../query";
import type { ServiceModel } from "../../edm/model";
import {
  featuresV4,
  gatewayV2,
  model as fixture,
  northwindV2,
  northwindV4,
  queryError,
  SAP_V2,
  SAP_V4,
  tripPin,
  urlOf,
} from "./helpers";

describe("readSpecFromUniquery", () => {
  it("converts an empty query", () => {
    expect(readSpecFromUniquery("Products", undefined)).toEqual({ entitySet: "Products" });
    expect(readSpecFromUniquery("Products", {})).toEqual({ entitySet: "Products" });
    expect(readSpecFromUniquery("Products", { filter: {}, controls: {} })).toEqual({
      entitySet: "Products",
    });
  });

  it("converts filter, sort, paging, count and search", () => {
    const filter = { CategoryID: 1, ProductName: { $regex: "/^Ch/i" } };
    expect(
      readSpecFromUniquery("Products", {
        filter,
        controls: {
          $sort: { CategoryID: 1, ProductName: -1 },
          $skip: 20,
          $limit: 10,
          $count: true,
          $search: "tea",
        },
      }),
    ).toEqual({
      entitySet: "Products",
      filter,
      orderBy: [{ path: "CategoryID" }, { path: "ProductName", desc: true }],
      skip: 20,
      top: 10,
      count: true,
      search: "tea",
    });
  });

  it("converts $select given as a list or as an inclusion map", () => {
    expect(
      readSpecFromUniquery("Products", { controls: { $select: ["ProductID", "ProductName"] } })
        .select,
    ).toEqual(["ProductID", "ProductName"]);
    expect(
      readSpecFromUniquery("Products", { controls: { $select: { ProductName: 1, UnitPrice: 1 } } })
        .select,
    ).toEqual(["ProductName", "UnitPrice"]);
    expect(
      readSpecFromUniquery("Products", { controls: { $select: { ProductName: 1, UnitPrice: 0 } } })
        .select,
    ).toEqual(["ProductName"]);
    expect(readSpecFromUniquery("Products", { controls: { $select: [] } }).select).toEqual([]);
  });

  it("converts an exclusion map with the help of the model", () => {
    const query: Uniquery = { controls: { $select: { Picture: 0, Description: 0 } } };
    expect(readSpecFromUniquery("Categories", query, { model: northwindV4() }).select).toEqual([
      "CategoryID",
      "CategoryName",
    ]);
    const error = queryError(() => readSpecFromUniquery("Categories", query));
    expect(error.code).toBe("UNSUPPORTED_CONTROL");
    expect(error.path).toBe("$select");
    expect(error.message).toBe(
      "$select: an exclusion projection needs the service model to name the remaining properties",
    );
    // Inside a relation the target type is found through the navigation.
    const nested: Uniquery = {
      controls: { $with: [{ name: "Category", controls: { $select: { Picture: 0 } } }] },
    };
    expect(readSpecFromUniquery("Products", nested, { model: northwindV4() }).expand).toEqual([
      {
        navigation: "Category",
        select: ["CategoryID", "CategoryName", "Description"],
      },
    ]);
  });

  it("leaves out a member of a complex property: the others are selected one by one", () => {
    const without = (entitySet: string, $select: Record<string, 0 | 1>, model: ServiceModel) =>
      readSpecFromUniquery(entitySet, { controls: { $select } }, { model });
    const shop = featuresV4();
    const select = without("Orders", { "shipTo.street": 0, "price.amount": 0 }, shop).select!;
    expect(select).toContain("shipTo.postalCode");
    expect(select).toContain("price.currency");
    expect(select.filter((path) => /^(shipTo|price)($|\.(street|amount))/.test(path))).toEqual([]);
    expect(urlOf(buildReadRequest({ entitySet: "Orders", select }, shop, SAP_V4))).toContain(
      "shipTo/postalCode",
    );
  });

  it("asks for no currency or unit an exclusion leaves out, at every level", () => {
    const select = (service: ServiceModel, ctx: typeof SAP_V2, set: string, query: Uniquery) =>
      urlOf(buildReadRequest(readSpecFromUniquery(set, query, { model: service }), service, ctx));
    const $select = { currency: 0, uom: 0, "price.currency": 0 };
    const shop = featuresV4();
    const $with = [{ name: "Order", controls: { $select: { Currency: 0 } } }];
    const gateway = select(gatewayV2(), SAP_V2, "OrderSet", {
      controls: { $with: [{ name: "Items", controls: { $with } }] },
    } as Uniquery);
    expect(gateway).toContain("Items/Order/NetAmount");
    expect(gateway).not.toContain("Currency");
    for (const url of [
      select(shop, SAP_V4, "Orders", { controls: { $select } } as Uniquery),
      select(shop, SAP_V4, "Customers", {
        controls: { $with: [{ name: "orders", controls: { $select } }] },
      } as Uniquery),
    ]) {
      expect(url).toMatch(/price\/amount.*quantity.*total/);
      expect(url).not.toMatch(/currency|uom/);
    }
  });

  describe.each([
    ["v4", tripPin()],
    ["v2", { ...tripPin(), version: "v2" } as ServiceModel],
  ])("an excluded member of an excluded parent (%s)", (version, people) => {
    const without = (...paths: string[]) =>
      readSpecFromUniquery(
        "People",
        { controls: { $select: Object.fromEntries(paths.map((path) => [path, 0])) } },
        { model: people },
      ).select;

    it.each([
      ["HomeAddress", "HomeAddress.City"],
      ["HomeAddress", "HomeAddress.City.Name"],
      // A collection of complex values.
      ["AddressInfo", "AddressInfo.City"],
      ["AddressInfo", "AddressInfo.City.Name"],
    ])("is covered by it, in either order: %s, %s", (parent, member) => {
      const rest = without(parent);
      expect(rest).toContain("FirstName");
      expect(without(member, parent)).toEqual(rest);
      expect(without(parent, member)).toEqual(rest);
    });

    it("is still checked: an unknown one is refused, as on a Moost server", () => {
      for (const paths of [
        ["HomeAddress", "HomeAddress.Nope"],
        ["HomeAddress.City.Nope", "HomeAddress"],
        ["AddressInfo", "AddressInfo.Nope"],
        ["Nope", "Nope.City"],
      ]) {
        expect(
          queryError(() => without(...paths)),
          paths.join(),
        ).toMatchObject({ code: "UNKNOWN_PROPERTY" });
      }
      expect(queryError(() => without("Friends", "Friends.FirstName")).code).toBe(
        "UNSUPPORTED_SELECT",
      );
    });

    it("is refused without the parent where the service selects that as a whole only", () => {
      const refused = [["AddressInfo.City"], ["AddressInfo.City", "HomeAddress"]];
      if (version === "v2") refused.push(["HomeAddress.City"], ["HomeAddress.City.Name"]);
      // The excluded city covers its name; the address around it is not excluded.
      if (version === "v2") refused.push(["HomeAddress.City", "HomeAddress.City.Name"]);
      for (const paths of refused) {
        expect(
          queryError(() => without(...paths)),
          paths.join(),
        ).toMatchObject({ code: "UNSUPPORTED_CONTROL", path: "$select" });
      }
      if (version === "v2") return;
      const rest = without("HomeAddress.City");
      expect(rest).toContain("HomeAddress.Address");
      expect(without("HomeAddress.City.Name", "HomeAddress.City")).toEqual(rest);
    });
  });

  it("refuses an exclusion the service has no words for, and an unknown name", () => {
    const refused = (entitySet: string, path: string, model: ServiceModel) => {
      const { code } = queryError(() =>
        readSpecFromUniquery(entitySet, { controls: { $select: { [path]: 0 } } }, { model }),
      );
      return code;
    };
    const shop = featuresV4();
    const northwind = northwindV4();
    expect(refused("Products", "Nope", northwind)).toBe("UNKNOWN_PROPERTY");
    expect(refused("Products", "ProductName.x", northwind)).toBe("UNKNOWN_PROPERTY");
    expect(refused("Orders", "shipTo.nope", shop)).toBe("UNKNOWN_PROPERTY");
    expect(refused("Orders", "items", shop)).toBe("UNSUPPORTED_SELECT");
    // The draft machinery is no field, whether it is named or left.
    const boards = fixture("drafts-cap-v4-synthetic.xml");
    expect(refused("Boards", "IsActiveEntity", boards)).toBe("UNKNOWN_PROPERTY");
    const rest = readSpecFromUniquery(
      "Boards",
      { controls: { $select: { title: 0 } } },
      { model: boards },
    );
    expect(rest.select).not.toContain("IsActiveEntity");
    // A collection of complex values, and any complex value on OData v2, is selected as a whole.
    expect(refused("People", "AddressInfo.Address", tripPin())).toBe("UNSUPPORTED_CONTROL");
    const v2 = fixture("odata-v2-with-actions.xml");
    expect(refused("Suppliers", "Address.City", v2)).toBe("UNSUPPORTED_CONTROL");
  });

  it("converts $with recursively, in both forms", () => {
    const spec = readSpecFromUniquery("Orders", {
      controls: {
        $with: [
          "Customer",
          {
            name: "Order_Details",
            filter: { Quantity: { $gt: 10 } },
            controls: {
              $select: ["Quantity"],
              $sort: { Quantity: -1 },
              $limit: 5,
              $skip: 5,
              $count: true,
              $with: [{ name: "Product", controls: { $select: { ProductName: 1 } } }],
            },
          },
        ],
      },
    });
    expect(spec).toEqual({
      entitySet: "Orders",
      expand: [
        { navigation: "Customer" },
        {
          navigation: "Order_Details",
          filter: { Quantity: { $gt: 10 } },
          select: ["Quantity"],
          orderBy: [{ path: "Quantity", desc: true }],
          top: 5,
          skip: 5,
          count: true,
          expand: [{ navigation: "Product", select: ["ProductName"] }],
        },
      ],
    });
    expect(urlOf(buildReadRequest(spec, northwindV4(), SAP_V4))).toBe(
      "Orders?$expand=Customer,Order_Details($filter=Quantity gt 10;$select=Quantity,OrderID,ProductID;$top=5;$skip=5;$orderby=Quantity desc;$count=true;$expand=Product($select=ProductName,ProductID))",
    );
  });

  it("converts the page controls of the client's pages()", () => {
    expect(readSpecFromUniquery("Products", { controls: { $page: 3, $size: 25 } })).toEqual({
      entitySet: "Products",
      top: 25,
      skip: 50,
    });
    expect(readSpecFromUniquery("Products", { controls: { $page: 1, $size: 25 } })).toEqual({
      entitySet: "Products",
      top: 25,
    });
    expect(readSpecFromUniquery("Products", { controls: { $page: "2" } })).toEqual({
      entitySet: "Products",
      top: 10,
      skip: 10,
    });
    expect(
      queryError(() => readSpecFromUniquery("Products", { controls: { $page: 2, $skip: 5 } })).code,
    ).toBe("UNSUPPORTED_CONTROL");
  });

  it("accepts numbers that arrived as URL text and refuses what is not a count", () => {
    expect(
      readSpecFromUniquery("Products", { controls: { $skip: "20", $limit: "10" } as never }),
    ).toMatchObject({ skip: 20, top: 10 });
    for (const controls of [{ $limit: -1 }, { $skip: 1.5 }, { $limit: "ten" }, { $size: {} }]) {
      const error = queryError(() =>
        readSpecFromUniquery("Products", { controls: controls as never }),
      );
      expect(error.code).toBe("INVALID_VALUE");
      expect(error.path).toBe(Object.keys(controls)[0]);
    }
    expect(
      queryError(() => readSpecFromUniquery("Products", { controls: { $search: 5 } })).code,
    ).toBe("INVALID_VALUE");
  });

  it("takes 1 and -1 as sort directions, as Atscript DB does, and refuses anything else", () => {
    const sorted = ($sort: unknown) =>
      readSpecFromUniquery("Products", { controls: { $sort } as never }).orderBy;
    expect(sorted({ ProductName: 1, UnitPrice: -1 })).toEqual([
      { path: "ProductName" },
      { path: "UnitPrice", desc: true },
    ]);
    for (const none of [undefined, null, {}]) expect(sorted(none)).toBeUndefined();

    const directions = ["asc", "desc", "1", "-1", 0, 2, true, null, undefined];
    const refused = [
      ...directions.map((direction) => ({ ProductName: 1, UnitPrice: direction })),
      "ProductName",
      "",
      ["ProductName"],
      [{ ProductName: 1 }],
      true,
    ];
    for (const $sort of refused) {
      expect(
        queryError(() => sorted($sort)),
        JSON.stringify($sort),
      ).toMatchObject({
        code: "INVALID_VALUE",
        path: "$sort",
        message: "$sort must be an object of fields with 1 or -1, e.g. { name: 1 }",
      });
    }
    // Inside a relation, named as its other controls are.
    const nested = queryError(() =>
      readSpecFromUniquery("Categories", {
        controls: { $with: [{ name: "Products", controls: { $sort: { UnitPrice: "desc" } } }] },
      } as never),
    );
    expect(nested).toMatchObject({ code: "INVALID_VALUE", path: "$sort" });
    expect(nested.message).toMatch(/^Products\.\$sort must be/);
  });

  it("reports the controls that are not a read", () => {
    const cases: [Uniquery["controls"], string][] = [
      [{ $groupBy: ["CategoryID"] }, "$groupBy"],
      [{ $having: { total: { $gt: 1 } } }, "$having"],
      [{ $rowOrder: { ProductName: 1 } }, "$rowOrder"],
      [{ $nulls: { ProductName: "last" } }, "$nulls"],
      [{ $from: { $groupBy: ["CategoryID"] } }, "$from"],
      [{ $vector: "embedding" }, "$vector"],
      [{ $actions: true }, "$actions"],
      [{ $select: ["CategoryID", { $fn: "sum", $field: "UnitPrice" }] }, "$select"],
      [{ $select: [{ $bucket: "month", $field: "OrderDate" }] }, "$select"],
      [{ $select: "ProductID" as never }, "$select"],
      [{ $with: "Category" as never }, "$with"],
      [{ $with: [{ filter: {} } as never] }, "$with"],
    ];
    for (const [controls, control] of cases) {
      const error = queryError(() => readSpecFromUniquery("Products", { controls }));
      expect(error.code).toBe("UNSUPPORTED_CONTROL");
      expect(error.path).toBe(control);
    }
    expect(
      queryError(() => readSpecFromUniquery("Products", { controls: { $groupBy: ["CategoryID"] } }))
        .message,
    ).toBe("$groupBy: the control has no OData read equivalent");
  });

  it("reports untranslatable controls of a relation with its name", () => {
    const search = queryError(() =>
      readSpecFromUniquery("Products", {
        controls: { $with: [{ name: "Category", controls: { $search: "x" } }] },
      }),
    );
    expect(search.code).toBe("UNSUPPORTED_CONTROL");
    expect(search.message).toBe(
      "Category.$search: free-text search applies to the root of a read only",
    );
    const group = queryError(() =>
      readSpecFromUniquery("Orders", {
        controls: {
          $with: [
            {
              name: "Order_Details",
              controls: { $with: [{ name: "Product", controls: { $groupBy: ["x"] } }] },
            },
          ],
        },
      }),
    );
    expect(group.message).toBe(
      "Order_Details.Product.$groupBy: the control has no OData read equivalent",
    );
  });

  it("ignores absent controls and the ones the host says it handles", () => {
    expect(
      readSpecFromUniquery("Products", { controls: { $groupBy: undefined, $limit: 5 } }),
    ).toEqual({ entitySet: "Products", top: 5 });
    expect(
      readSpecFromUniquery(
        "Products",
        { controls: { $actions: true, $limit: 5 } },
        { ignoreControls: ["$actions"] },
      ),
    ).toEqual({ entitySet: "Products", top: 5 });
  });

  it("feeds buildReadRequest", () => {
    const query: Uniquery = {
      filter: { $or: [{ CategoryID: 1 }, { CategoryID: 2 }], Discontinued: false },
      controls: {
        $select: ["ProductName", "UnitPrice"],
        $sort: { UnitPrice: -1 },
        $skip: 40,
        $limit: 20,
        $count: true,
        $with: [{ name: "Category", controls: { $select: ["CategoryName"] } }],
      },
    };
    const spec = readSpecFromUniquery("Products", query);
    expect(urlOf(buildReadRequest(spec, northwindV2(), SAP_V2))).toBe(
      "Products?$top=20&$skip=40&$filter=((CategoryID eq 1 or CategoryID eq 2) and Discontinued eq false)&$select=ProductName,UnitPrice,ProductID,Category/CategoryName,Category/CategoryID&$orderby=UnitPrice desc&$inlinecount=allpages&$expand=Category",
    );
    expect(urlOf(buildReadRequest(spec, northwindV4(), SAP_V4))).toBe(
      "Products?$top=20&$skip=40&$filter=((CategoryID eq 1 or CategoryID eq 2) and Discontinued eq false)&$select=ProductName,UnitPrice,ProductID&$orderby=UnitPrice desc&$count=true&$expand=Category($select=CategoryName,CategoryID)",
    );
  });
});
