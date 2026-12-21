import { describe, expect, it } from "vite-plus/test";

import {
  buildCreateRequest,
  buildDeleteRequest,
  buildReplaceRequest,
  buildUpdateRequest,
  isODataWriteError,
  ODataWriteError,
  planCreate,
  planDelete,
  planReplace,
  planUpdate,
} from "../../write";
import { parseMetadata } from "../../edm/parse";
import { writeEnv } from "../../write/options";
import { entityPayload } from "../../write/payload";
import {
  featuresV4,
  gatewayV2,
  northwindV2,
  northwindV4,
  SAP_V2,
  SAP_V4,
  sapV4,
  STD_V2,
  STD_V4,
  tripPin,
  writeError,
} from "./helpers";

const GUID = "01234567-89ab-cdef-0123-456789abcdef";

/** An order as a host reads it from the Gateway service and sends it back. */
const ORDER = {
  OrderId: "4500000001",
  CustomerId: "C0001",
  CustomerName: "Acme Corp",
  Country: "DE",
  Status: "A",
  OrderDate: "2024-01-31",
  NetAmount: "1234.50",
  Currency: "EUR",
  ChangedAt: 1706696430123,
};

describe("create", () => {
  it("posts the entity to its set, values in the wire form of the version (v2)", () => {
    const plan = planCreate({ entitySet: "OrderSet", data: ORDER }, gatewayV2(), SAP_V2);
    expect(plan).toEqual({
      request: {
        method: "POST",
        path: "OrderSet",
        body: {
          CustomerId: "C0001",
          Country: "DE",
          OrderDate: "/Date(1706659200000)/",
          NetAmount: "1234.50",
          Currency: "EUR",
        },
      },
      target: { entityType: "ZDEMO_ORDERS_SRV.Order", entitySet: "OrderSet" },
      // Computed: OrderId, CustomerName, ChangedAt. Update-only: Status.
      dropped: ["OrderId", "CustomerName", "Status", "ChangedAt"],
    });
    expect(buildCreateRequest({ entitySet: "OrderSet", data: ORDER }, gatewayV2(), STD_V2)).toEqual(
      plan.request,
    );
  });

  it("posts the entity to its set (v4), decimals as strings under both presets", () => {
    const data = {
      CustomerID: "VINET",
      OrderDate: "1996-07-04T00:00:00Z",
      Freight: "32.38",
      ShipName: null,
      ShipCity: undefined,
    };
    expect(buildCreateRequest({ entitySet: "Orders", data }, northwindV4(), SAP_V4)).toEqual({
      method: "POST",
      path: "Orders",
      body: {
        CustomerID: "VINET",
        OrderDate: "1996-07-04T00:00:00Z",
        Freight: "32.38",
        ShipName: null,
      },
    });
    expect(
      buildCreateRequest({ entitySet: "Orders", data }, northwindV4(), STD_V4).body,
    ).toMatchObject({ Freight: "32.38" });
  });

  it("asks for the created entity the way the version does it, when told to", () => {
    const spec = { entitySet: "Orders", data: { CustomerID: "VINET" } };
    const header = (returnEntity: boolean | undefined, ctx = STD_V4): unknown =>
      buildCreateRequest(spec, ctx.version === "v4" ? northwindV4() : northwindV2(), ctx, {
        returnEntity,
      }).headers;
    expect(header(undefined)).toBeUndefined();
    expect(header(true)).toEqual({ Prefer: "return=representation" });
    expect(header(false)).toEqual({ Prefer: "return=minimal" });
    // OData v2 has no such header: a create answers with the entity anyway.
    expect(header(true, STD_V2)).toBeUndefined();
    expect(header(false, SAP_V2)).toBeUndefined();
  });

  it("creates related entities with it: a deep insert", () => {
    const data = {
      ...ORDER,
      Items: [
        { OrderId: "4500000001", ItemNo: "000010", Product: "P-100" },
        { ItemNo: "000020", Product: "P-200", Order: null },
      ],
    };
    const plan = planCreate({ entitySet: "OrderSet", data }, gatewayV2(), SAP_V2);
    expect(plan.request.body).toEqual({
      CustomerId: "C0001",
      Country: "DE",
      OrderDate: "/Date(1706659200000)/",
      NetAmount: "1234.50",
      Currency: "EUR",
      // The item set is not creatable on its own; with its order it is.
      Items: [
        { OrderId: "4500000001", ItemNo: "000010", Product: "P-100" },
        { ItemNo: "000020", Product: "P-200" },
      ],
    });

    const v4 = planCreate(
      {
        entitySet: "Orders",
        data: {
          CustomerID: "VINET",
          Customer: { CustomerID: "VINET", CompanyName: "Vins" },
          Order_Details: [
            { ProductID: 11, UnitPrice: "14.00", Quantity: 12, Product: { ProductName: "Tofu" } },
          ],
          Employee: null,
        },
      },
      northwindV4(),
      STD_V4,
    );
    expect(v4.request.body).toEqual({
      CustomerID: "VINET",
      Customer: { CustomerID: "VINET", CompanyName: "Vins" },
      Order_Details: [
        { ProductID: 11, UnitPrice: "14.00", Quantity: 12, Product: { ProductName: "Tofu" } },
      ],
    });
  });

  it("applies the payload rules to nested entities and reports what it left out", () => {
    const plan = planCreate(
      {
        entitySet: "Customers",
        data: {
          CustomerID: "VINET",
          Orders: [{ OrderID: 7, Freight: "1.5" }, { Freight: "2" }],
        },
      },
      northwindV2(),
      SAP_V2,
    );
    // OrderID is generated by the service (StoreGeneratedPattern="Identity").
    expect(plan.request.body).toEqual({
      CustomerID: "VINET",
      Orders: [{ Freight: "1.5" }, { Freight: "2" }],
    });
    expect(plan.dropped).toEqual(["Orders.0.OrderID"]);

    const shape = writeError(() =>
      planCreate(
        { entitySet: "Customers", data: { CustomerID: "A", Orders: { Freight: "1" } } },
        northwindV2(),
        SAP_V2,
      ),
    );
    expect(shape.code).toBe("INVALID_VALUE");
    expect(shape.path).toBe("Orders");
    const item = writeError(() =>
      planCreate(
        { entitySet: "Customers", data: { CustomerID: "A", Orders: [{ Freight: "1" }, 5] } },
        northwindV2(),
        SAP_V2,
      ),
    );
    expect(item.path).toBe("Orders.1");
    const nested = writeError(() =>
      planCreate(
        { entitySet: "Customers", data: { CustomerID: "A", Orders: [{ Freight: "x" }] } },
        northwindV2(),
        SAP_V2,
      ),
    );
    expect(nested.code).toBe("INVALID_VALUE");
    expect(nested.path).toBe("Orders.0.Freight");
  });
});

describe("update and replace", () => {
  it("merges on v2 and patches on v4", () => {
    const v2 = planUpdate(
      { entitySet: "OrderSet", key: { OrderId: "4500000001" }, data: ORDER },
      gatewayV2(),
      SAP_V2,
    );
    expect(v2).toEqual({
      request: {
        method: "MERGE",
        path: "OrderSet(OrderId='4500000001')",
        body: {
          Country: "DE",
          Status: "A",
          OrderDate: "/Date(1706659200000)/",
          NetAmount: "1234.50",
          Currency: "EUR",
        },
      },
      target: { entityType: "ZDEMO_ORDERS_SRV.Order", entitySet: "OrderSet" },
      // Computed: OrderId, CustomerName, ChangedAt. Create-only: CustomerId.
      dropped: ["OrderId", "CustomerId", "CustomerName", "ChangedAt"],
    });
    expect(
      buildUpdateRequest(
        { entitySet: "Order_Details", key: { ProductID: 11, OrderID: 1 }, data: { Quantity: 5 } },
        northwindV4(),
        STD_V4,
      ),
    ).toEqual({
      method: "PATCH",
      path: "Order_Details(OrderID=1,ProductID=11)",
      body: { Quantity: 5 },
    });
  });

  it("replaces with PUT on both versions", () => {
    const data = { Country: "FR", NetAmount: "10", Currency: "EUR", CustomerId: "C0002" };
    expect(
      buildReplaceRequest(
        { entitySet: "OrderSet", key: { OrderId: "A/1" }, data },
        gatewayV2(),
        SAP_V2,
      ),
    ).toEqual({
      method: "PUT",
      path: "OrderSet(OrderId='A%2F1')",
      body: { Country: "FR", NetAmount: "10", Currency: "EUR" },
    });
    expect(
      planReplace(
        { entitySet: "Customers", key: { CustomerID: "VINET" }, data: { CompanyName: "Vins" } },
        northwindV4(),
        STD_V4,
      ).request,
    ).toEqual({
      method: "PUT",
      path: "Customers(CustomerID='VINET')",
      body: { CompanyName: "Vins" },
    });
  });

  it("writes v4 keys bare under both presets", () => {
    const spec = { entitySet: "Customers", key: { id: GUID }, data: { name: "Acme" } };
    expect(buildUpdateRequest(spec, featuresV4(), SAP_V4).path).toBe(`Customers(id=${GUID})`);
    expect(buildUpdateRequest(spec, featuresV4(), STD_V4).path).toBe(`Customers(id=${GUID})`);
  });

  it("sends the ETag it is given as If-Match, and none of its own", () => {
    const spec = { entitySet: "OrderSet", key: { OrderId: "1" }, data: { Country: "FR" } };
    const etag = "W/\"datetime'2024-01-31T10%3A20%3A30.1230000'\"";
    expect(buildUpdateRequest({ ...spec, etag }, gatewayV2(), SAP_V2).headers).toEqual({
      "If-Match": etag,
    });
    expect(buildReplaceRequest({ ...spec, etag: "*" }, gatewayV2(), SAP_V2).headers).toEqual({
      "If-Match": "*",
    });
    // The set declares optimistic concurrency; the service is left to ask for the ETag.
    expect(gatewayV2().entitySets.OrderSet!.capabilities.optimisticConcurrency).toEqual([
      "ChangedAt",
    ]);
    expect(buildUpdateRequest(spec, gatewayV2(), SAP_V2).headers).toBeUndefined();
    expect(buildUpdateRequest({ ...spec, etag: "" }, gatewayV2(), SAP_V2).headers).toBeUndefined();
  });

  it("asks for the changed entity on v4 only", () => {
    const v4 = { entitySet: "Customers", key: { CustomerID: "A" }, data: { City: "Ulm" } };
    expect(
      buildUpdateRequest({ ...v4, etag: 'W/"1"' }, northwindV4(), STD_V4, { returnEntity: true })
        .headers,
    ).toEqual({ "If-Match": 'W/"1"', Prefer: "return=representation" });
    expect(buildReplaceRequest(v4, northwindV4(), SAP_V4, { returnEntity: false }).headers).toEqual(
      {
        Prefer: "return=minimal",
      },
    );
    expect(
      buildUpdateRequest(v4, northwindV2(), SAP_V2, { returnEntity: true }).headers,
    ).toBeUndefined();
  });

  it("refuses related entities in the payload", () => {
    for (const plan of [planUpdate, planReplace]) {
      const many = writeError(() =>
        plan(
          { entitySet: "OrderSet", key: { OrderId: "1" }, data: { Country: "FR", Items: [] } },
          gatewayV2(),
          SAP_V2,
        ),
      );
      expect(many.code).toBe("UNSUPPORTED_DEEP_UPDATE");
      expect(many.path).toBe("Items");
      const one = writeError(() =>
        plan(
          { entitySet: "Orders", key: { OrderID: 1 }, data: { Customer: null } },
          northwindV4(),
          STD_V4,
        ),
      );
      expect(one.code).toBe("UNSUPPORTED_DEEP_UPDATE");
    }
    // An absent member is no member.
    expect(
      buildUpdateRequest(
        { entitySet: "OrderSet", key: { OrderId: "1" }, data: { Country: "FR", Items: undefined } },
        gatewayV2(),
        SAP_V2,
      ).body,
    ).toEqual({ Country: "FR" });
  });

  it("refuses a set that can only be reached through a navigation", () => {
    const key = { OrderId: "1", ItemNo: "000010" };
    const direct = writeError(() =>
      planUpdate({ entitySet: "OrderItemSet", key, data: { Product: "P" } }, gatewayV2(), SAP_V2),
    );
    expect(direct.code).toBe("NOT_ADDRESSABLE");
    expect(direct.path).toBe("OrderItemSet");
  });
});

describe("an update with nothing left to write", () => {
  it("is marked, so that no request needs to go out", () => {
    const key = { OrderId: "1" };
    const data = { OrderId: "1", CustomerName: "Acme", ChangedAt: 1 };
    for (const plan of [planUpdate, planReplace]) {
      const empty = plan({ entitySet: "OrderSet", key, data, etag: "*" }, gatewayV2(), SAP_V2);
      expect(empty.nothingToSend).toBe(true);
      expect(empty.dropped).toEqual(["OrderId", "CustomerName", "ChangedAt"]);
      expect(empty.request.body).toEqual({});
      // One writable member, and there is something to send.
      const some = plan(
        { entitySet: "OrderSet", key, data: { ...data, Country: "FR" } },
        gatewayV2(),
        SAP_V2,
      );
      expect(some.nothingToSend).toBeUndefined();
      // A payload that was empty to begin with is the caller's business.
      const none = plan({ entitySet: "OrderSet", key, data: {} }, gatewayV2(), SAP_V2);
      expect(none.nothingToSend).toBeUndefined();
      expect(none.request.body).toEqual({});
    }
    // A create is never skipped: an entity with nothing but defaults is still an entity.
    const create = planCreate(
      { entitySet: "OrderSet", data: { OrderId: "1" } },
      gatewayV2(),
      SAP_V2,
    );
    expect(create.nothingToSend).toBeUndefined();
  });
});

describe("a type that takes part in inheritance (v4)", () => {
  const anna = { UserName: "anna", FirstName: "Anna", Gender: "Female" };
  const key = { UserName: "anna" };

  it("carries its type as @odata.type, first, on a create, an update and a replace", () => {
    // Employee and Manager derive from Person: a service may not take the payload for a Person.
    const create = planCreate({ entitySet: "People", data: anna }, tripPin(), STD_V4);
    const update = planUpdate(
      { entitySet: "People", key, data: { FirstName: "A" } },
      tripPin(),
      STD_V4,
    );
    const replace = planReplace({ entitySet: "People", key, data: anna }, tripPin(), STD_V4);
    for (const plan of [create, update, replace]) {
      expect(Object.keys(plan.request.body as object)[0]).toBe("@odata.type");
      expect(plan.request.body).toMatchObject({ "@odata.type": "#Trippin.Person" });
    }
    // A type with a base type (Order derives from Document), under the sap preset too.
    const env = writeEnv(featuresV4(), SAP_V4);
    const order = entityPayload({ quantity: "3" }, "demo.shop.v1.Order", "create", env, "", []);
    expect(order).toEqual({ "@odata.type": "#demo.shop.v1.Order", quantity: "3" });
  });

  it("and so does each related entity of a deep insert", () => {
    const data = { ...anna, Friends: [{ UserName: "ben", FirstName: "Ben", Gender: "Male" }] };
    const plan = planCreate({ entitySet: "People", data }, tripPin(), STD_V4);
    expect(plan.request.body).toMatchObject({
      "@odata.type": "#Trippin.Person",
      Friends: [{ "@odata.type": "#Trippin.Person", UserName: "ben" }],
    });
  });

  it("not for a type outside any hierarchy, nor on v2", () => {
    const airline = planCreate(
      { entitySet: "Airlines", data: { AirlineCode: "ZZ", Name: "Z" } },
      tripPin(),
      STD_V4,
    );
    expect(airline.request.body).toEqual({ AirlineCode: "ZZ", Name: "Z" });
    const order = planCreate({ entitySet: "OrderSet", data: ORDER }, gatewayV2(), SAP_V2);
    expect(order.request.body).not.toHaveProperty("@odata.type");
  });

  it("is no member to send: an update left with nothing but the type sends nothing", () => {
    const trippin = tripPin();
    trippin.entityTypes["Trippin.Person"]!.properties.LastName!.computed = true;
    const plan = planUpdate(
      { entitySet: "People", key, data: { LastName: "Smith" } },
      trippin,
      STD_V4,
    );
    expect(plan.nothingToSend).toBe(true);
    expect(plan.dropped).toEqual(["LastName"]);
  });
});

describe("delete", () => {
  it("deletes one entity, with the ETag it is given", () => {
    expect(
      planDelete({ entitySet: "Customers", key: { CustomerID: "A B" } }, northwindV2(), SAP_V2),
    ).toEqual({
      request: { method: "DELETE", path: "Customers(CustomerID='A%20B')" },
      target: { entityType: "NorthwindModel.Customer", entitySet: "Customers" },
      dropped: [],
    });
    expect(
      buildDeleteRequest(
        { entitySet: "Airlines", key: { AirlineCode: "AA" }, etag: 'W/"08D1"' },
        tripPin(),
        STD_V4,
        { returnEntity: true },
      ),
    ).toEqual({
      method: "DELETE",
      path: "Airlines(AirlineCode='AA')",
      headers: { "If-Match": 'W/"08D1"' },
    });
  });

  it("refuses a key that does not fit", () => {
    const partial = writeError(() =>
      planDelete({ entitySet: "Order_Details", key: { OrderID: 1 } }, northwindV4(), STD_V4),
    );
    expect(partial.code).toBe("INVALID_KEY");
    expect(partial.path).toBe("ProductID");
    const typed = writeError(() =>
      planDelete({ entitySet: "Orders", key: { OrderID: "ten" } }, northwindV4(), STD_V4),
    );
    expect(typed.code).toBe("INVALID_KEY");
  });
});

describe("payload rules", () => {
  it("send an empty collection for null, which OData forbids, in a complex value too", () => {
    const nested = structuredClone(tripPin());
    nested.complexTypes["Trippin.Location"]!.properties.Address!.collection = true;
    const data = { Emails: null, HomeAddress: { Address: null, City: null }, AddressInfo: null };
    const body = { Emails: [], HomeAddress: { Address: [], City: null }, AddressInfo: [] };
    const key = { UserName: "r" };
    const spec = { entitySet: "People", data, key };
    for (const plan of [planCreate, planUpdate, planReplace]) {
      expect(plan(spec, nested, STD_V4).request.body).toMatchObject(body);
    }
    // Inside the items of a collection as well.
    const items = { AddressInfo: [{ Address: null }] };
    expect(planUpdate({ ...spec, data: items }, nested, STD_V4).request.body).toMatchObject({
      AddressInfo: [{ Address: [] }],
    });
  });

  /** CAP's `cuid` key (`Core.ComputedDefaultValue`) next to a key the service always computes. */
  const capKeys = () =>
    parseMetadata(`
      <edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
        <edmx:DataServices>
          <Schema Namespace="WritesService" xmlns="http://docs.oasis-open.org/odata/ns/edm">
            <EntityType Name="Notes">
              <Key><PropertyRef Name="ID"/></Key>
              <Property Name="ID" Type="Edm.Guid" Nullable="false">
                <Annotation Term="Core.ComputedDefaultValue" Bool="true"/>
              </Property>
              <Property Name="title" Type="Edm.String"/>
            </EntityType>
            <EntityType Name="Stamps">
              <Key><PropertyRef Name="ID"/></Key>
              <Property Name="ID" Type="Edm.Guid" Nullable="false">
                <Annotation Term="Core.Computed" Bool="true"/>
              </Property>
              <Property Name="text" Type="Edm.String"/>
            </EntityType>
            <EntityContainer Name="EntityContainer">
              <EntitySet Name="Notes" EntityType="WritesService.Notes"/>
              <EntitySet Name="Stamps" EntityType="WritesService.Stamps"/>
            </EntityContainer>
          </Schema>
        </edmx:DataServices>
      </edmx:Edmx>`);

  it("sends a key with a computed default when it is given, and leaves it to the service when not", () => {
    const given = planCreate(
      { entitySet: "Notes", data: { ID: GUID, title: "given" } },
      capKeys(),
      STD_V4,
    );
    const left = planCreate({ entitySet: "Notes", data: { title: "left out" } }, capKeys(), STD_V4);
    const computed = planCreate(
      { entitySet: "Stamps", data: { ID: GUID, text: "stamp" } },
      capKeys(),
      STD_V4,
    );

    expect(given.request.body).toEqual({ ID: GUID, title: "given" });
    expect(given.dropped).toEqual([]);
    expect(left.request.body).toEqual({ title: "left out" });
    expect(computed.request.body).toEqual({ text: "stamp" });
    expect(computed.dropped).toEqual(["ID"]);
  });

  it("leaves out what the kind of write may not set", () => {
    const key = { OrderId: "1" };
    // `ChangedAt` is computed, `Status` can be set on update only, `CustomerId` on create only.
    const created = planCreate(
      { entitySet: "OrderSet", data: { ChangedAt: 1, Status: "A", CustomerId: "C2" } },
      gatewayV2(),
      SAP_V2,
    );
    expect(created.dropped).toEqual(["ChangedAt", "Status"]);
    expect(created.request.body).toEqual({ CustomerId: "C2" });
    for (const plan of [planUpdate, planReplace]) {
      const changed = plan(
        { entitySet: "OrderSet", key, data: { ChangedAt: 1, CustomerId: "C2", Status: "B" } },
        gatewayV2(),
        SAP_V2,
      );
      expect(changed.dropped).toEqual(["ChangedAt", "CustomerId"]);
      expect(changed.request.body).toEqual({ Status: "B" });
    }
  });

  it("refuses a property the type does not declare", () => {
    const spec = { entitySet: "OrderSet", key: { OrderId: "1" }, data: { Country: "FR", Nope: 1 } };
    const unknown = writeError(() => planUpdate(spec, gatewayV2(), SAP_V2));
    expect(unknown).toBeInstanceOf(ODataWriteError);
    expect(isODataWriteError(unknown)).toBe(true);
    expect(unknown.code).toBe("UNKNOWN_PROPERTY");
    expect(unknown.path).toBe("Nope");
    expect(unknown.message).toBe('"Nope": ZDEMO_ORDERS_SRV.Order has no property "Nope"');
    // Control information is no property either.
    const control = writeError(() =>
      planCreate(
        { entitySet: "Orders", data: { "Customer@odata.bind": "Customers('A')" } },
        northwindV4(),
        STD_V4,
      ),
    );
    expect(control.code).toBe("UNKNOWN_PROPERTY");
  });

  it("refuses a value that does not fit its property", () => {
    const error = writeError(() =>
      planCreate({ entitySet: "Orders", data: { Freight: "a lot" } }, northwindV4(), STD_V4),
    );
    expect(error.code).toBe("INVALID_VALUE");
    expect(error.path).toBe("Freight");
    expect(error.message).toBe('Freight: "a lot" is not a valid Edm.Decimal value');
  });

  it("applies the rules inside complex values and encodes them by type", () => {
    const data = {
      number: "A-1",
      price: { amount: "12.50", currency: "EUR" },
      shipTo: { street: "Main St 1", city: "Ulm" },
      tags: ["a", "b"],
      quantity: "3",
      createdAt: "2024-01-01T00:00:00Z",
    };
    // The payload rules of an update, on a set the model refuses writes to (draft-enabled).
    const dropped: string[] = [];
    const body = entityPayload(
      data,
      "demo.shop.v1.Order",
      "update",
      writeEnv(featuresV4(), SAP_V4),
      "",
      dropped,
    );
    expect(body).toEqual({
      // Order derives from Document: its type goes with it.
      "@odata.type": "#demo.shop.v1.Order",
      price: { amount: "12.50", currency: "EUR" },
      shipTo: { street: "Main St 1", city: "Ulm" },
      tags: ["a", "b"],
      quantity: "3",
    });
    // `number` can be set on create only; `createdAt` is computed.
    expect(dropped).toEqual(["number", "createdAt"]);
  });

  it("checks the members of complex values, at any depth", () => {
    const person = {
      UserName: "anna",
      FirstName: "Anna",
      Gender: "Female",
      Age: 31,
      Emails: ["anna@example.com"],
      HomeAddress: { Address: "Main St 1", City: { Name: "Ulm", CountryRegion: "DE" } },
      AddressInfo: [{ Address: "Side St 2", City: { Name: "Bonn", Region: undefined } }],
    };
    expect(
      buildCreateRequest({ entitySet: "People", data: person }, tripPin(), STD_V4).body,
    ).toEqual({
      "@odata.type": "#Trippin.Person",
      UserName: "anna",
      FirstName: "Anna",
      Gender: "Female",
      Age: "31",
      Emails: ["anna@example.com"],
      HomeAddress: { Address: "Main St 1", City: { Name: "Ulm", CountryRegion: "DE" } },
      AddressInfo: [{ Address: "Side St 2", City: { Name: "Bonn" } }],
    });
    const single = writeError(() =>
      planCreate(
        {
          entitySet: "People",
          data: { ...person, HomeAddress: { City: { Name: "Ulm", Zip: "1" } } },
        },
        tripPin(),
        STD_V4,
      ),
    );
    expect(single.code).toBe("UNKNOWN_PROPERTY");
    expect(single.path).toBe("HomeAddress.City.Zip");
    expect(single.message).toBe('"HomeAddress.City.Zip": Trippin.City has no property "Zip"');
    const listed = writeError(() =>
      planUpdate(
        {
          entitySet: "People",
          key: { UserName: "anna" },
          data: { AddressInfo: [{ Address: "a" }, { Street: "b" }] },
        },
        tripPin(),
        STD_V4,
      ),
    );
    expect(listed.path).toBe("AddressInfo.1.Street");
  });
});

describe("capabilities", () => {
  it("refuses what the entity set does not allow", () => {
    const key = { OrderId: "1" };
    const cases: [() => unknown, string, string][] = [
      [
        () => planDelete({ entitySet: "OrderSet", key }, gatewayV2(), SAP_V2),
        "NOT_DELETABLE",
        "OrderSet does not allow deleting entities",
      ],
      [
        () => planCreate({ entitySet: "CustomerSet", data: {} }, gatewayV2(), SAP_V2),
        "NOT_INSERTABLE",
        "CustomerSet does not allow creating entities",
      ],
      [
        () =>
          planUpdate(
            { entitySet: "CustomerSet", key: { CustomerId: "C1" }, data: {} },
            gatewayV2(),
            SAP_V2,
          ),
        "NOT_UPDATABLE",
        "CustomerSet does not allow changing entities",
      ],
      [
        () =>
          planReplace(
            { entitySet: "CustomerSet", key: { CustomerId: "C1" }, data: {} },
            gatewayV2(),
            SAP_V2,
          ),
        "NOT_UPDATABLE",
        "CustomerSet does not allow changing entities",
      ],
      [
        () => planCreate({ entitySet: "OrderItemSet", data: {} }, gatewayV2(), SAP_V2),
        "NOT_ADDRESSABLE",
        "OrderItemSet cannot be addressed directly, only through a navigation",
      ],
      [
        () => planCreate({ entitySet: "Nope", data: {} }, gatewayV2(), SAP_V2),
        "UNKNOWN_ENTITY_SET",
        'The service has no entity set "Nope"',
      ],
    ];
    for (const [run, code, message] of cases) {
      const error = writeError(run);
      expect(error.code).toBe(code);
      expect(error.message).toBe(message);
    }
  });

  it("refuses every write of a RAP set that is read-only", () => {
    const key = { OrderNo: "1", ItemNo: "1", ScheduleNo: "0" };
    expect(
      writeError(() => planCreate({ entitySet: "order_items", data: {} }, sapV4(), SAP_V4)).code,
    ).toBe("NOT_INSERTABLE");
    expect(
      writeError(() => planUpdate({ entitySet: "order_items", key, data: {} }, sapV4(), SAP_V4))
        .code,
    ).toBe("NOT_UPDATABLE");
    expect(
      writeError(() => planDelete({ entitySet: "order_items", key }, sapV4(), SAP_V4)).code,
    ).toBe("NOT_DELETABLE");
  });

  it("refuses a draft-enabled set whose key has no IsActiveEntity", () => {
    const key = { id: GUID };
    for (const run of [
      () => planCreate({ entitySet: "Orders", data: {} }, featuresV4(), STD_V4),
      () => planUpdate({ entitySet: "Orders", key, data: {} }, featuresV4(), STD_V4),
      () => planReplace({ entitySet: "Orders", key, data: {} }, featuresV4(), STD_V4),
      () => planDelete({ entitySet: "Orders", key }, featuresV4(), STD_V4),
    ]) {
      const error = writeError(run);
      expect(error.code).toBe("DRAFT_NOT_SUPPORTED");
      expect(error.path).toBe("Orders");
      expect(error.message).toMatch(
        /^Orders is draft-enabled, and its draft steps cannot carry (creating|changing|deleting) entities: its key has no IsActiveEntity, which tells a draft from its active entity$/,
      );
    }
  });

  it("refuses every write to the parameters of a parameterized view", () => {
    // As v2 `sap:semantics="parameters"` marks the entity type of such a set.
    const service = structuredClone(gatewayV2());
    const set = service.entitySets.CustomerSet!;
    Object.assign(set.capabilities, { insertable: true, updatable: true, deletable: true });
    service.entityTypes[set.entityType]!.parameters = true;
    const key = { CustomerId: "C1" };
    const cases: [() => unknown, string, string][] = [
      [
        () => planCreate({ entitySet: "CustomerSet", data: key }, service, SAP_V2),
        "NOT_INSERTABLE",
        "creating",
      ],
      [
        () => planUpdate({ entitySet: "CustomerSet", key, data: { City: "Ulm" } }, service, SAP_V2),
        "NOT_UPDATABLE",
        "changing",
      ],
      [
        () => planDelete({ entitySet: "CustomerSet", key }, service, SAP_V2),
        "NOT_DELETABLE",
        "deleting",
      ],
    ];
    for (const [run, code, what] of cases) {
      const error = writeError(run);
      expect(error.code).toBe(code);
      expect(error.path).toBe("CustomerSet");
      expect(error.message).toBe(
        `CustomerSet holds the parameters of a parameterized view and does not allow ${what} entities`,
      );
    }
  });
});
