import { describe, expect, it } from "vite-plus/test";

import { parseMetadata } from "../../edm/parse";
import { NS, parseFixture, readFixture } from "./helpers";

/** An empty `Core.OptimisticConcurrency` on an entity set of the synthetic Gateway service. */
const emptyConcurrency = (set: string): string =>
  `<Annotations Target="ZDEMO_ORDERS_SRV.ZDEMO_ORDERS_SRV_Entities/${set}"
    xmlns="http://docs.oasis-open.org/odata/ns/edm">
    <Annotation Term="Core.OptimisticConcurrency"><Collection/></Annotation>
  </Annotations>`;

describe("gateway-v2-synthetic.xml (sap:* attributes)", () => {
  const { model, warnings } = parseFixture("gateway-v2-synthetic.xml");
  const order = model.entityTypes["ZDEMO_ORDERS_SRV.Order"]!;
  const property = (name: string) => order.properties[name]!;

  it("parses without warnings", () => {
    expect(warnings).toEqual([]);
    expect(model.version).toBe("v2");
    expect(model.container).toBe("ZDEMO_ORDERS_SRV.ZDEMO_ORDERS_SRV_Entities");
    expect(model.references).toEqual([
      {
        uri: "./IWFND/CATALOGSERVICE;v=2/Vocabularies(TechnicalName='%2FIWBEP%2FVOC_COMMON',Version='0001',SAP__Origin='LOCAL')/$value",
        includes: [{ namespace: NS.Common, alias: "Common" }],
      },
    ]);
  });

  it("folds sap:label, sap:heading and sap:quickinfo", () => {
    expect(order.label).toBe("Sales Order");
    expect(property("OrderId")).toMatchObject({
      label: "Order",
      heading: "Ord.",
      quickInfo: "Sales order number",
    });
    expect(order.navigations.Items!.label).toBe("Items");
  });

  it("derives computed / immutable / updateOnly from sap:creatable and sap:updatable", () => {
    const flags = (name: string) => {
      const { computed, immutable, updateOnly } = property(name);
      return { computed, immutable, updateOnly };
    };
    expect(flags("OrderId")).toEqual({ computed: true, immutable: false, updateOnly: false });
    expect(flags("CustomerId")).toEqual({ computed: false, immutable: true, updateOnly: false });
    expect(flags("Status")).toEqual({ computed: false, immutable: false, updateOnly: true });
    expect(flags("Country")).toEqual({ computed: false, immutable: false, updateOnly: false });
  });

  it("folds sap:sortable, sap:filterable, sap:required-in-filter and sap:filter-restriction", () => {
    expect(property("CustomerName")).toMatchObject({ sortable: false, filterable: false });
    expect(property("CustomerId")).toMatchObject({
      requiredInFilter: true,
      filterRestriction: "single-value",
    });
    expect(property("Country").filterRestriction).toBe("multi-value");
    expect(property("OrderDate").filterRestriction).toBe("interval");
    expect(property("OrderId")).not.toHaveProperty("sortable");
  });

  it("folds sap:unit, with the kind taken from the referenced property's sap:semantics", () => {
    expect(property("NetAmount").unit).toEqual({ kind: "currency", path: "Currency" });
    expect(property("Currency").semantics).toBe("currency-code");
    expect(property("Quantity").unit).toEqual({ kind: "unit", path: "QuantityUnit" });
    expect(property("QuantityUnit").semantics).toBe("unit-of-measure");
  });

  it("keeps a sap:semantics value that says more than the model holds", () => {
    expect(property("ContactEmail").semantics).toBe("email");
    expect(property("ContactEmail").annotations).toEqual({ "@sap.semantics": "email;type=work" });
    expect(property("Currency").annotations).toEqual({});
  });

  it("folds sap:text, sap:display-format, sap:field-control and sap:visible", () => {
    // The arrangement comes from a UI.TextArrangement annotation targeting the property.
    expect(property("CustomerId").text).toEqual({ path: "CustomerName", arrangement: "TextFirst" });
    expect(property("OrderId").upperCase).toBe(true);
    expect(property("PostingPeriod").digitSequence).toBe(true);
    expect(property("OrderDate")).toMatchObject({
      type: { kind: "primitive", name: "DateTime" },
      dateOnly: true,
    });
    expect(property("ChangedAt")).not.toHaveProperty("dateOnly");
    expect(property("Status").fieldControl).toEqual({ path: "StatusFc" });
    expect(property("StatusFc").hidden).toBe(true);
  });

  it("reads facets, sap:variable-scale, sap:aggregation-role and ConcurrencyMode", () => {
    expect(property("NetAmount")).toMatchObject({
      precision: 15,
      scale: 2,
      aggregationRole: "measure",
    });
    expect(property("Weight")).toMatchObject({ precision: 13, scale: "variable" });
    expect(property("ChangedAt")).toMatchObject({ concurrencyToken: true, precision: 7 });
    expect(property("Weight").annotations).toEqual({});
  });

  it("reads Common.ValueList with all parameter kinds, the default list first", () => {
    const customer = property("CustomerId");
    expect(customer.valueLists).toEqual([
      {
        label: "Customers",
        collectionPath: "CustomerSet",
        searchSupported: true,
        parameters: [
          { kind: "InOut", localProperty: "CustomerId", valueListProperty: "CustomerId" },
          { kind: "Out", localProperty: "CustomerName", valueListProperty: "CustomerName" },
          { kind: "In", localProperty: "Country", valueListProperty: "Country" },
          { kind: "DisplayOnly", valueListProperty: "City" },
        ],
      },
      {
        qualifier: "Domestic",
        label: "Domestic customers",
        collectionPath: "CustomerSet",
        searchSupported: false,
        parameters: [
          { kind: "InOut", localProperty: "CustomerId", valueListProperty: "CustomerId" },
          { kind: "Constant", valueListProperty: "Country", constant: "DE" },
        ],
      },
    ]);
    // Fully represented: nothing is left of the annotations or of the sap attributes.
    expect(customer.annotations).toEqual({});
    expect(customer).not.toHaveProperty("valueListExternal");
    expect(customer).not.toHaveProperty("valueListFixed");
  });

  it("marks a sap:value-list with no mapping in the document as external", () => {
    expect(property("Currency")).toMatchObject({ valueLists: [], valueListExternal: true });
    expect(property("Currency")).not.toHaveProperty("valueListFixed");
    expect(property("Status")).toMatchObject({
      valueLists: [],
      valueListFixed: true,
      valueListExternal: true,
    });
  });

  it("folds Common.SemanticKey from an Annotations block in a v2 document", () => {
    expect(order.semanticKey).toEqual(["OrderId"]);
    expect(order.annotations).toEqual({ "@sap.content-version": "1" });
  });

  it("normalizes an association with a referential constraint from both ends", () => {
    expect(order.navigations.Items).toEqual({
      name: "Items",
      target: "ZDEMO_ORDERS_SRV.OrderItem",
      collection: true,
      nullable: false,
      constraints: [{ property: "OrderId", referencedProperty: "OrderId" }],
      dependent: "target",
      association: {
        name: "ZDEMO_ORDERS_SRV.Order_Items",
        fromRole: "FromRole_Order_Items",
        toRole: "ToRole_Order_Items",
      },
      label: "Items",
      // Not a model field for navigation properties.
      annotations: { "@sap.filterable": "false" },
    });
    const item = model.entityTypes["ZDEMO_ORDERS_SRV.OrderItem"]!;
    expect(item.key).toEqual(["OrderId", "ItemNo"]);
    expect(item.navigations.Order).toMatchObject({
      target: "ZDEMO_ORDERS_SRV.Order",
      collection: false,
      nullable: false,
      constraints: [{ property: "OrderId", referencedProperty: "OrderId" }],
      dependent: "local",
    });
  });

  it("folds set-level sap:* and the property-level restrictions into the capabilities", () => {
    const orders = model.entitySets.OrderSet!;
    expect(orders.label).toBe("Orders");
    expect(orders.navigationBindings).toEqual({ Items: "OrderItemSet" });
    expect(orders.capabilities).toEqual({
      insertable: true,
      updatable: true,
      deletable: false,
      searchable: true,
      // sap:searchable stated it.
      searchDeclared: true,
      countable: true,
      topSupported: true,
      skipSupported: true,
      addressable: true,
      filterable: true,
      sortable: true,
      requiresFilter: true,
      nonFilterable: ["CustomerName", "StatusFc"],
      nonSortable: ["CustomerName", "StatusFc"],
      requiredInFilter: ["CustomerId"],
      filterRestrictions: {
        CustomerId: "single-value",
        Country: "multi-value",
        OrderDate: "interval",
      },
      nonExpandable: [],
      applySupported: false,
      optimisticConcurrency: ["ChangedAt"],
    });
    expect(orders.annotations).toEqual({ "@sap.content-version": "1" });
  });

  it("reads an empty Core.OptimisticConcurrency as no version token, next to ConcurrencyMode", () => {
    const xml = readFixture("gateway-v2-synthetic.xml").replace(
      "</Schema>",
      `${emptyConcurrency("OrderSet")}${emptyConcurrency("CustomerSet")}</Schema>`,
    );
    const annotated = parseMetadata(xml);
    expect(annotated.vendor).toBe("sap");
    // The ConcurrencyMode="Fixed" property stays the ETag.
    expect(annotated.entitySets.OrderSet!.capabilities.optimisticConcurrency).toEqual([
      "ChangedAt",
    ]);
    expect(annotated.entitySets.CustomerSet!.capabilities).not.toHaveProperty(
      "optimisticConcurrency",
    );
  });

  it("folds sap:creatable/updatable/deletable/pageable/addressable/countable of a set", () => {
    expect(model.entitySets.OrderItemSet!.capabilities).toMatchObject({
      insertable: false,
      updatable: false,
      deletable: false,
      // v2 default: not searchable unless stated.
      searchable: false,
      topSupported: false,
      skipSupported: false,
      addressable: false,
    });
    expect(model.entitySets.OrderItemSet!.navigationBindings).toEqual({ Order: "OrderSet" });
    const customers = model.entitySets.CustomerSet!;
    expect(customers.capabilities).toMatchObject({ searchable: true, countable: false });
    // Common.Label targeting <Container>/<Set>.
    expect(customers.label).toBe("Customers");
  });

  it("reads a function import with sap:action-for as a bound action", () => {
    expect(model.operations[0]).toEqual({
      name: "ReleaseOrder",
      localName: "ReleaseOrder",
      kind: "action",
      httpMethod: "POST",
      bound: true,
      binding: { type: { kind: "entity", name: "ZDEMO_ORDERS_SRV.Order" }, collection: false },
      parameters: [
        {
          name: "OrderId",
          type: { kind: "primitive", name: "String" },
          collection: false,
          nullable: true,
          maxLength: 10,
          mode: "In",
          label: "Order",
          annotations: {},
        },
        {
          name: "Note",
          type: { kind: "primitive", name: "String" },
          collection: false,
          nullable: true,
          mode: "In",
          annotations: {},
        },
      ],
      returnType: {
        type: { kind: "entity", name: "ZDEMO_ORDERS_SRV.Order" },
        collection: false,
        nullable: true,
      },
      returnEntitySet: "OrderSet",
      importName: "ReleaseOrder",
      label: "Release",
      available: "CanRelease",
      annotations: {},
    });
    expect(model.operations[1]).toMatchObject({
      name: "GetOpenOrderCount",
      kind: "function",
      httpMethod: "GET",
      bound: false,
      returnType: { type: { kind: "primitive", name: "Int32" } },
    });
  });

  it("keeps unconsumed sap:* attributes under @sap.<name>", () => {
    expect(model.entityTypes["ZDEMO_ORDERS_SRV.Customer"]!.annotations).toEqual({
      "@sap.content-version": "1",
      "@sap.value-list": "true",
    });
    // Schema and container attributes, plus an annotation targeting the container. `Core` has no
    // edmx:Reference in this document.
    expect(model.annotations).toEqual({
      "@sap.schema-version": "1",
      "@sap.supported-formats": "atom json xlsx",
      "@sap.message-scope-supported": "true",
      [`@${NS.Core}.Description`]: "Demo order service",
    });
  });
});

function gatewayDocument(container: string, target: string): string {
  return `
    <edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"
        xmlns:sap="http://www.sap.com/Protocols/SAPData">
      <edmx:DataServices>
        <Schema Namespace="ZSRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
          <EntityType Name="Thing">
            <Key><PropertyRef Name="Id"/></Key>
            <Property Name="Id" Type="Edm.String" Nullable="false"/>
            <NavigationProperty Name="Lost" Relationship="ZSRV.Missing" FromRole="A" ToRole="B"/>
          </EntityType>
          <EntityContainer Name="${container}">
            <EntitySet Name="Things" EntityType="ZSRV.Thing"/>
          </EntityContainer>
          <Annotations Target="${target}" xmlns="http://docs.oasis-open.org/odata/ns/edm">
            <Annotation Term="Common.Label" String="Things"/>
          </Annotations>
        </Schema>
      </edmx:DataServices>
    </edmx:Edmx>`;
}

describe("SAP Gateway v2 tolerances", () => {
  it("understands the <Namespace>.<Namespace>_Entities form of a container target", () => {
    const model = parseMetadata(gatewayDocument("Default", "ZSRV.ZSRV_Entities/Things"));
    expect(model.entitySets.Things!.label).toBe("Things");
    expect(model).not.toHaveProperty("detachedAnnotations");
  });

  it("skips a navigation property whose association is missing, and says so", () => {
    const warnings: string[] = [];
    const model = parseMetadata(gatewayDocument("ZSRV_Entities", "ZSRV.ZSRV_Entities/Things"), {
      onWarning: (warning) => warnings.push(warning.code),
    });
    expect(model.entityTypes["ZSRV.Thing"]!.navigations).toEqual({});
    expect(warnings).toEqual(["unresolved-navigation"]);
  });

  it("uses the conventional sap: and m: prefixes even when they are not declared", () => {
    const model = parseMetadata(`
      <edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx">
        <edmx:DataServices>
          <Schema Namespace="ZSRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
            <EntityType Name="File" m:HasStream="true" sap:label="File">
              <Key><PropertyRef Name="Id"/></Key>
              <Property Name="Id" Type="Edm.String" Nullable="false" sap:label="Identifier"/>
            </EntityType>
          </Schema>
        </edmx:DataServices>
      </edmx:Edmx>`);
    const file = model.entityTypes["ZSRV.File"]!;
    expect(file).toMatchObject({ hasStream: true, label: "File" });
    expect(file.properties.Id!.label).toBe("Identifier");
  });

  it("marks the type of an analytical query's parameters (sap:semantics)", () => {
    const model = parseMetadata(`
      <edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx">
        <edmx:DataServices>
          <Schema Namespace="ZSRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
            <EntityType Name="SalesQueryParameters" sap:semantics="parameters">
              <Key><PropertyRef Name="P_Year"/></Key>
              <Property Name="P_Year" Type="Edm.String" Nullable="false" sap:parameter="mandatory"/>
            </EntityType>
            <EntityType Name="SalesQueryResult" sap:semantics="aggregate">
              <Key><PropertyRef Name="ID"/></Key>
              <Property Name="ID" Type="Edm.String" Nullable="false"/>
            </EntityType>
          </Schema>
        </edmx:DataServices>
      </edmx:Edmx>`);
    expect(model.entityTypes["ZSRV.SalesQueryParameters"]!.parameters).toBe(true);
    expect(model.entityTypes["ZSRV.SalesQueryResult"]).not.toHaveProperty("parameters");
  });
});
