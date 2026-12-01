import { describe, expect, it } from "vite-plus/test";

import { defaultCapabilities, NS, parseFixture } from "./helpers";

const SHOP = "demo.shop.v1";
const TYPES = "demo.shop.types.v1";

describe("v4-features-synthetic.xml", () => {
  const { model, warnings } = parseFixture("v4-features-synthetic.xml");
  const order = model.entityTypes[`${SHOP}.Order`]!;
  const property = (name: string) => order.properties[name]!;
  const operations = (localName: string) =>
    model.operations.filter((item) => item.localName === localName);

  it("treats EDMX 4.01 as v4 and reads several schemas with aliases", () => {
    expect(model.version).toBe("v4");
    expect(model.edmxVersion).toBe("4.01");
    expect(model.schemas).toEqual([
      { namespace: TYPES, alias: "t" },
      { namespace: SHOP, alias: "self" },
    ]);
    expect(model.container).toBe(`${SHOP}.Shop`);
  });

  it("reads BaseType, Abstract, OpenType and HasStream", () => {
    expect(model.entityTypes[`${SHOP}.Document`]).toMatchObject({ abstract: true, key: ["id"] });
    expect(order).toMatchObject({ baseType: `${SHOP}.Document`, open: true, key: [] });
    expect(order).not.toHaveProperty("abstract");
    expect(model.entityTypes[`${SHOP}.Customer`]).toMatchObject({
      baseType: `${SHOP}.Document`,
      hasStream: true,
    });
    expect(model.complexTypes[`${TYPES}.Address`]).toMatchObject({ abstract: true, open: true });
    expect(model.complexTypes[`${TYPES}.PostalAddress`]!.baseType).toBe(`${TYPES}.Address`);
  });

  it("resolves type references across schemas, by alias or by namespace", () => {
    expect(property("sku").type).toEqual({ kind: "typeDefinition", name: `${TYPES}.Sku` });
    expect(property("permissions").type).toEqual({ kind: "enum", name: `${TYPES}.Permission` });
    expect(property("color").type).toEqual({ kind: "enum", name: `${TYPES}.Color` });
    expect(property("price").type).toEqual({ kind: "complex", name: `${TYPES}.Money` });
    expect(property("tags")).toMatchObject({
      type: { kind: "primitive", name: "String" },
      collection: true,
      nullable: false,
    });
    expect(property("payload").type).toEqual({ kind: "primitive", name: "Untyped" });
  });

  it("reads facets, including the non-numeric scales and SRID", () => {
    expect(property("number")).toMatchObject({ maxLength: 10, defaultValue: "NEW" });
    expect(property("quantity")).toMatchObject({ precision: 13, scale: "floating" });
    expect(property("total")).toMatchObject({ precision: 15, scale: 2 });
    expect(model.complexTypes[`${TYPES}.Money`]!.properties.amount!.scale).toBe("variable");
    expect(model.complexTypes[`${TYPES}.PostalAddress`]!.properties.position).toMatchObject({
      type: { kind: "primitive", name: "Geography" },
      srid: "4326",
    });
  });

  it("reads a type definition with facets and annotations from both places", () => {
    expect(model.typeDefinitions).toEqual({
      [`${TYPES}.Sku`]: {
        name: `${TYPES}.Sku`,
        localName: "Sku",
        underlyingType: "String",
        maxLength: 18,
        unicode: false,
        annotations: {
          [`@${NS.Core}.Description`]: "Stock keeping unit",
          [`@${NS.Common}.IsUpperCase`]: true,
        },
      },
    });
  });

  it("reads enum types: flags, underlying type, member labels, implicit values", () => {
    expect(model.enumTypes[`${TYPES}.Permission`]).toEqual({
      name: `${TYPES}.Permission`,
      localName: "Permission",
      underlyingType: "Int64",
      isFlags: true,
      members: [
        // Labelled by an Annotations block targeting Type/Member.
        { name: "Read", value: 1, label: "Read access" },
        // Labelled inline.
        { name: "Write", value: 2, label: "Write access" },
        { name: "Delete", value: 4 },
      ],
      annotations: { [`@${NS.Core}.Description`]: "Access rights" },
    });
    expect(model.enumTypes[`${TYPES}.Color`]).toMatchObject({
      underlyingType: "Int32",
      isFlags: false,
      members: [
        { name: "Red", value: 0 },
        { name: "Green", value: 1 },
      ],
    });
  });

  it("reads the dependent side of a referential constraint", () => {
    expect(order.navigations.customer).toEqual({
      name: "customer",
      target: `${SHOP}.Customer`,
      collection: false,
      nullable: false,
      partner: "orders",
      constraints: [{ property: "customer_id", referencedProperty: "id" }],
      dependent: "local",
      label: "Customer",
      annotations: {},
    });
  });

  it("derives the principal side of a constraint through Partner", () => {
    expect(model.entityTypes[`${SHOP}.Customer`]!.navigations.orders).toEqual({
      name: "orders",
      target: `${SHOP}.Order`,
      collection: true,
      nullable: false,
      partner: "customer",
      constraints: [{ property: "id", referencedProperty: "customer_id" }],
      dependent: "target",
      annotations: {},
    });
    expect(order.navigations.items).toMatchObject({
      target: `${SHOP}.OrderItem`,
      collection: true,
      containsTarget: true,
      constraints: [{ property: "id", referencedProperty: "order_id" }],
      dependent: "target",
    });
    expect(model.entityTypes[`${SHOP}.OrderItem`]!.navigations.order).toMatchObject({
      nullable: false,
      constraints: [{ property: "order_id", referencedProperty: "id" }],
      dependent: "local",
    });
  });

  it("reads entity sets, bindings with a qualified target, and the singleton", () => {
    expect(model.entitySets.Orders!.navigationBindings).toEqual({ customer: "Customers" });
    expect(model.entitySets.Customers).toEqual({
      name: "Customers",
      entityType: `${SHOP}.Customer`,
      navigationBindings: { orders: "Orders" },
      capabilities: defaultCapabilities("v4"),
      annotations: {},
    });
    expect(model.singletons.Me).toEqual({
      name: "Me",
      entityType: `${SHOP}.Customer`,
      navigationBindings: { orders: "Orders" },
      annotations: { [`@${NS.Core}.Description`]: "The signed-in customer" },
    });
  });

  it("folds Core.Computed and Core.Immutable written inline", () => {
    const document = model.entityTypes[`${SHOP}.Document`]!;
    expect(document.properties.createdAt).toMatchObject({ computed: true, annotations: {} });
    expect(property("number")).toMatchObject({ immutable: true, computed: false, annotations: {} });
  });

  it("folds Common.Text with a nested, or type-level, UI.TextArrangement", () => {
    expect(property("status").text).toEqual({ path: "statusText", arrangement: "TextOnly" });
    // No arrangement of its own: the type's default applies.
    expect(property("customer_id").text).toEqual({
      path: "customer/name",
      arrangement: "TextLast",
    });
    expect(order.annotations[`@${NS.UI}.TextArrangement`]).toBe("TextLast");
  });

  it("folds field control as a path or as an enum member", () => {
    expect(property("status").fieldControl).toEqual({ path: "statusFc" });
    expect(property("customer_id").fieldControl).toEqual({ static: "Mandatory" });
    expect(property("customer_id").annotations).toEqual({});
  });

  it("folds UI.Hidden when static and leaves a dynamic one in place", () => {
    expect(property("statusFc")).toMatchObject({ hidden: true, annotations: {} });
    expect(property("color")).not.toHaveProperty("hidden");
    expect(property("color").annotations).toEqual({
      [`@${NS.UI}.Hidden`]: { $Path: "statusFc" },
    });
  });

  it("folds unit and currency references and the aggregation role", () => {
    expect(property("total")).toMatchObject({
      unit: { kind: "currency", path: "currency" },
      aggregationRole: "measure",
      annotations: {},
    });
    expect(property("quantity").unit).toEqual({ kind: "unit", path: "uom" });
    expect(property("color").aggregationRole).toBe("dimension");
    // The referenced properties hold a currency code and a unit, though nothing says so on them.
    expect(property("currency").semantics).toBe("currency-code");
    expect(property("uom").semantics).toBe("unit-of-measure");
    // An annotation targeting a property of a complex type.
    expect(model.complexTypes[`${TYPES}.Money`]!.properties.amount!.unit).toEqual({
      kind: "currency",
      path: "currency",
    });
  });

  it("reads a value list and keeps the annotation when it says more than the model", () => {
    const status = property("status");
    expect(status.valueListFixed).toBe(true);
    expect(status.valueLists).toEqual([
      {
        collectionPath: "Customers",
        collectionRoot: "../lookup/",
        // Not stated: Common.ValueList defaults to searchable.
        searchSupported: true,
        parameters: [{ kind: "Out", localProperty: "status", valueListProperty: "name" }],
      },
    ]);
    expect(status.annotations).toEqual({
      [`@${NS.Common}.ValueList`]: {
        CollectionPath: "Customers",
        CollectionRoot: "../lookup/",
        Parameters: [
          {
            "@type": `${NS.Common}.ValueListParameterOut`,
            LocalDataProperty: { $PropertyPath: "status" },
            ValueListProperty: "name",
          },
        ],
        PresentationVariantQualifier: "Sorted",
      },
    });
  });

  it("folds entity type label, plural and semantic key", () => {
    expect(order).toMatchObject({ label: "Order", labelPlural: "Orders", semanticKey: ["number"] });
    // HeaderInfo held nothing but the two names, so it is gone; the qualified LineItem stays.
    expect(order.annotations).toEqual({
      [`@${NS.UI}.TextArrangement`]: "TextLast",
      [`@${NS.UI}.LineItem#Simple`]: [
        { "@type": `${NS.UI}.DataField`, Value: { $Path: "number" } },
      ],
    });
  });

  it("applies the Qualifier of an Annotations element unless an annotation has its own", () => {
    expect(model.entityTypes[`${SHOP}.Customer`]!.annotations).toEqual({
      [`@${NS.UI}.Identification#Mobile`]: [],
      [`@${NS.UI}.Identification#Desk`]: [],
    });
  });

  it("folds capabilities from the set, inline and targeted, and from the entity type", () => {
    const orders = model.entitySets.Orders!;
    expect(orders.capabilities).toEqual({
      insertable: false,
      updatable: true,
      // Capabilities.DeleteRestrictions targets the entity type.
      deletable: false,
      searchable: false,
      searchDeclared: true,
      countable: false,
      // Inline on the EntitySet element.
      topSupported: false,
      skipSupported: false,
      addressable: true,
      filterable: true,
      sortable: true,
      requiresFilter: true,
      nonFilterable: ["tags"],
      nonSortable: ["tags"],
      requiredInFilter: ["status"],
      filterRestrictions: { status: "single-value", createdAt: "interval" },
      nonExpandable: ["items"],
      applySupported: true,
      optimisticConcurrency: ["createdAt"],
      draft: "root",
    });
    // What the model does not fully represent stays.
    expect(orders.annotations).toEqual({
      [`@${NS.Capabilities}.SearchRestrictions`]: {
        Searchable: false,
        // Flag enum members, type prefix dropped.
        UnsupportedExpressions: "phrase group",
      },
      [`@${NS.Common}.DraftRoot`]: { ActivationAction: "demo.shop.v1.activate" },
    });
    expect(order.annotations).not.toHaveProperty(`@${NS.Capabilities}.DeleteRestrictions`);
  });

  it("keeps container annotations on the model", () => {
    expect(model.annotations).toEqual({ [`@${NS.Capabilities}.BatchSupported`]: true });
  });

  it("reads bound overloads and annotates each by its signature", () => {
    const [one, many] = operations("cancel");
    expect(one).toEqual({
      name: `${SHOP}.cancel`,
      localName: "cancel",
      kind: "action",
      httpMethod: "POST",
      bound: true,
      binding: { type: { kind: "entity", name: `${SHOP}.Order` }, collection: false },
      parameters: [
        {
          name: "reason",
          type: { kind: "primitive", name: "String" },
          collection: false,
          nullable: true,
          maxLength: 80,
          label: "Reason",
          annotations: {},
        },
      ],
      returnType: {
        type: { kind: "entity", name: `${SHOP}.Order` },
        collection: false,
        nullable: true,
      },
      entitySetPath: "_it",
      label: "Cancel order",
      annotations: {},
    });
    expect(many).toMatchObject({
      bound: true,
      binding: { type: { kind: "entity", name: `${SHOP}.Order` }, collection: true },
      parameters: [],
      label: "Cancel orders",
    });
  });

  it("reads function overloads, imports and their annotations", () => {
    const [byCount, byRegion] = operations("topCustomers");
    expect(byCount).toMatchObject({
      kind: "function",
      httpMethod: "GET",
      bound: false,
      composable: true,
      importName: "TopCustomers",
      returnEntitySet: "Customers",
      returnType: { type: { kind: "entity", name: `${SHOP}.Customer` }, collection: true },
      // A target without a signature means every overload.
      label: "Top customers",
    });
    expect(byRegion!.parameters.map((item) => item.name)).toEqual(["count", "region"]);
    expect(byRegion).not.toHaveProperty("composable");
    expect(byRegion!.label).toBe("Top customers");
    // Container/Import targets both; the full signature targets one.
    expect(byCount!.annotations).toEqual({
      [`@${NS.Core}.LongDescription`]: "Best customers by revenue",
    });
    expect(byRegion!.annotations).toEqual({
      [`@${NS.Core}.LongDescription`]: "Best customers by revenue",
      [`@${NS.Core}.Description`]: "Top customers of a region",
    });

    const [reset] = operations("reset");
    expect(reset).toMatchObject({ kind: "action", bound: false, importName: "Reset" });
    // Inline annotation of the ActionImport.
    expect(reset!.annotations).toEqual({ [`@${NS.Core}.Description`]: "Resets the demo data" });

    expect(operations("total")[0]!.returnType).toEqual({
      type: { kind: "primitive", name: "Decimal" },
      collection: false,
      nullable: false,
      precision: 15,
      scale: 2,
    });
  });

  it("keeps annotations of elements the model has no map for, under their target path", () => {
    expect(model.detachedAnnotations).toEqual({
      [`${TYPES}.Permission/Write`]: {
        valueLists: [],
        annotations: { [`@${NS.Core}.Description`]: "May change orders" },
      },
      [`${SHOP}.total(${SHOP}.Order)/$ReturnType`]: {
        valueLists: [],
        annotations: { [`@${NS.Measures}.ISOCurrency`]: { $Path: "currency" } },
      },
      [`${SHOP}.Order/shipTo/city`]: {
        valueLists: [],
        annotations: { [`@${NS.Common}.Label`]: "Ship-to city" },
      },
    });
    // Only the path into a complex property is unexpected.
    expect(warnings).toEqual([
      {
        code: "unresolved-annotation-target",
        message: `Annotation target "${SHOP}.Order/shipTo/city" names no element of this document`,
      },
    ]);
  });
});
