import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import type { NavigationModel, ServiceModel } from "../../edm/model";
import { mergeValueHelps } from "../../edm/value-help";
import { planService } from "../../emit/plan";
import { printAs } from "../../emit/print-as";
import type { PlanProp, ServicePlan } from "../../emit/types";
import { parseFixture, valueHelpFixture } from "../edm/helpers";
import { entity, entitySet, nav, prop, q, service, valueList } from "./builders";
import { compileAs, removeTempDirs, type Compiled, type Loaded } from "./compile";

afterAll(removeTempDirs);

/** The text annotations of a property as the `.as` file writes them. */
function texts(p: PlanProp): string[] {
  return p.annotations
    .filter((a) => /^ui\.(dict\.label|valueHelp\.label|valueLabel)$/.test(a.key))
    .map((a) => [`@${a.key}`, ...a.args.map((arg) => `'${arg.value as string}'`)].join(" "));
}

function textsOf(plan: ServicePlan) {
  return (type: string, name: string) =>
    texts(plan.interfaces.find((i) => i.name === type)!.props.find((p) => p.name === name)!);
}

/** The metadata of a compiled property. */
function metadataOf(types: Loaded, type: string, name: string): Map<string, unknown> {
  const props = (types[type]!.type as unknown as { props: Map<string, { metadata: unknown }> })
    .props;
  return props.get(name)!.metadata as Map<string, unknown>;
}

describe("texts through a navigation, SAP CAP style (v4)", () => {
  const plan = planService(parseFixture("texts-v4-synthetic.xml").model, { service: "catalog" });
  const of = textsOf(plan);

  it("labels a dictionary that has no label yet with the text its code reads", () => {
    // `category_ID @Common.Text: category.name`
    expect(of("Category", "name")).toEqual(["@ui.dict.label"]);
    expect(of("Item", "category_ID")).toEqual([]);
  });

  it("takes UI.TextArrangement as the arrangement", () => {
    expect(of("Region", "name")).toEqual(["@ui.dict.label 'keyText'"]);
    expect(of("Item", "region_code")).toEqual([]);
  });

  it("labels the binding when the dictionary is labelled by another field", () => {
    // The key's own text labels Supplier, shown alone (TextOnly).
    expect(of("Supplier", "name")).toEqual(["@ui.dict.label 'text'"]);
    expect(of("Supplier", "shortName")).toEqual([]);
    // Another field: named with the default arrangement, which differs from the dictionary's.
    expect(of("Item", "supplier_ID")).toEqual(["@ui.valueHelp.label 'shortName' 'textKey'"]);
    // The dictionary's own label, as it shows it: nothing to add.
    expect(of("Item", "maker_ID")).toEqual([]);
  });

  it("keeps a text of the same row as @ui.valueLabel", () => {
    expect(of("Item", "unit")).toEqual(["@ui.valueLabel 'unitText'"]);
  });

  it("lists a text two navigations away in the trailer, and only that", () => {
    expect(plan.skipped).toEqual([
      {
        kind: "annotation",
        where: "demo.catalog.v1.Item/origin_ID",
        what: "text origin/region/name",
        why: "the text is read through more than one navigation; only the text of the code's own dictionary row is shown",
      },
    ]);
    expect(of("Item", "origin_ID")).toEqual([]);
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

    it("holds the labels as Atscript UI reads them", () => {
      expect(metadataOf(types, "Category", "name").get("ui.dict.label")).toBe(true);
      expect(metadataOf(types, "Region", "name").get("ui.dict.label")).toBe("keyText");
      expect(metadataOf(types, "Supplier", "name").get("ui.dict.label")).toBe("text");
      expect(metadataOf(types, "Item", "supplier_ID").get("ui.valueHelp.label")).toEqual({
        field: "shortName",
        arrangement: "textKey",
      });
      expect(metadataOf(types, "Item", "maker_ID").has("ui.valueHelp.label")).toBe(false);
    });
  });
});

describe("texts through a navigation, SAP Gateway style (v2 sap:text)", () => {
  const plan = planService(parseFixture("texts-v2-synthetic.xml").model, { service: "products" });
  const of = textsOf(plan);

  it("labels a dictionary a value list binds, with no referential constraint", () => {
    // `SupplierId sap:text="to_Supplier/SupplierName"`, TextOnly.
    expect(of("Supplier", "SupplierName")).toEqual(["@ui.dict.label 'text'"]);
    expect(of("Product", "SupplierId")).toEqual([]);
  });

  it("labels the binding when the dictionary is labelled by its key's text", () => {
    expect(of("Category", "CategoryName")).toEqual(["@ui.dict.label"]);
    expect(of("Category", "Description")).toEqual([]);
    expect(of("Product", "CategoryId")).toEqual(["@ui.valueHelp.label 'Description'"]);
  });

  it("keeps a text of the same row as @ui.valueLabel", () => {
    expect(of("Product", "UnitCode")).toEqual(["@ui.valueLabel 'UnitText'"]);
  });

  it("lists a text two navigations away, and that of a code bound to nothing, in the trailer", () => {
    expect(of("Plant", "PlantName")).toEqual([]);
    expect(of("Product", "Vendor")).toEqual([]);
    expect(plan.skipped.filter((s) => s.what.startsWith("text "))).toEqual([
      {
        kind: "annotation",
        where: "ZDEMO_PRODUCTS_SRV.Product/PlantId",
        what: "text to_Supplier/to_Plant/PlantName",
        why: "the text is read through more than one navigation; only the text of the code's own dictionary row is shown",
      },
      {
        kind: "annotation",
        where: "ZDEMO_PRODUCTS_SRV.Product/Vendor",
        what: "text to_Supplier/SupplierName",
        why: "the code has no foreign key or value help to read the text through",
      },
    ]);
  });

  it("compiles without diagnostics", async () => {
    const compiled = await compileAs({ "model.as": printAs(plan) });
    expect(compiled.diagnostics).toEqual([]);
    const types = await compiled.load("model.as");
    expect(metadataOf(types, "Product", "CategoryId").get("ui.valueHelp.label")).toEqual({
      field: "Description",
    });
  });
});

/** A code whose text is `path`. */
const code = (path: string) => ({ text: { path } });
const inOut = (local: string, listed: string) =>
  ({ kind: "InOut", localProperty: local, valueListProperty: listed }) as const;
/** The trailer's lines of texts, where and why. */
const textSkips = (plan: ServicePlan) =>
  plan.skipped.filter((s) => s.what.startsWith("text ")).map((s) => [s.where, s.why]);

describe("texts through a navigation: the cases around", () => {
  it("puts no @ui.valueHelp.label on a code that is a key of its type: it would reach every foreign key to it", async () => {
    const planWith = (partnerText: string) =>
      planService(
        service({
          version: "v4",
          entityTypes: [
            entity(
              "Partner",
              ["ID"],
              [prop("ID", "Int32", code(partnerText)), prop("fullName"), prop("name")],
            ),
            entity("Supplier", ["ID"], [prop("ID", "Int32", code("partner/name")), prop("name")], {
              navs: [
                nav("partner", "Partner", { dependent: "local", constraints: [["ID", "ID"]] }),
              ],
            }),
            entity("Item", ["ID"], [prop("ID", "Int32"), prop("supplier_ID", "Int32")], {
              navs: [
                nav("supplier", "Supplier", {
                  dependent: "local",
                  constraints: [["supplier_ID", "ID"]],
                }),
              ],
            }),
          ],
          sets: [
            entitySet("Partners", "Partner"),
            entitySet("Suppliers", "Supplier"),
            entitySet("Items", "Item"),
          ],
        }),
        { service: "svc" },
      );
    // The partner is labelled by another field: the text needs a label of the code's own.
    const plan = planWith("fullName");
    expect(textsOf(plan)("Supplier", "ID")).toEqual([]);
    expect(textSkips(plan)).toEqual([
      [
        q("Supplier/ID"),
        "the code is a key of its type, and @ui.valueHelp.label on it would reach every foreign key that references it",
      ],
    ]);
    const compiled = await compileAs({ "model.as": printAs(plan) });
    expect(compiled.diagnostics).toEqual([]);
    const types = await compiled.load("model.as");
    expect(metadataOf(types, "Item", "supplier_ID").has("ui.valueHelp.label")).toBe(false);

    // The partner's own label is the text: expressed, nothing on the code.
    const labelled = planWith("name");
    expect(textsOf(labelled)("Partner", "name")).toEqual(["@ui.dict.label"]);
    expect(textsOf(labelled)("Supplier", "ID")).toEqual([]);
    expect(textSkips(labelled)).toEqual([]);
  });

  it("labels the code, not the type, for a target in an OData inheritance", async () => {
    const plan = planService(
      service({
        entityTypes: [
          entity("Kind", ["ID"], [prop("ID", "Int32"), prop("name")]),
          entity("Special", [], [prop("level", "Int32")], { baseType: "Kind" }),
          entity(
            "Thing",
            ["ID"],
            [
              prop("ID", "Int32"),
              prop("special", "Int32", {
                ...code("toSpecial/name"),
                valueLists: [valueList("Specials", [inOut("special", "ID")])],
              }),
            ],
            { navs: [nav("toSpecial", "Special")] },
          ),
        ],
        sets: [
          entitySet("Kinds", "Kind"),
          entitySet("Specials", "Special"),
          entitySet("Things", "Thing"),
        ],
      }),
      { service: "svc" },
    );
    const of = textsOf(plan);
    expect(of("Thing", "special")).toEqual(["@ui.valueHelp.label 'name'"]);
    expect(of("Kind", "name")).toEqual([]);
    expect(textSkips(plan)).toEqual([]);
    expect((await compileAs({ "model.as": printAs(plan) })).diagnostics).toEqual([]);
  });

  it("takes the entity set a navigation leads to, for a type served by two", async () => {
    const plan = planService(
      service({
        version: "v4",
        entityTypes: [
          entity("Supplier", ["ID"], [prop("ID", "Int32"), prop("name"), prop("shortName")]),
          entity(
            "Item",
            ["ID"],
            [
              prop("ID", "Int32"),
              prop("supplier_ID", "Int32", code("supplier/shortName")),
              prop("vendor", "Int32", {
                ...code("vendorNav/name"),
                valueLists: [valueList("OldSuppliers", [inOut("vendor", "ID")])],
              }),
            ],
            {
              navs: [
                nav("supplier", "Supplier", {
                  dependent: "local",
                  constraints: [["supplier_ID", "ID"]],
                }),
                nav("vendorNav", "Supplier"),
              ],
            },
          ),
        ],
        sets: [
          entitySet("Suppliers", "Supplier"),
          entitySet("OldSuppliers", "Supplier"),
          entitySet(
            "Items",
            "Item",
            {},
            {
              navigationBindings: { supplier: "Suppliers", vendorNav: "Suppliers" },
            },
          ),
        ],
      }),
      { service: "svc" },
    );
    const of = textsOf(plan);
    // The type's label, which both sets' interfaces extend.
    expect(of("Supplier", "shortName")).toEqual(["@ui.dict.label"]);
    expect(of("Item", "supplier_ID")).toEqual([]);
    // A value help over the other set lists other rows.
    expect(of("Item", "vendor")).toEqual([]);
    expect(textSkips(plan)).toEqual([
      [
        q("Item/vendor"),
        "the code is bound to OldSuppliers, not to Suppliers, the entity set of vendorNav",
      ],
    ]);
    expect((await compileAs({ "model.as": printAs(plan) })).diagnostics).toEqual([]);
  });

  it("leaves the text of a code bound to a value-help service in the trailer", () => {
    const { model, documents } = valueHelpFixture();
    const merged: ServiceModel = mergeValueHelps(model, documents);
    const order = Object.values(merged.entityTypes).find((t) => t.localName === "OrderType")!;
    const ns = order.name.slice(0, -".OrderType".length);
    const customer = entity("CustomerType", ["Customer"], [prop("Customer"), prop("Name")], {
      namespace: ns,
    });
    merged.entityTypes[customer.name] = customer;
    merged.entitySets.Customers = entitySet("Customers", customer.name);
    const toCustomer: NavigationModel = {
      ...nav("_Customer", "CustomerType", {
        dependent: "local",
        constraints: [["CustomerId", "Customer"]],
      }),
      target: customer.name,
    };
    order.navigations._Customer = toCustomer;
    order.properties.CustomerId!.text = { path: "_Customer/Name" };

    const plan = planService(merged, { service: "orders" });
    expect(textsOf(plan)("OrderType", "CustomerId")).toEqual([]);
    expect(textSkips(plan)).toEqual([
      [
        order.name.replace("OrderType", "OrderType/CustomerId"),
        expect.stringMatching(
          /^the code is bound to \S+, not to \S+\.CustomerType, the target of _Customer$/,
        ),
      ],
    ]);
  });
});
