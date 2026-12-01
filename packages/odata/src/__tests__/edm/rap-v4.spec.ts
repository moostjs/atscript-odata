import { describe, expect, it } from "vite-plus/test";

import { NS, parseFixture } from "./helpers";

const SERVICE = "com.sap.gateway.srvd.z_demo_orders.v0001";

describe("sap-v4.xml (RAP, SAP__ aliases)", () => {
  const { model, warnings } = parseFixture("sap-v4.xml");
  const type = model.entityTypes[`${SERVICE}.order_itemsType`]!;

  it("records schema alias and references", () => {
    expect(warnings).toEqual([]);
    expect(model.version).toBe("v4");
    expect(model.schemas).toEqual([{ namespace: SERVICE, alias: "SAP__self" }]);
    expect(model.container).toBe(`${SERVICE}.Container`);
    expect(model.references).toHaveLength(14);
    expect(model.references[3]!.includes).toEqual([{ namespace: NS.Common, alias: "SAP__common" }]);
  });

  it("reads the entity type behind the SAP__self alias", () => {
    expect(model.entitySets.order_items!.entityType).toBe(`${SERVICE}.order_itemsType`);
    expect(type.key).toEqual(["OrderNo", "ItemNo", "ScheduleNo"]);
    expect(Object.keys(type.properties)).toHaveLength(42);
    expect(type.properties.OrderAmount).toMatchObject({
      type: { kind: "primitive", name: "Decimal" },
      nullable: false,
      precision: 18,
      scale: "variable",
    });
    expect(type.properties.OrderDate).toMatchObject({
      type: { kind: "primitive", name: "Date" },
      nullable: true,
    });
  });

  it("folds labels, heading and quick info", () => {
    expect(type.properties.OrderNo).toMatchObject({
      label: "Order Number",
      heading: "Order No.",
      quickInfo: "Number of a Sales Order",
    });
    expect(type.properties.ProductLine!.label).toBe("Product Line");
    expect(type.properties.ProductLine).not.toHaveProperty("heading");
  });

  it("folds tagging terms that carry no value", () => {
    expect(type.properties.OrderNo!.upperCase).toBe(true);
    expect(type.properties.ItemNo!.digitSequence).toBe(true);
    expect(type.properties.ItemNo).not.toHaveProperty("upperCase");
    expect(type.properties.OrderCurrency!.semantics).toBe("currency-code");
  });

  it("folds currency references", () => {
    expect(type.properties.OrderAmount!.unit).toEqual({ kind: "currency", path: "OrderCurrency" });
    expect(type.properties.LocalAmount!.unit).toEqual({ kind: "currency", path: "LocalCurrency" });
    expect(type.properties.Amount!.unit).toEqual({ kind: "currency", path: "Currency" });
  });

  it("folds a value list reference and trims the URL", () => {
    expect(type.properties.OrderNo!.valueListReferences).toEqual([
      "../../../../srvd_f4/sap/z_demo_orderno_vh/0001;ps='srvd-z_demo_orders-0001';va='com.sap.gateway.srvd.z_demo_orders.v0001.et-z_demo_analysis.orderno'/$metadata",
    ]);
    expect(type.properties.OrderNo!.valueLists).toEqual([]);
    expect(type.properties.OrderNo).not.toHaveProperty("valueListExternal");
    expect(type.properties.ItemNo).not.toHaveProperty("valueListReferences");
    const referenced = Object.values(type.properties).filter((item) => item.valueListReferences);
    expect(referenced).toHaveLength(17);
  });

  it("removes every folded property annotation and keeps the qualified one", () => {
    const leftovers = Object.values(type.properties)
      .filter((item) => Object.keys(item.annotations).length > 0)
      .map((item) => [item.name, item.annotations]);
    expect(leftovers).toEqual([
      ["LocalAmount", { [`@${NS.Aggregation}.CustomAggregate#LocalAmount`]: "Edm.Decimal" }],
    ]);
    // RAP marks a measure with a custom aggregate on the property.
    expect(type.properties.LocalAmount!.aggregationRole).toBe("measure");
    expect(type.properties.OrderAmount).not.toHaveProperty("aggregationRole");
  });

  it("folds the type label and the plural from UI.HeaderInfo", () => {
    expect(type.label).toBe("Group Line Items");
    expect(type.labelPlural).toBe("Group Line Items");
    // TypeName ("Group Line Item") differs from the label taken from Common.Label, so the
    // annotation is not fully represented and stays.
    expect(type.annotations[`@${NS.UI}.HeaderInfo`]).toEqual({
      TypeName: "Group Line Item",
      TypeNamePlural: "Group Line Items",
    });
    expect(Object.keys(type.annotations)).toEqual([
      `@${NS.UI}.Facets`,
      `@${NS.UI}.HeaderInfo`,
      `@${NS.UI}.Identification`,
      `@${NS.UI}.LineItem`,
      `@${NS.UI}.SelectionFields`,
    ]);
  });

  it("keeps UI annotations in CSDL JSON shape with every alias resolved", () => {
    expect(type.annotations[`@${NS.UI}.Facets`]).toEqual([
      {
        "@type": `${NS.UI}.ReferenceFacet`,
        Label: "Group Line Items",
        ID: "GroupLineItems",
        Target: { $AnnotationPath: `@${NS.UI}.Identification` },
      },
    ]);
    const lineItem = type.annotations[`@${NS.UI}.LineItem`];
    expect(lineItem).toHaveLength(37);
    expect((lineItem as unknown[])[0]).toEqual({
      "@type": `${NS.UI}.DataField`,
      Label: "Customer Group",
      Value: { $Path: "CustomerGroup" },
    });
    expect(type.annotations[`@${NS.UI}.Identification`]).toHaveLength(37);
    const selectionFields = type.annotations[`@${NS.UI}.SelectionFields`] as unknown[];
    expect(selectionFields).toHaveLength(16);
    expect(selectionFields[0]).toEqual({ $PropertyPath: "CustomerGroup" });
  });

  it("folds entity set capabilities from annotations targeting Container/Set", () => {
    const set = model.entitySets.order_items!;
    expect(set.capabilities).toEqual({
      insertable: false,
      updatable: false,
      deletable: false,
      searchable: false,
      searchDeclared: true,
      countable: true,
      topSupported: true,
      skipSupported: true,
      addressable: true,
      filterable: true,
      sortable: true,
      requiresFilter: false,
      nonFilterable: [],
      nonSortable: [],
      requiredInFilter: [],
      filterRestrictions: {
        CustomerGroup: "multi-value",
        OrderAmount: "multi-value",
        LocalAmount: "multi-value",
        Amount: "multi-value",
        bukrs: "multi-value",
        Kind: "multi-value",
        country: "multi-value",
        shipmentlot: "multi-value",
        FulfillmentStep: "multi-value",
      },
      nonExpandable: [],
      // Aggregation.ApplySupported is written on the container.
      applySupported: true,
      // `Core.OptimisticConcurrency` is an empty collection: on an SAP service the entities carry
      // no ETag, so there is no version token.
    });
    // Only UpdateRestrictions says more than the model holds (QueryOptions).
    expect(set.annotations).toEqual({
      [`@${NS.Capabilities}.UpdateRestrictions`]: {
        Updatable: false,
        QueryOptions: { SelectSupported: true },
      },
    });
  });

  it("keeps container and schema annotations on the model", () => {
    expect(Object.keys(model.annotations)).toEqual([
      `@${NS.Core}.SchemaVersion`,
      "@com.sap.vocabularies.CodeList.v1.CurrencyCodes",
      `@${NS.Aggregation}.ApplySupported`,
      `@${NS.Common}.ApplyMultiUnitBehaviorForSortingAndFiltering`,
      `@${NS.Capabilities}.FilterFunctions`,
      `@${NS.Capabilities}.SupportedFormats`,
      "@com.sap.vocabularies.PDF.v1.Features",
    ]);
    expect(model.annotations[`@${NS.Core}.SchemaVersion`]).toBe("1.0.0");
    expect(model.annotations["@com.sap.vocabularies.CodeList.v1.CurrencyCodes"]).toEqual({
      Url: "../../../../default/iwbep/common/0001/$metadata",
      CollectionPath: "Currencies",
    });
    expect(model.annotations[`@${NS.Aggregation}.ApplySupported`]).toEqual({
      Transformations: ["aggregate", "groupby", "filter"],
      // The enum type prefix is dropped.
      Rollup: "None",
    });
    expect(model.annotations[`@${NS.Common}.ApplyMultiUnitBehaviorForSortingAndFiltering`]).toBe(
      true,
    );
    expect(model.annotations["@com.sap.vocabularies.PDF.v1.Features"]).toMatchObject({
      ArchiveFormat: true,
      ResultSizeDefault: 20000,
    });
    expect(model).not.toHaveProperty("detachedAnnotations");
  });
});

describe("rap-value-help-v4-synthetic.xml", () => {
  const { model, warnings } = parseFixture("rap-value-help-v4-synthetic.xml");
  const PARENT = "com.sap.gateway.srvd.zdemo_orders.v0001";

  it("keeps annotations that target the parent service, with the alias resolved", () => {
    // A target in another document is expected, not a problem.
    expect(warnings).toEqual([]);
    expect(Object.keys(model.detachedAnnotations!)).toEqual([
      `${PARENT}.OrderType/CustomerId`,
      `${PARENT}.OrderType/Country`,
    ]);
  });

  it("normalizes Common.ValueListMapping like a value list", () => {
    expect(model.detachedAnnotations![`${PARENT}.OrderType/CustomerId`]).toEqual({
      valueLists: [
        {
          collectionPath: "CustomerVH",
          searchSupported: true,
          parameters: [
            { kind: "InOut", localProperty: "CustomerId", valueListProperty: "CustomerId" },
            { kind: "DisplayOnly", valueListProperty: "CustomerName" },
          ],
        },
      ],
      annotations: {},
    });
  });

  it("takes searchSupported of a mapping from the value list entity set", () => {
    expect(model.entitySets.CountryVH!.capabilities.searchable).toBe(false);
    const country = model.detachedAnnotations![`${PARENT}.OrderType/Country`]!;
    expect(country.valueLists[0]).toMatchObject({
      collectionPath: "CountryVH",
      searchSupported: false,
    });
    expect(country.annotations).toEqual({ [`@${NS.Common}.Label`]: "Country" });
  });
});
