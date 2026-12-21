import { describe, expect, it } from "vite-plus/test";

import type { ServiceModel } from "../../edm/model";
import { parseMetadata } from "../../edm/parse";
import { NS } from "./helpers";

const SERVICE = "com.example.orders.v1";

interface Style {
  /** `edmx:Reference` elements. */
  references: string;
  /** Attributes of the `Schema` element after `Namespace`. */
  schemaAlias: string;
  /** Qualifier for names of the service's own schema. */
  self: string;
  common: string;
  ui: string;
  core: string;
  capabilities: string;
  measures: string;
}

function reference(namespace: string, alias: string): string {
  return `<edmx:Reference Uri="/vocabularies/${alias}.xml">
      <edmx:Include Namespace="${namespace}" Alias="${alias}"/>
    </edmx:Reference>`;
}

/** The same service, written the way RAP writes it. */
const RAP: Style = {
  references: [
    reference(NS.Common, "SAP__common"),
    reference(NS.UI, "SAP__UI"),
    reference(NS.Core, "SAP__core"),
    reference(NS.Capabilities, "SAP__capabilities"),
    reference(NS.Measures, "SAP__measures"),
  ].join("\n"),
  schemaAlias: 'Alias="SAP__self"',
  self: "SAP__self",
  common: "SAP__common",
  ui: "SAP__UI",
  core: "SAP__core",
  capabilities: "SAP__capabilities",
  measures: "SAP__measures",
};

/** …the way CAP writes it: vocabulary aliases, no schema alias. */
const CAP: Style = {
  references: [
    reference(NS.Common, "Common"),
    reference(NS.UI, "UI"),
    reference(NS.Core, "Core"),
    reference(NS.Capabilities, "Capabilities"),
    reference(NS.Measures, "Measures"),
  ].join("\n"),
  schemaAlias: "",
  self: SERVICE,
  common: "Common",
  ui: "UI",
  core: "Core",
  capabilities: "Capabilities",
  measures: "Measures",
};

/** …with every name written in full. */
const PLAIN: Style = {
  references: "",
  schemaAlias: "",
  self: SERVICE,
  common: NS.Common,
  ui: NS.UI,
  core: NS.Core,
  capabilities: NS.Capabilities,
  measures: NS.Measures,
};

/** …with the usual vocabulary aliases but no `edmx:Reference` declaring them. */
const UNDECLARED: Style = { ...CAP, references: "" };

/** …with aliases of the author's own choosing. */
const CUSTOM: Style = {
  references: [
    reference(NS.Common, "c"),
    reference(NS.UI, "u"),
    reference(NS.Core, "o"),
    reference(NS.Capabilities, "caps"),
    reference(NS.Measures, "m"),
  ].join("\n"),
  schemaAlias: 'Alias="my"',
  self: "my",
  common: "c",
  ui: "u",
  core: "o",
  capabilities: "caps",
  measures: "m",
};

function document(s: Style): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  ${s.references}
  <edmx:DataServices>
    <Schema Namespace="${SERVICE}" ${s.schemaAlias} xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EnumType Name="Priority">
        <Member Name="Low"/>
        <Member Name="High"/>
      </EnumType>
      <ComplexType Name="Amount">
        <Property Name="value" Type="Edm.Decimal" Scale="2"/>
        <Property Name="currency" Type="Edm.String"/>
      </ComplexType>
      <EntityType Name="Base" Abstract="true">
        <Key><PropertyRef Name="id"/></Key>
        <Property Name="id" Type="Edm.Guid" Nullable="false"/>
      </EntityType>
      <EntityType Name="Order" BaseType="${s.self}.Base">
        <Property Name="priority" Type="${s.self}.Priority"/>
        <Property Name="amounts" Type="Collection(${s.self}.Amount)"/>
        <Property Name="customer_id" Type="Edm.Guid"/>
        <Property Name="status" Type="Edm.String">
          <Annotation Term="${s.common}.Label" String="Status"/>
        </Property>
        <Property Name="statusText" Type="Edm.String"/>
        <Property Name="total" Type="Edm.Decimal"/>
        <Property Name="currency" Type="Edm.String"/>
        <NavigationProperty Name="customer" Type="${s.self}.Customer" Partner="orders">
          <ReferentialConstraint Property="customer_id" ReferencedProperty="id"/>
        </NavigationProperty>
      </EntityType>
      <EntityType Name="Customer" BaseType="${s.self}.Base">
        <Property Name="name" Type="Edm.String"/>
        <NavigationProperty Name="orders" Type="Collection(${s.self}.Order)" Partner="customer"/>
      </EntityType>
      <Action Name="close" IsBound="true">
        <Parameter Name="it" Type="${s.self}.Order"/>
        <Parameter Name="priority" Type="${s.self}.Priority"/>
        <ReturnType Type="Collection(${s.self}.Amount)"/>
      </Action>
      <Function Name="find">
        <Parameter Name="name" Type="Edm.String"/>
        <ReturnType Type="Collection(${s.self}.Customer)"/>
      </Function>
      <EntityContainer Name="Container">
        <EntitySet Name="Orders" EntityType="${s.self}.Order">
          <NavigationPropertyBinding Path="customer" Target="${s.self}.Container/Customers"/>
        </EntitySet>
        <EntitySet Name="Customers" EntityType="${s.self}.Customer">
          <NavigationPropertyBinding Path="orders" Target="Orders"/>
        </EntitySet>
        <FunctionImport Name="Find" Function="${s.self}.find" EntitySet="${s.self}.Container/Customers"/>
      </EntityContainer>
      <Annotations Target="${s.self}.Order">
        <Annotation Term="${s.common}.Label" String="Order"/>
        <Annotation Term="${s.ui}.LineItem" Qualifier="Short">
          <Collection>
            <Record Type="${s.ui}.DataFieldForAnnotation">
              <PropertyValue Property="Target" AnnotationPath="customer/@${s.ui}.FieldGroup#Main"/>
              <PropertyValue Property="Importance" EnumMember="${s.ui}.ImportanceType/High"/>
            </Record>
          </Collection>
        </Annotation>
      </Annotations>
      <Annotations Target="${s.self}.Order/status">
        <Annotation Term="${s.common}.Text" Path="statusText">
          <Annotation Term="${s.ui}.TextArrangement" EnumMember="${s.ui}.TextArrangementType/TextFirst"/>
        </Annotation>
        <Annotation Term="${s.common}.ValueList">
          <Record Type="${s.common}.ValueListType">
            <PropertyValue Property="CollectionPath" String="Customers"/>
            <PropertyValue Property="Parameters">
              <Collection>
                <Record Type="${s.common}.ValueListParameterInOut">
                  <PropertyValue Property="LocalDataProperty" PropertyPath="status"/>
                  <PropertyValue Property="ValueListProperty" String="name"/>
                </Record>
              </Collection>
            </PropertyValue>
          </Record>
        </Annotation>
        <Annotation Term="${s.common}.FieldControl" EnumMember="${s.common}.FieldControlType/ReadOnly"/>
      </Annotations>
      <Annotations Target="${s.self}.Order/total">
        <Annotation Term="${s.measures}.ISOCurrency" Path="currency"/>
        <Annotation Term="${s.core}.Computed"/>
      </Annotations>
      <Annotations Target="${s.self}.Container/Orders">
        <Annotation Term="${s.capabilities}.DeleteRestrictions">
          <Record>
            <PropertyValue Property="Deletable" Bool="false"/>
          </Record>
        </Annotation>
        <Annotation Term="${s.core}.OptimisticConcurrency">
          <Collection/>
        </Annotation>
      </Annotations>
      <Annotations Target="${s.self}.Container">
        <Annotation Term="${s.core}.Description" String="Orders"/>
      </Annotations>
      <Annotations Target="${s.self}.close(${s.self}.Order)">
        <Annotation Term="${s.common}.Label" String="Close"/>
        <Annotation Term="${s.core}.OperationAvailable" Path="it/status"/>
      </Annotations>
      <Annotations Target="${s.self}.close(${s.self}.Order)/priority">
        <Annotation Term="${s.common}.Label" String="Priority"/>
      </Annotations>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;
}

/**
 * The model without the fields that record how the document itself was written: the aliases it
 * declares (`schemas`, `references`) and `vendor`, which is derived from them (`SAP__` aliases are
 * what marks a RAP document).
 */
/**
 * The model without what the writing of a document does not decide: its references and schemas,
 * the vendor, and what the vendor decides (an empty `Core.OptimisticConcurrency`, kept off SAP).
 */
function normalized(model: ServiceModel): Omit<ServiceModel, "references" | "schemas" | "vendor"> {
  const {
    references: _references,
    schemas: _schemas,
    vendor: _vendor,
    ...rest
  } = structuredClone(model);
  for (const set of Object.values(rest.entitySets)) {
    if (set.capabilities.optimisticConcurrency?.length === 0) {
      delete set.capabilities.optimisticConcurrency;
    }
  }
  return rest;
}

describe("alias resolution", () => {
  const rap = parseMetadata(document(RAP));

  it("marks only the RAP-aliased writing of the service as an SAP document", () => {
    expect(rap.vendor).toBe("sap");
    for (const style of [CAP, PLAIN, UNDECLARED, CUSTOM]) {
      expect(parseMetadata(document(style))).not.toHaveProperty("vendor");
    }
  });

  it("records the aliases a document declares", () => {
    expect(rap.schemas).toEqual([{ namespace: SERVICE, alias: "SAP__self" }]);
    expect(rap.references[0]).toEqual({
      uri: "/vocabularies/SAP__common.xml",
      includes: [{ namespace: NS.Common, alias: "SAP__common" }],
    });
    expect(parseMetadata(document(PLAIN))).toMatchObject({
      schemas: [{ namespace: SERVICE }],
      references: [],
    });
  });

  it("resolves every kind of name to its full namespace", () => {
    const order = rap.entityTypes[`${SERVICE}.Order`]!;
    expect(order.baseType).toBe(`${SERVICE}.Base`);
    expect(order.properties.priority!.type).toEqual({ kind: "enum", name: `${SERVICE}.Priority` });
    expect(order.properties.amounts).toMatchObject({
      type: { kind: "complex", name: `${SERVICE}.Amount` },
      collection: true,
    });
    expect(order.navigations.customer!.target).toBe(`${SERVICE}.Customer`);
    expect(rap.entitySets.Orders).toMatchObject({
      entityType: `${SERVICE}.Order`,
      navigationBindings: { customer: "Customers" },
    });
    expect(order.label).toBe("Order");
    expect(order.annotations).toEqual({
      [`@${NS.UI}.LineItem#Short`]: [
        {
          "@type": `${NS.UI}.DataFieldForAnnotation`,
          Target: { $AnnotationPath: `customer/@${NS.UI}.FieldGroup#Main` },
          Importance: "High",
        },
      ],
    });
    expect(order.properties.status).toMatchObject({
      label: "Status",
      text: { path: "statusText", arrangement: "TextFirst" },
      fieldControl: { static: "ReadOnly" },
      valueLists: [
        {
          collectionPath: "Customers",
          searchSupported: true,
          parameters: [{ kind: "InOut", localProperty: "status", valueListProperty: "name" }],
        },
      ],
      annotations: {},
    });
    expect(order.properties.total).toMatchObject({
      computed: true,
      unit: { kind: "currency", path: "currency" },
    });
    expect(rap.entitySets.Orders!.capabilities).toMatchObject({ deletable: false });
    // An SAP service declares an empty list on sets whose entities carry no ETag.
    expect(rap.entitySets.Orders!.capabilities).not.toHaveProperty("optimisticConcurrency");
    expect(rap.annotations).toEqual({ [`@${NS.Core}.Description`]: "Orders" });

    const [close, find] = rap.operations;
    expect(close).toMatchObject({
      name: `${SERVICE}.close`,
      binding: { type: { kind: "entity", name: `${SERVICE}.Order` }, collection: false },
      returnType: { type: { kind: "complex", name: `${SERVICE}.Amount` }, collection: true },
      label: "Close",
      // The path of the bound entity: the binding parameter `it` left out.
      available: "status",
      annotations: {},
    });
    expect(close!.parameters[0]).toMatchObject({
      name: "priority",
      type: { kind: "enum", name: `${SERVICE}.Priority` },
      label: "Priority",
    });
    expect(find).toMatchObject({ importName: "Find", returnEntitySet: "Customers" });
  });

  it("reads an empty Core.OptimisticConcurrency as a version token everywhere but on SAP", () => {
    for (const style of [CAP, PLAIN, UNDECLARED, CUSTOM]) {
      const orders = parseMetadata(document(style)).entitySets.Orders!;
      expect(orders.capabilities.optimisticConcurrency).toEqual([]);
    }
    expect(rap.entitySets.Orders!.capabilities.optimisticConcurrency).toBeUndefined();
  });

  it.each([
    ["CAP style (Common, UI, … and no schema alias)", CAP],
    ["no aliases at all", PLAIN],
    ["well-known aliases with no edmx:Reference", UNDECLARED],
    ["aliases of the author's own choosing", CUSTOM],
  ])("normalizes identically to the RAP style: %s", (_name, style) => {
    expect(normalized(parseMetadata(document(style)))).toEqual(normalized(rap));
  });

  it("lets a declared alias win over the well-known one of the same name", () => {
    const model = parseMetadata(`
      <edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
        <edmx:Reference Uri="other.xml">
          <edmx:Include Namespace="org.example.vocabulary" Alias="Common"/>
        </edmx:Reference>
        <edmx:DataServices>
          <Schema Namespace="n" xmlns="http://docs.oasis-open.org/odata/ns/edm">
            <EntityType Name="T">
              <Property Name="p" Type="Edm.String">
                <Annotation Term="Common.Label" String="not the SAP term"/>
                <Annotation Term="Unknown.Term" String="kept as written"/>
              </Property>
            </EntityType>
          </Schema>
        </edmx:DataServices>
      </edmx:Edmx>`);
    const property = model.entityTypes["n.T"]!.properties.p!;
    expect(property).not.toHaveProperty("label");
    expect(property.annotations).toEqual({
      "@org.example.vocabulary.Label": "not the SAP term",
      "@Unknown.Term": "kept as written",
    });
  });

  it("reads the capabilities as RAP's value-help services misspell them", () => {
    const model = parseMetadata(`
      <edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
        <edmx:DataServices>
          <Schema Namespace="n" xmlns="http://docs.oasis-open.org/odata/ns/edm">
            <EntityType Name="T">
              <Key><PropertyRef Name="Code"/></Key>
              <Property Name="Code" Type="Edm.String" Nullable="false"/>
            </EntityType>
            <EntityContainer Name="C"><EntitySet Name="Ts" EntityType="n.T"/></EntityContainer>
            <Annotations Target="n.C/Ts">
              <Annotation Term="SAP__capabilties.InsertRestrictions">
                <Record><PropertyValue Property="Insertable" Bool="false"/></Record>
              </Annotation>
              <Annotation Term="SAP__capabilties.FilterRestrictions">
                <Record>
                  <PropertyValue Property="FilterExpressionRestrictions">
                    <Collection>
                      <Record>
                        <PropertyValue Property="Property" PropertyPath="Code"/>
                        <PropertyValue Property="AllowedExpressions" String="Multivalue"/>
                      </Record>
                    </Collection>
                  </PropertyValue>
                </Record>
              </Annotation>
            </Annotations>
          </Schema>
        </edmx:DataServices>
      </edmx:Edmx>`);
    const set = model.entitySets.Ts!;
    expect(set.capabilities.insertable).toBe(false);
    expect(set.capabilities.filterRestrictions).toEqual({ Code: "multi-value" });
    expect(set.annotations).toEqual({});
  });

  it("resolves v2 aliases declared by edmx:Reference/Include and by Using", () => {
    const model = parseMetadata(`
      <edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx">
        <edmx:Reference Uri="common.xml" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
          <edmx:Include Namespace="${NS.Common}" Alias="C"/>
        </edmx:Reference>
        <edmx:DataServices>
          <Schema Namespace="Shared.Types" xmlns="http://schemas.microsoft.com/ado/2009/11/edm">
            <ComplexType Name="Address">
              <Property Name="City" Type="Edm.String"/>
            </ComplexType>
          </Schema>
          <Schema Namespace="Main" xmlns="http://schemas.microsoft.com/ado/2009/11/edm">
            <Using Namespace="Shared.Types" Alias="S"/>
            <EntityType Name="Person">
              <Key><PropertyRef Name="Id"/></Key>
              <Property Name="Id" Type="Edm.Int32" Nullable="false"/>
              <Property Name="Home" Type="S.Address"/>
            </EntityType>
            <Annotations Target="Main.Person/Id" xmlns="http://docs.oasis-open.org/odata/ns/edm">
              <Annotation Term="C.Label" String="Identifier"/>
            </Annotations>
          </Schema>
        </edmx:DataServices>
      </edmx:Edmx>`);
    const person = model.entityTypes["Main.Person"]!;
    expect(person.properties.Home!.type).toEqual({ kind: "complex", name: "Shared.Types.Address" });
    expect(person.properties.Id!.label).toBe("Identifier");
  });
});
