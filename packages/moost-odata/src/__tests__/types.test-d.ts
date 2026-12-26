// Type tests of a Moost page's operation calls (`@atscript/moost-odata/client`), over the handles an
// application's build generates (the roastery fixture of odata-client), and of a combined
// controller's host computation. Each mistake carries `@ts-expect-error`, so a regression fails the
// gate.
import type { ODataSpace } from "@atscript/db-odata";
import { provideDbSpace, type TDbComputeHostContext } from "@atscript/moost-db";
import type { ODataCallAnswer } from "@atscript/odata";
import { describe, expectTypeOf, it } from "vite-plus/test";

import type { CoffeeRow } from "../../../odata-client/src/__tests__/fixtures/roastery/coffee-row.as";
import type * as roastery from "../../../odata-client/src/__tests__/fixtures/roastery/roastery.as";
import { ops } from "../../../odata-client/src/__tests__/fixtures/roastery/roastery.model.gen";
import { operationsClient } from "../client";
import { ODataTableController } from "../index";

const roasteryOps = operationsClient("/api/roastery/ops");

describe("the space of a Moost server", () => {
  it("is taken by provideDbSpace", () => {
    expectTypeOf(provideDbSpace).toBeCallableWith({} as ODataSpace, "roastery");
  });
});

describe("a Moost page's operation calls, typed by the handles", () => {
  it("compiles the correct calls", async () => {
    const best = await roasteryOps.call(ops.bestsellers, { weeks: 12, count: 5 });
    expectTypeOf(best).toEqualTypeOf<ODataCallAnswer<roastery.Coffee[]>>();
    expectTypeOf(best.value[0]!.name).toEqualTypeOf<string>();
    await roasteryOps.call(ops.receiveBeans, { coffee: 1, kg: 60 });
  });

  it("P11 a misspelled handle", () => {
    // @ts-expect-error bestseller
    void roasteryOps.call(ops.bestseller, { weeks: 12, count: 5 });
  });

  it("P11n a name where a handle is expected", () => {
    // @ts-expect-error a string
    void roasteryOps.call("bestsellers", { weeks: 12, count: 5 });
  });

  it("P12 a required parameter missing", () => {
    // @ts-expect-error count
    void roasteryOps.call(ops.bestsellers, { weeks: 12 });
  });

  it("P13 a parameter of the wrong type", () => {
    // @ts-expect-error "12"
    void roasteryOps.call(ops.bestsellers, { weeks: "12", count: 5 });
  });

  it("P13o the parameters left out", () => {
    // @ts-expect-error no parameters
    void roasteryOps.call(ops.bestsellers);
  });

  it("P18 the result: a field that does not exist", async () => {
    const best = await roasteryOps.call(ops.bestsellers, { weeks: 12, count: 5 });
    // @ts-expect-error nmae
    void best.value[0]!.nmae;
  });

  it("an operation called on rows: a db action of its table, not a route of the operations base", () => {
    // @ts-expect-error a row operation
    void roasteryOps.call(ops.Orders.confirm);
  });
});

/** What the generator emits for the Coffees set: a base typed by the table. */
declare class CoffeesBase extends ODataTableController<typeof roastery.Coffee> {}

describe("a combined controller of a view (CoffeeRow) over the generated base of its table", () => {
  it("takes a computeHost typed by the view", () => {
    class CoffeesController extends CoffeesBase {
      protected override async computeHost(
        rows: Partial<CoffeeRow>[],
        ctx: TDbComputeHostContext<CoffeeRow>,
      ) {
        if (!ctx.fields.has("soldKg")) return;
        for (const row of rows) row.soldKg = row.stockKg ?? row.ID!;
        // @ts-expect-error soldKgg
        rows[0]!.soldKgg = 1;
      }
    }
    expectTypeOf<CoffeesController>().toExtend<CoffeesBase>();
  });
});
