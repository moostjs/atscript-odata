import { describe, expect, it } from "vite-plus/test";

import type {
  EdmPrimitive,
  PropertyModel,
  ServiceModel,
  TextArrangement,
  ValueListParameter,
} from "../../edm/model";
import { parseMetadata } from "../../edm/parse";
import { mergeValueHelps } from "../../edm/value-help";
import { buildTypes } from "../../emit/build-types";
import { planService } from "../../emit/plan";
import { printAs } from "../../emit/print-as";
import { ORDERS_NS, parseFixture, valueHelpFixture } from "../edm/helpers";
import type {
  PlanAnnotation,
  PlanCondition,
  PlanInterface,
  PlanProp,
  ServicePlan,
} from "../../emit/types";
import {
  complex,
  complexRef,
  entity,
  entitySet,
  enumeration,
  enumRef,
  nav,
  prop,
  q,
  service,
  valueList,
  type ServiceParts,
} from "./builders";
import { showcase } from "./showcase";

const planOf = (parts: ServiceParts, entitySets?: string[]): ServicePlan =>
  planService(service(parts), { service: "svc", entitySets });

function iface(plan: ServicePlan, name: string): PlanInterface {
  const found = plan.interfaces.find((i) => i.name === name);
  if (!found)
    throw new Error(`no interface ${name} in ${plan.interfaces.map((i) => i.name).join(", ")}`);
  return found;
}

function member(plan: ServicePlan, type: string, name: string): PlanProp {
  const found = iface(plan, type).props.find((p) => p.name === name);
  if (!found) throw new Error(`no property ${type}.${name}`);
  return found;
}

/** A value-help filter as it reads in `.as` text, without the quotes of its literals. */
const conditions = (value: PlanCondition[]): string =>
  `\`${value
    .map((c) => `${c.field} = ${"host" in c ? `${c.host.type}.${c.host.field}` : String(c.value)}`)
    .join(" and ")}\``;

/** Annotations as `key` or `key(arg, arg)`, in order. */
const written = (annotations: PlanAnnotation[]): string[] =>
  annotations.map((a) =>
    a.args.length > 0
      ? `${a.key}(${a.args.map((arg) => (arg.type === "query" ? conditions(arg.value) : String(arg.value))).join(", ")})`
      : a.key,
  );

const skippedAt = (plan: ServicePlan, where: string) =>
  plan.skipped.filter((s) => s.where === where).map((s) => `${s.kind}: ${s.what}`);

const navSkips = (plan: ServicePlan) =>
  plan.skipped.filter((s) => s.kind === "navigation").map((s) => [s.where, s.why]);

const reasons = (plan: ServicePlan) => plan.skipped.map((s) => `${s.what}: ${s.why}`);

/** An `Out` parameter of a value list. */
const out = (valueListProperty = "Code", localProperty = "Cur") =>
  ({ kind: "Out", localProperty, valueListProperty }) as const;

/** An `InOut` and an `In` parameter of a value list. */
const inOut = (localProperty: string, valueListProperty: string) =>
  ({ kind: "InOut", localProperty, valueListProperty }) as const;
const inParam = (localProperty: string, valueListProperty: string) =>
  ({ kind: "In", localProperty, valueListProperty }) as const;

/** Entity set options binding navigations to entity sets. */
const bound = (navigationBindings: Record<string, string>) => ({ navigationBindings });

/** The type of a to-many navigation to the table `name`. */
const many = (name: string) => ({ kind: "array", of: { kind: "ref", name } });

/** Names of all declarations, in output order. */
const names = (plan: ServicePlan) => [...plan.aliases, ...plan.interfaces].map((d) => d.name);

const namesBySource = (plan: ServicePlan) =>
  Object.fromEntries(plan.interfaces.map((i) => [i.source.name, i.name]));

/** A one-entity service: `Thing` (key `Id`) served by `Things`. */
const things = (props: PropertyModel[], parts: ServiceParts = {}): ServiceParts => ({
  ...parts,
  entityTypes: [entity("Thing", ["Id"], [prop("Id"), ...props]), ...(parts.entityTypes ?? [])],
  sets: [entitySet("Things", "Thing"), ...(parts.sets ?? [])],
});

describe("planService: entity sets and keys", () => {
  it("plans one table interface per entity set, named after the entity type", () => {
    const plan = planOf({
      entityTypes: [
        entity("OrderType", ["Id"], [prop("Id"), prop("Note")], { label: "Order" }),
        entity("Detached", ["Id"], [prop("Id")]),
      ],
      sets: [entitySet("Orders", "OrderType")],
    });
    expect(plan.service).toBe("svc");
    expect(plan.version).toBe("v2");
    const order = iface(plan, "OrderType");
    expect(order.source).toEqual({ kind: "entityType", name: q("OrderType") });
    expect(written(order.annotations)).toEqual([
      "db.table(Orders)",
      "db.space(svc)",
      "meta.label(Order)",
    ]);
    expect(order.props.map((p) => [p.name, p.optional])).toEqual([
      ["Id", false],
      ["Note", true],
    ]);
    // An entity type without an entity set is a plain interface.
    expect(written(iface(plan, "Detached").annotations)).toEqual([]);
    expect(plan.skipped).toEqual([]);
  });

  it("carries argument names from the annotation specs", () => {
    const plan = planOf(things([prop("Price", "Decimal", { precision: 10, scale: 2 })]));
    expect(member(plan, "Thing", "Price").annotations).toEqual([
      {
        key: "db.column.precision",
        args: [
          { name: "precision", type: "number", value: 10 },
          { name: "scale", type: "number", value: 2 },
        ],
      },
    ]);
    expect(iface(plan, "Thing").annotations[0]).toEqual({
      key: "db.table",
      args: [{ name: "name", type: "string", value: "Things" }],
    });
  });

  it("marks every key property of a composite key and never makes one optional", () => {
    const plan = planOf({
      entityTypes: [
        entity(
          "Item",
          ["Order", "Pos"],
          [prop("Order", "String", { nullable: true }), prop("Pos", "Int32"), prop("Text")],
        ),
      ],
      sets: [entitySet("Items", "Item")],
    });
    const item = iface(plan, "Item");
    expect(item.props.map((p) => [p.name, p.optional, written(p.annotations)])).toEqual([
      ["Order", false, ["meta.id"]],
      ["Pos", false, ["meta.id"]],
      ["Text", true, []],
    ]);
  });

  it("is plain JSON", () => {
    const plan = planService(showcase(), { service: "sales" });
    expect(JSON.parse(JSON.stringify(plan))).toEqual(plan);
  });

  it("gives the same plan for the same model", () => {
    expect(planService(showcase(), { service: "sales" })).toEqual(
      planService(showcase(), { service: "sales" }),
    );
  });
});

describe("planService: Edm types", () => {
  const typeOf = (edm: EdmPrimitive, extra: Partial<PropertyModel> = {}, version?: "v2" | "v4") => {
    const plan = planOf({ ...things([prop("X", edm, extra)]), version });
    const x = iface(plan, "Thing").props.find((p) => p.name === "X");
    return x && [x.type.kind === "primitive" ? x.type.name : x.type, ...written(x.annotations)];
  };

  it.each<[EdmPrimitive, Partial<PropertyModel>, string[]]>([
    ["String", {}, ["string"]],
    ["String", { maxLength: 40 }, ["string", "expect.maxLength(40)"]],
    ["Boolean", {}, ["boolean"]],
    ["Byte", {}, ["number.int.uint8"]],
    ["SByte", {}, ["number.int.int8"]],
    ["Int16", {}, ["number.int.int16"]],
    ["Int32", {}, ["number.int.int32"]],
    ["Int64", {}, ["long"]],
    ["Decimal", {}, ["decimal"]],
    ["Decimal", { precision: 13, scale: 3 }, ["decimal", "db.column.precision(13, 3)"]],
    ["Decimal", { precision: 13 }, ["decimal", "db.column.precision(13, 0)"]],
    ["Decimal", { precision: 13, scale: "variable" }, ["decimal"]],
    ["Decimal", { precision: 34, scale: "floating" }, ["decimal"]],
    ["Double", {}, ["number.double"]],
    ["Single", {}, ["number.single"]],
    ["Guid", {}, ["string.uuid"]],
    ["DateTime", {}, ["number.timestamp"]],
    ["DateTime", { dateOnly: true }, ["string.date"]],
    ["DateTimeOffset", {}, ["string.isoDate"]],
    ["Binary", { maxLength: 100 }, ["string"]],
    // An email address (`Communication.IsEmailAddress`, v2 `sap:semantics="email"`) stays plain
    // text: a service sends `""` for an unfilled one, which `string.email` would refuse.
    ["String", { semantics: "email" }, ["string"]],
    ["String", { semantics: "email", maxLength: 241 }, ["string", "expect.maxLength(241)"]],
  ])("maps Edm.%s %j", (edm, extra, expected) => {
    expect(typeOf(edm, extra)).toEqual(expected);
  });

  it("adds a strict pattern to Date, times and durations", () => {
    const pattern = (edm: EdmPrimitive, extra: Partial<PropertyModel> = {}) => {
      const [type, annotation] = typeOf(edm, extra, "v4") as string[];
      const source = /^expect\.pattern\((.*), , Invalid/.exec(annotation)![1];
      return [type, new RegExp(source)] as const;
    };
    const [dateType, date] = pattern("Date");
    expect(dateType).toBe("string.date");
    expect(date.test("2024-02-29")).toBe(true);
    expect(date.test("29-02-2024")).toBe(false);

    for (const edm of ["Time", "TimeOfDay"] as const) {
      const [type, time] = pattern(edm);
      expect(type).toBe("string");
      expect(time.test("12:30:00")).toBe(true);
      expect(time.test("12:30")).toBe(false);
      expect(time.test("25:00:00")).toBe(false);
      expect(time.test("12:30:00.123")).toBe(false);
    }
    const [, precise] = pattern("TimeOfDay", { precision: 3 });
    expect(precise.test("12:30:00.123")).toBe(true);
    expect(precise.test("12:30:00")).toBe(true);
    expect(precise.test("12:30:00.1234")).toBe(false);

    const [durationType, duration] = pattern("Duration");
    expect(durationType).toBe("string");
    for (const ok of ["P1D", "PT12H30M", "-P2DT3.5S", "PT0S"])
      expect(duration.test(ok), ok).toBe(true);
    for (const bad of ["P", "PT", "P1Y", "1D", "P1DT"]) expect(duration.test(bad), bad).toBe(false);
  });

  it.each<EdmPrimitive>(["Stream", "Geography", "Geometry", "Untyped"])(
    "leaves out Edm.%s and reports it",
    (edm) => {
      const plan = planOf(things([prop("X", edm)]));
      expect(iface(plan, "Thing").props.map((p) => p.name)).toEqual(["Id"]);
      expect(plan.skipped).toEqual([
        {
          kind: "property",
          where: `${q("Thing")}/X`,
          what: "property",
          why: `Edm.${edm} has no Atscript type`,
        },
      ]);
    },
  );

  it("maps collections to arrays and reports item constraints it cannot write", () => {
    const plan = planOf(
      things([
        prop("Tags", "String", { collection: true, maxLength: 10, label: "Tags" }),
        prop("Days", "Date", { collection: true }),
        prop("Flags", "Boolean", { collection: true }),
      ]),
    );
    expect(member(plan, "Thing", "Tags")).toMatchObject({
      type: { kind: "array", of: { kind: "primitive", name: "string" } },
    });
    expect(written(member(plan, "Thing", "Tags").annotations)).toEqual(["meta.label(Tags)"]);
    expect(member(plan, "Thing", "Days").type).toEqual({
      kind: "array",
      of: { kind: "primitive", name: "string.date" },
    });
    expect(skippedAt(plan, `${q("Thing")}/Tags`)).toEqual(["annotation: maximum length"]);
    expect(skippedAt(plan, `${q("Thing")}/Days`)).toEqual(["annotation: date format"]);
    expect(skippedAt(plan, `${q("Thing")}/Flags`)).toEqual([]);
  });

  it("resolves a type definition to its underlying primitive, the property's facets winning", () => {
    const plan = planOf({
      ...things([
        prop("Code", { kind: "typeDefinition", name: q("ShortText") }),
        prop("Long", { kind: "typeDefinition", name: q("ShortText") }, { maxLength: 99 }),
        prop("Lost", { kind: "typeDefinition", name: q("Missing") }),
      ]),
      typeDefinitions: [
        {
          name: q("ShortText"),
          localName: "ShortText",
          underlyingType: "String",
          maxLength: 8,
          annotations: {},
        },
      ],
    });
    expect(written(member(plan, "Thing", "Code").annotations)).toEqual(["expect.maxLength(8)"]);
    expect(written(member(plan, "Thing", "Long").annotations)).toEqual(["expect.maxLength(99)"]);
    expect(skippedAt(plan, `${q("Thing")}/Lost`)).toEqual(["property: property"]);
  });
});

describe("planService: property facts", () => {
  it("labels a property with its label, or its heading when it has none", () => {
    const plan = planOf(
      things([
        prop("LabelOnly", "String", { label: "Sales Organization" }),
        prop("HeadingOnly", "String", { heading: "SOrg." }),
        prop("Both", "String", { label: "Sales Organization", heading: "SOrg." }),
        prop("Same", "String", { label: "Plant", heading: "Plant" }),
        prop("Described", "String", { quickInfo: "Where it is made", heading: "Plant" }),
        prop("Bare"),
      ]),
    );
    const of = (name: string) => written(member(plan, "Thing", name).annotations);
    expect(of("LabelOnly")).toEqual(["meta.label(Sales Organization)"]);
    // The heading stands in for the missing label, so it is not repeated as a heading.
    expect(of("HeadingOnly")).toEqual(["meta.label(SOrg.)"]);
    // The heading never replaces the label, and is not written beside it.
    expect(of("Both")).toEqual(["meta.label(Sales Organization)"]);
    expect(of("Same")).toEqual(["meta.label(Plant)"]);
    expect(of("Described")).toEqual(["meta.label(Plant)", "meta.description(Where it is made)"]);
    expect(of("Bare")).toEqual([]);
  });

  it("makes labels printable", () => {
    const plan = planOf(
      things([
        prop("A", "String", { label: "  two\nlines\t here " }),
        prop("B", "String", { label: `it's "quoted"` }),
        prop("C", "String", { label: "ends with \\" }),
        prop("D", "String", { label: "   " }),
      ]),
    );
    const of = (name: string) => written(member(plan, "Thing", name).annotations);
    expect(of("A")).toEqual(["meta.label(two lines here)"]);
    expect(of("B")).toEqual(["meta.label(it's 'quoted')"]);
    expect(of("C")).toEqual(["meta.label(ends with)"]);
    expect(of("D")).toEqual([]);
  });

  it("maps DefaultValue to @meta.default: a string as it is, any other value as JSON text", () => {
    const plan = planOf(
      things(
        [
          prop("Status", "String", { defaultValue: "NEW" }),
          prop("Roast", "Int32", { defaultValue: "3" }),
          prop("Big", "Int64", { defaultValue: "9007199254740993" }),
          prop("Price", "Decimal", { defaultValue: "12.50" }),
          prop("OnSale", "Boolean", { defaultValue: "true" }),
          prop("Since", "Date", { defaultValue: "2024-01-31" }),
          prop("Color", enumRef("Color"), { defaultValue: "Red" }),
          prop("Created", "DateTime", { defaultValue: "2024-01-31T00:00:00" }),
          prop("Tags", "String", { defaultValue: "a", collection: true }),
          prop("Place", complexRef("Place"), { defaultValue: "{}" }),
          prop("Odd", "String", { defaultValue: "a'b\"c" }),
        ],
        {
          enumTypes: [enumeration("Color", ["Red"])],
          complexTypes: [complex("Place", [prop("Code")])],
        },
      ),
    );
    const of = (name: string) => written(member(plan, "Thing", name).annotations);
    expect(of("Status")).toEqual(["meta.default(NEW)"]);
    expect(of("Roast")).toEqual(["meta.default(3)"]);
    expect(of("Big")).toEqual(["meta.default(9007199254740993)"]);
    expect(of("Price")).toEqual(["meta.default(12.50)"]);
    expect(of("OnSale")).toEqual(["meta.default(true)"]);
    expect(of("Since")[0]).toBe("meta.default(2024-01-31)");
    expect(of("Color")).toEqual(["meta.default(Red)"]);
    // A v2 DateTime's default is no epoch millisecond count; a collection or a complex value
    // takes none.
    for (const name of ["Created", "Tags", "Place"]) expect(of(name), name).toEqual([]);
    expect(of("Odd")).toEqual([]);
    expect(plan.skipped).toContainEqual({
      kind: "annotation",
      where: `${q("Thing")}/Odd`,
      what: "default value",
      why: "it cannot be written as an Atscript string literal",
    });
  });

  it("maps computed: read-only, and filled by the store when a create leaves it out", () => {
    const plan = planOf(things([prop("Computed", "String", { computed: true })]));
    expect(written(member(plan, "Thing", "Computed").annotations)).toEqual([
      "meta.readonly",
      "db.default.store",
    ]);
  });

  it("gives every computed scalar a store default, and a GUID with a computed default a uuid one", () => {
    const plan = planOf(
      things(
        [
          prop("Cuid", "Guid", { computedDefault: true }),
          prop("ComputedGuid", "Guid", { computed: true }),
          prop("PlainGuid", "Guid"),
          prop("ComputedNumber", "Int32", { computed: true }),
          prop("DefaultNumber", "Int32", { computedDefault: true }),
          prop("ComputedGuids", "Guid", { computed: true, collection: true }),
          prop("ComputedEnum", enumRef("Color"), { computed: true }),
          prop("ComputedPlace", complexRef("Place"), { computed: true }),
        ],
        {
          enumTypes: [enumeration("Color", ["Red"])],
          complexTypes: [complex("Place", [prop("Code", "String", { computed: true })])],
        },
      ),
    );
    const of = (name: string) => written(member(plan, "Thing", name).annotations);
    expect(of("Cuid")).toEqual(["db.default.uuid"]);
    expect(of("ComputedGuid")).toEqual(["meta.readonly", "db.default.store"]);
    expect(of("PlainGuid")).toEqual([]);
    expect(of("ComputedNumber")).toEqual(["meta.readonly", "db.default.store"]);
    expect(of("DefaultNumber")).toEqual([]);
    // atscript-db fills a scalar column only: not a collection, not a complex value as a whole.
    expect(of("ComputedGuids")).toEqual(["meta.readonly"]);
    expect(of("ComputedEnum")).toEqual(["meta.readonly", "db.default.store"]);
    expect(of("ComputedPlace")).toEqual(["meta.readonly"]);
    expect(written(member(plan, "Place", "Code").annotations)).toEqual([
      "meta.readonly",
      "db.default.store",
    ]);

    // CAP's `cuid` key, as the writes service of the integration tests declares `Notes`.
    const notes = planOf({
      entityTypes: [
        entity("Note", ["ID"], [prop("ID", "Guid", { computedDefault: true }), prop("title")]),
      ],
      sets: [entitySet("Notes", "Note")],
    });
    const id = member(notes, "Note", "ID");
    expect(written(id.annotations)).toEqual(["meta.id", "db.default.uuid"]);
    expect(id.optional).toBe(false);
  });

  it("maps upper case and hidden", () => {
    const plan = planOf(
      things([
        prop("Upper", "String", { upperCase: true }),
        prop("Hidden", "String", { hidden: true }),
        prop("NotText", "Int32", { upperCase: true }),
      ]),
    );
    const of = (name: string) => written(member(plan, "Thing", name).annotations);
    expect(of("Upper")).toEqual(["normalize.uppercase"]);
    expect(of("Hidden")).toEqual(["ui.table.exclude", "ui.form.hidden"]);
    // A case flag on a value that is no text says nothing about it: dropped, not listed.
    expect(of("NotText")).toEqual([]);
    expect(skippedAt(plan, `${q("Thing")}/NotText`)).toEqual([]);
  });

  it("links amounts to currencies and quantities to units", () => {
    const plan = planOf(
      things([
        prop("Amount", "Decimal", { unit: { kind: "currency", path: "Waers" } }),
        prop("Waers", "String", { maxLength: 5 }),
        prop("Declared", "String", { semantics: "currency-code" }),
        prop("Quantity", "Decimal", { unit: { kind: "unit", path: "Meins" } }),
        prop("Weight", "Double", { unit: { kind: "unit", path: "Meins" } }),
        prop("Meins", "String", { semantics: "unit-of-measure" }),
      ]),
    );
    expect(written(member(plan, "Thing", "Amount").annotations)).toEqual([
      "db.amount.currency.ref(Waers)",
    ]);
    // A currency code is a plain string: a service may return an empty or lower-case one.
    expect(member(plan, "Thing", "Waers").type).toEqual({ kind: "primitive", name: "string" });
    expect(member(plan, "Thing", "Declared").type).toEqual({ kind: "primitive", name: "string" });
    expect(written(member(plan, "Thing", "Quantity").annotations)).toEqual(["db.unit.ref(Meins)"]);
    expect(written(member(plan, "Thing", "Weight").annotations)).toEqual(["db.unit.ref(Meins)"]);
    expect(member(plan, "Thing", "Meins").type).toEqual({ kind: "primitive", name: "string" });
    expect(plan.skipped).toEqual([]);
  });

  it("reports unit and currency references atscript-db would refuse", () => {
    const plan = planOf({
      entityTypes: [
        entity("Base", ["Id"], [prop("Id"), prop("Waers")]),
        entity(
          "Thing",
          [],
          [
            prop("Float", "Double", { unit: { kind: "currency", path: "Cur" } }),
            prop("Cur"),
            prop("Flag", "Boolean", { unit: { kind: "unit", path: "Cur" } }),
            prop("Missing", "Decimal", { unit: { kind: "unit", path: "Nope" } }),
            prop("ByPath", "Decimal", { unit: { kind: "currency", path: "to_Header/Waers" } }),
            prop("Inherited", "Decimal", { unit: { kind: "currency", path: "Waers" } }),
            prop("NotText", "Decimal", { unit: { kind: "unit", path: "Count" } }),
            prop("Count", "Int32"),
          ],
          { baseType: "Base" },
        ),
      ],
      sets: [entitySet("Things", "Thing")],
    });
    for (const name of ["Float", "Flag", "Missing", "ByPath", "NotText"]) {
      expect(written(member(plan, "Thing", name).annotations), name).toEqual([]);
      expect(skippedAt(plan, `${q("Thing")}/${name}`), name).toHaveLength(1);
    }
    expect(plan.skipped[0].why).toBe("@db.amount.currency.ref needs a decimal property");
    // Amount on the derived type, currency on its base: the reference is found there.
    expect(written(member(plan, "Thing", "Inherited").annotations)).toEqual([
      "db.amount.currency.ref(Waers)",
    ]);
    expect(skippedAt(plan, `${q("Thing")}/Inherited`)).toEqual([]);
  });
});

describe("planService: the write lifecycle (create only, update only)", () => {
  const parts = (): ServiceParts =>
    things(
      [
        prop("Fixed", "String", { immutable: true }),
        prop("Later", "String", { updateOnly: true }),
        prop("Both", "String", { computed: true, immutable: true }),
        prop("Plain"),
        prop("Place", complexRef("Place"), { immutable: true }),
        prop("Tags", "String", { updateOnly: true, collection: true }),
      ],
      {
        complexTypes: [
          complex("Place", [
            prop("Floor", "Int32", { immutable: true }),
            prop("Room", "String", { updateOnly: true }),
          ]),
        ],
      },
    );

  it("marks a property set on create only @db.writable.create, one never set on create @db.writable.update", () => {
    const plan = planOf(parts());
    const of = (name: string) => written(member(plan, "Thing", name).annotations);
    expect(of("Fixed")).toEqual(["db.writable.create"]);
    expect(of("Later")).toEqual(["db.writable.update"]);
    expect(of("Plain")).toEqual([]);
    // A computed property is neither: no write sets it.
    expect(of("Both")).toEqual(["meta.readonly", "db.default.store"]);
    // A top-level complex value or collection is a top-level field of the table.
    expect(of("Place")).toEqual(["db.writable.create"]);
    expect(of("Tags")).toEqual(["db.writable.update"]);
    expect(printAs(plan)).toContain("@db.writable.create\n    Fixed?: string");
  });

  it("leaves a key without one: atscript-db refuses the flags on a key", () => {
    const plan = planOf({
      entityTypes: [
        entity("Thing", ["Id"], [prop("Id", "String", { immutable: true }), prop("Name")]),
      ],
      sets: [entitySet("Things", "Thing")],
    });
    expect(written(member(plan, "Thing", "Id").annotations)).toEqual(["meta.id"]);
    expect(plan.skipped).toEqual([]);
  });

  it('takes a key no create sets (a lone v2 sap:creatable="false") as a computed key: the service assigns it', () => {
    const keyed = (Id: PropertyModel) =>
      planOf({
        entityTypes: [entity("Thing", ["Id"], [Id, prop("Name")])],
        sets: [entitySet("Things", "Thing")],
      });
    const plan = keyed(prop("Id", "String", { updateOnly: true, maxLength: 10 }));
    const id = member(plan, "Thing", "Id");
    expect(written(id.annotations)).toEqual(["meta.id", "meta.readonly", "db.default.store"]);
    expect(id).toEqual(
      member(keyed(prop("Id", "String", { computed: true, maxLength: 10 })), "Thing", "Id"),
    );
    // The types built at runtime from the same plan carry it.
    const thing = buildTypes(plan).Thing!;
    const meta = (
      thing.type as { props: Map<string, { metadata: Map<string, unknown> }> }
    ).props.get("Id")!.metadata;
    expect(meta.get("db.default.store")).toBe(true);
    expect(meta.has("db.writable.update")).toBe(false);
  });

  it("lists a complex type's member: the flags apply to a top-level field of a table only", () => {
    const plan = planOf(parts());
    expect(written(member(plan, "Place", "Floor").annotations)).toEqual([]);
    expect(written(member(plan, "Place", "Room").annotations)).toEqual([]);
    expect(skippedAt(plan, `${q("Place")}/Floor`)).toEqual(["annotation: create only"]);
    expect(skippedAt(plan, `${q("Place")}/Room`)).toEqual(["annotation: update only"]);
  });

  it("marks a foreign key", () => {
    const plan = planOf({
      entityTypes: [
        entity("Thing", ["Id"], [prop("Id"), prop("Owner", "Int32", { immutable: true })], {
          navs: [nav("to_Owner", "Person", { dependent: "local", constraints: [["Owner", "Id"]] })],
        }),
        entity("Person", ["Id"], [prop("Id", "Int32")]),
      ],
      sets: [entitySet("Things", "Thing"), entitySet("People", "Person")],
    });
    expect(written(member(plan, "Thing", "Owner").annotations)).toEqual([
      "db.writable.create",
      "db.rel.FK",
    ]);
  });

  for (const version of ["v2", "v4"] as const) {
    it(`reads the flags from an ${version} document`, () => {
      const model = parseMetadata(lifecycleDocument(version));
      const plan = planService(model, { service: "svc" });
      const of = (name: string) => written(member(plan, "Item", name).annotations);
      expect(of("OrderType")).toEqual(["db.writable.create"]);
      if (version === "v2") {
        expect(of("ApprovedBy")).toEqual(["db.writable.update"]);
        // Both false is computed.
        expect(of("ChangedAt")).toEqual(["meta.readonly", "db.default.store"]);
      } else {
        // Core.Computed and Core.Immutable together: computed.
        expect(of("ChangedAt")).toEqual(["meta.readonly", "db.default.store"]);
      }
    });
  }
});

/** A document of `version` with a create-only, an update-only (v2) and a computed property. */
function lifecycleDocument(version: "v2" | "v4"): string {
  if (version === "v2") {
    return `<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"
        xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"
        xmlns:sap="http://www.sap.com/Protocols/SAPData">
      <edmx:DataServices m:DataServiceVersion="2.0">
        <Schema Namespace="NS" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
          <EntityType Name="Item">
            <Key><PropertyRef Name="Id"/></Key>
            <Property Name="Id" Type="Edm.String" Nullable="false" sap:updatable="false"/>
            <Property Name="OrderType" Type="Edm.String" sap:updatable="false"/>
            <Property Name="ApprovedBy" Type="Edm.String" sap:creatable="false"/>
            <Property Name="ChangedAt" Type="Edm.String" sap:creatable="false" sap:updatable="false"/>
          </EntityType>
          <EntityContainer Name="Container" m:IsDefaultEntityContainer="true">
            <EntitySet Name="Items" EntityType="NS.Item"/>
          </EntityContainer>
        </Schema>
      </edmx:DataServices>
    </edmx:Edmx>`;
  }
  return `<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
      <edmx:DataServices>
        <Schema Namespace="NS" xmlns="http://docs.oasis-open.org/odata/ns/edm">
          <EntityType Name="Item">
            <Key><PropertyRef Name="Id"/></Key>
            <Property Name="Id" Type="Edm.String" Nullable="false">
              <Annotation Term="Org.OData.Core.V1.Immutable"/>
            </Property>
            <Property Name="OrderType" Type="Edm.String">
              <Annotation Term="Org.OData.Core.V1.Immutable"/>
            </Property>
            <Property Name="ChangedAt" Type="Edm.String">
              <Annotation Term="Org.OData.Core.V1.Computed"/>
              <Annotation Term="Org.OData.Core.V1.Immutable"/>
            </Property>
          </EntityType>
          <EntityContainer Name="Container">
            <EntitySet Name="Items" EntityType="NS.Item"/>
          </EntityContainer>
        </Schema>
      </edmx:DataServices>
    </edmx:Edmx>`;
}

/** An SAP document of `version` whose item set requires `Quantity` on create, not `Price`. */
function requiringQuantity(version: "v2" | "v4"): string {
  const namespace = version === "v2" ? "ZDEMO_ITEMS_SRV" : "SAP__self";
  const container = version === "v2" ? "ZDEMO_ITEMS_SRV_Entities" : "Container";
  const body = `
    <EntityType Name="Item">
      <Key><PropertyRef Name="ItemId"/></Key>
      <Property Name="ItemId" Type="Edm.String" Nullable="false" MaxLength="10"/>
      <Property Name="Quantity" Type="Edm.Int32" Nullable="false"/>
      <Property Name="Price" Type="Edm.Decimal" Nullable="false" Precision="13" Scale="2"/>
    </EntityType>
    <EntityContainer Name="${container}">
      <EntitySet Name="ItemSet" EntityType="${namespace}.Item"/>
    </EntityContainer>
    <Annotations Target="${namespace}.${container}/ItemSet" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <Annotation Term="Capabilities.InsertRestrictions">
        <Record>
          <PropertyValue Property="RequiredProperties">
            <Collection><PropertyPath>Quantity</PropertyPath></Collection>
          </PropertyValue>
        </Record>
      </Annotation>
    </Annotations>`;
  return version === "v2"
    ? `<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"
          xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"
          xmlns:sap="http://www.sap.com/Protocols/SAPData">
        <edmx:DataServices m:DataServiceVersion="2.0">
          <Schema Namespace="ZDEMO_ITEMS_SRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">${body}</Schema>
        </edmx:DataServices>
      </edmx:Edmx>`
    : `<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
        <edmx:DataServices>
          <Schema Namespace="com.sap.gateway.srvd.zdemo_items.v0001" Alias="SAP__self"
              xmlns="http://docs.oasis-open.org/odata/ns/edm">${body}</Schema>
        </edmx:DataServices>
      </edmx:Edmx>`;
}

describe('planService: a number an SAP service declares Nullable="false"', () => {
  const nonNull = { nullable: false };
  /** An item of numbers and other values; `Order` is the foreign key of `to_Order`. */
  const items = (version: "v2" | "v4", vendor?: "sap"): ServiceParts => ({
    version,
    ...(vendor ? { vendor } : {}),
    entityTypes: [
      entity(
        "Item",
        ["Id"],
        [
          prop("Id", "Int32"),
          prop("Quantity", "Int32", nonNull),
          prop("Price", "Decimal", nonNull),
          prop("Big", "Int64", nonNull),
          prop("Level", "Byte", nonNull),
          prop("Offset", "SByte", nonNull),
          prop("Rate", "Double", nonNull),
          prop("Ratio", "Single", nonNull),
          prop("Counted", "Int16", { ...nonNull, updateOnly: true }),
          prop("Fixed", "Int16", { ...nonNull, immutable: true }),
          prop("Total", "Decimal", { ...nonNull, computed: true }),
          prop("Rating", "Int32", { ...nonNull, fieldControl: { static: "Mandatory" } }),
          prop("Discount", "Decimal"),
          prop("Posted", "Date", nonNull),
          prop("Created", "DateTime", nonNull),
          prop("Note", "String", nonNull),
          prop("Done", "Boolean", nonNull),
          prop("Place", complexRef("Place"), nonNull),
          prop("Scores", "Int32", { ...nonNull, collection: true }),
          prop("Order", "Int32", nonNull),
        ],
        {
          navs: [nav("to_Order", "Order", { dependent: "local", constraints: [["Order", "Id"]] })],
        },
      ),
      entity("Order", ["Id"], [prop("Id", "Int32")]),
    ],
    complexTypes: [complex("Place", [prop("Floor", "Int32", nonNull)])],
    sets: [entitySet("Items", "Item"), entitySet("Orders", "Order")],
  });
  const FILLED = [
    "Quantity",
    "Price",
    "Big",
    "Level",
    "Offset",
    "Rate",
    "Ratio",
    "Counted",
    "Fixed",
  ];
  const stored = (plan: ServicePlan, type: string, name: string) =>
    written(member(plan, type, name).annotations).filter((key) => key === "db.default.store");

  for (const version of ["v2", "v4"] as const) {
    it(`leaves every number type to the store on SAP ${version}, still required`, () => {
      const plan = planOf(items(version, "sap"));
      for (const name of FILLED) {
        const filled = member(plan, "Item", name);
        expect(stored(plan, "Item", name), name).toEqual(["db.default.store"]);
        // Writable as before: no read-only mark, and a read always carries it.
        expect(written(filled.annotations), name).not.toContain("meta.readonly");
        expect(filled.optional, name).toBe(false);
      }
      expect(written(member(plan, "Item", "Quantity").annotations)).toEqual(["db.default.store"]);
    });

    it(`leaves an update-only and a create-only number to the store on SAP ${version} too`, () => {
      const plan = planOf(items(version, "sap"));
      expect(written(member(plan, "Item", "Counted").annotations)).toEqual([
        "db.writable.update",
        "db.default.store",
      ]);
      expect(written(member(plan, "Item", "Fixed").annotations)).toEqual([
        "db.writable.create",
        "db.default.store",
      ]);
    });

    it(`leaves the rest to the caller on SAP ${version}: a key, a computed, a Mandatory, a nullable, a date, a text, a boolean, a complex member, a collection, a foreign key`, () => {
      const plan = planOf(items(version, "sap"));
      for (const name of ["Id", "Rating", "Discount", "Posted", "Created", "Note", "Done"]) {
        expect(stored(plan, "Item", name), name).toEqual([]);
      }
      for (const name of ["Place", "Scores", "Order"]) {
        expect(stored(plan, "Item", name), name).toEqual([]);
      }
      expect(stored(plan, "Place", "Floor")).toEqual([]);
      expect(written(member(plan, "Item", "Order").annotations)).toContain("db.rel.FK");
      // A computed number is the store's already, once.
      expect(written(member(plan, "Item", "Total").annotations)).toEqual([
        "meta.readonly",
        "db.default.store",
      ]);
    });

    it(`leaves the numbers of any other service (SAP CAP too) to the caller on ${version}, but the one no create sends`, () => {
      const plan = planOf(items(version));
      const filled = FILLED.filter((name) => stored(plan, "Item", name).length > 0);
      expect(filled).toEqual(["Counted"]);
    });

    it(`leaves to the caller on SAP ${version} a number an entity set of the type requires on create`, () => {
      const parts = items(version, "sap");
      parts.sets = [
        entitySet("Items", "Item"),
        entitySet("NewItems", "Item", { requiredOnInsert: ["Quantity", "Note"] }),
        entitySet("Orders", "Order"),
      ];
      const plan = planOf(parts);
      expect(stored(plan, "Item", "Quantity")).toEqual([]);
      expect(member(plan, "Item", "Quantity").optional).toBe(false);
      expect(stored(plan, "Item", "Price")).toEqual(["db.default.store"]);
    });
  }

  for (const version of ["v2", "v4"] as const) {
    it(`reads InsertRestrictions/RequiredProperties from an SAP ${version} document`, () => {
      const model = parseMetadata(requiringQuantity(version));
      expect(model.vendor).toBe("sap");
      const plan = planService(model, { service: "svc" });
      expect(stored(plan, "Item", "Quantity")).toEqual([]);
      expect(stored(plan, "Item", "Price")).toEqual(["db.default.store"]);
    });
  }

  it("reads the vendor from the document: a RAP service's amount, not Northwind's", () => {
    const planned = (file: string) => planService(parseFixture(file).model, { service: "svc" });
    const rap = planned("sap-v4.xml");
    expect(stored(rap, "order_itemsType", "OrderAmount")).toEqual(["db.default.store"]);
    expect(member(rap, "order_itemsType", "OrderAmount").optional).toBe(false);
    for (const file of ["northwind-v2.xml", "northwind-v4.xml"]) {
      expect(stored(planned(file), "Order_Detail", "UnitPrice"), file).toEqual([]);
    }
  });
});

describe("planService: version tokens", () => {
  const TOKEN = ["db.column.version", "db.column.version.token"];
  const propNames = (plan: ServicePlan, name: string) => iface(plan, name).props.map((p) => p.name);

  it("gives a set with optimistic concurrency a string token after its properties", () => {
    const plan = planOf({
      entityTypes: [
        entity("Order", ["Id"], [prop("Id"), prop("Note")], {
          navs: [nav("Items", "Item", { collection: true })],
        }),
        entity("Item", ["Id"], [prop("Id")]),
      ],
      sets: [
        entitySet("Orders", "Order", { optimisticConcurrency: [] }),
        entitySet("Items", "Item"),
      ],
    });
    const token = member(plan, "Order", "__etag");
    expect(token).toEqual({
      name: "__etag",
      // A version column is never optional; the validation does not demand it on an insert.
      optional: false,
      type: { kind: "primitive", name: "string" },
      annotations: TOKEN.map((key) => ({ key, args: [] })),
    });
    expect(propNames(plan, "Order").slice(0, 3)).toEqual(["Id", "Note", "__etag"]);
    expect(propNames(plan, "Item")).toEqual(["Id"]);
  });

  it("gives the token to each set of a shared type that declares concurrency", () => {
    const plan = planOf({
      entityTypes: [entity("Doc", ["Id"], [prop("Id")])],
      sets: [
        entitySet("Drafts", "Doc"),
        entitySet("Docs", "Doc", { optimisticConcurrency: ["Id"] }),
      ],
    });
    expect(propNames(plan, "Doc")).toEqual(["Id"]);
    expect(propNames(plan, "Drafts")).toEqual([]);
    expect(written(member(plan, "Docs", "__etag").annotations)).toEqual(TOKEN);
  });

  it("does not repeat the token a base type's table carries", () => {
    const plan = planOf({
      entityTypes: [
        entity("Person", ["Id"], [prop("Id")]),
        entity("Employee", [], [prop("Dept")], { baseType: "Person" }),
      ],
      sets: [
        entitySet("People", "Person", { optimisticConcurrency: [] }),
        entitySet("Employees", "Employee", { optimisticConcurrency: [] }),
      ],
    });
    expect(propNames(plan, "Person")).toEqual(["Id", "__etag"]);
    expect(propNames(plan, "Employee")).toEqual(["Dept"]);
  });

  it("skips the token, reported, when the entity type has a property of its name", () => {
    const plan = planOf({
      entityTypes: [entity("Odd", ["Id"], [prop("Id"), prop("__etag")])],
      sets: [entitySet("Odds", "Odd", { optimisticConcurrency: [] })],
    });
    expect(written(member(plan, "Odd", "__etag").annotations)).toEqual([]);
    expect(skippedAt(plan, "Odds")).toEqual(["property: version token __etag"]);
    expect(reasons(plan)).toContain(
      "version token __etag: the entity type has a property named __etag; writes to the set are last-write-wins",
    );
  });
});

describe("planService: enumerations, complex types, inheritance", () => {
  it("plans an enumeration as an alias of string literals with labels", () => {
    const plan = planOf({
      ...things([
        prop("Color", enumRef("Color")),
        prop("Colors", enumRef("Color"), { collection: true }),
      ]),
      enumTypes: [
        enumeration("Color", [
          { name: "Red", label: "Rot" },
          "Green",
          { name: "Blue", label: "Blau" },
        ]),
      ],
    });
    expect(plan.aliases).toEqual([
      {
        name: "Color",
        type: { kind: "union", literals: ["Red", "Green", "Blue"] },
        annotations: [
          {
            key: "ui.literalLabel",
            args: [
              { name: "value", type: "string", value: "Red" },
              { name: "label", type: "string", value: "Rot" },
            ],
          },
          {
            key: "ui.literalLabel",
            args: [
              { name: "value", type: "string", value: "Blue" },
              { name: "label", type: "string", value: "Blau" },
            ],
          },
        ],
        source: { kind: "enumType", name: q("Color") },
      },
    ]);
    expect(member(plan, "Thing", "Color").type).toEqual({ kind: "ref", name: "Color" });
    expect(member(plan, "Thing", "Colors").type).toEqual({
      kind: "array",
      of: { kind: "ref", name: "Color" },
    });
  });

  it("plans a flags or empty enumeration as string and reports it", () => {
    const plan = planOf({
      enumTypes: [
        enumeration("Access", ["Read", "Write"], { isFlags: true }),
        enumeration("Empty", []),
      ],
    });
    expect(plan.aliases.map((a) => [a.name, a.type])).toEqual([
      ["Access", { kind: "primitive", name: "string" }],
      ["Empty", { kind: "primitive", name: "string" }],
    ]);
    expect(plan.skipped.map((s) => [s.kind, s.where])).toEqual([
      ["type", q("Access")],
      ["type", q("Empty")],
    ]);
  });

  it("plans complex types as plain interfaces, nested by reference", () => {
    const plan = planOf({
      ...things([
        prop("Home", complexRef("Address"), { label: "Home address", nullable: false }),
        prop("Others", complexRef("Address"), { collection: true }),
        prop("Lost", complexRef("Nowhere")),
      ]),
      complexTypes: [
        complex(
          "Address",
          [prop("City", "String", { maxLength: 30 }), prop("Geo", complexRef("Point"))],
          {
            label: "Address",
          },
        ),
        complex("Point", [prop("Lat", "Double"), prop("Lon", "Double")]),
      ],
    });
    const address = iface(plan, "Address");
    expect(address.source).toEqual({ kind: "complexType", name: q("Address") });
    expect(written(address.annotations)).toEqual(["meta.label(Address)"]);
    expect(address.props.map((p) => [p.name, p.type])).toEqual([
      ["City", { kind: "primitive", name: "string" }],
      ["Geo", { kind: "ref", name: "Point" }],
    ]);
    expect(member(plan, "Thing", "Home")).toEqual({
      name: "Home",
      optional: false,
      type: { kind: "ref", name: "Address" },
      annotations: [
        { key: "meta.label", args: [{ name: "text", type: "string", value: "Home address" }] },
      ],
    });
    expect(member(plan, "Thing", "Others").type).toEqual({
      kind: "array",
      of: { kind: "ref", name: "Address" },
    });
    expect(skippedAt(plan, `${q("Thing")}/Lost`)).toEqual(["property: property"]);
    // Complex types come before the entities using them.
    expect(plan.interfaces.map((i) => i.name)).toEqual(["Address", "Point", "Thing"]);
  });

  it("expresses a base type with extends, without repeating inherited properties", () => {
    const plan = planOf({
      complexTypes: [
        complex("Shape", [prop("Name")]),
        complex("Circle", [prop("Radius", "Double")], { baseType: "Shape" }),
      ],
      entityTypes: [
        entity("Party", ["Id"], [prop("Id", "Guid"), prop("Name")], { abstract: true }),
        entity("Customer", [], [prop("Segment")], { baseType: "Party" }),
        entity("Orphan", ["Id"], [prop("Id")], { baseType: "Vanished" }),
      ],
      sets: [entitySet("Customers", "Customer")],
    });
    expect(iface(plan, "Circle").extends).toBe("Shape");
    expect(iface(plan, "Party").extends).toBeUndefined();
    const customer = iface(plan, "Customer");
    expect(customer.extends).toBe("Party");
    expect(customer.props.map((p) => p.name)).toEqual(["Segment"]);
    expect(written(customer.annotations)).toContain("db.table(Customers)");
    expect(iface(plan, "Orphan").extends).toBeUndefined();
    expect(skippedAt(plan, q("Orphan"))).toEqual([`type: base type ${q("Vanished")}`]);
  });

  const CIRCULAR = "the base type is not declared in this service (or the inheritance is circular)";

  it("leaves out a base type that is the type itself", () => {
    const plan = planOf({
      complexTypes: [complex("Loop", [prop("Name")], { baseType: "Loop" })],
      entityTypes: [entity("Self", ["Id"], [prop("Id")], { baseType: "Self" })],
      sets: [entitySet("Selves", "Self")],
    });
    for (const name of ["Loop", "Self"]) {
      expect(iface(plan, name).extends).toBeUndefined();
      expect(plan.skipped.filter((s) => s.where === q(name))).toEqual([
        { kind: "type", where: q(name), what: `base type ${q(name)}`, why: CIRCULAR },
      ]);
    }
    expect(printAs(plan)).not.toMatch(/interface (\w+) extends \1\b/);
    expect(() => buildTypes(plan)).not.toThrow();
  });

  it("breaks a cycle of two types at the type that closes it", () => {
    const plan = planOf({
      entityTypes: [
        entity("Hen", ["Id"], [prop("Id")], { baseType: "Egg" }),
        entity("Egg", [], [prop("Shell")], { baseType: "Hen" }),
      ],
      sets: [entitySet("Hens", "Hen")],
    });
    expect(iface(plan, "Hen").extends).toBe("Egg");
    expect(iface(plan, "Egg").extends).toBeUndefined();
    expect(plan.skipped.filter((s) => s.where === q("Egg"))).toEqual([
      { kind: "type", where: q("Egg"), what: `base type ${q("Hen")}`, why: CIRCULAR },
    ]);
    expect(skippedAt(plan, q("Hen"))).toEqual([]);
    expect(() => buildTypes(plan)).not.toThrow();
  });
});

describe("planService: navigations", () => {
  const header = (
    navs = [
      nav("to_Items", "Item", {
        collection: true,
        dependent: "target",
        constraints: [["Id", "Order"]],
      }),
    ],
  ) =>
    entity("Order", ["Id"], [prop("Id", "String", { maxLength: 10 }), prop("Customer")], { navs });
  const item = (
    navs = [nav("to_Order", "Order", { dependent: "local", constraints: [["Order", "Id"]] })],
  ) =>
    entity("Item", ["Order", "Pos"], [prop("Order", "String", { maxLength: 10 }), prop("Pos")], {
      navs,
    });
  const sets = [entitySet("Orders", "Order"), entitySet("Items", "Item")];

  it("plans a constrained to-one and to-many pair over one foreign key", () => {
    const plan = planOf({ entityTypes: [header(), item()], sets });
    expect(member(plan, "Item", "Order")).toEqual({
      name: "Order",
      optional: false,
      type: { kind: "ref", name: "Order", path: ["Id"] },
      annotations: [
        { key: "meta.id", args: [] },
        { key: "expect.maxLength", args: [{ name: "length", type: "number", value: 10 }] },
        { key: "db.rel.FK", args: [] },
      ],
    });
    expect(member(plan, "Item", "to_Order")).toEqual({
      name: "to_Order",
      optional: true,
      type: { kind: "ref", name: "Order" },
      annotations: [{ key: "db.rel.to", args: [] }],
    });
    expect(member(plan, "Order", "to_Items")).toEqual({
      name: "to_Items",
      optional: true,
      type: { kind: "array", of: { kind: "ref", name: "Item" } },
      annotations: [{ key: "db.rel.from", args: [] }],
    });
    expect(plan.skipped).toEqual([]);
  });

  it("plans the foreign key of a to-many navigation even when the target has no way back", () => {
    const plan = planOf({ entityTypes: [header(), item([])], sets });
    expect(written(member(plan, "Item", "Order").annotations)).toContain("db.rel.FK");
    expect(written(member(plan, "Order", "to_Items").annotations)).toEqual(["db.rel.from"]);
  });

  it("gives a composite foreign key one alias shared by its properties and navigations", () => {
    const plan = planOf({
      entityTypes: [
        entity("Item", ["Order", "Pos"], [prop("Order"), prop("Pos")], {
          navs: [
            nav("to_Lines", "Line", {
              collection: true,
              dependent: "target",
              constraints: [
                ["Pos", "ItemPos"],
                ["Order", "ItemOrder"],
              ],
            }),
          ],
        }),
        entity("Line", ["Id"], [prop("Id"), prop("ItemOrder"), prop("ItemPos")], {
          navs: [
            nav("to_Item", "Item", {
              dependent: "local",
              constraints: [
                ["ItemPos", "Pos"],
                ["ItemOrder", "Order"],
              ],
            }),
          ],
        }),
      ],
      sets: [entitySet("Items", "Item"), entitySet("Lines", "Line")],
    });
    expect(member(plan, "Line", "ItemOrder").type).toEqual({
      kind: "ref",
      name: "Item",
      path: ["Order"],
    });
    expect(member(plan, "Line", "ItemPos").type).toEqual({
      kind: "ref",
      name: "Item",
      path: ["Pos"],
    });
    expect(written(member(plan, "Line", "ItemOrder").annotations)).toEqual(["db.rel.FK(to_Item)"]);
    expect(written(member(plan, "Line", "ItemPos").annotations)).toEqual(["db.rel.FK(to_Item)"]);
    expect(written(member(plan, "Line", "to_Item").annotations)).toEqual(["db.rel.to(to_Item)"]);
    expect(written(member(plan, "Item", "to_Lines").annotations)).toEqual(["db.rel.from(to_Item)"]);
    expect(plan.skipped).toEqual([]);
  });

  it("aliases every foreign key when several point to the same table", () => {
    const plan = planOf({
      entityTypes: [
        entity("Partner", ["Id"], [prop("Id")], {
          navs: [
            nav("to_Sold", "Order", {
              collection: true,
              dependent: "target",
              constraints: [["Id", "SoldTo"]],
            }),
          ],
        }),
        entity("Order", ["Id"], [prop("Id"), prop("SoldTo"), prop("ShipTo"), prop("Parent")], {
          navs: [
            nav("to_SoldTo", "Partner", { dependent: "local", constraints: [["SoldTo", "Id"]] }),
            nav("to_ShipTo", "Partner", { dependent: "local", constraints: [["ShipTo", "Id"]] }),
            nav("to_Parent", "Order", { dependent: "local", constraints: [["Parent", "Id"]] }),
            nav("to_Children", "Order", {
              collection: true,
              dependent: "target",
              constraints: [["Id", "Parent"]],
            }),
          ],
        }),
      ],
      sets: [entitySet("Partners", "Partner"), entitySet("Orders", "Order")],
    });
    expect(written(member(plan, "Order", "SoldTo").annotations)).toEqual(["db.rel.FK(to_SoldTo)"]);
    expect(written(member(plan, "Order", "ShipTo").annotations)).toEqual(["db.rel.FK(to_ShipTo)"]);
    expect(written(member(plan, "Order", "to_SoldTo").annotations)).toEqual([
      "db.rel.to(to_SoldTo)",
    ]);
    expect(written(member(plan, "Partner", "to_Sold").annotations)).toEqual([
      "db.rel.from(to_SoldTo)",
    ]);
    // A self-reference is the only foreign key to its table: no alias.
    expect(member(plan, "Order", "Parent").type).toEqual({
      kind: "ref",
      name: "Order",
      path: ["Id"],
    });
    expect(written(member(plan, "Order", "Parent").annotations)).toEqual(["db.rel.FK"]);
    expect(written(member(plan, "Order", "to_Parent").annotations)).toEqual(["db.rel.to"]);
    expect(written(member(plan, "Order", "to_Children").annotations)).toEqual(["db.rel.from"]);
    expect(plan.skipped).toEqual([]);
  });

  it("plans a navigation without a referential constraint as a @db.rel.store relation", () => {
    const plan = planOf({
      entityTypes: [
        header([nav("to_Items", "Item", { collection: true, label: "Items" })]),
        item([nav("to_Order", "Order")]),
      ],
      sets,
    });
    expect(member(plan, "Order", "to_Items")).toEqual({
      name: "to_Items",
      optional: true,
      type: { kind: "array", of: { kind: "ref", name: "Item" } },
      annotations: [
        { key: "meta.label", args: [{ name: "text", type: "string", value: "Items" }] },
        { key: "db.rel.store", args: [] },
      ],
    });
    expect(member(plan, "Item", "to_Order")).toEqual({
      name: "to_Order",
      optional: true,
      type: { kind: "ref", name: "Order" },
      annotations: [{ key: "db.rel.store", args: [] }],
    });
    // No foreign key: the property stays a plain value.
    expect(member(plan, "Item", "Order").type).toEqual({ kind: "primitive", name: "string" });
    expect(plan.skipped).toEqual([]);
  });

  it.each<[string, Parameters<typeof nav>[2], string]>([
    [
      "a constraint on part of the key",
      { dependent: "local", constraints: [["Ref", "Order"]] },
      "must cover the whole primary key",
    ],
    [
      "a constraint on a non-key property",
      { dependent: "local", constraints: [["Ref", "Text"]] },
      "must cover the whole primary key",
    ],
    [
      "a to-one navigation with the foreign key on the target",
      { dependent: "target", constraints: [["Id", "Ref"]] },
      "singular @db.rel.from",
    ],
    [
      "a to-many navigation with the foreign key on this side",
      {
        collection: true,
        dependent: "local",
        constraints: [
          ["Ref", "Order"],
          ["Ref2", "Pos"],
        ],
      },
      "cannot have its foreign key on this side",
    ],
    [
      "a foreign key of another type than the key",
      {
        dependent: "local",
        constraints: [
          ["Num", "Order"],
          ["Ref2", "Pos"],
        ],
      },
      "have different types",
    ],
    [
      "a foreign key that is a collection",
      {
        dependent: "local",
        constraints: [
          ["Many", "Order"],
          ["Ref2", "Pos"],
        ],
      },
      "must both be single values",
    ],
    [
      "a foreign key property that does not exist",
      {
        dependent: "local",
        constraints: [
          ["Ghost", "Order"],
          ["Ref2", "Pos"],
        ],
      },
      'has no property "Ghost"',
    ],
    [
      "one property for two key properties",
      {
        dependent: "local",
        constraints: [
          ["Ref", "Order"],
          ["Ref", "Pos"],
        ],
      },
      "one property for several key properties",
    ],
  ])("plans %s as a @db.rel.store relation", (_title, navigation, why) => {
    const plan = planOf({
      entityTypes: [
        entity("Target", ["Order", "Pos"], [prop("Order"), prop("Pos"), prop("Text"), prop("Ref")]),
        entity(
          "Source",
          ["Id"],
          [
            prop("Id"),
            prop("Ref"),
            prop("Ref2"),
            prop("Num", "Int32"),
            prop("Many", "String", { collection: true }),
          ],
          { navs: [nav("to_Target", "Target", navigation)] },
        ),
      ],
      sets: [entitySet("Targets", "Target"), entitySet("Sources", "Source")],
    });
    // `why` is what keeps the constraint from being a foreign key atscript-db accepts.
    expect(why).not.toBe("");
    const target: PlanProp["type"] = { kind: "ref", name: "Target" };
    expect(member(plan, "Source", "to_Target")).toEqual({
      name: "to_Target",
      optional: true,
      type: navigation?.collection ? { kind: "array", of: target } : target,
      annotations: [{ key: "db.rel.store", args: [] }],
    });
    const others = iface(plan, "Source").props.filter((p) => p.name !== "to_Target");
    expect(others.every((p) => p.type.kind !== "ref")).toBe(true);
    expect(navSkips(plan)).toEqual([]);
  });

  it("lets a property be one foreign key only, the first navigation winning", () => {
    const plan = planOf({
      entityTypes: [
        entity("Order", ["Id"], [prop("Id")]),
        entity("Item", ["Order", "Pos"], [prop("Order"), prop("Pos")]),
        entity("Line", ["Order", "Pos", "Line"], [prop("Order"), prop("Pos"), prop("Line")], {
          navs: [
            nav("to_Item", "Item", {
              dependent: "local",
              constraints: [
                ["Order", "Order"],
                ["Pos", "Pos"],
              ],
            }),
            nav("to_Order", "Order", { dependent: "local", constraints: [["Order", "Id"]] }),
          ],
        }),
      ],
      sets: [entitySet("Orders", "Order"), entitySet("Items", "Item"), entitySet("Lines", "Line")],
    });
    expect(member(plan, "Line", "Order").type).toEqual({
      kind: "ref",
      name: "Item",
      path: ["Order"],
    });
    expect(iface(plan, "Line").props.map((p) => p.name)).toEqual([
      "Order",
      "Pos",
      "Line",
      "to_Item",
      "to_Order",
    ]);
    // The second navigation over the property is correlated by the service.
    expect(written(member(plan, "Line", "to_Item").annotations)).toEqual(["db.rel.to(to_Item)"]);
    expect(written(member(plan, "Line", "to_Order").annotations)).toEqual(["db.rel.store"]);
    expect(navSkips(plan)).toEqual([]);
  });

  it("plans one relation per foreign key and direction", () => {
    const plan = planOf({
      entityTypes: [
        header([
          nav("to_Items", "Item", {
            collection: true,
            dependent: "target",
            constraints: [["Id", "Order"]],
          }),
          nav("to_OpenItems", "Item", {
            collection: true,
            dependent: "target",
            constraints: [["Id", "Order"]],
          }),
        ]),
        item(),
      ],
      sets,
    });
    expect(iface(plan, "Order").props.map((p) => p.name)).toEqual([
      "Id",
      "Customer",
      "to_Items",
      "to_OpenItems",
    ]);
    expect(written(member(plan, "Order", "to_Items").annotations)).toEqual(["db.rel.from"]);
    expect(written(member(plan, "Order", "to_OpenItems").annotations)).toEqual(["db.rel.store"]);
    expect(navSkips(plan)).toEqual([]);
  });

  it("refuses foreign keys that would reference each other", () => {
    const plan = planOf({
      entityTypes: [
        entity("Order", ["Id"], [prop("Id")], {
          navs: [nav("to_Details", "Details", { dependent: "local", constraints: [["Id", "Id"]] })],
        }),
        entity("Details", ["Id"], [prop("Id")], {
          navs: [nav("to_Order", "Order", { dependent: "local", constraints: [["Id", "Id"]] })],
        }),
      ],
      sets: [entitySet("Orders", "Order"), entitySet("DetailsSet", "Details")],
    });
    expect(member(plan, "Order", "Id").type).toEqual({
      kind: "ref",
      name: "Details",
      path: ["Id"],
    });
    expect(member(plan, "Details", "Id").type).toEqual({ kind: "primitive", name: "string" });
    expect(written(member(plan, "Details", "to_Order").annotations)).toEqual(["db.rel.store"]);
    expect(navSkips(plan)).toEqual([]);
  });

  it("needs a table on both ends", () => {
    const plan = planOf({
      complexTypes: [
        {
          ...complex("Part", [prop("Ref")]),
          navigations: {
            to_Order: nav("to_Order", "Order", {
              dependent: "local",
              constraints: [["Ref", "Id"]],
            }),
          },
        },
      ],
      entityTypes: [
        header([
          nav("to_Loose", "Loose", { dependent: "local", constraints: [["Customer", "Id"]] }),
          nav("to_Gone", "Gone", { dependent: "local", constraints: [["Customer", "Id"]] }),
        ]),
        entity("Loose", ["Id"], [prop("Id"), prop("Order")], {
          navs: [nav("to_Order", "Order", { dependent: "local", constraints: [["Order", "Id"]] })],
        }),
      ],
      sets: [entitySet("Orders", "Order")],
    });
    expect(plan.interfaces.flatMap((i) => i.props).every((p) => p.type.kind === "primitive")).toBe(
      true,
    );
    expect(navSkips(plan)).toEqual([
      [`${q("Part")}/to_Order`, expect.stringContaining("a complex type is not a table")],
      [`${q("Order")}/to_Loose`, expect.stringContaining(`target ${q("Loose")} has no entity set`)],
      [`${q("Order")}/to_Gone`, `target type ${q("Gone")} is not declared in this service`],
      [`${q("Loose")}/to_Order`, expect.stringContaining(`${q("Loose")} has no entity set`)],
    ]);
  });

  it("plans the relations of types in an OData inheritance hierarchy without foreign keys", () => {
    const plan = planOf({
      entityTypes: [
        header(),
        item(),
        entity("RushOrder", [], [prop("Deadline", "DateTimeOffset")], { baseType: "Order" }),
      ],
      sets: [...sets, entitySet("RushOrders", "RushOrder")],
    });
    // No foreign key in a hierarchy: the navigations are correlated by the service.
    expect(member(plan, "Item", "Order").type).toEqual({ kind: "primitive", name: "string" });
    expect(written(member(plan, "Order", "to_Items").annotations)).toEqual(["db.rel.store"]);
    expect(written(member(plan, "Item", "to_Order").annotations)).toEqual(["db.rel.store"]);
    expect(member(plan, "Item", "to_Order").type).toEqual({ kind: "ref", name: "Order" });
    expect(navSkips(plan)).toEqual([]);
  });
});

describe("planService: navigations of the public fixtures", () => {
  const planned = (file: string) => planService(parseFixture(file).model, { service: "svc" });
  const relation = (plan: ServicePlan, table: string, name: string) => {
    const { type, annotations } = member(plan, table, name);
    return [
      type.kind === "array"
        ? `${(type.of as { name: string }).name}[]`
        : (type as { name: string }).name,
      written(annotations),
    ];
  };

  it("emits Northwind v4, which declares no referential constraint, as @db.rel.store", () => {
    const plan = planned("northwind-v4.xml");
    expect(relation(plan, "Customer", "Orders")).toEqual(["Order[]", ["db.rel.store"]]);
    expect(relation(plan, "Order", "Customer")).toEqual(["Customer", ["db.rel.store"]]);
    expect(relation(plan, "Order", "Order_Details")).toEqual(["Order_Detail[]", ["db.rel.store"]]);
    expect(relation(plan, "Employee", "Employees1")).toEqual(["Employee[]", ["db.rel.store"]]);
    // Without a foreign key the properties stay plain values.
    expect(member(plan, "Order", "CustomerID").type.kind).toBe("primitive");
    expect(navSkips(plan)).toEqual([]);
  });

  it("emits the TripPin navigations between entity sets as @db.rel.store, in its type hierarchy too", () => {
    const plan = planned("TripPinRESTierService.xml");
    expect(relation(plan, "Person", "Friends")).toEqual(["Person[]", ["db.rel.store"]]);
    expect(relation(plan, "Person", "BestFriend")).toEqual(["Person", ["db.rel.store"]]);
    // Trips are contained (no entity set); the derived types serve no entity set.
    expect(navSkips(plan).map(([where]) => where)).toEqual([
      "Trippin.Person/Trips",
      "Trippin.Trip/PlanItems",
      "Trippin.Flight/Airline",
      "Trippin.Flight/From",
      "Trippin.Flight/To",
      "Trippin.Employee/Peers",
      "Trippin.Manager/DirectReports",
    ]);
  });

  it("keeps the foreign keys Northwind v2 declares", () => {
    const plan = planned("northwind-v2.xml");
    expect(relation(plan, "Order", "Customer")).toEqual(["Customer", ["db.rel.to"]]);
    expect(relation(plan, "Customer", "Orders")).toEqual(["Order[]", ["db.rel.from"]]);
    expect(written(member(plan, "Order", "CustomerID").annotations)).toContain("db.rel.FK");
  });
});

describe("planService: value lists", () => {
  const currency = entity(
    "Currency",
    ["Code"],
    [
      prop("Code"),
      prop("Name"),
      prop("Country"),
      prop("Digits", "Int32"),
      prop("Active", "Boolean"),
    ],
  );
  const withList = (extra: Partial<PropertyModel>, type: EdmPrimitive = "String") =>
    planOf({
      entityTypes: [
        currency,
        entity("Pair", ["A", "B"], [prop("A"), prop("B")]),
        entity(
          "Thing",
          ["Id"],
          [
            prop("Id"),
            prop("Cur", type, extra),
            prop("Other"),
            prop("CurName"),
            prop("Country"),
            prop("Count", "Int32"),
            prop("Computed", "String", { computed: true }),
          ],
        ),
      ],
      sets: [
        entitySet("Currencies", "Currency"),
        entitySet("Pairs", "Pair"),
        entitySet("Things", "Thing"),
      ],
    });
  const vh = (plan: ServicePlan) => member(plan, "Thing", "Cur").annotations;

  it("binds the Out or InOut parameter of the property, on the set of this service", () => {
    const plan = withList({ valueLists: [valueList("Currencies", [out()])] });
    expect(vh(plan)).toEqual([
      {
        key: "ui.valueHelp",
        args: [
          { name: "target", type: "ref", value: "Currency" },
          { name: "field", type: "string", value: "Code" },
        ],
      },
    ]);
    expect(plan.skipped).toEqual([]);
  });

  it("makes every other parameter a condition, a fill or a column", () => {
    const plan = withList({
      valueLists: [
        valueList("Currencies", [
          inOut("Cur", "Code"),
          out("Name", "CurName"),
          inParam("Country", "Country"),
          { kind: "DisplayOnly", valueListProperty: "Digits" },
          { kind: "Constant", valueListProperty: "Active", constant: "true" },
          { kind: "Constant", valueListProperty: "Digits", constant: "2" },
        ]),
      ],
    });
    expect(written(vh(plan))).toEqual([
      "ui.valueHelp(Currency, Code, `Country = Thing.Country and Active = true and Digits = 2`)",
      "ui.valueHelp.fill(CurName, Name)",
      "ui.valueHelp.column(Code)",
      "ui.valueHelp.column(Name)",
      "ui.valueHelp.column(Country)",
      "ui.valueHelp.column(Digits)",
    ]);
    // Typed like the list property, as the compiler stores a literal.
    expect(vh(plan)[0]!.args[2]).toEqual({
      name: "filter",
      type: "query",
      value: [
        { field: "Country", host: { type: "Thing", field: "Country" } },
        { field: "Active", value: true },
        { field: "Digits", value: 2 },
      ],
    });
    expect(plan.skipped).toEqual([]);
  });

  it("reads and writes back an InOut parameter of another property, and lists no lone key column", () => {
    const plan = withList({
      valueLists: [valueList("Currencies", [inOut("Cur", "Code"), inOut("Country", "Country")])],
    });
    expect(written(vh(plan))).toEqual([
      "ui.valueHelp(Currency, Code, `Country = Thing.Country`)",
      "ui.valueHelp.fill(Country, Country)",
      "ui.valueHelp.column(Code)",
      "ui.valueHelp.column(Country)",
    ]);
    const alone = withList({ valueLists: [valueList("Currencies", [inOut("Cur", "Code")])] });
    expect(written(vh(alone))).toEqual(["ui.valueHelp(Currency, Code)"]);
  });

  it("shows fixed values as a dropdown", () => {
    const plan = withList({
      valueListFixed: true,
      valueLists: [valueList("Currencies", [inOut("Cur", "Code")])],
    });
    expect(written(vh(plan))).toEqual(["ui.valueHelp(Currency, Code)", "ui.type(select)"]);
    expect(plan.skipped).toEqual([]);
  });

  it("binds a member of a composite key when the parameters pin the rest of the key", () => {
    const pinnedByHost = withList({
      valueListFixed: true,
      valueLists: [valueList("Pairs", [inOut("Cur", "A"), inOut("Other", "B")])],
    });
    expect(written(vh(pinnedByHost))).toEqual([
      "ui.valueHelp(Pair, A, `B = Thing.Other`)",
      "ui.valueHelp.fill(Other, B)",
      "ui.valueHelp.column(A)",
      "ui.valueHelp.column(B)",
    ]);
    // A dropdown commits a value, not a row: the host pin does not make it unique there.
    expect(reasons(pinnedByHost)).toEqual([
      expect.stringMatching(/^value list as fixed values: a dropdown commits a value/),
    ]);
    const pinnedByConstant = withList({
      valueListFixed: true,
      valueLists: [
        valueList("Pairs", [
          inOut("Cur", "A"),
          { kind: "Constant", valueListProperty: "B", constant: "x" },
        ]),
      ],
    });
    expect(written(vh(pinnedByConstant))).toEqual([
      "ui.valueHelp(Pair, A, `B = x`)",
      "ui.type(select)",
    ]);
    // Read from the host but not written back, B may differ between the rows of one A: listed
    // as a column, it tells them apart in the picker (atscript-ui 0.1.191's VH6), not in a dropdown.
    const shown = withList({
      valueListFixed: true,
      valueLists: [valueList("Pairs", [inOut("Cur", "A"), inParam("Other", "B")])],
    });
    expect(written(vh(shown))).toEqual([
      "ui.valueHelp(Pair, A, `B = Thing.Other`)",
      "ui.valueHelp.column(A)",
      "ui.valueHelp.column(B)",
    ]);
    expect(reasons(shown)).toEqual([
      expect.stringMatching(/^value list as fixed values: a dropdown commits a value/),
    ]);
    const displayed = withList({
      valueLists: [
        valueList("Pairs", [inOut("Cur", "A"), { kind: "DisplayOnly", valueListProperty: "B" }]),
      ],
    });
    expect(written(vh(displayed))).toEqual([
      "ui.valueHelp(Pair, A)",
      "ui.valueHelp.column(A)",
      "ui.valueHelp.column(B)",
    ]);
  });

  it.each<[string, Partial<PropertyModel>["valueLists"], string]>([
    [
      "a nested local property",
      [valueList("Currencies", [out(), inParam("to_Header/Country", "Country")])],
      '"to_Header/Country" is not a property next to this one',
    ],
    [
      "an unknown local property",
      [valueList("Currencies", [out(), inParam("Nowhere", "Country")])],
      '"Nowhere" is not a single primitive property next to this one',
    ],
    [
      "a local property of another type",
      [valueList("Currencies", [out(), inParam("Count", "Country")])],
      '"Count" is a number, the list property a string',
    ],
    [
      "a list property that is not one",
      [valueList("Currencies", [out(), { kind: "DisplayOnly", valueListProperty: "Nope" }])],
      '"Nope" is not a primitive property of NS.Currency',
    ],
    [
      "a constant of the wrong type",
      [
        valueList("Currencies", [
          out(),
          { kind: "Constant", valueListProperty: "Digits", constant: "two" },
        ]),
      ],
      "the constant cannot be written as a number literal",
    ],
    [
      "a second parameter of the property itself",
      [valueList("Currencies", [out(), inParam("Cur", "Name")])],
      "it names the bound property itself",
    ],
  ])("binds the list and leaves out %s", (_title, valueLists, reason) => {
    const plan = withList({ valueLists });
    expect(written(vh(plan))[0]).toBe("ui.valueHelp(Currency, Code)");
    expect(reasons(plan)).toEqual([expect.stringContaining(reason)]);
    expect(plan.skipped[0]).toMatchObject({ kind: "valueList", where: `${q("Thing")}/Cur` });
  });

  it.each<[string, Partial<PropertyModel>, string]>([
    [
      "has no parameter returning the property",
      {
        valueLists: [
          valueList("Currencies", [
            inParam("Cur", "Code"),
            { kind: "DisplayOnly", valueListProperty: "Code" },
          ]),
        ],
      },
      "no Out or InOut parameter returns this property's value",
    ],
    [
      "fills another property only",
      { valueLists: [valueList("Currencies", [out("Code", "Other")])] },
      "no Out or InOut parameter returns this property's value",
    ],
    [
      "lives in another service",
      { valueLists: [valueList("Currencies", [out()], { collectionRoot: "../other/" })] },
      "another service (../other/)",
    ],
    [
      "names an entity set that is not generated",
      { valueLists: [valueList("Nowhere", [out()])] },
      'entity set "Nowhere" is not part of this service',
    ],
    [
      "names an unknown property",
      { valueLists: [valueList("Currencies", [out("Nope")])] },
      '"Nope" is not a primitive property',
    ],
    [
      "takes a non-key property",
      { valueLists: [valueList("Currencies", [out("Name")])] },
      '"Name" is not the only key',
    ],
    [
      "takes one property of a composite key",
      { valueLists: [valueList("Pairs", [out("A")])] },
      '"A" is not the only key',
    ],
    [
      "is on a collection",
      { collection: true, valueLists: [valueList("Currencies", [out()])] },
      "only a single primitive value can be bound",
    ],
  ])("does not bind a value list that %s", (_title, extra, reason) => {
    const plan = withList(extra);
    expect(vh(plan)).toEqual([]);
    expect(reasons(plan)).toEqual([expect.stringContaining(reason)]);
    expect(plan.skipped[0]).toMatchObject({ kind: "valueList", where: `${q("Thing")}/Cur` });
  });

  it("does not bind a value of another kind than the key it would take", () => {
    const plan = withList({ valueLists: [valueList("Currencies", [out()])] }, "Int32");
    expect(vh(plan)).toEqual([]);
    expect(reasons(plan)).toEqual([expect.stringContaining("is a string, this property a number")]);
  });

  it("binds the first value list only and reports the others and the external ones", () => {
    const plan = planOf({
      entityTypes: [
        currency,
        entity(
          "Thing",
          ["Id"],
          [
            prop("Id"),
            prop("Cur", "String", {
              valueLists: [
                valueList("Currencies", [out()]),
                valueList("Currencies", [out()], { qualifier: "Alt" }),
              ],
            }),
            prop("Referenced", "String", { valueListReferences: ["../vh/$metadata"] }),
            prop("External", "String", { valueListExternal: true }),
          ],
        ),
      ],
      sets: [entitySet("Currencies", "Currency"), entitySet("Things", "Thing")],
    });
    expect(written(vh(plan))).toEqual(["ui.valueHelp(Currency, Code)"]);
    expect(plan.skipped.map((s) => [s.where, s.what])).toEqual([
      [`${q("Thing")}/Cur`, 'value list "Alt"'],
      [`${q("Thing")}/Referenced`, "value list"],
      [`${q("Thing")}/External`, "value list"],
    ]);
  });

  it("names the complex type as the host of a value help inside it, never an inline structure", () => {
    const plan = planOf({
      complexTypes: [
        complex("Address", [
          prop("Country"),
          prop("Cur", "String", {
            valueLists: [
              valueList("Currencies", [inOut("Cur", "Code"), inParam("Country", "Country")]),
            ],
          }),
        ]),
      ],
      entityTypes: [
        currency,
        entity("Thing", ["Id"], [prop("Id"), prop("Home", complexRef("Address"))]),
      ],
      sets: [entitySet("Currencies", "Currency"), entitySet("Things", "Thing")],
    });
    expect(written(member(plan, "Address", "Cur").annotations)).toEqual([
      "ui.valueHelp(Currency, Code, `Country = Address.Country`)",
      "ui.valueHelp.column(Code)",
      "ui.valueHelp.column(Country)",
    ]);
    expect(member(plan, "Thing", "Home").type).toEqual({ kind: "ref", name: "Address" });
  });

  it("binds the mappings of a RAP value-help service like Common.ValueList once its sets are in the model", () => {
    // The document a `Common.ValueListReferences` URL points to: its mappings target the parent
    // service. Merged into one model (the generator does not fetch references), they bind.
    const model = parseFixture("rap-value-help-v4-synthetic.xml").model;
    const parent = "com.sap.gateway.srvd.zdemo_orders.v0001";
    const order = entity(
      "OrderType",
      ["OrderId"],
      [prop("OrderId"), prop("CustomerId"), prop("Country")],
    );
    for (const name of ["CustomerId", "Country"]) {
      order.properties[name]!.valueLists =
        model.detachedAnnotations![`${parent}.OrderType/${name}`]!.valueLists;
    }
    model.entityTypes[order.name] = order;
    model.entitySets.Orders = entitySet("Orders", "OrderType");
    const plan = planService(model, { service: "orders" });
    expect(written(member(plan, "OrderType", "CustomerId").annotations)).toEqual([
      "ui.valueHelp(CustomerVHType, CustomerId)",
      "ui.valueHelp.column(CustomerId)",
      "ui.valueHelp.column(CustomerName)",
    ]);
    expect(written(member(plan, "OrderType", "Country").annotations)).toEqual([
      "ui.valueHelp(CountryVHType, Country)",
    ]);
  });
});

/** The key of a value-help service of the RAP fixture. */
const vhKey = (service: string) => `../../../../srvd_f4/sap/${service}/0001`;

describe("planService: value lists of value-help services (Common.ValueListReferences)", () => {
  const { model, documents } = valueHelpFixture();
  const merged = mergeValueHelps(model, documents);
  const plan = planService(merged, { service: "orders" });
  const ui = (name: string, of = plan) =>
    written(member(of, "OrderType", name).annotations).filter((a) => a.startsWith("ui."));

  it("binds them like the value lists of the service, with every parameter rule", () => {
    expect(ui("CustomerId")).toEqual([
      "ui.valueHelp(ZDEMO_CUSTOMER_VHType, Customer)",
      "ui.valueHelp.fill(CustomerName, Name)",
      "ui.valueHelp.column(Customer)",
      "ui.valueHelp.column(Name)",
      "ui.valueHelp.column(City)",
      "ui.valueLabel(CustomerName)",
    ]);
    expect(ui("Region")).toEqual([
      "ui.valueHelp(ZDEMO_REGION_VHType, Region, `Country = OrderType.Country`)",
      "ui.valueHelp.fill(Country, Country)",
      "ui.valueHelp.column(Region)",
      "ui.valueHelp.column(Country)",
      "ui.valueHelp.column(RegionName)",
    ]);
    expect(ui("Status")).toEqual([
      "ui.valueHelp(ZDEMO_STATUS_VHType, Code)",
      "ui.valueHelp.column(Code)",
      "ui.valueHelp.column(Text)",
      "ui.type(select)",
    ]);
    expect(ui("Plant")).toEqual([
      "ui.valueHelp(ZDEMO_PLANT_VHType, Plant)",
      "ui.valueHelp.column(Plant)",
      "ui.valueHelp.column(PlantName)",
    ]);
    expect(ui("Carrier")).toEqual([]);
  });

  it("emits the sets the bindings target, one interface per set however many bind it", () => {
    expect(ui("Country")).toEqual([
      "ui.valueHelp(ZDEMO_COUNTRY_VHType, Country)",
      "ui.valueHelp.column(Country)",
      "ui.valueHelp.column(CountryName)",
    ]);
    expect(ui("ShipCountry")).toEqual(["ui.valueHelp(ZDEMO_COUNTRY_VHType, Country)"]);
    expect(plan.interfaces.map((i) => i.name)).toEqual([
      "OrderType",
      "ZDEMO_CUSTOMER_VHType",
      "ZDEMO_COUNTRY_VHType",
      "ZDEMO_REGION_VHType",
      "ZDEMO_STATUS_VHType",
      "ZDEMO_PLANT_VHType",
    ]);
    const country = iface(plan, "ZDEMO_COUNTRY_VHType");
    expect(written(country.annotations)).toEqual([
      "db.table(ZDEMO_COUNTRY_VH)",
      "db.space(orders)",
      `odata.valueHelpService(${vhKey("zdemo_country_vh")})`,
      "meta.label(Countries)",
    ]);
    expect(country.source).toEqual({
      kind: "entityType",
      name: "com.sap.gateway.srvd_f4.zdemo_country_vh.v0001.ZDEMO_COUNTRY_VHType",
      valueHelpService: vhKey("zdemo_country_vh"),
    });
    expect(country.props.map((p) => [p.name, written(p.annotations)])).toEqual([
      ["Country", ["meta.id", "meta.label(Country)", "expect.maxLength(3)"]],
      ["CountryName", ["meta.label(Name)", "expect.maxLength(40)"]],
    ]);
  });

  it("reports a reference it could not read and the references after the first", () => {
    expect(plan.skipped).toEqual([
      {
        kind: "valueList",
        where: `${ORDERS_NS}.OrderType/Region`,
        what: `value list reference ${valueHelpReferencesOf(model, "Region")[1]}`,
        why: "only the first value-help document of a property is read",
      },
      {
        kind: "valueList",
        where: `${ORDERS_NS}.OrderType/Carrier`,
        what: "value list",
        why: `the value-help document ${valueHelpReferencesOf(model, "Carrier")[0]} was not given`,
      },
    ]);
    // Without the documents: nothing bound, nothing of the value-help services emitted.
    const unread = planService(model, { service: "orders" });
    expect(unread.interfaces.map((i) => i.name)).toEqual(["OrderType"]);
    expect(reasons(unread)).toContain(
      `value list: its mapping is in the value-help document ${valueHelpReferencesOf(model, "Status")[0]}, which was not read`,
    );
  });

  it("emits no table of a value-help service that no value help binds", () => {
    const copy = structuredClone(merged);
    const region = copy.entityTypes[`${ORDERS_NS}.OrderType`]!.properties.Region!;
    region.valueLists[0]!.parameters = region.valueLists[0]!.parameters.filter(
      (p) => p.valueListProperty !== "Country",
    );
    const unbound = planService(copy, { service: "orders" });
    expect(ui("Region", unbound)).toEqual([]);
    expect(unbound.interfaces.map((i) => i.name)).not.toContain("ZDEMO_REGION_VHType");
    expect(reasons(unbound)).toContainEqual(
      expect.stringContaining('"Region" is not the only key'),
    );
  });

  it("follows the bindings of the selected entity sets into their value-help services", () => {
    const selected = planService(merged, { service: "orders", entitySets: ["Orders"] });
    expect(selected.interfaces.map((i) => i.name)).toEqual(plan.interfaces.map((i) => i.name));
  });

  it("binds no value list of a value-help service's own properties", () => {
    const copy = structuredClone(merged);
    const vh = copy.valueHelpServices![vhKey("zdemo_country_vh")]!.model;
    const type = Object.values(vh.entityTypes)[0]!;
    type.properties.CountryName!.valueLists = [valueList("ZDEMO_COUNTRY_VH", [])];
    const own = planService(copy, { service: "orders" });
    expect(written(member(own, "ZDEMO_COUNTRY_VHType", "CountryName").annotations)).toEqual([
      "meta.label(Name)",
      "expect.maxLength(40)",
    ]);
    expect(reasons(own)).toContainEqual(
      expect.stringMatching(/^value list: of a value-help service only/),
    );
  });
});

/** The `Common.ValueListReferences` of a property of the value-help fixture's order type. */
function valueHelpReferencesOf(model: ServiceModel, name: string): string[] {
  return model.entityTypes[`${ORDERS_NS}.OrderType`]!.properties[name]!.valueListReferences!;
}

describe("planService: texts of codes", () => {
  const withText = (cur: Partial<PropertyModel>, others: PropertyModel[] = [], fk = false) =>
    planOf({
      entityTypes: [
        entity("Currency", ["Code"], [prop("Code"), prop("Name")]),
        entity(
          "Thing",
          ["Id"],
          [
            prop("Id"),
            prop("Cur", "String", cur),
            prop("CurName"),
            prop("Count", "Int32"),
            ...others,
          ],
          fk
            ? {
                navs: [
                  nav("to_Currency", "Currency", {
                    dependent: "local",
                    constraints: [["Cur", "Code"]],
                  }),
                ],
              }
            : {},
        ),
      ],
      sets: [entitySet("Currencies", "Currency"), entitySet("Things", "Thing")],
    });
  const labels = (plan: ServicePlan) =>
    written(member(plan, "Thing", "Cur").annotations).filter((a) => a.startsWith("ui.valueLabel"));

  it.each<[TextArrangement | undefined, string]>([
    [undefined, "ui.valueLabel(CurName)"],
    ["TextFirst", "ui.valueLabel(CurName)"],
    ["TextLast", "ui.valueLabel(CurName, keyText)"],
    ["TextOnly", "ui.valueLabel(CurName, text)"],
  ])("shows a code with the text of a sibling, arranged as %s", (arrangement, expected) => {
    const plan = withText({
      text: arrangement ? { path: "CurName", arrangement } : { path: "CurName" },
    });
    expect(labels(plan)).toEqual([expected]);
    expect(plan.skipped).toEqual([]);
  });

  it("shows nothing for TextSeparate, and reports a text it cannot show", () => {
    expect(labels(withText({ text: { path: "CurName", arrangement: "TextSeparate" } }))).toEqual(
      [],
    );
    for (const [path, why] of [
      ["to_Currency/Name", "is not a text property next to this one"],
      ["Count", "is not a text property next to this one"],
      ["Cur", "is not a text property next to this one"],
    ]) {
      const plan = withText({ text: { path } });
      expect(labels(plan), path).toEqual([]);
      expect(reasons(plan), path).toEqual([`text ${path}: the text ${why}`]);
    }
  });

  it("labels a code with a value help only when a pick fills the text", () => {
    const list = (text: string) =>
      valueList("Currencies", [
        { kind: "InOut", localProperty: "Cur", valueListProperty: "Code" },
        { kind: "Out", localProperty: text, valueListProperty: "Name" },
      ]);
    const filled = withText({ text: { path: "CurName" }, valueLists: [list("CurName")] });
    expect(written(member(filled, "Thing", "Cur").annotations)).toEqual([
      "ui.valueHelp(Currency, Code)",
      "ui.valueHelp.fill(CurName, Name)",
      "ui.valueHelp.column(Code)",
      "ui.valueHelp.column(Name)",
      "ui.valueLabel(CurName)",
    ]);
    // The service computes the text: a pick fills it all the same (atscript-ui 0.1.191 writes a
    // read-only fill target), so the code shows it.
    const computed = withText({ text: { path: "Text" }, valueLists: [list("Text")] }, [
      prop("Text", "String", { computed: true }),
    ]);
    expect(written(member(computed, "Thing", "Cur").annotations)).toContain(
      "ui.valueHelp.fill(Text, Name)",
    );
    expect(labels(computed)).toEqual(["ui.valueLabel(Text)"]);
    expect(reasons(computed)).toEqual([]);
    // A list that does not return the text: no fill, so no label (it would go stale).
    const unfilled = withText({
      text: { path: "CurName" },
      valueLists: [valueList("Currencies", [inOut("Cur", "Code")])],
    });
    expect(labels(unfilled)).toEqual([]);
    expect(reasons(unfilled)).toEqual([
      expect.stringContaining("text CurName: a pick of the value help does not fill the text"),
    ]);
    // A foreign key is a value help of its own, which fills nothing.
    const foreignKey = withText({ text: { path: "CurName" } }, [], true);
    expect(written(member(foreignKey, "Thing", "Cur").annotations)).toContain("db.rel.FK");
    expect(labels(foreignKey)).toEqual([]);
    // A code the service computes is in no form: never picked, so its text never goes stale.
    for (const code of [
      withText({ text: { path: "CurName" }, computed: true }, [], true),
      withText({
        text: { path: "CurName" },
        computed: true,
        valueLists: [valueList("Currencies", [inOut("Cur", "Code")])],
      }),
    ]) {
      expect(labels(code)).toEqual(["ui.valueLabel(CurName)"]);
    }
    // A key no create sets (a lone v2 sap:creatable="false") is the service's too.
    const assigned = planOf({
      entityTypes: [
        entity("Currency", ["Code"], [prop("Code"), prop("Name")]),
        entity(
          "Thing",
          ["Cur"],
          [
            prop("Cur", "String", {
              text: { path: "CurName" },
              updateOnly: true,
              valueLists: [valueList("Currencies", [inOut("Cur", "Code")])],
            }),
            prop("CurName"),
          ],
        ),
      ],
      sets: [entitySet("Currencies", "Currency"), entitySet("Things", "Thing")],
    });
    expect(labels(assigned)).toEqual(["ui.valueLabel(CurName)"]);
  });

  it("lets a pick fill a computed text longer than the service declares, which validates", () => {
    const plan = planOf({
      entityTypes: [
        entity(
          "Country",
          ["Code"],
          [
            prop("Code", "String", { text: { path: "Name" } }),
            prop("Name", "String", { maxLength: 50 }),
          ],
        ),
        entity(
          "Address",
          ["Id"],
          [
            prop("Id"),
            prop("Country", "String", {
              maxLength: 3,
              text: { path: "CountryText" },
              valueLists: [
                valueList("Countries", [
                  inOut("Country", "Code"),
                  { kind: "DisplayOnly", valueListProperty: "Name" },
                ]),
              ],
            }),
            prop("CountryText", "String", { computed: true, maxLength: 15 }),
          ],
        ),
      ],
      sets: [entitySet("Countries", "Country"), entitySet("Addresses", "Address")],
    });
    expect(written(member(plan, "Address", "Country").annotations)).toContain(
      "ui.valueHelp.fill(CountryText, Name)",
    );
    // A server value: read-only and store-filled, typed, with no value constraint.
    expect(written(member(plan, "Address", "CountryText").annotations)).toEqual([
      "meta.readonly",
      "db.default.store",
    ]);
    expect(written(member(plan, "Address", "Country").annotations)).toContain(
      "expect.maxLength(3)",
    );
    const address = buildTypes(plan).Address!.validator();
    const picked = { Id: "1", Country: "BIH", CountryText: "Bosnia and Herzegovina" };
    expect(address.validate(picked, true)).toBe(true);
  });

  it("fills the code's text from the picked row's own text of its key, when the list names it", () => {
    const withKeyText = (parameters: ValueListParameter[], text = "CurName") =>
      planOf({
        entityTypes: [
          entity(
            "Currency",
            ["Code"],
            [prop("Code", "String", { text: { path: "Name" } }), prop("Name")],
          ),
          entity(
            "Thing",
            ["Id"],
            [
              prop("Id"),
              prop("Cur", "String", {
                text: { path: text },
                valueLists: [valueList("Currencies", parameters)],
              }),
              prop("CurName"),
              prop("Count", "Int32"),
            ],
          ),
        ],
        sets: [entitySet("Currencies", "Currency"), entitySet("Things", "Thing")],
      });
    const shown = withKeyText([
      inOut("Cur", "Code"),
      { kind: "DisplayOnly", valueListProperty: "Name" },
    ]);
    expect(written(member(shown, "Thing", "Cur").annotations)).toEqual([
      "ui.valueHelp(Currency, Code)",
      "ui.valueHelp.fill(CurName, Name)",
      "ui.valueHelp.column(Code)",
      "ui.valueHelp.column(Name)",
      "ui.valueLabel(CurName)",
    ]);
    expect(shown.skipped).toEqual([]);
    // Not named by the list, or a text of another type next to the code: no fill, so no label.
    const unnamed = withKeyText([inOut("Cur", "Code")]);
    expect(labels(unnamed)).toEqual([]);
    expect(written(member(unnamed, "Thing", "Cur").annotations)).not.toContainEqual(
      expect.stringMatching(/^ui\.valueHelp\.fill/),
    );
    const otherType = withKeyText(
      [inOut("Cur", "Code"), { kind: "DisplayOnly", valueListProperty: "Name" }],
      "Count",
    );
    expect(written(member(otherType, "Thing", "Cur").annotations)).not.toContainEqual(
      expect.stringMatching(/^ui\.valueHelp\.fill/),
    );
    // A list that returns the text itself keeps its own fill.
    const own = withKeyText([
      inOut("Cur", "Code"),
      { kind: "Out", localProperty: "CurName", valueListProperty: "Code" },
      { kind: "DisplayOnly", valueListProperty: "Name" },
    ]);
    expect(written(member(own, "Thing", "Cur").annotations)).toContain(
      "ui.valueHelp.fill(CurName, Code)",
    );
    expect(written(member(own, "Thing", "Cur").annotations)).not.toContain(
      "ui.valueHelp.fill(CurName, Name)",
    );
  });

  it("marks the text of a single key as the label a value-help picker lists", () => {
    const keyed = (key: string[], code: Partial<PropertyModel>, others: PropertyModel[] = []) =>
      planOf({
        entityTypes: [
          entity(
            "Product",
            key,
            [
              prop("ID", "Int32", code),
              prop("sku"),
              prop("name"),
              prop("Count", "Int32"),
              ...others,
            ],
            { label: "Product" },
          ),
        ],
        sets: [entitySet("Products", "Product")],
      });
    const dictLabels = (plan: ServicePlan) =>
      plan.interfaces
        .find((i) => i.name === "Product")!
        .props.filter((p) => written(p.annotations).includes("ui.dict.label"))
        .map((p) => p.name);

    // `name` is the text of the key, so the picker lists `name`, not the first string, `sku`.
    const plan = keyed(["ID"], { text: { path: "name" } });
    expect(dictLabels(plan)).toEqual(["name"]);
    expect(written(member(plan, "Product", "ID").annotations)).toContain("ui.valueLabel(name)");
    expect(plan.skipped).toEqual([]);
    // Also when the text is shown apart from the code: it is still the entity's name.
    expect(
      dictLabels(keyed(["ID"], { text: { path: "name", arrangement: "TextSeparate" } })),
    ).toEqual(["name"]);
    // None: no text, a text that is no string, a text of a property that is not the key, a key of
    // several properties.
    expect(dictLabels(keyed(["ID"], {}))).toEqual([]);
    expect(dictLabels(keyed(["ID"], { text: { path: "Count" } }))).toEqual([]);
    expect(
      dictLabels(keyed(["ID"], {}, [prop("Code", "String", { text: { path: "name" } })])),
    ).toEqual([]);
    expect(dictLabels(keyed(["ID", "sku"], { text: { path: "name" } }))).toEqual([]);
    // Codes bound to the type show as the key shows: its text's arrangement.
    const label = (arrangement: TextArrangement) =>
      written(
        member(keyed(["ID"], { text: { path: "name", arrangement } }), "Product", "name")
          .annotations,
      );
    expect(label("TextOnly")).toContain("ui.dict.label(text)");
    expect(label("TextLast")).toContain("ui.dict.label(keyText)");
    expect(label("TextFirst")).toContain("ui.dict.label");
    expect(label("TextSeparate")).toContain("ui.dict.label");
  });

  it("shows a code's text through its to-one navigation as its dictionary's label", () => {
    const planWith = (code: Partial<PropertyModel>, extra: { kindKeyText?: boolean } = {}) =>
      planOf({
        entityTypes: [
          entity(
            "Thing",
            ["ID"],
            [prop("ID", "Int32"), prop("kind_ID", "Int32", code), prop("other_ID", "Int32")],
            {
              navs: [
                nav("kind", "Kind", { dependent: "local", constraints: [["kind_ID", "ID"]] }),
                nav("other", "Other", { dependent: "local", constraints: [["other_ID", "ID"]] }),
                nav("tags", "Kind", { collection: true }),
              ],
            },
          ),
          entity(
            "Kind",
            ["ID"],
            [
              prop("ID", "Int32", extra.kindKeyText ? { text: { path: "code" } } : {}),
              prop("code"),
              prop("name"),
              prop("rank", "Int32"),
            ],
          ),
          entity("Other", ["ID"], [prop("ID", "Int32"), prop("name")]),
        ],
        sets: [
          entitySet(
            "Things",
            "Thing",
            {},
            { navigationBindings: { kind: "Kinds", tags: "Kinds" } },
          ),
          entitySet("Kinds", "Kind"),
          entitySet("Others", "Other"),
        ],
      });
    const kindName = (plan: ServicePlan) => written(member(plan, "Kind", "name").annotations);
    const code = (plan: ServicePlan) => written(member(plan, "Thing", "kind_ID").annotations);

    // The foreign key's dictionary has no label: its text field becomes it.
    const plan = planWith({ text: { path: "kind/name", arrangement: "TextOnly" } });
    expect(kindName(plan)).toEqual(["ui.dict.label(text)"]);
    expect(code(plan)).toEqual(["db.rel.FK"]);
    expect(skippedAt(plan, q("Thing/kind_ID"))).toEqual([]);
    // It has one already (the text of its key): the binding names its own.
    const labelled = planWith({ text: { path: "kind/name" } }, { kindKeyText: true });
    expect(kindName(labelled)).toEqual([]);
    expect(written(member(labelled, "Kind", "code").annotations)).toEqual(["ui.dict.label"]);
    expect(code(labelled)).toEqual(["db.rel.FK", "ui.valueHelp.label(name)"]);

    // Left out, and why: not to the code's dictionary, a to-many navigation, a field that is no
    // text, a code bound to nothing.
    const why = (text: string, extra: Partial<PropertyModel> = {}) =>
      planWith({ text: { path: text }, ...extra })
        .skipped.filter((s) => s.where === q("Thing/kind_ID"))
        .map((s) => s.why);
    expect(why("other/name")).toEqual([
      `the code is bound to ${q("Kind")}, not to ${q("Other")}, the target of other`,
    ]);
    expect(why("tags/name")).toEqual(["tags is a to-many navigation"]);
    expect(why("kind/rank")).toEqual([`"rank" is not a text property of ${q("Kind")}`]);
    expect(why("nothing/name")).toEqual(["the text is not a text property next to this one"]);
    const text = { path: "kind/name" };
    expect(
      planOf({
        entityTypes: [
          entity("Thing", ["ID"], [prop("ID", "Int32"), prop("kindCode", "Int32", { text })], {
            navs: [nav("kind", "Kind")],
          }),
          entity("Kind", ["ID"], [prop("ID", "Int32"), prop("name")]),
        ],
        sets: [entitySet("Things", "Thing"), entitySet("Kinds", "Kind")],
      }).skipped.map((s) => s.why),
    ).toEqual(["the code has no foreign key or value help to read the text through"]);
  });
});

describe("planService: an entity type served by several entity sets", () => {
  const model = (): ServiceParts => ({
    entityTypes: [
      entity("Person", ["Id"], [prop("Id"), prop("Name"), prop("Team"), prop("Boss")], {
        label: "Person",
        navs: [
          nav("to_Team", "Team", { dependent: "local", constraints: [["Team", "Id"]] }),
          nav("to_Boss", "Person", { dependent: "local", constraints: [["Boss", "Id"]] }),
          nav("reports", "Person", {
            collection: true,
            dependent: "target",
            constraints: [["Id", "Boss"]],
          }),
          nav("tasks", "Task", {
            collection: true,
            dependent: "target",
            constraints: [["Id", "Owner"]],
          }),
        ],
      }),
      entity("Team", ["Id"], [prop("Id"), prop("Lead")], {
        navs: [
          nav("members", "Person", {
            collection: true,
            dependent: "target",
            constraints: [["Id", "Team"]],
          }),
          nav("to_Lead", "Person", { dependent: "local", constraints: [["Lead", "Id"]] }),
        ],
      }),
      entity("Task", ["Id"], [prop("Id"), prop("Owner")], {
        navs: [nav("to_Owner", "Person", { dependent: "local", constraints: [["Owner", "Id"]] })],
      }),
    ],
    sets: [
      entitySet(
        "People",
        "Person",
        { nonSortable: ["Name"] },
        {
          label: "All people",
          ...bound({ to_Team: "Teams", to_Boss: "People", reports: "People", tasks: "Tasks" }),
        },
      ),
      entitySet(
        "Managers",
        "Person",
        { filterable: false },
        bound({ to_Team: "Teams", to_Boss: "People", reports: "People", tasks: "Tasks" }),
      ),
      entitySet("Teams", "Team", {}, bound({ members: "People" })),
      entitySet("Tasks", "Task", {}, bound({ to_Owner: "People" })),
    ],
  });
  const props = (plan: ServicePlan, name: string) =>
    iface(plan, name).props.map((p) => [
      p.name,
      p.type.kind === "ref" ? [p.type.name, ...(p.type.path ?? [])].join(".") : p.type,
      written(p.annotations),
    ]);

  it("plans the type once as a plain interface and one table interface per set", () => {
    const plan = planOf(model());
    expect(plan.interfaces.map((i) => [i.name, i.extends, i.source.kind])).toEqual([
      ["Person", undefined, "entityType"],
      ["People", "Person", "entitySet"],
      ["Managers", "Person", "entitySet"],
      ["Team", undefined, "entityType"],
      ["Task", undefined, "entityType"],
    ]);
    expect(written(iface(plan, "Person").annotations)).toEqual(["meta.label(Person)"]);
    expect(written(iface(plan, "People").annotations)).toEqual([
      "db.table(People)",
      "db.space(svc)",
      "meta.label(All people)",
    ]);
    expect(written(iface(plan, "Managers").annotations)).toEqual([
      "db.table(Managers)",
      "db.space(svc)",
      "meta.label(Person)",
    ]);
  });

  it("keeps the foreign keys in the plain interface and declares the navigations on each table", () => {
    const plan = planOf(model());
    expect(props(plan, "Person")).toEqual([
      ["Id", { kind: "primitive", name: "string" }, ["meta.id"]],
      ["Name", { kind: "primitive", name: "string" }, []],
      ["Team", "Team.Id", ["db.rel.FK"]],
      // A reference to its own type names the table the entity sets bind the navigation to.
      ["Boss", "People.Id", ["db.rel.FK"]],
    ]);
    expect(props(plan, "People")).toEqual([
      ["to_Team", "Team", ["db.rel.to"]],
      ["to_Boss", "People", ["db.rel.to"]],
      ["reports", { kind: "array", of: { kind: "ref", name: "People" } }, ["db.rel.from"]],
      ["tasks", { kind: "array", of: { kind: "ref", name: "Task" } }, ["db.rel.from"]],
    ]);
    // The to-many navigations over a foreign key belong to the one table the foreign keys
    // name; on the other table the service correlates the rows.
    expect(props(plan, "Managers")).toEqual([
      ["to_Team", "Team", ["db.rel.to"]],
      ["to_Boss", "People", ["db.rel.to"]],
      ["reports", { kind: "array", of: { kind: "ref", name: "People" } }, ["db.rel.store"]],
      ["tasks", { kind: "array", of: { kind: "ref", name: "Task" } }, ["db.rel.store"]],
    ]);
    expect(props(plan, "Team")).toEqual([
      ["Id", { kind: "primitive", name: "string" }, ["meta.id"]],
      ["Lead", { kind: "primitive", name: "string" }, []],
      ["members", { kind: "array", of: { kind: "ref", name: "People" } }, ["db.rel.from"]],
    ]);
    expect(props(plan, "Task")).toEqual([
      ["Id", { kind: "primitive", name: "string" }, ["meta.id"]],
      ["Owner", "People.Id", ["db.rel.FK"]],
      ["to_Owner", "People", ["db.rel.to"]],
    ]);
  });

  it("reports what the tables cannot carry", () => {
    const plan = planOf(model());
    expect(plan.skipped).toEqual([
      {
        kind: "navigation",
        where: `${q("Team")}/to_Lead`,
        what: "navigation",
        why: `target ${q("Person")} is served by several entity sets, and Teams binds the navigation to none of them`,
      },
    ]);
  });

  it("leaves a foreign key out when the tables sharing the property reference different tables", () => {
    const plan = planOf({
      entityTypes: [
        entity("Order", ["Id"], [prop("Id")], {
          navs: [
            nav("items", "Item", {
              collection: true,
              dependent: "target",
              constraints: [["Id", "Order"]],
            }),
          ],
        }),
        entity("Item", ["Order", "Pos"], [prop("Order"), prop("Pos")], {
          navs: [nav("to_Order", "Order", { dependent: "local", constraints: [["Order", "Id"]] })],
        }),
      ],
      sets: [
        entitySet("Orders", "Order", {}, bound({ items: "Items" })),
        entitySet("Archive", "Order", {}, bound({ items: "ArchivedItems" })),
        entitySet("Items", "Item", {}, bound({ to_Order: "Orders" })),
        entitySet("ArchivedItems", "Item", {}, bound({ to_Order: "Archive" })),
      ],
    });
    // Item.Order references Orders in one table and Archive in the other; one chain reference
    // in the shared interface cannot say both. Each table's navigations are correlated by the
    // service instead, to the table its entity set binds them to.
    const navigations = (name: string) =>
      iface(plan, name).props.map((p) => [p.name, p.type, written(p.annotations)]);
    expect(iface(plan, "Item").props.every((p) => p.type.kind === "primitive")).toBe(true);
    expect(navigations("Orders")).toEqual([["items", many("Items"), ["db.rel.store"]]]);
    expect(navigations("Archive")).toEqual([["items", many("ArchivedItems"), ["db.rel.store"]]]);
    expect(navigations("Items")).toEqual([
      ["to_Order", { kind: "ref", name: "Orders" }, ["db.rel.store"]],
    ]);
    expect(navigations("ArchivedItems")).toEqual([
      ["to_Order", { kind: "ref", name: "Archive" }, ["db.rel.store"]],
    ]);
    expect(plan.skipped).toEqual([]);
  });

  it("follows the tables into a selection of entity sets", () => {
    const plan = planOf(model(), ["Managers"]);
    // Managers → Person (base), Team (to_Team) → People (members, and the target of Boss).
    expect(names(plan)).toEqual(["Person", "People", "Managers", "Team", "Task"]);
    expect(planOf(model(), ["Tasks"]).interfaces.map((i) => i.name)).toEqual([
      "Person",
      "People",
      "Team",
      "Task",
    ]);
  });
});

describe("planService: names", () => {
  it("renames declarations that are reserved words and keeps property names", () => {
    const plan = planOf({
      complexTypes: [complex("string", [prop("number")]), complex("long", [prop("decimal")])],
      enumTypes: [enumeration("interface", ["type"])],
      entityTypes: [
        entity(
          "type",
          ["from"],
          [
            prop("from"),
            prop("as"),
            prop("export"),
            prop("a", complexRef("string")),
            prop("long", complexRef("long")),
          ],
        ),
        entity("db", ["id"], [prop("id")]),
        entity("Ünïcode_1", ["id"], [prop("id")]),
      ],
      sets: [entitySet("types", q("type"))],
    });
    expect(plan.aliases.map((a) => a.name)).toEqual(["interface_"]);
    expect(plan.interfaces.map((i) => i.name)).toEqual([
      "string_",
      "long_",
      "type_",
      "db_",
      "Ünïcode_1",
    ]);
    expect(iface(plan, "type_").props.map((p) => p.name)).toEqual([
      "from",
      "as",
      "export",
      "a",
      "long",
    ]);
    expect(member(plan, "type_", "long").type).toEqual({ kind: "ref", name: "long_" });
    expect(member(plan, "type_", "a").type).toEqual({ kind: "ref", name: "string_" });
    expect(written(iface(plan, "type_").annotations)).toContain("db.table(types)");
  });

  it("renames declarations that are JavaScript reserved words or clashing globals", () => {
    const plan = planOf({
      complexTypes: [complex("Object", [prop("return")])],
      enumTypes: [enumeration("Map", ["new"])],
      entityTypes: [
        entity("return", ["Function"], [prop("Function"), prop("o", complexRef("Object"))]),
        entity("Validator", ["id"], [prop("id")]),
      ],
      sets: [entitySet("Returns", q("return"))],
    });
    expect(plan.aliases.map((a) => a.name)).toEqual(["Map_"]);
    expect(plan.interfaces.map((i) => i.name)).toEqual(["Object_", "return_", "Validator_"]);
    expect(iface(plan, "return_").props.map((p) => p.name)).toEqual(["Function", "o"]);
    expect(member(plan, "return_", "o").type).toEqual({ kind: "ref", name: "Object_" });
  });

  it("qualifies local names used in several schemas, whatever their order", () => {
    const parts = (reversed: boolean): ServiceParts => {
      const types = [
        entity("Order", ["Id"], [prop("Id")], { namespace: "Sales.v1" }),
        entity("Order", ["Id"], [prop("Id")], { namespace: "Purchasing.v1" }),
        entity("v1_Order", ["Id"], [prop("Id")]),
        entity("Plain", ["Id"], [prop("Id")]),
      ];
      return {
        entityTypes: reversed ? types.toReversed() : types,
        complexTypes: [complex("Order", [prop("X")], { namespace: "Other" })],
        sets: [
          entitySet("SalesOrders", "Sales.v1.Order"),
          entitySet("PurchaseOrders", "Purchasing.v1.Order"),
        ],
      };
    };
    const expected = {
      "Other.Order": "Other_Order",
      "Sales.v1.Order": "Sales_v1_Order",
      "Purchasing.v1.Order": "Purchasing_v1_Order",
      [q("v1_Order")]: "v1_Order",
      [q("Plain")]: "Plain",
    };
    expect(namesBySource(planOf(parts(false)))).toEqual(expected);
    expect(namesBySource(planOf(parts(true)))).toEqual(expected);
  });

  it("names the table interfaces of a shared type after their sets, avoiding taken names", () => {
    const plan = planOf({
      entityTypes: [entity("Node", ["Id"], [prop("Id")]), entity("Roots", ["Id"], [prop("Id")])],
      sets: [
        entitySet("Roots", "Node"),
        entitySet("Leaves", "Node"),
        entitySet("RootsSet", "Node"),
      ],
    });
    expect(plan.interfaces.map((i) => [i.name, i.source.name])).toEqual([
      ["Node", q("Node")],
      ["RootsSet", "Roots"],
      ["Leaves", "Leaves"],
      ["RootsSetSet", "RootsSet"],
      ["Roots", q("Roots")],
    ]);
  });
});

describe("planService: limiting to entity sets", () => {
  const model = (): ServiceParts => ({
    enumTypes: [enumeration("Status", ["Open"]), enumeration("Unused", ["X"])],
    complexTypes: [complex("Address", [prop("City")]), complex("Spare", [prop("X")])],
    entityTypes: [
      entity("Party", ["Id"], [prop("Id"), prop("Home", complexRef("Address"))]),
      entity(
        "Customer",
        [],
        [
          prop("Cur", "String", {
            valueLists: [
              valueList("Currencies", [
                { kind: "Out", localProperty: "Cur", valueListProperty: "Code" },
              ]),
            ],
          }),
        ],
        { baseType: "Party" },
      ),
      entity("Currency", ["Code"], [prop("Code")]),
      entity(
        "Order",
        ["Id"],
        [prop("Id"), prop("Status", enumRef("Status")), prop("Geo", "Geography")],
        {
          navs: [
            nav("to_Items", "Item", {
              collection: true,
              dependent: "target",
              constraints: [["Id", "Order"]],
            }),
          ],
        },
      ),
      entity("Item", ["Order", "Pos"], [prop("Order"), prop("Pos"), prop("Product")], {
        navs: [
          nav("to_Product", "Product", { dependent: "local", constraints: [["Product", "Id"]] }),
          nav("to_Notes", "Note", { collection: true }),
        ],
      }),
      entity("Product", ["Id"], [prop("Id"), prop("Blob", "Stream")]),
      entity("Note", ["Id"], [prop("Id")]),
    ],
    sets: [
      entitySet("Customers", "Customer"),
      entitySet("Currencies", "Currency"),
      entitySet("Orders", "Order"),
      entitySet("Items", "Item"),
      entitySet("Products", "Product"),
      entitySet("Notes", "Note"),
    ],
    singletons: [
      { name: "Me", entityType: q("Customer"), navigationBindings: {}, annotations: {} },
    ],
  });

  it("plans everything without a limit", () => {
    const plan = planOf(model());
    expect(names(plan)).toEqual([
      "Status",
      "Unused",
      "Address",
      "Spare",
      "Party",
      "Customer",
      "Currency",
      "Order",
      "Item",
      "Product",
      "Note",
    ]);
    expect(plan.skipped.map((s) => s.where)).toEqual([
      `${q("Order")}/Geo`,
      `${q("Product")}/Blob`,
      "Me",
    ]);
  });

  it("keeps the selected sets and what their interfaces reference, transitively", () => {
    const orders = planOf(model(), ["Orders"]);
    // Order → Status (enum) and Item (to-many) → Product (foreign key and to-one), Note
    // (to-many, correlated by the service).
    expect(names(orders)).toEqual(["Status", "Order", "Item", "Product", "Note"]);
    expect(orders.skipped.map((s) => s.where)).toEqual([
      `${q("Order")}/Geo`,
      `${q("Product")}/Blob`,
    ]);

    const customers = planOf(model(), ["Customers"]);
    // Customer → Party (base) → Address (complex), and Currency (value help target).
    expect(names(customers)).toEqual(["Address", "Party", "Customer", "Currency"]);
    expect(customers.skipped).toEqual([]);

    expect(names(planOf(model(), ["Notes", "Currencies"]))).toEqual(["Currency", "Note"]);
    expect(names(planOf(model(), []))).toEqual([]);
  });

  it("plans a selected set the same way as in the full plan", () => {
    const full = planOf(model());
    const limited = planOf(model(), ["Items"]);
    for (const declaration of limited.interfaces) {
      expect(declaration).toEqual(iface(full, declaration.name));
    }
  });

  it("refuses an entity set the service does not have", () => {
    expect(() => planOf(model(), ["Orders", "Ordrs"])).toThrow(
      'Entity set "Ordrs" is not part of service "svc". Entity sets: Customers, Currencies, Orders, Items, Products, Notes',
    );
  });
});
