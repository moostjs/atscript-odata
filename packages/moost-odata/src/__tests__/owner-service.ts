import { matches } from "./filter";
import { batchingOData, HOST, json, text, type ODataCall, type ODataReply } from "./helpers";

/**
 * A service whose rows belong to two tenants, `acme` and `other`, on OData v4 and v2: orders (with
 * ETags) with items and a customer, and slots, whose key holds the tenant. It keeps its rows, and
 * its links cross the tenants: order 2 of `acme` names a customer of `other`, and order 1 has an
 * item of `other`.
 */
export type Version = "v4" | "v2";

export const SHOP = `${HOST}/shop`;

const v4 = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:Reference Uri="https://example.test/vocabularies/Core.xml"><edmx:Include Namespace="Org.OData.Core.V1" Alias="Core"/></edmx:Reference>
  <edmx:DataServices>
    <Schema Namespace="shop" Alias="self" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="Order">
        <Key><PropertyRef Name="Id"/></Key>
        <Property Name="Id" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="Tenant" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="Note" Type="Edm.String" MaxLength="40"/>
        <Property Name="CustomerId" Type="Edm.String" MaxLength="10"/>
        <NavigationProperty Name="Items" Type="Collection(self.Item)" Partner="Order"/>
        <NavigationProperty Name="Customer" Type="self.Customer"><ReferentialConstraint Property="CustomerId" ReferencedProperty="Id"/></NavigationProperty>
      </EntityType>
      <EntityType Name="Item">
        <Key><PropertyRef Name="Id"/></Key>
        <Property Name="Id" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="Tenant" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="OrderId" Type="Edm.String" MaxLength="10"/>
        <Property Name="Text" Type="Edm.String" MaxLength="40"/>
        <NavigationProperty Name="Order" Type="self.Order" Partner="Items"><ReferentialConstraint Property="OrderId" ReferencedProperty="Id"/></NavigationProperty>
      </EntityType>
      <EntityType Name="Customer">
        <Key><PropertyRef Name="Id"/></Key>
        <Property Name="Id" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="Tenant" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="Name" Type="Edm.String" MaxLength="40"/>
      </EntityType>
      <EntityType Name="Slot">
        <Key><PropertyRef Name="Tenant"/><PropertyRef Name="Id"/></Key>
        <Property Name="Tenant" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="Id" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="Note" Type="Edm.String" MaxLength="40"/>
      </EntityType>
      <Action Name="release" IsBound="true"><Parameter Name="_it" Type="self.Order" Nullable="false"/></Action>
      <Action Name="closeAll" IsBound="true"><Parameter Name="_it" Type="Collection(self.Order)" Nullable="false"/></Action>
      <EntityContainer Name="Container">
        <EntitySet Name="Orders" EntityType="self.Order"><NavigationPropertyBinding Path="Items" Target="Items"/><NavigationPropertyBinding Path="Customer" Target="Customers"/></EntitySet>
        <EntitySet Name="Items" EntityType="self.Item"><NavigationPropertyBinding Path="Order" Target="Orders"/></EntitySet>
        <EntitySet Name="Customers" EntityType="self.Customer"/>
        <EntitySet Name="Slots" EntityType="self.Slot"/>
      </EntityContainer>
      <Annotations Target="self.Container/Orders">
        <Annotation Term="Core.OptimisticConcurrency"><Collection><PropertyPath>Note</PropertyPath></Collection></Annotation>
      </Annotations>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

const text10 = (name: string, more = "") =>
  `<Property Name="${name}" Type="Edm.String" MaxLength="10" ${more}/>`;
const required = (name: string) => text10(name, 'Nullable="false"');
const text40 = (name: string, more = "") =>
  `<Property Name="${name}" Type="Edm.String" MaxLength="40" ${more}/>`;

const v2 = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:sap="http://www.sap.com/Protocols/SAPData">
  <edmx:DataServices m:DataServiceVersion="2.0">
    <Schema Namespace="SHOP" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
      <EntityType Name="Order"><Key><PropertyRef Name="Id"/></Key>
        ${required("Id")}${required("Tenant")}${text40("Note", 'ConcurrencyMode="Fixed"')}${text10("CustomerId")}
        <NavigationProperty Name="Items" Relationship="SHOP.OrderItems" FromRole="O" ToRole="I"/>
        <NavigationProperty Name="Customer" Relationship="SHOP.OrderCustomer" FromRole="O" ToRole="C"/>
      </EntityType>
      <EntityType Name="Item"><Key><PropertyRef Name="Id"/></Key>
        ${required("Id")}${required("Tenant")}${text10("OrderId")}${text40("Text")}
        <NavigationProperty Name="Order" Relationship="SHOP.OrderItems" FromRole="I" ToRole="O"/>
      </EntityType>
      <EntityType Name="Customer"><Key><PropertyRef Name="Id"/></Key>
        ${required("Id")}${required("Tenant")}${text40("Name")}
      </EntityType>
      <EntityType Name="Slot"><Key><PropertyRef Name="Tenant"/><PropertyRef Name="Id"/></Key>
        ${required("Tenant")}${required("Id")}${text40("Note")}
      </EntityType>
      <Association Name="OrderItems"><End Type="SHOP.Order" Multiplicity="0..1" Role="O"/><End Type="SHOP.Item" Multiplicity="*" Role="I"/>
        <ReferentialConstraint><Principal Role="O"><PropertyRef Name="Id"/></Principal><Dependent Role="I"><PropertyRef Name="OrderId"/></Dependent></ReferentialConstraint></Association>
      <Association Name="OrderCustomer"><End Type="SHOP.Order" Multiplicity="*" Role="O"/><End Type="SHOP.Customer" Multiplicity="0..1" Role="C"/>
        <ReferentialConstraint><Principal Role="C"><PropertyRef Name="Id"/></Principal><Dependent Role="O"><PropertyRef Name="CustomerId"/></Dependent></ReferentialConstraint></Association>
      <EntityContainer Name="Entities" m:IsDefaultEntityContainer="true">
        <EntitySet Name="Orders" EntityType="SHOP.Order"/><EntitySet Name="Items" EntityType="SHOP.Item"/>
        <EntitySet Name="Customers" EntityType="SHOP.Customer"/><EntitySet Name="Slots" EntityType="SHOP.Slot"/>
        <AssociationSet Name="OrderItemsSet" Association="SHOP.OrderItems"><End EntitySet="Orders" Role="O"/><End EntitySet="Items" Role="I"/></AssociationSet>
        <AssociationSet Name="OrderCustomerSet" Association="SHOP.OrderCustomer"><End EntitySet="Orders" Role="O"/><End EntitySet="Customers" Role="C"/></AssociationSet>
        <FunctionImport Name="release" ReturnType="SHOP.Order" EntitySet="Orders" m:HttpMethod="POST" sap:action-for="SHOP.Order"><Parameter Name="Id" Type="Edm.String" Mode="In" Nullable="false"/></FunctionImport>
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

export const SHOP_XML: Record<Version, string> = { v4, v2 };

export type Row = Record<string, any>;

const rows = (): Record<string, Row[]> => ({
  Orders: [
    { Id: "1", Tenant: "acme", Note: "mine 1", CustomerId: "A", version: 1 },
    { Id: "2", Tenant: "acme", Note: "mine 2", CustomerId: "B", version: 1 },
    { Id: "3", Tenant: "other", Note: "SECRET 3", CustomerId: "B", version: 1 },
  ],
  Items: [
    { Id: "i1", Tenant: "acme", OrderId: "1", Text: "mine" },
    { Id: "i2", Tenant: "acme", OrderId: "1", Text: "mine too" },
    { Id: "i3", Tenant: "other", OrderId: "3", Text: "SECRET i3" },
    { Id: "i5", Tenant: "other", OrderId: "1", Text: "SECRET i5" },
  ],
  Customers: [
    { Id: "A", Tenant: "acme", Name: "Mine" },
    { Id: "B", Tenant: "other", Name: "SECRET B" },
  ],
  Slots: [
    { Tenant: "acme", Id: "s1", Note: "mine" },
    { Tenant: "other", Id: "s1", Note: "SECRET s1" },
  ],
});

export interface Shop {
  net: ReturnType<typeof batchingOData>;
  rows: Record<string, Row[]>;
  /** The calls but the `$metadata` read and the CSRF token's: `PATCH Orders(Id='1')`. */
  sent: string[];
  /** Those that change something. */
  writes(): string[];
}

export interface ShopOptions {
  /** The `$metadata` it answers with. */
  live?: string;
  /** Its filters compare texts without case, as many databases do; its keys stay exact. */
  ignoresCase?: boolean;
  /** Runs right before a write is applied: what happens in the service in between. */
  beforeWrite?: (rows: Record<string, Row[]>) => void;
}

/**
 * The service itself. In a to-one `$expand` it ignores the `$filter`, as a service may; an
 * operation answers `204` and is only recorded.
 */
export function shop(version: Version, options: ShopOptions = {}): Shop {
  const { live = SHOP_XML[version], ignoresCase = false } = options;
  const data = rows();
  const isV2 = version === "v2";
  const sent: string[] = [];
  const byId = (set: string, id: unknown) => data[set]!.find((row) => row.Id === id);
  const wire = (set: string, { version: etag, ...row }: Row): Row =>
    isV2
      ? {
          __metadata: {
            uri: `${SHOP}/${set}('${row.Id}')`,
            ...(etag ? { etag: `W/"${etag}"` } : {}),
          },
          ...row,
        }
      : { ...(etag ? { "@odata.etag": `W/"${etag}"` } : {}), ...row };
  const holds = (filter: string | null | undefined, row: Row) => {
    if (!filter) return true;
    if (!ignoresCase) return matches(filter, (path) => row[path]);
    const lower = filter.replace(/'[^']*'/g, (literal) => literal.toLowerCase());
    return matches(lower, (path) => String(row[path]).toLowerCase());
  };

  const expanded = (set: string, row: Row, expand: string | null): Row => {
    const out = wire(set, row);
    if (expand?.includes("Items")) {
      const filter = /Items\(.*?\$filter=([^;)]+)/.exec(expand)?.[1];
      const items = data.Items!.filter((item) => item.OrderId === row.Id && holds(filter, item));
      out.Items = isV2 ? { results: items.map((item) => wire("Items", item)) } : items;
    }
    const one = (nav: string, related: string, id: unknown) => {
      if (!expand?.includes(nav)) return;
      const found = byId(related, id);
      out[nav] = found ? wire(related, found) : null;
    };
    one("Customer", "Customers", row.CustomerId);
    one("Order", "Orders", row.OrderId);
    return out;
  };
  const failure = (status: number, message: string) =>
    json(
      { error: { code: String(status), message: isV2 ? { lang: "en", value: message } : message } },
      { status },
    );

  const route = (call: ODataCall): ODataReply => {
    if (call.path.startsWith("$metadata")) {
      return text(live, { headers: { "content-type": "application/xml" } });
    }
    if (call.method === "HEAD") return text("", { headers: { "x-csrf-token": "T1" } });
    const method = call.headers["x-http-method"] ?? call.method;
    const ifMatch = call.headers["if-match"];
    sent.push(`${method} ${call.path}${ifMatch ? ` If-Match ${ifMatch}` : ""}`);
    const params = new URL(call.path, `${SHOP}/`).searchParams;
    const [, set, key, rest] = /^(\w+)(?:\(([^)]*)\))?(\/[^?]*)?/.exec(call.path)!;
    const list = data[set!];
    // An operation: an import of v2, an action of v4.
    if (!list || (rest && rest !== "/$count")) return new Response(null, { status: 204 });

    if (key === undefined) {
      if (method === "POST") {
        const row = { ...(call.body as Row), ...(set === "Orders" ? { version: 1 } : {}) };
        list.push(row);
        return json(isV2 ? { d: wire(set!, row) } : wire(set!, row), { status: 201 });
      }
      const found = list.filter((row) => holds(params.get("$filter"), row));
      if (rest) return text(String(found.length));
      const page = found
        .slice(0, Number(params.get("$top") ?? found.length))
        .map((row) => expanded(set!, row, params.get("$expand")));
      return json(isV2 ? { d: { results: page } } : { value: page });
    }

    const named = Object.fromEntries(
      key.split(",").map((part) => {
        const [name, value] = part.includes("=") ? part.split("=") : ["Id", part];
        return [name!, value!.replace(/^'(.*)'$/, "$1")];
      }),
    );
    const at = list.findIndex((row) => Object.entries(named).every(([k, v]) => row[k] === v));
    if (at < 0) return failure(404, "Not found");
    const row = list[at]!;
    if (method === "GET") {
      const out = expanded(set!, row, params.get("$expand"));
      return json(isV2 ? { d: out } : out);
    }
    options.beforeWrite?.(data);
    if (row.version && ifMatch !== `W/"${row.version}"`)
      return failure(ifMatch ? 412 : 428, "Changed");
    if (method === "DELETE") list.splice(at, 1);
    else {
      const changed = row.version ? { version: row.version + 1 } : {};
      list[at] = { ...row, ...(call.body as Row), ...changed };
    }
    return new Response(null, { status: 204 });
  };

  const writes = () => sent.filter((line) => !line.startsWith("GET "));
  return { net: batchingOData(SHOP, route), rows: data, sent, writes };
}
