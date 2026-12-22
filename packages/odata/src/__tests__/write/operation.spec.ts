import { describe, expect, it } from "vite-plus/test";

import { ODataPayloadError } from "../../codec";

import type { OperationModel, ServiceModel, TypedElement } from "../../edm/model";
import type { ODataResponse, ProtocolContext } from "../../protocol";
import {
  buildOperationRequest,
  planOperation,
  readOperationResponse,
  type OperationSpec,
} from "../../write";
import {
  demoV2,
  featuresV4,
  gatewayV2,
  invoices,
  northwindV2,
  SAP_V2,
  SAP_V4,
  STD_V2,
  STD_V4,
  taskService,
  tripPin,
  writeError,
} from "./helpers";

const GUID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const RUSSELL = { entitySet: "People", key: { UserName: "russellwhyte" } };

/** What a v2 function import call that is not a GET declares, although it has no body. */
const JSON_TYPE = { "Content-Type": "application/json" };

/** The shop service with only the overload of `topCustomers` that takes `arity` parameters. */
function topCustomers(arity: number): ServiceModel {
  const model = structuredClone(featuresV4());
  model.operations = model.operations.filter(
    (op) => op.localName !== "topCustomers" || op.parameters.length === arity,
  );
  return model;
}

const withDialect = (ctx: ProtocolContext, overrides: object): ProtocolContext => ({
  version: ctx.version,
  dialect: { ...ctx.dialect, ...overrides },
});

describe("v4 functions", () => {
  it("are called with GET and their parameters inline", () => {
    for (const ctx of [SAP_V4, STD_V4]) {
      expect(
        buildOperationRequest(
          { operation: "GetNearestAirport", parameters: { lon: -84.42, lat: 33.63 } },
          tripPin(),
          ctx,
        ),
      ).toEqual({ method: "GET", path: "GetNearestAirport(lat=33.63,lon=-84.42)" });
      expect(
        buildOperationRequest({ operation: "GetPersonWithMostFriends" }, tripPin(), ctx),
      ).toEqual({ method: "GET", path: "GetPersonWithMostFriends()" });
    }
  });

  it("are addressed by the name the container exposes them under", () => {
    // The function is `topCustomers`; its import is `TopCustomers`.
    for (const operation of ["TopCustomers", "topCustomers", "demo.shop.v1.topCustomers"]) {
      expect(
        buildOperationRequest({ operation, parameters: { count: 3 } }, topCustomers(1), STD_V4)
          .path,
      ).toBe("TopCustomers(count=3)");
    }
  });

  it("write each parameter as a literal of its type", () => {
    const model = topCustomers(2);
    expect(
      buildOperationRequest(
        { operation: "TopCustomers", parameters: { count: 3, region: "A&B/C" } },
        model,
        STD_V4,
      ).path,
    ).toBe("TopCustomers(count=3,region='A%26B%2FC')");
    expect(
      buildOperationRequest(
        { operation: "TopCustomers", parameters: { count: 3, region: null } },
        model,
        STD_V4,
      ).path,
    ).toBe("TopCustomers(count=3,region=null)");
    // A nullable one left out is null: without it the URL would call another overload.
    expect(
      buildOperationRequest(
        { operation: "TopCustomers", parameters: { count: 3, region: undefined } },
        model,
        STD_V4,
      ).path,
    ).toBe("TopCustomers(count=3,region=null)");
    const missing = writeError(() =>
      planOperation({ operation: "TopCustomers", parameters: { region: "EU" } }, model, STD_V4),
    );
    expect(missing.code).toBe("MISSING_PARAMETER");
    expect(missing.path).toBe("count");
    // One marked optional (`Core.OptionalParameter`) may be left out, although not nullable.
    const optional: ServiceModel = structuredClone(model);
    const count = optional.operations
      .find((op) => op.localName === "topCustomers")!
      .parameters.find((parameter) => parameter.name === "count")!;
    expect(count.nullable).toBe(false);
    count.optional = true;
    expect(
      buildOperationRequest(
        { operation: "TopCustomers", parameters: { region: "EU" } },
        optional,
        STD_V4,
      ).path,
    ).toBe("TopCustomers(region='EU')");
  });

  it("refuse a name several overloads of the same binding share", () => {
    for (const parameters of [{ count: 3 }, { count: 3, region: "EU" }]) {
      const error = writeError(() =>
        planOperation({ operation: "TopCustomers", parameters }, featuresV4(), STD_V4),
      );
      expect(error.code).toBe("AMBIGUOUS_OPERATION");
      expect(error.path).toBe("TopCustomers");
    }
  });

  it("bound to an entity are written behind it by their qualified name, under both presets", () => {
    // RAP answers the bare name with 404.
    const spec: OperationSpec = {
      operation: "GetFriendsTrips",
      parameters: { userName: "ronald o'neil" },
      bound: RUSSELL,
    };
    for (const ctx of [SAP_V4, STD_V4]) {
      expect(buildOperationRequest(spec, tripPin(), ctx)).toEqual({
        method: "GET",
        path: "People(UserName='russellwhyte')/Trippin.GetFriendsTrips(userName='ronald%20o''neil')",
      });
      expect(
        buildOperationRequest(
          { operation: "total", bound: { entitySet: "Orders", key: { id: GUID } } },
          featuresV4(),
          ctx,
        ).path,
      ).toBe(`Orders(id=${GUID})/demo.shop.v1.total()`);
      expect(
        buildOperationRequest(
          { operation: "Trippin.GetFavoriteAirline", bound: RUSSELL },
          tripPin(),
          ctx,
        ).path,
      ).toBe("People(UserName='russellwhyte')/Trippin.GetFavoriteAirline()");
    }
  });

  it("refuse a structured or collection parameter, which has no form in the URL", () => {
    const model: ServiceModel = structuredClone(tripPin());
    const nearest = model.operations.find((op) => op.localName === "GetNearestAirport")!;
    nearest.parameters.push(
      {
        name: "around",
        type: { kind: "complex", name: "Trippin.Location" },
        collection: false,
        nullable: true,
        annotations: {},
      },
      {
        name: "codes",
        type: { kind: "primitive", name: "String" },
        collection: true,
        nullable: true,
        annotations: {},
      },
    );
    const call = (parameters: Record<string, unknown>) =>
      writeError(() =>
        planOperation({ operation: "GetNearestAirport", parameters }, model, STD_V4),
      );
    for (const [parameters, name] of [
      [{ lat: 1, lon: 2, around: { Address: "Main St" } }, "around"],
      [{ lat: 1, lon: 2, codes: ["KJFK"] }, "codes"],
    ] as const) {
      const error = call(parameters);
      expect(error.code).toBe("UNSUPPORTED_PARAMETER");
      expect(error.path).toBe(name);
    }
    // Absent, or null, they are no obstacle.
    expect(
      buildOperationRequest(
        { operation: "GetNearestAirport", parameters: { lat: 1, lon: 2, codes: null } },
        model,
        STD_V4,
      ).path,
    ).toBe("GetNearestAirport(lat=1,lon=2,around=null,codes=null)");
    // A collection is never null: left out, it stays out.
    expect(
      buildOperationRequest(
        { operation: "GetNearestAirport", parameters: { lat: 1, lon: 2 } },
        model,
        STD_V4,
      ).path,
    ).toBe("GetNearestAirport(lat=1,lon=2,around=null)");
  });
});

describe("v4 actions", () => {
  const complete = {
    operation: "CompleteTask",
    parameters: { TaskId: GUID, Comment: "Done", Rating: 5 },
  };

  it("send their parameters as a JSON body, under both presets", () => {
    // RAP answers an action with its parameters in the URL with 404.
    for (const ctx of [SAP_V4, STD_V4]) {
      expect(buildOperationRequest(complete, taskService(), ctx)).toEqual({
        method: "POST",
        path: "CompleteTask",
        body: { TaskId: GUID, Comment: "Done", Rating: 5 },
      });
      expect(buildOperationRequest({ operation: "ResetDataSource" }, tripPin(), ctx)).toEqual({
        method: "POST",
        path: "ResetDataSource",
        body: {},
      });
    }
  });

  it("bound to an entity or to a collection are written behind it by their qualified name", () => {
    const share: OperationSpec = {
      operation: "ShareTrip",
      parameters: { tripId: 7, userName: "scott" },
      bound: RUSSELL,
      etag: 'W/"08D1"',
    };
    // `cancel` is declared twice: on one order (with a reason) and on the collection.
    const orders = { entitySet: "Orders" };
    for (const ctx of [SAP_V4, STD_V4]) {
      expect(buildOperationRequest(share, tripPin(), ctx)).toEqual({
        method: "POST",
        path: "People(UserName='russellwhyte')/Trippin.ShareTrip",
        headers: { "If-Match": 'W/"08D1"' },
        body: { userName: "scott", tripId: 7 },
      });
      expect(
        buildOperationRequest({ operation: "cancel", bound: orders }, featuresV4(), ctx),
      ).toEqual({ method: "POST", path: "Orders/demo.shop.v1.cancel", body: {} });
      expect(
        buildOperationRequest(
          {
            operation: "cancel",
            parameters: { reason: "late" },
            bound: { ...orders, key: { id: GUID } },
          },
          featuresV4(),
          ctx,
        ),
      ).toEqual({
        method: "POST",
        path: `Orders(id=${GUID})/demo.shop.v1.cancel`,
        body: { reason: "late" },
      });
    }
  });

  it("send an empty collection for a null one, and leave out one not given", () => {
    const model = structuredClone(taskService());
    const operation = model.operations.find((op) => op.localName === "CompleteTask")!;
    operation.parameters.push({
      name: "Tags",
      type: { kind: "primitive", name: "String" },
      collection: true,
      nullable: true,
      annotations: {},
    });
    const body = (parameters: Record<string, unknown>) =>
      buildOperationRequest({ operation: "CompleteTask", parameters }, model, STD_V4).body;
    expect(body({ ...complete.parameters, Tags: null })).toEqual({
      ...complete.parameters,
      Tags: [],
    });
    expect(body(complete.parameters)).toEqual(complete.parameters);
  });

  it("encode body parameters by their declared types", () => {
    const model: ServiceModel = structuredClone(taskService());
    const action = model.operations.find((op) => op.localName === "CompleteTask")!;
    action.parameters.push(
      {
        name: "Spent",
        type: { kind: "primitive", name: "Decimal" },
        collection: false,
        nullable: true,
        annotations: {},
      },
      {
        name: "Watchers",
        type: { kind: "primitive", name: "Guid" },
        collection: true,
        nullable: true,
        annotations: {},
      },
    );
    const parameters = { ...complete.parameters, Spent: "12.50", Watchers: [GUID] };
    for (const ctx of [SAP_V4, STD_V4]) {
      expect(
        buildOperationRequest({ operation: "CompleteTask", parameters }, model, ctx).body,
      ).toEqual({ TaskId: GUID, Comment: "Done", Rating: 5, Spent: "12.50", Watchers: [GUID] });
    }
    // A structured parameter of a bound action, and a null for one.
    const bound: ServiceModel = structuredClone(tripPin());
    bound.operations
      .find((op) => op.localName === "ShareTrip")!
      .parameters.push({
        name: "to",
        type: { kind: "complex", name: "Trippin.Location" },
        collection: false,
        nullable: true,
        annotations: {},
      });
    const share = (to: unknown) =>
      buildOperationRequest(
        {
          operation: "ShareTrip",
          parameters: { userName: "scott", tripId: 7, to },
          bound: RUSSELL,
        },
        bound,
        SAP_V4,
      );
    expect(share({ Address: "Main St" })).toEqual({
      method: "POST",
      path: "People(UserName='russellwhyte')/Trippin.ShareTrip",
      body: { userName: "scott", tripId: 7, to: { Address: "Main St" } },
    });
    expect(share(null).body).toEqual({ userName: "scott", tripId: 7, to: null });
  });
});

describe("v2 function imports", () => {
  it("are called at the service root with their HTTP method and typed query parameters", () => {
    const create = {
      operation: "CreateInvoice",
      parameters: { Customer: "ALFKI", Amount: "250.75" },
    };
    expect(buildOperationRequest(create, invoices(), SAP_V2)).toEqual({
      method: "POST",
      path: "CreateInvoice",
      query: [
        ["Customer", "'ALFKI'"],
        ["Amount", "250.75"],
      ],
    });
    expect(buildOperationRequest(create, invoices(), STD_V2).query).toEqual([
      ["Customer", "'ALFKI'"],
      ["Amount", "250.75M"],
    ]);
    expect(
      buildOperationRequest(
        { operation: "GetProductsByRating", parameters: { rating: 4 } },
        demoV2(),
        SAP_V2,
      ),
    ).toEqual({ method: "GET", path: "GetProductsByRating", query: [["rating", "4"]] });
    expect(buildOperationRequest({ operation: "ResetDatabase" }, demoV2(), SAP_V2)).toEqual({
      method: "POST",
      path: "ResetDatabase",
    });
    expect(buildOperationRequest({ operation: "GetOpenOrderCount" }, gatewayV2(), SAP_V2)).toEqual({
      method: "GET",
      path: "GetOpenOrderCount",
    });
  });

  it("take the key of the entity they act on as parameters, at the service root under both presets", () => {
    const order = { entitySet: "OrderSet", key: { OrderId: "4500000001" } };
    const release: OperationSpec = {
      operation: "ReleaseOrder",
      parameters: { Note: "ok" },
      bound: order,
      etag: 'W/"1"',
    };
    const query = [
      ["OrderId", "'4500000001'"],
      ["Note", "'ok'"],
    ];
    // Where OData 2 defines function imports, and where SAP Gateway, UI5 and SAP CAP's adapter
    // call an `sap:action-for` import: the entity is not addressed.
    expect(buildOperationRequest(release, gatewayV2(), STD_V2)).toEqual({
      method: "POST",
      path: "ReleaseOrder",
      query,
      headers: { ...JSON_TYPE, "If-Match": 'W/"1"' },
    });
    expect(buildOperationRequest(release, gatewayV2(), SAP_V2)).toEqual({
      method: "POST",
      path: "ReleaseOrder",
      query,
      headers: { "If-Match": 'W/"1"' },
    });
    for (const ctx of [SAP_V2, STD_V2]) {
      // The same call without naming the entity is the same request.
      const unbound = {
        operation: "ReleaseOrder",
        parameters: { OrderId: "4500000001", Note: "ok" },
        etag: 'W/"1"',
      };
      expect(buildOperationRequest(unbound, gatewayV2(), ctx)).toEqual(
        buildOperationRequest(release, gatewayV2(), ctx),
      );
      // A parameter the call gives wins over the key.
      expect(
        buildOperationRequest(
          { ...release, parameters: { OrderId: "4500000002" } },
          gatewayV2(),
          ctx,
        ),
      ).toMatchObject({ path: "ReleaseOrder", query: [["OrderId", "'4500000002'"]] });
      // An entity set alone fills no parameter.
      expect(
        buildOperationRequest(
          { operation: "ReleaseOrder", bound: { entitySet: "OrderSet" } },
          gatewayV2(),
          ctx,
        ),
      ).toMatchObject({ path: "ReleaseOrder" });
    }
  });

  it("act on a set that cannot be addressed directly, which a v4 bound operation refuses", () => {
    const model: ServiceModel = structuredClone(gatewayV2());
    model.entitySets.OrderSet!.capabilities.addressable = false;
    const release: OperationSpec = {
      operation: "ReleaseOrder",
      bound: { entitySet: "OrderSet", key: { OrderId: "1" } },
    };
    for (const ctx of [SAP_V2, STD_V2]) {
      expect(buildOperationRequest(release, model, ctx)).toMatchObject({
        path: "ReleaseOrder",
        query: [["OrderId", "'1'"]],
      });
    }
    // A v4 bound operation is written behind its entity: the set has to be addressable.
    const trips: ServiceModel = structuredClone(tripPin());
    trips.entitySets.People!.capabilities.addressable = false;
    const share: OperationSpec = {
      operation: "ShareTrip",
      parameters: { userName: "scott", tripId: 7 },
      bound: RUSSELL,
    };
    for (const ctx of [SAP_V4, STD_V4]) {
      expect(writeError(() => planOperation(share, trips, ctx)).code).toBe("NOT_ADDRESSABLE");
    }
  });

  it("send a name the import does not declare after the declared ones, untyped", () => {
    const count = (parameters: Record<string, unknown>, ctx: ProtocolContext) =>
      buildOperationRequest({ operation: "GetOpenOrderCount", parameters }, gatewayV2(), ctx);
    const parameters = {
      Context: "SD",
      Quote: "O'Brien",
      Empty: "",
      Count: 3,
      Rate: -1.5,
      Big: 9_007_199_254_740_993n,
      On: true,
      Off: false,
      None: null,
      Left: undefined,
    };
    // A number goes bare under both presets: no v2 type suffix without a declared type.
    for (const ctx of [SAP_V2, STD_V2]) {
      expect(count(parameters, ctx)).toEqual({
        method: "GET",
        path: "GetOpenOrderCount",
        query: [
          ["Context", "'SD'"],
          ["Quote", "'O''Brien'"],
          ["Empty", "''"],
          ["Count", "3"],
          ["Rate", "-1.5"],
          ["Big", "9007199254740993"],
          ["On", "true"],
          ["Off", "false"],
          ["None", "null"],
        ],
      });
    }
    // The declared ones first, in declared order and typed, whatever order the call gives.
    expect(
      buildOperationRequest(
        { operation: "CreateInvoice", parameters: { Tax: 2, Amount: "250.75", Customer: "A" } },
        invoices(),
        STD_V2,
      ).query,
    ).toEqual([
      ["Customer", "'A'"],
      ["Amount", "250.75M"],
      ["Tax", "2"],
    ]);
    // A bound import: the key, the declared parameters, then the undeclared ones.
    expect(
      buildOperationRequest(
        {
          operation: "ReleaseOrder",
          parameters: { Context: "SD", Note: "ok" },
          bound: { entitySet: "OrderSet", key: { OrderId: "1" } },
        },
        gatewayV2(),
        SAP_V2,
      ).query,
    ).toEqual([
      ["OrderId", "'1'"],
      ["Note", "'ok'"],
      ["Context", "'SD'"],
    ]);
  });

  it("refuse a name the import does not declare when its value has no untyped form", () => {
    for (const value of [{ id: 1 }, ["SD"], new Date(0), Number.NaN, Infinity]) {
      const error = writeError(() =>
        planOperation(
          { operation: "GetOpenOrderCount", parameters: { Context: value } },
          gatewayV2(),
          SAP_V2,
        ),
      );
      expect([error.code, error.path]).toEqual(["INVALID_VALUE", "Context"]);
    }
  });

  it("fill from the key only the parameters the import declares", () => {
    // A draft key has `IsActiveEntity` beside the business key; the import takes the business
    // key only, and a key member is never sent as an undeclared name.
    for (const ctx of [SAP_V2, STD_V2]) {
      expect(
        buildOperationRequest(
          {
            operation: "ReleaseOrder",
            bound: { entitySet: "OrderSet", key: { OrderId: "1", IsActiveEntity: true } },
          },
          gatewayV2(),
          ctx,
        ).query,
      ).toEqual([["OrderId", "'1'"]]);
    }
  });

  it("refuse an undeclared name that would stand for a query option of the service", () => {
    for (const name of ["sap-client", "SAP-Language", "$filter", "$format"]) {
      const error = writeError(() =>
        planOperation(
          { operation: "GetOpenOrderCount", parameters: { [name]: "100" } },
          gatewayV2(),
          SAP_V2,
        ),
      );
      expect([error.code, error.path]).toEqual(["UNKNOWN_PARAMETER", name]);
    }
    // A name that only contains them is sent.
    expect(
      buildOperationRequest(
        { operation: "GetOpenOrderCount", parameters: { my$sap: 1, client: "100" } },
        gatewayV2(),
        SAP_V2,
      ).query,
    ).toEqual([
      ["my$sap", "1"],
      ["client", "'100'"],
    ]);
  });

  it("declare a JSON content type without a body where the dialect says so", () => {
    const reset = { operation: "ResetDatabase" };
    const create = {
      operation: "CreateProduct",
      parameters: { Name: "Milk", Rating: 4, Price: "3.5" },
    };
    const byRating = { operation: "GetProductsByRating", parameters: { rating: 4 } };
    expect(SAP_V2.dialect.v2OperationContentType).toBe(false);
    expect(STD_V2.dialect.v2OperationContentType).toBe(true);

    // Standard: CAP's v2 adapter reads the URL parameters of an action only then.
    const declared = buildOperationRequest(create, demoV2(), STD_V2);
    expect(declared.headers).toEqual({ "Content-Type": "application/json" });
    expect(declared.body).toBeUndefined();
    expect(buildOperationRequest(reset, demoV2(), STD_V2).headers).toEqual(JSON_TYPE);
    // Sap: what the prototype sent, nothing.
    expect(buildOperationRequest(create, demoV2(), SAP_V2).headers).toBeUndefined();
    expect(buildOperationRequest(reset, demoV2(), SAP_V2)).toEqual({
      method: "POST",
      path: "ResetDatabase",
    });
    // A GET declares nothing under either.
    expect(buildOperationRequest(byRating, demoV2(), STD_V2).headers).toBeUndefined();
    expect(buildOperationRequest(byRating, demoV2(), SAP_V2).headers).toBeUndefined();

    // The switch decides, whatever the preset.
    const on = withDialect(SAP_V2, { v2OperationContentType: true });
    expect(buildOperationRequest(create, demoV2(), on).headers).toEqual(JSON_TYPE);
    const off = withDialect(STD_V2, { v2OperationContentType: false });
    expect(buildOperationRequest(create, demoV2(), off).headers).toBeUndefined();
    // It is a v2 switch: a v4 action with inline parameters and no body declares nothing.
    expect(
      buildOperationRequest(
        { operation: "ResetDataSource" },
        tripPin(),
        withDialect(SAP_V4, { v2OperationContentType: true }),
      ).headers,
    ).toBeUndefined();
  });

  it("take primitive parameters only", () => {
    const complex = writeError(() =>
      planOperation(
        {
          operation: "UpdateProductAddress",
          parameters: { ProductID: 1, Address: { City: "Ulm" } },
        },
        demoV2(),
        SAP_V2,
      ),
    );
    expect(complex.code).toBe("UNSUPPORTED_PARAMETER");
    expect(complex.path).toBe("Address");
    expect(
      buildOperationRequest(
        { operation: "UpdateProductAddress", parameters: { ProductID: 1 } },
        demoV2(),
        SAP_V2,
      ).query,
    ).toEqual([["ProductID", "1"]]);
  });
});

describe("calls the model refuses", () => {
  it("names what does not fit", () => {
    const cases: [OperationSpec, ServiceModel, ProtocolContext, string, string][] = [
      [
        { operation: "Nope" },
        northwindV2(),
        SAP_V2,
        "UNKNOWN_OPERATION",
        'The service has no operation "Nope"',
      ],
      [
        { operation: "CompleteTask", parameters: { TaskId: GUID, Tax: 2 } },
        taskService(),
        SAP_V4,
        "UNKNOWN_PARAMETER",
        '"CompleteTask" has no parameter "Tax"',
      ],
      [
        { operation: "GetNearestAirport", parameters: { lat: 1, lon: 2, alt: 3 } },
        tripPin(),
        STD_V4,
        "UNKNOWN_PARAMETER",
        '"GetNearestAirport" has no parameter "alt"',
      ],
      [
        { operation: "CreateInvoice", parameters: { Customer: "A" } },
        invoices(),
        SAP_V2,
        "MISSING_PARAMETER",
        '"CreateInvoice" needs the parameter "Amount"',
      ],
      [
        { operation: "CreateInvoice", parameters: { Customer: "A", Amount: "much" } },
        invoices(),
        SAP_V2,
        "INVALID_VALUE",
        'Parameter "Amount": "much" is not a valid Edm.Decimal value',
      ],
      [
        { operation: "ShareTrip", parameters: { userName: "scott", tripId: 1 } },
        tripPin(),
        STD_V4,
        "INVALID_BINDING",
        '"ShareTrip" is a bound operation: name the entity or the entity set it is called on',
      ],
      [
        {
          operation: "ShareTrip",
          parameters: { userName: "scott", tripId: 1 },
          bound: { entitySet: "People" },
        },
        tripPin(),
        STD_V4,
        "INVALID_BINDING",
        '"ShareTrip" is not bound to the collection of People',
      ],
      [
        {
          operation: "ShareTrip",
          parameters: { userName: "scott", tripId: 1 },
          bound: { entitySet: "Airlines", key: { AirlineCode: "AA" } },
        },
        tripPin(),
        STD_V4,
        "INVALID_BINDING",
        '"ShareTrip" is not bound to an entity of Airlines',
      ],
      [
        { operation: "GetNearestAirport", parameters: { lat: 1, lon: 2 }, bound: RUSSELL },
        tripPin(),
        STD_V4,
        "INVALID_BINDING",
        '"GetNearestAirport" is not bound to an entity of People',
      ],
      [
        {
          operation: "ShareTrip",
          parameters: { userName: "scott", tripId: 1 },
          bound: { entitySet: "Nope", key: {} },
        },
        tripPin(),
        STD_V4,
        "UNKNOWN_ENTITY_SET",
        'The service has no entity set "Nope"',
      ],
      [
        {
          operation: "ShareTrip",
          parameters: { userName: "scott", tripId: 1 },
          bound: { entitySet: "People", key: {} },
        },
        tripPin(),
        STD_V4,
        "INVALID_KEY",
        'Key property "UserName" is not provided',
      ],
      [
        {
          operation: "ReleaseOrder",
          bound: { entitySet: "CustomerSet", key: { CustomerId: "C1" } },
        },
        gatewayV2(),
        SAP_V2,
        "INVALID_BINDING",
        '"ReleaseOrder" acts on ZDEMO_ORDERS_SRV.Order, not on the entities of CustomerSet',
      ],
    ];
    for (const [spec, model, ctx, code, message] of cases) {
      const error = writeError(() => planOperation(spec, model, ctx));
      expect([error.code, error.message]).toEqual([code, message]);
    }
  });

  it("refuses an operation the container does not expose", () => {
    const model: ServiceModel = structuredClone(tripPin());
    delete model.operations.find((op) => op.localName === "ResetDataSource")!.importName;
    const error = writeError(() => planOperation({ operation: "ResetDataSource" }, model, STD_V4));
    expect(error.code).toBe("UNKNOWN_OPERATION");
    expect(error.message).toBe(
      '"ResetDataSource" is not exposed by the service: it has no function or action import',
    );
  });
});

const answer = (body: unknown, headers: Record<string, string> = {}): ODataResponse => ({
  status: body === undefined ? 204 : 200,
  headers,
  body,
});
const operationOf = (model: ServiceModel, name: string): OperationModel =>
  model.operations.find((op) => op.localName === name)!;
const returning = (
  operation: OperationModel,
  returnType: Partial<TypedElement> & Pick<TypedElement, "type">,
): OperationModel => ({
  ...operation,
  returnType: { collection: false, nullable: true, ...returnType },
});

describe("readOperationResponse", () => {
  it("reads nothing where nothing is returned", () => {
    const reset = operationOf(tripPin(), "ResetDataSource");
    expect(readOperationResponse(answer(undefined), reset, tripPin(), STD_V4)).toEqual({
      value: undefined,
    });
    // Something is declared, nothing came: a nullable result that is null.
    const airline = operationOf(tripPin(), "GetFavoriteAirline");
    expect(readOperationResponse(answer(undefined), airline, tripPin(), STD_V4)).toEqual({
      value: undefined,
    });
    expect(
      readOperationResponse(
        answer({ d: null }),
        operationOf(gatewayV2(), "ReleaseOrder"),
        gatewayV2(),
        SAP_V2,
      ),
    ).toEqual({
      value: undefined,
    });
  });

  it("reads a v4 null result, @odata.null as ODataLib services send it (@null in 4.01), as null", () => {
    const update = operationOf(tripPin(), "UpdateLastName");
    for (const marker of ["@odata.null", "@null"]) {
      const none = { "@odata.context": "$metadata#Edm.Boolean", [marker]: true };
      expect(readOperationResponse(answer(none), update, tripPin(), STD_V4).value).toBeNull();
      // A complex result alike.
      const located: OperationModel = {
        ...update,
        returnType: {
          type: { kind: "complex", name: "Trippin.Location" },
          collection: false,
          nullable: true,
        },
      };
      expect(readOperationResponse(answer(none), located, tripPin(), STD_V4).value).toBeNull();
      // An entity result: none.
      const airline = operationOf(tripPin(), "GetFavoriteAirline");
      expect(readOperationResponse(answer(none), airline, tripPin(), STD_V4)).toEqual({
        value: undefined,
      });
    }
  });

  it("reads a v4 primitive value out of its envelope", () => {
    const update = operationOf(tripPin(), "UpdateLastName");
    expect(
      readOperationResponse(
        answer({ "@odata.context": "$metadata#Edm.Boolean", value: true }),
        update,
        tripPin(),
        STD_V4,
      ),
    ).toEqual({ value: true });
    const total = operationOf(featuresV4(), "total");
    expect(readOperationResponse(answer({ value: 12.5 }), total, featuresV4(), SAP_V4).value).toBe(
      "12.5",
    );
    expect(
      readOperationResponse(answer({ value: "12.50" }), total, featuresV4(), STD_V4).value,
    ).toBe("12.50");
  });

  it("refuses a v4 primitive value or collection without its value envelope, rather than passing the object on", () => {
    // Control information alone, as a service that leaves the value out answers.
    const empty = { "@odata.context": "$metadata#Edm.Boolean", "@odata.metadataEtag": 'W/"1"' };
    const update = operationOf(tripPin(), "UpdateLastName");
    expect(() => readOperationResponse(answer(empty), update, tripPin(), STD_V4)).toThrow(
      ODataPayloadError,
    );
    expect(() => readOperationResponse(answer(empty), update, tripPin(), STD_V4)).toThrow(
      'Not an OData v4 result of "Trippin.UpdateLastName": expected { "value": ... } for its value',
    );
    const total = operationOf(featuresV4(), "total");
    expect(() => readOperationResponse(answer({}), total, featuresV4(), SAP_V4)).toThrow(
      ODataPayloadError,
    );
  });

  it("reads a v4 entity and a collection of entities", () => {
    const nearest = operationOf(tripPin(), "GetNearestAirport");
    const body = {
      "@odata.context":
        "https://services.odata.org/TripPinRESTierService/$metadata#Airports/$entity",
      "@odata.etag": 'W/"1"',
      Name: "John F. Kennedy International Airport",
      IcaoCode: "KJFK",
      IataCode: "JFK",
      Location: {
        Address: "Jamaica, New York, NY 11430",
        Loc: { type: "Point", coordinates: [-73.7788888888889, 40.6397222222222] },
        City: { Name: "New York City", CountryRegion: "United States", Region: "New York" },
      },
    };
    expect(readOperationResponse(answer(body), nearest, tripPin(), STD_V4)).toEqual({
      etag: 'W/"1"',
      value: {
        Name: "John F. Kennedy International Airport",
        IcaoCode: "KJFK",
        IataCode: "JFK",
        Location: {
          Address: "Jamaica, New York, NY 11430",
          Loc: { type: "Point", coordinates: [-73.7788888888889, 40.6397222222222] },
          City: { Name: "New York City", CountryRegion: "United States", Region: "New York" },
        },
      },
    });

    const trips = operationOf(tripPin(), "GetFriendsTrips");
    const list = {
      "@odata.context": "$metadata#Collection(Trippin.Trip)",
      value: [
        {
          TripId: 1,
          ShareId: GUID,
          Name: "Trip in US",
          Budget: 3000,
          Tags: ["business"],
          StartsAt: "2014-01-01T01:00:00+01:00",
          "PlanItems@odata.navigationLink": "Trips(1)/PlanItems",
        },
      ],
    };
    expect(readOperationResponse(answer(list), trips, tripPin(), STD_V4)).toEqual({
      value: [
        {
          TripId: 1,
          ShareId: GUID,
          Name: "Trip in US",
          Budget: 3000,
          Tags: ["business"],
          StartsAt: "2014-01-01T01:00:00+01:00",
        },
      ],
    });
    // The ETag of a single entity may come in the header only.
    expect(
      readOperationResponse(
        answer({ IcaoCode: "KSFO" }, { etag: 'W/"2"' }),
        nearest,
        tripPin(),
        STD_V4,
      ),
    ).toEqual({ value: { IcaoCode: "KSFO" }, etag: 'W/"2"' });
  });

  it("reads v4 complex values and collections of values", () => {
    const base = operationOf(tripPin(), "GetNearestAirport");
    const location = { kind: "complex", name: "Trippin.Location" } as const;
    expect(
      readOperationResponse(
        answer({
          "@odata.context": "$metadata#Trippin.Location",
          Address: "Main St",
          City: { Name: "Ulm" },
        }),
        returning(base, { type: location }),
        tripPin(),
        STD_V4,
      ).value,
    ).toEqual({ Address: "Main St", City: { Name: "Ulm" } });
    expect(
      readOperationResponse(
        answer({ value: [{ Address: "a" }, { Address: "b", "@odata.type": "#Trippin.Location" }] }),
        returning(base, { type: location, collection: true }),
        tripPin(),
        STD_V4,
      ).value,
    ).toEqual([{ Address: "a" }, { Address: "b" }]);
    expect(
      readOperationResponse(
        answer({ value: [1.5, 2] }),
        returning(base, { type: { kind: "primitive", name: "Decimal" }, collection: true }),
        tripPin(),
        SAP_V4,
      ).value,
    ).toEqual(["1.5", "2"]);
  });

  it("reads a v2 primitive value, wrapped under the function name or not", () => {
    const close = operationOf(invoices(), "CloseInvoice");
    expect(
      readOperationResponse(answer({ d: { CloseInvoice: true } }), close, invoices(), SAP_V2),
    ).toEqual({ value: true });
    expect(readOperationResponse(answer({ d: true }), close, invoices(), SAP_V2).value).toBe(true);
    const count = operationOf(gatewayV2(), "GetOpenOrderCount");
    expect(
      readOperationResponse(answer({ d: { GetOpenOrderCount: 42 } }), count, gatewayV2(), SAP_V2)
        .value,
    ).toBe(42);
    expect(
      readOperationResponse(
        answer({ d: { GetOpenOrderCount: "/Date(1706659200000)/" } }),
        returning(count, { type: { kind: "primitive", name: "DateTime" } }),
        gatewayV2(),
        SAP_V2,
      ).value,
    ).toBe(1706659200000);
  });

  it("reads a v2 entity and a collection of entities", () => {
    const release = operationOf(gatewayV2(), "ReleaseOrder");
    const etag = "W/\"datetime'2024-01-31T10%3A20%3A30.1230000'\"";
    expect(
      readOperationResponse(
        answer({
          d: {
            __metadata: { uri: "…/OrderSet('4500000001')", type: "ZDEMO_ORDERS_SRV.Order", etag },
            OrderId: "4500000001",
            Status: "R",
            OrderDate: "/Date(1706659200000)/",
            NetAmount: "1234.50",
            Items: { __deferred: { uri: "…/Items" } },
          },
        }),
        release,
        gatewayV2(),
        SAP_V2,
      ),
    ).toEqual({
      etag,
      value: { OrderId: "4500000001", Status: "R", OrderDate: "2024-01-31", NetAmount: "1234.50" },
    });

    const byRating = operationOf(demoV2(), "GetProductsByRating");
    const product = {
      __metadata: { uri: "…/Products(1)" },
      ID: 1,
      Name: "Milk",
      Price: "3.5",
      ReleaseDate: "/Date(812505600000)/",
    };
    const decoded = [{ ID: 1, Name: "Milk", Price: "3.5", ReleaseDate: 812505600000 }];
    expect(
      readOperationResponse(answer({ d: { results: [product] } }), byRating, demoV2(), SAP_V2)
        .value,
    ).toEqual(decoded);
    expect(
      readOperationResponse(answer({ d: [product] }), byRating, demoV2(), SAP_V2).value,
    ).toEqual(decoded);
    expect(() => readOperationResponse(answer({ value: [] }), byRating, demoV2(), SAP_V2)).toThrow(
      "Not an OData v2 collection response",
    );
  });

  it("reads v2 complex values and collections of values", () => {
    const base = operationOf(demoV2(), "UpdateProductAddress");
    const address = { kind: "complex", name: "ODataDemo.Address" } as const;
    const wire = { __metadata: { type: "ODataDemo.Address" }, Street: "Main St 1", City: "Ulm" };
    const single = returning(base, { type: address });
    expect(
      readOperationResponse(answer({ d: { UpdateProductAddress: wire } }), single, demoV2(), SAP_V2)
        .value,
    ).toEqual({ Street: "Main St 1", City: "Ulm" });
    expect(readOperationResponse(answer({ d: wire }), single, demoV2(), SAP_V2).value).toEqual({
      Street: "Main St 1",
      City: "Ulm",
    });
    const many = returning(base, { type: address, collection: true });
    expect(
      readOperationResponse(answer({ d: { results: [wire] } }), many, demoV2(), SAP_V2).value,
    ).toEqual([{ Street: "Main St 1", City: "Ulm" }]);
    expect(readOperationResponse(answer({ d: [wire] }), many, demoV2(), SAP_V2).value).toEqual([
      { Street: "Main St 1", City: "Ulm" },
    ]);
    const texts = returning(base, {
      type: { kind: "primitive", name: "String" },
      collection: true,
    });
    expect(
      readOperationResponse(answer({ d: { results: ["a", "b"] } }), texts, demoV2(), SAP_V2).value,
    ).toEqual(["a", "b"]);
    expect(
      readOperationResponse(
        answer({ d: { UpdateProductAddress: { results: ["a"] } } }),
        texts,
        demoV2(),
        SAP_V2,
      ).value,
    ).toEqual(["a"]);
  });

  it("hands the messages of the answer on", () => {
    const reset = operationOf(tripPin(), "ResetDataSource");
    const messages = [{ code: "ZX/001", message: "Done", severity: "success" }];
    expect(
      readOperationResponse(
        { status: 204, headers: {}, body: undefined, messages },
        reset,
        tripPin(),
        STD_V4,
      ),
    ).toEqual({ value: undefined, messages });
  });
});
