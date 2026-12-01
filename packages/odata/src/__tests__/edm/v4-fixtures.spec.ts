import { describe, expect, it } from "vite-plus/test";

import { defaultCapabilities, NS, parseFixture } from "./helpers";

describe("northwind-v4.xml", () => {
  const { model, warnings } = parseFixture("northwind-v4.xml");

  it("is a v4 service with the container in a second schema", () => {
    expect(warnings).toEqual([]);
    expect(model.version).toBe("v4");
    expect(model.edmxVersion).toBe("4.0");
    expect(model.schemas).toEqual([
      { namespace: "NorthwindModel" },
      { namespace: "ODataWebV4.Northwind.Model" },
    ]);
    expect(model.container).toBe("ODataWebV4.Northwind.Model.NorthwindEntities");
    expect(Object.keys(model.entityTypes)).toHaveLength(26);
    expect(Object.keys(model.entitySets)).toHaveLength(26);
  });

  it("reads navigation properties with partners and no constraint", () => {
    const detail = model.entityTypes["NorthwindModel.Order_Detail"]!;
    expect(detail.key).toEqual(["OrderID", "ProductID"]);
    expect(detail.navigations.Order).toEqual({
      name: "Order",
      target: "NorthwindModel.Order",
      collection: false,
      nullable: true,
      partner: "Order_Details",
      constraints: [],
      annotations: {},
    });
    expect(model.entityTypes["NorthwindModel.Order"]!.navigations.Order_Details).toMatchObject({
      target: "NorthwindModel.Order_Detail",
      collection: true,
      nullable: false,
      partner: "Order",
      constraints: [],
    });
  });

  it("reads navigation property bindings", () => {
    expect(model.entitySets.Order_Details!.navigationBindings).toEqual({
      Order: "Orders",
      Product: "Products",
    });
    expect(model.entitySets.Orders!.capabilities).toEqual(defaultCapabilities("v4"));
  });

  it("attaches an annotation that targets the container, with an unaliased term", () => {
    expect(model.annotations).toEqual({
      "@Com.Microsoft.OData.Service.Conventions.V1.UrlConventions": "KeyAsSegment",
    });
  });
});

describe("TripPinRESTierService.xml", () => {
  const { model, warnings } = parseFixture("TripPinRESTierService.xml");
  const operation = (name: string) => model.operations.find((item) => item.localName === name)!;

  it("reads entity types with inheritance", () => {
    expect(warnings).toEqual([]);
    expect(model.container).toBe("Trippin.Container");
    const person = model.entityTypes["Trippin.Person"]!;
    expect(person.key).toEqual(["UserName"]);
    expect(person.properties.LastName!.maxLength).toBe(26);

    const flight = model.entityTypes["Trippin.Flight"]!;
    expect(flight.baseType).toBe("Trippin.PublicTransportation");
    // Inherited members are not copied down.
    expect(flight.key).toEqual([]);
    expect(Object.keys(flight.properties)).toEqual(["FlightNumber"]);
    expect(Object.keys(flight.navigations)).toEqual(["Airline", "From", "To"]);
    expect(model.entityTypes["Trippin.PublicTransportation"]!.baseType).toBe("Trippin.PlanItem");
  });

  it("reads collection, enum, complex and geo typed properties", () => {
    const { properties } = model.entityTypes["Trippin.Person"]!;
    expect(properties.Emails).toMatchObject({
      type: { kind: "primitive", name: "String" },
      collection: true,
    });
    expect(properties.AddressInfo).toMatchObject({
      type: { kind: "complex", name: "Trippin.Location" },
      collection: true,
    });
    expect(properties.Gender).toMatchObject({
      type: { kind: "enum", name: "Trippin.PersonGender" },
      collection: false,
      nullable: false,
    });
    expect(properties.Age!.type).toEqual({ kind: "primitive", name: "Int64" });

    const airportLocation = model.complexTypes["Trippin.AirportLocation"]!;
    expect(airportLocation.baseType).toBe("Trippin.Location");
    // Edm.GeographyPoint collapses to Geography.
    expect(airportLocation.properties.Loc!.type).toEqual({ kind: "primitive", name: "Geography" });
    expect(model.entityTypes["Trippin.PlanItem"]!.properties.Duration!.type).toEqual({
      kind: "primitive",
      name: "Duration",
    });
  });

  it("reads enum types", () => {
    expect(model.enumTypes["Trippin.PersonGender"]).toEqual({
      name: "Trippin.PersonGender",
      localName: "PersonGender",
      underlyingType: "Int32",
      isFlags: false,
      members: [
        { name: "Male", value: 0 },
        { name: "Female", value: 1 },
        { name: "Unknown", value: 2 },
      ],
      annotations: {},
    });
    expect(model.enumTypes["Trippin.Feature"]!.members).toHaveLength(4);
  });

  it("reads to-one and to-many navigation properties without constraints", () => {
    const { navigations } = model.entityTypes["Trippin.Person"]!;
    expect(navigations.Friends).toMatchObject({
      target: "Trippin.Person",
      collection: true,
      nullable: false,
      constraints: [],
    });
    expect(navigations.BestFriend).toMatchObject({
      target: "Trippin.Person",
      collection: false,
      nullable: true,
    });
    expect(navigations.BestFriend).not.toHaveProperty("dependent");
  });

  it("reads the singleton and bindings whose path holds a type cast", () => {
    const bindings = {
      BestFriend: "People",
      Friends: "People",
      "Trippin.Employee/Peers": "People",
      "Trippin.Manager/DirectReports": "People",
    };
    expect(model.singletons).toEqual({
      Me: {
        name: "Me",
        entityType: "Trippin.Person",
        navigationBindings: bindings,
        annotations: {},
      },
    });
    expect(model.entitySets.People!.navigationBindings).toEqual(bindings);
  });

  it("folds an inline Core.OptimisticConcurrency written with the full namespace", () => {
    const airlines = model.entitySets.Airlines!;
    expect(airlines.capabilities.optimisticConcurrency).toEqual(["Name"]);
    expect(airlines.annotations).toEqual({});
    expect(model.entitySets.Airports!.capabilities).toEqual(defaultCapabilities("v4"));
  });

  it("links function and action imports to unbound operations", () => {
    expect(operation("GetNearestAirport")).toEqual({
      name: "Trippin.GetNearestAirport",
      localName: "GetNearestAirport",
      kind: "function",
      httpMethod: "GET",
      bound: false,
      parameters: [
        {
          name: "lat",
          type: { kind: "primitive", name: "Double" },
          collection: false,
          nullable: false,
          annotations: {},
        },
        {
          name: "lon",
          type: { kind: "primitive", name: "Double" },
          collection: false,
          nullable: false,
          annotations: {},
        },
      ],
      returnType: {
        type: { kind: "entity", name: "Trippin.Airport" },
        collection: false,
        nullable: true,
      },
      returnEntitySet: "Airports",
      importName: "GetNearestAirport",
      annotations: {},
    });
    expect(operation("ResetDataSource")).toMatchObject({
      kind: "action",
      httpMethod: "POST",
      bound: false,
      importName: "ResetDataSource",
      parameters: [],
    });
    expect(operation("ResetDataSource")).not.toHaveProperty("returnType");
  });

  it("reads bound operations: the binding parameter is not a parameter", () => {
    expect(operation("UpdateLastName")).toMatchObject({
      name: "Trippin.UpdateLastName",
      kind: "action",
      httpMethod: "POST",
      bound: true,
      binding: { type: { kind: "entity", name: "Trippin.Person" }, collection: false },
      returnType: {
        type: { kind: "primitive", name: "Boolean" },
        collection: false,
        nullable: false,
      },
    });
    expect(operation("UpdateLastName").parameters).toEqual([
      {
        name: "lastName",
        type: { kind: "primitive", name: "String" },
        collection: false,
        nullable: false,
        unicode: false,
        annotations: {},
      },
    ]);
    expect(operation("UpdateLastName")).not.toHaveProperty("importName");

    expect(operation("GetFavoriteAirline")).toMatchObject({
      kind: "function",
      httpMethod: "GET",
      bound: true,
      entitySetPath: "person",
      parameters: [],
    });
    expect(operation("GetFriendsTrips").returnType).toEqual({
      type: { kind: "entity", name: "Trippin.Trip" },
      collection: true,
      nullable: true,
    });
    expect(operation("GetInvolvedPeople").binding!.type.name).toBe("Trippin.Trip");
    expect(operation("ShareTrip").parameters.map((item) => item.name)).toEqual([
      "userName",
      "tripId",
    ]);
  });
});

describe("hana-v4-param.xml", () => {
  const { model, warnings } = parseFixture("hana-v4-param.xml");

  it("records the references and resolves the Common / Core aliases", () => {
    expect(warnings).toEqual([]);
    expect(model.references).toEqual([
      {
        uri: "https://sap.github.io/odata-vocabularies/vocabularies/Common.xml",
        includes: [{ namespace: NS.Common, alias: "Common" }],
      },
      {
        uri: "https://oasis-tcs.github.io/odata-vocabularies/vocabularies/Org.OData.Core.V1.xml",
        includes: [{ namespace: NS.Core, alias: "Core" }],
      },
    ]);
    // An inline annotation of the Schema element.
    expect(model.annotations).toEqual({
      [`@${NS.Core}.Links`]: [{ rel: "author", href: "https://cap.cloud.sap" }],
    });
  });

  it("reads a parameterized view exposed as two entity types", () => {
    expect(Object.keys(model.entityTypes)).toEqual([
      "DemoDataService.MyPartnersType",
      "DemoDataService.MyPartnersParameters",
    ]);
    const type = model.entityTypes["DemoDataService.MyPartnersType"]!;
    expect(type.label).toBe("MY_PARTNER_INFO");
    expect(type.annotations).toEqual({});
    expect(type.key).toHaveLength(50);
    expect(type.properties.Entity_IN).toMatchObject({ maxLength: 50, nullable: false });
    expect(type.navigations.Parameters).toMatchObject({
      target: "DemoDataService.MyPartnersParameters",
      collection: false,
      partner: "Set",
    });
  });

  it("folds Common.FieldControl of a parameter and reads the containment navigation", () => {
    const parameters = model.entityTypes["DemoDataService.MyPartnersParameters"]!;
    expect(parameters.key).toEqual(["YEAR"]);
    expect(parameters.properties.YEAR).toMatchObject({
      maxLength: 4,
      nullable: false,
      fieldControl: { static: "Mandatory" },
    });
    expect(parameters.properties.YEAR!.annotations).toEqual({});
    expect(parameters.navigations.Set).toEqual({
      name: "Set",
      target: "DemoDataService.MyPartnersType",
      collection: true,
      nullable: false,
      partner: "Parameters",
      containsTarget: true,
      constraints: [],
      annotations: {},
    });
    expect(model.entitySets.MyPartners).toMatchObject({
      entityType: "DemoDataService.MyPartnersParameters",
      navigationBindings: { "Set/Parameters": "MyPartners" },
    });
  });
});

describe("task-service-v4.xml", () => {
  const { model } = parseFixture("task-service-v4.xml");

  it("reads an unbound and a bound action", () => {
    const [complete, reassign] = model.operations;
    expect(complete).toMatchObject({
      name: "TaskService.CompleteTask",
      localName: "CompleteTask",
      kind: "action",
      httpMethod: "POST",
      bound: false,
      importName: "CompleteTask",
      returnType: { type: { kind: "entity", name: "TaskService.Task" }, collection: false },
    });
    expect(complete!.parameters.map((item) => [item.name, item.type.name, item.nullable])).toEqual([
      ["TaskId", "Guid", false],
      ["Comment", "String", true],
      ["Rating", "Int32", false],
    ]);

    expect(reassign).toMatchObject({
      name: "TaskService.ReassignTask",
      bound: true,
      binding: { type: { kind: "entity", name: "TaskService.Task" }, collection: false },
    });
    expect(reassign!.parameters.map((item) => item.name)).toEqual(["NewOwner"]);
    // The document imports the bound action, which CSDL does not allow; it is taken at its word.
    expect(reassign!.importName).toBe("ReassignTask");
  });
});
