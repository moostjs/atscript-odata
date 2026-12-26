import { describe, expect, it } from "vite-plus/test";

import type { PropertyModel, ServiceModel } from "../../edm/model";
import { parseMetadata } from "../../edm/parse";
import { planService } from "../../emit/plan";
import { NS } from "./helpers";

/** A v4 document with one schema `n`; vocabulary terms use the well-known aliases. */
function parse(schemaBody: string): ServiceModel {
  return parseMetadata(`
    <edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
      <edmx:DataServices>
        <Schema Namespace="n" xmlns="http://docs.oasis-open.org/odata/ns/edm">${schemaBody}</Schema>
      </edmx:DataServices>
    </edmx:Edmx>`);
}

function label(text: string): string {
  return `<Annotation Term="Common.Label" String="${text}"/>`;
}

function note(text: string): string {
  return `<Annotation Term="Core.Description" String="${text}"/>`;
}

/** An `<Annotations>` block stating whether the target can be searched and inserted into. */
function restriction(target: string, searchable: boolean, insertable: boolean): string {
  return `
    <Annotations Target="${target}">
      <Annotation Term="Capabilities.SearchRestrictions">
        <Record><PropertyValue Property="Searchable" Bool="${searchable}"/></Record>
      </Annotation>
      <Annotation Term="Capabilities.InsertRestrictions">
        <Record><PropertyValue Property="Insertable" Bool="${insertable}"/></Record>
      </Annotation>
    </Annotations>`;
}

/** Parses annotations written inside a property `p` of an entity type and returns the property. */
function property(annotations: string, type = "Edm.String"): PropertyModel {
  const model = parse(`
    <EntityType Name="T">
      <Key><PropertyRef Name="id"/></Key>
      <Property Name="id" Type="Edm.Int32" Nullable="false"/>
      <Property Name="p" Type="${type}">${annotations}</Property>
      <Property Name="other" Type="Edm.String"/>
    </EntityType>
    <EntityContainer Name="C">
      <EntitySet Name="Ts" EntityType="n.T"/>
      <EntitySet Name="Lookup" EntityType="n.T">
        <Annotation Term="Capabilities.SearchRestrictions">
          <Record><PropertyValue Property="Searchable" Bool="false"/></Record>
        </Annotation>
      </EntitySet>
    </EntityContainer>`);
  return model.entityTypes["n.T"]!.properties.p!;
}

describe("a type definition's labels, texts and bounds", () => {
  const model = parse(`
    <TypeDefinition Name="Percent" UnderlyingType="Edm.Int32">
      ${label("Percentage")}
      ${note("Of the whole")}
      <Annotation Term="Common.QuickInfo" String="In percent"/>
      <Annotation Term="Core.Computed" Bool="true"/>
      <Annotation Term="Validation.Minimum" Int="0">
        <Annotation Term="Validation.Exclusive" Bool="true"/>
      </Annotation>
      <Annotation Term="Validation.Maximum" Int="100"/>
    </TypeDefinition>
    <EntityType Name="T">
      <Key><PropertyRef Name="id"/></Key>
      <Property Name="id" Type="Edm.Int32" Nullable="false"/>
      <Property Name="plain" Type="n.Percent"/>
      <Property Name="own" Type="n.Percent">
        ${label("Discount")}
        <Annotation Term="Validation.Minimum" Int="5"/>
      </Property>
      <Property Name="named" Type="n.Percent">
        <Annotation Term="Org.OData.Display.V1.DisplayName" String="Rebate"/>
      </Property>
    </EntityType>
    <Action Name="Set"><Parameter Name="value" Type="n.Percent"/></Action>
    <EntityContainer Name="C">
      <EntitySet Name="Ts" EntityType="n.T"/>
      <ActionImport Name="Set" Action="n.Set"/>
    </EntityContainer>`);
  const { plain, own, named } = model.entityTypes["n.T"]!.properties;

  it("reach a property of it", () => {
    expect(plain).toMatchObject({
      label: "Percentage",
      description: "Of the whole",
      quickInfo: "In percent",
      minimum: { value: 0, exclusive: true },
      maximum: { value: 100 },
      // What a definition says of the value's life in an entity is no text and no bound.
      computed: false,
      annotations: {},
    });
  });

  it("yield to what the property states itself", () => {
    expect(own).toMatchObject({
      label: "Discount",
      minimum: { value: 5 },
      maximum: { value: 100 },
    });
    expect(own!.minimum).not.toHaveProperty("exclusive");
    expect(named!.label).toBe("Rebate");
  });

  it("reach a parameter, and the generated types", () => {
    expect(model.operations[0]!.parameters[0]).toMatchObject({
      label: "Percentage",
      maximum: { value: 100 },
    });
    const plan = planService(model, { service: "s" });
    const keys = (iface: string, name: string) =>
      plan.interfaces
        .find((i) => i.name === iface)!
        .props.find((p) => p.name === name)!
        .annotations.map((a) => a.key);
    expect(keys("T", "plain")).toEqual([
      "meta.label",
      "meta.description",
      "expect.exclusiveMin",
      "expect.max",
    ]);
    expect(keys("SetParams", "value")).toEqual(["meta.label", "expect.exclusiveMin", "expect.max"]);
  });
});

describe("property semantics from vocabulary terms", () => {
  it.each([
    ["Common.IsCurrency", "currency-code"],
    ["Common.IsUnit", "unit-of-measure"],
    ["Common.IsLanguageIdentifier", "language"],
    ["Common.IsTimezone", "timezone"],
    ["Common.IsFiscalYear", "fiscal-year"],
    ["Common.IsCalendarYear", "calendar-year"],
    ["Common.IsCalendarYearMonth", "year-month"],
    ["Common.IsCalendarDate", "year-month-day"],
    ["Communication.IsEmailAddress", "email"],
    ["Communication.IsPhoneNumber", "tel"],
    ["Core.IsURL", "url"],
  ])("%s → %s", (term, semantics) => {
    const parsed = property(`<Annotation Term="${term}"/>`);
    expect(parsed.semantics).toBe(semantics);
    expect(parsed.annotations).toEqual({});
  });

  it("leaves a semantic term the model has no value for", () => {
    const parsed = property(`<Annotation Term="Common.IsFiscalYearPeriod"/>`);
    expect(parsed).not.toHaveProperty("semantics");
    expect(parsed.annotations).toEqual({ [`@${NS.Common}.IsFiscalYearPeriod`]: true });
  });
});

function displayName(text: string): string {
  return `<Annotation Term="Org.OData.Display.V1.DisplayName" String="${text}"/>`;
}

describe("a property's label", () => {
  it("is Org.OData.Display.V1.DisplayName where Common.Label gives none", () => {
    const parsed = property(displayName("Product Name"));
    expect(parsed.label).toBe("Product Name");
    expect(parsed.annotations).toEqual({});
  });

  it("is Common.Label where both are given", () => {
    for (const both of [
      label("Name") + displayName("Product Name"),
      displayName("Product Name") + label("Name"),
    ]) {
      const parsed = property(both);
      expect(parsed.label).toBe("Name");
      // The display name the label does not represent stays.
      expect(parsed.annotations).toEqual({ "@Org.OData.Display.V1.DisplayName": "Product Name" });
    }
  });

  it("from sap:label wins over the display name too (v2)", () => {
    const model = parseMetadata(`
      <edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"
        xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"
        xmlns:sap="http://www.sap.com/Protocols/SAPData">
        <edmx:DataServices m:DataServiceVersion="2.0">
          <Schema Namespace="n" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
            <EntityType Name="T">
              <Key><PropertyRef Name="id"/></Key>
              <Property Name="id" Type="Edm.Int32" Nullable="false"/>
              <Property Name="p" Type="Edm.String" sap:label="Sap label"/>
            </EntityType>
            <EntityContainer Name="C" m:IsDefaultEntityContainer="true">
              <EntitySet Name="Ts" EntityType="n.T"/>
            </EntityContainer>
            <Annotations Target="n.T/p" xmlns="http://docs.oasis-open.org/odata/ns/edm">
              ${displayName("Display")}
            </Annotations>
          </Schema>
        </edmx:DataServices>
      </edmx:Edmx>`);
    expect(model.entityTypes["n.T"]!.properties.p!.label).toBe("Sap label");
  });
});

describe("values the service computes", () => {
  // CAP's `cuid` key: `ID : UUID` with `Core.ComputedDefaultValue`, on v4 and through its v2 adapter.
  it("reads Core.ComputedDefaultValue as a default the service computes, not as computed", () => {
    const parsed = property(
      `<Annotation Term="Core.ComputedDefaultValue" Bool="true"/>`,
      "Edm.Guid",
    );
    expect(parsed).toMatchObject({ computed: false, computedDefault: true, annotations: {} });
  });

  it("tells it from Core.Computed, and folds neither when it is switched off", () => {
    const computed = property(`<Annotation Term="Core.Computed" Bool="true"/>`, "Edm.Guid");
    const off = property(`<Annotation Term="Core.ComputedDefaultValue" Bool="false"/>`);
    expect(computed).toMatchObject({ computed: true, annotations: {} });
    expect(computed).not.toHaveProperty("computedDefault");
    expect(off).toMatchObject({ computed: false, annotations: {} });
    expect(off).not.toHaveProperty("computedDefault");
  });
});

describe("property annotations that are only partly a model fact", () => {
  it("does not fold a term that is switched off", () => {
    const parsed = property(`
      <Annotation Term="Core.Computed" Bool="false"/>
      <Annotation Term="UI.Hidden" Bool="false"/>
      <Annotation Term="Common.IsUpperCase" Bool="false"/>`);
    expect(parsed).toMatchObject({ computed: false, annotations: {} });
    expect(parsed).not.toHaveProperty("hidden");
    expect(parsed).not.toHaveProperty("upperCase");
  });

  it("keeps a label, a unit or a text that is not what the model field holds", () => {
    const parsed = property(`
      <Annotation Term="Common.Label" Path="other"/>
      <Annotation Term="Measures.ISOCurrency" String="EUR"/>
      <Annotation Term="Common.Text" String="fixed text"/>
      <Annotation Term="Common.Label" Qualifier="Short" String="P"/>`);
    expect(parsed).not.toHaveProperty("label");
    expect(parsed).not.toHaveProperty("unit");
    expect(parsed).not.toHaveProperty("text");
    expect(parsed.annotations).toEqual({
      [`@${NS.Common}.Label`]: { $Path: "other" },
      [`@${NS.Measures}.ISOCurrency`]: "EUR",
      [`@${NS.Common}.Text`]: "fixed text",
      [`@${NS.Common}.Label#Short`]: "P",
    });
  });

  it("reads a field control written as a number", () => {
    expect(property(`<Annotation Term="Common.FieldControl" Int="7"/>`).fieldControl).toEqual({
      static: "Mandatory",
    });
    expect(property(`<Annotation Term="Common.FieldControl" Int="1"/>`).fieldControl).toEqual({
      static: "ReadOnly",
    });
  });

  it("takes a text arrangement written next to Common.Text on the property", () => {
    const parsed = property(`
      <Annotation Term="Common.Text" Path="other"/>
      <Annotation Term="UI.TextArrangement" EnumMember="UI.TextArrangementType/TextSeparate"/>`);
    expect(parsed.text).toEqual({ path: "other", arrangement: "TextSeparate" });
    expect(parsed.annotations).toEqual({});
    expect(property(`<Annotation Term="Common.Text" Path="other"/>`).text).toEqual({
      path: "other",
    });
  });
});

describe("value lists", () => {
  const parameters = `
    <PropertyValue Property="Parameters">
      <Collection>
        <Record Type="Common.ValueListParameterInOut">
          <PropertyValue Property="LocalDataProperty" PropertyPath="p"/>
          <PropertyValue Property="ValueListProperty" String="id"/>
        </Record>
      </Collection>
    </PropertyValue>`;

  it("takes searchSupported of a ValueListMapping from the entity set it points to", () => {
    const mapping = (set: string) =>
      property(`
        <Annotation Term="Common.ValueListMapping">
          <Record><PropertyValue Property="CollectionPath" String="${set}"/>${parameters}</Record>
        </Annotation>`);
    expect(mapping("Ts").valueLists).toEqual([
      {
        collectionPath: "Ts",
        searchSupported: true,
        parameters: [{ kind: "InOut", localProperty: "p", valueListProperty: "id" }],
      },
    ]);
    expect(mapping("Ts").annotations).toEqual({});
    expect(mapping("Lookup").valueLists[0]!.searchSupported).toBe(false);
    // A set of another service: nothing is known about it.
    expect(mapping("Elsewhere").valueLists[0]!.searchSupported).toBe(false);
  });

  it("orders the unqualified list first whatever the document order", () => {
    const parsed = property(`
      <Annotation Term="Common.ValueList" Qualifier="B">
        <Record><PropertyValue Property="CollectionPath" String="Ts"/>${parameters}</Record>
      </Annotation>
      <Annotation Term="Common.ValueList">
        <Record><PropertyValue Property="CollectionPath" String="Lookup"/>${parameters}</Record>
      </Annotation>
      <Annotation Term="Common.ValueList" Qualifier="A">
        <Record><PropertyValue Property="CollectionPath" String="Ts"/>${parameters}</Record>
      </Annotation>`);
    expect(parsed.valueLists.map((list) => list.qualifier)).toEqual([undefined, "B", "A"]);
    expect(parsed.valueLists[0]).not.toHaveProperty("qualifier");
  });

  it("keeps the annotation when a parameter is of a kind the model does not have", () => {
    const parsed = property(`
      <Annotation Term="Common.ValueList">
        <Record>
          <PropertyValue Property="CollectionPath" String="Ts"/>
          <PropertyValue Property="Parameters">
            <Collection>
              <Record Type="Common.ValueListParameterFilterOnly">
                <PropertyValue Property="ValueListProperty" String="id"/>
              </Record>
              <Record Type="Common.ValueListParameterIn">
                <PropertyValue Property="LocalDataProperty" PropertyPath="p"/>
                <PropertyValue Property="ValueListProperty" String="id"/>
                <PropertyValue Property="InitialValueIsSignificant" Bool="true"/>
              </Record>
            </Collection>
          </PropertyValue>
        </Record>
      </Annotation>`);
    expect(parsed.valueLists[0]!.parameters).toEqual([
      { kind: "In", localProperty: "p", valueListProperty: "id" },
    ]);
    expect(parsed.annotations).toHaveProperty(`@${NS.Common}.ValueList`);
  });

  it("ignores a value list with no collection path", () => {
    const parsed = property(
      `<Annotation Term="Common.ValueList"><Record>${parameters}</Record></Annotation>`,
    );
    expect(parsed.valueLists).toEqual([]);
    expect(parsed.annotations).toHaveProperty(`@${NS.Common}.ValueList`);
  });
});

describe("entity set capabilities", () => {
  const types = `
    <EntityType Name="Base" Abstract="true">
      <Key><PropertyRef Name="id"/></Key>
      <Property Name="id" Type="Edm.Int32" Nullable="false"/>
      <NavigationProperty Name="parent" Type="n.Base"/>
    </EntityType>
    <EntityType Name="T" BaseType="n.Base">
      <Property Name="name" Type="Edm.String"/>
      <NavigationProperty Name="children" Type="Collection(n.T)"/>
    </EntityType>`;

  it("takes a SearchRestrictions record as stated search, also without Searchable (true by default)", () => {
    const model = parse(`${types}
      <EntityContainer Name="C">
        <EntitySet Name="Stated" EntityType="n.T">
          <Annotation Term="Capabilities.SearchRestrictions">
            <Record><PropertyValue Property="UnsupportedExpressions" EnumMember="Capabilities.SearchExpressions/AND"/></Record>
          </Annotation>
        </EntitySet>
        <EntitySet Name="Defaulted" EntityType="n.T"/>
      </EntityContainer>`);
    expect(model.entitySets.Stated!.capabilities).toMatchObject({
      searchable: true,
      searchDeclared: true,
    });
    expect(model.entitySets.Defaulted!.capabilities.searchable).toBe(true);
    expect(model.entitySets.Defaulted!.capabilities).not.toHaveProperty("searchDeclared");
  });

  it("folds the switches that turn a whole feature off", () => {
    const model = parse(`${types}
      <EntityContainer Name="C">
        <EntitySet Name="Ts" EntityType="n.T">
          <Annotation Term="Capabilities.FilterRestrictions">
            <Record><PropertyValue Property="Filterable" Bool="false"/></Record>
          </Annotation>
          <Annotation Term="Capabilities.SortRestrictions">
            <Record><PropertyValue Property="Sortable" Bool="false"/></Record>
          </Annotation>
          <Annotation Term="Capabilities.ExpandRestrictions">
            <Record><PropertyValue Property="Expandable" Bool="false"/></Record>
          </Annotation>
          <Annotation Term="Capabilities.UpdateRestrictions">
            <Record><PropertyValue Property="Updatable" Bool="false"/></Record>
          </Annotation>
          <Annotation Term="Common.DraftNode">
            <Record><PropertyValue Property="PreparationAction" String="n.prepare"/></Record>
          </Annotation>
        </EntitySet>
      </EntityContainer>`);
    const set = model.entitySets.Ts!;
    expect(set.capabilities).toMatchObject({
      filterable: false,
      sortable: false,
      updatable: false,
      // Not expandable at all: every navigation property of the type and its base types.
      nonExpandable: ["parent", "children"],
      draft: "node",
    });
    expect(Object.keys(set.annotations)).toEqual([`@${NS.Common}.DraftNode`]);
  });

  it("reads the properties a create must give (InsertRestrictions/RequiredProperties)", () => {
    const model = parse(`${types}
      <EntityContainer Name="C">
        <EntitySet Name="Ts" EntityType="n.T">
          <Annotation Term="Capabilities.InsertRestrictions">
            <Record>
              <PropertyValue Property="Insertable" Bool="true"/>
              <PropertyValue Property="RequiredProperties">
                <Collection><PropertyPath>name</PropertyPath><PropertyPath>id</PropertyPath></Collection>
              </PropertyValue>
            </Record>
          </Annotation>
        </EntitySet>
        <EntitySet Name="Plain" EntityType="n.T"/>
      </EntityContainer>`);
    expect(model.entitySets.Ts!.capabilities.requiredOnInsert).toEqual(["name", "id"]);
    expect(model.entitySets.Ts!.annotations).toEqual({});
    expect(model.entitySets.Plain!.capabilities).not.toHaveProperty("requiredOnInsert");
  });

  it("leaves a dynamic capability at its default and keeps the annotation", () => {
    const model = parse(`${types}
      <EntityContainer Name="C">
        <EntitySet Name="Ts" EntityType="n.T">
          <Annotation Term="Capabilities.DeleteRestrictions">
            <Record><PropertyValue Property="Deletable" Path="canDelete"/></Record>
          </Annotation>
          <Annotation Term="Capabilities.FilterRestrictions">
            <Record>
              <PropertyValue Property="FilterExpressionRestrictions">
                <Collection>
                  <Record>
                    <PropertyValue Property="Property" PropertyPath="name"/>
                    <PropertyValue Property="AllowedExpressions" String="SearchExpression"/>
                  </Record>
                  <Record>
                    <PropertyValue Property="Property" PropertyPath="id"/>
                    <PropertyValue Property="AllowedExpressions" String="MultiValue"/>
                  </Record>
                </Collection>
              </PropertyValue>
            </Record>
          </Annotation>
        </EntitySet>
      </EntityContainer>`);
    const set = model.entitySets.Ts!;
    expect(set.capabilities.deletable).toBe(true);
    // `SearchExpression` is not one of the model's three restrictions.
    expect(set.capabilities.filterRestrictions).toEqual({ id: "multi-value" });
    expect(Object.keys(set.annotations)).toEqual([
      `@${NS.Capabilities}.DeleteRestrictions`,
      `@${NS.Capabilities}.FilterRestrictions`,
    ]);
  });

  it("lets the set override what the entity type and its base type say", () => {
    const model = parse(`${types}
      <EntityContainer Name="C">
        <EntitySet Name="Plain" EntityType="n.T"/>
        <EntitySet Name="Special" EntityType="n.T"/>
      </EntityContainer>
      ${restriction("n.Base", false, false)}
      <Annotations Target="n.T">
        <Annotation Term="Capabilities.InsertRestrictions">
          <Record><PropertyValue Property="Insertable" Bool="true"/></Record>
        </Annotation>
      </Annotations>
      ${restriction("n.C/Special", true, false)}`);
    expect(model.entitySets.Plain!.capabilities).toMatchObject({
      searchable: false,
      insertable: true,
    });
    expect(model.entitySets.Special!.capabilities).toMatchObject({
      searchable: true,
      insertable: false,
    });
    // Taken over by the sets, so no longer on the types.
    expect(model.entityTypes["n.Base"]!.annotations).toEqual({});
    expect(model.entityTypes["n.T"]!.annotations).toEqual({});
  });
});

describe("inline annotations", () => {
  it("are read from every element that has a place in the model", () => {
    const model = parse(`
      ${note("schema")}
      <EntityType Name="T">
        <Key><PropertyRef Name="id"/></Key>
        <Property Name="id" Type="Edm.Int32" Nullable="false">${label("Id")}</Property>
        <NavigationProperty Name="self" Type="n.T">${label("Self")}${note("nav")}</NavigationProperty>
        ${label("Thing")}${note("type")}
      </EntityType>
      <ComplexType Name="X">${label("Complex")}</ComplexType>
      <EnumType Name="E">${note("enum")}<Member Name="A">${label("First")}</Member></EnumType>
      <Function Name="f" IsBound="true">
        <Parameter Name="it" Type="n.T">${note("binding")}</Parameter>
        <Parameter Name="a" Type="Edm.String">${label("Argument")}${note("parameter")}</Parameter>
        <ReturnType Type="Edm.String">${note("result")}</ReturnType>
        ${label("Function")}${note("function")}
      </Function>
      <EntityContainer Name="C">
        ${note("container")}
        <EntitySet Name="Ts" EntityType="n.T">${label("Things")}${note("set")}</EntitySet>
        <Singleton Name="One" Type="n.T">${note("singleton")}</Singleton>
      </EntityContainer>`);
    const description = `@${NS.Core}.Description`;
    const type = model.entityTypes["n.T"]!;
    expect(type).toMatchObject({ label: "Thing", annotations: { [description]: "type" } });
    expect(type.properties.id).toMatchObject({ label: "Id", annotations: {} });
    expect(type.navigations.self).toMatchObject({
      label: "Self",
      annotations: { [description]: "nav" },
    });
    expect(model.complexTypes["n.X"]).toMatchObject({ label: "Complex", annotations: {} });
    expect(model.enumTypes["n.E"]).toMatchObject({
      members: [{ name: "A", value: 0, label: "First" }],
      annotations: { [description]: "enum" },
    });
    expect(model.operations[0]).toMatchObject({
      label: "Function",
      annotations: { [description]: "function" },
      parameters: [{ name: "a", label: "Argument", annotations: { [description]: "parameter" } }],
    });
    expect(model.entitySets.Ts).toMatchObject({
      label: "Things",
      annotations: { [description]: "set" },
    });
    expect(model.singletons.One!.annotations).toEqual({ [description]: "singleton" });
    // The schema and the container share the model's map; the later one wins.
    expect(model.annotations).toEqual({ [description]: "container" });
    // No map of their own: the binding parameter and the return type.
    expect(model.detachedAnnotations).toEqual({
      "n.f(n.T,Edm.String)/it": { valueLists: [], annotations: { [description]: "binding" } },
      "n.f(n.T,Edm.String)/$ReturnType": {
        valueLists: [],
        annotations: { [description]: "result" },
      },
    });
  });
});

/** An `ApplySupported` on `target`, with its list of transformations when one is given. */
const apply = (target: string, transformations?: string[], term = "ApplySupported") => `
  <Annotations Target="${target}"><Annotation Term="Aggregation.${term}"><Record>${
    transformations === undefined
      ? ""
      : `<PropertyValue Property="Transformations"><Collection>${transformations
          .map((name) => `<String>${name}</String>`)
          .join("")}</Collection></PropertyValue>`
  }</Record></Annotation></Annotations>`;

describe("the transformations of $apply", () => {
  const capabilities = (...annotations: string[]) =>
    parse(`
      <EntityType Name="T"><Key><PropertyRef Name="Id"/></Key><Property Name="Id" Type="Edm.String" Nullable="false"/></EntityType>
      <EntityContainer Name="C"><EntitySet Name="S" EntityType="n.T"/></EntityContainer>
      ${annotations.join("")}`).entitySets.S!.capabilities;

  it.each([
    ["the set", apply("n.C/S", ["search", "groupby"])],
    ["its type", apply("n.T", ["filter", "search"])],
    ["the container", apply("n.C", ["search"])],
    ["the container's defaults", apply("n.C", ["search"], "ApplySupportedDefaults")],
  ])("include search where %s lists it", (_where, annotation) => {
    expect(capabilities(annotation)).toMatchObject({ applySupported: true, applySearch: true });
  });

  it("do not include search without a list, or in a list without it", () => {
    for (const annotation of [apply("n.C/S"), apply("n.C/S", ["filter", "groupby"])]) {
      expect(capabilities(annotation)).toMatchObject({ applySupported: true });
      expect(capabilities(annotation)).not.toHaveProperty("applySearch");
    }
  });

  it("are those of the nearest list", () => {
    const container = apply("n.C", ["search"]);
    expect(capabilities(container, apply("n.C/S", ["groupby"]))).not.toHaveProperty("applySearch");
    expect(capabilities(container, apply("n.C/S"))).toMatchObject({ applySearch: true });
  });
});
