import {
  ActionNotFoundError,
  Client,
  ClientError,
  ClientValidationError,
  TransportError,
  type AtscriptClientShape,
  type ClientLike,
  type PageResult,
} from "@atscript/db-client";
import { createTableDef, isPickerDeclined } from "@atscript/ui";
import { buildTableQuery, createColumnValueEncoder } from "@atscript/ui-table";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";

import {
  DEFAULT_QUERY_LIMIT,
  ODataClient,
  type ODataClientCallOptions,
  type ODataClientOptions,
} from "../index";
import {
  distinctPager,
  empty,
  features,
  fixture,
  gateway,
  GATEWAY_ROOT,
  json,
  model,
  northwindV2,
  NORTHWIND_V2,
  northwindV4,
  NORTHWIND_V4,
  rejection,
  text,
  TRIPPIN,
  tripPin,
  v2Rows,
  v4Rows,
  type Fixture,
  type Reply,
} from "./helpers";

function clientOf(
  fixture: Fixture,
  entitySet: string,
  typeName: string,
  options: Partial<ODataClientOptions> = {},
): ODataClient {
  return new ODataClient({
    service: fixture.service,
    entitySet,
    type: fixture.types[typeName]!,
    ...options,
  });
}

const customers = (script: Reply[], options?: Partial<ODataClientOptions>) => {
  const fixture = northwindV2(script);
  return { ...fixture, client: clientOf(fixture, "Customers", "Customer", options) };
};

const orders = (script: Reply[], options?: Partial<ODataClientOptions>) => {
  const fixture = gateway(script);
  return { ...fixture, client: clientOf(fixture, "OrderSet", "Order", options) };
};

const alfki = {
  __metadata: { uri: `${NORTHWIND_V2}/Customers('ALFKI')`, type: "NorthwindModel.Customer" },
  CustomerID: "ALFKI",
  CompanyName: "Alfreds Futterkiste",
};

/** Every public member of db-client's `Client`: what its `ClientLike` holds. */
const CLIENT_SURFACE = [
  "action",
  "actionOnQuery",
  "aggregate",
  "availableActions",
  "count",
  "countActionTarget",
  "geoPages",
  "geoSearch",
  "getActionForm",
  "getActionFormTexts",
  "getValidator",
  "insert",
  "invalidateMeta",
  "meta",
  "metaEtag",
  "metaStore",
  "one",
  "pages",
  "preflight",
  "query",
  "remove",
  "replace",
  "update",
];

describe("ODataClient as a db-client Client", () => {
  it("is a ClientLike: every public member of Client, without extending the class", () => {
    const { client } = customers([]);
    // Type-level: assignable where atscript-ui and db-client code take a client.
    const like: ClientLike = client;
    expect(like).toBeInstanceOf(ODataClient);
    // Its call options are its own type parameter, not an augmentation of db-client's.
    const typed: ClientLike<AtscriptClientShape, AtscriptClientShape, ODataClientCallOptions> =
      client;
    expectTypeOf(typed.update).parameter(1).toEqualTypeOf<ODataClientCallOptions | undefined>();
    // @ts-expect-error a plain ClientLike takes db-client's options only
    void (() => like.update({}, { batch: false }));
    expect(client).not.toBeInstanceOf(Client);

    const surface = Object.getOwnPropertyNames(Client.prototype)
      .filter((name) => name !== "constructor" && !name.startsWith("_"))
      .toSorted();
    // A member db-client adds shows up here (and `ClientLike` demands it): implement it.
    expect(surface).toEqual(CLIENT_SURFACE);
    const own = Object.getOwnPropertyNames(Object.getPrototypeOf(client));
    expect(surface.filter((name) => !own.includes(name))).toEqual([]);
  });

  it("keeps the typed signatures of Client<T>", async () => {
    interface CustomerRow {
      CustomerID: string;
      CompanyName: string;
    }
    const fixture = northwindV2([v2Rows([alfki]), v2Rows([alfki], 1)]);
    const client = new ODataClient<{ type: { __dataType?: CustomerRow }; __pk: string }>({
      service: fixture.service,
      entitySet: "Customers",
      type: fixture.types.Customer!,
    });
    const rows = await client.query({ filter: { CompanyName: "Alfreds Futterkiste" } });
    expectTypeOf(rows[0]!.CompanyName).toEqualTypeOf<string>();
    const page = await client.pages({ controls: { $sort: { CompanyName: 1 } } });
    expectTypeOf(page.count).toEqualTypeOf<number>();
    expectTypeOf(page.data[0]!.CustomerID).toEqualTypeOf<string>();
    // The key's value, or an object of its fields.
    void (() => [client.one("ALFKI"), client.one({ CustomerID: "ALFKI" })]);
    // @ts-expect-error the key is a string
    void (() => client.one(1));
    // @ts-expect-error in an object too
    void (() => client.one({ CustomerID: 1 }));
    expect(page.data[0]!.CustomerID).toBe("ALFKI");
  });

  it("exposes what it is bound to", () => {
    const { client, service, types } = customers([]);
    expect(client.service).toBe(service);
    expect(client.entitySet).toBe("Customers");
    expect(client.type).toBe(types.Customer);
    // No URL given and none on the type: the entity set name stands in.
    expect(client.url).toBe("Customers");
  });
});

describe("query", () => {
  it("reads rows from the entity set, limited like moost-db's /query", async () => {
    const { client, net } = customers([v2Rows([alfki])]);
    const rows = await client.query();
    expect(rows).toEqual([{ CustomerID: "ALFKI", CompanyName: "Alfreds Futterkiste" }]);
    expect(net.urls()).toEqual([`${NORTHWIND_V2}/Customers?$top=${DEFAULT_QUERY_LIMIT}`]);
    expect(net.calls[0]!.method).toBe("GET");
  });

  it("translates filter, sort, select, skip and limit", async () => {
    const { client, net } = customers([v2Rows([])]);
    await client.query({
      filter: { Country: "Germany", City: { $in: ["Berlin", "Köln"] } },
      controls: {
        $select: ["CompanyName", "City"],
        $sort: { CompanyName: 1, City: -1 },
        $skip: 40,
        $limit: 20,
      },
    });
    expect(net.urls()).toEqual([
      `${NORTHWIND_V2}/Customers?$top=20&$skip=40` +
        "&$filter=(Country eq 'Germany' and (City eq 'Berlin' or City eq 'Köln'))" +
        // The key the sort lacks is the tie-breaker, in the direction of the last sort key.
        "&$select=CompanyName,City,CustomerID&$orderby=CompanyName asc,City desc,CustomerID desc",
    ]);
  });

  it("leaves out excluded fields, and refuses an exclusion the service cannot answer", async () => {
    const { client, net } = orders([v2Rows([]), v2Rows([])], { queryLimit: 0 });
    const excluding = ($select: Record<string, 0>) => client.query({ controls: { $select } });
    await excluding({ __etag: 0, CustomerName: 0 } as never);
    expect(net.urls()[0]).toMatch(/\?\$select=OrderId,CustomerId,/);
    expect(net.urls()[0]).not.toContain("CustomerName");
    // The version token is no property of the service: leaving it out alone selects everything.
    await excluding({ __etag: 0 } as never);
    expect(net.urls()[1]).toMatch(/\/OrderSet$/);
    await expect(excluding({ Nope: 0 } as never)).rejects.toMatchObject({
      status: 400,
      errors: [{ path: "Nope", code: "UNKNOWN_FIELD" }],
    });
    expect(net.urls()).toHaveLength(2);
  });

  it("leaves out a complex value on OData v2 when a member of it is excluded too", async () => {
    const f = fixture(model("odata-v2.xml"), NORTHWIND_V2, [v2Rows([]), v2Rows([])]);
    const suppliers = clientOf(f, "Suppliers", "Supplier");
    await suppliers.query({ controls: { $select: { "Address.City": 0, Address: 0 } } } as never);
    await suppliers.query({ controls: { $select: { Address: 0, "Address.City": 0 } } } as never);
    const select = `$select=ID,Name,Concurrency`;
    expect(f.net.urls()).toEqual([
      expect.stringContaining(select),
      expect.stringContaining(select),
    ]);
    expect(f.net.urls().join()).not.toContain("Address");
  });

  it("reads without a limit when asked to", async () => {
    const unlimited = customers([v2Rows([])], { queryLimit: 0 });
    await unlimited.client.query();
    expect(unlimited.net.urls()).toEqual([`${NORTHWIND_V2}/Customers`]);
  });

  it("limits a set that declares no $top all the same, and keeps the skip and limit the service ignores", async () => {
    // v4-features Orders declares neither $top nor $skip: advisory, as on SAP Gateway. A service
    // that ignores them ignores both (Gateway, SADL): the whole set comes back.
    const rows = [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }, { id: "5" }];
    const fixture = features([v4Rows([]), v4Rows(rows)]);
    const client = clientOf(fixture, "Orders", "Order");
    await client.query({ filter: { status: "open" } });
    const limited = await client.query({
      filter: { status: "open" },
      controls: { $limit: 2, $skip: 2 },
    });
    expect(fixture.net.urls()).toEqual([
      `/odata/v4/features/Orders?$top=${DEFAULT_QUERY_LIMIT}&$filter=status eq 'open'`,
      "/odata/v4/features/Orders?$top=2&$skip=2&$filter=status eq 'open'",
    ]);
    expect(limited).toEqual([{ id: "3" }, { id: "4" }]);
  });

  it("answers the number of matching rows for $count, as /query does", async () => {
    const { client, net } = customers([text("7")]);
    const count = await client.query({
      filter: { Country: "Germany" },
      controls: { $count: true },
    });
    expect(count).toBe(7);
    expect(net.urls()).toEqual([`${NORTHWIND_V2}/Customers/$count?$filter=Country eq 'Germany'`]);
  });

  it("expands relations asked for with $with", async () => {
    const fixture = northwindV2([
      v2Rows([{ OrderID: 10248, Customer: { CustomerID: "VINET", CompanyName: "Vins" } }]),
    ]);
    const rows = await clientOf(fixture, "Orders", "Order").query({
      controls: { $with: [{ name: "Customer" }], $limit: 1 },
    });
    expect(rows).toEqual([
      { OrderID: 10248, Customer: { CustomerID: "VINET", CompanyName: "Vins" } },
    ]);
    expect(fixture.net.urls()).toEqual([`${NORTHWIND_V2}/Orders?$top=1&$expand=Customer`]);
  });

  it("reads every field for an empty $select, at every level, as a Moost server does", async () => {
    for (const $select of [[], {}]) {
      const rows = () => json({ value: [], "@odata.count": 0 });
      const fixture = northwindV4([rows(), rows(), json({ OrderID: 1 }), rows()]);
      const client = clientOf(fixture, "Orders", "Order");
      await client.query({ controls: { $select } } as never);
      await client.pages({ controls: { $select } } as never, 1, 5);
      await client.one(1, { controls: { $select } } as never);
      await client.query({
        controls: { $with: [{ name: "Customer", controls: { $select } }] },
      } as never);
      expect(fixture.net.urls().map((url) => url.replace(`${NORTHWIND_V4}/`, ""))).toEqual([
        "Orders?$top=1000",
        "Orders?$top=5&$orderby=OrderID asc&$count=true",
        "Orders(OrderID=1)",
        "Orders?$top=1000&$expand=Customer",
      ]);
    }
  });

  it("sends a $with of five levels, one more than a Moost server takes over HTTP", async () => {
    const fixture = northwindV4([v4Rows([])]);
    type Entry = { name: string; controls?: { $with: Entry[] } };
    const names = ["Order", "Order_Details", "Order", "Order_Details", "Order"];
    const $with = names.reduceRight<Entry[]>(
      (inner, name) => [inner.length > 0 ? { name, controls: { $with: inner } } : { name }],
      [],
    );
    await clientOf(fixture, "Order_Details", "Order_Detail").query({ controls: { $with } });
    expect(fixture.net.urls()[0]).toContain(
      "$expand=Order($expand=Order_Details($expand=Order($expand=Order_Details($expand=Order))))",
    );
  });

  it("expands a relation without a foreign key the same way, with its options on v4", async () => {
    const fixture = northwindV4([
      v4Rows([{ CustomerID: "ALFKI", Orders: [{ OrderID: 10643, ShipCountry: "Germany" }] }]),
    ]);
    const rows = await clientOf(fixture, "Customers", "Customer").query({
      controls: {
        $select: ["CustomerID"],
        $with: [
          {
            name: "Orders",
            filter: { ShipCountry: "Germany" },
            controls: { $select: ["ShipCountry"] },
          },
        ],
        $limit: 1,
      },
    });
    expect(rows).toEqual([{ CustomerID: "ALFKI", Orders: [{ ShipCountry: "Germany" }] }]);
    expect(fixture.net.urls()).toEqual([
      `${NORTHWIND_V4}/Customers?$top=1&$select=CustomerID` +
        "&$expand=Orders($filter=ShipCountry eq 'Germany';$select=ShipCountry,OrderID)",
    ]);
  });

  it("answers a relation whose filter can never match empty on every row, as the Moost server does", async () => {
    const fixture = northwindV4([
      v4Rows([{ CustomerID: "ALFKI" }, { CustomerID: "ANATR" }]),
      v4Rows([{ OrderID: 10248, Employee: { EmployeeID: 5, LastName: "Buchanan" } }]),
    ]);
    const nothing = { $in: [] };
    const rows = await clientOf(fixture, "Customers", "Customer").query({
      controls: {
        $select: ["CustomerID"],
        $with: [{ name: "Orders", filter: { EmployeeID: nothing } }],
        $limit: 2,
      },
    });
    expect(rows).toEqual([
      { CustomerID: "ALFKI", Orders: [] },
      { CustomerID: "ANATR", Orders: [] },
    ]);
    const [order] = await clientOf(fixture, "Orders", "Order").query({
      controls: {
        $select: ["OrderID"],
        $with: [
          { name: "Customer", filter: { CustomerID: nothing } },
          { name: "Employee", controls: { $select: ["LastName"] } },
        ],
        $limit: 1,
      },
    });
    expect(order).toEqual({
      OrderID: 10248,
      Customer: null,
      Employee: { LastName: "Buchanan" },
    });
    // The relation is left out of the request; nothing like `$filter=false` is sent.
    expect(fixture.net.urls()).toEqual([
      `${NORTHWIND_V4}/Customers?$top=2&$select=CustomerID`,
      `${NORTHWIND_V4}/Orders?$top=1&$select=OrderID&$expand=Employee($select=LastName,EmployeeID)`,
    ]);
  });

  it("refuses a filter or sort of a relation on OData v2 with 400 NOT_SUPPORTED, as the Moost server does", async () => {
    const { client, net } = customers([]);
    for (const relation of [
      { name: "Orders", filter: { ShipCountry: "Germany" } },
      { name: "Orders", controls: { $sort: { OrderDate: -1 } } },
      // One that can never match is filtered all the same.
      { name: "Orders", filter: { EmployeeID: { $in: [] } } },
    ]) {
      const error = (await rejection(() =>
        client.query({ controls: { $with: [relation] } }),
      )) as ClientError;
      expect(error, JSON.stringify(relation)).toBeInstanceOf(ClientError);
      expect(error.status).toBe(400);
      expect(error.body.code).toBe("NOT_SUPPORTED");
      expect(error.errors).toEqual([
        { path: "Orders", message: error.message, code: "NOT_SUPPORTED" },
      ]);
    }
    expect(net.calls).toEqual([]);
  });

  it("asks the related set for a filter on a to-one relation, with the signal and locale of the read", async () => {
    const answer = [
      { OrderID: 1, Customer: { CustomerID: "ALFKI", Country: "Germany" } },
      { OrderID: 2, Customer: { CustomerID: "VINET", Country: "France" } },
    ];
    const $with = [{ name: "Customer", filter: { Country: "Germany" } }];
    for (const [make, rows, root] of [
      [northwindV2, v2Rows, NORTHWIND_V2],
      [northwindV4, v4Rows, NORTHWIND_V4],
    ] as const) {
      const fixture = make([rows(answer), rows([{ CustomerID: "ALFKI" }]), rows(answer)]);
      const client = clientOf(fixture, "Orders", "Order", { locale: () => "de" });
      const controller = new AbortController();
      const { signal } = controller;
      expect(await client.query({ controls: { $with } }, { signal })).toEqual([
        answer[0],
        { OrderID: 2, Customer: null },
      ]);
      expect(fixture.net.urls()[1]).toBe(
        `${root}/Customers?$filter=(Country eq 'Germany' and (CustomerID eq 'ALFKI' or CustomerID eq 'VINET'))&$select=CustomerID`,
      );
      expect(fixture.net.calls[1]!.signal).toBe(signal);
      expect(fixture.net.calls[1]!.headers["accept-language"]).toBe("de");
      // A question the service does not answer fails the read.
      await expect(client.query({ controls: { $with } })).rejects.toBeInstanceOf(Error);
    }
  });

  it("passes the abort signal and the locale on", async () => {
    const controller = new AbortController();
    let locale: string | undefined = "de";
    const { client, net } = customers([v2Rows([]), v2Rows([])], { locale: () => locale });
    await client.query(undefined, { signal: controller.signal });
    expect(net.calls[0]!.signal).toBe(controller.signal);
    expect(net.calls[0]!.headers["accept-language"]).toBe("de");

    locale = undefined;
    await client.query();
    expect(net.calls[1]!.headers).not.toHaveProperty("accept-language");
  });

  it("leaves a language the call defaults already name alone", async () => {
    const { client, net } = customers([v2Rows([])], {
      locale: "de",
      call: { headers: { "accept-language": "fr", "x-app": "1" } },
    });
    await client.query();
    expect(net.calls[0]!.headers["accept-language"]).toBe("fr");
    expect(net.calls[0]!.headers["x-app"]).toBe("1");
  });
});

const capabilities = (fixture: Fixture) => fixture.model.entitySets.Order_Details!.capabilities;

/** The `$orderby` of each call so far (`undefined`: none). */
const orderings = (net: Fixture["net"]) =>
  net.urls().map((url) => /[?&]\$orderby=([^&]*)/.exec(url)?.[1]);

/**
 * The order of a read is the one an atscript-db backend over the same service produces.
 *
 * The atscript-db core (`db/src/table/db-readable.ts`, `_withPkTieBreak`): "The primary-key
 * fields the `$sort` leaves out are appended in declaration order, in the direction of the LAST
 * `$sort` key. Unchanged when there is no `$sort` (no order is imposed), when the `$sort` already
 * names every field of the primary key […] and on grouped / aggregate / `$count` reads. Search
 * […] relevance is never touched: the key is appended only to an explicit `$sort`."
 *
 * moost-db (`as-db-readable.controller.ts`, `_pagesOrder`): "The `/pages` read without a `$sort`:
 * ordered by the primary key, ascending […]. A request with `$sort` keeps it (the core appends
 * the primary key as the tie-breaker) […]. Only the plain read: text / vector search keep their
 * relevance order."
 */
describe("the order of a read", () => {
  const details = (script: Reply[], adjust?: (fixture: Fixture) => void) => {
    const fixture = northwindV2(script);
    adjust?.(fixture);
    return { ...fixture, client: clientOf(fixture, "Order_Details", "Order_Detail") };
  };
  const page = (count: number) => Array.from({ length: count }, () => v2Rows([], 0));
  const rows = (count: number) => Array.from({ length: count }, () => v2Rows([]));

  it("without a sort: a page comes in key order, ascending; any other read is not ordered", async () => {
    const { client, net } = details([...page(1), ...rows(3), text("3")]);
    await client.pages({}, 2, 5);
    await client.query();
    await client.query({ controls: { $limit: 5 } });
    await client.query({ controls: { $skip: 5, $limit: 5 } });
    await client.count();
    expect(net.urls()).toEqual([
      `${NORTHWIND_V2}/Order_Details?$top=5&$skip=5&$orderby=OrderID asc,ProductID asc&$inlinecount=allpages`,
      `${NORTHWIND_V2}/Order_Details?$top=1000`,
      `${NORTHWIND_V2}/Order_Details?$top=5`,
      `${NORTHWIND_V2}/Order_Details?$top=5&$skip=5`,
      `${NORTHWIND_V2}/Order_Details/$count`,
    ]);
  });

  it("with a sort: the key follows in the direction of the last sort key", async () => {
    const { client, net } = details([...page(4), ...rows(2)]);
    await client.pages({ controls: { $sort: { Quantity: 1 } } });
    await client.pages({ controls: { $sort: { Quantity: -1 } } });
    await client.pages({ controls: { $sort: { Quantity: -1, UnitPrice: 1 } } });
    await client.pages({ controls: { $sort: { Quantity: 1, UnitPrice: -1 } } });
    // The core appends the tie-breaker to every sorted row read, paged or not.
    await client.query({ controls: { $sort: { Discount: -1 } } });
    await client.query({ controls: { $sort: { Discount: -1 }, $limit: 5 } });
    expect(orderings(net)).toEqual([
      "Quantity asc,OrderID asc,ProductID asc",
      "Quantity desc,OrderID desc,ProductID desc",
      "Quantity desc,UnitPrice asc,OrderID asc,ProductID asc",
      "Quantity asc,UnitPrice desc,OrderID desc,ProductID desc",
      "Discount desc,OrderID desc,ProductID desc",
      "Discount desc,OrderID desc,ProductID desc",
    ]);
  });

  it("with a sort naming part of the key: the rest follows, in key order and the last direction", async () => {
    const { client, net } = details(page(4));
    await client.pages({ controls: { $sort: { ProductID: -1 } } });
    await client.pages({ controls: { $sort: { ProductID: 1, Quantity: -1 } } });
    await client.pages({ controls: { $sort: { Quantity: -1, OrderID: 1 } } });
    await client.pages({ controls: { $sort: { OrderID: -1, Quantity: 1 } } });
    expect(orderings(net)).toEqual([
      "ProductID desc,OrderID desc",
      "ProductID asc,Quantity desc,OrderID desc",
      "Quantity desc,OrderID asc,ProductID asc",
      "OrderID desc,Quantity asc,ProductID asc",
    ]);
  });

  it("with a sort naming the whole key: nothing is added", async () => {
    const { client, net } = details(page(3));
    await client.pages({ controls: { $sort: { ProductID: -1, OrderID: 1 } } });
    await client.pages({ controls: { $sort: { OrderID: -1, Quantity: 1, ProductID: 1 } } });
    await client.pages({ controls: { $sort: { OrderID: 1, ProductID: 1, Quantity: -1 } } });
    expect(orderings(net)).toEqual([
      "ProductID desc,OrderID asc",
      "OrderID desc,Quantity asc,ProductID asc",
      "OrderID asc,ProductID asc,Quantity desc",
    ]);
  });

  it("with a single key: the same rule", async () => {
    const { client, net } = customers([...page(3), ...rows(1)]);
    await client.pages();
    await client.pages({ controls: { $sort: { Country: -1 } } });
    await client.pages({ controls: { $sort: { CustomerID: -1 } } });
    await client.query({ controls: { $sort: { Country: 1, City: -1 } } });
    expect(orderings(net)).toEqual([
      "CustomerID asc",
      "Country desc,CustomerID desc",
      "CustomerID desc",
      "Country asc,City desc,CustomerID desc",
    ]);
  });

  it("a free-text search keeps the order of the service unless a sort is given", async () => {
    // Free-text search is on for a v4 entity set unless the service restricts it.
    const fixture = northwindV4([v4Rows([], 0), v4Rows([], 0), v4Rows([])]);
    const client = clientOf(fixture, "Customers", "Customer");
    await client.pages({ controls: { $search: "alf" } });
    await client.pages({ controls: { $search: "alf", $sort: { Country: -1 } } });
    await client.query({ controls: { $search: "alf", $limit: 5 } });
    expect(orderings(fixture.net)).toEqual([undefined, "Country desc,CustomerID desc", undefined]);
  });

  it("never uses a key property the entity set cannot sort by", async () => {
    const { client, net } = details(page(4), (fixture) => {
      capabilities(fixture).nonSortable = ["ProductID"];
    });
    await client.pages();
    await client.pages({ controls: { $sort: { Quantity: 1 } } });
    await client.pages({ controls: { $sort: { Quantity: -1 } } });
    // The sortable part of the key is in the sort already: nothing is left to add.
    await client.pages({ controls: { $sort: { OrderID: -1 } } });
    expect(orderings(net)).toEqual([
      "OrderID asc",
      "Quantity asc,OrderID asc",
      "Quantity desc,OrderID desc",
      "OrderID desc",
    ]);
  });

  it("adds nothing when the entity set cannot sort at all", async () => {
    const { client, net } = details([...page(1), ...rows(1)], (fixture) => {
      capabilities(fixture).sortable = false;
    });
    await client.pages();
    await client.query({ controls: { $limit: 5 } });
    expect(orderings(net)).toEqual([undefined, undefined]);
  });
});

describe("a sort direction that is neither 1 nor -1", () => {
  const $sort = { CompanyName: "desc" };
  it.each([
    ["query", { $sort }],
    ["pages", { $sort }],
    ["query", { $with: [{ name: "Orders", controls: { $sort: { OrderDate: "desc" } } }] }],
  ] as const)("is refused with 400 before any request, in %s %j", async (call, controls) => {
    const f = northwindV4([]);
    const client = clientOf(f, "Customers", "Customer");

    const error = (await rejection(() => client[call]({ controls } as never))) as ClientError;

    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(400);
    expect(error.body).toMatchObject({ code: "INVALID_QUERY", errors: [{ path: "$sort" }] });
    expect(f.net.calls).toEqual([]);
  });
});

describe("count", () => {
  it("asks /$count with the filter", async () => {
    const { client, net } = customers([text("37")]);
    expect(await client.count({ filter: { Country: { $ne: "Germany" } } })).toBe(37);
    expect(net.urls()).toEqual([`${NORTHWIND_V2}/Customers/$count?$filter=Country ne 'Germany'`]);
  });

  it("counts everything without a filter", async () => {
    const { client, net } = customers([text("91")]);
    expect(await client.count()).toBe(91);
    expect(net.urls()).toEqual([`${NORTHWIND_V2}/Customers/$count`]);
  });
});

describe("pages", () => {
  it("reads one page with the total count and does the paging math", async () => {
    const { client, net } = customers([v2Rows([alfki], 51)]);
    const page: PageResult<Record<string, unknown>> = await client.pages(
      { filter: { Country: "Germany" } },
      2,
      25,
    );
    expect(page).toEqual({
      data: [{ CustomerID: "ALFKI", CompanyName: "Alfreds Futterkiste" }],
      page: 2,
      itemsPerPage: 25,
      pages: 3,
      count: 51,
    });
    expect(net.urls()).toEqual([
      `${NORTHWIND_V2}/Customers?$top=25&$skip=25&$filter=Country eq 'Germany'` +
        "&$orderby=CustomerID asc&$inlinecount=allpages",
    ]);
  });

  it("defaults to page 1 of 10 rows and repairs a page or size that is none", async () => {
    const { client, net } = customers([v2Rows([], 0), v2Rows([], 5)]);
    expect(await client.pages()).toEqual({
      data: [],
      page: 1,
      itemsPerPage: 10,
      pages: 0,
      count: 0,
    });
    expect(await client.pages({}, 0, -3)).toMatchObject({ page: 1, itemsPerPage: 10, pages: 1 });
    expect(net.urls()).toEqual([
      `${NORTHWIND_V2}/Customers?$top=10&$orderby=CustomerID asc&$inlinecount=allpages`,
      `${NORTHWIND_V2}/Customers?$top=10&$orderby=CustomerID asc&$inlinecount=allpages`,
    ]);
  });

  it("asks an OData v4 service for $count=true", async () => {
    const fixture = northwindV4([v4Rows([{ CustomerID: "ALFKI" }], 91)]);
    const page = await clientOf(fixture, "Customers", "Customer").pages({}, 3, 20);
    expect(page).toMatchObject({ page: 3, itemsPerPage: 20, pages: 5, count: 91 });
    expect(fixture.net.urls()).toEqual([
      `${NORTHWIND_V4}/Customers?$top=20&$skip=40&$orderby=CustomerID asc&$count=true`,
    ]);
  });

  it("pages a set that cannot count by the rows known: one row more tells of a next page", async () => {
    // CustomerSet is sap:countable="false".
    const [one, two, three] = ["1", "2", "3"].map((CustomerId) => ({ CustomerId }));
    const fixture = gateway([v2Rows([one!, two!, three!]), v2Rows([three!]), v2Rows([])]);
    const client = clientOf(fixture, "CustomerSet", "Customer");
    expect(await client.pages({}, 1, 2)).toEqual({
      data: [one, two],
      page: 1,
      itemsPerPage: 2,
      pages: 2,
      count: 3,
    });
    expect(await client.pages({}, 2, 2)).toMatchObject({ data: [three], pages: 2, count: 3 });
    expect(await client.pages({}, 1, 2)).toMatchObject({ data: [], pages: 0, count: 0 });
    expect(fixture.net.urls().map((url) => url.split("?")[1])).toEqual([
      "$top=3&$orderby=CustomerId asc",
      "$top=3&$skip=2&$orderby=CustomerId asc",
      "$top=3&$orderby=CustomerId asc",
    ]);
    // The number of rows itself stays the service's to tell.
    await expect(client.count()).rejects.toMatchObject({
      status: 400,
      errors: [{ code: "NOT_COUNTABLE" }],
    });
  });

  it("asks /$count for the total when the service answers the page without one (the engine's read)", async () => {
    // A v2 answer to $inlinecount=allpages with no __count.
    const { client, net } = customers([v2Rows([alfki]), text("91")]);
    const page = await client.pages({ filter: { Country: "Germany" } }, 2, 10);
    expect(page).toEqual({
      data: [{ CustomerID: "ALFKI", CompanyName: "Alfreds Futterkiste" }],
      page: 2,
      itemsPerPage: 10,
      pages: 10,
      count: 91,
    });
    expect(net.urls()).toEqual([
      `${NORTHWIND_V2}/Customers?$top=10&$skip=10&$filter=Country eq 'Germany'` +
        "&$orderby=CustomerID asc&$inlinecount=allpages",
      `${NORTHWIND_V2}/Customers/$count?$filter=Country eq 'Germany'`,
    ]);
  });

  it("refuses $skip / $limit next to the page, as /pages does", async () => {
    const { client, net } = customers([]);
    const error = await rejection(() => client.pages({ controls: { $limit: 5 } }));
    expect((error as ClientError).status).toBe(400);
    expect((error as ClientError).body.code).toBe("INVALID_QUERY");
    expect((error as ClientError).errors[0]!.path).toBe("$page");
    expect(net.calls).toEqual([]);
  });
});

describe("draft-enabled entity sets", () => {
  const ROOT = "/odata/v4/notes";
  const ID = "0050568d-1000-1eda-a5f0-000000000001";
  const notes = (script: Reply[]) => {
    const drafts = fixture(model("drafts-v4-synthetic.xml"), ROOT, script);
    return { ...drafts, client: clientOf(drafts, "Notes", "Note") };
  };

  it("list and count the active entities, paged by the app's key", async () => {
    const { client, net } = notes([
      v4Rows([{ ID, IsActiveEntity: true, title: "A" }]),
      v4Rows([], 0),
      text("0"),
    ]);
    expect(await client.query({ filter: { title: "A" } })).toEqual([{ ID, title: "A" }]);
    await client.pages({}, 1, 10);
    await client.count({});
    expect(net.urls()).toEqual([
      `${ROOT}/Notes?$top=${DEFAULT_QUERY_LIMIT}&$filter=(title eq 'A' and IsActiveEntity eq true)`,
      `${ROOT}/Notes?$top=10&$filter=IsActiveEntity eq true&$orderby=ID asc&$count=true`,
      `${ROOT}/Notes/$count?$filter=IsActiveEntity eq true`,
    ]);
  });

  it("read the active entity by the app's key, which has no IsActiveEntity", async () => {
    const { client, net } = notes([json({ ID, IsActiveEntity: true, title: "Active" })]);
    expect(await client.one(ID)).toEqual({ ID, title: "Active" });
    expect(net.urls()).toEqual([`${ROOT}/Notes(ID=${ID},IsActiveEntity=true)`]);
  });
});

describe("one", () => {
  it("reads one entity by the value of a single key", async () => {
    const { client, net } = customers([json({ d: alfki })]);
    expect(await client.one("ALFKI")).toEqual({
      CustomerID: "ALFKI",
      CompanyName: "Alfreds Futterkiste",
    });
    expect(net.urls()).toEqual([`${NORTHWIND_V2}/Customers(CustomerID='ALFKI')`]);
  });

  it("writes the key by its Edm type, whatever form the id has", async () => {
    const fixture = northwindV2([json({ d: { OrderID: 10248 } }), json({ d: { OrderID: 10248 } })]);
    const client = clientOf(fixture, "Orders", "Order");
    // A route parameter is a string; the key is an Edm.Int32.
    await client.one("10248");
    await client.one({ OrderID: 10248 });
    expect(fixture.net.urls()).toEqual([
      `${NORTHWIND_V2}/Orders(OrderID=10248)`,
      `${NORTHWIND_V2}/Orders(OrderID=10248)`,
    ]);
  });

  it("reads by a composite key object, with $select and $with", async () => {
    const fixture = northwindV2([json({ d: { OrderID: 10248, ProductID: 11, Quantity: 12 } })]);
    const client = clientOf(fixture, "Order_Details", "Order_Detail");
    const row = await client.one({ OrderID: 10248, ProductID: 11 }, {
      controls: { $select: ["Quantity"], $with: [{ name: "Product" }], $actions: true },
    } as never);
    expect(row).toEqual({ OrderID: 10248, ProductID: 11, Quantity: 12 });
    expect(fixture.net.urls()).toEqual([
      `${NORTHWIND_V2}/Order_Details(OrderID=10248,ProductID=11)?$select=Quantity,OrderID,ProductID,Product&$expand=Product`,
    ]);
  });

  it("resolves null for an entity that does not exist, as Client.one does on a 404", async () => {
    const { client } = customers([
      json({ error: { code: "", message: { lang: "en", value: "Not found" } } }, { status: 404 }),
    ]);
    expect(await client.one("NOPE")).toBeNull();
  });

  it("refuses a scalar id for a composite key, and an incomplete key object", async () => {
    const fixture = northwindV2([]);
    const client = clientOf(fixture, "Order_Details", "Order_Detail");
    const scalar = (await rejection(() => client.one(10248))) as ClientError;
    expect(scalar).toBeInstanceOf(ClientError);
    expect(scalar.status).toBe(400);
    expect(scalar.body.code).toBe("INVALID_QUERY");
    expect(scalar.message).toBe(
      "Order_Details is identified by OrderID, ProductID: pass an object with these properties",
    );

    const partial = (await rejection(() => client.one({ OrderID: 10248 }))) as ClientError;
    expect(partial.status).toBe(400);
    expect(partial.body).toMatchObject({
      code: "INVALID_QUERY",
      errors: [{ path: "ProductID", code: "INVALID_KEY" }],
    });
    expect(fixture.net.calls).toEqual([]);
  });
});

describe("the queries atscript-ui sends", () => {
  it('serves a table page in the "sap" dialect: filters, date period, sort, $select, $search', async () => {
    const fixture = gateway([v2Rows([], 0)], undefined, "sap");
    const { net } = fixture;
    const client = clientOf(fixture, "OrderSet", "Order");
    const def = createTableDef(await client.meta());
    const query = buildTableQuery({
      visibleColumnPaths: ["OrderId", "CustomerId", "NetAmount"],
      sorters: [{ field: "OrderDate", direction: "desc" }],
      filters: {
        CustomerId: [{ type: "eq", value: ["C1"] }],
        Country: [
          { type: "eq", value: ["DE"] },
          { type: "eq", value: ["FR"] },
        ],
        Status: [{ type: "contains", value: ["a"] }],
        OrderDate: [{ type: "eq", value: ["2024-01-31"] }],
        PostingPeriod: [{ type: "notNull", value: [] }],
      },
      encodeCondition: createColumnValueEncoder(def.columns),
      search: "bike",
      includeActions: true,
    });
    expect(query.controls).toMatchObject({ $actions: true, $search: "bike" });

    await client.pages(query, 2, 25);
    expect(net.urls()).toEqual([
      `${GATEWAY_ROOT}/OrderSet?$top=25&$skip=25` +
        "&$filter=(CustomerId eq 'C1' and (Country eq 'DE' or Country eq 'FR')" +
        " and substringof('a',Status)" +
        " and (OrderDate ge datetime'2024-01-31T00:00:00' and OrderDate lt datetime'2024-02-01T00:00:00')" +
        " and (PostingPeriod ne '' and PostingPeriod ne null))" +
        // The currency of the selected amount comes along; the key is always there.
        "&$select=OrderId,CustomerId,NetAmount,Currency" +
        "&search=bike&$orderby=OrderDate desc,OrderId desc&$inlinecount=allpages",
    ]);
  });

  // What atscript-ui sends for "starts with", "ends with" and "contains": `/^x/i`, `/x$/i`, `/x/i`.
  const patterns = () =>
    buildTableQuery({
      visibleColumnPaths: [],
      sorters: [],
      filters: {
        CompanyName: [
          { type: "starts", value: ["Al"] },
          { type: "ends", value: ["GmbH"] },
          { type: "contains", value: ["O'Neil (x)"] },
        ],
        City: [{ type: "ne", value: ["Berlin"] }],
      },
    });

  it('serves the pattern conditions in the "sap" dialect: case-sensitive, as written', async () => {
    const v2 = northwindV2([v2Rows([], 0)], undefined, "sap");
    await clientOf(v2, "Customers", "Customer").pages(patterns());
    expect(v2.net.urls()).toEqual([
      `${NORTHWIND_V2}/Customers?$top=10` +
        "&$filter=((startswith(CompanyName,'Al') or endswith(CompanyName,'GmbH')" +
        " or substringof('O''Neil (x)',CompanyName)) and City ne 'Berlin')" +
        "&$orderby=CustomerID asc&$inlinecount=allpages",
    ]);

    const v4 = northwindV4([v4Rows([], 0)], undefined, "sap");
    await clientOf(v4, "Customers", "Customer").pages(patterns());
    expect(v4.net.urls()).toEqual([
      `${NORTHWIND_V4}/Customers?$top=10` +
        "&$filter=((startswith(CompanyName,'Al') or endswith(CompanyName,'GmbH')" +
        " or contains(CompanyName,'O''Neil (x)')) and City ne 'Berlin')" +
        "&$orderby=CustomerID asc&$count=true",
    ]);
  });

  it('upper-cases the term for an upper-case-only field in the "sap" dialect', async () => {
    // OrderId is sap:display-format="UpperCase"; Status is not.
    const fixture = gateway([v2Rows([], 0)], undefined, "sap");
    const query = buildTableQuery({
      visibleColumnPaths: [],
      sorters: [],
      filters: {
        CustomerId: [{ type: "eq", value: ["C1"] }],
        OrderId: [{ type: "starts", value: ["45ab"] }],
        Status: [{ type: "starts", value: ["ab"] }],
      },
    });
    await clientOf(fixture, "OrderSet", "Order").pages(query);
    expect(fixture.net.urls()).toEqual([
      `${GATEWAY_ROOT}/OrderSet?$top=10` +
        "&$filter=(CustomerId eq 'C1' and startswith(OrderId,'45AB') and startswith(Status,'ab'))" +
        "&$orderby=OrderId asc&$inlinecount=allpages",
    ]);
  });

  it('serves the pattern conditions in the "standard" dialect: tolower() on both sides', async () => {
    const v2 = northwindV2([v2Rows([], 0)], undefined, "standard");
    await clientOf(v2, "Customers", "Customer").pages(patterns());
    expect(v2.net.urls()).toEqual([
      `${NORTHWIND_V2}/Customers?$top=10` +
        "&$filter=((startswith(tolower(CompanyName),tolower('Al'))" +
        " or endswith(tolower(CompanyName),tolower('GmbH'))" +
        " or substringof(tolower('O''Neil (x)'),tolower(CompanyName))) and City ne 'Berlin')" +
        "&$orderby=CustomerID asc&$inlinecount=allpages",
    ]);

    const v4 = northwindV4([v4Rows([], 0)], undefined, "standard");
    await clientOf(v4, "Customers", "Customer").pages(patterns());
    expect(v4.net.urls()).toEqual([
      `${NORTHWIND_V4}/Customers?$top=10` +
        "&$filter=((startswith(tolower(CompanyName),tolower('Al'))" +
        " or endswith(tolower(CompanyName),tolower('GmbH'))" +
        " or contains(tolower(CompanyName),tolower('O''Neil (x)'))) and City ne 'Berlin')" +
        "&$orderby=CustomerID asc&$count=true",
    ]);
  });

  it("takes the dialect the service picked from its metadata when none is given", async () => {
    // Northwind is no SAP service: "standard". The Gateway model is one: "sap".
    const query = buildTableQuery({
      visibleColumnPaths: [],
      sorters: [],
      filters: { CompanyName: [{ type: "starts", value: ["Al"] }] },
    });
    const northwind = northwindV2([v2Rows([], 0)]);
    expect(northwind.service.context.dialect.caseInsensitive).toBe("tolower");
    await clientOf(northwind, "Customers", "Customer").pages(query);
    expect(northwind.net.urls()[0]).toContain("startswith(tolower(CompanyName),tolower('Al'))");
    expect(gateway().service.context.dialect.caseInsensitive).toBe("ignore");
  });

  it("refuses a free-form regular expression with a 400 naming the field", async () => {
    const { client, net } = customers([]);
    const query = buildTableQuery({
      visibleColumnPaths: [],
      sorters: [],
      filters: { CompanyName: [{ type: "regex", value: ["^A.+z$"] }] },
    });
    const error = (await rejection(() => client.pages(query))) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(400);
    expect(error.body.code).toBe("INVALID_QUERY");
    expect(error.errors).toEqual([
      { path: "CompanyName", message: error.message, code: "UNSUPPORTED_REGEX" },
    ]);
    expect(net.calls).toEqual([]);
  });

  it("sends a read without the filter the entity set declares mandatory; a 400 stays readable", async () => {
    // OrderSet is sap:requires-filter and CustomerId is required in the filter: advisory.
    const message = "Specify a customer";
    const { client, net } = orders([
      v2Rows([], 0),
      json(
        { error: { code: "ZORDERS/001", message: { lang: "en", value: message } } },
        { status: 400 },
      ),
    ]);
    expect(await client.pages({})).toMatchObject({ data: [], count: 0 });
    const error = (await rejection(() =>
      client.query({ filter: { Country: "DE" } }),
    )) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(400);
    expect(error.message).toBe(message);
    expect(error.body.code).toBe("INVALID_QUERY");
    // The service's code (an SAP message id) stays, on the entry at "".
    expect(error.errors).toEqual([{ path: "", message, code: "ZORDERS/001" }]);
    expect(net.urls()).toHaveLength(2);
  });
});

describe("what is not supported", () => {
  const operations: [string, (client: ODataClient) => Promise<unknown>][] = [
    ["geoSearch", (client) => client.geoSearch([4.9, 52.4])],
    ["geoPages", (client) => client.geoPages([4.9, 52.4])],
    ["actionOnQuery", (client) => client.actionOnQuery("release", {})],
    ["countActionTarget", (client) => client.countActionTarget("release", {})],
  ];

  it.each(operations)(
    "%s rejects with a 400 NOT_SUPPORTED ClientError and makes no call",
    async (name, run) => {
      const { client, net } = customers([]);
      const error = await rejection(() => run(client));
      expect(error).toBeInstanceOf(ClientError);
      expect((error as ClientError).status).toBe(400);
      expect((error as ClientError).body).toEqual({
        message: `"${name}" is not supported on the OData entity set "Customers"`,
        statusCode: 400,
        code: "NOT_SUPPORTED",
        errors: [],
      });
      expect(net.calls).toEqual([]);
    },
  );

  it("makes atscript-ui's distinct-values picker decline", async () => {
    const { client } = customers([]);
    const error = await rejection(() => distinctPager(client, "Country")("Ger", 1, 50));
    expect(isPickerDeclined(error)).toBe(true);
  });

  it("answers what Client answers for a backend that declares no actions", async () => {
    const { client, net } = customers([]);
    expect(await client.availableActions("ALFKI")).toEqual({ actions: [] });
    expect(await client.getActionForm("release")).toBeNull();
    expect(await client.getActionFormTexts("release")).toBeUndefined();
    const error = await rejection(() => client.action("release", [{ CustomerID: "X" }]));
    expect(error).toBeInstanceOf(ActionNotFoundError);
    expect(net.calls).toEqual([]);
  });

  it("advertises none of it in the metadata, only the reads and the writes the service allows", async () => {
    const { client } = customers([]);
    const meta = await client.meta();
    expect(Object.keys(meta.crud).toSorted()).toEqual([
      "insert",
      "one",
      "pages",
      "query",
      "remove",
      "replace",
      "update",
    ]);
    expect(meta.actions).toEqual([]);
    expect(meta.aggregateFns).toEqual([]);
    expect(meta.geoSearchable).toBe(false);
  });
});

describe("meta and validator", () => {
  it("builds the metadata once and hands the same object to every caller", async () => {
    const { client, net } = customers([]);
    expect(client.metaEtag()).toBeUndefined();
    const first = client.meta();
    expect(client.meta()).toBe(first);
    const meta = await first;
    expect(meta.primaryKeys).toEqual(["CustomerID"]);
    expect(client.metaEtag()).toMatch(/^W\/"meta-[0-9a-f]{16}"$/);
    // Nothing is fetched for it, so there is no store to revalidate through.
    expect(client.metaStore).toBeUndefined();
    expect(net.calls).toEqual([]);
  });

  it("gives equal metadata the same ETag and different metadata another one", async () => {
    const fixture = northwindV2();
    const a = clientOf(fixture, "Customers", "Customer");
    const b = clientOf(fixture, "Customers", "Customer", { locale: "de" });
    const other = clientOf(fixture, "Orders", "Order");
    await Promise.all([a.meta(), b.meta(), other.meta()]);
    expect(a.metaEtag()).toBe(b.metaEtag());
    expect(other.metaEtag()).not.toBe(a.metaEtag());
  });

  it("rebuilds the metadata after invalidateMeta, picking up an enriched type", async () => {
    const { client, types } = customers([empty(200)]);
    const before = await client.meta();
    const etag = client.metaEtag();
    types.Customer!.metadata.set("meta.label", "Business partner");
    expect(await client.meta()).toBe(before);

    client.invalidateMeta();
    expect(client.metaEtag()).toBeUndefined();
    const after = await client.meta();
    expect(after).not.toBe(before);
    expect(after.type.metadata["meta.label"]).toBe("Business partner");
    expect(client.metaEtag()).not.toBe(etag);
  });

  it("rejects, and tries again next time, when the metadata cannot be built", async () => {
    const fixture = northwindV2();
    const client = clientOf(fixture, "Nowhere", "Customer");
    const error = await rejection(() => client.meta());
    expect((error as Error).message).toBe('The service model has no entity set "Nowhere"');
    expect(client.metaEtag()).toBeUndefined();
    await expect(client.meta()).rejects.toThrow(/no entity set/);
  });

  it("returns a validator built from the metadata", async () => {
    const { client } = orders([]);
    const validator = await client.getValidator();
    expect(await client.getValidator()).toBe(validator);
    expect([...validator.navFields]).toContain("Items");
    expect(validator.flatMap.has("NetAmount")).toBe(true);

    expect(() =>
      validator.validate({ OrderId: "4500000001", CustomerId: "C1", Country: "DE" }, "insert"),
    ).not.toThrow();
    let thrown: unknown;
    try {
      validator.validate({ OrderId: "4500000001", CustomerId: "C1", Country: "GERMANY" }, "insert");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ClientValidationError);
    expect((thrown as ClientValidationError).errors.map((entry) => entry.path)).toEqual([
      "Country",
    ]);
  });

  it("drops the validator with the metadata", async () => {
    const { client } = orders([]);
    const validator = await client.getValidator();
    client.invalidateMeta();
    expect(await client.getValidator()).not.toBe(validator);
  });
});

describe("errors of a read", () => {
  it("maps a service error to a ClientError and a network failure to a TransportError", async () => {
    const { client } = customers([
      json(
        { error: { code: "SY/530", message: { lang: "en", value: "Not authorized" } } },
        { status: 403 },
      ),
      new TypeError("fetch failed"),
    ]);
    const refused = (await rejection(() => client.query())) as ClientError;
    expect(refused).toBeInstanceOf(ClientError);
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ message: "Not authorized", code: "SY/530" });

    const failed = (await rejection(() => client.query())) as TransportError;
    expect(failed).toBeInstanceOf(TransportError);
    expect(failed.aborted).toBe(false);
    expect(failed.url).toBe(`${NORTHWIND_V2}/Customers?$top=1000`);
    expect(failed.method).toBe("GET");
  });
});

describe("Edm.Int64 is a long, and numbers compare by value, as on a Moost server", () => {
  const people = (script: Reply[]) => {
    const f = tripPin(script);
    return { ...f, client: clientOf(f, "People", "Person") };
  };
  it("reads an Int64 as its text, exact beyond 2^53, also where the service sent a number", async () => {
    const { client } = people([
      v4Rows([
        { UserName: "a", Age: "9007199254740993" },
        { UserName: "b", Age: 34 },
      ]),
    ]);

    expect(await client.query({ controls: { $select: ["UserName", "Age"] } } as never)).toEqual([
      { UserName: "a", Age: "9007199254740993" },
      { UserName: "b", Age: "34" },
    ]);
  });

  it("filters a long by an exact integer literal, from text, a safe integer or lenient text", async () => {
    const f = people([v4Rows([]), v4Rows([]), v4Rows([])]);

    await f.client.query({ filter: { Age: { $gt: "9007199254740993" } } } as never);
    await f.client.query({ filter: { Age: 30 } } as never);
    await f.client.query({ filter: { Age: { $in: [" +030 ", "-0"] } } } as never);

    expect(f.net.urls()).toEqual([
      `${TRIPPIN}/People?$top=1000&$filter=Age gt 9007199254740993`,
      `${TRIPPIN}/People?$top=1000&$filter=Age eq 30`,
      `${TRIPPIN}/People?$top=1000&$filter=(Age eq 30 or Age eq 0)`,
    ]);
  });

  it("refuses a long filter value beyond int64 with 400 INVALID_QUERY, before any request", async () => {
    const { client, net } = people([]);
    const error = (await rejection(() =>
      client.query({ filter: { Age: "9223372036854775808" } } as never),
    )) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(400);
    expect(error.body.code).toBe("INVALID_QUERY");
    expect(net.calls).toEqual([]);
  });

  it("refuses a JS number beyond 2^53 for a long with 400 INVALID_QUERY: it is rounded already", async () => {
    const { client, net } = people([]);
    for (const filter of [
      { Age: Number.MAX_SAFE_INTEGER + 1 },
      { Age: { $in: [1, 1e18] } },
      { Age: { $gte: 1e18 } },
    ]) {
      const error = (await rejection(() => client.query({ filter } as never))) as ClientError;
      expect(error, JSON.stringify(filter)).toBeInstanceOf(ClientError);
      expect(error.status).toBe(400);
      expect(error.body.code).toBe("INVALID_QUERY");
    }
    expect(net.calls).toEqual([]);
  });

  it("compares a number field with a numeric string as with the number", async () => {
    const f = northwindV2([v2Rows([]), v2Rows([])]);
    const details = clientOf(f, "Order_Details", "Order_Detail");
    const ordersOf = clientOf(f, "Orders", "Order");

    await ordersOf.query({ filter: { EmployeeID: "5" } } as never);
    await details.query({ filter: { Discount: { $gte: "0.25" } } } as never);

    expect(f.net.urls()).toEqual([
      `${NORTHWIND_V2}/Orders?$top=1000&$filter=EmployeeID eq 5`,
      `${NORTHWIND_V2}/Order_Details?$top=1000&$filter=Discount ge 0.25f`,
    ]);
  });

  it("refuses numeric text no JS number holds on a number field with 400 INVALID_QUERY", async () => {
    const f = northwindV2([]);
    const error = (await rejection(() =>
      clientOf(f, "Order_Details", "Order_Detail").query({
        filter: { Discount: "1e400" },
      } as never),
    )) as ClientError;
    expect(error).toBeInstanceOf(ClientError);
    expect(error.status).toBe(400);
    expect(error.body.code).toBe("INVALID_QUERY");
    expect(f.net.calls).toEqual([]);
  });
});
