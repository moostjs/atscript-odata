import { describe, expect, it } from "vite-plus/test";

import { defaultCapabilities, parseFixture } from "./helpers";

describe("northwind-v2.xml", () => {
  const { model, warnings } = parseFixture("northwind-v2.xml");

  it("is a v2 service with two schemas and the container in the second one", () => {
    expect(warnings).toEqual([]);
    expect(model.version).toBe("v2");
    expect(model.edmxVersion).toBe("1.0");
    expect(model.schemas).toEqual([
      { namespace: "NorthwindModel" },
      { namespace: "ODataWeb.Northwind.Model" },
    ]);
    expect(model.container).toBe("ODataWeb.Northwind.Model.NorthwindEntities");
    expect(Object.keys(model.entityTypes)).toHaveLength(26);
    expect(Object.keys(model.entitySets)).toHaveLength(26);
    expect(model.operations).toEqual([]);
  });

  it("reads keys and facets", () => {
    const detail = model.entityTypes["NorthwindModel.Order_Detail"]!;
    expect(detail.localName).toBe("Order_Detail");
    expect(detail.key).toEqual(["OrderID", "ProductID"]);
    expect(detail.properties.UnitPrice).toMatchObject({
      type: { kind: "primitive", name: "Decimal" },
      nullable: false,
      precision: 19,
      scale: 4,
    });

    const category = model.entityTypes["NorthwindModel.Category"]!;
    expect(category.properties.CategoryName).toMatchObject({
      type: { kind: "primitive", name: "String" },
      nullable: false,
      maxLength: 15,
      fixedLength: false,
      unicode: true,
    });
    // MaxLength="Max" states no limit.
    expect(category.properties.Description).not.toHaveProperty("maxLength");
    expect(category.properties.Description!.nullable).toBe(true);
    expect(category.properties.Picture!.type).toEqual({ kind: "primitive", name: "Binary" });
    expect(model.entityTypes["NorthwindModel.Employee"]!.properties.BirthDate).toMatchObject({
      type: { kind: "primitive", name: "DateTime" },
      precision: 3,
    });
  });

  it("treats an Entity Framework identity column as computed", () => {
    const category = model.entityTypes["NorthwindModel.Category"]!;
    expect(category.properties.CategoryID!.computed).toBe(true);
    expect(category.properties.CategoryName!.computed).toBe(false);
  });

  it("resolves both ends of an association with a referential constraint", () => {
    const detail = model.entityTypes["NorthwindModel.Order_Detail"]!;
    expect(detail.navigations.Order).toEqual({
      name: "Order",
      target: "NorthwindModel.Order",
      collection: false,
      nullable: false,
      constraints: [{ property: "OrderID", referencedProperty: "OrderID" }],
      dependent: "local",
      association: {
        name: "NorthwindModel.FK_Order_Details_Orders",
        fromRole: "Order_Details",
        toRole: "Orders",
      },
      annotations: {},
    });
    const order = model.entityTypes["NorthwindModel.Order"]!;
    expect(order.navigations.Order_Details).toMatchObject({
      target: "NorthwindModel.Order_Detail",
      collection: true,
      nullable: false,
      constraints: [{ property: "OrderID", referencedProperty: "OrderID" }],
      dependent: "target",
    });
  });

  it("tells the two ends of a self-association apart by role", () => {
    const { navigations } = model.entityTypes["NorthwindModel.Employee"]!;
    // The manager: this employee's ReportsTo references the manager's EmployeeID.
    expect(navigations.Employee1).toMatchObject({
      target: "NorthwindModel.Employee",
      collection: false,
      nullable: true,
      constraints: [{ property: "ReportsTo", referencedProperty: "EmployeeID" }],
      dependent: "local",
    });
    // The reports: their ReportsTo references this employee's EmployeeID.
    expect(navigations.Employees1).toMatchObject({
      collection: true,
      nullable: false,
      constraints: [{ property: "EmployeeID", referencedProperty: "ReportsTo" }],
      dependent: "target",
    });
  });

  it("leaves a many-to-many association without constraint", () => {
    const customers =
      model.entityTypes["NorthwindModel.CustomerDemographic"]!.navigations.Customers!;
    expect(customers.collection).toBe(true);
    expect(customers.constraints).toEqual([]);
    expect(customers).not.toHaveProperty("dependent");
  });

  it("binds navigation properties to entity sets through the association sets", () => {
    expect(model.entitySets.Order_Details).toMatchObject({
      entityType: "NorthwindModel.Order_Detail",
      navigationBindings: { Order: "Orders", Product: "Products" },
    });
    expect(model.entitySets.Employees!.navigationBindings).toEqual({
      Employees1: "Employees",
      Employee1: "Employees",
      Orders: "Orders",
      Territories: "Territories",
    });
    expect(model.entitySets.Orders!.capabilities).toEqual(defaultCapabilities("v2"));
  });
});

describe("cap-v2.xml (CAP behind the v2 adapter)", () => {
  const { model, warnings } = parseFixture("cap-v2.xml");

  it("reads v2 structure together with v4-style annotations", () => {
    expect(warnings).toEqual([]);
    expect(model.version).toBe("v2");
    expect(model.container).toBe("SecureService.EntityContainer");
    // The annotation CAP signs its schemas with.
    expect(model.annotations).toEqual({
      "@Org.OData.Core.V1.Links": [{ rel: "author", href: "https://cap.cloud.sap" }],
    });

    const products = model.entityTypes["SecureService.Products"]!;
    expect(products.key).toEqual(["ID"]);
    // sap:display-format is the one sap:* attribute the document uses.
    expect(products.properties.releasedOn).toMatchObject({
      type: { kind: "primitive", name: "DateTime" },
      dateOnly: true,
      annotations: {},
    });
    expect(products.navigations.category).toMatchObject({
      target: "SecureService.Categories",
      collection: false,
      nullable: true,
      constraints: [{ property: "category_ID", referencedProperty: "ID" }],
      dependent: "local",
    });
    // An annotation the model has no field for stays, records and nested annotations intact.
    expect(products.properties.status!.annotations).toEqual({
      "@Org.OData.Validation.V1.AllowedValues": [
        {
          "@type": "Org.OData.Validation.V1.AllowedValue",
          "@Org.OData.Core.V1.SymbolicName": "draft",
          Value: "draft",
        },
        {
          "@type": "Org.OData.Validation.V1.AllowedValue",
          "@Org.OData.Core.V1.SymbolicName": "active",
          Value: "active",
        },
        {
          "@type": "Org.OData.Validation.V1.AllowedValue",
          "@Org.OData.Core.V1.SymbolicName": "retired",
          Value: "retired",
        },
      ],
    });
  });

  it("folds Capabilities annotations of a v2 document and binds a self-association", () => {
    const set = model.entitySets.Products!;
    expect(set.capabilities).toMatchObject({
      insertable: false,
      updatable: false,
      deletable: false,
      // No sap:searchable: the v2 default.
      searchable: false,
    });
    expect(set.annotations).toEqual({});
    expect(set.navigationBindings).toEqual({ category: "Categories" });
    expect(model.entitySets.Categories!.navigationBindings).toEqual({
      parent: "Categories",
      children: "Categories",
      products: "Products",
    });
    const { navigations } = model.entityTypes["SecureService.Categories"]!;
    expect(navigations.parent).toMatchObject({
      collection: false,
      constraints: [{ property: "parent_ID", referencedProperty: "ID" }],
      dependent: "local",
    });
    expect(navigations.children).toMatchObject({
      collection: true,
      constraints: [{ property: "ID", referencedProperty: "parent_ID" }],
      dependent: "target",
    });
  });
});

describe("odata-v2.xml", () => {
  const { model, warnings } = parseFixture("odata-v2.xml");

  it("reads types, a complex property and a concurrency token", () => {
    expect(warnings).toEqual([]);
    expect(model.version).toBe("v2");
    expect(model.container).toBe("ODataDemo.DemoService");
    expect(Object.keys(model.entityTypes)).toEqual([
      "ODataDemo.Product",
      "ODataDemo.Category",
      "ODataDemo.Supplier",
    ]);
    expect(Object.keys(model.complexTypes["ODataDemo.Address"]!.properties)).toEqual([
      "Street",
      "City",
      "State",
      "ZipCode",
      "Country",
    ]);

    const supplier = model.entityTypes["ODataDemo.Supplier"]!;
    expect(supplier.properties.Address).toMatchObject({
      type: { kind: "complex", name: "ODataDemo.Address" },
      nullable: false,
    });
    expect(supplier.properties.Concurrency!.concurrencyToken).toBe(true);
    expect(model.entitySets.Suppliers!.capabilities.optimisticConcurrency).toEqual(["Concurrency"]);
    expect(model.entitySets.Products!.capabilities).not.toHaveProperty("optimisticConcurrency");
  });

  it("resolves a 0..1 / * association with no referential constraint", () => {
    const product = model.entityTypes["ODataDemo.Product"]!;
    expect(product.navigations.Category).toMatchObject({
      target: "ODataDemo.Category",
      collection: false,
      nullable: true,
      constraints: [],
    });
    expect(product.navigations.Category).not.toHaveProperty("dependent");
    expect(model.entityTypes["ODataDemo.Category"]!.navigations.Products).toMatchObject({
      target: "ODataDemo.Product",
      collection: true,
      nullable: false,
    });
    expect(model.entitySets.Products!.navigationBindings).toEqual({
      Category: "Categories",
      Supplier: "Suppliers",
    });
    expect(model.entitySets.Suppliers!.navigationBindings).toEqual({ Products: "Products" });
  });

  it("reads a GET function import returning a collection of entities", () => {
    expect(model.operations).toEqual([
      {
        name: "GetProductsByRating",
        localName: "GetProductsByRating",
        kind: "function",
        httpMethod: "GET",
        bound: false,
        parameters: [
          {
            name: "rating",
            type: { kind: "primitive", name: "Int32" },
            collection: false,
            nullable: true,
            annotations: {},
          },
        ],
        returnType: {
          type: { kind: "entity", name: "ODataDemo.Product" },
          collection: true,
          nullable: true,
        },
        returnEntitySet: "Products",
        importName: "GetProductsByRating",
        annotations: {},
      },
    ]);
  });
});

describe("odata-v2-with-actions.xml", () => {
  const { model } = parseFixture("odata-v2-with-actions.xml");
  const operation = (name: string) => model.operations.find((item) => item.name === name)!;

  it("classifies function imports by m:HttpMethod", () => {
    expect(model.operations.map((item) => [item.name, item.kind, item.httpMethod])).toEqual([
      ["GetProductsByRating", "function", "GET"],
      ["CreateProduct", "action", "POST"],
      ["ResetDatabase", "action", "POST"],
      ["UpdateProductAddress", "action", "POST"],
    ]);
    expect(model.operations.every((item) => !item.bound)).toBe(true);
  });

  it("reads return types and parameters", () => {
    expect(operation("CreateProduct").returnType).toEqual({
      type: { kind: "entity", name: "ODataDemo.Product" },
      collection: false,
      nullable: true,
    });
    expect(operation("CreateProduct").returnEntitySet).toBe("Products");
    expect(operation("CreateProduct").parameters.map((item) => item.name)).toEqual([
      "Name",
      "Rating",
      "Price",
    ]);
    expect(operation("ResetDatabase")).not.toHaveProperty("returnType");
    expect(operation("ResetDatabase").parameters).toEqual([]);
    expect(operation("UpdateProductAddress").returnType!.type).toEqual({
      kind: "primitive",
      name: "Boolean",
    });
    expect(operation("UpdateProductAddress").parameters[1]).toMatchObject({
      name: "Address",
      type: { kind: "complex", name: "ODataDemo.Address" },
    });
  });
});

describe("post-functions-v2.xml", () => {
  const { model } = parseFixture("post-functions-v2.xml");

  it("accepts the 2008/09 schema namespace and reads POST function imports", () => {
    expect(model.version).toBe("v2");
    expect(model.container).toBe("InvoiceService.InvoiceContainer");
    expect(model.entityTypes["InvoiceService.Invoice"]!.key).toEqual(["InvoiceID"]);

    const [create, close] = model.operations;
    expect(create).toMatchObject({
      name: "CreateInvoice",
      kind: "action",
      httpMethod: "POST",
      importName: "CreateInvoice",
      returnType: { type: { kind: "entity", name: "InvoiceService.Invoice" }, collection: false },
    });
    expect(create).not.toHaveProperty("returnEntitySet");
    expect(create!.parameters.map((item) => [item.name, item.nullable])).toEqual([
      ["Customer", true],
      ["Amount", false],
    ]);
    expect(close).toMatchObject({
      name: "CloseInvoice",
      returnEntitySet: "Invoices",
      returnType: { type: { kind: "primitive", name: "Boolean" } },
    });
  });
});
