import type { FilterExpr } from "@uniqu/core";
import { describe, expect, it } from "vite-plus/test";

import type { ServiceModel } from "../../edm/model";
import {
  context,
  featuresV4,
  filterer,
  gatewayV2,
  northwindV2,
  northwindV4,
  odataV2,
  queryError,
  SAP_V2,
  SAP_V4,
  STD_V2,
  STD_V4,
  tripPin,
} from "./helpers";

/** The model with the mandatory filters of one set lifted, to look at the rest of a filter. */
function unrestricted(model: ServiceModel, entitySet: string): ServiceModel {
  const copy = structuredClone(model);
  Object.assign(copy.entitySets[entitySet]!.capabilities, {
    requiresFilter: false,
    requiredInFilter: [],
  });
  return copy;
}

/** The last member is the suffix the dialect writes after a v2 decimal literal. */
const CONTEXTS = [
  ["v2, sap", SAP_V2, northwindV2, ""],
  ["v2, standard", STD_V2, northwindV2, "M"],
  ["v4, sap", SAP_V4, northwindV4, ""],
  ["v4, standard", STD_V4, northwindV4, ""],
] as const;

describe.each(CONTEXTS)("comparison operators (%s)", (_, ctx, model, M) => {
  const products = filterer(model(), ctx, "Products");

  it("translates a bare value and $eq", () => {
    expect(products({ ProductID: 42 })).toBe("ProductID eq 42");
    expect(products({ ProductID: { $eq: 42 } })).toBe("ProductID eq 42");
    expect(products({ ProductName: "Chai" })).toBe("ProductName eq 'Chai'");
    expect(products({ ProductName: "O'Neil" })).toBe("ProductName eq 'O''Neil'");
    expect(products({ Discontinued: false })).toBe("Discontinued eq false");
    expect(products({ UnitPrice: "18.50" })).toBe(`UnitPrice eq 18.50${M}`);
    expect(products({ CategoryID: null })).toBe("CategoryID eq null");
  });

  it("translates $ne $gt $gte $lt $lte", () => {
    expect(products({ ProductID: { $ne: 13 } })).toBe("ProductID ne 13");
    expect(products({ UnitPrice: { $gt: 50 } })).toBe(`UnitPrice gt 50${M}`);
    expect(products({ UnitPrice: { $gte: "50" } })).toBe(`UnitPrice ge 50${M}`);
    expect(products({ UnitPrice: { $lt: 10 } })).toBe(`UnitPrice lt 10${M}`);
    expect(products({ UnitsInStock: { $lte: 5 } })).toBe("UnitsInStock le 5");
    expect(products({ CategoryID: { $ne: null } })).toBe("CategoryID ne null");
  });

  it("combines several operators on one field with and", () => {
    expect(products({ UnitPrice: { $gte: 10, $lte: 50 } })).toBe(
      `(UnitPrice ge 10${M} and UnitPrice le 50${M})`,
    );
  });

  it("combines several fields with and", () => {
    expect(products({ ProductID: { $gt: 10 }, ProductName: "Abc" })).toBe(
      "(ProductID gt 10 and ProductName eq 'Abc')",
    );
  });

  it("translates $in and $nin as chains", () => {
    expect(products({ CategoryID: { $in: [1, 2, 3] } })).toBe(
      "(CategoryID eq 1 or CategoryID eq 2 or CategoryID eq 3)",
    );
    expect(products({ CategoryID: { $nin: [1, 2] } })).toBe(
      "(CategoryID ne 1 and CategoryID ne 2)",
    );
    expect(products({ ProductName: { $in: ["Chai", "Chang"] } })).toBe(
      "(ProductName eq 'Chai' or ProductName eq 'Chang')",
    );
    expect(products({ CategoryID: { $in: [7] } })).toBe("CategoryID eq 7");
    expect(products({ CategoryID: { $nin: [7] } })).toBe("CategoryID ne 7");
    expect(products({ CategoryID: { $in: [1, null] } })).toBe(
      "(CategoryID eq 1 or CategoryID eq null)",
    );
    expect(products({ CategoryID: { $in: [1, "1", 1] } })).toBe("CategoryID eq 1");
  });

  it("drops an empty $nin and refuses an empty $in", () => {
    expect(products({ CategoryID: { $nin: [] } })).toBeUndefined();
    expect(products({ ProductID: 1, CategoryID: { $nin: [] } })).toBe("ProductID eq 1");
    expect(queryError(() => products({ CategoryID: { $in: [] } })).code).toBe("MATCHES_NOTHING");
    expect(queryError(() => products({ ProductID: 1, CategoryID: { $in: [] } })).code).toBe(
      "MATCHES_NOTHING",
    );
    // An empty $in is only one branch of a disjunction.
    expect(products({ $or: [{ CategoryID: { $in: [] } }, { ProductID: 1 }] })).toBe(
      "ProductID eq 1",
    );
    expect(products({ $not: { CategoryID: { $in: [] } } })).toBeUndefined();
  });

  it("translates $and, $or and $not with parentheses", () => {
    expect(products({ $or: [{ ProductID: 1 }, { ProductID: 2 }, { ProductID: 3 }] })).toBe(
      "(ProductID eq 1 or ProductID eq 2 or ProductID eq 3)",
    );
    expect(
      products({
        $and: [{ ProductID: { $gt: 10 } }, { UnitPrice: { $lt: 50 } }, { Discontinued: false }],
      }),
    ).toBe(`(ProductID gt 10 and UnitPrice lt 50${M} and Discontinued eq false)`);
    expect(
      products({
        $or: [
          { $and: [{ $or: [{ CategoryID: 1 }, { CategoryID: 2 }] }, { UnitPrice: { $gt: 10 } }] },
          { $and: [{ CategoryID: 3 }, { UnitPrice: { $lt: 5 } }] },
        ],
      }),
    ).toBe(
      `(((CategoryID eq 1 or CategoryID eq 2) and UnitPrice gt 10${M}) or (CategoryID eq 3 and UnitPrice lt 5${M}))`,
    );
    expect(products({ $not: { ProductID: 1 } })).toBe("not (ProductID eq 1)");
    expect(products({ $not: { ProductID: 1, CategoryID: 2 } })).toBe(
      "not (ProductID eq 1 and CategoryID eq 2)",
    );
    expect(products({ $not: { $or: [{ ProductID: 1 }, { ProductID: 2 }] } })).toBe(
      "not (ProductID eq 1 or ProductID eq 2)",
    );
    expect(products({ $not: { $not: { ProductID: 1 } } })).toBe("not (not (ProductID eq 1))");
    expect(products({ $and: [{ $not: { ProductID: 1 } }, { CategoryID: 2 }] })).toBe(
      "(not (ProductID eq 1) and CategoryID eq 2)",
    );
  });

  it("mixes fields and logical keys in one node", () => {
    expect(
      products({ ProductID: 101, $or: [{ CategoryID: 1 }, { CategoryID: 2 }] } as FilterExpr),
    ).toBe("(ProductID eq 101 and (CategoryID eq 1 or CategoryID eq 2))");
  });

  it("collapses groups with one member and drops empty ones", () => {
    expect(products({ $and: [{ ProductID: 1 }] })).toBe("ProductID eq 1");
    expect(products({ $or: [{ ProductID: 1 }] })).toBe("ProductID eq 1");
    expect(products({ $and: [] })).toBeUndefined();
    expect(products({})).toBeUndefined();
    expect(products({ $and: [{}, { ProductID: 1 }] })).toBe("ProductID eq 1");
    expect(queryError(() => products({ $or: [] })).code).toBe("MATCHES_NOTHING");
  });

  it("compares two properties", () => {
    expect(products({ UnitsInStock: { $lt: { $field: "ReorderLevel" } } } as FilterExpr)).toBe(
      "UnitsInStock lt ReorderLevel",
    );
    expect(products({ UnitsInStock: { $field: "UnitsOnOrder" } } as FilterExpr)).toBe(
      "UnitsInStock eq UnitsOnOrder",
    );
    expect(
      queryError(() =>
        products({ UnitsInStock: { $in: { $field: "ReorderLevel" } } } as FilterExpr),
      ).code,
    ).toBe("UNSUPPORTED_FILTER");
  });

  it("follows a to-one navigation in a path", () => {
    expect(products({ "Category.CategoryName": "Beverages" })).toBe(
      "Category/CategoryName eq 'Beverages'",
    );
    expect(products({ "Supplier.Country": { $in: ["UK", "USA"] }, Discontinued: false })).toBe(
      "((Supplier/Country eq 'UK' or Supplier/Country eq 'USA') and Discontinued eq false)",
    );
  });

  it("reports values that do not fit the property type", () => {
    const error = queryError(() => products({ ProductID: "abc" }));
    expect(error.code).toBe("INVALID_VALUE");
    expect(error.path).toBe("ProductID");
    expect(error.message).toBe('"ProductID": "abc" is not a valid Edm.Int32 value');
    expect(queryError(() => products({ UnitPrice: { $gt: null } })).code).toBe("INVALID_VALUE");
    expect(queryError(() => products({ CategoryID: { $in: 5 } } as FilterExpr)).code).toBe(
      "INVALID_VALUE",
    );
    expect(queryError(() => products({ CategoryID: { $in: [1, "x"] } })).code).toBe(
      "INVALID_VALUE",
    );
    expect(queryError(() => products({ CategoryID: { $eq: undefined } })).code).toBe(
      "INVALID_VALUE",
    );
  });

  it("refuses operators and shapes OData has no form for", () => {
    for (const filter of [
      { ProductID: { $integerRegex: "/^1/" } },
      { ProductID: { $geoWithin: { center: [0, 0], radius: 1 } } },
      { ProductID: { $mod: [2, 0] } },
      { Category: 5 },
      { Order_Details: { $exists: true } },
      { "Order_Details.Quantity": 5 },
    ] as FilterExpr[]) {
      expect(queryError(() => products(filter)).code).toBe("UNSUPPORTED_FILTER");
    }
  });

  it("refuses unknown properties", () => {
    const error = queryError(() => products({ Nope: 1 }));
    expect(error.code).toBe("UNKNOWN_PROPERTY");
    expect(error.path).toBe("Nope");
    expect(queryError(() => products({ "Category.Nope": 1 })).path).toBe("Category.Nope");
    expect(queryError(() => products({ "ProductName.length": 1 })).code).toBe("UNKNOWN_PROPERTY");
    expect(queryError(() => products({ "": 1 })).code).toBe("UNKNOWN_PROPERTY");
  });
});

describe("literals in filters, by version and dialect", () => {
  it("writes v2 dates as datetime literals", () => {
    const orders = filterer(northwindV2(), SAP_V2, "Orders");
    expect(orders({ OrderDate: { $gt: "2024-01-01" } })).toBe(
      "OrderDate gt datetime'2024-01-01T00:00:00'",
    );
    expect(
      orders({ OrderDate: { $gte: Date.UTC(2024, 0, 1, 8, 30), $lt: Date.UTC(2024, 0, 2) } }),
    ).toBe(
      "(OrderDate ge datetime'2024-01-01T08:30:00' and OrderDate lt datetime'2024-01-02T00:00:00')",
    );
    expect(orders({ OrderDate: new Date(Date.UTC(2024, 0, 1)) })).toBe(
      "OrderDate eq datetime'2024-01-01T00:00:00'",
    );
  });

  it("writes a date-only Gateway property from YYYY-MM-DD", () => {
    const orders = filterer(unrestricted(gatewayV2(), "OrderSet"), SAP_V2, "OrderSet");
    expect(orders({ OrderDate: { $gte: "2024-01-01", $lt: "2024-02-01" } })).toBe(
      "(OrderDate ge datetime'2024-01-01T00:00:00' and OrderDate lt datetime'2024-02-01T00:00:00')",
    );
    expect(orders({ ChangedAt: { $gte: 1706696430123 } })).toBe(
      "ChangedAt ge datetime'2024-01-31T10:20:30.123'",
    );
    expect(orders({ NetAmount: { $gt: "100.50" } })).toBe("NetAmount gt 100.50");
  });

  it("writes v4 timestamps bare under both presets", () => {
    const filter: FilterExpr = { OrderDate: { $gte: "2024-01-01T00:00:00Z" } };
    expect(filterer(northwindV4(), SAP_V4, "Orders")(filter)).toBe(
      "OrderDate ge 2024-01-01T00:00:00Z",
    );
    expect(filterer(northwindV4(), STD_V4, "Orders")(filter)).toBe(
      "OrderDate ge 2024-01-01T00:00:00Z",
    );
  });

  it("writes guids, enums and v4 dates", () => {
    const id = "01234567-89ab-cdef-0123-456789abcdef";
    expect(filterer(featuresV4(), SAP_V4, "Customers")({ id })).toBe(`id eq ${id}`);
    expect(filterer(featuresV4(), STD_V4, "Customers")({ id })).toBe(`id eq ${id}`);
    const people = filterer(tripPin(), STD_V4, "People");
    expect(people({ Gender: "Female" })).toBe("Gender eq Trippin.PersonGender'Female'");
    expect(people({ Gender: { $in: ["Male", 2] } })).toBe(
      "(Gender eq Trippin.PersonGender'Male' or Gender eq Trippin.PersonGender'Unknown')",
    );
    expect(people({ Age: { $gt: "9007199254740993" } })).toBe("Age gt 9007199254740993");
  });

  it("compares a number with a numeric string as with the number; text no JS number holds is refused", () => {
    for (const [ctx, model] of [
      [SAP_V2, northwindV2],
      [STD_V4, northwindV4],
    ] as const) {
      const details = filterer(model(), ctx, "Order_Details");
      expect(details({ Quantity: "5" })).toBe(details({ Quantity: 5 }));
      expect(details({ Quantity: { $in: [" 5 ", "7"] } })).toBe(
        details({ Quantity: { $in: [5, 7] } }),
      );
      expect(details({ Discount: { $gt: "0.25" } })).toBe(details({ Discount: { $gt: 0.25 } }));
      for (const filter of [
        { Discount: "1e400" },
        { Discount: "0x10" },
        { Discount: "Infinity" },
        { Quantity: "5.5" },
      ]) {
        const error = queryError(() => details(filter));
        expect(error, JSON.stringify(filter)).toMatchObject({ code: "INVALID_VALUE" });
      }
    }
  });

  it("writes v2 numeric suffixes when the dialect has them", () => {
    const products = filterer(northwindV2(), STD_V2, "Products");
    expect(products({ UnitPrice: { $gt: "10.5" } })).toBe("UnitPrice gt 10.5M");
    expect(filterer(northwindV2(), STD_V2, "Order_Details")({ Discount: 0.5 })).toBe(
      "Discount eq 0.5f",
    );
    const bare = context("v2", { preset: "standard", v2NumericSuffixes: false });
    expect(filterer(northwindV2(), bare, "Products")({ UnitPrice: { $gt: "10.5" } })).toBe(
      "UnitPrice gt 10.5",
    );
  });
});

describe("$exists", () => {
  it("treats an empty string as no value on string properties of the sap dialect", () => {
    for (const [ctx, model] of [
      [SAP_V2, northwindV2()],
      [SAP_V4, northwindV4()],
    ] as const) {
      const products = filterer(model, ctx, "Products");
      expect(products({ QuantityPerUnit: { $exists: false } })).toBe(
        "(QuantityPerUnit eq '' or QuantityPerUnit eq null)",
      );
      expect(products({ QuantityPerUnit: { $exists: true } })).toBe(
        "(QuantityPerUnit ne '' and QuantityPerUnit ne null)",
      );
      expect(products({ CategoryID: { $exists: false } })).toBe("CategoryID eq null");
      expect(products({ CategoryID: { $exists: true } })).toBe("CategoryID ne null");
      expect(products({ $not: { QuantityPerUnit: { $exists: true } } })).toBe(
        "not (QuantityPerUnit ne '' and QuantityPerUnit ne null)",
      );
    }
  });

  it("is a plain null check in the standard dialect", () => {
    for (const [ctx, model] of [
      [STD_V2, northwindV2()],
      [STD_V4, northwindV4()],
    ] as const) {
      const products = filterer(model, ctx, "Products");
      expect(products({ QuantityPerUnit: { $exists: false } })).toBe("QuantityPerUnit eq null");
      expect(products({ QuantityPerUnit: { $exists: true } })).toBe("QuantityPerUnit ne null");
      expect(products({ CategoryID: { $exists: false } })).toBe("CategoryID eq null");
    }
  });

  it("covers a string behind a type definition", () => {
    const orders = filterer(unrestricted(featuresV4(), "Orders"), SAP_V4, "Orders");
    expect(orders({ sku: { $exists: false } })).toBe("(sku eq '' or sku eq null)");
  });

  it("checks a to-one navigation for null on v4 only", () => {
    expect(filterer(northwindV4(), STD_V4, "Products")({ Category: { $exists: false } })).toBe(
      "Category eq null",
    );
    expect(filterer(tripPin(), STD_V4, "People")({ BestFriend: { $ne: null } })).toBe(
      "BestFriend ne null",
    );
    const error = queryError(() =>
      filterer(northwindV2(), SAP_V2, "Products")({ Category: { $exists: true } }),
    );
    expect(error.code).toBe("UNSUPPORTED_ON_V2");
    expect(error.path).toBe("Category");
  });
});

describe("paths through complex types", () => {
  it("writes nested members with /", () => {
    const people = filterer(tripPin(), STD_V4, "People");
    expect(people({ "HomeAddress.City.Name": "Boise" })).toBe("HomeAddress/City/Name eq 'Boise'");
    expect(people({ "BestFriend.HomeAddress.City.Region": { $in: ["ID", "WA"] } })).toBe(
      "(BestFriend/HomeAddress/City/Region eq 'ID' or BestFriend/HomeAddress/City/Region eq 'WA')",
    );
    const suppliers = filterer(odataV2(), SAP_V2, "Suppliers");
    expect(suppliers({ "Address.City": "Redmond" })).toBe("Address/City eq 'Redmond'");
  });

  it("refuses comparing a structured or collection property, or walking through a collection", () => {
    const people = filterer(tripPin(), STD_V4, "People");
    expect(queryError(() => people({ HomeAddress: null })).code).toBe("UNSUPPORTED_FILTER");
    expect(queryError(() => people({ Emails: "a@b.c" })).code).toBe("UNSUPPORTED_FILTER");
    expect(queryError(() => people({ "AddressInfo.Address": "x" })).code).toBe(
      "UNSUPPORTED_FILTER",
    );
    expect(queryError(() => people({ "Friends.UserName": "x" })).message).toContain(
      "use a $some / $none predicate",
    );
  });

  it("refuses a list as a field's value, also inside $or, and points to $in", () => {
    const people = filterer(tripPin(), STD_V4, "People");
    for (const filter of [
      { FirstName: ["a", "b"] },
      { $or: [{ UserName: "x" }, { FirstName: ["a"] }] },
    ]) {
      const error = queryError(() => people(filter as FilterExpr));
      expect(error.code).toBe("INVALID_VALUE");
      expect(error.path).toBe("FirstName");
      expect(error.message).toBe(
        '"FirstName": a list is no filter value; use "$in" to match one of several',
      );
    }
    // A collection-valued property keeps its own refusal.
    expect(queryError(() => people({ Emails: ["a@b.c"] } as FilterExpr)).message).toBe(
      '"Emails": a collection-valued property cannot be compared',
    );
  });

  it("refuses an undeclared member of an open type", () => {
    const orders = filterer(featuresV4(), STD_V4, "Orders");
    for (const filter of [{ dynamicNote: "x" }, { "shipTo.floor": 2 }]) {
      expect(queryError(() => orders(filter)).code).toBe("UNKNOWN_PROPERTY");
    }
  });
});

describe("relational predicates", () => {
  const people = filterer(tripPin(), STD_V4, "People");
  const products = filterer(northwindV4(), SAP_V4, "Products");

  it("translates $some on a to-many navigation to any", () => {
    expect(people({ Friends: { $some: { FirstName: "Scott" } } } as FilterExpr)).toBe(
      "Friends/any(d:d/FirstName eq 'Scott')",
    );
    expect(people({ Trips: { $some: { Budget: { $gt: 1000 }, Name: "US" } } } as FilterExpr)).toBe(
      "Trips/any(d:d/Budget gt 1000 and d/Name eq 'US')",
    );
    expect(people({ Trips: { $some: {} } } as FilterExpr)).toBe("Trips/any()");
    expect(products({ Order_Details: { $some: { Quantity: { $gte: 10 } } } } as FilterExpr)).toBe(
      "Order_Details/any(d:d/Quantity ge 10)",
    );
  });

  it("translates $none on a to-many navigation to a negated any", () => {
    expect(people({ Friends: { $none: { FirstName: "Scott" } } } as FilterExpr)).toBe(
      "not Friends/any(d:d/FirstName eq 'Scott')",
    );
    expect(people({ Trips: { $none: {} } } as FilterExpr)).toBe("not Trips/any()");
  });

  it("combines predicates with other conditions and with each other", () => {
    expect(
      people({
        LastName: "Whyte",
        Trips: { $some: { Budget: { $gt: 1000 } }, $none: { Name: "X" } },
      } as FilterExpr),
    ).toBe(
      "(LastName eq 'Whyte' and Trips/any(d:d/Budget gt 1000) and not Trips/any(d:d/Name eq 'X'))",
    );
    expect(
      people({ $or: [{ Trips: { $some: {} } }, { Friends: { $some: {} } }] } as FilterExpr),
    ).toBe("(Trips/any() or Friends/any())");
  });

  it("nests lambdas with distinct variables and follows paths inside them", () => {
    expect(
      people({
        Friends: { $some: { Trips: { $some: { Name: { $regex: "/^Trip/" } } } } },
      } as FilterExpr),
    ).toBe("Friends/any(d:d/Trips/any(d1:startswith(d1/Name,'Trip')))");
    expect(people({ Friends: { $some: { "HomeAddress.City.Name": "Boise" } } } as FilterExpr)).toBe(
      "Friends/any(d:d/HomeAddress/City/Name eq 'Boise')",
    );
    expect(
      products({
        Order_Details: { $some: { "Order.ShipCountry": "France", Quantity: { $gt: 5 } } },
      } as FilterExpr),
    ).toBe("Order_Details/any(d:d/Order/ShipCountry eq 'France' and d/Quantity gt 5)");
    expect(people({ "BestFriend.Trips": { $some: { Budget: { $gt: 1 } } } } as FilterExpr)).toBe(
      "BestFriend/Trips/any(d:d/Budget gt 1)",
    );
  });

  it("translates predicates on a to-one navigation to path conditions, guarded by the entity's presence", () => {
    // `null ne 'Beverages'` is true: without the guard a row with no category would match.
    expect(
      products({ Category: { $some: { CategoryName: { $ne: "Beverages" } } } } as FilterExpr),
    ).toBe("(Category ne null and Category/CategoryName ne 'Beverages')");
    expect(products({ Category: { $some: {} } } as FilterExpr)).toBe("Category ne null");
    expect(products({ Category: { $none: {} } } as FilterExpr)).toBe("Category eq null");
    expect(products({ Category: { $none: { CategoryName: "Beverages" } } } as FilterExpr)).toBe(
      "not (Category ne null and Category/CategoryName eq 'Beverages')",
    );
  });

  it("answers $none on a to-one navigation as $not of $some", () => {
    const some = { Category: { $some: { CategoryName: { $ne: "Beverages" } } } };
    expect(products({ Category: { $none: some.Category.$some } } as FilterExpr)).toBe(
      products({ $not: some } as FilterExpr),
    );
  });

  it("folds predicates that are statically true or false", () => {
    expect(people({ Trips: { $none: { TripId: { $in: [] } } } } as FilterExpr)).toBeUndefined();
    expect(
      queryError(() => people({ Trips: { $some: { TripId: { $in: [] } } } } as FilterExpr)).code,
    ).toBe("MATCHES_NOTHING");
  });

  it("is refused on v2", () => {
    const v2 = filterer(northwindV2(), SAP_V2, "Products");
    for (const filter of [
      { Order_Details: { $some: { Quantity: 1 } } },
      { Order_Details: { $none: {} } },
      { Category: { $some: { CategoryName: "x" } } },
    ] as FilterExpr[]) {
      const error = queryError(() => v2(filter));
      expect(error.code).toBe("UNSUPPORTED_ON_V2");
      expect(error.path).toBe(Object.keys(filter)[0]);
    }
  });

  it("needs a navigation property and known members", () => {
    expect(queryError(() => people({ LastName: { $some: {} } } as FilterExpr)).code).toBe(
      "UNSUPPORTED_FILTER",
    );
    const error = queryError(() => people({ Trips: { $some: { Nope: 1 } } } as FilterExpr));
    expect(error.code).toBe("UNKNOWN_PROPERTY");
    expect(error.path).toBe("Trips.Nope");
  });
});
