import { DbError } from "@atscript/db";
import { describe, expect, it } from "vite-plus/test";

import { ODataNotSupportedError } from "../index";
import { HOST, NORTHWIND, RAP, rejection, roasteryModel, stack, v4, type Stack } from "./helpers";

/** A grouped query as the table API takes it; the generated row types are not known to these tests. */
const agg = (filter: object, controls: object) => ({ filter, controls }) as never;

/** The RAP-shaped synthetic service: `$apply` on the container, measures by `CustomAggregate`. */
const items = (...script: Response[]): Stack & { aggregate: (q: never) => Promise<unknown> } => {
  const s = stack("apply-rap-v4-synthetic.xml", RAP, script);
  const table = s.table("LineItemsType");
  return { ...s, aggregate: (q) => table.aggregate(q) };
};

const FEATURES_SALES = `https://sap.example.com/sales`;

/**
 * The generic service: Revenue is an Edm.Decimal (an amount in Currency), Units an Edm.Int32,
 * Views an Edm.Int64.
 */
const sales = (...script: Response[]) => {
  const s = stack("apply-v4-synthetic.xml", FEATURES_SALES, script);
  return { ...s, aggregate: (q: never) => s.table("Sale").aggregate(q) };
};

describe("aggregate through the table layer", () => {
  it("declares the functions of the set's $apply", () => {
    const { table } = items();
    expect([...table("LineItemsType").aggregateFns()]).toEqual(["sum", "avg", "min", "max"]);
    const generic = stack("apply-v4-synthetic.xml", FEATURES_SALES, []);
    expect([...generic.table("Sale").aggregateFns()]).toEqual([
      "sum",
      "count",
      "countDistinct",
      "avg",
      "min",
      "max",
    ]);
    expect(generic.table("Product").aggregateFns().size).toBe(0);
    expect(generic.table("Sale").supportsAggregateSearch()).toBe(false);
    expect(generic.table("Product").supportsAggregateSearch()).toBe(true);
  });

  it("sends the filter, the grouping and the sum as one $apply and answers the groups", async () => {
    const { net, aggregate } = items(
      v4([
        { CompanyCode: "1000", Currency: "EUR", total: "1500.25" },
        { CompanyCode: "1000", Currency: "USD", total: "-20.00" },
      ]),
    );

    const rows = await aggregate(
      agg(
        { CompanyCode: "1000" },
        {
          $groupBy: ["CompanyCode", "Currency"],
          $select: ["CompanyCode", "Currency", { $fn: "sum", $field: "Amount", $as: "total" }],
          $sort: { total: -1 },
          $limit: 10,
        },
      ),
    );

    expect(net.urls()).toEqual([
      "LineItems?$apply=filter(CompanyCode eq '1000')/groupby((CompanyCode,Currency)," +
        "aggregate(Amount with sum as total))&$orderby=total desc&$top=10",
    ]);
    expect(rows).toEqual([
      { CompanyCode: "1000", Currency: "EUR", total: "1500.25" },
      { CompanyCode: "1000", Currency: "USD", total: "-20.00" },
    ]);
  });

  it("names a column apart from the property it aggregates and answers it under its alias", async () => {
    const { net, aggregate } = items(v4([{ Currency: "EUR", Aggregate1: "10.00", n: 3 }]));

    const rows = await aggregate(
      agg(
        {},
        {
          $groupBy: ["Currency"],
          $select: [
            "Currency",
            { $fn: "sum", $field: "Amount", $as: "Amount" },
            { $fn: "sum", $field: "ItemCount", $as: "n" },
          ],
        },
      ),
    );

    // RAP refuses an alias that is the name of a property ("already used").
    expect(net.urls()).toEqual([
      "LineItems?$apply=groupby((Currency),aggregate(Amount with sum as Aggregate1," +
        "ItemCount with sum as n))",
    ]);
    expect(rows).toEqual([{ Currency: "EUR", Amount: "10.00", n: 3 }]);
  });

  it("serves atscript-ui's distinct values: a grouping without aggregates, sorted and paged", async () => {
    const { net, aggregate } = items(v4([{ Partner: "P2" }, { Partner: "P3" }]));

    const rows = await aggregate(
      agg(
        { Partner: { $regex: "/^P/i" } },
        {
          $groupBy: ["Partner"],
          $select: ["Partner"],
          $sort: { Partner: 1 },
          $limit: 51,
          $skip: 1,
        },
      ),
    );

    expect(net.urls()).toEqual([
      "LineItems?$apply=filter(startswith(Partner,'P'))/groupby((Partner))" +
        "&$orderby=Partner asc&$skip=1&$top=51",
    ]);
    expect(rows).toEqual([{ Partner: "P2" }, { Partner: "P3" }]);
  });

  it("filters the groups with $having and counts them with $count", async () => {
    const { net, aggregate } = items(v4([], { "@odata.count": 4 }));

    const count = await aggregate(
      agg(
        {},
        {
          $groupBy: ["Partner", "Currency"],
          $select: ["Partner", "Currency", { $fn: "sum", $field: "Amount", $as: "total" }],
          $having: { Currency: "EUR", total: { $gt: 0 } },
          $count: true,
        },
      ),
    );

    expect(net.urls()).toEqual([
      "LineItems?$apply=groupby((Partner,Currency),aggregate(Amount with sum as total))" +
        "/filter((total gt 0 and Currency eq 'EUR'))&$top=0&$count=true",
    ]);
    expect(count).toEqual([{ count: 4 }]);
  });

  it("answers an ungrouped aggregate as one row", async () => {
    const { net, aggregate } = items(v4([{ low: 1, high: 9 }]));

    const rows = await aggregate(
      agg(
        { Status: "open" },
        {
          $groupBy: [],
          $select: [
            { $fn: "min", $field: "ItemCount", $as: "low" },
            { $fn: "max", $field: "ItemCount", $as: "high" },
          ],
        },
      ),
    );

    expect(net.urls()).toEqual([
      "LineItems?$apply=filter(Status eq 'open')/aggregate(ItemCount with min as low," +
        "ItemCount with max as high)",
    ]);
    expect(rows).toEqual([{ low: 1, high: 9 }]);
  });
});

describe("decimal aggregates, as atscript-db answers them", () => {
  const decimalColumns = {
    $groupBy: ["Currency"],
    $select: [
      "Currency",
      { $fn: "sum", $field: "Revenue", $as: "total" },
      { $fn: "avg", $field: "Revenue", $as: "mean" },
      { $fn: "min", $field: "Revenue", $as: "low" },
      { $fn: "max", $field: "Revenue", $as: "high" },
      { $fn: "avg", $field: "Units", $as: "units" },
    ],
  };

  it("answers sum, avg, min and max of a decimal as strings, as plain reads answer decimals", async () => {
    const { net, aggregate } = sales(
      v4([{ Currency: "EUR", total: "0.30", mean: "0.15", low: "0.10", high: "0.20", units: 2.5 }]),
    );

    const rows = await aggregate(agg({}, decimalColumns));

    // Asked as every read is: Int64 and Decimal as strings, which keep their digits.
    expect(net.calls[0]!.headers.accept).toBe("application/json;IEEE754Compatible=true");
    expect(rows).toEqual([
      { Currency: "EUR", total: "0.30", mean: "0.15", low: "0.10", high: "0.20", units: 2.5 },
    ]);
  });

  it("answers a decimal the service sends as a JSON number as a string too", async () => {
    // A service that ignores IEEE754Compatible: the decimal comes as a number.
    const { aggregate } = sales(
      v4([
        { Currency: "EUR", total: 1500.25, mean: 750.125, low: 0.00000005, high: 1e21, units: 3 },
      ]),
    );

    expect(await aggregate(agg({}, decimalColumns))).toEqual([
      {
        Currency: "EUR",
        total: "1500.25",
        mean: "750.125",
        low: "0.00000005",
        high: "1000000000000000000000",
        units: 3,
      },
    ]);
  });

  it("writes a $having comparand of a decimal alias as a decimal literal, a numeric string included", async () => {
    const { net, aggregate } = sales(v4([]), v4([]));

    for (const comparand of ["1000.5", 1000.5]) {
      await aggregate(
        agg(
          {},
          {
            $groupBy: ["Currency"],
            $select: ["Currency", { $fn: "sum", $field: "Revenue", $as: "total" }],
            $having: { total: { $gte: comparand } },
          },
        ),
      );
    }

    const apply =
      "Sales?$apply=groupby((Currency),aggregate(Revenue with sum as total))" +
      "/filter(total ge 1000.5)";
    expect(net.urls()).toEqual([apply, apply]);
  });
});

describe("long aggregates, as atscript-db answers them", () => {
  const longColumns = {
    $groupBy: ["Region"],
    $select: [
      "Region",
      { $fn: "sum", $field: "Views", $as: "total" },
      { $fn: "avg", $field: "Views", $as: "mean" },
      { $fn: "min", $field: "Views", $as: "low" },
      { $fn: "max", $field: "Views", $as: "high" },
      { $fn: "count", $field: "*", $as: "n" },
    ],
  };

  it("answers sum, min and max of a long as its text, avg as a decimal's, a count as a number", async () => {
    const { aggregate } = sales(
      v4([
        {
          Region: "North",
          total: "18014398509481986",
          mean: "9007199254740993",
          low: "9007199254740993",
          high: "9007199254740993",
          n: "2",
        },
        // A service that ignores IEEE754Compatible: numbers.
        { Region: "South", total: 12, mean: 1.5, low: 1, high: 11, n: 4 },
      ]),
    );

    expect(await aggregate(agg({}, longColumns))).toEqual([
      {
        Region: "North",
        total: "18014398509481986",
        mean: "9007199254740993",
        low: "9007199254740993",
        high: "9007199254740993",
        n: 2,
      },
      { Region: "South", total: "12", mean: "1.5", low: "1", high: "11", n: 4 },
    ]);
  });

  it("writes a $having comparand of a long alias as an exact integer literal", async () => {
    const { net, aggregate } = sales(v4([]), v4([]));

    for (const comparand of ["9007199254740993", 9007199254740993n]) {
      await aggregate(
        agg(
          {},
          {
            $groupBy: ["Region"],
            $select: ["Region", { $fn: "max", $field: "Views", $as: "high" }],
            $having: { high: { $gte: comparand } },
          },
        ),
      );
    }

    const apply =
      "Sales?$apply=groupby((Region),aggregate(Views with max as high))" +
      "/filter(high ge 9007199254740993)";
    expect(net.urls()).toEqual([apply, apply]);
  });
});

describe("aggregate refusals, before any request", () => {
  it("leaves the functions the set does not offer to the table layer's AGG_FN_NOT_SUPPORTED", async () => {
    const { net, aggregate } = items();
    const error = await rejection(() =>
      aggregate(
        agg({}, { $groupBy: ["Status"], $select: ["Status", { $fn: "count", $field: "*" }] }),
      ),
    );
    expect(error).toMatchObject({ code: "AGG_FN_NOT_SUPPORTED" });
    expect(net.calls).toHaveLength(0);
  });

  it("leaves an amount grouped without its currency to the table layer's own rule", async () => {
    const { net, aggregate } = items();
    const error = await rejection(() =>
      aggregate(
        agg(
          {},
          {
            $groupBy: ["PostingDate"],
            $select: ["PostingDate", { $fn: "sum", $field: "Amount", $as: "total" }],
          },
        ),
      ),
    );
    expect(error).toMatchObject({ code: "INVALID_QUERY" });
    expect(String((error as Error).message)).toMatch(/requires "Currency" in \$groupBy/);
    expect(net.calls).toHaveLength(0);
  });

  it("refuses what the engine cannot aggregate as NOT_SUPPORTED, the entry at the field", async () => {
    const { net, aggregate } = sales();
    const error = await rejection(() =>
      aggregate(
        agg(
          {},
          {
            $groupBy: ["Region"],
            $select: ["Region", { $fn: "count", $field: "Units", $as: "n" }],
          },
        ),
      ),
    );
    expect(error).toBeInstanceOf(ODataNotSupportedError);
    expect(error).toMatchObject({ code: "NOT_SUPPORTED", operation: "aggregate" });
    const message = String((error as Error).message);
    expect(message).toMatch(/count\("Units"\) has no \$apply form/);
    expect((error as ODataNotSupportedError).errors).toEqual([
      { path: "Units", message, code: "NOT_SUPPORTED" },
    ]);
    expect(net.calls).toHaveLength(0);
  });

  it("refuses a set the service declares no $apply for", async () => {
    const generic = stack("apply-v4-synthetic.xml", FEATURES_SALES, []);
    const error = await rejection(() =>
      generic.table("Product").aggregate(agg({}, { $groupBy: ["Name"], $select: ["Name"] })),
    );
    expect(error).toBeInstanceOf(ODataNotSupportedError);
    expect(String((error as Error).message)).toMatch(/declares no \$apply/);
    expect(generic.net.calls).toHaveLength(0);
  });
});

describe("a filter by a related row", () => {
  /** The demo service of the type tests: OrderItem → order (to-one), Order → items (to-many). */
  const roastery = (...script: Response[]) => stack(roasteryModel(), `${HOST}/roastery`, script);

  it("goes into the $apply filter as a navigation path on a to-one navigation", async () => {
    const { net, table } = roastery(v4([{ coffee_ID: 1, kg: 12 }]));
    const rows = await table("OrderItem").aggregate(
      agg(
        { order: { $some: { status_code: { $ne: "X" } } } },
        {
          $groupBy: ["coffee_ID"],
          $select: ["coffee_ID", { $fn: "sum", $field: "quantityKg", $as: "kg" }],
        },
      ),
    );
    expect(net.urls()).toEqual([
      "OrderItems?$apply=filter((order ne null and order/status_code ne 'X'))/groupby((coffee_ID)," +
        "aggregate(quantityKg with sum as kg))",
    ]);
    expect(rows).toEqual([{ coffee_ID: 1, kg: 12 }]);
  });

  it("filters reads and counts the same way, $none as its negation", async () => {
    const { net, table } = roastery(v4([]), new Response("3"));
    const items = table("OrderItem");
    await items.findMany({
      filter: { $and: [{ quantityKg: { $gt: 5 } }, { order: { $none: { status_code: "X" } } }] },
      controls: { $limit: 10 },
    } as never);
    await items.count({ filter: { order: { $some: { cafe_ID: 7 } } } } as never);
    expect(net.urls().map(decodeURIComponent)).toEqual([
      "OrderItems?$top=10&$filter=(quantityKg gt 5 and not (order ne null and order/status_code eq 'X'))",
      "OrderItems/$count?$filter=(order ne null and order/cafe_ID eq 7)",
    ]);
  });

  it("takes a predicate under $not, as $none", async () => {
    const { net, table } = roastery(v4([]), v4([]));
    const items = table("OrderItem");
    await items.findMany({ filter: { $not: { order: { $some: { status_code: "X" } } } } } as never);
    await items.findMany({ filter: { order: { $none: { status_code: "X" } } } } as never);
    const [negated, none] = net.urls().map(decodeURIComponent);
    expect(negated).toContain("$filter=not (order ne null and order/status_code eq 'X')");
    expect(negated).toBe(none);
  });

  it("refuses one on OData v2 before any request", async () => {
    const { net, table } = stack("northwind-v2.xml", NORTHWIND, []);
    const error = await rejection(() =>
      table("Order").findMany({ filter: { Customer: { $some: { City: "Reims" } } } } as never),
    );
    expect(error).toMatchObject({
      code: "REL_FILTER_NOT_SUPPORTED",
      errors: [{ path: "Customer", message: expect.stringMatching(/OData v2/) }],
    });
    expect(net.calls).toHaveLength(0);
  });

  it("refuses a to-many navigation before any request", async () => {
    const { net, table } = roastery();
    for (const run of [
      () => table("Order").findMany({ filter: { items: { $some: { quantityKg: 5 } } } } as never),
      () =>
        table("Order").aggregate(
          agg(
            { items: { $none: { quantityKg: 5 } } },
            { $groupBy: ["status_code"], $select: ["status_code"] },
          ),
        ),
    ]) {
      const error = await rejection(run);
      expect(error).toBeInstanceOf(DbError);
      expect(error).toMatchObject({
        code: "REL_FILTER_NOT_SUPPORTED",
        errors: [{ path: "items" }],
      });
      expect(String((error as DbError).errors[0]!.message)).toMatch(/to-many navigation/);
    }
    expect(net.calls).toHaveLength(0);
  });
});
