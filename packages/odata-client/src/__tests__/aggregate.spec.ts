import { ClientError } from "@atscript/db-client";
import { isPickerDeclined } from "@atscript/ui";
import { describe, expect, it } from "vite-plus/test";

import {
  AGGREGATE_REFUSALS,
  listsSearch,
  REFUSALS,
  SEARCHED,
} from "../../../odata/src/__tests__/refusals";
import { ODataClient } from "../index";
import {
  distinctPager,
  fixture,
  json,
  model,
  northwindV2,
  rejection,
  v4Rows,
  type Fixture,
  type Reply,
} from "./helpers";

const RAP_ROOT = "/sap/opu/odata4/sap/z_demo_items_o4/srvd/sap/z_demo_items/0001";
const SALES_ROOT = "/odata/v4/sales";

const clientOf = (f: Fixture, entitySet: string, type: string) =>
  new ODataClient({ service: f.service, entitySet, type: f.types[type]! });

/** The RAP-shaped synthetic service: `$apply` on the container, measures by `CustomAggregate`. */
const lineItems = (script: Reply[] = []) => {
  const f = fixture(model("apply-rap-v4-synthetic.xml"), RAP_ROOT, script);
  return { ...f, client: clientOf(f, "LineItems", "LineItemsType") };
};

/**
 * The generic service: Revenue is an Edm.Decimal (an amount in Currency), Units an Edm.Int32,
 * Views an Edm.Int64.
 */
const sales = (script: Reply[] = []) => {
  const f = fixture(model("apply-v4-synthetic.xml"), SALES_ROOT, script);
  return { ...f, client: clientOf(f, "Sales", "Sale") };
};

const decoded = (f: Fixture, root = RAP_ROOT) =>
  f.net.urls().map((url) => url.replace(`${root}/`, ""));

describe("aggregate", () => {
  it("refuses a sort direction that is neither 1 nor -1 with 400, before any request", async () => {
    const f = sales();
    const controls = { $groupBy: ["Region"], $select: ["Region"], $sort: { Region: "desc" } };

    const error = (await rejection(() => f.client.aggregate({ controls } as never))) as ClientError;

    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(400);
    expect(error.body).toMatchObject({ code: "INVALID_QUERY", errors: [{ path: "$sort" }] });
    expect(f.net.calls).toEqual([]);
  });

  it("sends one $apply and answers the groups, decimals as strings", async () => {
    const f = lineItems([
      v4Rows([
        {
          CompanyCode: "1000",
          Currency: "EUR",
          Aggregate1: "1500.25",
          "Aggregate1@odata.type": "#Decimal",
        },
      ]),
    ]);

    const rows = await f.client.aggregate({
      filter: { CompanyCode: "1000" },
      controls: {
        $groupBy: ["CompanyCode", "Currency"],
        $select: ["CompanyCode", "Currency", { $fn: "sum", $field: "Amount", $as: "Amount" }],
        $sort: { Amount: -1 },
        $limit: 5,
      },
    } as never);

    expect(decoded(f)).toEqual([
      "LineItems?$apply=filter(CompanyCode eq '1000')/groupby((CompanyCode,Currency)," +
        "aggregate(Amount with sum as Aggregate1))&$orderby=Aggregate1 desc&$top=5",
    ]);
    expect(rows).toEqual([{ CompanyCode: "1000", Currency: "EUR", Amount: "1500.25" }]);
  });

  describe("decimals, as a Moost server answers them", () => {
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

    it("answers sum, avg, min and max of a decimal as strings, as reads answer decimals", async () => {
      const f = sales([
        v4Rows([
          { Currency: "EUR", total: "0.30", mean: "0.15", low: "0.10", high: "0.20", units: 2.5 },
        ]),
      ]);

      const rows = await f.client.aggregate({ controls: decimalColumns } as never);

      // Asked as every read is: Int64 and Decimal as strings, which keep their digits.
      expect(f.net.calls[0]!.headers.accept).toBe("application/json;IEEE754Compatible=true");
      expect(rows).toEqual([
        { Currency: "EUR", total: "0.30", mean: "0.15", low: "0.10", high: "0.20", units: 2.5 },
      ]);
    });

    it("answers a decimal the service sends as a JSON number as a string too", async () => {
      // A service that ignores IEEE754Compatible: the decimal comes as a number.
      const f = sales([
        v4Rows([
          { Currency: "EUR", total: 1500.25, mean: 750.125, low: 0.00000005, high: 1e21, units: 3 },
        ]),
      ]);

      expect(await f.client.aggregate({ controls: decimalColumns } as never)).toEqual([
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
      const f = sales([v4Rows([]), v4Rows([])]);

      for (const comparand of ["1000.5", 1000.5]) {
        await f.client.aggregate({
          controls: {
            $groupBy: ["Currency"],
            $select: ["Currency", { $fn: "sum", $field: "Revenue", $as: "total" }],
            $having: { total: { $gte: comparand } },
          },
        } as never);
      }

      const apply =
        "Sales?$apply=groupby((Currency),aggregate(Revenue with sum as total))" +
        "/filter(total ge 1000.5)";
      expect(decoded(f, SALES_ROOT)).toEqual([apply, apply]);
    });
  });

  describe("longs, as a Moost server answers them", () => {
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
      const f = sales([
        v4Rows([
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
      ]);

      expect(await f.client.aggregate({ controls: longColumns } as never)).toEqual([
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
      const f = sales([v4Rows([]), v4Rows([])]);

      for (const comparand of ["9007199254740993", 9007199254740993n]) {
        await f.client.aggregate({
          controls: {
            $groupBy: ["Region"],
            $select: ["Region", { $fn: "max", $field: "Views", $as: "high" }],
            $having: { high: { $gte: comparand } },
          },
        } as never);
      }

      const apply =
        "Sales?$apply=groupby((Region),aggregate(Views with max as high))" +
        "/filter(high ge 9007199254740993)";
      expect(decoded(f, SALES_ROOT)).toEqual([apply, apply]);
    });
  });

  it("counts the groups as moost-db answers $count: [{ count }]", async () => {
    const f = lineItems([json({ "@odata.count": 7, value: [] })]);

    const answer = await f.client.aggregate({
      controls: { $groupBy: ["Status"], $select: ["Status"], $count: true, $skip: 20 },
    } as never);

    expect(decoded(f)).toEqual(["LineItems?$apply=groupby((Status))&$top=0&$count=true"]);
    expect(answer).toEqual([{ count: 7 }]);
  });

  it("answers a grouped read without $select with its group keys only", async () => {
    const f = lineItems([
      v4Rows([
        { CompanyCode: "1000", Currency: "EUR" },
        { CompanyCode: "2000", Currency: "USD" },
      ]),
    ]);

    const rows = await f.client.aggregate({ controls: { $groupBy: ["Currency"] } } as never);

    expect(decoded(f)).toEqual(["LineItems?$apply=groupby((Currency))"]);
    expect(rows).toEqual([{ Currency: "EUR" }, { Currency: "USD" }]);
  });

  it("takes an empty $select for the group keys, and refuses one that excludes", async () => {
    const f = lineItems([v4Rows([{ Currency: "EUR" }])]);
    const read = ($select: unknown) =>
      f.client.aggregate({ controls: { $groupBy: ["Currency"], $select } } as never);

    expect(await read([])).toEqual([{ Currency: "EUR" }]);
    expect(decoded(f)).toEqual(["LineItems?$apply=groupby((Currency))"]);

    const error = (await rejection(() => read({ Currency: 0 }))) as ClientError;
    expect(error.body).toMatchObject({ code: "INVALID_QUERY", errors: [{ path: "$select" }] });
    expect(f.net.urls()).toHaveLength(1);
  });

  it("serves atscript-ui's distinct-values picker", async () => {
    const f = lineItems([v4Rows([{ Partner: "P1" }, { Partner: "P2" }])]);

    const page = await distinctPager(f.client, "Partner", true)("p", 1, 50);

    expect(decoded(f)).toEqual([
      "LineItems?$apply=filter(startswith(Partner,'p'))/groupby((Partner))" +
        "&$orderby=Partner asc&$top=51",
    ]);
    expect(page.data.map((row) => row.__value)).toEqual(["P1", "P2"]);
    expect(page.count).toBe(2);
  });

  it("advertises the set's functions, grouping and groupable fields in the metadata", async () => {
    const meta = await lineItems().client.meta();
    expect(meta.aggregateFns).toEqual(["sum", "avg", "min", "max"]);
    expect(meta.crud.query).toContain("groupBy");
    // What atscript-ui's distinct-values picker (`@ui.valueHelp.distinct`) needs of a field.
    expect(meta.fields.Partner).toMatchObject({ filterable: true, groupable: true });

    const generic = fixture(model("apply-v4-synthetic.xml"), SALES_ROOT);
    const products = await clientOf(generic, "Products", "Product").meta();
    expect(products.aggregateFns).toEqual([]);
    expect(products.crud.query).not.toContain("groupBy");
    expect(products.fields.Name).not.toHaveProperty("groupable");
    expect((await clientOf(generic, "Sales", "Sale").meta()).aggregateFns).toEqual([
      "sum",
      "count",
      "countDistinct",
      "avg",
      "min",
      "max",
    ]);
  });

  it("refuses what the set cannot aggregate with a 400 NOT_SUPPORTED and makes no call", async () => {
    const f = sales();
    const error = (await rejection(() =>
      f.client.aggregate({
        controls: {
          $groupBy: ["Region"],
          $select: ["Region", { $fn: "count", $field: "Units", $as: "n" }],
        },
      } as never),
    )) as ClientError;

    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(400);
    expect(error.body.code).toBe("NOT_SUPPORTED");
    expect(error.message).toMatch(/count\("Units"\) has no \$apply form/);
    expect(error.body.errors).toEqual([
      { path: "Units", message: error.message, code: "NOT_SUPPORTED" },
    ]);
    expect(f.net.calls).toEqual([]);
  });

  it.each(Object.entries(REFUSALS))("refuses %s as a Moost server does", async (_name, refusal) => {
    const f = sales();
    const { read, query, path, message } = refusal;
    const error = (await rejection(() =>
      read === "query" ? f.client.query(query as never) : f.client.aggregate(query as never),
    )) as ClientError;
    expect(error.status).toBe(400);
    expect(error.body).toMatchObject({ statusCode: 400, code: "INVALID_QUERY", message });
    expect(error.body.errors).toMatchObject([{ path, message }]);
    expect(f.net.calls).toEqual([]);
  });

  it.each(Object.entries(AGGREGATE_REFUSALS))(
    "refuses %s with the code of a Moost server",
    async (_name, { controls, code, path }) => {
      const f = sales();
      const error = (await rejection(() =>
        f.client.aggregate({ controls } as never),
      )) as ClientError;
      expect(error).toBeInstanceOf(ClientError);
      expect(error.body).toMatchObject({ statusCode: 400, code });
      expect(error.body.errors!.map((entry) => entry.path)).toEqual([path]);
      expect(f.net.calls).toEqual([]);
    },
  );

  it("sends a search in the $apply where the service lists it, and /meta says where not", async () => {
    const f = fixture(listsSearch(model("apply-v4-synthetic.xml")), SALES_ROOT, [
      v4Rows([{ Region: "N", most: 3 }]),
    ]);
    const client = clientOf(f, "Sales", "Sale");
    expect(await client.aggregate({ controls: SEARCHED.controls } as never)).toHaveLength(1);
    expect(decoded(f, SALES_ROOT)).toEqual([SEARCHED.request]);

    expect(await client.meta()).not.toHaveProperty("aggregateSearch");
    expect((await sales().client.meta()).aggregateSearch).toBe(false);
    // Searchable, but without totals: there is nothing to combine.
    const products = await clientOf(sales(), "Products", "Product").meta();
    expect(products).toMatchObject({ searchable: true, aggregateFns: [] });
    expect(products).not.toHaveProperty("aggregateSearch");
  });

  it("refuses an aggregate of a set without $apply as a Moost server does", async () => {
    const f = northwindV2();
    const customers = clientOf(f, "Customers", "Customer");
    const error = (await rejection(() =>
      customers.aggregate({
        controls: { $groupBy: ["Country"], $select: ["Country", { $fn: "count", $field: "*" }] },
      } as never),
    )) as ClientError;
    expect(error.body).toMatchObject({ statusCode: 400, code: "AGG_FN_NOT_SUPPORTED" });
    expect(error.body.errors).toMatchObject([{ path: "$select" }]);
    expect(f.net.calls).toEqual([]);
  });

  it("refuses a pattern on a number in the filter of a read", async () => {
    const f = sales();
    const filter = { Units: { $regex: "/^1/" } };
    const error = (await rejection(() => f.client.query({ filter } as never))) as ClientError;
    const message = '"Units": OData cannot match a text pattern against a number';
    expect(error.status).toBe(400);
    expect(error.body).toMatchObject({
      code: "INVALID_QUERY",
      errors: [{ path: "Units", message }],
    });
    expect(f.net.calls).toEqual([]);
  });

  it("refuses OData v2, and atscript-ui's picker declines", async () => {
    const f = northwindV2();
    const customers = clientOf(f, "Customers", "Customer");
    const error = (await rejection(() =>
      customers.aggregate({ controls: { $groupBy: ["Country"], $select: ["Country"] } } as never),
    )) as ClientError;

    expect(error.status).toBe(400);
    expect(error.body).toMatchObject({ statusCode: 400, code: "NOT_SUPPORTED" });
    expect(error.message).toMatch(/^Customers cannot be aggregated: OData v2 has no \$apply/);
    const picker = distinctPager(customers, "Country");
    expect(isPickerDeclined(await rejection(() => picker("", 1, 50)))).toBe(true);
    expect(f.net.calls).toEqual([]);
  });
});
