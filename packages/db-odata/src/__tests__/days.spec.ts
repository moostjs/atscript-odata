import { parseMetadata } from "@atscript/odata";
import { describe, expect, it } from "vite-plus/test";

import { HOST, json, noContent, rejection, stack, v2, v4, type Reply } from "./helpers";

/** A day (`string.day`) wherever a request names one: `Edm.Date`, and a date-only v2 `DateTime`. */

const ROOT = `${HOST}/rates`;

const V4 = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="rates" Alias="self" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="Rate">
        <Key><PropertyRef Name="ValidFrom"/></Key>
        <Property Name="ValidFrom" Type="Edm.Date" Nullable="false"/>
        <Property Name="EndsOn" Type="Edm.Date"/>
        <Property Name="Factor" Type="Edm.Int32"/>
      </EntityType>
      <EntityType Name="Deal">
        <Key><PropertyRef Name="Id"/></Key>
        <Property Name="Id" Type="Edm.Int32" Nullable="false"/>
        <Property Name="RateFrom" Type="Edm.Date"/>
        <NavigationProperty Name="Rate" Type="self.Rate"><ReferentialConstraint Property="RateFrom" ReferencedProperty="ValidFrom"/></NavigationProperty>
      </EntityType>
      <EntityContainer Name="Container">
        <EntitySet Name="Rates" EntityType="self.Rate"/>
        <EntitySet Name="Deals" EntityType="self.Deal"><NavigationPropertyBinding Path="Rate" Target="Rates"/></EntitySet>
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

const v2Day = (name: string, more = "") =>
  `<Property Name="${name}" Type="Edm.DateTime" Precision="0" sap:display-format="Date" ${more}/>`;

const V2 = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:sap="http://www.sap.com/Protocols/SAPData">
  <edmx:DataServices m:DataServiceVersion="2.0">
    <Schema Namespace="RATES" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
      <EntityType Name="Rate"><Key><PropertyRef Name="ValidFrom"/></Key>
        ${v2Day("ValidFrom", 'Nullable="false"')}${v2Day("EndsOn")}<Property Name="Factor" Type="Edm.Int32"/>
      </EntityType>
      <EntityType Name="Deal"><Key><PropertyRef Name="Id"/></Key>
        <Property Name="Id" Type="Edm.Int32" Nullable="false"/>${v2Day("RateFrom")}
        <NavigationProperty Name="Rate" Relationship="RATES.DealRate" FromRole="D" ToRole="R"/>
      </EntityType>
      <Association Name="DealRate"><End Type="RATES.Deal" Multiplicity="*" Role="D"/><End Type="RATES.Rate" Multiplicity="0..1" Role="R"/>
        <ReferentialConstraint><Principal Role="R"><PropertyRef Name="ValidFrom"/></Principal><Dependent Role="D"><PropertyRef Name="RateFrom"/></Dependent></ReferentialConstraint></Association>
      <EntityContainer Name="Entities" m:IsDefaultEntityContainer="true">
        <EntitySet Name="Rates" EntityType="RATES.Rate"/><EntitySet Name="Deals" EntityType="RATES.Deal"/>
        <AssociationSet Name="DealRateSet" Association="RATES.DealRate"><End EntitySet="Deals" Role="D"/><End EntitySet="Rates" Role="R"/></AssociationSet>
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

const VERSIONS = {
  v4: { xml: V4, day: (day: string) => day, wire: (day: string) => day, rows: v4 },
  v2: {
    xml: V2,
    day: (day: string) => `datetime'${day}T00:00:00'`,
    wire: (day: string) => `/Date(${Date.parse(day)})/`,
    rows: v2,
  },
};

const JAN = "2026-01-01";
const FEB = "2026-02-01";

describe.each(["v4", "v2"] as const)("a day on OData %s", (version) => {
  const { xml, day, wire, rows } = VERSIONS[version];
  const open = (...script: Reply[]) => stack(parseMetadata(xml), ROOT, script);

  it("is a key of deleteMany, one by one and in a list, a day beside it too", async () => {
    const s = open(noContent(), noContent(), noContent(), noContent(), rows([]));
    const rates = s.table("Rate");
    const one = { $or: [{ ValidFrom: JAN }, { ValidFrom: FEB }] };
    expect(await rates.deleteMany(one as never)).toEqual({ deletedCount: 2 });
    expect(await rates.deleteMany({ ValidFrom: { $in: [JAN, JAN] } } as never)).toEqual({
      deletedCount: 1,
    });
    const scoped = { ValidFrom: { $in: [JAN] }, EndsOn: { $lt: FEB } };
    expect(await rates.deleteMany(scoped as never)).toEqual({ deletedCount: 0 });
    expect(s.net.urls()).toEqual([
      "", // the CSRF token
      `Rates(ValidFrom=${day(JAN)})`,
      `Rates(ValidFrom=${day(FEB)})`,
      `Rates(ValidFrom=${day(JAN)})`,
      `Rates?$top=1&$filter=(EndsOn lt ${day(FEB)} and ValidFrom eq ${day(JAN)})`,
    ]);
  });

  it("is refused before a request when there is no such day", async () => {
    const s = open();
    const filter = { ValidFrom: { $in: ["2026-02-31"] } };
    const refused = await rejection(() => s.table("Rate").deleteMany(filter as never));
    expect(refused).toMatchObject({ code: "INVALID_QUERY", errors: [{ code: "INVALID_KEY" }] });
    expect(s.net.calls).toHaveLength(0);
  });

  it("is a key and a condition of the question for a related row", async () => {
    const rate = (from: string) => ({ ValidFrom: wire(from), Factor: 2 });
    const s = open(
      rows([
        { Id: 1, RateFrom: wire(JAN), Rate: rate(JAN) },
        { Id: 2, RateFrom: wire(FEB), Rate: rate(FEB) },
      ]),
      rows([{ ValidFrom: wire(FEB) }]),
    );
    const found = await s.table("Deal").findMany({
      filter: {},
      controls: { $with: [{ name: "Rate", filter: { EndsOn: { $gte: FEB } } }] },
    } as never);
    expect(s.net.urls()[1]).toContain(
      `$filter=(EndsOn ge ${day(FEB)} and (ValidFrom eq ${day(JAN)} or ValidFrom eq ${day(FEB)}))`,
    );
    expect(found).toMatchObject([
      { Id: 1, RateFrom: JAN, Rate: null },
      { Id: 2, RateFrom: FEB, Rate: { ValidFrom: FEB } },
    ]);
  });

  it("names the owner of a row", async () => {
    const s = open(rows([{ ValidFrom: wire(JAN), Factor: 1 }]));
    const { Rate } = s.types as Record<string, any>;
    Rate.metadata.set("db.table.ownedBy", ["ValidFrom"]);
    Rate.type.props.get("ValidFrom").metadata.set("db.column.collate", "binary");
    const mine = (s.space.getTable(Rate) as any).of(JAN);
    expect(await mine.findMany({ filter: { Factor: 1 }, controls: {} })).toEqual([
      { ValidFrom: JAN, Factor: 1 },
    ]);
    expect(s.net.urls()[0]).toContain(`ValidFrom eq ${day(JAN)}`);
  });
});

describe("a day in a grouped read", () => {
  const open = (...script: Reply[]) => stack("apply-v4-synthetic.xml", `${HOST}/sales`, script);

  it("is a group, a first and a last one, a condition on rows and on groups", async () => {
    const groups = [{ SoldOn: JAN, first: JAN, last: FEB }];
    const s = open(json({ value: groups }));
    const answer = await s.table("Sale").aggregate({
      filter: { SoldOn: { $gte: JAN } },
      controls: {
        $groupBy: ["SoldOn"],
        $select: [
          "SoldOn",
          { $fn: "min", $field: "SoldOn", $as: "first" },
          { $fn: "max", $field: "SoldOn", $as: "last" },
        ],
        $having: { last: { $lt: "2026-03-01" }, SoldOn: { $ne: FEB } },
        $sort: { last: -1 },
      },
    } as never);
    expect(answer).toEqual(groups);
    expect(s.net.urls()).toEqual([
      "Sales?$apply=filter(SoldOn ge 2026-01-01)/groupby((SoldOn),aggregate(SoldOn with min as first,SoldOn with max as last))/filter((last lt 2026-03-01 and SoldOn ne 2026-02-01))&$orderby=last desc",
    ]);
  });
});
