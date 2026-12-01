import { describe, expect, it } from "vite-plus/test";

import type { AnnotationMap } from "../../edm/model";
import { parseMetadata } from "../../edm/parse";
import { NS } from "./helpers";

/** Parses `<Annotation>` elements written inside an entity type and returns its annotation map. */
function annotationsOf(body: string): AnnotationMap {
  const model = parseMetadata(`
    <edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
      <edmx:Reference Uri="ui.xml">
        <edmx:Include Namespace="com.sap.vocabularies.UI.v1" Alias="UI"/>
      </edmx:Reference>
      <edmx:DataServices>
        <Schema Namespace="my.model" Alias="self" xmlns="http://docs.oasis-open.org/odata/ns/edm">
          <EntityType Name="Thing">
            <Key><PropertyRef Name="id"/></Key>
            <Property Name="id" Type="Edm.Int32" Nullable="false"/>
            ${body}
          </EntityType>
        </Schema>
      </edmx:DataServices>
    </edmx:Edmx>`);
  return model.entityTypes["my.model.Thing"]!.annotations;
}

function valueOf(expression: string): unknown {
  return annotationsOf(`<Annotation Term="x.T">${expression}</Annotation>`)["@x.T"];
}

describe("annotation expressions", () => {
  it("reads constants written as attributes", () => {
    const annotations = annotationsOf(`
      <Annotation Term="x.String" String="plain &amp; simple"/>
      <Annotation Term="x.Empty" String=""/>
      <Annotation Term="x.Bool" Bool="true"/>
      <Annotation Term="x.False" Bool="false"/>
      <Annotation Term="x.Int" Int="42"/>
      <Annotation Term="x.BigInt" Int="9007199254740993"/>
      <Annotation Term="x.Decimal" Decimal="3.14"/>
      <Annotation Term="x.LongDecimal" Decimal="12345678901234567890.123456789"/>
      <Annotation Term="x.Float" Float="-1.5e3"/>
      <Annotation Term="x.Infinity" Float="INF"/>
      <Annotation Term="x.Date" Date="2024-02-29"/>
      <Annotation Term="x.DateTimeOffset" DateTimeOffset="2024-02-29T12:00:00Z"/>
      <Annotation Term="x.Duration" Duration="P7D"/>
      <Annotation Term="x.TimeOfDay" TimeOfDay="21:45:00"/>
      <Annotation Term="x.Guid" Guid="21EC2020-3AEA-1069-A2DD-08002B30309D"/>
      <Annotation Term="x.Binary" Binary="T0RhdGE"/>
      <Annotation Term="x.Enum" EnumMember="self.Color/Red"/>
      <Annotation Term="x.Flags" EnumMember="self.Pattern/Striped self.Pattern/Dotted"/>
      <Annotation Term="x.Tag"/>`);
    expect(annotations).toEqual({
      "@x.String": "plain & simple",
      "@x.Empty": "",
      "@x.Bool": true,
      "@x.False": false,
      "@x.Int": 42,
      // Numbers that a double cannot hold exactly stay strings.
      "@x.BigInt": "9007199254740993",
      "@x.Decimal": 3.14,
      "@x.LongDecimal": "12345678901234567890.123456789",
      "@x.Float": -1500,
      "@x.Infinity": "INF",
      "@x.Date": "2024-02-29",
      "@x.DateTimeOffset": "2024-02-29T12:00:00Z",
      "@x.Duration": "P7D",
      "@x.TimeOfDay": "21:45:00",
      "@x.Guid": "21EC2020-3AEA-1069-A2DD-08002B30309D",
      "@x.Binary": "T0RhdGE",
      "@x.Enum": "Red",
      "@x.Flags": "Striped Dotted",
      // A term with no value is a tag.
      "@x.Tag": true,
    });
  });

  it("reads constants written as elements", () => {
    expect(valueOf("<String>multi\n   line</String>")).toBe("multi\n   line");
    expect(valueOf("<String/>")).toBe("");
    expect(valueOf("<String><![CDATA[a < b &amp; c]]></String>")).toBe("a < b &amp; c");
    expect(valueOf("<String>&#x41;&#66;&lt;&quot;</String>")).toBe('AB<"');
    expect(valueOf("<String> </String>")).toBe(" ");
    expect(valueOf("<Bool> false </Bool>")).toBe(false);
    expect(valueOf("<Int> -7 </Int>")).toBe(-7);
    expect(valueOf("<Path> a/b </Path>")).toEqual({ $Path: "a/b" });
    expect(valueOf("<Decimal>0.5</Decimal>")).toBe(0.5);
    expect(valueOf("<Float>NaN</Float>")).toBe("NaN");
    expect(valueOf("<Date>2024-01-01</Date>")).toBe("2024-01-01");
    expect(valueOf("<EnumMember>self.Color/Green</EnumMember>")).toBe("Green");
    expect(valueOf("<Null/>")).toBeNull();
  });

  it("reads every kind of path, as attribute and as element", () => {
    const annotations = annotationsOf(`
      <Annotation Term="x.Path" Path="to_Customer/Name"/>
      <Annotation Term="x.PropertyPath" PropertyPath="id"/>
      <Annotation Term="x.NavigationPropertyPath" NavigationPropertyPath="to_Customer"/>
      <Annotation Term="x.AnnotationPath" AnnotationPath="to_Customer/@UI.LineItem#Short"/>
      <Annotation Term="x.ModelElementPath" ModelElementPath="/self.Container/Things"/>
      <Annotation Term="x.Element"><Path>self.Special/id</Path></Annotation>`);
    expect(annotations).toEqual({
      "@x.Path": { $Path: "to_Customer/Name" },
      "@x.PropertyPath": { $PropertyPath: "id" },
      "@x.NavigationPropertyPath": { $NavigationPropertyPath: "to_Customer" },
      // Aliases inside a path are resolved too: the term and the type cast.
      "@x.AnnotationPath": { $AnnotationPath: `to_Customer/@${NS.UI}.LineItem#Short` },
      "@x.ModelElementPath": { $ModelElementPath: "/my.model.Container/Things" },
      "@x.Element": { $Path: "my.model.Special/id" },
    });
  });

  it("reads collections and records, with Type and nested annotations", () => {
    expect(valueOf("<Collection/>")).toEqual([]);
    expect(valueOf("<Collection><String>a</String><Int>1</Int><Null/></Collection>")).toEqual([
      "a",
      1,
      null,
    ]);
    expect(
      valueOf(`
        <Record Type="UI.DataFieldForAction">
          <PropertyValue Property="Label" String="Go"/>
          <PropertyValue Property="Inline"/>
          <PropertyValue Property="Value">
            <Record>
              <PropertyValue Property="Deep" Path="id"/>
            </Record>
          </PropertyValue>
          <PropertyValue Property="Criticality" Int="3">
            <Annotation Term="UI.Importance" EnumMember="UI.ImportanceType/High"/>
          </PropertyValue>
          <Annotation Term="UI.Hidden" Bool="true"/>
        </Record>`),
    ).toEqual({
      "@type": `${NS.UI}.DataFieldForAction`,
      Label: "Go",
      Inline: true,
      Value: { Deep: { $Path: "id" } },
      Criticality: 3,
      [`Criticality@${NS.UI}.Importance`]: "High",
      [`@${NS.UI}.Hidden`]: true,
    });
    expect(valueOf('<Record Type="Collection(self.Row)"/>')).toEqual({
      "@type": "Collection(my.model.Row)",
    });
  });

  it("keys an annotation nested in an annotation by both terms", () => {
    expect(
      annotationsOf(`
        <Annotation Term="UI.LineItem" Qualifier="Wide">
          <Collection/>
          <Annotation Term="UI.Criticality" Qualifier="q" Int="1"/>
        </Annotation>`),
    ).toEqual({
      [`@${NS.UI}.LineItem#Wide`]: [],
      [`@${NS.UI}.LineItem#Wide@${NS.UI}.Criticality#q`]: 1,
    });
  });

  it("keeps an annotation written inside a dynamic expression", () => {
    expect(
      valueOf(`
        <Apply Function="odata.fillUriTemplate">
          <String>x</String>
          <Annotation Term="UI.Hidden"/>
        </Apply>`),
    ).toEqual({
      $Apply: ["x"],
      [`@${NS.UI}.Hidden`]: true,
    });
  });

  it("does not throw on an expression it does not know", () => {
    expect(valueOf("<Frobnicate><Int>1</Int><Whatever>x</Whatever></Frobnicate>")).toEqual({
      $Frobnicate: [1, { $Whatever: "x" }],
    });
    expect(valueOf("<Collection><Mystery/></Collection>")).toEqual([{ $Mystery: "" }]);
  });
});
