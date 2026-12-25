import { DbError } from "@atscript/db";
import { resolveDialect } from "@atscript/odata";
import { describe, expect, it } from "vite-plus/test";

import {
  DEMO_V2,
  FEATURES,
  GATEWAY,
  HOST,
  NORTHWIND,
  RAP,
  TRIPPIN,
  json,
  rejection,
  stack,
  text,
  v2,
  v2One,
  v4,
} from "./helpers";

/** A query as the table API takes it; the generated row types are not known to these tests. */
const q = (filter: object = {}, controls: object = {}) => ({ filter, controls }) as never;

const ORDER = {
  OrderID: 10248,
  CustomerID: "VINET",
  EmployeeID: 5,
  OrderDate: "/Date(836438400000)/",
  Freight: "32.3800",
  ShipName: "Vins et alcools Chevalier",
  ShipCountry: "France",
};

const addressIn = (Address: string, Name: string) => ({
  Address,
  City: { Name, CountryRegion: "US", Region: "WA" },
});
/** A person with two addresses. */
const person = () => ({
  UserName: "r",
  AddressInfo: [addressIn("187 Suffolk Ln.", "Boise"), addressIn("1 Main St.", "Lander")],
});

describe("find by id", () => {
  it("reads a single key by key predicate", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [v2One(ORDER)]);

    const row = await table("Order").findById(10248 as never);

    expect(net.urls()).toEqual(["Orders(OrderID=10248)"]);
    expect(row).toEqual({
      OrderID: 10248,
      CustomerID: "VINET",
      EmployeeID: 5,
      OrderDate: 836438400000,
      Freight: "32.3800",
      ShipName: "Vins et alcools Chevalier",
      ShipCountry: "France",
    });
  });

  it("takes the id of a numeric key as the string a URL carries", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [v2One(ORDER)]);

    await table("Order").findById("10248" as never);

    expect(net.urls()).toEqual(["Orders(OrderID=10248)"]);
  });

  it("reads a composite key by key predicate, in key order", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      v2One({ OrderID: 10248, ProductID: 11, UnitPrice: "14.0000", Quantity: 12, Discount: 0 }),
    ]);

    const row = await table("Order_Detail").findById({ ProductID: 11, OrderID: 10248 } as never);

    expect(net.urls()).toEqual(["Order_Details(OrderID=10248,ProductID=11)"]);
    expect(row).toEqual({
      OrderID: 10248,
      ProductID: 11,
      UnitPrice: "14.0000",
      Quantity: 12,
      Discount: 0,
    });
  });

  it("writes a string key as a quoted literal", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      v2One({ CustomerID: "O'NE", CompanyName: "O'Neill" }),
    ]);

    await table("Customer").findById("O'NE" as never);

    expect(net.urls()).toEqual(["Customers(CustomerID='O''NE')"]);
  });

  it("reads by key on v4, single and composite", async () => {
    const people = stack("TripPinRESTierService.xml", TRIPPIN, [
      json({ UserName: "russellwhyte", FirstName: "Russell" }),
    ]);
    expect(await people.table("Person").findById("russellwhyte" as never)).toEqual({
      UserName: "russellwhyte",
      FirstName: "Russell",
    });
    expect(people.net.urls()).toEqual(["People(UserName='russellwhyte')"]);

    const items = stack("sap-v4.xml", RAP, [
      json({ OrderNo: "4711", ItemNo: "0001", ScheduleNo: "000", OrderAmount: 12.5 }),
    ]);
    await items
      .table("order_itemsType")
      .findById({ OrderNo: "4711", ItemNo: "0001", ScheduleNo: "000" } as never);
    expect(items.net.urls()).toEqual([
      "order_items(OrderNo='4711',ItemNo='0001',ScheduleNo='000')",
    ]);
  });

  it("answers null for an entity the service does not have", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      json(
        { error: { code: "", message: { lang: "en-US", value: "Resource not found" } } },
        { status: 404 },
      ),
    ]);

    expect(await table("Order").findById(1 as never)).toBeNull();
    expect(net.urls()).toEqual(["Orders(OrderID=1)"]);
  });

  it("keeps $select on a key read and returns the selected fields only", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      v2One({ OrderID: 10248, ShipName: "Vins et alcools Chevalier" }),
    ]);

    const row = await table("Order").findById(
      10248 as never,
      { controls: { $select: ["ShipName"] } } as never,
    );

    expect(net.urls()).toEqual(["Orders(OrderID=10248)?$select=ShipName,OrderID"]);
    expect(row).toEqual({ ShipName: "Vins et alcools Chevalier" });
  });

  it("recognises the key in every equality form of findOne", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      v2One(ORDER),
      v2One({ OrderID: 10248, ProductID: 11 }),
      v2One({ OrderID: 10248, ProductID: 11 }),
    ]);

    await table("Order").findOne(q({ OrderID: { $eq: 10248 } }));
    await table("Order_Detail").findOne(q({ $and: [{ OrderID: 10248 }, { ProductID: 11 }] }));
    await table("Order_Detail").findOne(q({ OrderID: 10248, ProductID: { $eq: 11 } }));

    expect(net.urls()).toEqual([
      "Orders(OrderID=10248)",
      "Order_Details(OrderID=10248,ProductID=11)",
      "Order_Details(OrderID=10248,ProductID=11)",
    ]);
  });

  it("reads the first row of a collection for every other filter", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      v2([ORDER]),
      v2([]),
      v2([]),
      v2([]),
      v2([]),
    ]);
    const orders = table("Order");
    const details = table("Order_Detail");

    expect(await orders.findOne(q({ OrderID: 10248, ShipCountry: "France" }))).toMatchObject({
      OrderID: 10248,
    });
    expect(await orders.findOne(q({ OrderID: { $gt: 10248 } }))).toBeNull();
    expect(await orders.findOne(q({ $or: [{ OrderID: 10248 }, { OrderID: 10249 }] }))).toBeNull();
    expect(await details.findOne(q({ OrderID: 10248 }))).toBeNull();
    expect(await orders.findOne(q({ OrderID: 10248 }, { $skip: 1 }))).toBeNull();

    expect(net.urls()).toEqual([
      "Orders?$top=1&$filter=(OrderID eq 10248 and ShipCountry eq 'France')",
      "Orders?$top=1&$filter=OrderID gt 10248",
      "Orders?$top=1&$filter=(OrderID eq 10248 or OrderID eq 10249)",
      "Order_Details?$top=1&$filter=OrderID eq 10248",
      "Orders?$top=1&$skip=1&$filter=OrderID eq 10248",
    ]);
  });

  it("receives the id as the table layer normalizes it for an upper-case property", async () => {
    const { table, net } = stack("gateway-v2-synthetic.xml", GATEWAY, [
      v2One({ OrderId: "AB1", CustomerId: "C1" }),
    ]);

    await table("Order").findById("ab1" as never);

    expect(net.urls()).toEqual(["OrderSet(OrderId='AB1')"]);
  });

  it("reads by key where the entity set demands a filter for a collection read", async () => {
    const { table, net } = stack("gateway-v2-synthetic.xml", GATEWAY, [
      v2One({ OrderId: "4500000001", CustomerId: "C1" }),
    ]);

    await table("Order").findById("4500000001" as never);

    expect(net.urls()).toEqual(["OrderSet(OrderId='4500000001')"]);
  });
});

describe("draft-enabled entity sets", () => {
  const NOTES = `${HOST}/notes`;
  const ID = "0050568d-1000-1eda-a5f0-000000000001";

  it("list and count the active entities, without the draft machinery", async () => {
    const { table, net } = stack("drafts-v4-synthetic.xml", NOTES, [
      v4([{ ID, IsActiveEntity: true, title: "A" }]),
      text("1"),
    ]);

    expect(await table("Note").findMany(q({ title: "A" }))).toEqual([{ ID, title: "A" }]);
    expect(await table("Note").count(q())).toBe(1);

    expect(net.urls()).toEqual([
      "Notes?$filter=(title eq 'A' and IsActiveEntity eq true)",
      "Notes/$count?$filter=IsActiveEntity eq true",
    ]);
  });

  it("read the active entity by the app's key, which has no IsActiveEntity", async () => {
    const { table, net } = stack("drafts-v4-synthetic.xml", NOTES, [
      json({ ID, IsActiveEntity: true, title: "Active" }),
    ]);

    expect(await table("Note").findById(ID as never)).toEqual({ ID, title: "Active" });
    expect(net.urls()).toEqual([`Notes(ID=${ID},IsActiveEntity=true)`]);
  });
});

describe("filters", () => {
  // Request forms that are the same in every dialect; the others are under "dialects" below.
  const cases: [name: string, filter: object, expected: string][] = [
    ["implicit equality", { ShipCountry: "France" }, "ShipCountry eq 'France'"],
    ["$eq", { ShipCountry: { $eq: "France" } }, "ShipCountry eq 'France'"],
    ["$ne", { ShipCountry: { $ne: "France" } }, "ShipCountry ne 'France'"],
    ["null", { ShipRegion: null }, "ShipRegion eq null"],
    ["$ne null", { ShipRegion: { $ne: null } }, "ShipRegion ne null"],
    [
      "$gte / $lt on an integer",
      { OrderID: { $gte: 10248, $lt: 10250 } },
      "(OrderID ge 10248 and OrderID lt 10250)",
    ],
    [
      "$in",
      { CustomerID: { $in: ["ALFKI", "ANATR"] } },
      "(CustomerID eq 'ALFKI' or CustomerID eq 'ANATR')",
    ],
    ["$in of one", { CustomerID: { $in: ["ALFKI"] } }, "CustomerID eq 'ALFKI'"],
    [
      "$nin",
      { CustomerID: { $nin: ["ALFKI", "ANATR"] } },
      "(CustomerID ne 'ALFKI' and CustomerID ne 'ANATR')",
    ],
    ["$exists: true", { ShippedDate: { $exists: true } }, "ShippedDate ne null"],
    ["$exists: false", { ShippedDate: { $exists: false } }, "ShippedDate eq null"],
    ["$regex prefix", { ShipName: { $regex: "^Vins" } }, "startswith(ShipName,'Vins')"],
    ["$regex suffix", { ShipName: { $regex: "lier$" } }, "endswith(ShipName,'lier')"],
    ["$regex infix", { ShipName: { $regex: "alcools" } }, "substringof('alcools',ShipName)"],
    ["RegExp value", { ShipName: /^Vins/ }, "startswith(ShipName,'Vins')"],
    [
      "several fields",
      { ShipCountry: "France", EmployeeID: 5 },
      "(ShipCountry eq 'France' and EmployeeID eq 5)",
    ],
    [
      "$and",
      { $and: [{ ShipCountry: "France" }, { EmployeeID: { $gt: 3 } }] },
      "(ShipCountry eq 'France' and EmployeeID gt 3)",
    ],
    [
      "$or",
      { $or: [{ ShipCountry: "France" }, { ShipCountry: "Brazil" }] },
      "(ShipCountry eq 'France' or ShipCountry eq 'Brazil')",
    ],
    ["$not", { $not: { ShipCountry: "France" } }, "not (ShipCountry eq 'France')"],
    [
      "nested logic",
      { $or: [{ ShipCountry: "France", EmployeeID: 5 }, { $not: { OrderID: { $lt: 1 } } }] },
      "((ShipCountry eq 'France' and EmployeeID eq 5) or not (OrderID lt 1))",
    ],
    // the AND-ed filters of atscript-ui 0.1.208 (mergeFilters)
    [
      "repeated clauses on one field (EmployeeID!=3&EmployeeID!=5)",
      { $and: [{ EmployeeID: { $ne: 3 } }, { EmployeeID: { $ne: 5 } }] },
      "(EmployeeID ne 3 and EmployeeID ne 5)",
    ],
    [
      "fields next to a nested $and",
      { ShipCountry: "France", $and: [{ EmployeeID: 5 }, { OrderID: { $gt: 1 } }] },
      "(ShipCountry eq 'France' and (EmployeeID eq 5 and OrderID gt 1))",
    ],
    [
      "a repeat in $not: { $not } (a preset saved before 0.1.208)",
      { $and: [{ EmployeeID: { $ne: 3 } }, { $not: { $not: { EmployeeID: { $ne: 5 } } } }] },
      "(EmployeeID ne 3 and not (not (EmployeeID ne 5)))",
    ],
    [
      "a timestamp",
      { OrderDate: { $gte: 836438400000 } },
      "OrderDate ge datetime'1996-07-04T00:00:00'",
    ],
  ];

  it.each(cases)("%s", async (_name, filter, expected) => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [v2([])]);

    await table("Order").findMany(q(filter));

    expect(net.urls()).toEqual([`Orders?$filter=${expected}`]);
  });

  it("writes a boolean, a v4 pattern and a v4 date", async () => {
    const products = stack("northwind-v2.xml", NORTHWIND, [v2([])]);
    await products.table("Product").findMany(q({ Discontinued: true }));
    expect(products.net.urls()).toEqual(["Products?$filter=Discontinued eq true"]);

    const people = stack("TripPinRESTierService.xml", TRIPPIN, [v4([])]);
    await people.table("Person").findMany(q({ FirstName: { $regex: "ell" }, Age: { $gte: 30 } }));
    expect(people.net.urls()).toEqual(["People?$filter=(contains(FirstName,'ell') and Age ge 30)"]);

    const items = stack("sap-v4.xml", RAP, [v4([])]);
    await items
      .table("order_itemsType")
      .findMany(q({ OrderDate: { $gte: "2024-01-31" }, OrderAmount: "0.5" }));
    expect(items.net.urls()).toEqual([
      "order_items?$filter=(OrderDate ge 2024-01-31 and OrderAmount eq 0.5)",
    ]);
  });

  it("writes a v2 calendar date as a datetime literal at midnight", async () => {
    const { table, net } = stack("gateway-v2-synthetic.xml", GATEWAY, [v2([])]);

    await table("Order").findMany(q({ CustomerId: "C1", OrderDate: { $gte: "2024-01-31" } }));

    expect(net.urls()).toEqual([
      "OrderSet?$filter=(CustomerId eq 'C1' and OrderDate ge datetime'2024-01-31T00:00:00')",
    ]);
  });

  it("answers a filter that can match nothing without a request", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, []);
    const orders = table("Order");

    expect(await orders.findMany(q({ CustomerID: { $in: [] } }))).toEqual([]);
    expect(await orders.findOne(q({ CustomerID: { $in: [] } }))).toBeNull();
    expect(await orders.count(q({ CustomerID: { $in: [] } }))).toBe(0);
    expect(await orders.findManyWithCount(q({ CustomerID: { $in: [] } }))).toEqual({
      data: [],
      count: 0,
    });
    expect(net.calls).toHaveLength(0);
  });
});

describe("dialects", () => {
  const GUID = "0050568d-1000-1eda-a5f0-000000000001";
  const EXPECTED = {
    sap: {
      decimal: "Orders?$filter=(Freight gt 10.5 and Freight le 100)",
      single: "Order_Details?$filter=Discount gt 0.5",
      absentString: "Orders?$filter=(ShipRegion eq '' or ShipRegion eq null)",
      presentString: "Orders?$filter=(ShipRegion ne '' and ShipRegion ne null)",
      ignoreCase: "Orders?$filter=startswith(ShipName,'vins')",
      // v4 writes an offset and a GUID bare under both presets.
      offset: "Customers?$filter=createdAt lt 2024-01-31T10:20:30Z",
      guidKey: `Customers(id=${GUID})`,
      search: "Customers?$search=acme corp",
      complexNull:
        "Airports?$filter=((Location/Address ne '' and Location/Address ne null) or (Location/City/Name ne '' and Location/City/Name ne null) or (Location/City/CountryRegion ne '' and Location/City/CountryRegion ne null) or (Location/City/Region ne '' and Location/City/Region ne null))",
    },
    standard: {
      decimal: "Orders?$filter=(Freight gt 10.5M and Freight le 100M)",
      single: "Order_Details?$filter=Discount gt 0.5f",
      absentString: "Orders?$filter=ShipRegion eq null",
      presentString: "Orders?$filter=ShipRegion ne null",
      ignoreCase: "Orders?$filter=startswith(tolower(ShipName),tolower('vins'))",
      offset: "Customers?$filter=createdAt lt 2024-01-31T10:20:30Z",
      guidKey: `Customers(id=${GUID})`,
      search: 'Customers?$search="acme corp"',
      complexNull:
        "Airports?$filter=(Location/Address ne null or Location/City/Name ne null or Location/City/CountryRegion ne null or Location/City/Region ne null)",
    },
  } as const;

  describe.each(["sap", "standard"] as const)("the %s dialect", (dialect) => {
    const expected = EXPECTED[dialect];
    const service = { dialect };

    it("writes v2 decimal and single literals its way", async () => {
      const { table, net } = stack("northwind-v2.xml", NORTHWIND, [v2([]), v2([])], { service });

      await table("Order").findMany(q({ Freight: { $gt: "10.5", $lte: 100 } }));
      await table("Order_Detail").findMany(q({ Discount: { $gt: 0.5 } }));

      expect(net.urls()).toEqual([expected.decimal, expected.single]);
    });

    it("tests a string for a value its way", async () => {
      const { table, net } = stack("northwind-v2.xml", NORTHWIND, [v2([]), v2([])], { service });

      await table("Order").findMany(q({ ShipRegion: { $exists: false } }));
      await table("Order").findMany(q({ ShipRegion: { $exists: true } }));

      expect(net.urls()).toEqual([expected.absentString, expected.presentString]);
    });

    it("writes a case-insensitive pattern its way", async () => {
      const { table, net } = stack("northwind-v2.xml", NORTHWIND, [v2([])], { service });

      await table("Order").findMany(q({ ShipName: /^vins/i }));

      expect(net.urls()).toEqual([expected.ignoreCase]);
    });

    it("writes v4 offset and GUID literals, and a search phrase, its way", async () => {
      const { table, net } = stack(
        "v4-features-synthetic.xml",
        FEATURES,
        [v4([]), json({ id: GUID }), v4([])],
        { service },
      );
      const customers = table("Customer");

      await customers.findMany(q({ createdAt: { $lt: "2024-01-31T10:20:30Z" } }));
      await customers.findById(GUID as never);
      await customers.search("acme corp", q());

      expect(net.urls()).toEqual([expected.offset, expected.guidKey, expected.search]);
    });

    it("tests the members of a complex value for null its way", async () => {
      const { table, net } = stack("TripPinRESTierService.xml", TRIPPIN, [v4([])], { service });

      await table("Airport").findMany(q({ Location: { $ne: null } }));

      expect(net.urls()).toEqual([expected.complexNull]);
    });
  });

  it("is taken from the vendor of the metadata when the service names none", async () => {
    const gateway = stack("gateway-v2-synthetic.xml", GATEWAY, [v2([])]);
    await gateway.table("Order").findMany(q({ CustomerId: "C1", NetAmount: { $gt: "1234.50" } }));
    expect(gateway.service.context.dialect).toEqual(resolveDialect("sap"));
    expect(gateway.net.urls()).toEqual([
      "OrderSet?$filter=(CustomerId eq 'C1' and NetAmount gt 1234.50)",
    ]);

    const northwind = stack("northwind-v2.xml", NORTHWIND, [v2([])]);
    await northwind.table("Order").findMany(q({ Freight: { $gt: "10.5" } }));
    expect(northwind.service.context.dialect).toEqual(resolveDialect("standard"));
    expect(northwind.net.urls()).toEqual(["Orders?$filter=Freight gt 10.5M"]);
  });
});

describe("sort", () => {
  it("writes $sort as $orderby, with the primary key the table layer appends", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [v2([]), v2([]), v2([]), v2([])]);

    await table("Order").findMany(q({}, { $sort: { OrderDate: -1 } }));
    await table("Order").findMany(q({}, { $sort: { ShipCountry: 1, Freight: -1 } }));
    await table("Order").findMany(q({}, { $sort: { OrderID: 1 } }));
    await table("Order_Detail").findMany(q({}, { $sort: { Quantity: 1 } }));

    expect(net.urls()).toEqual([
      "Orders?$orderby=OrderDate desc,OrderID desc",
      "Orders?$orderby=ShipCountry asc,Freight desc,OrderID desc",
      "Orders?$orderby=OrderID asc",
      "Order_Details?$orderby=Quantity asc,OrderID asc,ProductID asc",
    ]);
  });
});

describe("paging", () => {
  it("writes $skip and $limit as $skip and $top", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [v2([]), v2([])]);

    await table("Order").findMany(q({}, { $skip: 20, $limit: 10 }));
    await table("Order").findMany(q({}, { $limit: 5 }));

    expect(net.urls()).toEqual(["Orders?$top=10&$skip=20", "Orders?$top=5"]);
  });

  it("pages a set marked not pageable, and keeps $skip and $limit when the service ignores both", async () => {
    // Gateway and SADL ignore $top and $skip together on such a set: the whole set comes back.
    const all = Array.from({ length: 24 }, (_, i) => ({ OrderID: i + 1 }));
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [v2(all)], {
      patch: (model) => {
        model.entitySets.Orders!.capabilities.topSupported = false;
        model.entitySets.Orders!.capabilities.skipSupported = false;
      },
    });

    const rows = await table("Order").findMany(q({}, { $skip: 20, $limit: 2 }));

    expect(net.urls()).toEqual(["Orders?$top=2&$skip=20"]);
    expect(rows).toEqual([{ OrderID: 21 }, { OrderID: 22 }]);
  });

  it("follows the paging links of the service until $limit rows are read", async () => {
    const next = (token: number): Record<string, unknown> => ({
      __next: `${NORTHWIND}/Orders?$top=5&$skiptoken=${token}`,
    });
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      v2([{ OrderID: 1 }, { OrderID: 2 }], next(2)),
      v2([{ OrderID: 3 }, { OrderID: 4 }], next(4)),
      v2([{ OrderID: 5 }, { OrderID: 6 }], next(6)),
    ]);

    const rows = await table("Order").findMany(q({}, { $limit: 5 }));

    expect(rows.map((row) => (row as { OrderID: number }).OrderID)).toEqual([1, 2, 3, 4, 5]);
    expect(net.urls()).toEqual([
      "Orders?$top=5",
      "Orders?$top=5&$skiptoken=2",
      "Orders?$top=5&$skiptoken=4",
    ]);
  });

  it("reads a read without $limit to its end", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      v2([{ OrderID: 1 }], { __next: `${NORTHWIND}/Orders?$skiptoken=1` }),
      v2([{ OrderID: 2 }]),
    ]);

    expect(await table("Order").findMany(q())).toEqual([{ OrderID: 1 }, { OrderID: 2 }]);
    expect(net.urls()).toEqual(["Orders", "Orders?$skiptoken=1"]);
  });

  it("refuses a read the service cuts into more pages than the engine follows", async () => {
    const page = (token: number): Response =>
      v2([{ OrderID: token }], { __next: `${NORTHWIND}/Orders?$skiptoken=${token}` });
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [page(1), page(2)], {
      service: { maxPages: 2 },
    });

    const error = await rejection(() => table("Order").findMany(q()));

    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({
      code: "INVALID_QUERY",
      errors: [{ path: "$limit" }],
      cause: { name: "ODataServiceError", code: "PAGE_LIMIT" },
    });
    expect((error as DbError).message).toMatch(/took 2 pages \(2 rows\) and the service has more/);
    expect(net.calls).toHaveLength(2);
  });
});

describe("count", () => {
  it("asks /$count with the filter", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [text("12"), text("830")]);

    expect(await table("Order").count(q({ ShipCountry: { $ne: "France" } }))).toBe(12);
    expect(await table("Order").count()).toBe(830);

    expect(net.urls()).toEqual(["Orders/$count?$filter=ShipCountry ne 'France'", "Orders/$count"]);
  });

  it("counts a filter on the whole key by reading the entity, also where /$count is refused", async () => {
    // CustomerSet cannot count; OrderSet demands a filter on CustomerId.
    const { table, net } = stack("gateway-v2-synthetic.xml", GATEWAY, [
      v2One({ CustomerId: "C1" }),
      json({ error: { code: "", message: { lang: "en", value: "Not found" } } }, { status: 404 }),
    ]);

    expect(await table("Customer").count(q({ CustomerId: "C1" }))).toBe(1);
    expect(await table("Order").count(q({ OrderId: { $eq: "9" } }))).toBe(0);
    expect(net.urls()).toEqual([
      "CustomerSet(CustomerId='C1')?$select=CustomerId",
      "OrderSet(OrderId='9')?$select=OrderId",
    ]);
  });

  it("reads rows and total in one request", async () => {
    const orders = stack("northwind-v2.xml", NORTHWIND, [
      v2([{ OrderID: 10248 }, { OrderID: 10249 }], { __count: "830" }),
    ]);
    expect(
      await orders
        .table("Order")
        .findManyWithCount(
          q({ ShipCountry: "France" }, { $sort: { OrderDate: -1 }, $skip: 20, $limit: 2 }),
        ),
    ).toEqual({ data: [{ OrderID: 10248 }, { OrderID: 10249 }], count: 830 });
    expect(orders.net.urls()).toEqual([
      "Orders?$top=2&$skip=20&$filter=ShipCountry eq 'France'&$orderby=OrderDate desc,OrderID desc&$inlinecount=allpages",
    ]);

    const people = stack("TripPinRESTierService.xml", TRIPPIN, [
      v4([{ UserName: "a" }], { "@odata.count": 20 }),
    ]);
    expect(await people.table("Person").findManyWithCount(q({}, { $limit: 1 }))).toEqual({
      data: [{ UserName: "a" }],
      count: 20,
    });
    expect(people.net.urls()).toEqual(["People?$top=1&$count=true"]);
  });

  it("asks /$count when the service leaves the inline count out", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [v2([{ OrderID: 1 }]), text("7")]);

    expect(await table("Order").findManyWithCount(q({ EmployeeID: 5 }, { $limit: 1 }))).toEqual({
      data: [{ OrderID: 1 }],
      count: 7,
    });
    expect(net.urls()).toEqual([
      "Orders?$top=1&$filter=EmployeeID eq 5&$inlinecount=allpages",
      "Orders/$count?$filter=EmployeeID eq 5",
    ]);
  });
});

describe("a page with its count", () => {
  it("pages a set that cannot count by the rows known", async () => {
    const [one, two, three] = ["1", "2", "3"].map((CustomerId) => ({ CustomerId }));
    const { table, net } = stack("gateway-v2-synthetic.xml", GATEWAY, [
      v2([one!, two!, three!]),
      v2([three!]),
    ]);
    const page = ($skip: number) =>
      table("Customer").findManyWithCount(q({}, { $skip, $limit: 2 }));
    expect(await page(0)).toEqual({ data: [one, two], count: 3 });
    expect(await page(2)).toEqual({ data: [three], count: 3 });
    expect(net.urls()).toEqual(["CustomerSet?$top=3", "CustomerSet?$top=3&$skip=2"]);
  });
});

describe("$select", () => {
  it("asks for the selected fields plus the key, and returns the selected fields", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      v2([{ OrderID: 10248, CustomerID: "VINET", ShipName: "Vins" }]),
      v2([{ OrderID: 10248, ProductID: 11, Quantity: 12 }]),
    ]);

    expect(await table("Order").findMany(q({}, { $select: ["CustomerID", "ShipName"] }))).toEqual([
      { CustomerID: "VINET", ShipName: "Vins" },
    ]);
    expect(
      await table("Order_Detail").findMany(q({}, { $select: { Quantity: 1, OrderID: 1 } })),
    ).toEqual([{ OrderID: 10248, Quantity: 12 }]);

    expect(net.urls()).toEqual([
      "Orders?$select=CustomerID,ShipName,OrderID",
      "Order_Details?$select=Quantity,OrderID,ProductID",
    ]);
  });

  it("turns an exclusion projection into the remaining fields", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [
      v2([{ ShipperID: 1, CompanyName: "Speedy Express", Phone: "(503) 555-9831" }]),
      v2([]),
      v2([]),
    ]);

    expect(await table("Shipper").findMany(q({}, { $select: { Phone: 0 } }))).toEqual([
      { ShipperID: 1, CompanyName: "Speedy Express" },
    ]);
    // `false` and `true` count as 0 and 1, as in Atscript DB.
    await table("Shipper").findMany(q({}, { $select: { Phone: false } as never }));
    await table("Shipper").findMany(q({}, { $select: { CompanyName: true } as never }));
    expect(net.urls()).toEqual([
      "Shippers?$select=ShipperID,CompanyName",
      "Shippers?$select=ShipperID,CompanyName",
      "Shippers?$select=CompanyName,ShipperID",
    ]);
  });

  it("refuses an exclusion of every field, a complex one named as a whole", async () => {
    const { table, net } = stack("odata-v2.xml", DEMO_V2, []);
    const $select = { ID: 0, Name: 0, Address: 0, Concurrency: 0, __etag: 0 };
    const error = await rejection(() => table("Supplier").findMany(q({}, { $select })));
    expect(error).toMatchObject({ code: "INVALID_QUERY", errors: [{ path: "$select" }] });
    expect(net.urls()).toEqual([]);
  });

  it("takes the remaining fields from the stored fields: no navigation or part of one", async () => {
    // Order/customer of the synthetic v4 service is a relation without a foreign key.
    const { table, net } = stack("v4-features-synthetic.xml", FEATURES, [v4([])]);
    const orders = table("Order");
    const excluded = orders.storedDescriptors
      .map((fd) => fd.path)
      .filter((path) => !["id", "number", "status"].includes(path));

    await orders.findMany(
      q(
        { status: "A" },
        {
          $select: Object.fromEntries(excluded.map((path) => [path, 0])),
          $with: [{ name: "customer" }],
        },
      ),
    );

    expect(orders.relations.get("customer")?.direction).toBe("store");
    expect(net.urls()).toEqual([
      "Orders?$filter=status eq 'A'&$select=id,number,status&$expand=customer",
    ]);
  });

  it("does not ask for the unit of a selected amount", async () => {
    const { table, net } = stack("gateway-v2-synthetic.xml", GATEWAY, [
      v2([{ OrderId: "1", NetAmount: "10.00" }]),
    ]);

    expect(
      await table("Order").findMany(q({ CustomerId: "C1" }, { $select: ["NetAmount"] })),
    ).toEqual([{ NetAmount: "10.00" }]);
    expect(net.urls()).toEqual(["OrderSet?$filter=CustomerId eq 'C1'&$select=NetAmount,OrderId"]);
  });
});

describe("search", () => {
  it("sends the term as the search option of the OData version", async () => {
    const gateway = stack("gateway-v2-synthetic.xml", GATEWAY, [
      v2([{ CustomerId: "C1", CustomerName: "ACME" }]),
      v2([{ OrderId: "1" }], { __count: "3" }),
    ]);
    expect(
      await gateway.table("Customer").search("acme corp", q({ Country: "DE" }, { $limit: 10 })),
    ).toEqual([{ CustomerId: "C1", CustomerName: "ACME" }]);
    expect(
      await gateway
        .table("Order")
        .searchWithCount("acme", q({ CustomerId: "C1" }, { $sort: { OrderDate: -1 }, $limit: 5 })),
    ).toEqual({ data: [{ OrderId: "1" }], count: 3 });
    expect(gateway.net.urls()).toEqual([
      "CustomerSet?$top=10&$filter=Country eq 'DE'&search=acme corp",
      "OrderSet?$top=5&$filter=CustomerId eq 'C1'&search=acme&$orderby=OrderDate desc,OrderId desc&$inlinecount=allpages",
    ]);

    const people = stack("TripPinRESTierService.xml", TRIPPIN, [v4([])]);
    await people.table("Person").search("russell", q({ Age: 30 }, { $limit: 3 }), "DEFAULT");
    expect(people.net.urls()).toHaveLength(1);
    expect(people.net.urls()[0]).toMatch(/^People\?\$top=3&\$filter=Age eq 30&\$search=/);
  });

  it("is refused by the table layer on an entity set without search", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, []);

    const error = await rejection(() => table("Order").search("vins", q()));

    expect(error).toMatchObject({ code: "INVALID_QUERY", errors: [{ path: "$search" }] });
    expect(net.calls).toHaveLength(0);
  });

  it("knows one search index only", async () => {
    const { table, net } = stack("gateway-v2-synthetic.xml", GATEWAY, []);

    const error = await rejection(() => table("Customer").search("acme", q(), "by_name"));

    expect(error).toMatchObject({
      code: "INVALID_QUERY",
      errors: [{ path: "$index", message: 'Search index "by_name" not found' }],
    });
    expect(net.calls).toHaveLength(0);
  });
});

describe("complex types as nested objects", () => {
  const SUPPLIER = {
    ID: 0,
    Name: "Exotic Liquids",
    Address: {
      Street: "NE 228th",
      City: "Sammamish",
      State: "WA",
      ZipCode: "98074",
      Country: "USA",
    },
    Concurrency: 0,
  };

  it("returns a complex value as a nested object", async () => {
    const { table, net } = stack("odata-v2.xml", DEMO_V2, [v2([SUPPLIER])]);

    expect(await table("Supplier").findMany(q())).toEqual([SUPPLIER]);
    expect(net.urls()).toEqual(["Suppliers"]);
  });

  it("filters and sorts by a nested path", async () => {
    const { table, net } = stack("odata-v2.xml", DEMO_V2, [v2([SUPPLIER])]);

    await table("Supplier").findMany(
      q(
        { "Address.City": "Sammamish", "Address.State": { $in: ["WA", "OR"] } },
        { $sort: { "Address.Country": -1 } },
      ),
    );

    expect(net.urls()).toEqual([
      "Suppliers?$filter=(Address/City eq 'Sammamish' and (Address/State eq 'WA' or Address/State eq 'OR'))&$orderby=Address/Country desc,ID desc",
    ]);
  });

  it("selects nested fields: v2 reads the complex value whole, the row keeps the selected members", async () => {
    const { table, net } = stack("odata-v2.xml", DEMO_V2, [v2([SUPPLIER]), v2([SUPPLIER])]);

    expect(
      await table("Supplier").findMany(
        q({}, { $select: ["Name", "Address.City", "Address.Country"] }),
      ),
    ).toEqual([{ Name: "Exotic Liquids", Address: { City: "Sammamish", Country: "USA" } }]);
    expect(
      await table("Supplier").findMany(q({}, { $select: { "Address.Street": 0, Concurrency: 0 } })),
    ).toEqual([
      {
        ID: 0,
        Name: "Exotic Liquids",
        Address: { City: "Sammamish", State: "WA", ZipCode: "98074", Country: "USA" },
      },
    ]);

    expect(net.urls()).toEqual([
      "Suppliers?$select=Name,Address,ID",
      "Suppliers?$select=ID,Name,Address",
    ]);
  });

  describe("of a part of a collection of complex values, which the service sends as a whole", () => {
    const people = () => stack("TripPinRESTierService.xml", TRIPPIN, [v4([person()])]);

    it("asks for the collection once and cuts its items to the selected members", async () => {
      const { table, net } = people();
      const $select = ["UserName", "AddressInfo.Address", "AddressInfo.City.Name"];
      expect(await table("Person").findMany(q({}, { $select }))).toEqual([
        {
          UserName: "r",
          AddressInfo: [
            { Address: "187 Suffolk Ln.", City: { Name: "Boise" } },
            { Address: "1 Main St.", City: { Name: "Lander" } },
          ],
        },
      ]);
      expect(net.urls()).toEqual(["People?$select=UserName,AddressInfo"]);
    });

    it("leaves the collection out when it is excluded next to a member of it", async () => {
      const { table, net } = people();
      const $select = { "AddressInfo.City": 0, AddressInfo: 0 };
      const [row] = await table("Person").findMany(q({}, { $select }));
      expect(row).not.toHaveProperty("AddressInfo");
      expect(net.urls()[0]).not.toContain("AddressInfo");
    });

    it("cuts the excluded members out of every item", async () => {
      const { table, net } = people();
      const $select = { "AddressInfo.Address": 0, "AddressInfo.City.Region": 0 };
      const [row] = await table("Person").findMany(q({}, { $select }));
      expect(row).toEqual({
        UserName: "r",
        AddressInfo: [
          { City: { Name: "Boise", CountryRegion: "US" } },
          { City: { Name: "Lander", CountryRegion: "US" } },
        ],
      });
      expect(net.urls()[0]).toMatch(/,AddressInfo[,&]|,AddressInfo$/);
    });

    it("cuts the items of a related row's collection", async () => {
      for (const $select of [["AddressInfo.City.Name"], { "AddressInfo.Address": 0 }]) {
        const { table } = stack("TripPinRESTierService.xml", TRIPPIN, [
          v4([{ UserName: "a", Friends: [person()] }]),
        ]);
        const $with = [{ name: "Friends", controls: { $select } }];
        const [row] = await table("Person").findMany(q({}, { $with }));
        expect(JSON.stringify(row)).toContain("Boise");
        expect(JSON.stringify(row)).not.toContain("Suffolk");
      }
    });

    it("refuses a member the items do not have", async () => {
      const { table, net } = people();
      for (const $select of [["AddressInfo.Zip"], { "AddressInfo.Zip": 0 }]) {
        await rejection(() => table("Person").findMany(q({}, { $select })));
      }
      expect(net.calls).toHaveLength(0);
    });
  });

  it("selects the members left of a complex value on v4", async () => {
    const { table, net } = stack("TripPinRESTierService.xml", TRIPPIN, [v4([])]);
    await table("Person").findMany(q({}, { $select: { "HomeAddress.City": 0 } }));
    expect(net.urls()[0]).toContain(",HomeAddress/Address,");
    expect(net.urls()[0]).not.toContain("HomeAddress/City");
  });

  it("selects, filters and sorts through two levels on v4", async () => {
    const person = {
      UserName: "russellwhyte",
      HomeAddress: {
        Address: "187 Suffolk Ln.",
        City: { Name: "Boise", CountryRegion: "United States", Region: "ID" },
      },
    };
    const { table, net } = stack("TripPinRESTierService.xml", TRIPPIN, [
      v4([person]),
      v4([person]),
    ]);

    expect(
      await table("Person").findMany(
        q(
          { "HomeAddress.City.Name": "Boise" },
          { $select: ["HomeAddress.City.Region"], $sort: { "HomeAddress.City.Name": 1 } },
        ),
      ),
    ).toEqual([{ HomeAddress: { City: { Region: "ID" } } }]);
    expect(await table("Person").findMany(q({}, { $select: ["HomeAddress"] }))).toEqual([
      { HomeAddress: person.HomeAddress },
    ]);

    expect(net.urls()).toEqual([
      "People?$filter=HomeAddress/City/Name eq 'Boise'&$select=HomeAddress/City/Region,UserName&$orderby=HomeAddress/City/Name asc,UserName asc",
      "People?$select=HomeAddress,UserName",
    ]);
  });

  it("tests a complex value for null through its members, as the table layer rewrites it", async () => {
    const { table, net } = stack("TripPinRESTierService.xml", TRIPPIN, [v4([])]);

    await table("Airport").findMany(q({ Location: { $ne: null } }));

    expect(net.urls()).toHaveLength(1);
    for (const member of ["Address", "City/Name", "City/CountryRegion", "City/Region"]) {
      expect(net.urls()[0]).toContain(`Location/${member} ne `);
    }
  });
});

describe("values", () => {
  it("converts v2 wire values: /Date()/, decimal and 64-bit strings", async () => {
    const gateway = stack("gateway-v2-synthetic.xml", GATEWAY, [
      v2([
        {
          __metadata: { uri: `${GATEWAY}/OrderSet('4500000001')`, type: "ZDEMO_ORDERS_SRV.Order" },
          OrderId: "4500000001",
          OrderDate: "/Date(1706659200000)/",
          NetAmount: "1234.50",
          Quantity: "3.000",
          StatusFc: 3,
          ChangedAt: "/Date(1706696430123)/",
          Items: { __deferred: { uri: `${GATEWAY}/OrderSet('4500000001')/Items` } },
        },
      ]),
    ]);
    expect(await gateway.table("Order").findMany(q({ CustomerId: "C1" }))).toEqual([
      {
        OrderId: "4500000001",
        OrderDate: "2024-01-31",
        NetAmount: "1234.50",
        Quantity: "3.000",
        StatusFc: 3,
        ChangedAt: 1706696430123,
      },
    ]);

    const northwind = stack("northwind-v2.xml", NORTHWIND, [
      v2([{ OrderID: 10248, ProductID: 11, UnitPrice: "14.0000", Quantity: 12, Discount: "0.05" }]),
    ]);
    expect(await northwind.table("Order_Detail").findMany(q())).toEqual([
      { OrderID: 10248, ProductID: 11, UnitPrice: "14.0000", Quantity: 12, Discount: 0.05 },
    ]);
  });

  it("converts v4 wire values: dates stay ISO text, a decimal sent as a number becomes text", async () => {
    const items = stack("sap-v4.xml", RAP, [
      v4([
        {
          "@odata.etag": 'W/"1"',
          OrderNo: "4711",
          ItemNo: "0001",
          ScheduleNo: "000",
          OrderAmount: 12.5,
          OrderDate: "2024-01-31",
          DeliveryDate: null,
        },
      ]),
    ]);
    expect(await items.table("order_itemsType").findMany(q())).toEqual([
      {
        OrderNo: "4711",
        ItemNo: "0001",
        ScheduleNo: "000",
        OrderAmount: "12.5",
        OrderDate: "2024-01-31",
        DeliveryDate: null,
        // `OptimisticConcurrency: []` on an SAP service: no version token, the ETag is not kept.
      },
    ]);

    const customers = stack("v4-features-synthetic.xml", FEATURES, [
      v4([
        {
          id: "0050568d-1000-1eda-a5f0-000000000001",
          createdAt: "2024-01-31T10:20:30Z",
          name: "ACME",
        },
      ]),
    ]);
    expect(await customers.table("Customer").findMany(q())).toEqual([
      {
        id: "0050568d-1000-1eda-a5f0-000000000001",
        createdAt: "2024-01-31T10:20:30Z",
        name: "ACME",
      },
    ]);
  });
});

describe("Edm.Int64 is a long, and numbers compare by value (Atscript DB 0.1.209)", () => {
  it("reads an Int64 as its text, exact beyond 2^53, also where the service sent a number", async () => {
    const { table } = stack("TripPinRESTierService.xml", TRIPPIN, [
      v4([
        { UserName: "a", Age: "9007199254740993" },
        { UserName: "b", Age: 34 },
      ]),
    ]);

    expect(await table("Person").findMany(q({}, { $select: ["UserName", "Age"] }))).toEqual([
      { UserName: "a", Age: "9007199254740993" },
      { UserName: "b", Age: "34" },
    ]);
  });

  it("filters a long by an exact integer literal, from text, a safe integer or lenient text", async () => {
    const { table, net } = stack("TripPinRESTierService.xml", TRIPPIN, [v4([]), v4([]), v4([])]);

    await table("Person").findMany(q({ Age: { $gt: "9007199254740993" } }));
    await table("Person").findMany(q({ Age: 30 }));
    await table("Person").findMany(q({ Age: { $in: [" +030 ", "-0"] } }));

    expect(net.urls()).toEqual([
      "People?$filter=Age gt 9007199254740993",
      "People?$filter=Age eq 30",
      "People?$filter=(Age eq 30 or Age eq 0)",
    ]);
  });

  it("refuses a long filter value beyond int64 with 400 INVALID_QUERY, before any request", async () => {
    const { table, net } = stack("TripPinRESTierService.xml", TRIPPIN, []);
    const error = await rejection(() =>
      table("Person").findMany(q({ Age: "9223372036854775808" })),
    );
    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({ code: "INVALID_QUERY" });
    expect(net.calls).toEqual([]);
  });

  it("refuses a JS number beyond 2^53 for a long with 400 INVALID_QUERY: it is rounded already", async () => {
    const { table, net } = stack("TripPinRESTierService.xml", TRIPPIN, []);
    for (const filter of [
      { Age: Number.MAX_SAFE_INTEGER + 1 },
      { Age: { $in: [1, 1e18] } },
      { Age: { $gte: 1e18 } },
    ]) {
      const error = await rejection(() => table("Person").findMany(q(filter)));
      expect(error, JSON.stringify(filter)).toBeInstanceOf(DbError);
      expect(error).toMatchObject({ code: "INVALID_QUERY" });
    }
    expect(net.calls).toEqual([]);
  });

  it("compares a number field with a numeric string as with the number", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, [v2([]), v2([])]);

    await table("Order").findMany(q({ EmployeeID: "5" }));
    await table("Order_Detail").findMany(q({ Discount: { $gte: "0.25" } }));

    expect(net.urls()).toEqual([
      "Orders?$filter=EmployeeID eq 5",
      "Order_Details?$filter=Discount ge 0.25f",
    ]);
  });

  it("refuses numeric text no JS number holds on a number field with 400 INVALID_QUERY", async () => {
    const { table, net } = stack("northwind-v2.xml", NORTHWIND, []);
    const error = await rejection(() => table("Order_Detail").findMany(q({ Discount: "1e400" })));
    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({ code: "INVALID_QUERY" });
    expect(net.calls).toEqual([]);
  });
});
