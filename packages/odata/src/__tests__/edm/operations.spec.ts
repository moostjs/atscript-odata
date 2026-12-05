import { describe, expect, it } from "vite-plus/test";

import { parseMetadata } from "../../edm/parse";
import type { OperationModel, ServiceModel } from "../../edm/model";
import { pruneModel } from "../../emit/prune-model";
import { buildOperationRequest } from "../../write";
import { STD_V4 } from "../codec/helpers";

/**
 * The model fields of operations (`available`, `grouping`, `draft`, the `DataFieldForAction`
 * label, `ParameterModel.optional`), on synthetic documents: every name is invented.
 */

const V2 = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"
    xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"
    xmlns:sap="http://www.sap.com/Protocols/SAPData">
  <edmx:DataServices m:DataServiceVersion="2.0">
    <Schema Namespace="ZSHOP_SRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
      <EntityType Name="Order">
        <Key><PropertyRef Name="OrderId"/></Key>
        <Property Name="OrderId" Type="Edm.String" Nullable="false"/>
        <Property Name="CanRelease" Type="Edm.Boolean"/>
        <Property Name="Control" Type="ZSHOP_SRV.Control" Nullable="false"/>
      </EntityType>
      <ComplexType Name="Control">
        <Property Name="CanApprove" Type="Edm.Boolean"/>
      </ComplexType>
      <EntityType Name="DocBase">
        <Key><PropertyRef Name="DocId"/><PropertyRef Name="IsActiveEntity"/></Key>
        <Property Name="DocId" Type="Edm.String" Nullable="false"/>
        <Property Name="IsActiveEntity" Type="Edm.Boolean" Nullable="false"/>
      </EntityType>
      <EntityType Name="Doc" BaseType="ZSHOP_SRV.DocBase">
        <Property Name="Title" Type="Edm.String"/>
      </EntityType>
      <EntityType Name="Memo">
        <Key><PropertyRef Name="MemoId"/><PropertyRef Name="IsActiveEntity"/></Key>
        <Property Name="MemoId" Type="Edm.String" Nullable="false"/>
        <Property Name="IsActiveEntity" Type="Edm.Boolean" Nullable="false"/>
      </EntityType>
      <EntityContainer Name="ZSHOP_SRV_Entities" m:IsDefaultEntityContainer="true">
        <EntitySet Name="OrderSet" EntityType="ZSHOP_SRV.Order"/>
        <EntitySet Name="C_Doc" EntityType="ZSHOP_SRV.Doc"/>
        <EntitySet Name="C_Memo" EntityType="ZSHOP_SRV.Memo"/>
        <FunctionImport Name="ReleaseOrder" m:HttpMethod="POST" sap:action-for="ZSHOP_SRV.Order"
            sap:label="Release" sap:applicable-path="CanRelease">
          <Parameter Name="OrderId" Type="Edm.String" Nullable="false"/>
        </FunctionImport>
        <FunctionImport Name="ApproveOrder" m:HttpMethod="POST" sap:action-for="ZSHOP_SRV.Order"
            sap:applicable-path="Control/CanApprove">
          <Parameter Name="OrderId" Type="Edm.String" Nullable="false"/>
        </FunctionImport>
        <FunctionImport Name="CheckOrder" m:HttpMethod="POST" sap:action-for="ZSHOP_SRV.Order"
            sap:applicable-path="NoSuchFlag">
          <Parameter Name="OrderId" Type="Edm.String" Nullable="false"/>
        </FunctionImport>
        <FunctionImport Name="Activate" m:HttpMethod="POST" sap:action-for="ZSHOP_SRV.Order">
          <Parameter Name="OrderId" Type="Edm.String" Nullable="false"/>
        </FunctionImport>
        <FunctionImport Name="Recalc" m:HttpMethod="POST">
          <Parameter Name="Mode" Type="Edm.String" Nullable="false"/>
        </FunctionImport>
        <FunctionImport Name="C_DocEdit" m:HttpMethod="POST" sap:action-for="ZSHOP_SRV.Doc"/>
        <FunctionImport Name="C_DocActivation" m:HttpMethod="POST" sap:action-for="ZSHOP_SRV.Doc"/>
        <FunctionImport Name="C_DocPreparation" m:HttpMethod="POST" sap:action-for="ZSHOP_SRV.Doc"/>
        <FunctionImport Name="C_DocValidation" m:HttpMethod="GET" sap:action-for="ZSHOP_SRV.Doc"/>
        <FunctionImport Name="C_DocResume" m:HttpMethod="POST" sap:action-for="ZSHOP_SRV.Doc"/>
        <FunctionImport Name="C_DocNew" m:HttpMethod="POST"/>
        <FunctionImport Name="C_DocCopy" m:HttpMethod="POST" sap:action-for="ZSHOP_SRV.Doc">
          <Parameter Name="ResultIsActiveEntity" Type="Edm.Boolean"/>
        </FunctionImport>
        <FunctionImport Name="C_DocActivate" m:HttpMethod="POST" sap:action-for="ZSHOP_SRV.Doc"
            sap:applicable-path="Activate_ac"/>
        <FunctionImport Name="C_DocArchive" m:HttpMethod="POST" sap:action-for="ZSHOP_SRV.Doc"/>
        <FunctionImport Name="C_MemoEdit" m:HttpMethod="POST" sap:action-for="ZSHOP_SRV.Memo"/>
        <FunctionImport Name="C_MemoActivate" m:HttpMethod="POST" sap:action-for="ZSHOP_SRV.Memo"/>
        <FunctionImport Name="C_MemoPreparation" m:HttpMethod="POST" sap:action-for="ZSHOP_SRV.Memo"/>
        <FunctionImport Name="C_MemoValidation" m:HttpMethod="GET" sap:action-for="ZSHOP_SRV.Memo"/>
        <FunctionImport Name="C_MemoResume" m:HttpMethod="POST" sap:action-for="ZSHOP_SRV.Memo"/>
        <FunctionImport Name="C_MemoCopy" m:HttpMethod="POST" sap:action-for="ZSHOP_SRV.Memo"/>
      </EntityContainer>
      <Annotations Target="ZSHOP_SRV.ZSHOP_SRV_Entities/C_Doc"
          xmlns="http://docs.oasis-open.org/odata/ns/edm">
        <Annotation Term="com.sap.vocabularies.Common.v1.DraftRoot">
          <Record>
            <PropertyValue Property="ActivationAction" String="ZSHOP_SRV.ZSHOP_SRV_Entities/C_DocActivation"/>
            <PropertyValue Property="EditAction" String="ZSHOP_SRV.ZSHOP_SRV_Entities/C_DocEdit"/>
            <PropertyValue Property="PreparationAction" String="ZSHOP_SRV.ZSHOP_SRV_Entities/C_DocPreparation"/>
            <PropertyValue Property="ValidationFunction" String="ZSHOP_SRV.ZSHOP_SRV_Entities/C_DocValidation"/>
            <PropertyValue Property="NewAction" String="ZSHOP_SRV.ZSHOP_SRV_Entities/C_DocNew"/>
            <PropertyValue Property="AdditionalNewActions">
              <Collection>
                <String>ZSHOP_SRV.ZSHOP_SRV_Entities/C_DocCopy</String>
              </Collection>
            </PropertyValue>
          </Record>
        </Annotation>
      </Annotations>
      <Annotations Target="ZSHOP_SRV.ZSHOP_SRV_Entities/Recalc/Mode"
          xmlns="http://docs.oasis-open.org/odata/ns/edm">
        <Annotation Term="Org.OData.Core.V1.OptionalParameter"/>
      </Annotations>
      <Annotations Target="ZSHOP_SRV.Order" xmlns="http://docs.oasis-open.org/odata/ns/edm">
        <Annotation Term="com.sap.vocabularies.UI.v1.Identification">
          <Collection>
            <Record Type="com.sap.vocabularies.UI.v1.DataFieldForAction">
              <PropertyValue Property="Action" String="ZSHOP_SRV.ZSHOP_SRV_Entities/ApproveOrder"/>
              <PropertyValue Property="InvocationGrouping"
                  EnumMember="com.sap.vocabularies.UI.v1.OperationGroupingType/Isolated"/>
            </Record>
            <Record Type="com.sap.vocabularies.UI.v1.DataFieldForAction">
              <PropertyValue Property="Action" String="ZSHOP_SRV.ZSHOP_SRV_Entities/CheckOrder"/>
              <PropertyValue Property="InvocationGrouping"
                  EnumMember="com.sap.vocabularies.UI.v1.OperationGroupingType/ChangeSet"/>
            </Record>
          </Collection>
        </Annotation>
        <Annotation Term="com.sap.vocabularies.UI.v1.LineItem">
          <Collection>
            <Record Type="com.sap.vocabularies.UI.v1.DataFieldForAction">
              <PropertyValue Property="Label" String="Release now"/>
              <PropertyValue Property="Action" String="ZSHOP_SRV.ZSHOP_SRV_Entities/ReleaseOrder"/>
              <PropertyValue Property="InvocationGrouping"
                  EnumMember="com.sap.vocabularies.UI.v1.OperationGroupingType/Isolated"/>
            </Record>
            <Record Type="com.sap.vocabularies.UI.v1.DataFieldForAction">
              <PropertyValue Property="Label" String="Approve"/>
              <PropertyValue Property="Action" String="ZSHOP_SRV.ZSHOP_SRV_Entities/ApproveOrder"/>
              <PropertyValue Property="InvocationGrouping"
                  EnumMember="com.sap.vocabularies.UI.v1.OperationGroupingType/ChangeSet"/>
            </Record>
          </Collection>
        </Annotation>
      </Annotations>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

const V4 = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:Reference Uri="https://example.test/vocabularies/Common.xml">
    <edmx:Include Namespace="com.sap.vocabularies.Common.v1" Alias="Common"/>
  </edmx:Reference>
  <edmx:Reference Uri="https://example.test/vocabularies/UI.xml">
    <edmx:Include Namespace="com.sap.vocabularies.UI.v1" Alias="UI"/>
  </edmx:Reference>
  <edmx:Reference Uri="https://example.test/vocabularies/Core.xml">
    <edmx:Include Namespace="Org.OData.Core.V1" Alias="Core"/>
  </edmx:Reference>
  <edmx:DataServices>
    <Schema Namespace="demo.shop" Alias="self" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="Order">
        <Key><PropertyRef Name="id"/></Key>
        <Property Name="id" Type="Edm.Int32" Nullable="false"/>
        <Property Name="__OperationControl" Type="self.OperationControl"/>
      </EntityType>
      <ComplexType Name="OperationControl">
        <Property Name="release" Type="Edm.Boolean"/>
      </ComplexType>
      <EntityType Name="Doc">
        <Key><PropertyRef Name="id"/><PropertyRef Name="IsActiveEntity"/></Key>
        <Property Name="id" Type="Edm.Int32" Nullable="false"/>
        <Property Name="IsActiveEntity" Type="Edm.Boolean" Nullable="false"/>
      </EntityType>
      <Action Name="release" IsBound="true">
        <Parameter Name="_it" Type="self.Order" Nullable="false"/>
        <Parameter Name="note" Type="Edm.String" Nullable="false"/>
        <Parameter Name="reason" Type="Edm.String" Nullable="false"/>
      </Action>
      <Action Name="archive" IsBound="true">
        <Parameter Name="_it" Type="self.Order" Nullable="false"/>
      </Action>
      <Action Name="ping" IsBound="true">
        <Parameter Name="_it" Type="self.Order" Nullable="false"/>
      </Action>
      <Action Name="stray" IsBound="true">
        <Parameter Name="_it" Type="self.Order" Nullable="false"/>
      </Action>
      <Action Name="closeAll" IsBound="true">
        <Parameter Name="_it" Type="Collection(self.Order)" Nullable="false"/>
      </Action>
      <Action Name="Edit" IsBound="true">
        <Parameter Name="_it" Type="self.Doc" Nullable="false"/>
        <ReturnType Type="self.Doc"/>
      </Action>
      <Action Name="Activate" IsBound="true">
        <Parameter Name="_it" Type="self.Doc" Nullable="false"/>
        <ReturnType Type="self.Doc"/>
      </Action>
      <Action Name="Prepare" IsBound="true">
        <Parameter Name="_it" Type="self.Doc" Nullable="false"/>
      </Action>
      <Action Name="Discard" IsBound="true">
        <Parameter Name="_it" Type="self.Doc" Nullable="false"/>
      </Action>
      <Action Name="Resume" IsBound="true">
        <Parameter Name="_it" Type="self.Doc" Nullable="false"/>
      </Action>
      <Action Name="Rename" IsBound="true">
        <Parameter Name="_it" Type="self.Doc" Nullable="false"/>
        <Parameter Name="title" Type="Edm.String"/>
      </Action>
      <EntityContainer Name="Container">
        <EntitySet Name="Orders" EntityType="self.Order"/>
        <EntitySet Name="Docs" EntityType="self.Doc"/>
      </EntityContainer>
      <Annotations Target="self.Container/Docs">
        <Annotation Term="Common.DraftRoot">
          <Record>
            <PropertyValue Property="ActivationAction" String="self.Activate"/>
            <PropertyValue Property="EditAction" String="self.Edit"/>
            <PropertyValue Property="PreparationAction" String="self.Prepare"/>
            <PropertyValue Property="DiscardAction" String="self.Discard"/>
          </Record>
        </Annotation>
      </Annotations>
      <Annotations Target="self.release(self.Order)">
        <Annotation Term="Core.OperationAvailable" Path="_it/__OperationControl/release"/>
      </Annotations>
      <Annotations Target="self.release(self.Order)/note">
        <Annotation Term="Core.OptionalParameter"/>
      </Annotations>
      <Annotations Target="self.release(self.Order)/reason">
        <Annotation Term="Core.OptionalParameter">
          <Record><PropertyValue Property="DefaultValue" String="none"/></Record>
        </Annotation>
      </Annotations>
      <Annotations Target="self.archive(self.Order)">
        <Annotation Term="Common.Label" String="Archive"/>
        <Annotation Term="Core.OperationAvailable" Bool="false"/>
      </Annotations>
      <Annotations Target="self.ping(self.Order)">
        <Annotation Term="Core.OperationAvailable" Bool="true"/>
      </Annotations>
      <Annotations Target="self.stray(self.Order)">
        <Annotation Term="Core.OperationAvailable" Path="other/__OperationControl/release"/>
      </Annotations>
      <Annotations Target="self.Order">
        <Annotation Term="UI.Identification">
          <Collection>
            <Record Type="UI.DataFieldForAction">
              <PropertyValue Property="Label" String="Release order"/>
              <PropertyValue Property="Action" String="demo.shop.release"/>
              <PropertyValue Property="InvocationGrouping" EnumMember="UI.OperationGroupingType/ChangeSet"/>
            </Record>
          </Collection>
        </Annotation>
        <Annotation Term="UI.FieldGroup#Actions">
          <Record Type="UI.FieldGroupType">
            <PropertyValue Property="Data">
              <Collection>
                <Record Type="UI.DataFieldForAction">
                  <PropertyValue Property="Label" String="Archive it"/>
                  <PropertyValue Property="Action" String="self.archive(self.Order)"/>
                </Record>
              </Collection>
            </PropertyValue>
          </Record>
        </Annotation>
      </Annotations>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

const byName = (model: ServiceModel): Record<string, OperationModel> =>
  Object.fromEntries(model.operations.map((operation) => [operation.localName, operation]));

const FIELDS = ["label", "available", "grouping", "draft"] as const;
const fieldsOf = (operation: OperationModel) =>
  Object.fromEntries(FIELDS.filter((key) => key in operation).map((key) => [key, operation[key]]));

describe("operation fields on v2", () => {
  const model = parseMetadata(V2);
  const ops = byName(model);

  it("read sap:applicable-path as a path of the bound entity, kept when it names no property", () => {
    expect(ops.ReleaseOrder!.available).toBe("CanRelease");
    expect(ops.ApproveOrder!.available).toBe("Control.CanApprove");
    expect(ops.CheckOrder!.available).toBe("NoSuchFlag");
    expect(ops.Activate).not.toHaveProperty("available");
    // Folded into the field, not kept under `@sap.applicable-path`.
    expect(ops.ReleaseOrder!.annotations).toEqual({});
  });

  it("take label and grouping of a UI.DataFieldForAction, the import's own label first", () => {
    expect(fieldsOf(ops.ReleaseOrder!)).toEqual({
      label: "Release",
      available: "CanRelease",
      grouping: "isolated",
    });
    // The table's record (UI.LineItem) wins over an earlier one of UI.Identification.
    expect(fieldsOf(ops.ApproveOrder!)).toEqual({
      label: "Approve",
      available: "Control.CanApprove",
      grouping: "changeSet",
    });
    // Without a UI.LineItem record, the one found.
    expect(fieldsOf(ops.CheckOrder!)).toEqual({ available: "NoSuchFlag", grouping: "changeSet" });
  });

  it("mark draft imports: a draft record decides for its type, Resume aside", () => {
    const draft = model.operations.filter((op) => op.draft).map((op) => op.localName);
    expect(draft).toEqual([
      // Named by the record of C_Doc: any member, ValidationFunction and AdditionalNewActions
      // included; NewAction names one without sap:action-for.
      "C_DocEdit",
      "C_DocActivation",
      "C_DocPreparation",
      "C_DocValidation",
      // RAP's resume, which the records do not name.
      "C_DocResume",
      "C_DocNew",
      "C_DocCopy",
      // A type no record is on (IsActiveEntity inherited or its own): the SAP draft suffixes.
      "C_MemoEdit",
      "C_MemoActivate",
      "C_MemoPreparation",
      "C_MemoValidation",
      "C_MemoResume",
    ]);
    // Beside a record that names `…Activation`, an `…Activate` is a business action, and so is
    // another name; a suffix on a type without IsActiveEntity too.
    for (const name of ["C_DocActivate", "C_DocArchive", "C_MemoCopy", "Activate"]) {
      expect(ops[name], name).not.toHaveProperty("draft");
    }
  });

  it("read Core.OptionalParameter of an import's parameter", () => {
    expect(ops.Recalc!.parameters[0]).toMatchObject({
      name: "Mode",
      nullable: false,
      optional: true,
    });
    expect(ops.Recalc!.parameters[0]!.annotations).toEqual({});
    expect(ops.ReleaseOrder!.parameters[0]).not.toHaveProperty("optional");
  });
});

describe("operation fields on v4", () => {
  const model = parseMetadata(V4);
  const ops = byName(model);

  it("read Core.OperationAvailable: a path without the binding parameter, or the constant false", () => {
    expect(ops.release!.available).toBe("__OperationControl.release");
    expect(ops.archive!.available).toBe(false);
    // The constant true states nothing to check.
    expect(ops.ping).not.toHaveProperty("available");
    // A path that does not start with the binding parameter is kept as written.
    expect(ops.stray!.available).toBe("other/__OperationControl/release");
    for (const name of ["release", "archive", "ping", "stray"]) {
      expect(ops[name]!.annotations).toEqual({});
    }
  });

  it("take the label of a UI.DataFieldForAction only when the operation has none, at any depth", () => {
    expect(fieldsOf(ops.release!)).toEqual({
      label: "Release order",
      available: "__OperationControl.release",
      grouping: "changeSet",
    });
    // Its own Common.Label wins over the record's; no grouping stated.
    expect(fieldsOf(ops.archive!)).toEqual({ label: "Archive", available: false });
    expect(fieldsOf(ops.closeAll!)).toEqual({});
  });

  it("mark the draft actions: the record's, and RAP's Resume by its suffix", () => {
    expect(model.operations.filter((op) => op.draft).map((op) => op.localName)).toEqual([
      "Edit",
      "Activate",
      "Prepare",
      "Discard",
      "Resume",
    ]);
    expect(ops.Rename).not.toHaveProperty("draft");
  });

  it("read Core.OptionalParameter, bare or with a default value, and let a call leave it out", () => {
    const [note, reason] = ops.release!.parameters;
    expect(note).toMatchObject({ nullable: false, optional: true, annotations: {} });
    // The default value is not represented by the field: the annotation stays.
    expect(reason).toMatchObject({ nullable: false, optional: true });
    expect(Object.keys(reason!.annotations)).toEqual(["@Org.OData.Core.V1.OptionalParameter"]);
    expect(
      buildOperationRequest(
        { operation: "release", bound: { entitySet: "Orders", key: { id: 1 } } },
        model,
        STD_V4,
      ),
    ).toEqual({ method: "POST", path: "Orders(id=1)/demo.shop.release", body: {} });
  });
});

describe("pruneModel", () => {
  it("keeps the operation fields, so a model module carries them without annotations", () => {
    for (const model of [parseMetadata(V2), parseMetadata(V4)]) {
      const pruned = pruneModel(model);
      // The model keeps the operations the generator selects and, of the draft lifecycle
      // operations, the actions a root's draft steps call (v2: named with their container).
      const same = pruned.operations.map(
        (op) =>
          model.operations.find(
            (o) => o.name === op.name && o.binding?.type.name === op.binding?.type.name,
          )!,
      );
      expect(pruned.operations.length).toBeGreaterThan(2);
      expect(model.operations.some((op) => op.draft)).toBe(true);
      expect(pruned.operations.filter((op) => op.draft).map((op) => op.name)).toEqual(
        model.version === "v2" ? ["C_DocEdit", "C_DocActivation", "C_DocPreparation"] : [],
      );
      expect(pruned.operations.map(fieldsOf)).toEqual(same.map(fieldsOf));
      expect(pruned.operations.map((op) => op.parameters.map((p) => p.optional))).toEqual(
        same.map((op) => op.parameters.map((p) => p.optional)),
      );
      expect(pruned.operations.every((op) => Object.keys(op.annotations).length === 0)).toBe(true);
    }
    // And through an entity-set selection.
    const v4 = pruneModel(parseMetadata(V4), { entitySets: ["Orders"] });
    expect(fieldsOf(byName(v4).release!)).toEqual({
      label: "Release order",
      available: "__OperationControl.release",
      grouping: "changeSet",
    });
    expect(byName(v4).release!.parameters.map((p) => p.optional)).toEqual([true, true]);
  });
});
