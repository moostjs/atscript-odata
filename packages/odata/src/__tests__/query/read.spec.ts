import { describe, expect, it } from "vite-plus/test";

import { buildCountRequest, buildReadRequest } from "../../query";
import {
  context,
  draftsV4,
  featuresV4,
  gatewayV2,
  northwindV2,
  northwindV4,
  odataV2,
  option,
  queryError,
  reader,
  SAP_V2,
  SAP_V4,
  sapV4,
  STD_V2,
  STD_V4,
  tripPin,
  urlOf,
} from "./helpers";

const GUID = "01234567-89ab-cdef-0123-456789abcdef";

describe("collection reads", () => {
  it("reads a whole entity set with no options", () => {
    expect(buildReadRequest({ entitySet: "Products" }, northwindV2(), SAP_V2)).toEqual({
      method: "GET",
      path: "Products",
    });
    expect(buildReadRequest({ entitySet: "Products" }, northwindV4(), STD_V4)).toEqual({
      method: "GET",
      path: "Products",
    });
  });

  it("returns raw query values in a fixed order", () => {
    const request = buildReadRequest(
      {
        entitySet: "Products",
        filter: { ProductName: "Chef Anton's Gumbo & Mix" },
        select: ["ProductID", "ProductName"],
        orderBy: [{ path: "ProductName" }],
        top: 10,
        skip: 20,
        count: true,
        expand: [{ navigation: "Category" }],
      },
      northwindV4(),
      SAP_V4,
    );
    expect(request).toEqual({
      method: "GET",
      path: "Products",
      query: [
        ["$top", "10"],
        ["$skip", "20"],
        ["$filter", "ProductName eq 'Chef Anton''s Gumbo & Mix'"],
        ["$select", "ProductID,ProductName"],
        ["$orderby", "ProductName asc"],
        ["$count", "true"],
        ["$expand", "Category"],
      ],
    });
  });

  it("pages with $top and $skip", () => {
    const products = reader(northwindV2(), SAP_V2, "Products");
    expect(products({ top: 20, skip: 40 })).toBe("Products?$top=20&$skip=40");
    expect(products({ top: 20 })).toBe("Products?$top=20");
    expect(products({ top: 0 })).toBe("Products?$top=0");
    expect(products({ skip: 0, top: 5 })).toBe("Products?$top=5");
    for (const spec of [{ top: -1 }, { top: 1.5 }, { skip: -3 }, { top: Number.NaN }]) {
      expect(queryError(() => products(spec)).code).toBe("INVALID_VALUE");
    }
  });

  it("asks for the count the way the version does", () => {
    expect(reader(northwindV2(), SAP_V2, "Products")({ count: true, top: 5 })).toBe(
      "Products?$top=5&$inlinecount=allpages",
    );
    expect(reader(northwindV2(), STD_V2, "Products")({ count: true })).toBe(
      "Products?$inlinecount=allpages",
    );
    expect(reader(northwindV4(), SAP_V4, "Products")({ count: true, top: 5 })).toBe(
      "Products?$top=5&$count=true",
    );
    expect(reader(northwindV4(), STD_V4, "Products")({ count: false })).toBe("Products");
  });

  it("sorts", () => {
    const products = reader(northwindV4(), SAP_V4, "Products");
    expect(products({ orderBy: [{ path: "ProductName" }] })).toBe(
      "Products?$orderby=ProductName asc",
    );
    expect(
      products({
        orderBy: [
          { path: "CategoryID", desc: false },
          { path: "ProductName", desc: true },
        ],
      }),
    ).toBe("Products?$orderby=CategoryID asc,ProductName desc");
    expect(products({ orderBy: [{ path: "Category.CategoryName", desc: true }] })).toBe(
      "Products?$orderby=Category/CategoryName desc",
    );
    expect(products({ orderBy: [] })).toBe("Products");
    expect(
      reader(tripPin(), STD_V4, "People")({ orderBy: [{ path: "HomeAddress.City.Name" }] }),
    ).toBe("People?$orderby=HomeAddress/City/Name asc");
  });

  it("searches with SAP Gateway's search on v2 and with $search on v4", () => {
    expect(reader(gatewayV2(), SAP_V2, "CustomerSet")({ search: "acme corp" })).toBe(
      "CustomerSet?search=acme corp",
    );
    expect(reader(gatewayV2(), STD_V2, "CustomerSet")({ search: "acme" })).toBe(
      "CustomerSet?search=acme",
    );
    expect(reader(northwindV4(), SAP_V4, "Products")({ search: "chai tea", top: 5 })).toBe(
      "Products?$top=5&$search=chai tea",
    );
    expect(reader(northwindV4(), STD_V4, "Products")({ search: "" })).toBe("Products");
  });

  it("sends a | as typed: Atscript DB's search alternatives are not translated", () => {
    expect(reader(northwindV4(), SAP_V4, "Products")({ search: "blue|green" })).toBe(
      "Products?$search=blue|green",
    );
    expect(reader(northwindV4(), STD_V4, "Products")({ search: "blue|green" })).toBe(
      'Products?$search="blue|green"',
    );
    for (const ctx of [SAP_V2, STD_V2]) {
      expect(reader(gatewayV2(), ctx, "CustomerSet")({ search: "blue|green" })).toBe(
        "CustomerSet?search=blue|green",
      );
    }
  });

  it("encodes the entity set name as a path segment", () => {
    const service = structuredClone(northwindV4());
    service.entitySets["My Set/1"] = { ...service.entitySets.Products!, name: "My Set/1" };
    const request = buildReadRequest({ entitySet: "My Set/1" }, service, SAP_V4);
    expect(request.path).toBe("My%20Set%2F1");
  });
});

describe("the v4 search term", () => {
  const raw = (search: string) =>
    option(buildReadRequest({ entitySet: "Products", search }, northwindV4(), SAP_V4), "$search");
  const phrase = (search: string) =>
    option(buildReadRequest({ entitySet: "Products", search }, northwindV4(), STD_V4), "$search");

  it("raw: goes out exactly as typed", () => {
    for (const term of [
      "chai",
      "chai tea",
      '"',
      '"chai tea"',
      "NOT chai",
      "chai OR tea",
      "  padded  ",
      "Grüner Tee 緑茶",
      "back\\slash",
      " ",
    ]) {
      expect(raw(term)).toBe(term);
    }
  });

  it("phrase: the whole term becomes one quoted phrase", () => {
    expect(phrase("chai")).toBe('"chai"');
    expect(phrase("chai tea")).toBe('"chai tea"');
    expect(phrase("Chef Anton's Gumbo & Mix (hot)")).toBe('"Chef Anton\'s Gumbo & Mix (hot)"');
    expect(phrase("Grüner Tee 緑茶 ☕")).toBe('"Grüner Tee 緑茶 ☕"');
  });

  it("phrase: search operators are searched for as words", () => {
    expect(phrase("NOT chai")).toBe('"NOT chai"');
    expect(phrase("chai AND tea OR coffee")).toBe('"chai AND tea OR coffee"');
    expect(phrase("NOT")).toBe('"NOT"');
    expect(phrase("(a OR b)")).toBe('"(a OR b)"');
  });

  it("phrase: double quotes and backslashes become spaces", () => {
    expect(phrase('say "hello"')).toBe('"say hello"');
    expect(phrase('"chai tea"')).toBe('"chai tea"');
    expect(phrase('5" disk')).toBe('"5 disk"');
    expect(phrase('a"b')).toBe('"a b"');
    expect(phrase("C:\\temp\\file")).toBe('"C: temp file"');
    expect(phrase("trailing\\")).toBe('"trailing"');
    expect(phrase('\\"escaped\\"')).toBe('"escaped"');
  });

  it("phrase: whitespace is collapsed and trimmed", () => {
    expect(phrase("  chai   tea  ")).toBe('"chai tea"');
    expect(phrase("chai\ttea\r\nmilk")).toBe('"chai tea milk"');
    expect(phrase("\u00a0chai\u2003tea\u00a0")).toBe('"chai tea"');
  });

  it("phrase: a term with nothing to search for is no search", () => {
    for (const term of ['"', '""', '" " "', "\\", " ", "\t\n", '\\"  "\\', ""]) {
      expect(phrase(term)).toBeUndefined();
      expect(
        urlOf(
          buildReadRequest({ entitySet: "Products", search: term, top: 5 }, northwindV4(), STD_V4),
        ),
      ).toBe("Products?$top=5");
    }
    // No search, so a set that cannot search is not asked to.
    const orders = { entitySet: "Orders", filter: { status: "O" }, search: '"' };
    expect(urlOf(buildReadRequest(orders, featuresV4(), STD_V4))).toBe(
      "Orders?$filter=status eq 'O'",
    );
    expect(
      queryError(() => buildReadRequest({ ...orders, search: "x" }, featuresV4(), STD_V4)).code,
    ).toBe("NOT_SEARCHABLE");
  });

  it("phrase: never produces an unbalanced or empty phrase", () => {
    const nasty = ['"', '""', '"""', 'a"', '"a', 'a"b"c', '\\"', '"\\', "a\\", ' " a " ', '"\t"x'];
    for (const term of nasty) {
      const sent = phrase(term);
      if (sent === undefined) continue;
      expect(sent).toMatch(/^"[^"\\]*[^"\\\s]"$/);
      expect(sent).not.toMatch(/^"\s/);
    }
  });

  it("applies to the count request", () => {
    const spec = { entitySet: "Products", search: ' say "hi"  NOT ' };
    expect(urlOf(buildCountRequest(spec, northwindV4(), STD_V4))).toBe(
      'Products/$count?$search="say hi NOT"',
    );
    expect(urlOf(buildCountRequest(spec, northwindV4(), SAP_V4))).toBe(
      'Products/$count?$search= say "hi"  NOT ',
    );
    expect(
      urlOf(buildCountRequest({ entitySet: "Products", search: '"' }, northwindV4(), STD_V4)),
    ).toBe("Products/$count");
  });

  it("follows the switch, not the preset, and leaves v2 alone", () => {
    const sapPhrase = context("v4", { preset: "sap", v4SearchTerm: "phrase" });
    const stdRaw = context("v4", { preset: "standard", v4SearchTerm: "raw" });
    const read = (ctx: typeof SAP_V4) =>
      option(
        buildReadRequest({ entitySet: "Products", search: 'a "b' }, northwindV4(), ctx),
        "$search",
      );
    expect(read(sapPhrase)).toBe('"a b"');
    expect(read(stdRaw)).toBe('a "b');
    for (const dialect of [
      "sap",
      "standard",
      { preset: "standard", v4SearchTerm: "phrase" },
    ] as const) {
      const v2 = context("v2", dialect);
      expect(
        urlOf(
          buildReadRequest({ entitySet: "CustomerSet", search: ' NOT "acme" ' }, gatewayV2(), v2),
        ),
      ).toBe('CustomerSet?search= NOT "acme" ');
    }
  });
});

describe("$select", () => {
  it("adds the key properties", () => {
    const products = reader(northwindV4(), SAP_V4, "Products");
    expect(products({ select: ["ProductName", "UnitPrice"] })).toBe(
      "Products?$select=ProductName,UnitPrice,ProductID",
    );
    expect(products({ select: ["ProductID", "ProductName"] })).toBe(
      "Products?$select=ProductID,ProductName",
    );
    expect(products({ select: [] })).toBe("Products?$select=ProductID");
    expect(products({ select: ["ProductName", "ProductName"] })).toBe(
      "Products?$select=ProductName,ProductID",
    );
    expect(reader(northwindV2(), SAP_V2, "Order_Details")({ select: ["Quantity"] })).toBe(
      "Order_Details?$select=Quantity,OrderID,ProductID",
    );
    expect(reader(featuresV4(), SAP_V4, "Customers")({ select: ["name"] })).toBe(
      "Customers?$select=name,id",
    );
  });

  it("adds the unit and currency of selected amounts", () => {
    const orders = reader(gatewayV2(), SAP_V2, "OrderSet");
    expect(
      orders({
        filter: { CustomerId: "C1" },
        select: ["OrderId", "NetAmount", "Quantity", "Weight"],
      }),
    ).toBe(
      "OrderSet?$filter=CustomerId eq 'C1'&$select=OrderId,NetAmount,Currency,Quantity,QuantityUnit,Weight",
    );
    const items = reader(sapV4(), SAP_V4, "order_items");
    expect(items({ select: ["OrderAmount", "Amount", "Currency"] })).toBe(
      "order_items?$select=OrderAmount,OrderCurrency,Amount,Currency,OrderNo,ItemNo,ScheduleNo",
    );
  });

  it("sends an object once, as a whole where a part of it is selected too", () => {
    const orders = reader(featuresV4(), SAP_V4, "Orders");
    expect(orders({ select: ["price.amount", "shipTo.city", "price", "number"] })).toBe(
      "Orders?$select=shipTo/city,price,number,id",
    );
    const expand = [{ navigation: "orders", select: ["price", "price.amount"] }];
    expect(reader(featuresV4(), SAP_V4, "Customers")({ expand })).toBe(
      "Customers?$expand=orders($select=price,id)",
    );
  });

  it("leaves the units out when asked to", () => {
    const orders = reader(gatewayV2(), SAP_V2, "OrderSet", { selectUnits: false });
    expect(orders({ key: { OrderId: "1" }, select: ["OrderId", "NetAmount"] })).toBe(
      "OrderSet(OrderId='1')?$select=OrderId,NetAmount",
    );
  });

  it("selects members of complex properties on v4 and the whole property on v2", () => {
    expect(reader(tripPin(), STD_V4, "People")({ select: ["HomeAddress.City.Name", "Age"] })).toBe(
      "People?$select=HomeAddress/City/Name,Age,UserName",
    );
    expect(
      reader(odataV2(), SAP_V2, "Suppliers")({ select: ["Address.City", "Address.State", "Name"] }),
    ).toBe("Suppliers?$select=Address,Name,ID");
  });

  it("adds a unit that lives inside the same complex value", () => {
    const orders = reader(featuresV4(), STD_V4, "Orders");
    expect(orders({ filter: { status: "O" }, select: ["price.amount", "total"] })).toBe(
      "Orders?$filter=status eq 'O'&$select=price/amount,price/currency,total,currency,id",
    );
  });

  it("refuses unknown properties and properties of related entities", () => {
    const products = reader(northwindV4(), SAP_V4, "Products");
    expect(queryError(() => products({ select: ["Nope"] })).code).toBe("UNKNOWN_PROPERTY");
    const related = queryError(() => products({ select: ["Category.CategoryName"] }));
    expect(related.code).toBe("UNSUPPORTED_SELECT");
    expect(related.path).toBe("Category.CategoryName");
    expect(queryError(() => products({ select: ["Category"] })).code).toBe("UNSUPPORTED_SELECT");
  });
});

describe("single-entity reads", () => {
  it("addresses the entity by named key", () => {
    expect(reader(northwindV2(), SAP_V2, "Products")({ key: { ProductID: 42 } })).toBe(
      "Products(ProductID=42)",
    );
    expect(
      reader(northwindV4(), STD_V4, "Order_Details")({ key: { ProductID: 11, OrderID: 10248 } }),
    ).toBe("Order_Details(OrderID=10248,ProductID=11)");
    expect(reader(northwindV2(), SAP_V2, "Customers")({ key: { CustomerID: "ALFKI" } })).toBe(
      "Customers(CustomerID='ALFKI')",
    );
    expect(reader(featuresV4(), SAP_V4, "Customers")({ key: { id: GUID } })).toBe(
      `Customers(id=${GUID})`,
    );
    expect(reader(featuresV4(), STD_V4, "Customers")({ key: { id: GUID } })).toBe(
      `Customers(id=${GUID})`,
    );
  });

  it("percent-encodes the key in the path", () => {
    const customers = reader(northwindV2(), SAP_V2, "Customers");
    expect(customers({ key: { CustomerID: "A/B C" } })).toBe("Customers(CustomerID='A%2FB%20C')");
    expect(customers({ key: { CustomerID: "O'Neil?#" } })).toBe(
      "Customers(CustomerID='O''Neil%3F%23')",
    );
    const items = reader(gatewayV2(), SAP_V2, "CustomerSet");
    expect(items({ key: { CustomerId: "100%" } })).toBe("CustomerSet(CustomerId='100%25')");
  });

  it("honours select and expand and ignores the rest", () => {
    const request = buildReadRequest(
      {
        entitySet: "Orders",
        key: { OrderID: 10248 },
        select: ["OrderDate"],
        expand: [{ navigation: "Customer", select: ["CompanyName"] }],
        filter: { ShipCountry: "France" },
        orderBy: [{ path: "OrderDate" }],
        top: 5,
        skip: 5,
        count: true,
        search: "x",
      },
      northwindV4(),
      STD_V4,
    );
    expect(urlOf(request)).toBe(
      "Orders(OrderID=10248)?$select=OrderDate,OrderID&$expand=Customer($select=CompanyName,CustomerID)",
    );
    expect(
      reader(
        northwindV2(),
        SAP_V2,
        "Orders",
      )({
        key: { OrderID: 10248 },
        select: ["OrderDate"],
        expand: [{ navigation: "Customer", select: ["CompanyName"] }],
      }),
    ).toBe(
      "Orders(OrderID=10248)?$select=OrderDate,OrderID,Customer/CompanyName,Customer/CustomerID&$expand=Customer",
    );
  });

  it("reports key problems as INVALID_KEY with the key property", () => {
    const details = reader(northwindV4(), SAP_V4, "Order_Details");
    const missing = queryError(() => details({ key: { OrderID: 1 } }));
    expect(missing.code).toBe("INVALID_KEY");
    expect(missing.path).toBe("ProductID");
    const wrong = queryError(() => details({ key: { OrderID: "x", ProductID: 1 } }));
    expect(wrong.code).toBe("INVALID_KEY");
    expect(wrong.path).toBe("OrderID");
    expect(wrong.message).toBe('Key property "OrderID": "x" is not a valid Edm.Int32 value');
  });
});

describe("draft-enabled entity sets", () => {
  const notes = reader(draftsV4(), STD_V4, "Notes");
  const ID = "0050568d-1000-1eda-a5f0-000000000001";

  it("read the active entities", () => {
    // The service would list the user's drafts next to the active entities.
    expect(notes()).toBe("Notes?$filter=IsActiveEntity eq true");
    expect(notes({ filter: { title: "A" }, top: 5 })).toBe(
      "Notes?$top=5&$filter=(title eq 'A' and IsActiveEntity eq true)",
    );
    expect(
      reader(draftsV4(), SAP_V4, "NoteItems")({ filter: { $or: [{ text: "a" }, { text: "b" }] } }),
    ).toBe("NoteItems?$filter=((text eq 'a' or text eq 'b') and IsActiveEntity eq true)");
    expect(buildCountRequest({ entitySet: "Notes" }, draftsV4(), STD_V4).query).toEqual([
      ["$filter", "IsActiveEntity eq true"],
    ]);
  });

  it("refuse a filter, sort or selection naming the draft machinery, as an unknown property", () => {
    for (const spec of [
      { filter: { IsActiveEntity: false } },
      { filter: { $or: [{ IsActiveEntity: true }, { title: "A" }] } },
      { filter: { $not: { IsActiveEntity: true } } },
      { orderBy: [{ path: "IsActiveEntity" }] },
      { select: ["title", "IsActiveEntity"] },
    ]) {
      expect(() => notes(spec), JSON.stringify(spec)).toThrow(
        expect.objectContaining({ code: "UNKNOWN_PROPERTY", path: "IsActiveEntity" }),
      );
    }
  });

  it("address one entity by its whole key, as written", () => {
    expect(notes({ key: { ID, IsActiveEntity: false } })).toBe(
      `Notes(ID=${ID},IsActiveEntity=false)`,
    );
  });

  it("are left alone without an IsActiveEntity property, and so is any other set", () => {
    // v4-features Orders is a DraftRoot whose type has no IsActiveEntity.
    expect(reader(featuresV4(), SAP_V4, "Orders")({ filter: { status: "O" } })).toBe(
      "Orders?$filter=status eq 'O'",
    );
    expect(reader(northwindV4(), STD_V4, "Customers")()).toBe("Customers");
  });
});

describe("buildCountRequest", () => {
  it("builds the /$count form with the filter", () => {
    // The answer is plain text; JSON stays acceptable so that an error arrives as JSON.
    const headers = { Accept: "text/plain, application/json;q=0.5" };
    expect(buildCountRequest({ entitySet: "Products" }, northwindV2(), SAP_V2)).toEqual({
      method: "GET",
      path: "Products/$count",
      headers,
    });
    expect(
      buildCountRequest({ entitySet: "Products", filter: { ProductID: 1 } }, northwindV4(), STD_V4),
    ).toEqual({
      method: "GET",
      path: "Products/$count",
      query: [["$filter", "ProductID eq 1"]],
      headers,
    });
    expect(
      buildReadRequest({ entitySet: "Products" }, northwindV4(), STD_V4).headers,
    ).toBeUndefined();
    const spec = {
      entitySet: "Products",
      filter: { CategoryID: 1, Discontinued: false },
      select: ["ProductName"],
      orderBy: [{ path: "ProductName" }],
      top: 10,
      skip: 10,
      count: true,
      expand: [{ navigation: "Category" }],
    };
    expect(urlOf(buildCountRequest(spec, northwindV2(), SAP_V2))).toBe(
      "Products/$count?$filter=(CategoryID eq 1 and Discontinued eq false)",
    );
    expect(urlOf(buildCountRequest(spec, northwindV4(), STD_V4))).toBe(
      "Products/$count?$filter=(CategoryID eq 1 and Discontinued eq false)",
    );
  });

  it("carries the search term", () => {
    expect(
      urlOf(
        buildCountRequest(
          { entitySet: "OrderSet", filter: { CustomerId: "C1" }, search: "x" },
          gatewayV2(),
          SAP_V2,
        ),
      ),
    ).toBe("OrderSet/$count?$filter=CustomerId eq 'C1'&search=x");
    expect(
      urlOf(buildCountRequest({ entitySet: "Products", search: "tea" }, northwindV4(), SAP_V4)),
    ).toBe("Products/$count?$search=tea");
  });

  it("applies the same refusals as a read", () => {
    expect(
      queryError(() => buildCountRequest({ entitySet: "CustomerSet" }, gatewayV2(), SAP_V2)).code,
    ).toBe("NOT_COUNTABLE");
    expect(
      queryError(() => buildCountRequest({ entitySet: "Nope" }, gatewayV2(), SAP_V2)).code,
    ).toBe("UNKNOWN_ENTITY_SET");
    expect(
      queryError(() =>
        buildCountRequest({ entitySet: "Products", filter: { Nope: 1 } }, northwindV2(), SAP_V2),
      ).code,
    ).toBe("UNKNOWN_PROPERTY");
  });
});
