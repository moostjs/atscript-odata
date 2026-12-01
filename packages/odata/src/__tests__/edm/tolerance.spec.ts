import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { parseMetadata, type ParseWarning } from "../../edm/parse";
import { FIXTURES_DIR, parseFixture } from "./helpers";

const V4_OPEN = `<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">`;

function v4(schemaBody: string, version = "4.0"): string {
  return `<edmx:Edmx Version="${version}" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
    <edmx:DataServices>
      <Schema Namespace="n" xmlns="http://docs.oasis-open.org/odata/ns/edm">${schemaBody}</Schema>
    </edmx:DataServices>
  </edmx:Edmx>`;
}

/** Looks a name up by key: plain property access would find the members of Object.prototype. */
function at<T>(record: Record<string, T>, key: string): T {
  return record[key]!;
}

describe("parseMetadata: input that is not a usable EDMX document", () => {
  it.each([
    ["an empty string", ""],
    ["plain text", "Service Unavailable"],
    ["JSON", '{"$Version":"4.01","$EntityContainer":"n.Container"}'],
  ])("rejects %s", (_name, input) => {
    expect(() => parseMetadata(input)).toThrow(/Not an EDMX document/);
  });

  it("rejects XML with another root element and names it", () => {
    expect(() => parseMetadata("<html><body>Logon</body></html>")).toThrow(
      "Not an EDMX document: root element is <html>, expected <edmx:Edmx>",
    );
    expect(() =>
      parseMetadata('<Schema Namespace="n" xmlns="http://docs.oasis-open.org/odata/ns/edm"/>'),
    ).toThrow(/root element is <Schema>/);
  });

  it("rejects an EDMX document with no schema", () => {
    expect(() => parseMetadata(`${V4_OPEN}<edmx:DataServices/></edmx:Edmx>`)).toThrow(
      "EDMX document has no Schema element",
    );
  });

  it("rejects an EDMX version it does not know", () => {
    expect(() => parseMetadata(v4("", "3.0"))).toThrow(/Unsupported EDMX version "3.0"/);
  });
});

describe("parseMetadata: tolerance", () => {
  it("accepts an empty schema, a byte order mark and a missing Version", () => {
    const byteOrderMark = String.fromCharCode(0xfeff);
    const model = parseMetadata(byteOrderMark + v4(""));
    expect(model).toEqual({
      version: "v4",
      edmxVersion: "4.0",
      schemas: [{ namespace: "n" }],
      entityTypes: {},
      complexTypes: {},
      enumTypes: {},
      typeDefinitions: {},
      entitySets: {},
      singletons: {},
      operations: [],
      references: [],
      annotations: {},
    });
    // The version is then inferred from the EDMX namespace.
    const unversioned = (namespace: string) =>
      parseMetadata(
        `<edmx:Edmx xmlns:edmx="${namespace}"><edmx:DataServices><Schema Namespace="n"/></edmx:DataServices></edmx:Edmx>`,
      );
    expect(unversioned("http://docs.oasis-open.org/odata/ns/edmx").version).toBe("v4");
    expect(unversioned("http://schemas.microsoft.com/ado/2007/06/edmx").version).toBe("v2");
  });

  it("treats EDMX 4.01 as v4", () => {
    expect(parseMetadata(v4("", "4.01"))).toMatchObject({ version: "v4", edmxVersion: "4.01" });
  });

  it("ignores unknown elements and attributes", () => {
    const model = parseMetadata(
      v4(`
        <Unheard Of="yes"><Deeper/></Unheard>
        <EntityType Name="T" Shiny="true" x:custom="1" xmlns:x="urn:x">
          <Key><PropertyRef Name="id"/><Surprise/></Key>
          <Property Name="id" Type="Edm.Int32" Nullable="false" Sparkle="7"/>
          <Property Name="odd" Type="Edm.SomethingNew" MaxLength="lots" Precision="" Scale="-"/>
          <Widget Name="w"/>
        </EntityType>
        <EntityContainer Name="C">
          <EntitySet Name="Ts" EntityType="n.T"><Gadget/></EntitySet>
          <Thingamajig Name="x"/>
        </EntityContainer>`),
    );
    const type = model.entityTypes["n.T"]!;
    expect(type.key).toEqual(["id"]);
    expect(Object.keys(type.properties)).toEqual(["id", "odd"]);
    // An unknown Edm type is untyped; facets that are not numbers are dropped.
    expect(type.properties.odd).toEqual({
      name: "odd",
      type: { kind: "primitive", name: "Untyped" },
      collection: false,
      nullable: true,
      computed: false,
      immutable: false,
      updateOnly: false,
      valueLists: [],
      annotations: {},
    });
    expect(Object.keys(model.entitySets)).toEqual(["Ts"]);
  });

  it("reports a type that no schema declares and treats it as untyped", () => {
    const warnings: ParseWarning[] = [];
    const model = parseMetadata(
      v4(`<ComplexType Name="C"><Property Name="p" Type="elsewhere.Thing"/></ComplexType>`),
      { onWarning: (warning) => warnings.push(warning) },
    );
    expect(model.complexTypes["n.C"]!.properties.p!.type).toEqual({
      kind: "primitive",
      name: "Untyped",
    });
    expect(warnings).toEqual([
      {
        code: "unresolved-type",
        message: 'Type "elsewhere.Thing" is not declared in this document',
      },
    ]);
  });

  it("reports an import of an operation the document does not declare", () => {
    const warnings: ParseWarning[] = [];
    const model = parseMetadata(
      v4(
        `<EntityContainer Name="C"><FunctionImport Name="Lost" Function="n.lost"/></EntityContainer>`,
      ),
      { onWarning: (warning) => warnings.push(warning) },
    );
    expect(model.operations).toEqual([]);
    expect(warnings.map((warning) => warning.code)).toEqual(["unresolved-operation-import"]);
  });

  it("resolves declarations whatever their order in the document", () => {
    const model = parseMetadata(
      v4(`
        <EntityContainer Name="C">
          <EntitySet Name="Ts" EntityType="n.T"/>
          <ActionImport Name="Go" Action="n.go"/>
        </EntityContainer>
        <Annotations Target="n.T/c">
          <Annotation Term="Common.Label" String="Colour"/>
        </Annotations>
        <Action Name="go"><Parameter Name="c" Type="n.Colour"/></Action>
        <EntityType Name="T">
          <Key><PropertyRef Name="id"/></Key>
          <Property Name="id" Type="Edm.Int32" Nullable="false"/>
          <Property Name="c" Type="n.Colour"/>
        </EntityType>
        <EnumType Name="Colour"><Member Name="Red"/></EnumType>`),
    );
    expect(model.entityTypes["n.T"]!.properties.c).toMatchObject({
      type: { kind: "enum", name: "n.Colour" },
      label: "Colour",
    });
    expect(model.operations[0]).toMatchObject({ name: "n.go", importName: "Go" });
  });

  it("survives names that collide with Object.prototype", () => {
    const model = parseMetadata(
      v4(`
        <EntityType Name="constructor">
          <Key><PropertyRef Name="toString"/></Key>
          <Property Name="toString" Type="Edm.String" Nullable="false"/>
          <Property Name="hasOwnProperty" Type="n.valueOf"/>
          <Property Name="__proto__" Type="Edm.String"/>
        </EntityType>
        <ComplexType Name="valueOf"/>
        <EntityContainer Name="C">
          <EntitySet Name="constructor" EntityType="n.constructor"/>
        </EntityContainer>
        <Annotations Target="n.constructor/toString">
          <Annotation Term="Common.Label" String="To string"/>
        </Annotations>
        <Annotations Target="n.constructor/valueOf">
          <Annotation Term="Common.Label" String="No such property"/>
        </Annotations>`),
    );
    const type = at(model.entityTypes, "n.constructor");
    expect(Object.keys(type.properties)).toEqual(["toString", "hasOwnProperty"]);
    expect(at(type.properties, "toString").label).toBe("To string");
    expect(at(type.properties, "hasOwnProperty").type).toEqual({
      kind: "complex",
      name: "n.valueOf",
    });
    expect(at(model.entitySets, "constructor").entityType).toBe("n.constructor");
    expect(Object.keys(model.detachedAnnotations!)).toEqual(["n.constructor/valueOf"]);
  });
});

describe("parseMetadata: the model is plain data", () => {
  const fixtures = readdirSync(FIXTURES_DIR).filter((file) => file.endsWith(".xml"));

  it.each(fixtures)("%s survives a JSON round trip unchanged", (file) => {
    const { model } = parseFixture(file);
    // toStrictEqual also fails on a key holding `undefined`, which JSON would drop.
    expect(JSON.parse(JSON.stringify(model))).toStrictEqual(model);
  });

  it.each(fixtures)("%s parses to the same model every time", (file) => {
    expect(parseFixture(file).model).toEqual(parseFixture(file).model);
  });
});

describe("src/edm is browser-safe", () => {
  const directory = join(import.meta.dirname, "../../edm");

  it.each(readdirSync(directory).filter((file) => file.endsWith(".ts")))(
    "%s imports nothing from node",
    (file) => {
      const source = readFileSync(join(directory, file), "utf8");
      expect(source).not.toMatch(/from\s+["']node:/);
      expect(source).not.toMatch(/\brequire\(/);
      expect(source).not.toMatch(/\b(process|Buffer|__dirname)\b/);
    },
  );
});
