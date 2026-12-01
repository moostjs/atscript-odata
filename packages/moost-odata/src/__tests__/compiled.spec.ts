import path from "node:path";

import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { bearerAuth } from "../index";
import { compileService, removeCompiled, typeErrors, type CompiledService } from "./compile";
import {
  NORTHWIND,
  model,
  readableController,
  serve,
  served,
  stopServers,
  v2,
  v2One,
} from "./helpers";

const ORDER = { OrderID: 10248, CustomerID: "VINET", ShipCountry: "France" };

let compiled: CompiledService;

beforeAll(async () => {
  compiled = await compileService(model("northwind-v2.xml"), "nw");
}, 60_000);
afterEach(stopServers);
afterAll(removeCompiled);

/** The same service as `served`, with the types of the compiled module in place of built ones. */
function compiledBackend(init = bearerAuth("tech")) {
  const service = served(
    "northwind-v2.xml",
    NORTHWIND,
    (call) => {
      if (call.path.startsWith("Orders(")) return v2One(ORDER);
      if (call.path.includes("$expand=Customer")) {
        return v2([{ ...ORDER, Customer: { CustomerID: "VINET" } }]);
      }
      return v2([ORDER], { __count: "1" });
    },
    { init },
  );
  const types = compiled.exports;
  const table = (name: string) =>
    service.space.getTable(types[name] as TAtscriptAnnotatedType) as ReturnType<
      typeof service.table
    >;
  return { ...service, types, table };
}

describe("the exports of a compiled .as module as types", () => {
  it("serve the entity sets like the types built at runtime", async () => {
    const { table, net } = compiledBackend();
    const server = await serve((app) =>
      app.registerControllers(
        readableController(table("Order"), "nw/Orders"),
        readableController(table("Customer"), "nw/Customers"),
        readableController(table("Employee"), "nw/Employees"),
        readableController(table("Shipper"), "nw/Shippers"),
        readableController(table("Order_Detail"), "nw/Order_Details"),
      ),
    );
    const orders = server.client("/nw/Orders", { headers: { authorization: "Bearer anna" } });

    const rows = await orders.query({
      filter: { ShipCountry: "France" },
      controls: { $limit: 5, $with: [{ name: "Customer" }] },
    } as never);
    const page = await orders.pages({}, 1, 10);
    const one = await orders.one(10248 as never);
    const meta = await orders.meta();

    expect(rows).toEqual([{ ...ORDER, Customer: { CustomerID: "VINET" } }]);
    expect(page.count).toBe(1);
    expect(one).toEqual(ORDER);
    expect(net.paths()).toEqual([
      "Orders?$top=5&$filter=ShipCountry eq 'France'&$expand=Customer",
      "Orders?$top=10&$orderby=OrderID asc&$inlinecount=allpages",
      "Orders(OrderID=10248)",
    ]);
    // The server's credentials, never the caller's.
    expect(net.calls.every((call) => call.headers.authorization === "Bearer tech")).toBe(true);
    expect(meta.primaryKeys).toEqual(["OrderID"]);
    expect(meta.relations.map((relation) => relation.name)).toEqual([
      "Customer",
      "Employee",
      "Order_Details",
      "Shipper",
    ]);
    expect(server.logs).toEqual([]);
  });

  it("carry the URL of their controller, in the class and in /meta", async () => {
    const { table, types } = compiledBackend();
    const server = await serve((app) =>
      app.registerControllers(
        readableController(table("Order"), "nw/Orders"),
        readableController(table("Customer"), "nw/Customers"),
      ),
    );
    const Customer = types.Customer as TAtscriptAnnotatedType;

    const meta = (await server.get("/nw/Orders/meta")).body;

    expect(Customer.metadata.get("db.http.path" as never)).toBe("/nw/Customers");
    expect(meta.type.type.props.CustomerID.ref.type.metadata["db.http.path"]).toBe("/nw/Customers");
  });
});

/**
 * What TypeScript makes of a controller declared over a compiled type, as the README shows it:
 * checked by compiling a program against the declarations of the compiled module, the way an
 * application sees them.
 */
describe("the types of a declared controller", () => {
  const index = path.resolve(import.meta.dirname, "../index").replaceAll("\\", "/");
  const prelude = `
    import type { AtscriptDbTable, FilterExpr } from "@atscript/db";
    import { createODataSpace } from "@atscript/db-odata";
    import { ReadableController, TableController } from "@atscript/moost-db";
    import type { ODataService } from "@atscript/odata";
    import { Inherit } from "moost";
    import {
      ODataReadableController,
      ODataTableController,
      bearerAuth,
      callTimeout,
      combineAuth,
    } from "${index}";
    import { Customer, Order } from "./model.as";

    type Same<A, B> =
      (<X>() => X extends A ? 1 : 2) extends (<X>() => X extends B ? 1 : 2) ? true : false;
    declare function assert<T extends true>(): void;
    declare const service: ODataService;
    const space = createODataSpace({ service, init: combineAuth(bearerAuth("tech"), callTimeout(15_000)) });
  `;
  const check = (body: string): string[] => typeErrors(compiled, `${prelude}\n${body}`);

  it("types the table of a compiled class and the hooks of its controller", () => {
    const errors = check(`
      const orders = space.getTable(Order);
      assert<Same<typeof orders, AtscriptDbTable<typeof Order>>>();

      @Inherit()
      class NorthwindWrites<T extends typeof Order> extends ODataTableController<T> {
        protected override transformFilter(filter: FilterExpr): FilterExpr {
          return { ...filter, ShipCountry: "France" };
        }
      }

      @TableController(orders, "nw/Orders")
      export class OrdersController extends NorthwindWrites<typeof Order> {}

      @ReadableController(space.getTable(Customer), "nw/Customers")
      export class CustomersController extends ODataReadableController<typeof Customer> {}

      export async function rows(): Promise<[number, string | undefined]> {
        const order = await orders.findOne({ filter: { ShipCountry: "France" }, controls: {} });
        const customer = await space.getTable(Customer).findById("VINET");
        return [order!.OrderID, customer!.CompanyName];
      }
    `);

    expect(errors).toEqual([]);
  }, 60_000);

  it("refuses what does not fit the compiled types", () => {
    const errors = check(`
      const orders = space.getTable(Order);
      export async function rows(): Promise<void> {
        const order = await orders.findOne({ filter: {}, controls: {} });
        order!.CompanyName;
        const id: string = order!.OrderID;
        void id;
      }
    `);

    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain("Property 'CompanyName' does not exist");
    expect(errors[1]).toContain("Type 'number' is not assignable to type 'string'");
  }, 60_000);
});
