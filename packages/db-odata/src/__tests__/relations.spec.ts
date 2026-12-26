import { DbError } from "@atscript/db";
import { describe, expect, it } from "vite-plus/test";

import type { ServiceModel } from "@atscript/odata";

import { ODataAdapter } from "../index";
import {
  FEATURES,
  GATEWAY,
  HOST,
  json,
  NORTHWIND,
  TRIPPIN,
  rejection,
  stack,
  v2,
  v2One,
  v4,
} from "./helpers";

const q = (filter: object = {}, controls: object = {}) => ({ filter, controls }) as never;

const ORDER = "11111111-1111-1111-1111-111111111111";
const CUSTOMER = "22222222-2222-2222-2222-222222222222";

/**
 * The synthetic v4 service with its base type folded into the entity types: the generator emits
 * no foreign key of a type in an inheritance hierarchy (its navigations are `@db.rel.store`), so
 * folded, the relations keep their foreign keys.
 */
function withoutInheritance(model: ServiceModel): void {
  for (const type of Object.values(model.entityTypes)) {
    const base = type.baseType ? model.entityTypes[type.baseType] : undefined;
    if (!base) continue;
    type.properties = { ...base.properties, ...type.properties };
    type.navigations = { ...base.navigations, ...type.navigations };
    if (type.key.length === 0) type.key = [...base.key];
    delete type.baseType;
  }
}

describe("$with as $expand in the read of the rows", () => {
  it("reads a to-one relation in the request of the rows", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      v2([
        {
          OrderID: 10248,
          CustomerID: "VINET",
          Customer: { CustomerID: "VINET", CompanyName: "Vins et alcools Chevalier" },
        },
        { OrderID: 10251, CustomerID: null, Customer: null },
      ]),
    ]);

    const rows = await table("Order").findMany(q({}, { $limit: 2, $with: [{ name: "Customer" }] }));

    expect(net.urls()).toEqual(["Orders?$top=2&$expand=Customer"]);
    expect(rows).toEqual([
      {
        OrderID: 10248,
        CustomerID: "VINET",
        Customer: { CustomerID: "VINET", CompanyName: "Vins et alcools Chevalier" },
      },
      { OrderID: 10251, CustomerID: null, Customer: null },
    ]);
  });

  it("reads a to-many relation in the request of the rows", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      v2([
        {
          CustomerID: "ALFKI",
          Orders: {
            results: [
              { OrderID: 10643, CustomerID: "ALFKI" },
              { OrderID: 10692, CustomerID: "ALFKI" },
            ],
          },
        },
        { CustomerID: "ANATR", Orders: { results: [] } },
      ]),
    ]);

    const rows = await table("Customer").findMany(q({}, { $with: [{ name: "Orders" }] }));

    expect(net.urls()).toEqual(["Customers?$expand=Orders"]);
    expect(rows).toEqual([
      {
        CustomerID: "ALFKI",
        Orders: [
          { OrderID: 10643, CustomerID: "ALFKI" },
          { OrderID: 10692, CustomerID: "ALFKI" },
        ],
      },
      { CustomerID: "ANATR", Orders: [] },
    ]);
  });

  it("reads a to-many relation whole when the service sends it in pages", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      v2([
        {
          CustomerID: "ALFKI",
          Orders: {
            results: [{ OrderID: 10643, CustomerID: "ALFKI" }],
            __next: `${NORTHWIND}/Customers('ALFKI')/Orders?$skiptoken=10643`,
          },
        },
      ]),
      v2([{ OrderID: 10692, CustomerID: "ALFKI", EmployeeID: 4 }]),
    ]);

    const rows = await table("Customer").findMany(
      q({}, { $with: [{ name: "Orders", controls: { $select: ["CustomerID"] } }] }),
    );

    expect(net.urls()[1]).toBe("Customers('ALFKI')/Orders?$skiptoken=10643");
    expect(rows).toEqual([
      {
        CustomerID: "ALFKI",
        Orders: [{ CustomerID: "ALFKI" }, { CustomerID: "ALFKI" }],
      },
    ]);
  });

  it("reads the relations of an entity read by key, and relations of relations", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      v2One({
        OrderID: 10248,
        CustomerID: "VINET",
        Customer: { CustomerID: "VINET", CompanyName: "Vins et alcools Chevalier" },
        Order_Details: {
          results: [
            { OrderID: 10248, ProductID: 11, Product: { ProductID: 11, ProductName: "Queso" } },
          ],
        },
      }),
    ]);

    const row = await table("Order").findById(
      10248 as never,
      {
        controls: {
          $with: [
            { name: "Customer" },
            { name: "Order_Details", controls: { $with: [{ name: "Product" }] } },
          ],
        },
      } as never,
    );

    expect(net.urls()).toEqual(["Orders(OrderID=10248)?$expand=Customer,Order_Details/Product"]);
    expect(row).toEqual({
      OrderID: 10248,
      CustomerID: "VINET",
      Customer: { CustomerID: "VINET", CompanyName: "Vins et alcools Chevalier" },
      Order_Details: [
        { OrderID: 10248, ProductID: 11, Product: { ProductID: 11, ProductName: "Queso" } },
      ],
    });
  });

  it("selects in the expansion and cuts the related rows back to their selection", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      v2([
        {
          OrderID: 10248,
          ShipName: "Vins",
          Customer: { CustomerID: "VINET", CompanyName: "Vins et alcools Chevalier" },
        },
      ]),
    ]);

    const rows = await table("Order").findMany(
      q(
        {},
        {
          $select: ["ShipName"],
          $with: [{ name: "Customer", controls: { $select: ["CompanyName"] } }],
        },
      ),
    );

    // The foreign key is not needed: the service joins the rows. Keys are always asked
    // for; the rows, the related ones too, hold what is selected.
    expect(net.urls()).toEqual([
      "Orders?$select=ShipName,OrderID,Customer/CompanyName,Customer/CustomerID&$expand=Customer",
    ]);
    expect(rows).toEqual([
      {
        ShipName: "Vins",
        Customer: { CompanyName: "Vins et alcools Chevalier" },
      },
    ]);
  });

  it("cuts related rows back to what they select at every depth", async () => {
    const { table } = stack("northwind-v2.xml", NORTHWIND, [
      v2([
        {
          OrderID: 10248,
          ShipName: "Vins",
          Order_Details: {
            results: [
              {
                OrderID: 10248,
                ProductID: 11,
                Quantity: 12,
                Product: { ProductID: 11, ProductName: "Queso" },
              },
            ],
          },
        },
      ]),
    ]);

    const rows = await table("Order").findMany(
      q(
        {},
        {
          $select: ["ShipName"],
          $with: [
            {
              name: "Order_Details",
              controls: {
                $select: ["Quantity"],
                $with: [{ name: "Product", controls: { $select: ["ProductName"] } }],
              },
            },
          ],
        },
      ),
    );

    // The composite key of the detail and the key of its product are selected by no one.
    expect(rows).toEqual([
      {
        ShipName: "Vins",
        Order_Details: [{ Quantity: 12, Product: { ProductName: "Queso" } }],
      },
    ]);
  });

  it("reads both ends of a self-reference", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      v2([
        {
          EmployeeID: 2,
          ReportsTo: null,
          Employee1: null,
          Employees1: { results: [{ EmployeeID: 5, ReportsTo: 2 }] },
        },
      ]),
    ]);

    const rows = await table("Employee").findMany(
      q({}, { $with: [{ name: "Employee1" }, { name: "Employees1" }] }),
    );

    expect(net.urls()).toEqual(["Employees?$expand=Employee1,Employees1"]);
    expect(rows).toEqual([
      {
        EmployeeID: 2,
        ReportsTo: null,
        Employee1: null,
        Employees1: [{ EmployeeID: 5, ReportsTo: 2 }],
      },
    ]);
  });

  it("reads a relation to a set that cannot be read directly", async () => {
    const { table, net } = stack("gateway-v2-synthetic.xml", GATEWAY, [
      v2([{ OrderId: "1", Items: { results: [{ OrderId: "1", ItemNo: "10" }] } }]),
    ]);

    const rows = await table("Order").findMany(
      q({ CustomerId: "C1" }, { $select: ["OrderId"], $with: [{ name: "Items" }] }),
    );

    expect(net.urls()).toEqual([
      "OrderSet?$filter=CustomerId eq 'C1'&$select=OrderId,Items&$expand=Items",
    ]);
    expect(rows).toEqual([{ OrderId: "1", Items: [{ OrderId: "1", ItemNo: "10" }] }]);
  });

  it("reads a relation to a set that demands a filter of its own reads", async () => {
    // OrderSet can only be read with a filter on CustomerId; an expansion is no read of it.
    const { table, net } = stack(
      "gateway-v2-synthetic.xml",
      GATEWAY,
      [v2([{ OrderId: "1", ItemNo: "10", Order: { OrderId: "1", Country: "NL" } }])],
      { patch: (model) => (model.entitySets.OrderItemSet!.capabilities.addressable = true) },
    );

    const rows = await table("OrderItem").findMany(
      q(
        {},
        { $select: ["ItemNo"], $with: [{ name: "Order", controls: { $select: ["Country"] } }] },
      ),
    );

    expect(net.urls()).toEqual([
      "OrderItemSet?$select=ItemNo,OrderId,Order/Country,Order/OrderId&$expand=Order",
    ]);
    expect(rows).toEqual([{ ItemNo: "10", Order: { Country: "NL" } }]);
  });

  it("asks the related set for the filter of a to-one relation, on v4 and v2", async () => {
    const { table, net } = stack(
      "v4-features-synthetic.xml",
      FEATURES,
      [
        v4([
          { id: ORDER, number: "1", customer: { id: CUSTOMER, name: "Acme" } },
          { id: CUSTOMER, number: "2", customer: { id: ORDER, name: "Other" } },
        ]),
        v4([{ id: CUSTOMER }]),
      ],
      { patch: withoutInheritance },
    );

    const rows = await table("Order").findMany(
      q(
        { status: "A" },
        {
          $select: ["number"],
          $with: [{ name: "customer", filter: { name: "Acme" }, controls: { $select: ["name"] } }],
        },
      ),
    );

    expect(net.urls()).toEqual([
      "Orders?$filter=status eq 'A'&$select=number,id&$expand=customer($select=name,id)",
      `Customers?$filter=(name eq 'Acme' and (id eq ${CUSTOMER} or id eq ${ORDER}))&$select=id`,
    ]);
    expect(rows).toEqual([
      { number: "1", customer: { name: "Acme" } },
      { number: "2", customer: null },
    ]);

    const two = stack("northwind-v2.xml", NORTHWIND, [
      v2One({ OrderID: 10248, Customer: { CustomerID: "VINET", Country: "France" } }),
      v2([]),
    ]);
    const $with = [{ name: "Customer", filter: { Country: "Germany" } }];
    expect(await two.table("Order").findOne(q({ OrderID: 10248 }, { $with }))).toEqual({
      OrderID: 10248,
      Customer: null,
    });
    expect(two.net.urls()).toEqual([
      "Orders(OrderID=10248)?$expand=Customer",
      "Customers?$filter=(Country eq 'Germany' and CustomerID eq 'VINET')&$select=CustomerID",
    ]);
  });

  it("fails a read whose answer lacks a relation it asked for", async () => {
    const { table } = stack("northwind-v2.xml", NORTHWIND, [v2([{ OrderID: 10248 }])]);

    const error = await rejection(() =>
      table("Order").findMany(q({}, { $with: [{ name: "Customer" }] })),
    );

    expect(error).not.toBeInstanceOf(DbError);
    expect((error as Error).message).toBe(
      'ODataAdapter returned a row without relation "Customer"',
    );
  });
});

describe("@db.rel.store: navigations the service declares no foreign key for", () => {
  const NORTHWIND_V4 = `${HOST}/V4/Northwind.svc`;

  it("are relations of the table, read in-read like the others", () => {
    const { table } = stack("northwind-v4.xml", NORTHWIND_V4, []);

    const relations = [...table("Customer").relations].map(
      ([name, relation]) => `${name} ${relation.direction} ${relation.isArray ? "[]" : "1"}`,
    );

    expect(relations).toEqual(["Orders store []", "CustomerDemographics store []"]);
    expect(table("Order").relations.get("Customer")).toMatchObject({
      direction: "store",
      isArray: false,
    });
  });

  it("send the filter, selection, sort and nested relations of $with inside the expansion", async () => {
    const { table, net } = stack("northwind-v4.xml", NORTHWIND_V4, [
      v4([
        {
          CustomerID: "ALFKI",
          CompanyName: "Alfreds Futterkiste",
          Orders: [
            {
              OrderID: 10643,
              ShipCountry: "Germany",
              Order_Details: [{ OrderID: 10643, ProductID: 28, Quantity: 15 }],
            },
          ],
        },
      ]),
    ]);

    const rows = await table("Customer").findMany(
      q(
        {},
        {
          $select: ["CompanyName"],
          $limit: 1,
          $with: [
            {
              name: "Orders",
              filter: { ShipCountry: "Germany" },
              controls: {
                $select: ["ShipCountry"],
                $sort: { OrderDate: -1 },
                $with: [{ name: "Order_Details", controls: { $select: ["Quantity"] } }],
              },
            },
          ],
        },
      ),
    );

    // The table layer adds the key as the tie-breaker of a relation's sort.
    expect(net.urls()).toEqual([
      "Customers?$top=1&$select=CompanyName,CustomerID&$expand=Orders($filter=ShipCountry eq 'Germany'" +
        ";$select=ShipCountry,OrderID;$orderby=OrderDate desc,OrderID desc" +
        ";$expand=Order_Details($select=Quantity,OrderID,ProductID))",
    ]);
    expect(rows).toEqual([
      {
        CompanyName: "Alfreds Futterkiste",
        Orders: [
          {
            ShipCountry: "Germany",
            Order_Details: [{ Quantity: 15 }],
          },
        ],
      },
    ]);
  });

  it("read both ends of TripPin's navigations between people", async () => {
    const { table, net } = stack("TripPinRESTierService.xml", TRIPPIN, [
      v4([
        {
          UserName: "russellwhyte",
          BestFriend: { UserName: "scottketchum" },
          Friends: [{ UserName: "scottketchum" }, { UserName: "ronaldmundy" }],
        },
      ]),
    ]);

    const rows = await table("Person").findMany(
      q(
        {},
        {
          $select: ["UserName"],
          $with: [
            { name: "Friends", controls: { $select: ["UserName"] } },
            { name: "BestFriend", controls: { $select: ["UserName"] } },
          ],
        },
      ),
    );

    expect(net.urls()).toEqual([
      "People?$select=UserName&$expand=Friends($select=UserName),BestFriend($select=UserName)",
    ]);
    expect(rows).toEqual([
      {
        UserName: "russellwhyte",
        Friends: [{ UserName: "scottketchum" }, { UserName: "ronaldmundy" }],
        BestFriend: { UserName: "scottketchum" },
      },
    ]);
  });

  it("read a relation to a set whose own reads need a filter, on v4", async () => {
    // Orders can only be read with a filter on status; Customer/orders declares no constraint.
    const { table, net } = stack("v4-features-synthetic.xml", FEATURES, [
      v4([{ id: CUSTOMER, name: "Acme", orders: [{ id: ORDER, number: "1" }] }]),
    ]);

    const rows = await table("Customer").findMany(
      q({}, { $select: ["name"], $with: [{ name: "orders", controls: { $select: ["number"] } }] }),
    );

    expect(net.urls()).toEqual(["Customers?$select=name,id&$expand=orders($select=number,id)"]);
    expect(rows).toEqual([{ name: "Acme", orders: [{ number: "1" }] }]);
  });

  it("are never written: the table layer refuses a value in one before any request", async () => {
    const { table, net } = stack("northwind-v4.xml", NORTHWIND_V4, []);

    const error = await rejection(() =>
      table("Customer").insertOne({ CustomerID: "NEW01", CompanyName: "New", Orders: [] } as never),
    );

    expect(error).toMatchObject({ errors: [{ path: "Orders" }] });
    expect(net.calls).toHaveLength(0);
  });
});

describe("a relation whose filter can never match", () => {
  const NORTHWIND_V4 = `${HOST}/V4/Northwind.svc`;
  const nothing = { EmployeeID: { $in: [] } };

  it("is left out of the request, and every row has it empty: [] to many", async () => {
    const { table, net } = stack("northwind-v4.xml", NORTHWIND_V4, [
      v4([{ CustomerID: "ALFKI" }, { CustomerID: "ANATR" }]),
    ]);

    const rows = await table("Customer").findMany(
      q({}, { $select: ["CustomerID"], $with: [{ name: "Orders", filter: nothing }] }),
    );

    expect(net.urls()).toEqual(["Customers?$select=CustomerID"]);
    expect(rows).toEqual([
      { CustomerID: "ALFKI", Orders: [] },
      { CustomerID: "ANATR", Orders: [] },
    ]);
  });

  it("is null to one, also on a read by key and with the other relations read as asked", async () => {
    const { table, net } = stack("northwind-v4.xml", NORTHWIND_V4, [
      json({ OrderID: 10248, Employee: { EmployeeID: 5, LastName: "Buchanan" } }),
    ]);

    const row = await table("Order").findOne(
      q(
        { OrderID: 10248 },
        {
          $select: ["OrderID"],
          $with: [
            { name: "Customer", filter: { CustomerID: { $in: [] } } },
            { name: "Employee", controls: { $select: ["LastName"] } },
          ],
        },
      ),
    );

    expect(net.urls()).toEqual([
      "Orders(OrderID=10248)?$select=OrderID&$expand=Employee($select=LastName,EmployeeID)",
    ]);
    expect(row).toEqual({
      OrderID: 10248,
      Customer: null,
      Employee: { LastName: "Buchanan" },
    });
  });

  it("is empty at its own depth when it is a relation of a relation", async () => {
    const { table, net } = stack("northwind-v4.xml", NORTHWIND_V4, [
      v4([{ CustomerID: "ALFKI", Orders: [{ OrderID: 10643 }, { OrderID: 10692 }] }], {
        "@odata.count": 1,
      }),
    ]);

    const { data, count } = await table("Customer").findManyWithCount(
      q(
        {},
        {
          $select: ["CustomerID"],
          $with: [
            {
              name: "Orders",
              controls: {
                $select: ["OrderID"],
                $with: [{ name: "Order_Details", filter: { ProductID: { $in: [] } } }],
              },
            },
          ],
        },
      ),
    );

    expect(net.urls()).toEqual([
      "Customers?$select=CustomerID&$count=true&$expand=Orders($select=OrderID)",
    ]);
    expect(count).toBe(1);
    expect(data).toEqual([
      {
        CustomerID: "ALFKI",
        Orders: [
          { OrderID: 10643, Order_Details: [] },
          { OrderID: 10692, Order_Details: [] },
        ],
      },
    ]);
  });

  it("is refused on OData v2 like any filtered relation, before any request", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, []);

    const error = await rejection(() =>
      table("Customer").findMany(q({}, { $with: [{ name: "Orders", filter: nothing }] })),
    );

    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({ code: "NOT_SUPPORTED", errors: [{ path: "Orders" }] });
    expect(net.calls).toHaveLength(0);
  });
});

describe("what a relation read through $expand cannot do", () => {
  it("refuses a filter of a to-many relation and a sort of any on OData v2, before any request", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, []);

    const filtered = await rejection(() =>
      table("Customer").findMany(
        q({}, { $with: [{ name: "Orders", filter: { ShipCountry: "France" } }] }),
      ),
    );
    const sorted = await rejection(() =>
      table("Customer").findMany(
        q({}, { $with: [{ name: "Orders", controls: { $sort: { OrderDate: -1 } } }] }),
      ),
    );

    for (const error of [filtered, sorted]) {
      expect(error).toBeInstanceOf(DbError);
      expect(error).toMatchObject({ code: "NOT_SUPPORTED", errors: [{ path: "Orders" }] });
    }
    expect((filtered as Error).message).toMatch(
      /a filter on a to-many expansion cannot be expressed in OData v2: read the related entity set/,
    );
    expect((sorted as Error).message).toMatch(/sorting an expansion cannot be expressed/);
    expect(net.calls).toHaveLength(0);
  });

  it("takes no sort direction but 1 and -1, for the rows and for a relation", async () => {
    const { table, net } = stack("northwind-v4.xml", NORTHWIND, []);
    const $sort = { OrderDate: "desc" };

    const own = await rejection(() => table("Order").findMany(q({}, { $sort })));
    const related = await rejection(() =>
      table("Customer").findMany(q({}, { $with: [{ name: "Orders", controls: { $sort } }] })),
    );

    for (const error of [own, related]) {
      expect(error).toBeInstanceOf(DbError);
      expect(error).toMatchObject({ code: "INVALID_QUERY", errors: [{ path: "$sort" }] });
    }
    expect(net.calls).toHaveLength(0);
  });

  it("pages no relation: the table layer refuses $skip and $limit inside $with", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, []);

    const error = await rejection(() =>
      table("Customer").findMany(q({}, { $with: [{ name: "Orders", controls: { $limit: 3 } }] })),
    );

    expect(error).toMatchObject({ code: "NOT_SUPPORTED", errors: [{ path: "$with" }] });
    expect(net.calls).toHaveLength(0);
  });

  it("reads relations only to tables of the same service", () => {
    const one = stack("northwind-v2.xml", NORTHWIND, []);
    const other = stack("northwind-v2.xml", NORTHWIND, []);
    const adapter = (stackOf: typeof one) => stackOf.table("Order").getAdapter() as ODataAdapter;

    expect(adapter(one).sharesStoreWith(one.table("Customer").getAdapter())).toBe(true);
    expect(adapter(one).sharesStoreWith(adapter(other))).toBe(false);
  });
});
