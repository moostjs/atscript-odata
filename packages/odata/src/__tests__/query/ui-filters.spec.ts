import type { FilterExpr } from "@uniqu/core";
import { describe, expect, it } from "vite-plus/test";

import type { ServiceModel } from "../../edm/model";
import {
  filterer,
  gatewayV2,
  northwindV2,
  northwindV4,
  SAP_V2,
  SAP_V4,
  sapV4,
  STD_V4,
} from "./helpers";

/**
 * The filter shapes atscript-ui sends (ui-table `conditionToExpr` and `createColumnValueEncoder`):
 * `escapeRegex` puts a backslash before each of `. * + ? ^ $ { } ( ) | [ ] \`.
 */
const escapeRegex = (input: string): string => input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const contains = (value: string): FilterExpr =>
  ({ $regex: `/${escapeRegex(value)}/i` }) as FilterExpr;
const starts = (value: string): FilterExpr =>
  ({ $regex: `/^${escapeRegex(value)}/i` }) as FilterExpr;
const ends = (value: string): FilterExpr => ({ $regex: `/${escapeRegex(value)}$/i` }) as FilterExpr;

describe("atscript-ui filter conditions", () => {
  const v2 = filterer(northwindV2(), SAP_V2, "Products");
  const v4 = filterer(northwindV4(), SAP_V4, "Products");
  const std = filterer(northwindV4(), STD_V4, "Products");

  it("eq, ne, gt, gte, lt, lte", () => {
    for (const products of [v2, v4]) {
      expect(products({ ProductName: "Chai" })).toBe("ProductName eq 'Chai'");
      expect(products({ ProductName: { $ne: "Chai" } })).toBe("ProductName ne 'Chai'");
      expect(products({ UnitPrice: { $gt: "10" } })).toBe("UnitPrice gt 10");
      expect(products({ UnitPrice: { $gte: "10.5" } })).toBe("UnitPrice ge 10.5");
      expect(products({ UnitsInStock: { $lt: 5 } })).toBe("UnitsInStock lt 5");
      expect(products({ UnitsInStock: { $lte: 5 } })).toBe("UnitsInStock le 5");
    }
  });

  it("contains / starts / ends as escaped, case-insensitive patterns", () => {
    expect(v2({ ProductName: contains("Chai") })).toBe("substringof('Chai',ProductName)");
    expect(v4({ ProductName: contains("Chai") })).toBe("contains(ProductName,'Chai')");
    expect(v2({ ProductName: starts("Ch") })).toBe("startswith(ProductName,'Ch')");
    expect(v4({ ProductName: ends("ea") })).toBe("endswith(ProductName,'ea')");
    expect(std({ ProductName: contains("Chai") })).toBe(
      "contains(tolower(ProductName),tolower('Chai'))",
    );
  });

  it("patterns with characters the UI had to escape", () => {
    expect(v4({ ProductName: contains("50% (net) + tax?") })).toBe(
      "contains(ProductName,'50% (net) + tax?')",
    );
    expect(v2({ ProductName: starts("A.B*C") })).toBe("startswith(ProductName,'A.B*C')");
    expect(v4({ ProductName: ends("[x] {y} | ^z$ \\w") })).toBe(
      "endswith(ProductName,'[x] {y} | ^z$ \\w')",
    );
    expect(v4({ ProductName: contains("it's a/b") })).toBe("contains(ProductName,'it''s a/b')");
  });

  it("between", () => {
    expect(v4({ UnitPrice: { $gte: 10, $lte: 50 } })).toBe("(UnitPrice ge 10 and UnitPrice le 50)");
  });

  it("null / not null", () => {
    expect(v2({ QuantityPerUnit: { $exists: false } })).toBe(
      "(QuantityPerUnit eq '' or QuantityPerUnit eq null)",
    );
    expect(v4({ CategoryID: { $exists: true } })).toBe("CategoryID ne null");
  });

  it("several conditions on a column joined with or, columns joined with and", () => {
    expect(
      v4({
        $and: [
          { $or: [{ ProductName: contains("Chai") }, { ProductName: starts("Ch") }] },
          { CategoryID: 1 },
          { Discontinued: false },
        ],
      }),
    ).toBe(
      "((contains(ProductName,'Chai') or startswith(ProductName,'Ch')) and CategoryID eq 1 and Discontinued eq false)",
    );
  });

  it("the free regex condition passes when it is a literal and is refused otherwise", () => {
    expect(v4({ ProductName: { $regex: "Chai" } })).toBe("contains(ProductName,'Chai')");
    expect(() => v4({ ProductName: { $regex: "Ch(ai|ang)" } })).toThrow(/cannot be translated/);
  });
});

/**
 * How atscript-ui ANDs filters (`mergeFilters`, 0.1.208): one flattened `$and`. A table's
 * `forceFilters`, the user's filter, a picker's search and the text lookup's codes all go through it.
 */
describe("atscript-ui merged filters", () => {
  const v2 = filterer(northwindV2(), SAP_V2, "Products");
  const v4 = filterer(northwindV4(), SAP_V4, "Products");

  it("a flattened $and keeps repeated clauses on one field (status=a&status=b)", () => {
    for (const products of [v2, v4]) {
      expect(
        products({
          $and: [
            { CategoryID: { $ne: 3 } },
            { CategoryID: { $ne: 5 } },
            { UnitPrice: { $gte: 10 } },
            { UnitPrice: { $gte: 20 } },
          ],
        }),
      ).toBe("(CategoryID ne 3 and CategoryID ne 5 and UnitPrice ge 10 and UnitPrice ge 20)");
    }
  });

  it("a node with fields next to a nested $and keeps the fields, flattened or not", () => {
    for (const products of [v2, v4]) {
      // `forceFilters` alone: mergeFilters hands it over as it is.
      expect(products({ CategoryID: 1, $and: [{ Discontinued: false }] })).toBe(
        "(CategoryID eq 1 and Discontinued eq false)",
      );
      expect(
        products({ CategoryID: 1, $and: [{ Discontinued: false }, { UnitsInStock: { $gt: 0 } }] }),
      ).toBe("(CategoryID eq 1 and (Discontinued eq false and UnitsInStock gt 0))");
      // AND-ed with a user filter: the nested clauses spread, the fields one clause after them.
      expect(
        products({
          $and: [{ Discontinued: false }, { CategoryID: 1 }, { ProductName: { $ne: "Chai" } }],
        }),
      ).toBe("(Discontinued eq false and CategoryID eq 1 and ProductName ne 'Chai')");
    }
  });

  it("a repeat wrapped in $not: { $not } (before 0.1.208, still in saved presets) is that clause", () => {
    for (const products of [v2, v4]) {
      expect(
        products({
          $and: [{ CategoryID: { $ne: 3 } }, { $not: { $not: { CategoryID: { $ne: 5 } } } }],
        }),
      ).toBe("(CategoryID ne 3 and not (not (CategoryID ne 5)))");
    }
  });

  it("a plain AND, as fields of one node or as $and", () => {
    for (const products of [v2, v4]) {
      expect(products({ CategoryID: 1, Discontinued: false })).toBe(
        "(CategoryID eq 1 and Discontinued eq false)",
      );
      expect(products({ $and: [{ CategoryID: 1 }, { Discontinued: false }] })).toBe(
        "(CategoryID eq 1 and Discontinued eq false)",
      );
    }
  });
});

describe("atscript-ui temporal conditions", () => {
  const DAY = Date.UTC(2024, 0, 31);
  const NEXT = Date.UTC(2024, 1, 1);

  it("epoch columns (v2 Edm.DateTime timestamp): a day is a half-open range of milliseconds", () => {
    const orders = filterer(northwindV2(), SAP_V2, "Orders");
    expect(orders({ OrderDate: { $gte: DAY, $lt: NEXT } })).toBe(
      "(OrderDate ge datetime'2024-01-31T00:00:00' and OrderDate lt datetime'2024-02-01T00:00:00')",
    );
    // "not on that day"
    expect(orders({ $or: [{ OrderDate: { $lt: DAY } }, { OrderDate: { $gte: NEXT } }] })).toBe(
      "(OrderDate lt datetime'2024-01-31T00:00:00' or OrderDate ge datetime'2024-02-01T00:00:00')",
    );
    expect(orders({ OrderDate: { $gte: NEXT } })).toBe(
      "OrderDate ge datetime'2024-02-01T00:00:00'",
    );
  });

  it("iso columns (Edm.DateTimeOffset): the same range as ISO strings", () => {
    const filter: FilterExpr = {
      OrderDate: { $gte: new Date(DAY).toISOString(), $lt: new Date(NEXT).toISOString() },
    };
    expect(filterer(northwindV4(), SAP_V4, "Orders")(filter)).toBe(
      "(OrderDate ge 2024-01-31T00:00:00.000Z and OrderDate lt 2024-02-01T00:00:00.000Z)",
    );
    expect(filterer(northwindV4(), STD_V4, "Orders")(filter)).toBe(
      "(OrderDate ge 2024-01-31T00:00:00.000Z and OrderDate lt 2024-02-01T00:00:00.000Z)",
    );
  });

  it("date columns: calendar days as YYYY-MM-DD", () => {
    const range: FilterExpr = { OrderDate: { $gte: "2024-01-31", $lt: "2024-02-01" } };
    expect(filterer(sapV4(), SAP_V4, "order_items")(range)).toBe(
      "(OrderDate ge 2024-01-31 and OrderDate lt 2024-02-01)",
    );
    // Without the set's mandatory filter, to look at the date range alone.
    const unrestricted: ServiceModel = structuredClone(gatewayV2());
    Object.assign(unrestricted.entitySets.OrderSet!.capabilities, {
      requiresFilter: false,
      requiredInFilter: [],
    });
    const gateway = filterer(unrestricted, SAP_V2, "OrderSet");
    expect(gateway({ OrderDate: { $gte: "2024-01-31", $lt: "2024-02-01" } })).toBe(
      "(OrderDate ge datetime'2024-01-31T00:00:00' and OrderDate lt datetime'2024-02-01T00:00:00')",
    );
  });

  it("decimal columns send strings, number columns send numbers", () => {
    const items = filterer(sapV4(), SAP_V4, "order_items");
    expect(items({ OrderAmount: "1234.50" })).toBe("OrderAmount eq 1234.50");
    expect(items({ OrderAmount: { $in: ["1.10", "2.20"] } })).toBe(
      "(OrderAmount eq 1.10 or OrderAmount eq 2.20)",
    );
  });
});
