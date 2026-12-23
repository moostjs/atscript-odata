import type { FilterExpr } from "@uniqu/core";
import { describe, expect, it } from "vite-plus/test";

import type { ServiceModel } from "../../edm/model";
import { parsePattern } from "../../query/regex";
import {
  context,
  filterer,
  gatewayV2,
  northwindV2,
  northwindV4,
  queryError,
  SAP_V2,
  SAP_V4,
  sapV4,
  STD_V2,
  STD_V4,
} from "./helpers";

const regex = ($regex: unknown, field = "ProductName"): FilterExpr =>
  ({ [field]: { $regex } }) as FilterExpr;

describe("parsePattern", () => {
  it.each([
    ["/abc/", "contains", "abc", false],
    ["/abc/i", "contains", "abc", true],
    ["/^abc/", "startswith", "abc", false],
    ["/abc$/i", "endswith", "abc", true],
    ["/^abc$/", "eq", "abc", false],
    ["abc", "contains", "abc", false],
    ["^abc", "startswith", "abc", false],
    ["abc$", "endswith", "abc", false],
    ["/a\\.b\\*c/", "contains", "a.b*c", false],
    ["/^\\(1\\+1\\)\\?\\$/", "startswith", "(1+1)?$", false],
    ["/a\\/b/", "contains", "a/b", false],
    ["/a\\\\b/", "contains", "a\\b", false],
    ["/a\\-b_c d/", "contains", "a-b_c d", false],
    ["/\\[x\\]\\{1\\}\\|\\^/", "contains", "[x]{1}|^", false],
    ["/O'Neil/", "contains", "O'Neil", false],
    ["/Ünïcödé 日本/", "contains", "Ünïcödé 日本", false],
    ["/^$/", "eq", "", false],
    ["//", "contains", "", false],
    ["/abc/gu", "contains", "abc", false],
    ["/abc/si", "contains", "abc", true],
  ] as const)("%s", (pattern, kind, term, ignoreCase) => {
    expect(parsePattern(pattern, "f")).toEqual({ kind, term, ignoreCase });
  });

  it("reads RegExp objects the same way", () => {
    expect(parsePattern(/abc/, "f")).toEqual({ kind: "contains", term: "abc", ignoreCase: false });
    expect(parsePattern(/^a\.b/i, "f")).toEqual({
      kind: "startswith",
      term: "a.b",
      ignoreCase: true,
    });
    expect(parsePattern(/a\/b$/, "f")).toEqual({
      kind: "endswith",
      term: "a/b",
      ignoreCase: false,
    });
    expect(parsePattern(new RegExp(""), "f")).toEqual({
      kind: "contains",
      term: "",
      ignoreCase: false,
    });
    expect(parsePattern(new RegExp("^x$", "gi"), "f")).toEqual({
      kind: "eq",
      term: "x",
      ignoreCase: true,
    });
  });

  it.each([
    "/a.c/",
    "/a.*c/",
    "/a+/",
    "/a?/",
    "/(a|b)/",
    "/a|b/",
    "/[abc]/",
    "/a{2}/",
    "/\\d+/",
    "/\\w/",
    "/\\bword\\b/",
    "/\\s/",
    "/a$b/",
    "/a^b/",
    "/^^a/",
    "/a\\/",
    "/a\\u12/",
    "/a\\01/",
    "/abc/m",
    "/abc/y",
    "/^(?!x)/",
    "/.*/x",
    // Only what atscript-ui sends: no `.*` anchors, no character escapes.
    "/^abc.*/",
    "/.*abc$/",
    "/caf\\u00e9/",
    "/a\\x41b/",
    "/a\\tb/",
  ])("refuses %s", (pattern) => {
    const error = queryError(() => parsePattern(pattern, "Name"));
    expect(error.code).toBe("UNSUPPORTED_REGEX");
    expect(error.path).toBe("Name");
  });

  it("refuses RegExp objects and values that are not patterns", () => {
    for (const value of [/a.c/, /^a|b$/, /abc/m, 5, null, { x: 1 }, ["a"]]) {
      expect(queryError(() => parsePattern(value, "Name")).code).toBe("UNSUPPORTED_REGEX");
    }
  });

  it("explains the refusal", () => {
    expect(queryError(() => parsePattern("/a.c/i", "Name")).message).toBe(
      '"Name": the pattern "/a.c/i" cannot be translated to OData ("." is a regular expression operator); only literal text, optionally anchored with ^ and $, is supported',
    );
  });
});

describe("$regex in a filter", () => {
  it("uses substringof on v2 and contains on v4", () => {
    expect(filterer(northwindV2(), SAP_V2, "Products")(regex("/Chai/"))).toBe(
      "substringof('Chai',ProductName)",
    );
    expect(filterer(northwindV2(), STD_V2, "Products")(regex("/Chai/"))).toBe(
      "substringof('Chai',ProductName)",
    );
    expect(filterer(northwindV4(), SAP_V4, "Products")(regex("/Chai/"))).toBe(
      "contains(ProductName,'Chai')",
    );
    expect(filterer(northwindV4(), STD_V4, "Products")(regex("/Chai/"))).toBe(
      "contains(ProductName,'Chai')",
    );
  });

  it.each([
    ["v2", SAP_V2, northwindV2],
    ["v4", SAP_V4, northwindV4],
  ] as const)("uses startswith, endswith and eq on %s", (_, ctx, model) => {
    const products = filterer(model(), ctx, "Products");
    expect(products(regex("/^Ch/"))).toBe("startswith(ProductName,'Ch')");
    expect(products(regex("/ea$/"))).toBe("endswith(ProductName,'ea')");
    expect(products(regex("/^Chai$/"))).toBe("ProductName eq 'Chai'");
    expect(products(regex(/^Ch/))).toBe("startswith(ProductName,'Ch')");
    expect(products(regex("/^O'N/"))).toBe("startswith(ProductName,'O''N')");
    expect(products(regex("/^50\\% \\(net\\)/"))).toBe("startswith(ProductName,'50% (net)')");
  });

  it("treats a bare RegExp value like $regex", () => {
    const products = filterer(northwindV4(), SAP_V4, "Products");
    expect(products({ ProductName: /^Ch/ } as FilterExpr)).toBe("startswith(ProductName,'Ch')");
    expect(products({ ProductName: { $ne: /tea/ } } as FilterExpr)).toBe(
      "not contains(ProductName,'tea')",
    );
  });

  it("negates with not", () => {
    expect(filterer(northwindV4(), SAP_V4, "Products")({ $not: regex("/Coffee/") })).toBe(
      "not contains(ProductName,'Coffee')",
    );
    expect(filterer(northwindV2(), SAP_V2, "Products")({ $not: regex("/Coffee/") })).toBe(
      "not substringof('Coffee',ProductName)",
    );
    expect(filterer(northwindV4(), SAP_V4, "Products")({ $not: regex("/^Ch$/") })).toBe(
      "not (ProductName eq 'Ch')",
    );
  });

  it("combines with other conditions without extra parentheses", () => {
    expect(
      filterer(
        northwindV4(),
        SAP_V4,
        "Products",
      )({
        $or: [regex("/Chai/"), regex("/Coffee/"), regex("/Tea/")],
      }),
    ).toBe(
      "(contains(ProductName,'Chai') or contains(ProductName,'Coffee') or contains(ProductName,'Tea'))",
    );
  });

  it("follows paths", () => {
    expect(
      filterer(northwindV2(), SAP_V2, "Products")(regex("/^Bev/", "Category.CategoryName")),
    ).toBe("startswith(Category/CategoryName,'Bev')");
  });

  it("is refused on anything but a string property", () => {
    const products = filterer(northwindV4(), SAP_V4, "Products");
    const error = queryError(() => products(regex("/1/", "ProductID")));
    expect(error.code).toBe("UNSUPPORTED_REGEX");
    expect(error.path).toBe("ProductID");
    expect(error.message).toBe('"ProductID": OData cannot match a text pattern against a number');
    // As Atscript DB hands a `$regex` on a whole number to an adapter.
    const handed = queryError(() =>
      products({ ProductID: { $integerRegex: "/1/" } } as unknown as FilterExpr),
    );
    expect(handed).toMatchObject({
      code: "UNSUPPORTED_FILTER",
      path: "ProductID",
      message: error.message,
    });
    expect(queryError(() => products(regex("/a.c/"))).code).toBe("UNSUPPORTED_REGEX");
  });
});

describe("case-insensitive patterns", () => {
  it("ignore: sent case-sensitive, as written", () => {
    expect(filterer(northwindV4(), SAP_V4, "Products")(regex("/chai/i"))).toBe(
      "contains(ProductName,'chai')",
    );
    expect(filterer(northwindV2(), SAP_V2, "Products")(regex("/^chai/i"))).toBe(
      "startswith(ProductName,'chai')",
    );
  });

  it("ignore: the term is upper-cased for upper-case-only properties", () => {
    // Without the set's mandatory filter, to look at the pattern alone.
    const unrestricted: ServiceModel = structuredClone(gatewayV2());
    Object.assign(unrestricted.entitySets.OrderSet!.capabilities, {
      requiresFilter: false,
      requiredInFilter: [],
    });
    const orders = filterer(unrestricted, SAP_V2, "OrderSet");
    expect(orders(regex("/^45a/i", "OrderId"))).toBe("startswith(OrderId,'45A')");
    expect(orders(regex("/a1/i", "OrderId"))).toBe("substringof('A1',OrderId)");
    expect(orders(regex("/^ab$/i", "OrderId"))).toBe("OrderId eq 'AB'");
    // Without the flag the pattern is case-sensitive and stays as written.
    expect(orders(regex("/^45a/", "OrderId"))).toBe("startswith(OrderId,'45a')");
    // Not an upper-case property.
    expect(orders(regex("/acme/i", "Status"))).toBe("substringof('acme',Status)");

    const items = filterer(sapV4(), SAP_V4, "order_items");
    expect(items(regex("/de/i", "Partner"))).toBe("contains(Partner,'DE')");
    expect(items(regex("/straße/i", "Partner"))).toBe("contains(Partner,'STRASSE')");
    expect(items(regex("/de/i", "StoreName"))).toBe("contains(StoreName,'de')");
  });

  it("tolower: both sides wrapped", () => {
    expect(filterer(northwindV4(), STD_V4, "Products")(regex("/Chai/i"))).toBe(
      "contains(tolower(ProductName),tolower('Chai'))",
    );
    expect(filterer(northwindV2(), STD_V2, "Products")(regex("/Chai/i"))).toBe(
      "substringof(tolower('Chai'),tolower(ProductName))",
    );
    expect(filterer(northwindV4(), STD_V4, "Products")(regex("/^Chai/i"))).toBe(
      "startswith(tolower(ProductName),tolower('Chai'))",
    );
    expect(filterer(northwindV4(), STD_V4, "Products")(regex("/Chai$/i"))).toBe(
      "endswith(tolower(ProductName),tolower('Chai'))",
    );
    expect(filterer(northwindV4(), STD_V4, "Products")(regex("/^Chai$/i"))).toBe(
      "tolower(ProductName) eq tolower('Chai')",
    );
    expect(filterer(northwindV4(), STD_V4, "Products")({ $not: regex("/^Chai$/i") })).toBe(
      "not (tolower(ProductName) eq tolower('Chai'))",
    );
    // No flag, no wrapping.
    expect(filterer(northwindV4(), STD_V4, "Products")(regex("/Chai/"))).toBe(
      "contains(ProductName,'Chai')",
    );
  });

  it("follows the switch, not the preset", () => {
    const sapTolower = context("v2", { preset: "sap", caseInsensitive: "tolower" });
    expect(filterer(gatewayV2(), sapTolower, "CustomerSet")(regex("/acme/i", "CustomerName"))).toBe(
      "substringof(tolower('acme'),tolower(CustomerName))",
    );
  });
});
