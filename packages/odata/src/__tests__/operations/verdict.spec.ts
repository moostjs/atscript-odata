import { describe, expect, it } from "vite-plus/test";

import { parseMetadata } from "../../edm/parse";
import { planService } from "../../emit/plan";
import { pruneModel } from "../../emit/prune-model";
import { operationsDrift, operationVerdicts } from "../../operations";
import { SALES_V2, SALES_V4 } from "./fixtures";

/** The build of `saved` (its pruned model, as a model module holds it) against `live`. */
function judge(saved: string, live: string) {
  const options = { service: "sales" };
  const model = pruneModel(parseMetadata(saved));
  const savedPlanned = { model, plan: planService(model, options) };
  const liveModel = parseMetadata(live);
  const livePlanned = { model: liveModel, plan: planService(liveModel, options) };
  const verdicts = operationVerdicts(savedPlanned, livePlanned);
  return {
    verdicts,
    /** `<type>: <verdict> (<reason>)` of every operation that is not compatible. */
    refused: Object.entries(verdicts)
      .filter(([, v]) => v.verdict !== "compatible")
      .map(([type, v]) => `${type}: ${v.verdict} (${v.reason})`),
    drift: operationsDrift(verdicts, savedPlanned.plan, livePlanned.plan),
  };
}

/** SALES_V2 with one replacement, which must apply. */
function v2With(from: string, to: string): string {
  if (!SALES_V2.includes(from)) throw new Error(`not in the fixture: ${from}`);
  return SALES_V2.replace(from, to);
}

function v4With(from: string, to: string): string {
  if (!SALES_V4.includes(from)) throw new Error(`not in the fixture: ${from}`);
  return SALES_V4.replace(from, to);
}

const RELEASE_NOTE = `<Parameter Name="Note" Type="Edm.String" Mode="In" MaxLength="40" Nullable="true"
              sap:label="Note"/>`;

describe("operationVerdicts", () => {
  it("gives every operation of the build a verdict, all compatible against the same metadata", () => {
    const { verdicts, refused, drift } = judge(SALES_V2, SALES_V2);
    expect(Object.keys(verdicts)).toEqual([
      "ReleaseOrderParams",
      "CopyOrderParams",
      "CheckOrderParams",
      "GetPriceParams",
      "RecalcPricesParams",
      "ListProductsParams",
    ]);
    expect(verdicts.ReleaseOrderParams).toEqual({
      verdict: "compatible",
      operation: expect.objectContaining({ type: "ReleaseOrderParams", operation: "ReleaseOrder" }),
      label: "ReleaseOrder",
    });
    expect(refused).toEqual([]);
    expect(drift).toEqual({ added: [], removed: [], incompatible: [] });
  });

  it("follows the live metadata on facets, labels, the result and the v2 method", () => {
    let live = v2With(RELEASE_NOTE, RELEASE_NOTE.replace('MaxLength="40"', 'MaxLength="60"'));
    live = live.replace('sap:label="Release"', 'sap:label="Freigeben"');
    live = live.replace(
      '<FunctionImport Name="GetPrice" ReturnType="ZSALES_SRV.PriceResult" m:HttpMethod="GET">',
      '<FunctionImport Name="GetPrice" ReturnType="Edm.String" m:HttpMethod="POST">',
    );
    // A new parameter that may be left out.
    live = live.replace(
      '<FunctionImport Name="RecalcPrices" m:HttpMethod="POST"/>',
      '<FunctionImport Name="RecalcPrices" m:HttpMethod="POST"><Parameter Name="Mode" Type="Edm.String" Nullable="true"/></FunctionImport>',
    );
    expect(judge(SALES_V2, live).refused).toEqual([]);
  });

  it("is gone when the live service no longer has the operation, or binds it to something else", () => {
    const copy =
      'sap:action-for="ZSALES_SRV.Order" sap:applicable-path="Release_ac">\n          <Parameter Name="SourceOrder"';
    const live = v2With('<FunctionImport Name="RecalcPrices" m:HttpMethod="POST"/>', "").replace(
      copy,
      '>\n          <Parameter Name="SourceOrder"',
    );
    expect(live).not.toContain(copy);
    const { refused, drift } = judge(SALES_V2, live);
    expect(refused).toEqual([
      "CopyOrderParams: gone (its binding changed: ZSALES_SRV.Order → unbound)",
      "RecalcPricesParams: gone (the service no longer has it)",
    ]);
    // The unbound CopyOrder is an operation only the live service has.
    expect(drift).toEqual({
      added: ["CopyOrder"],
      removed: ["CopyOrder", "RecalcPrices"],
      incompatible: [],
    });
  });

  it("is incompatible for a parameter removed, retyped or made required, or a new required one", () => {
    const cases: [string, string, string][] = [
      [RELEASE_NOTE, "", "parameter Note removed"],
      [
        RELEASE_NOTE,
        RELEASE_NOTE.replace("Edm.String", "Edm.Int32"),
        "parameter Note Edm.String → Edm.Int32",
      ],
      [
        RELEASE_NOTE,
        RELEASE_NOTE.replace('Nullable="true"', 'Nullable="false"'),
        "parameter Note made required",
      ],
      [
        RELEASE_NOTE,
        `${RELEASE_NOTE}<Parameter Name="Reason" Type="Edm.String" Nullable="false"/>`,
        "new required parameter Reason",
      ],
      // A removed key parameter changes the level too; the parameter is what is reported.
      [
        '<Parameter Name="OrderId" Type="Edm.String" Mode="In" MaxLength="10" Nullable="false"/>\n          <Parameter Name="Note"',
        '<Parameter Name="Note"',
        "parameter OrderId removed",
      ],
    ];
    for (const [from, to, reason] of cases) {
      const { refused, drift } = judge(SALES_V2, v2With(from, to));
      expect(refused, reason).toEqual([`ReleaseOrderParams: incompatible (${reason})`]);
      expect(drift.incompatible).toEqual([`ReleaseOrder: ${reason}`]);
    }
  });

  it("is incompatible when the availability path changes, goes or no longer names a Boolean", () => {
    const path = 'sap:applicable-path="Release_ac"';
    expect(judge(SALES_V2, v2With(path, 'sap:applicable-path="Other_ac"')).refused).toEqual([
      "ReleaseOrderParams: incompatible (availability Release_ac → Other_ac)",
    ]);
    expect(judge(SALES_V2, v2With(path, "")).refused).toEqual([
      "ReleaseOrderParams: incompatible (availability Release_ac → none)",
    ]);
    expect(
      judge(
        SALES_V2,
        v2With(
          '<Property Name="Release_ac" Type="Edm.Boolean"/>',
          '<Property Name="Release_ac" Type="Edm.String"/>',
        ),
      ).refused,
    ).toEqual([
      'ReleaseOrderParams: incompatible (availability Release_ac: "Release_ac" is not a Boolean)',
    ]);
    expect(
      judge(SALES_V2, v2With('<Property Name="Release_ac" Type="Edm.Boolean"/>', "")).refused,
    ).toEqual([
      'ReleaseOrderParams: incompatible (availability Release_ac: "Release_ac" is not a property of Order)',
    ]);
  });

  it("on v4: names a bound operation with its binding; availability, overloads and what the live selection drops", () => {
    expect(judge(SALES_V4, SALES_V4).refused).toEqual([]);
    const constant =
      '<Annotation Term="Core.OperationAvailable" Path="_it/__OperationControl/release"/>';
    expect(
      judge(SALES_V4, v4With(constant, '<Annotation Term="Core.OperationAvailable" Bool="false"/>'))
        .refused,
    ).toEqual([
      "OrderReleaseParams: incompatible (availability __OperationControl.release → never)",
    ]);
    const overload = v4With(
      '<Action Name="purge" IsBound="true">',
      '<Action Name="release" IsBound="true"><Parameter Name="_it" Type="self.Order" Nullable="false"/></Action>\n      <Action Name="purge" IsBound="true">',
    );
    expect(judge(SALES_V4, overload).refused).toEqual([
      "OrderReleaseParams: incompatible (it has 2 overloads bound alike)",
    ]);
    // The collection-bound closeAll bound to the entity now: gone, and the live one added.
    const rebound = v4With(
      '<Parameter Name="_it" Type="Collection(self.Order)" Nullable="false"/>',
      '<Parameter Name="_it" Type="self.Order" Nullable="false"/>',
    );
    const { refused, drift } = judge(SALES_V4, rebound);
    expect(refused).toEqual([
      "OrderCloseAllParams: gone (its binding changed: Collection(demo.sales.Order) → demo.sales.Order)",
    ]);
    expect(drift).toEqual({
      added: ["demo.sales.closeAll(demo.sales.Order)"],
      removed: ["demo.sales.closeAll(Collection(demo.sales.Order))"],
      incompatible: [],
    });
    // A parameter the engine cannot send: still there, but no longer callable.
    const structured = v4With(
      '<Parameter Name="since" Type="Edm.Date"/>',
      '<Parameter Name="since" Type="Collection(Edm.Date)"/>',
    );
    expect(judge(SALES_V4, structured).refused).toEqual([
      "CountOpenParams: incompatible (parameter since Edm.Date → Collection(Edm.Date))",
    ]);
    // A nullable parameter whose field control becomes `Mandatory` is made required.
    const mandatory = v4With(
      '<Annotations Target="self.purge(self.Order)">',
      '<Annotations Target="self.release(self.Order)/note"><Annotation Term="com.sap.vocabularies.Common.v1.FieldControl" EnumMember="com.sap.vocabularies.Common.v1.FieldControlType/Mandatory"/></Annotations>\n      <Annotations Target="self.purge(self.Order)">',
    );
    const made = judge(SALES_V4, mandatory);
    expect(made.refused).toEqual([
      "OrderReleaseParams: incompatible (parameter note made required)",
    ]);
    expect(made.drift.incompatible).toEqual([
      "demo.sales.release(demo.sales.Order): parameter note made required",
    ]);
  });

  it("is incompatible when the live plan gives its type to another operation", () => {
    // A `release` bound to the collection, ahead of the one bound to an entity, takes
    // `OrderReleaseParams`: the compiled class would be rebuilt as that one's form.
    const ahead = v4With(
      '<Action Name="release" IsBound="true">',
      '<Action Name="release" IsBound="true"><Parameter Name="_it" Type="Collection(self.Order)" Nullable="false"/></Action>\n      <Action Name="release" IsBound="true">',
    );
    const { refused, drift } = judge(SALES_V4, ahead);
    expect(refused).toEqual([
      "OrderReleaseParams: incompatible (its type OrderReleaseParams is now the form of demo.sales.release(Collection(demo.sales.Order)); its form is OrderReleaseParams_2)",
    ]);
    expect(drift.added).toEqual(["demo.sales.release(Collection(demo.sales.Order))"]);
    // A new declaration of the service that takes the name does the same.
    const taken = v2With(
      '<ComplexType Name="PriceResult">',
      '<ComplexType Name="GetPriceParams"><Property Name="X" Type="Edm.String"/></ComplexType>\n      <ComplexType Name="PriceResult">',
    );
    expect(judge(SALES_V2, taken).refused).toEqual([
      "GetPriceParams: incompatible (its type GetPriceParams is now no operation's form; its form is GetPriceParams_2)",
    ]);
  });

  it("is incompatible when a v2 date parameter becomes a timestamp, not when the grouping of a rows operation changes", () => {
    const date = '<Parameter Name="On" Type="Edm.DateTime" Mode="In" sap:display-format="Date"';
    expect(
      judge(SALES_V2, v2With(date, '<Parameter Name="On" Type="Edm.DateTime" Mode="In"')).refused,
    ).toEqual(["GetPriceParams: incompatible (parameter On Edm.DateTime (date) → Edm.DateTime)"]);
    const grouping =
      '<PropertyValue Property="InvocationGrouping" EnumMember="UI.OperationGroupingType/ChangeSet"/>';
    expect(judge(SALES_V4, v4With(grouping, "")).refused).toEqual([]);
  });
});
