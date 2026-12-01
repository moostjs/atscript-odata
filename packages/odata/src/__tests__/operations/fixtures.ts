/**
 * Synthetic services with operations of every kind the generator and the runner tell apart. Every
 * name is invented.
 */

/**
 * OData v2, SAP Gateway style. `OrderSet` (key `OrderId`, a version token) has:
 *
 * - `ReleaseOrder`: `sap:action-for`, POST, the key and `Note`, `sap:applicable-path`: rows;
 * - `CopyOrder`: `sap:action-for`, a parameter that does not cover the key: table, with an
 *   applicable path, which an operation on the table cannot use;
 * - `CheckOrder`: `sap:action-for`, an applicable path that is no Boolean: rows, no availability;
 * - `GetPrice`: unbound GET, returns a complex type;
 * - `RecalcPrices`: unbound POST, no parameters;
 * - `ListProducts`: unbound, returns entities of `ProductSet`;
 * - `SumValues`: a collection parameter, which a v2 import cannot take;
 * - `C_MemoEdit`: a draft lifecycle import (SAP draft suffix on a type with `IsActiveEntity`).
 */
export const SALES_V2 = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"
    xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"
    xmlns:sap="http://www.sap.com/Protocols/SAPData">
  <edmx:DataServices m:DataServiceVersion="2.0">
    <Schema Namespace="ZSALES_SRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
      <EntityType Name="Order" sap:label="Order">
        <Key><PropertyRef Name="OrderId"/></Key>
        <Property Name="OrderId" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="Note" Type="Edm.String" MaxLength="40"/>
        <Property Name="Release_ac" Type="Edm.Boolean"/>
        <Property Name="ChangedAt" Type="Edm.DateTimeOffset" ConcurrencyMode="Fixed"/>
      </EntityType>
      <EntityType Name="Product">
        <Key><PropertyRef Name="ProductId"/></Key>
        <Property Name="ProductId" Type="Edm.String" Nullable="false" MaxLength="10"/>
      </EntityType>
      <EntityType Name="Memo">
        <Key><PropertyRef Name="MemoId"/><PropertyRef Name="IsActiveEntity"/></Key>
        <Property Name="MemoId" Type="Edm.String" Nullable="false"/>
        <Property Name="IsActiveEntity" Type="Edm.Boolean" Nullable="false"/>
      </EntityType>
      <ComplexType Name="PriceResult">
        <Property Name="Price" Type="Edm.Decimal" Precision="13" Scale="2"/>
        <Property Name="Currency" Type="Edm.String" MaxLength="5"/>
      </ComplexType>
      <EntityContainer Name="ZSALES_SRV_Entities" m:IsDefaultEntityContainer="true">
        <EntitySet Name="OrderSet" EntityType="ZSALES_SRV.Order"/>
        <EntitySet Name="ProductSet" EntityType="ZSALES_SRV.Product"/>
        <EntitySet Name="MemoSet" EntityType="ZSALES_SRV.Memo"/>
        <FunctionImport Name="ReleaseOrder" ReturnType="ZSALES_SRV.Order" EntitySet="OrderSet"
            m:HttpMethod="POST" sap:action-for="ZSALES_SRV.Order" sap:applicable-path="Release_ac"
            sap:label="Release">
          <Parameter Name="OrderId" Type="Edm.String" Mode="In" MaxLength="10" Nullable="false"/>
          <Parameter Name="Note" Type="Edm.String" Mode="In" MaxLength="40" Nullable="true"
              sap:label="Note"/>
        </FunctionImport>
        <FunctionImport Name="CopyOrder" ReturnType="ZSALES_SRV.Order" EntitySet="OrderSet"
            m:HttpMethod="POST" sap:action-for="ZSALES_SRV.Order" sap:applicable-path="Release_ac">
          <Parameter Name="SourceOrder" Type="Edm.String" Mode="In" MaxLength="10" Nullable="false"/>
        </FunctionImport>
        <FunctionImport Name="CheckOrder" m:HttpMethod="POST" sap:action-for="ZSALES_SRV.Order"
            sap:applicable-path="Note">
          <Parameter Name="OrderId" Type="Edm.String" Mode="In" MaxLength="10" Nullable="false"/>
        </FunctionImport>
        <FunctionImport Name="GetPrice" ReturnType="ZSALES_SRV.PriceResult" m:HttpMethod="GET">
          <Parameter Name="Material" Type="Edm.String" Mode="In" MaxLength="40" Nullable="false"/>
          <Parameter Name="Quantity" Type="Edm.Decimal" Mode="In" Precision="13" Scale="3"
              Nullable="true"/>
          <Parameter Name="On" Type="Edm.DateTime" Mode="In" sap:display-format="Date"
              Nullable="true"/>
        </FunctionImport>
        <FunctionImport Name="RecalcPrices" m:HttpMethod="POST"/>
        <FunctionImport Name="ListProducts" ReturnType="Collection(ZSALES_SRV.Product)"
            EntitySet="ProductSet" m:HttpMethod="GET"/>
        <FunctionImport Name="SumValues" ReturnType="Edm.Int32" m:HttpMethod="POST">
          <Parameter Name="Values" Type="Collection(Edm.Int32)" Mode="In" Nullable="true"/>
        </FunctionImport>
        <FunctionImport Name="C_MemoEdit" ReturnType="ZSALES_SRV.Memo" EntitySet="MemoSet"
            m:HttpMethod="POST" sap:action-for="ZSALES_SRV.Memo">
          <Parameter Name="MemoId" Type="Edm.String" Mode="In" Nullable="false"/>
          <Parameter Name="IsActiveEntity" Type="Edm.Boolean" Mode="In" Nullable="false"/>
        </FunctionImport>
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

/**
 * OData v4, SAP RAP style. `Orders` (key `OrderId`, a version token) has the bound actions
 * `release` (on an entity, available by `__OperationControl/release`, a `UI.LineItem` label and
 * `ChangeSet` grouping), `closeAll` (on the collection), `purge` (never available) and the bound
 * function `preview`; the service the unbound function `countOpen` (import `CountOpen`) and the
 * unbound action `ping` without an import.
 */
export const SALES_V4 = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:Reference Uri="https://example.test/vocabularies/Core.xml">
    <edmx:Include Namespace="Org.OData.Core.V1" Alias="Core"/>
  </edmx:Reference>
  <edmx:Reference Uri="https://example.test/vocabularies/UI.xml">
    <edmx:Include Namespace="com.sap.vocabularies.UI.v1" Alias="UI"/>
  </edmx:Reference>
  <edmx:DataServices>
    <Schema Namespace="demo.sales" Alias="self" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="Order">
        <Key><PropertyRef Name="OrderId"/></Key>
        <Property Name="OrderId" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="Note" Type="Edm.String" MaxLength="40"/>
        <Property Name="__OperationControl" Type="self.OrderControl"/>
      </EntityType>
      <ComplexType Name="OrderControl">
        <Property Name="release" Type="Edm.Boolean"/>
      </ComplexType>
      <Action Name="release" IsBound="true">
        <Parameter Name="_it" Type="self.Order" Nullable="false"/>
        <Parameter Name="note" Type="Edm.String" MaxLength="40"/>
        <ReturnType Type="self.Order" Nullable="false"/>
      </Action>
      <Action Name="closeAll" IsBound="true">
        <Parameter Name="_it" Type="Collection(self.Order)" Nullable="false"/>
        <Parameter Name="reason" Type="Edm.String" Nullable="false"/>
      </Action>
      <Action Name="purge" IsBound="true">
        <Parameter Name="_it" Type="self.Order" Nullable="false"/>
      </Action>
      <Function Name="preview" IsBound="true">
        <Parameter Name="_it" Type="self.Order" Nullable="false"/>
        <ReturnType Type="Edm.String"/>
      </Function>
      <Function Name="countOpen">
        <Parameter Name="since" Type="Edm.Date"/>
        <ReturnType Type="Edm.Int32" Nullable="false"/>
      </Function>
      <Action Name="ping"/>
      <EntityContainer Name="Container">
        <EntitySet Name="Orders" EntityType="self.Order"/>
        <FunctionImport Name="CountOpen" Function="self.countOpen"/>
      </EntityContainer>
      <Annotations Target="self.release(self.Order)">
        <Annotation Term="Core.OperationAvailable" Path="_it/__OperationControl/release"/>
      </Annotations>
      <Annotations Target="self.purge(self.Order)">
        <Annotation Term="Core.OperationAvailable" Bool="false"/>
      </Annotations>
      <Annotations Target="self.Container/Orders">
        <Annotation Term="Core.OptimisticConcurrency"><Collection/></Annotation>
      </Annotations>
      <Annotations Target="self.Order">
        <Annotation Term="UI.LineItem">
          <Collection>
            <Record Type="UI.DataFieldForAction">
              <PropertyValue Property="Label" String="Release order"/>
              <PropertyValue Property="Action" String="self.release"/>
              <PropertyValue Property="InvocationGrouping" EnumMember="UI.OperationGroupingType/ChangeSet"/>
            </Record>
          </Collection>
        </Annotation>
      </Annotations>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;
