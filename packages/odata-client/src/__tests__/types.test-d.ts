// Type tests of the browser client: what the compiler catches in an application's calls, over the
// types an application's build generates (fixtures/roastery). Each mistake carries
// `@ts-expect-error`, so a regression in this package or an upstream type (atscript-db's db-client,
// uniqu) fails the gate: an unused one fails the typecheck.
import type { THostComputeFn } from "@atscript/db/meta";
import type { DecimalText } from "@atscript/db-client";
import type { ODataCallAnswer } from "@atscript/odata";
import { describe, expectTypeOf, it } from "vite-plus/test";

import type { ODataClient, ODataClientFactory } from "../index";
import { CoffeeRow } from "./fixtures/roastery/coffee-row.as";
import * as metrics from "./fixtures/roastery/metrics.as";
import * as roastery from "./fixtures/roastery/roastery.as";
import { ops } from "./fixtures/roastery/roastery.model.gen";

declare const odata: ODataClientFactory;
const Orders = odata.client(roastery.Order);
const Coffees = odata.client(roastery.Coffee);
const Cafes = odata.client(roastery.Cafe);

describe("the browser client, typed by the generated types", () => {
  it("compiles the correct calls, typed by the passed type and the handles", async () => {
    expectTypeOf(Orders).toEqualTypeOf<ODataClient<typeof roastery.Order>>();
    expectTypeOf(odata.urlOf(roastery.Order)).toEqualTypeOf<string>();
    expectTypeOf(odata.urlOf("roastery", "Orders")).toEqualTypeOf<string | undefined>();
    expectTypeOf(odata<typeof roastery.Order>("/odata/roastery/Orders").query).toEqualTypeOf(
      Orders.query,
    );

    const rows = await Orders.query({
      filter: { status_code: { $ne: "X" }, orderMonth: { $gte: "2026-06" } },
      controls: { $select: ["ID", "status_code"], $sort: { orderDate: -1 } },
    });
    expectTypeOf(rows[0]!.ID).toEqualTypeOf<number>();
    const stages = await Orders.aggregate({
      controls: {
        $groupBy: ["status_code", "statusName"],
        $select: ["status_code", "statusName", { $fn: "count", $field: "*", $as: "orders" }],
      },
    });
    expectTypeOf(stages[0]!.orders).toEqualTypeOf<number>();
    // A decimal's sum and average are decimal strings, as the service's decimals are.
    const value = await Coffees.aggregate({
      filter: { active: true, price: { $gte: "10" } },
      controls: {
        $groupBy: ["origin_code"],
        $select: [
          "origin_code",
          { $fn: "sum", $field: "stockKg", $as: "kg" },
          { $fn: "max", $field: "stockKg", $as: "most" },
          { $fn: "sum", $field: "price", $as: "total" },
          { $fn: "avg", $field: "price", $as: "mean" },
        ],
        $sort: { total: -1 },
      },
    });
    // `stockKg` is optional: a group with no value sums to null, and its max is null.
    expectTypeOf(value[0]!.kg).toEqualTypeOf<number | null>();
    expectTypeOf(value[0]!.most).toEqualTypeOf<number | null>();
    expectTypeOf(value[0]!.total).toEqualTypeOf<decimal>();
    expectTypeOf(value[0]!.mean).toEqualTypeOf<DecimalText>();
    // Ungrouped: one row, also over no row; then every aggregate but a count is null.
    const [all] = await odata.client(roastery.OrderItem).aggregate({
      controls: {
        $groupBy: [],
        $select: [
          { $fn: "count", $field: "*", $as: "lines" },
          { $fn: "sum", $field: "quantityKg", $as: "kg" },
        ],
      },
    });
    expectTypeOf(all!.lines).toEqualTypeOf<number>();
    expectTypeOf(all!.kg).toEqualTypeOf<number | null>();
    await Orders.query({ controls: { $with: [{ name: "items" }] } });
    const narrowed = await Orders.query({
      filter: { items: { $some: { quantityKg: { $gt: 5 } } } },
      controls: {
        $select: ["ID", "status_code"],
        $with: [{ name: "items", controls: { $select: ["quantityKg"] } }],
      },
    });
    expectTypeOf(narrowed[0]!.status_code).toEqualTypeOf<string | undefined>();

    const best = await odata.call(ops.bestsellers, { params: { weeks: 12, count: 5 } });
    expectTypeOf(best).toEqualTypeOf<ODataCallAnswer<roastery.Coffee[]>>();
    const confirmed = await odata.call(ops.Orders.confirm, { row: { ID: 1, __etag: "W/1" } });
    expectTypeOf(confirmed.value).toEqualTypeOf<roastery.Order>();
    // The version token may be left out: the row's ETag is then read first.
    void odata.call(ops.Orders.confirm, { row: { ID: 1 } });
    expectTypeOf(await odata.callByName("receiveBeans")).toEqualTypeOf<ODataCallAnswer>();
    // A row of a typed client is taken as it is, by the handle and by the name.
    const [order] = await Orders.query();
    void odata.call(ops.Orders.confirm, { row: order! });
    void odata.callByName("Roastery.confirm", { entitySet: "Orders", row: order! });
    // @ts-expect-error a row is an object, no key alone
    void odata.callByName("Roastery.confirm", { entitySet: "Orders", row: 1 });
  });

  it("P01 filter: a misspelled field", () => {
    // @ts-expect-error status_cod
    void Orders.query({ filter: { status_cod: "X" } });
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
    void Coffees.query({ filter: { stockKg: { $gt: "ten" } } });
  });

  it("P02d filter: a wrong value on a decimal field", () => {
    // @ts-expect-error true on a decimal
    void Coffees.query({ filter: { price: { $gt: true } } });
  });

  it("P03 filter: a number on a date field", () => {
    // @ts-expect-error 20260101
    void Orders.query({ filter: { orderDate: { $gte: 20260101 } } });
  });

  it("P04 operator: $regex on a number", () => {
    // @ts-expect-error $regex
    void Coffees.query({ filter: { stockKg: { $regex: "^1" } } });
  });

  it("P05 operator: $gt on a boolean", () => {
    // @ts-expect-error $gt
    void Coffees.query({ filter: { active: { $gt: true } } });
  });

  it("P06 $select: a misspelled field", () => {
    // @ts-expect-error statsu_code
    void Orders.query({ controls: { $select: ["ID", "statsu_code"] } });
  });

  it("P07 $sort: a misspelled field", () => {
    // @ts-expect-error ordreDate
    void Orders.query({ controls: { $sort: { ordreDate: -1 } } });
  });

  it("P08 $groupBy: a misspelled field", () => {
    void Orders.aggregate({
      // @ts-expect-error statsu_code
      controls: {
        $groupBy: ["statsu_code"],
        $select: ["statsu_code", { $fn: "count", $field: "*", $as: "orders" }],
      },
    });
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
    void odata.call(ops.bestseller, { params: { weeks: 12, count: 5 } });
  });

  it("P11n operation: a name where a handle is expected (callByName takes names)", () => {
    // @ts-expect-error a string
    void odata.call("bestsellers", { params: { weeks: 12, count: 5 } });
  });

  it("P12 operation: a required parameter missing", () => {
    // @ts-expect-error count
    void odata.call(ops.bestsellers, { params: { weeks: 12 } });
  });

  it("P13 operation: a parameter of the wrong type", () => {
    // @ts-expect-error "12"
    void odata.call(ops.bestsellers, { params: { weeks: "12", count: 5 } });
  });

  it("P13o operation: the parameters left out", () => {
    // @ts-expect-error no input
    void odata.call(ops.bestsellers);
  });

  it("P14 an entity set type that does not exist", () => {
    // @ts-expect-error Ordr
    void odata.client(roastery.Ordr);
  });

  it("P15 rows: a field that does not exist", async () => {
    const rows = await Orders.query({});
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
    void Orders.query({ controls: { $with: [{ name: "itemz" }] } });
  });

  it("P17b $with: a misspelled field of the relation", () => {
    void Orders.query({
      // @ts-expect-error quantityKgg
      controls: { $with: [{ name: "items", controls: { $select: ["quantityKgg"] } }] },
    });
  });

  it("P18 operation result: a field that does not exist", async () => {
    const best = await odata.call(ops.bestsellers, { params: { weeks: 12, count: 5 } });
    // @ts-expect-error nmae
    void best.value[0]!.nmae;
  });

  it("P19 rows after $select: a field not selected", async () => {
    const rows = await Orders.query({ controls: { $select: ["ID", "status_code"] } });
    // @ts-expect-error orderDate is not selected
    void rows[0]!.orderDate;
    const page = await Orders.pages({ controls: { $select: ["ID"] } });
    // @ts-expect-error status_code is not selected
    void page.data[0]!.status_code;
    const one = await Orders.one(1, { controls: { $select: ["ID"] } });
    // @ts-expect-error status_code is not selected
    void one!.status_code;
  });

  it("P20 relation filter: a misspelled field of the related type", () => {
    // @ts-expect-error quantityKgg
    void Orders.query({ filter: { items: { $some: { quantityKgg: 5 } } } });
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
    void Cafes.insert({ nmae: "Kiosk", country_code: "NL" });
  });

  it("P23b update: a value of the wrong type", () => {
    // @ts-expect-error "5"
    void Coffees.update({ ID: 1, stockKg: "5" });
  });

  it("compiles preflight typed by the write of each mode, answering the payload's type", async () => {
    const draft = await Cafes.preflight({ name: "Kiosk", country_code: "NL" }, "insert");
    expectTypeOf(draft).toEqualTypeOf<{ name: string; country_code: string }>();
    const patches = await Cafes.preflight([{ ID: 1, city: null }], "patch");
    expectTypeOf(patches).toEqualTypeOf<{ ID: number; city: null }[]>();
    await Cafes.preflight({ ID: 1, name: "Kiosk", country_code: "NL", __etag: "W/1" }, "replace");
  });

  it("P23p preflight: a payload the write of its mode does not take, or no write mode", () => {
    // @ts-expect-error nmae
    void Cafes.preflight({ nmae: "Kiosk" }, "insert");
    // @ts-expect-error 5
    void Cafes.preflight({ name: 5 }, "insert");
    // @ts-expect-error "5"
    void Coffees.preflight({ ID: 1, stockKg: "5" }, "patch");
    // A patch is no whole row: what passes as "patch" fails as "replace".
    void Cafes.preflight({ ID: 1, city: "Delft" }, "patch");
    // @ts-expect-error name, country_code
    void Cafes.preflight({ ID: 1, city: "Delft" }, "replace");
    // @ts-expect-error upsert
    void Cafes.preflight({ ID: 1 }, "upsert");
  });

  it("P24 read by key: a key of the wrong type", () => {
    // @ts-expect-error "abc"
    void Orders.one("abc");
  });

  it("P25 bound operation: a row key of the wrong type", () => {
    // @ts-expect-error "1"
    void odata.call(ops.Orders.confirm, { row: { ID: "1", __etag: "W/1" } });
  });

  it("P25r bound operation: the row left out", () => {
    // @ts-expect-error row
    void odata.call(ops.Orders.confirm, {});
  });

  it("P26 controls: a misspelled keyword", () => {
    // @ts-expect-error $sortt
    void Orders.query({ controls: { $sortt: { orderDate: -1 } } });
    // @ts-expect-error $sortt next to $limit
    void Orders.query({ controls: { $limit: 10, $sortt: { orderDate: -1 } } });
    // @ts-expect-error $selec
    void Orders.pages({ controls: { $selec: ["ID"] } });
    void Orders.aggregate({
      controls: {
        $groupBy: ["status_code"],
        $select: ["status_code"],
        // @ts-expect-error $sortt
        $sortt: { status_code: 1 },
      },
    });
  });

  it("P25u unbound operation: a row given", () => {
    // @ts-expect-error row
    void odata.call(ops.bestsellers, { params: { weeks: 1, count: 1 }, row: { ID: 1 } });
  });
});

describe("an Edm.Int64 (metrics: PageViews), a long: its text", () => {
  const PageViews = odata.client(metrics.PageViews);

  it("compiles the correct calls: a long is a string, its sum and average too", async () => {
    await PageViews.insert({ ID: "9007199254740993", views: "0" });
    await PageViews.update({ ID: "1", views: "9223372036854775807" });
    const rows = await PageViews.query({ filter: { views: { $gte: "9007199254740993" } } });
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
    void PageViews.update({ ID: "1", views: 5 });
    // @ts-expect-error 1
    void PageViews.insert({ ID: 1 });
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

describe("a view (CoffeeRow: Coffee and the host field soldKg), typed by its class", () => {
  const Rows = odata.client(CoffeeRow);

  it("compiles the correct calls: reads typed by the view, writes by its table", async () => {
    expectTypeOf(Rows).toEqualTypeOf<ODataClient<typeof CoffeeRow>>();
    expectTypeOf(Rows).toEqualTypeOf<ODataClient<typeof CoffeeRow, typeof roastery.Coffee>>();
    await Rows.update({ ID: 1, name: "Sidamo" });
    const rows = await Rows.query({ controls: { $select: ["name", "soldKg"] } });
    expectTypeOf(rows[0]!.soldKg).toEqualTypeOf<number | undefined>();
    odata.computeHost(CoffeeRow, async (rows, ctx) => {
      if (!ctx.fields.has("soldKg")) return;
      for (const row of rows) row.soldKg = row.stockKg ?? 0;
    });
    const typed = odata.client<typeof CoffeeRow, typeof roastery.Coffee>(CoffeeRow);
    await typed.update({ ID: 1, name: "Sidamo" });
  });

  it("V1 $select: a misspelled host field", () => {
    // @ts-expect-error soldKgg
    void Rows.query({ controls: { $select: ["soldKgg"] } });
  });

  it("V2 computeHost: writing a field the view lacks", () => {
    odata.computeHost(CoffeeRow, (rows) => {
      // @ts-expect-error soldKgg
      rows[0]!.soldKgg = 1;
    });
  });

  it("V3 computeHost: ctx.fields of another name", () => {
    // @ts-expect-error soldKgg
    odata.computeHost(CoffeeRow, (_rows, ctx) => void ctx.fields.has("soldKgg"));
  });

  it("V4 a view field in a write, which is typed by the view's table", () => {
    // @ts-expect-error soldKg is no field of Coffee
    void Rows.update({ ID: 1, soldKg: 2 });
    const typed = odata.client<typeof CoffeeRow, typeof roastery.Coffee>(CoffeeRow);
    // @ts-expect-error soldKg is no field of Coffee
    void typed.update({ ID: 1, soldKg: 2 });
  });

  it("V5 computeHost: a computation that takes every field as read", () => {
    const strict = {} as THostComputeFn<CoffeeRow>;
    // @ts-expect-error THostComputeFn<CoffeeRow> claims the rows hold every field
    odata.computeHost(CoffeeRow, strict);
  });
});
