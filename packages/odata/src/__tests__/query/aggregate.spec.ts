import { describe, expect, it } from "vite-plus/test";

import type { AggregateSpec } from "../../protocol";
import {
  aggregateFunctions,
  aggregateSpecFromUniquery,
  describeEntitySet,
  describeField,
  ODataQueryError,
  planAggregate,
  readAggregateRow,
} from "../../query";
import { createODataService } from "../../service";
import { json, scriptedFetch } from "../transport/helpers";
import { model, northwindV2, queryError, SAP_V2, SAP_V4, STD_V4, urlOf } from "./helpers";

/** RAP-shaped: SAP vendor, `$apply` on the container, measures by `CustomAggregate`. */
const rap = () => model("apply-rap-v4-synthetic.xml");
/** Generic v4: `$apply` on `Sales` only, no measures declared. */
const generic = () => model("apply-v4-synthetic.xml");

const items = (spec: Omit<AggregateSpec, "entitySet">) =>
  planAggregate({ entitySet: "LineItems", ...spec }, rap(), SAP_V4);
const sales = (spec: Omit<AggregateSpec, "entitySet">) =>
  planAggregate({ entitySet: "Sales", ...spec }, generic(), STD_V4);
const url = (plan: { request?: Parameters<typeof urlOf>[0] }) => urlOf(plan.request!);

const sum = (field: string, alias: string) => ({ fn: "sum", field, alias });

/** The refusal of a `$having` key the groups do not carry. */
const outside = (path: string) => ({
  code: "INVALID_VALUE",
  path,
  message: `$having key "${path}" must be an aggregate alias or a $groupBy field`,
});

describe("which entity sets aggregate, with what", () => {
  it("offers sum, avg, min and max on an SAP service, which answers $count and countdistinct with 501", () => {
    expect(describeEntitySet(rap(), "LineItems", SAP_V4).aggregateFns).toEqual([
      "sum",
      "avg",
      "min",
      "max",
    ]);
  });

  it("offers every function on a set of another service that declares $apply, none on one that does not", () => {
    const m = generic();
    expect(aggregateFunctions(m.entitySets.Sales!, m)).toEqual([
      "sum",
      "count",
      "countDistinct",
      "avg",
      "min",
      "max",
    ]);
    expect(describeEntitySet(m, "Products", STD_V4).aggregateFns).toEqual([]);
  });

  it("takes a search only where the service lists it, and says so only where both exist apart", () => {
    const m = structuredClone(generic());
    const both = (set: string) => describeEntitySet(m, set, STD_V4).aggregateSearch;
    expect(both("Sales")).toBe(false);
    expect(both("Products")).toBeUndefined(); // it has no totals
    const { capabilities } = m.entitySets.Sales!;
    capabilities.searchable = false;
    expect(both("Sales")).toBeUndefined(); // it has no search
    capabilities.searchable = true;
    capabilities.applySearch = true;
    expect(both("Sales")).toBeUndefined();
    expect(describeEntitySet(northwindV2(), "Orders", SAP_V2).aggregateSearch).toBeUndefined();
  });

  it("offers nothing on OData v2", () => {
    expect(describeEntitySet(northwindV2(), "Orders", SAP_V2).aggregateFns).toEqual([]);
  });

  it("marks the single values of the entity groupable on a set that aggregates", () => {
    const m = generic();
    const groupable = (set: string, path: string) => describeField(m, set, path, STD_V4).groupable;
    expect(groupable("Sales", "Region")).toBe(true);
    expect(groupable("Sales", "ShipTo.City")).toBe(true);
    expect(groupable("Sales", "ShipTo")).toBe(false);
    expect(groupable("Sales", "Item")).toBe(false);
    expect(groupable("Sales", "Item.Name")).toBe(false);
    expect(groupable("Products", "Name")).toBe(false);
  });
});

describe("planAggregate: the $apply request", () => {
  it("filters first, then groups and aggregates, as the app pattern does", () => {
    const plan = items({
      filter: { CompanyCode: "1000" },
      groupBy: ["CompanyCode", "Currency"],
      aggregates: [sum("Amount", "total")],
    });
    expect(url(plan)).toBe(
      "LineItems?$apply=filter(CompanyCode eq '1000')/groupby((CompanyCode,Currency)," +
        "aggregate(Amount with sum as total))",
    );
    expect(plan.columns).toMatchObject([{ alias: "total", odata: "total" }]);
    expect(plan.groupBy).toEqual(["CompanyCode", "Currency"]);
  });

  it("never names a column like a property of the type, which RAP refuses as already used", () => {
    const plan = items({
      groupBy: ["Currency"],
      aggregates: [sum("Amount", "Amount"), { fn: "max", field: "Amount", alias: "max amount" }],
    });
    expect(url(plan)).toBe(
      "LineItems?$apply=groupby((Currency),aggregate(Amount with sum as Aggregate1," +
        "Amount with max as Aggregate2))",
    );
    expect(plan.columns.map(({ alias, odata }) => [alias, odata])).toEqual([
      ["Amount", "Aggregate1"],
      ["max amount", "Aggregate2"],
    ]);
  });

  it("groups without aggregating for the distinct values of a property, sorted and paged", () => {
    const plan = items({
      filter: { Partner: { $regex: "^P1" } },
      groupBy: ["Partner"],
      aggregates: [],
      orderBy: [{ path: "Partner" }],
      skip: 2,
      top: 3,
    });
    expect(url(plan)).toBe(
      "LineItems?$apply=filter(startswith(Partner,'P1'))/groupby((Partner))" +
        "&$orderby=Partner asc&$skip=2&$top=3",
    );
  });

  it("aggregates a property that is no custom aggregate like a measure, leaving the rule to the service", () => {
    // RAP refuses only the shorthand aggregate(P) of such a property ("not
    // flagged as custom aggregate"), which is never written; P with sum is answered or refused by
    // the service itself.
    expect(url(items({ groupBy: ["Currency"], aggregates: [sum("TaxAmount", "tax")] }))).toBe(
      "LineItems?$apply=groupby((Currency),aggregate(TaxAmount with sum as tax))",
    );
  });

  it("groups a draft-enabled set over its active entities, inside the filter step", () => {
    // (a copy: the parsed fixture is shared)
    const m = structuredClone(model("drafts-v4-synthetic.xml"));
    m.entitySets.Notes!.capabilities.applySupported = true;
    const plan = planAggregate(
      { entitySet: "Notes", filter: { title: "a" }, groupBy: ["title"], aggregates: [] },
      m,
      STD_V4,
    );
    expect(url(plan)).toBe(
      "Notes?$apply=filter((title eq 'a' and IsActiveEntity eq true))/groupby((title))",
    );
    // The draft machinery is no field: a filter or a grouping naming it is refused.
    for (const spec of [
      { filter: { IsActiveEntity: false }, groupBy: ["title"] },
      { groupBy: ["IsActiveEntity"] },
    ]) {
      expect(() =>
        planAggregate({ entitySet: "Notes", aggregates: [], ...spec }, m, STD_V4),
      ).toThrow(expect.objectContaining({ code: "UNKNOWN_PROPERTY" }));
    }
  });

  it("aggregates over every matching row without a grouping", () => {
    expect(url(items({ groupBy: [], aggregates: [sum("ItemCount", "n")] }))).toBe(
      "LineItems?$apply=aggregate(ItemCount with sum as n)",
    );
  });

  it("writes min, max and average with the measure grouped by its currency", () => {
    const plan = items({
      groupBy: ["Currency"],
      aggregates: [
        { fn: "min", field: "Amount", alias: "low" },
        { fn: "max", field: "Amount", alias: "high" },
        { fn: "avg", field: "Amount", alias: "mean" },
      ],
    });
    expect(url(plan)).toBe(
      "LineItems?$apply=groupby((Currency),aggregate(Amount with min as low," +
        "Amount with max as high,Amount with average as mean))",
    );
  });

  it("filters the groups after the grouping, by grouped properties and aliases", () => {
    const plan = items({
      groupBy: ["Partner", "Currency"],
      aggregates: [sum("Amount", "Amount")],
      having: { Currency: "EUR", Amount: { $gt: 0 } },
    });
    expect(url(plan)).toBe(
      "LineItems?$apply=groupby((Partner,Currency),aggregate(Amount with sum as Aggregate1))" +
        "/filter((Currency eq 'EUR' and Aggregate1 gt 0))",
    );
  });

  it("sorts by an alias, pages and counts the groups", () => {
    const plan = items({
      filter: { CompanyCode: "1000" },
      groupBy: ["Partner", "Currency"],
      aggregates: [sum("Amount", "total")],
      orderBy: [{ path: "total", desc: true }],
      top: 3,
      count: true,
    });
    expect(url(plan)).toBe(
      "LineItems?$apply=filter(CompanyCode eq '1000')/groupby((Partner,Currency)," +
        "aggregate(Amount with sum as total))&$orderby=total desc&$top=3&$count=true",
    );
  });

  it("writes count(*) as $count and countDistinct as countdistinct on a service that has them", () => {
    const plan = sales({
      groupBy: ["Region"],
      aggregates: [
        { fn: "count", field: "*", alias: "count_star" },
        { fn: "countDistinct", field: "Product", alias: "products" },
        { fn: "avg", field: "Units", alias: "meanUnits" },
      ],
    });
    expect(url(plan)).toBe(
      "Sales?$apply=groupby((Region),aggregate($count as count_star," +
        "Product with countdistinct as products,Units with average as meanUnits))",
    );
  });

  it("groups by a member of a complex property by its path", () => {
    expect(url(sales({ groupBy: ["ShipTo.Country"], aggregates: [sum("Units", "units")] }))).toBe(
      "Sales?$apply=groupby((ShipTo/Country),aggregate(Units with sum as units))",
    );
  });

  it("sends no request when the filter or $having can never match", () => {
    const never = { $in: [] };
    expect(
      sales({ filter: { Region: never }, groupBy: [], aggregates: [sum("Units", "u")] }),
    ).toMatchObject({ empty: "rows" });
    const groups = sales({
      groupBy: ["Region"],
      aggregates: [sum("Units", "u")],
      having: { u: never },
    });
    expect(groups).toMatchObject({ empty: "groups" });
    expect(groups).not.toHaveProperty("request");
    // With $having, an ungrouped read over no row is no group, as SQL answers.
    expect(
      sales({
        filter: { Region: never },
        groupBy: [],
        aggregates: [sum("Units", "u")],
        having: { u: { $gt: 0 } },
      }),
    ).toMatchObject({ empty: "groups" });
  });
});

describe("planAggregate: what is refused before any request", () => {
  const refused = (run: () => unknown) => {
    const error = queryError(run);
    expect(error.code).toBe("UNSUPPORTED_AGGREGATE");
    return error.message;
  };

  it("refuses OData v2, analytical sets included", () => {
    expect(
      refused(() =>
        planAggregate(
          { entitySet: "Orders", groupBy: ["ShipCountry"], aggregates: [] },
          northwindV2(),
          SAP_V2,
        ),
      ),
    ).toMatch(/OData v2 has no \$apply.*sap:semantics="aggregate"/);
  });

  it("refuses a set the service declares no $apply for", () => {
    expect(
      refused(() =>
        planAggregate(
          { entitySet: "Products", groupBy: ["Name"], aggregates: [] },
          generic(),
          STD_V4,
        ),
      ),
    ).toMatch(/Products cannot be aggregated: the service declares no \$apply/);
  });

  it("refuses an amount aggregated without its currency, a quantity without its unit", () => {
    expect(
      refused(() => items({ groupBy: ["PostingDate"], aggregates: [sum("Amount", "total")] })),
    ).toMatch(/"Amount" holds amounts in the currency of "Currency": group by "Currency"/);
    expect(
      refused(() =>
        items({ groupBy: [], aggregates: [{ fn: "max", field: "Quantity", alias: "q" }] }),
      ),
    ).toMatch(/in the unit of "Unit"/);
  });

  it("refuses $count and countdistinct on an SAP service", () => {
    for (const fn of ["count", "countDistinct"]) {
      expect(
        refused(() =>
          items({
            groupBy: ["Status"],
            aggregates: [{ fn, field: fn === "count" ? "*" : "Partner", alias: "n" }],
          }),
        ),
      ).toMatch(/501 Not Implemented; use sum, avg, min, max/);
    }
  });

  describe("a search, where the service lists it", () => {
    const searched = (search: string, ctx = STD_V4) => {
      const m = structuredClone(generic());
      m.entitySets.Sales!.capabilities.applySearch = true;
      const spec = { entitySet: "Sales", filter: { Units: 1 }, groupBy: ["Region"], search };
      return planAggregate({ ...spec, aggregates: [] }, m, ctx);
    };
    const rest = "filter(Units eq 1)/groupby((Region))";

    it("goes first, its term written as $search writes it", () => {
      expect(url(searched("dark roast"))).toBe(`Sales?$apply=search("dark roast")/${rest}`);
      expect(url(searched('dark OR "light roast"', SAP_V4))).toBe(
        `Sales?$apply=search(dark OR "light roast")/${rest}`,
      );
      expect(url(searched('""'))).toBe(`Sales?$apply=${rest}`); // no word left to search for
    });

    it("never reaches the steps after it", () => {
      for (const ctx of [STD_V4, SAP_V4]) {
        for (const text of ["a)/groupby((Product))/search(b", "(a", 'a")']) {
          expect(queryError(() => searched(text, ctx))).toMatchObject({
            code: "INVALID_VALUE",
            path: "$search",
          });
        }
        // Open quotes, and a backslash that may escape one: a phrase.
        expect(url(searched('dark "roast', ctx))).toBe(`Sales?$apply=search("dark roast")/${rest}`);
        expect(url(searched('"dark\\" roast', ctx))).toBe(
          `Sales?$apply=search("dark roast")/${rest}`,
        );
      }
    });
  });

  it("refuses what $apply has no form for", () => {
    const only = (fn: string, field: string) =>
      refused(() => sales({ groupBy: ["Region"], aggregates: [{ fn, field, alias: "x" }] }));
    expect(only("count", "Units")).toMatch(/count\("Units"\) has no \$apply form/);
    expect(only("first", "Units")).toMatch(/"first" has no \$apply form/);
    expect(only("sum", "*")).toMatch(/"sum" needs a field/);
    expect(
      queryError(() =>
        sales({ groupBy: [], aggregates: [{ fn: "median", field: "Units", alias: "x" }] }),
      ),
    ).toMatchObject({ code: "INVALID_VALUE", path: "$select" });
    expect(refused(() => sales({ groupBy: ["Item.Name"], aggregates: [] }))).toMatch(
      /belongs to a related entity/,
    );
    expect(refused(() => sales({ groupBy: [], aggregates: [] }))).toMatch(/needs a property/);
    expect(refused(() => sales({ groupBy: ["Region"], aggregates: [], search: "north" }))).toMatch(
      /found by a text search/,
    );
  });

  it("refuses sum and avg of what is no number, as Atscript DB words it", () => {
    for (const [fn, field] of [
      ["sum", "Region"],
      ["avg", "SoldOn"],
    ] as const) {
      const error = queryError(() =>
        sales({ groupBy: ["Region"], aggregates: [{ fn, field, alias: "x" }] }),
      );
      expect(error).toMatchObject({
        code: "INVALID_VALUE",
        path: "$select",
        message: `Field "${field}" is not numeric — ${fn} needs a number, decimal or long field`,
      });
    }
  });

  it("refuses a $having or $sort key the groups do not carry, an unknown one as unknown", () => {
    const having = (filter: object) =>
      queryError(() =>
        sales({
          groupBy: ["Region", "ShipTo.City"],
          aggregates: [sum("Units", "u")],
          having: filter as never,
        }),
      );
    expect(having({ Product: "a" })).toMatchObject(outside("Product"));
    expect(having({ $and: [{ u: 1 }, { $not: { "ShipTo.Country": "NO" } }] })).toMatchObject(
      outside("ShipTo.Country"),
    );
    expect(having({ $or: [{ Region: "EU" }, { Units: { $gt: 1 } }] })).toMatchObject(
      outside("Units"),
    );
    expect(having({ Nope: 1 })).toMatchObject({ code: "UNKNOWN_PROPERTY", path: "Nope" });
    expect(having({ "ShipTo.Nope": 1 })).toMatchObject({
      code: "UNKNOWN_PROPERTY",
      path: "ShipTo.Nope",
    });
    const sorted = (path: string) =>
      queryError(() => sales({ groupBy: ["Region"], aggregates: [], orderBy: [{ path }] }));
    expect(sorted("Nope")).toMatchObject({ code: "UNKNOWN_PROPERTY", path: "Nope" });
  });

  it("refuses an alias used twice, and a sort by what the groups do not carry", () => {
    expect(
      queryError(() =>
        sales({ groupBy: ["Region"], aggregates: [sum("Units", "u"), sum("Revenue", "u")] }),
      ),
    ).toMatchObject({ code: "INVALID_VALUE", message: 'Duplicate alias "u"' });
    expect(
      queryError(() =>
        sales({ groupBy: ["Region"], aggregates: [], orderBy: [{ path: "Product" }] }),
      ),
    ).toMatchObject({
      code: "INVALID_VALUE",
      path: "Product",
      message: '$sort key "Product" must be an aggregate alias or a $groupBy field',
    });
  });
});

describe("readAggregateRow: the rows of the answer", () => {
  it("decodes the grouped properties by type and every column under its alias", () => {
    const plan = items({
      groupBy: ["PostingDate", "Currency"],
      aggregates: [sum("Amount", "Amount"), { fn: "max", field: "ItemCount", alias: "most" }],
    });
    // Under IEEE754Compatible, as the engine always asks: decimals and big numbers as strings.
    const row = readAggregateRow(
      {
        PostingDate: "2026-01-31",
        Currency: "EUR",
        Aggregate1: "1234.50",
        "Aggregate1@odata.type": "#Decimal",
        most: 7,
      },
      plan,
      rap(),
      SAP_V4,
    );
    expect(row).toEqual({ PostingDate: "2026-01-31", Currency: "EUR", Amount: "1234.50", most: 7 });
  });

  it("takes a decimal as a JSON number from a service that ignores IEEE754Compatible, a count as text", () => {
    const plan = sales({
      groupBy: ["ShipTo.Country", "Currency"],
      aggregates: [
        sum("Revenue", "revenue"),
        { fn: "count", field: "*", alias: "n" },
        { fn: "avg", field: "Units", alias: "mean" },
      ],
    });
    const wire = { ShipTo: { Country: "NL" }, Currency: "EUR", revenue: 503.5, n: "12", mean: 2.5 };
    expect(readAggregateRow(wire, plan, generic(), STD_V4)).toEqual({
      ShipTo: { Country: "NL" },
      Currency: "EUR",
      revenue: "503.5",
      n: 12,
      mean: 2.5,
    });
  });
});

/** An aggregate of the `Edm.Int64` property `Views` of the generic service's `Sales`. */
const views = (fn: string, alias: string) => ({ fn, field: "Views", alias });

describe("aggregates of an Edm.Int64, as Atscript DB answers those of a long", () => {
  const plan = sales({
    groupBy: ["Region"],
    aggregates: [
      views("sum", "total"),
      views("avg", "mean"),
      views("min", "low"),
      views("max", "high"),
      { fn: "countDistinct", field: "Views", alias: "kinds" },
    ],
  });

  it("answers sum, min and max as a long's text, avg as a decimal's, counts as numbers", () => {
    const wire = {
      Region: "North",
      total: "18446744073709551614",
      mean: "9223372036854775807.5",
      low: "-9223372036854775808",
      high: "9007199254740993",
      kinds: "2",
    };
    expect(readAggregateRow(wire, plan, generic(), STD_V4)).toEqual({
      Region: "North",
      // A sum beyond int64 is no Int64: kept as the service wrote it.
      total: "18446744073709551614",
      mean: "9223372036854775807.5",
      low: "-9223372036854775808",
      high: "9007199254740993",
      kinds: 2,
    });
    // From a service that ignores IEEE754Compatible: numbers, written out as text.
    const numbers = { Region: "North", total: 12, mean: 1.5e21, low: 1, high: 11, kinds: 2 };
    expect(readAggregateRow(numbers, plan, generic(), STD_V4)).toEqual({
      Region: "North",
      total: "12",
      mean: "1500000000000000000000",
      low: "1",
      high: "11",
      kinds: 2,
    });
  });

  it("writes a $having comparand of a long alias as an integer literal, exact beyond 2^53", () => {
    for (const comparand of ["9007199254740993", 9007199254740993n, " +09007199254740993 "]) {
      const having = sales({
        groupBy: ["Region"],
        aggregates: [views("sum", "total")],
        having: { total: { $gte: comparand } },
      });
      expect(url(having)).toBe(
        "Sales?$apply=groupby((Region),aggregate(Views with sum as total))" +
          "/filter(total ge 9007199254740993)",
      );
    }
    const mean = sales({
      groupBy: ["Region"],
      aggregates: [views("avg", "mean")],
      having: { mean: { $lt: "10.25" } },
    });
    expect(url(mean)).toContain("/filter(mean lt 10.25)");
    expect(
      queryError(() =>
        sales({
          groupBy: ["Region"],
          aggregates: [views("max", "high")],
          having: { high: "10.5" },
        }),
      ),
    ).toMatchObject({ code: "INVALID_VALUE" });
  });
});

describe("aggregateSpecFromUniquery", () => {
  it("reads the grouped query of db-client's aggregate()", () => {
    expect(
      aggregateSpecFromUniquery("Sales", {
        filter: { Region: "North" },
        controls: {
          $groupBy: ["Product"],
          $select: [
            "Product",
            { $fn: "sum", $field: "Units" },
            { $fn: "count", $field: "*" },
            { $fn: "max", $field: "Revenue", $as: "top" },
          ],
          $having: { sum_Units: { $gt: 1 } },
          $sort: { top: -1 },
          $skip: 5,
          $limit: 10,
        },
      } as never),
    ).toEqual({
      entitySet: "Sales",
      filter: { Region: "North" },
      groupBy: ["Product"],
      aggregates: [
        { fn: "sum", field: "Units", alias: "sum_Units" },
        { fn: "count", field: "*", alias: "count_star" },
        { fn: "max", field: "Revenue", alias: "top" },
      ],
      having: { sum_Units: { $gt: 1 } },
      orderBy: [{ path: "top", desc: true }],
      skip: 5,
      top: 10,
    });
  });

  it("refuses what has no $apply form, and a plain field that is not grouped", () => {
    const spec = (controls: object) =>
      queryError(() => aggregateSpecFromUniquery("Sales", { controls } as never));
    const of = (entry: object, more: object = {}) =>
      spec({ $groupBy: ["Region"], $select: [entry], ...more });
    const refused = (path: string, reason?: string) => ({
      code: "UNSUPPORTED_AGGREGATE",
      path,
      reason,
    });
    const double = { $op: "*", $args: ["Units", 2] };
    expect(of({ $fn: "sum", $field: "Units", $where: { Region: "N" }, $as: "n" })).toMatchObject(
      refused("$select", "condition"),
    );
    expect(of({ $fn: "countDistinct", $field: ["Units", "Region"], $as: "n" })).toMatchObject(
      refused("$select", "fieldList"),
    );
    expect(of({ $fn: "sum", $expr: double, $as: "n" })).toMatchObject(
      refused("$select", "expression"),
    );
    expect(of({ $expr: double, $as: "n" })).toMatchObject(refused("$select", "expression"));
    expect(spec({ $from: { $groupBy: ["Region"] }, $select: [] })).toMatchObject(
      refused("$from", "twoLevels"),
    );
    // A calendar bucket has no reason of its own.
    expect(of({ $bucket: "month", $field: "SoldOn", $as: "m" })).toMatchObject(refused("$select"));
    expect(spec({ $groupBy: ["Region"], $select: ["Product"] })).toMatchObject({
      code: "INVALID_VALUE",
      message: 'Plain field "Product" in $select must also appear in $groupBy',
    });
  });
});

describe("aggregateSpecFromUniquery: $rowOrder", () => {
  const first = { $fn: "first", $field: "Units", $as: "unit" };
  const specOf = (controls: object) =>
    aggregateSpecFromUniquery("Sales", {
      controls: { $groupBy: ["Region"], ...controls },
    } as never);

  it("goes with first and last alone, each refused without the other", () => {
    expect(queryError(() => specOf({ $select: [first] }))).toMatchObject({
      code: "INVALID_VALUE",
      path: "$rowOrder",
      message: "$rowOrder is required when first() or last() is used",
    });
    expect(queryError(() => specOf({ $rowOrder: { Units: 1 } }))).toMatchObject({
      code: "INVALID_VALUE",
      path: "$rowOrder",
      message: "$rowOrder orders rows for first()/last() only",
    });
  });

  it("leaves the refusal of the function to the planner", () => {
    const { entitySet: _, ...spec } = specOf({ $select: [first], $rowOrder: { Units: 1 } });
    expect(queryError(() => sales(spec))).toMatchObject({
      code: "UNSUPPORTED_AGGREGATE",
      path: "$select",
      reason: "function",
    });
  });
});

describe("ODataService.aggregate", () => {
  const ROOT =
    "https://sap.example.com/sap/opu/odata4/sap/z_demo_items_o4/srvd/sap/z_demo_items/0001";
  const serviceOf = (...replies: Response[]) => {
    const net = scriptedFetch(...replies);
    return { net, service: createODataService({ model: rap(), baseUrl: ROOT, fetch: net.fetch }) };
  };

  it("sends the request and answers the decoded groups and their number", async () => {
    const { net, service } = serviceOf(
      json({
        "@odata.count": 2,
        value: [
          { Currency: "EUR", Aggregate1: "10.00" },
          { Currency: "USD", Aggregate1: "-2.50" },
        ],
      }),
    );
    const result = await service.aggregate({
      entitySet: "LineItems",
      groupBy: ["Currency"],
      aggregates: [sum("Amount", "Amount")],
      count: true,
    });
    expect(result).toEqual({
      rows: [
        { Currency: "EUR", Amount: "10.00" },
        { Currency: "USD", Amount: "-2.50" },
      ],
      count: 2,
    });
    expect(decodeURIComponent(net.calls[0]!.url)).toBe(
      `${ROOT}/LineItems?$apply=groupby((Currency),aggregate(Amount with sum as Aggregate1))&$count=true`,
    );
    expect(net.calls[0]!.headers.accept).toContain("IEEE754Compatible=true");
  });

  it("answers an ungrouped read over no row with its empty row, and no group with none, without a call", async () => {
    const { net, service } = serviceOf();
    const never = { DocumentId: { $in: [] } };
    expect(
      await service.aggregate({
        entitySet: "LineItems",
        filter: never,
        groupBy: [],
        aggregates: [sum("ItemCount", "n")],
        count: true,
      }),
    ).toEqual({ rows: [{ n: null }], count: 1 });
    expect(
      await service.aggregate({
        entitySet: "LineItems",
        filter: never,
        groupBy: [],
        aggregates: [sum("ItemCount", "n")],
        having: { n: { $gt: 0 } },
        count: true,
      }),
    ).toEqual({ rows: [], count: 0 });
    expect(
      await service.aggregate({
        entitySet: "LineItems",
        filter: never,
        groupBy: ["Status"],
        aggregates: [],
      }),
    ).toEqual({ rows: [] });
    expect(net.calls).toEqual([]);
  });

  it("fails a count of groups the service does not report", async () => {
    const { service } = serviceOf(json({ value: [] }));
    const error = await service
      .aggregate({
        entitySet: "LineItems",
        groupBy: ["Status"],
        aggregates: [],
        count: true,
        top: 0,
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ODataQueryError);
    expect(error).toMatchObject({ code: "NOT_COUNTABLE" });
  });
});
