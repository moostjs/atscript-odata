import { createFormDef } from "@atscript/ui";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { parseMetadata } from "../../edm/parse";
import { buildTypes } from "../../emit/build-types";
import { planService } from "../../emit/plan";
import { printAs } from "../../emit/print-as";
import type { PlanProp, ServicePlan } from "../../emit/types";
import { compileAs, removeTempDirs, type Compiled, type Loaded } from "./compile";

afterAll(removeTempDirs);

/**
 * SYNTHETIC: an SAP Gateway style OData v2 service. Numeric text (`NonNegative`) and upper case
 * (`UpperCase`) are written as `sap:display-format`, on every field of an ABAP domain alike.
 */
const V2 = `
  <edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"
      xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"
      xmlns:sap="http://www.sap.com/Protocols/SAPData">
    <edmx:DataServices m:DataServiceVersion="2.0">
      <Schema Namespace="ZMY_SERVICE_SRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
        <EntityType Name="Product">
          <Key><PropertyRef Name="ProductId"/></Key>
          <Property Name="ProductId" Type="Edm.String" Nullable="false" MaxLength="10"
              sap:display-format="NonNegative"/>
          <Property Name="BatchNo" Type="Edm.String" MaxLength="10" sap:display-format="NonNegative"/>
          <Property Name="Counter" Type="Edm.String" MaxLength="4" sap:display-format="NonNegative"
              sap:creatable="false" sap:updatable="false"/>
          <Property Name="Level" Type="Edm.Int16" sap:display-format="NonNegative"/>
          <Property Name="Name" Type="Edm.String" MaxLength="40" sap:display-format="UpperCase"/>
          <Property Name="Active" Type="Edm.Boolean" sap:display-format="UpperCase"/>
          <Property Name="Amount" Type="Edm.Decimal" Precision="13" Scale="2"
              sap:display-format="UpperCase"/>
        </EntityType>
        <EntityContainer Name="ZMY_SERVICE_SRV_Entities" m:IsDefaultEntityContainer="true">
          <EntitySet Name="ProductSet" EntityType="ZMY_SERVICE_SRV.Product"/>
        </EntityContainer>
      </Schema>
    </edmx:DataServices>
  </edmx:Edmx>`;

/** SYNTHETIC: an OData v4 service with vocabulary annotations, as SAP CAP or RAP write them. */
const V4 = `
  <edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
    <edmx:DataServices>
      <Schema Namespace="my.service" xmlns="http://docs.oasis-open.org/odata/ns/edm">
        <EntityType Name="Product">
          <Key><PropertyRef Name="ID"/></Key>
          <Property Name="ID" Type="Edm.String" Nullable="false" MaxLength="10">
            <Annotation Term="Common.IsDigitSequence"/>
          </Property>
          <Property Name="batchNo" Type="Edm.String" MaxLength="10">
            <Annotation Term="Common.IsDigitSequence"/>
          </Property>
          <Property Name="counter" Type="Edm.String">
            <Annotation Term="Common.IsDigitSequence"/>
            <Annotation Term="Core.Computed"/>
          </Property>
          <Property Name="codes" Type="Collection(Edm.String)">
            <Annotation Term="Common.IsDigitSequence"/>
          </Property>
          <Property Name="active" Type="Edm.Boolean">
            <Annotation Term="Common.IsUpperCase"/>
          </Property>
          <Property Name="notes" Type="Edm.String" MaxLength="500">
            <Annotation Term="UI.MultiLineText"/>
          </Property>
          <Property Name="remark" Type="Edm.String">
            <Annotation Term="UI.MultiLineText" Bool="false"/>
          </Property>
          <Property Name="name" Type="Edm.String">
            <Annotation Term="Core.Description" String="The name buyers see"/>
          </Property>
          <Property Name="title" Type="Edm.String">
            <Annotation Term="Common.QuickInfo" String="Short title"/>
            <Annotation Term="Core.Description" String="A longer text"/>
          </Property>
        </EntityType>
        <EntityContainer Name="EntityContainer">
          <EntitySet Name="Products" EntityType="my.service.Product"/>
        </EntityContainer>
      </Schema>
    </edmx:DataServices>
  </edmx:Edmx>`;

const DIGITS = "@expect.pattern ^\\d*$, , Digits only.";

/** A property as the `.as` file writes it: its annotations, then its name. */
function written(p: PlanProp): string[] {
  return [
    ...p.annotations.map((a) => {
      const args = a.args.map((arg) => (arg.type === "query" ? "…" : String(arg.value)));
      return [`@${a.key}`, ...(args.length > 0 ? [args.join(", ")] : [])].join(" ");
    }),
    `${p.name}${p.optional ? "?" : ""}`,
  ];
}

function props(plan: ServicePlan, name = "Product"): Record<string, string[]> {
  const iface = plan.interfaces.find((i) => i.name === name)!;
  return Object.fromEntries(iface.props.map((p) => [p.name, written(p)]));
}

/**
 * SYNTHETIC: multi-line texts that are codes too: one picked from fixed values, one a foreign key,
 * one with a value help over a set.
 */
const BOUND = `
  <edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
    <edmx:DataServices>
      <Schema Namespace="my.service" xmlns="http://docs.oasis-open.org/odata/ns/edm">
        <EntityType Name="Ticket">
          <Key><PropertyRef Name="ID"/></Key>
          <Property Name="ID" Type="Edm.String" Nullable="false"/>
          <Property Name="status" Type="Edm.String">
            <Annotation Term="UI.MultiLineText"/>
            <Annotation Term="Common.ValueListWithFixedValues"/>
            <Annotation Term="Common.ValueList">
              <Record>
                <PropertyValue Property="CollectionPath" String="Statuses"/>
                <PropertyValue Property="Parameters">
                  <Collection>
                    <Record Type="Common.ValueListParameterInOut">
                      <PropertyValue Property="LocalDataProperty" PropertyPath="status"/>
                      <PropertyValue Property="ValueListProperty" String="code"/>
                    </Record>
                  </Collection>
                </PropertyValue>
              </Record>
            </Annotation>
          </Property>
          <Property Name="topic" Type="Edm.String">
            <Annotation Term="UI.MultiLineText"/>
            <Annotation Term="Common.ValueList">
              <Record>
                <PropertyValue Property="CollectionPath" String="Topics"/>
                <PropertyValue Property="Parameters">
                  <Collection>
                    <Record Type="Common.ValueListParameterInOut">
                      <PropertyValue Property="LocalDataProperty" PropertyPath="topic"/>
                      <PropertyValue Property="ValueListProperty" String="code"/>
                    </Record>
                  </Collection>
                </PropertyValue>
              </Record>
            </Annotation>
          </Property>
          <Property Name="owner_ID" Type="Edm.String">
            <Annotation Term="UI.MultiLineText"/>
          </Property>
          <Property Name="body" Type="Edm.String">
            <Annotation Term="UI.MultiLineText"/>
          </Property>
          <NavigationProperty Name="owner" Type="my.service.Owner">
            <ReferentialConstraint Property="owner_ID" ReferencedProperty="ID"/>
          </NavigationProperty>
        </EntityType>
        <EntityType Name="Status">
          <Key><PropertyRef Name="code"/></Key>
          <Property Name="code" Type="Edm.String" Nullable="false"/>
        </EntityType>
        <EntityType Name="Topic">
          <Key><PropertyRef Name="code"/></Key>
          <Property Name="code" Type="Edm.String" Nullable="false"/>
        </EntityType>
        <EntityType Name="Owner">
          <Key><PropertyRef Name="ID"/></Key>
          <Property Name="ID" Type="Edm.String" Nullable="false"/>
        </EntityType>
        <EntityContainer Name="EntityContainer">
          <EntitySet Name="Tickets" EntityType="my.service.Ticket">
            <NavigationPropertyBinding Path="owner" Target="Owners"/>
          </EntitySet>
          <EntitySet Name="Statuses" EntityType="my.service.Status"/>
          <EntitySet Name="Topics" EntityType="my.service.Topic"/>
          <EntitySet Name="Owners" EntityType="my.service.Owner"/>
        </EntityContainer>
      </Schema>
    </edmx:DataServices>
  </edmx:Edmx>`;

describe("field hints of an OData v2 service", () => {
  const model = parseMetadata(V2);
  const plan = planService(model, { service: "products" });
  const product = props(plan);

  it("reads NonNegative as a digit sequence", () => {
    const parsed = model.entityTypes["ZMY_SERVICE_SRV.Product"]!.properties;
    expect(parsed.BatchNo!.digitSequence).toBe(true);
    expect(parsed.BatchNo!.annotations).toEqual({});
  });

  it("checks a digit sequence with a pattern that takes an empty text, on a key too", () => {
    expect(product.ProductId).toEqual(["@meta.id", "@expect.maxLength 10", DIGITS, "ProductId"]);
    expect(product.BatchNo).toEqual(["@expect.maxLength 10", DIGITS, "BatchNo?"]);
  });

  it("leaves a computed or non-text digit sequence as it is", () => {
    expect(product.Counter).toEqual(["@meta.readonly", "@db.default.store", "Counter?"]);
    expect(product.Level).toEqual(["Level?"]);
  });

  it("keeps upper case on text and drops it, unlisted, elsewhere", () => {
    expect(product.Name).toEqual(["@expect.maxLength 40", "@normalize.uppercase", "Name?"]);
    expect(product.Active).toEqual(["Active?"]);
    expect(product.Amount).toEqual(["@db.column.precision 13, 2", "Amount?"]);
    expect(plan.skipped).toEqual([]);
    expect(printAs(plan)).not.toContain("Not expressed");
  });
});

describe("field hints of an OData v4 service", () => {
  const model = parseMetadata(V4);
  const plan = planService(model, { service: "products" });
  const product = props(plan);

  it("reads the terms into the model and leaves none behind", () => {
    const parsed = model.entityTypes["my.service.Product"]!.properties;
    expect(parsed.batchNo!.digitSequence).toBe(true);
    expect(parsed.notes!.multiLineText).toBe(true);
    expect(parsed.remark).not.toHaveProperty("multiLineText");
    expect(parsed.name!.description).toBe("The name buyers see");
    for (const p of Object.values(parsed)) expect(p.annotations, p.name).toEqual({});
  });

  it("checks a digit sequence, but a computed one", () => {
    expect(product.ID).toEqual(["@meta.id", "@expect.maxLength 10", DIGITS, "ID"]);
    expect(product.batchNo).toEqual(["@expect.maxLength 10", DIGITS, "batchNo?"]);
    expect(product.counter).toEqual(["@meta.readonly", "@db.default.store", "counter?"]);
  });

  it("lists a collection's digit sequence in the trailer, as its items' other constraints", () => {
    expect(product.codes).toEqual(["codes?"]);
    expect(plan.skipped).toEqual([
      {
        kind: "annotation",
        where: "my.service.Product/codes",
        what: "digits only",
        why: "constraints on the items of a collection cannot be annotated on the property",
      },
    ]);
  });

  it("drops upper case on a boolean", () => {
    expect(product.active).toEqual(["active?"]);
  });

  it("gives a multi-line text a textarea in forms only", () => {
    expect(product.notes).toEqual(["@expect.maxLength 500", "@ui.form.type textarea", "notes?"]);
    expect(product.remark).toEqual(["remark?"]);
  });

  it("keeps the picker of a multi-line text that is a code", () => {
    const plan = planService(parseMetadata(BOUND), { service: "tickets" });
    const ticket = props(plan, "Ticket");
    expect(ticket.body).toEqual(["@ui.form.type textarea", "body?"]);
    for (const name of ["status", "topic", "owner_ID"]) {
      expect(ticket[name], name).not.toContain("@ui.form.type textarea");
    }
    // As a form sees them: a dropdown, a picker over the set, a picker over the foreign key.
    const types = buildTypes(plan);
    for (const [name, path] of [
      ["Status", "/statuses"],
      ["Topic", "/topics"],
      ["Owner", "/owners"],
    ]) {
      types[name]!.metadata.set("db.http.path" as never, path as never);
    }
    const form = createFormDef(types.Ticket!);
    const type = (name: string) => form.fields.find((f) => f.name === name)!.type;
    expect([type("status"), type("topic"), type("owner_ID"), type("body")]).toEqual([
      "select",
      "ref",
      "ref",
      "textarea",
    ]);
  });

  it("describes a property by Core.Description where it has no quick info", () => {
    expect(product.name).toEqual(["@meta.description The name buyers see", "name?"]);
    expect(product.title).toEqual(["@meta.description Short title", "title?"]);
  });

  describe("compiled by Atscript", () => {
    let compiled: Compiled;
    let types: Loaded;
    beforeAll(async () => {
      compiled = await compileAs({ "model.as": printAs(plan) });
      types = await compiled.load("model.as");
    });

    it("compiles without diagnostics", () => {
      expect(compiled.diagnostics).toEqual([]);
    });

    it("takes digits or an empty text, and refuses anything else in plain words", () => {
      const validator = types.Product!.validator();
      const valid = (batchNo: string) => validator.validate({ ID: "0001", batchNo }, true);
      expect(valid("0042")).toBe(true);
      expect(valid("")).toBe(true);
      expect(valid("12a")).toBe(false);
      expect(validator.errors).toEqual([
        expect.objectContaining({ path: "batchNo", message: "Digits only." }),
      ]);
      expect(valid(" 12")).toBe(false);
    });
  });
});
