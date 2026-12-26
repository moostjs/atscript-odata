// Type tests of a Moost server's calls: the tables of `space.getTable(T)` and the space's typed
// operation calls, over the types an application's build generates (the roastery fixture of
// odata-client). Each mistake carries `@ts-expect-error`, so a regression in this package or an
// upstream type (atscript-db, uniqu) fails the gate: an unused one fails the typecheck.
import type { AtscriptDbView, DbSpace, DecimalText } from "@atscript/db";
import type { ODataCallAnswer } from "@atscript/odata";
import type { Validator } from "@atscript/typescript/utils";
import { describe, expectTypeOf, it } from "vite-plus/test";

import type { CoffeeRow } from "../../../odata-client/src/__tests__/fixtures/roastery/coffee-row.as";
import * as metrics from "../../../odata-client/src/__tests__/fixtures/roastery/metrics.as";
import * as roastery from "../../../odata-client/src/__tests__/fixtures/roastery/roastery.as";
import { ops } from "../../../odata-client/src/__tests__/fixtures/roastery/roastery.model.gen";
import type { ODataAdapter, ODataLiveSpaceOptions, ODataSpace } from "../index";

declare const space: ODataSpace;
declare const adapter: ODataAdapter;
const Orders = space.getTable(roastery.Order);
const Coffees = space.getTable(roastery.Coffee);
const Cafes = space.getTable(roastery.Cafe);

/** What the compiler writes for a view whose rows have the owner `origin_code`. */
declare class OwnedRow extends CoffeeRow {
  static __owner: "origin_code";
  static validator: () => Validator<typeof OwnedRow>;
}

describe("an OData space where a DbSpace is asked for", () => {
  it("is one, whatever overloads getView has there", () => {
    expectTypeOf<ODataSpace>().toExtend<DbSpace>();
    expectTypeOf<ODataSpace["getView"]>().toEqualTypeOf<DbSpace["getView"]>();
  });

  it("gives a view its rows, and one with an owner only after of()", async () => {
    const view = space.getView({} as typeof CoffeeRow);
    expectTypeOf(view).toEqualTypeOf<AtscriptDbView<typeof CoffeeRow>>();
    const [row] = await view.findMany({ filter: { name: "Yirgacheffe" }, controls: {} });
    expectTypeOf(row!.soldKg).toEqualTypeOf<number | undefined>();

    const owned = space.getView({} as typeof OwnedRow);
    // @ts-expect-error nobody said whose rows
    void owned.findMany({ filter: {}, controls: {} });
    void owned.of("ET").findMany({ filter: { name: "Yirgacheffe" }, controls: {} });
    // @ts-expect-error the owner is a text
    void owned.of(5);
  });
});

describe("the headers of a live space", () => {
  it("are static, or given by a function that sees no request: they choose the call's session", () => {
    const fixed: ODataLiveSpaceOptions = { baseUrl: "/", headers: { "X-Api-Key": "k" } };
    const perCall: ODataLiveSpaceOptions = {
      baseUrl: "/",
      headers: async () => ({ Authorization: "Bearer t" }),
    };
    const perRequest: ODataLiveSpaceOptions = {
      baseUrl: "/",
      // @ts-expect-error the function is called per operation, without a request
      headers: (request: { path: string }) => ({ "X-Path": request.path }),
    };
    void [fixed, perCall, perRequest];
  });
});

describe("a Moost server's calls, typed by the generated types", () => {
  it("compiles the correct calls", async () => {
    const rows = await Orders.findMany({
      filter: { status_code: { $ne: "X" }, orderMonth: { $gte: "2026-06" } },
      controls: { $select: ["ID", "status_code"], $sort: { orderDate: -1 } },
    });
    expectTypeOf(rows[0]!.ID).toEqualTypeOf<number>();
    await Orders.aggregate({
      controls: {
        $groupBy: ["status_code", "statusName"],
        $select: ["status_code", "statusName", { $fn: "count", $field: "*", $as: "orders" }],
      },
    });
    await Orders.findMany({ controls: { $with: [{ name: "items" }] } });
    await space.getTable(roastery.OrderItem).aggregate({
      filter: { order: { $some: { status_code: { $ne: "X" } } } },
      controls: {
        $groupBy: ["coffee_ID"],
        $select: ["coffee_ID", { $fn: "sum", $field: "quantityKg", $as: "kg" }],
      },
    });
    // A decimal's sum and average are decimal strings, as every Atscript DB adapter answers them.
    const value = await Coffees.aggregate({
      filter: { price: { $gte: "10" } },
      controls: {
        $groupBy: ["origin_code"],
        $select: [
          "origin_code",
          { $fn: "sum", $field: "price", $as: "total" },
          { $fn: "avg", $field: "price", $as: "mean" },
          { $fn: "sum", $field: "stockKg", $as: "kg" },
          { $fn: "max", $field: "stockKg", $as: "most" },
        ],
        $sort: { total: -1 },
      },
    });
    expectTypeOf(value[0]!.total).toEqualTypeOf<decimal>();
    expectTypeOf(value[0]!.mean).toEqualTypeOf<DecimalText>();
    // `stockKg` is optional: a group with no value sums to null, and its max is null.
    expectTypeOf(value[0]!.kg).toEqualTypeOf<number | null>();
    expectTypeOf(value[0]!.most).toEqualTypeOf<number | null>();
    const narrowed = await Orders.findMany({
      filter: { items: { $some: { quantityKg: { $gt: 5 } } } },
      controls: {
        $select: ["ID", "status_code"],
        $with: [{ name: "items", controls: { $select: ["quantityKg"] } }],
      },
    });
    expectTypeOf(narrowed[0]!.status_code).toEqualTypeOf<string | undefined>();

    const best = await space.callOperation({
      operation: ops.bestsellers,
      params: { weeks: 12, count: 5 },
    });
    expectTypeOf(best).toEqualTypeOf<ODataCallAnswer<roastery.Coffee[]> | null>();
    const confirmed = await adapter.callOperation({
      operation: ops.Orders.confirm,
      rows: [{ ID: 1, __etag: "W/1" }],
    });
    expectTypeOf(confirmed!.value).toEqualTypeOf<(roastery.Order | null)[]>();
    await space.callOperation({ operation: ops.Orders.confirm, rows: [{ ID: 1, __etag: "W/1" }] });
    expectTypeOf(
      await space.callOperationByName({ operation: "receiveBeans", params: {} }),
    ).toEqualTypeOf<ODataCallAnswer | null>();
    // Rows of a typed table are taken as they are, by the handle and by the name.
    const orders = await Orders.findMany({ filter: {}, controls: {} });
    void space.callOperation({ operation: ops.Orders.confirm, rows: orders });
    const confirm = { operation: "Roastery.confirm", rows: orders };
    void space.callOperationByName({ ...confirm, entitySet: "Orders" });
    void adapter.callOperationByName(confirm);
  });

  it("P01 filter: a misspelled field", () => {
    // @ts-expect-error status_cod
    void Orders.findMany({ filter: { status_cod: "X" } });
  });

  it("P01a aggregate filter: a misspelled field", () => {
    void Orders.aggregate({
      // @ts-expect-error status_cod
      filter: { status_cod: "X" },
      controls: { $groupBy: ["status_code"], $select: ["status_code"] },
    });
  });

  it("P02 filter: a string on a number field", () => {
    // @ts-expect-error "ten"
    void Coffees.findMany({ filter: { stockKg: { $gt: "ten" } } });
  });

  it("P02d filter: a wrong value on a decimal field", () => {
    // @ts-expect-error true on a decimal
    void Coffees.findMany({ filter: { price: { $gt: true } } });
  });

  it("P03 filter: a number on a date field", () => {
    // @ts-expect-error 20260101
    void Orders.findMany({ filter: { orderDate: { $gte: 20260101 } } });
  });

  it("P04 operator: $regex on a number", () => {
    // @ts-expect-error $regex
    void Coffees.findMany({ filter: { stockKg: { $regex: "^1" } } });
  });

  it("P05 operator: $gt on a boolean", () => {
    // @ts-expect-error $gt
    void Coffees.findMany({ filter: { active: { $gt: true } } });
  });

  it("P06 $select: a misspelled field", () => {
    // @ts-expect-error statsu_code
    void Orders.findMany({ controls: { $select: ["ID", "statsu_code"] } });
  });

  it("P07 $sort: a misspelled field", () => {
    // @ts-expect-error ordreDate
    void Orders.findMany({ controls: { $sort: { ordreDate: -1 } } });
  });

  it("P08 $groupBy: a misspelled field", () => {
    // @ts-expect-error statsu_code
    void Orders.aggregate({ controls: { $groupBy: ["statsu_code"], $select: ["statsu_code"] } });
  });

  it("P09 aggregate $field: a misspelled field", () => {
    void Coffees.aggregate({
      // @ts-expect-error stockKgg
      controls: {
        $groupBy: ["origin_code"],
        $select: ["origin_code", { $fn: "sum", $field: "stockKgg", $as: "kg" }],
      },
    });
  });

  it("P10 aggregate: sum or avg over a string field", () => {
    void Coffees.aggregate({
      // @ts-expect-error sum over a string
      controls: {
        $groupBy: ["origin_code"],
        $select: ["origin_code", { $fn: "sum", $field: "name", $as: "total" }],
      },
    });
    void Coffees.aggregate({
      // @ts-expect-error avg over a string
      controls: {
        $groupBy: ["origin_code"],
        $select: ["origin_code", { $fn: "avg", $field: "name", $as: "mean" }],
      },
    });
  });

  it("P10d aggregate: a misspelled function", () => {
    void Coffees.aggregate({
      controls: {
        $groupBy: ["origin_code"],
        // @ts-expect-error summ
        $select: ["origin_code", { $fn: "summ", $field: "stockKg", $as: "kg" }],
      },
    });
  });

  it("P11 operation: a misspelled handle", () => {
    // @ts-expect-error bestseller
    void space.callOperation({ operation: ops.bestseller, params: { weeks: 12, count: 5 } });
  });

  it("P11n operation: a name where a handle is expected (callOperationByName takes names)", () => {
    // @ts-expect-error a string
    void space.callOperation({ operation: "bestsellers", params: { weeks: 12, count: 5 } });
  });

  it("P12 operation: a required parameter missing", () => {
    // @ts-expect-error count
    void space.callOperation({ operation: ops.bestsellers, params: { weeks: 12 } });
  });

  it("P13 operation: a parameter of the wrong type", () => {
    // @ts-expect-error "12"
    void space.callOperation({ operation: ops.bestsellers, params: { weeks: "12", count: 5 } });
  });

  it("P13o operation: the parameters left out", () => {
    // @ts-expect-error params
    void space.callOperation({ operation: ops.bestsellers });
  });

  it("P14 an entity set type that does not exist", () => {
    // @ts-expect-error Orderz
    void space.getTable(roastery.Orderz);
  });

  it("P15 rows: a field that does not exist", async () => {
    const rows = await Orders.findMany({});
    // @ts-expect-error statsu_code
    void rows[0]!.statsu_code;
  });

  it("P16 aggregate rows: a misspelled alias", async () => {
    const stages = await Orders.aggregate({
      controls: {
        $groupBy: ["status_code"],
        $select: ["status_code", { $fn: "count", $field: "*", $as: "orders" }],
      },
    });
    // @ts-expect-error order
    void stages[0]!.order;
  });

  it("P16b aggregate rows: a field neither grouped nor selected", async () => {
    const stages = await Orders.aggregate({
      controls: {
        $groupBy: ["status_code"],
        $select: ["status_code", { $fn: "count", $field: "*", $as: "orders" }],
      },
    });
    // @ts-expect-error statusName
    void stages[0]!.statusName;
  });

  it("P17 $with: a misspelled relation", () => {
    // @ts-expect-error itemz
    void Orders.findMany({ controls: { $with: [{ name: "itemz" }] } });
  });

  it("P17b $with: a misspelled field of the relation", () => {
    void Orders.findMany({
      // @ts-expect-error quantityKgg
      controls: { $with: [{ name: "items", controls: { $select: ["quantityKgg"] } }] },
    });
  });

  it("P18 operation result: a field that does not exist", async () => {
    const best = await space.callOperation({
      operation: ops.bestsellers,
      params: { weeks: 12, count: 5 },
    });
    // @ts-expect-error nmae
    void best!.value[0]!.nmae;
  });

  it("P19 rows after $select: a field not selected", async () => {
    const rows = await Orders.findMany({ controls: { $select: ["ID", "status_code"] } });
    // @ts-expect-error orderDate is not selected
    void rows[0]!.orderDate;
  });

  it("P20 relation filter: a misspelled field of the related type", () => {
    // @ts-expect-error quantityKgg
    void Orders.findMany({ filter: { items: { $some: { quantityKgg: 5 } } } });
  });

  it("P22 aggregate $sort: a misspelled alias", () => {
    void Orders.aggregate({
      controls: {
        $groupBy: ["status_code"],
        $select: ["status_code", { $fn: "count", $field: "*", $as: "orders" }],
        // @ts-expect-error ordrs
        $sort: { ordrs: -1 },
      },
    });
  });

  it("P23 insert: an unknown field", () => {
    // @ts-expect-error nmae
    void Cafes.insertOne({ nmae: "Kiosk", country_code: "NL" });
  });

  it("P23b update: a value of the wrong type", () => {
    // @ts-expect-error "5"
    void Coffees.updateOne({ ID: 1, stockKg: "5" });
  });

  it("P24 read by key: a key of the wrong type", () => {
    // @ts-expect-error "abc"
    void Orders.findById("abc");
  });

  it("P25 bound operation: a row key of the wrong type", () => {
    void adapter.callOperation({
      operation: ops.Orders.confirm,
      // @ts-expect-error "1"
      rows: [{ ID: "1", __etag: "W/1" }],
    });
  });

  it("P26 controls: a misspelled keyword", () => {
    // @ts-expect-error $sortt
    void Orders.findMany({ controls: { $sortt: { orderDate: -1 } } });
    // @ts-expect-error $sortt next to $limit
    void Orders.findMany({ controls: { $limit: 10, $sortt: { orderDate: -1 } } });
    // @ts-expect-error $selec
    void Orders.findManyWithCount({ controls: { $selec: ["ID"] } });
    void Orders.aggregate({
      controls: {
        $groupBy: ["status_code"],
        $select: ["status_code"],
        // @ts-expect-error $sortt
        $sortt: { status_code: 1 },
      },
    });
  });

  it("P25r bound operation: the rows left out", () => {
    // @ts-expect-error rows
    void space.callOperation({ operation: ops.Orders.confirm });
  });
});

describe("an Edm.Int64 (metrics: PageViews), a long: its text", () => {
  const PageViews = space.getTable(metrics.PageViews);

  it("compiles the correct calls: a long is a string, its sum and average too", async () => {
    await PageViews.insertOne({ ID: "9007199254740993", views: "0" });
    await PageViews.updateOne({ ID: "1", views: "9223372036854775807" });
    const rows = await PageViews.findMany({ filter: { views: { $gte: "9007199254740993" } } });
    expectTypeOf(rows[0]!.ID).toEqualTypeOf<long>();
    expectTypeOf(rows[0]!.views).toEqualTypeOf<long | undefined>();
    const totals = await PageViews.aggregate({
      controls: {
        $groupBy: ["page"],
        $select: [
          "page",
          { $fn: "sum", $field: "views", $as: "total" },
          { $fn: "avg", $field: "views", $as: "mean" },
          { $fn: "max", $field: "views", $as: "most" },
        ],
      },
    });
    // `views` is optional: no value in a group is null, never undefined.
    expectTypeOf(totals[0]!.total).toEqualTypeOf<long | null>();
    expectTypeOf(totals[0]!.mean).toEqualTypeOf<DecimalText | null>();
    expectTypeOf(totals[0]!.most).toEqualTypeOf<long | null>();
  });

  it("P27 long: a number written to an Edm.Int64", () => {
    // @ts-expect-error 5
    void PageViews.updateOne({ ID: "1", views: 5 });
    // @ts-expect-error 1
    void PageViews.insertOne({ ID: 1 });
  });

  it("P27b long: a long's sum read as a number", async () => {
    const [row] = await PageViews.aggregate({
      controls: { $groupBy: [], $select: [{ $fn: "sum", $field: "views", $as: "total" }] },
    });
    // @ts-expect-error a string
    const total: number = row!.total;
    void total;
  });
});
