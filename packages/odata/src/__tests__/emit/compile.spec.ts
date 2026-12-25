import {
  createDataFromAnnotatedType,
  type TAtscriptAnnotatedType,
} from "@atscript/typescript/utils";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { annotationsMetadata } from "../../emit/annotations";
import { planService } from "../../emit/plan";
import { PLAN_PRIMITIVES } from "../../emit/primitives";
import { printAs } from "../../emit/print-as";
import type { PlanAnnotation, PlanType } from "../../emit/types";
import { complex, complexRef, entity, entitySet, nav, prop, q, service } from "./builders";
import { compileAs, removeTempDirs, type Compiled, type Loaded } from "./compile";
import { showcase } from "./showcase";

type Annotated = TAtscriptAnnotatedType & {
  type: {
    kind: string;
    designType?: string;
    tags: Set<string>;
    props?: Map<string, Annotated>;
    of?: Annotated;
    items?: Annotated[];
    value?: unknown;
  };
};

/** Type references are stored as functions returning the type: replaced by the type's id. */
function plain(value: unknown): unknown {
  if (typeof value === "function") return (value as () => { id: string })().id;
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  }
  return value;
}

function metadataOf(type: TAtscriptAnnotatedType): Record<string, unknown> {
  const metadata = type.metadata as unknown as Map<string, unknown>;
  return Object.fromEntries([...metadata.keys()].map((key) => [key, plain(metadata.get(key))]));
}

function planned(annotations: PlanAnnotation[]): Record<string, unknown> {
  return Object.fromEntries(annotationsMetadata(annotations));
}

function primitiveOf(type: PlanType) {
  return type.kind === "primitive" ? PLAN_PRIMITIVES[type.name] : undefined;
}

describe("the generated .as compiled by Atscript", () => {
  const plan = planService(showcase(), { service: "sales" });
  const text = printAs(plan);
  let compiled: Compiled;
  let types: Loaded;

  const prop = (type: string, name: string): Annotated => {
    const found = (types[type] as Annotated).type.props?.get(name);
    if (!found) throw new Error(`${type}.${name} is not in the compiled module`);
    return found;
  };

  beforeAll(async () => {
    compiled = await compileAs({ "model.as": text });
    types = await compiled.load("model.as");
  });
  afterAll(removeTempDirs);

  it("has no diagnostics with unknownAnnotation: 'error'", () => {
    expect(compiled.diagnostics).toEqual([]);
  });

  it("exports every planned declaration", () => {
    const names = [...plan.aliases, ...plan.interfaces].map((d) => d.name);
    expect(names.length).toBeGreaterThan(15);
    for (const name of names) expect(types[name]?.id, name).toBe(name);
  });

  it("stores the planned type-level annotations, and nothing else", () => {
    for (const declaration of [...plan.aliases, ...plan.interfaces]) {
      expect(metadataOf(types[declaration.name]), declaration.name).toEqual(
        planned(declaration.annotations),
      );
    }
  });

  it("gives each interface exactly the planned properties, optional as planned", () => {
    const byName = new Map(plan.interfaces.map((i) => [i.name, i]));
    for (const iface of plan.interfaces) {
      const expected = new Map<string, boolean>();
      for (let i: typeof iface | undefined = iface; i; i = byName.get(i.extends ?? "")) {
        for (const p of i.props) expected.set(p.name, p.optional);
      }
      const props = (types[iface.name] as Annotated).type.props!;
      expect([...props.keys()].toSorted(), iface.name).toEqual([...expected.keys()].toSorted());
      for (const [name, optional] of expected) {
        expect(props.get(name)!.optional ?? false, `${iface.name}.${name}`).toBe(optional);
      }
    }
  });

  it("stores the planned property annotations", () => {
    let checked = 0;
    for (const iface of plan.interfaces) {
      for (const p of iface.props) {
        const actual = metadataOf(prop(iface.name, p.name));
        const primitive = primitiveOf(p.type);
        if (primitive) {
          // A primitive property holds what was planned plus what its primitive implies: all of it.
          expect(actual, `${iface.name}.${p.name}`).toEqual(
            planned([...p.annotations, ...primitive.annotations]),
          );
        } else {
          // A reference also takes over annotations of what it refers to.
          expect(actual, `${iface.name}.${p.name}`).toMatchObject(planned(p.annotations));
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(60);
  });

  it("gives a new entity the service's defaults, as Atscript reads @meta.default", () => {
    const data = createDataFromAnnotatedType(types.AllTypes, { mode: "default" }) as Record<
      string,
      unknown
    >;
    expect(data.String).toBe("new");
    // JSON text no number holds exactly: the long keeps its text.
    expect(data.Int64).toBe("9007199254740993");
  });

  it("agrees with the primitives table on design types and tags", () => {
    const seen = new Set<string>();
    for (const iface of plan.interfaces) {
      for (const p of iface.props) {
        const item = p.type.kind === "array" ? p.type.of : p.type;
        const primitive = primitiveOf(item);
        if (!primitive || item.kind !== "primitive") continue;
        const compiledProp = prop(iface.name, p.name);
        const def = p.type.kind === "array" ? compiledProp.type.of! : compiledProp;
        expect(def.type.designType, `${iface.name}.${p.name}`).toBe(primitive.designType);
        expect([...def.type.tags], `${iface.name}.${p.name}`).toEqual(primitive.tags);
        seen.add(item.name);
      }
    }
    expect([...seen].toSorted()).toEqual(Object.keys(PLAN_PRIMITIVES).toSorted());
  });

  it("marks single and composite keys with meta.id", () => {
    const keyOf = (type: string) =>
      [...(types[type] as Annotated).type.props!]
        .filter(([, p]) => p.metadata.has("meta.id" as never))
        .map(([name]) => name);
    expect(keyOf("Customer")).toEqual(["Customer"]);
    expect(keyOf("ScheduleLine")).toEqual(["SalesOrder", "Item", "Line"]);
    expect(keyOf("Invoice")).toEqual(["Id"]);
    expect(keyOf("Friends")).toEqual(["Id"]);
  });

  it("turns foreign keys into chain references", () => {
    const soldTo = prop("SalesOrder", "SoldTo");
    expect(soldTo.ref?.type()).toBe(types.Customer);
    expect(soldTo.ref?.field).toBe("Customer");
    expect(soldTo.type.designType).toBe("string");
    expect(metadataOf(soldTo)["db.rel.FK"]).toBe("to_Customer");
    // The key of the referenced property does not travel with the reference.
    expect(metadataOf(soldTo)["meta.id"]).toBeUndefined();

    const line = (name: string) => prop("ScheduleLine", name);
    expect(line("SalesOrder").ref).toMatchObject({ field: "SalesOrder" });
    expect(line("SalesOrder").ref?.type()).toBe(types.SalesOrderItem);
    expect(line("Item").ref?.type()).toBe(types.SalesOrderItem);
    expect(metadataOf(line("Item"))).toMatchObject({ "meta.id": true, "db.rel.FK": "to_Item" });
    expect(metadataOf(prop("SalesOrderItem", "SalesOrder"))["db.rel.FK"]).toBe(true);
  });

  it("types navigations as the target table and its array", () => {
    const toCustomer = prop("SalesOrder", "to_Customer");
    expect(toCustomer.ref?.type()).toBe(types.Customer);
    expect(toCustomer.type.kind).toBe("object");
    expect(metadataOf(toCustomer)["db.rel.to"]).toBe("to_Customer");
    // Identity annotations of the target stay on the target.
    expect(metadataOf(toCustomer)["db.table"]).toBeUndefined();
    expect(metadataOf(toCustomer)["db.space"]).toBeUndefined();

    const toOrders = prop("Customer", "to_Orders");
    expect(toOrders.type.kind).toBe("array");
    expect(toOrders.type.of?.ref?.type()).toBe(types.SalesOrder);
    expect(metadataOf(toOrders)).toMatchObject({ "db.rel.from": "to_Customer" });

    expect(metadataOf(prop("SalesOrder", "to_Items"))["db.rel.from"]).toBe(true);
    expect(metadataOf(prop("SalesOrderItem", "to_Lines"))["db.rel.from"]).toBe("to_Item");

    // No referential constraint: a relation the service correlates.
    const toNotes = prop("SalesOrder", "to_Notes");
    expect(toNotes.type.kind).toBe("array");
    expect(toNotes.type.of?.ref?.type()).toBe(types.Note);
    expect(metadataOf(toNotes)).toMatchObject({ "db.rel.store": true });
    expect(metadataOf(toNotes)["db.rel.from"]).toBeUndefined();
  });

  it("emits enumerations as literal unions with labels", () => {
    const status = types.Status as Annotated;
    expect(status.type.kind).toBe("union");
    expect(status.type.items!.map((item) => item.type.value)).toEqual(["Open", "Closed"]);
    expect(metadataOf(status)["ui.literalLabel"]).toEqual([{ value: "Open", label: "Open order" }]);
    expect(prop("SalesOrder", "Status").ref?.type()).toBe(types.Status);
    expect((types.Permissions as Annotated).type.designType).toBe("string");
  });

  it("nests complex types and keeps collections as arrays", () => {
    expect(prop("Customer", "Address").ref?.type()).toBe(types.Address);
    expect(prop("Customer", "Tags").type.of?.type.designType).toBe("string");
    expect(prop("AllTypes", "Dates").type.of?.type.tags.has("date")).toBe(true);
  });

  it("binds value lists as value help, with filters, fills, columns, dropdowns and texts", () => {
    const help = prop("SalesOrder", "Currency").metadata.get("ui.valueHelp" as never) as {
      target: () => unknown;
      field: string;
    };
    expect(help.target()).toBe(types.Currency);
    expect(help.field).toBe("Code");
    expect(metadataOf(prop("SalesOrder", "Currency"))).toMatchObject({
      "ui.valueHelp.column": ["Code", "Name"],
      "ui.type": "select",
    });
    expect(metadataOf(prop("SalesOrder", "Language"))).toMatchObject({
      "ui.valueHelp": {
        target: "Language",
        field: "Code",
        filter: {
          $and: [
            { left: { field: "Active" }, op: "$eq", right: true },
            { left: { field: "Rank" }, op: "$eq", right: 1 },
          ],
        },
      },
      "ui.valueHelp.fill": [{ local: "LanguageName", targetField: "Name" }],
      "ui.valueLabel": { field: "LanguageName" },
    });
    // Inside a complex type the host is the complex type's interface.
    expect(metadataOf(prop("Address", "City"))).toMatchObject({
      "ui.valueHelp": {
        target: "City",
        field: "City",
        filter: {
          left: { field: "Country" },
          op: "$eq",
          right: { type: "Address", field: "Country" },
        },
      },
      "ui.valueHelp.fill": [
        { local: "Country", targetField: "Country" },
        { local: "CityName", targetField: "Name" },
      ],
      "ui.valueHelp.column": ["Country", "City", "Name", "Region"],
      "ui.valueLabel": { field: "CityName" },
    });
    expect(metadataOf(prop("SalesOrder", "Reason"))["ui.valueLabel"]).toEqual({
      field: "ReasonText",
      arrangement: "keyText",
    });
    // The text of a dictionary's key is what its picker lists.
    expect(metadataOf(prop("Currency", "Name"))["ui.dict.label"]).toBe(true);
    expect(metadataOf(prop("Language", "Name"))["ui.dict.label"]).toBeUndefined();
  });

  it("links amounts and quantities to their currency and unit", () => {
    expect(metadataOf(prop("SalesOrder", "Amount"))).toMatchObject({
      "db.amount.currency.ref": "Currency",
      "db.column.precision": { precision: 15, scale: 2 },
    });
    expect(metadataOf(prop("SalesOrder", "Quantity"))["db.unit.ref"]).toBe("Unit");
    expect(metadataOf(prop("SalesOrder", "Weight"))["db.unit.ref"]).toBe("Unit");
  });

  it("inherits base type properties and shares a type between entity sets", () => {
    expect([...(types.Invoice as Annotated).type.props!.keys()]).toEqual([
      "Id",
      "Title",
      "Currency",
      "Total",
      "to_Payments",
    ]);
    // A table with an OData base type gets its navigations without foreign keys.
    expect(metadataOf(prop("Invoice", "to_Payments"))["db.rel.store"]).toBe(true);
    expect(metadataOf(prop("Payment", "to_Invoice"))["db.rel.store"]).toBe(true);
    // An amount finds its currency in the base type.
    expect(metadataOf(prop("Invoice", "Total"))["db.amount.currency.ref"]).toBe("Currency");
    expect(metadataOf(types.Document)["db.table"]).toBeUndefined();
    expect(metadataOf(types.People)["db.table"]).toBe("People");
    expect(metadataOf(types.Friends)["db.table"]).toBe("Friends");
    expect(metadataOf(types.Person)["db.table"]).toBeUndefined();
    // The shared interface holds the structural properties and the foreign keys …
    expect([...(types.Person as Annotated).type.props!.keys()]).toEqual([
      "Id",
      "Name",
      "Customer",
      "Boss",
    ]);
    expect(prop("Person", "Customer").ref?.type()).toBe(types.Customer);
    expect(prop("Person", "Boss").ref?.type()).toBe(types.People);
    expect(metadataOf(prop("Friends", "Boss"))["db.rel.FK"]).toBe(true);
    // … and each table declares the navigations, the to-many ones where the foreign key leads.
    const navigations = (table: string) =>
      [...(types[table] as Annotated).type.props!.keys()].slice(4);
    expect(navigations("People")).toEqual(["to_Customer", "to_Boss", "reports"]);
    // On the other table the to-many one is correlated by the service.
    expect(navigations("Friends")).toEqual(["to_Customer", "to_Boss", "reports"]);
    expect(metadataOf(prop("Friends", "reports"))["db.rel.store"]).toBe(true);
    expect(prop("Friends", "to_Boss").ref?.type()).toBe(types.People);
    expect(metadataOf(prop("Friends", "to_Customer"))["db.rel.to"]).toBe(true);
    expect(prop("People", "reports").type.of?.ref?.type()).toBe(types.People);
    expect(prop("Customer", "to_People").type.of?.ref?.type()).toBe(types.People);
  });

  it("validates data: accepts a valid entity and rejects invalid ones", () => {
    const order = types.SalesOrder.validator();
    const valid = {
      SalesOrder: "0000000001",
      SoldTo: "C1",
      Amount: "100.50",
      Currency: "EUR",
      CreatedAt: 1700000000000,
      Status: "Open",
      Reason_fc: 7,
    };
    expect(order.validate(valid, true)).toBe(true);
    const rejects = (data: Record<string, unknown>) => order.validate({ ...valid, ...data }, true);
    expect(rejects({ CreatedAt: "yesterday" })).toBe(false);
    expect(rejects({ SalesOrder: "00000000001" })).toBe(false);
    expect(rejects({ Status: "Lost" })).toBe(false);
    expect(rejects({ Reason_fc: 256 })).toBe(false);
    expect(order.validate({ SoldTo: "C1" }, true)).toBe(false);

    const all = types.AllTypes.validator();
    const values = {
      Id: 1,
      String: "text",
      Guid: "6f9619ff-8b86-d011-b42d-00c04fc964ff",
      DateOnly: "2024-01-31",
      DateTime: 1700000000000,
      DateTimeOffset: "2024-01-31T10:00:00Z",
      Date: "2024-01-31",
      TimeOfDay: "23:59:59",
      Time: "07:30:00",
      Duration: "P1DT2H30M",
      Decimal: "12.5000",
      Int64: "9007199254740993",
      Email: "someone@example.com",
      Dates: ["2024-01-31"],
    };
    expect(all.validate(values, true)).toBe(true);
    const invalid = (data: Record<string, unknown>) => all.validate({ ...values, ...data }, true);
    expect(invalid({ Date: "31/01/2024" })).toBe(false);
    expect(invalid({ TimeOfDay: "24:00:00" })).toBe(false);
    expect(invalid({ Time: "7:30" })).toBe(false);
    expect(invalid({ Duration: "P" })).toBe(false);
    expect(invalid({ Duration: "1 day" })).toBe(false);
    expect(invalid({ Guid: "not-a-guid" })).toBe(false);
    expect(invalid({ Decimal: 12.5 })).toBe(false);
    // An Edm.Int64 is a long: its canonical text, never a number.
    expect(invalid({ Int64: 42 })).toBe(false);
    expect(invalid({ Int64: "9223372036854775808" })).toBe(false);
    // An email address the service marks is plain text: an unfilled one is "".
    expect(invalid({ Email: "" })).toBe(true);
    expect(invalid({ Email: "someone" })).toBe(true);
    expect(invalid({ String: undefined })).toBe(false);
  });
});

describe("declarations named like JavaScript reserved words, Atscript primitives and globals", () => {
  afterAll(removeTempDirs);

  it("compile and load under their renamed names", async () => {
    const model = service({
      complexTypes: [complex("Object", [prop("return")]), complex("long", [prop("Id", "Int64")])],
      entityTypes: [
        entity(
          "return",
          ["Id"],
          [prop("Id"), prop("o", complexRef("Object")), prop("long", complexRef("long"))],
        ),
        entity("Map", ["Id"], [prop("Id")]),
      ],
      sets: [entitySet("Returns", q("return")), entitySet("Maps", q("Map"))],
    });
    const compiled = await compileAs({ "model.as": printAs(planService(model, { service: "s" })) });
    expect(compiled.diagnostics.filter((d) => d.startsWith("E:"))).toEqual([]);
    const types = await compiled.load("model.as");
    expect(Object.keys(types).toSorted()).toEqual(["Map_", "Object_", "long_", "return_"]);
    // A class named `Map` would have made its own metadata (`new Map()`) an instance of itself.
    expect(types.Map_!.metadata).toBeInstanceOf(Map);
    expect(types.return_!.metadata.get("db.table" as never)).toBe("Returns");
  });
});

describe("a property set on update only that is never null", () => {
  afterAll(removeTempDirs);

  it("compiles without a warning on any service: no insert sends it, the service fills it", async () => {
    const later = { nullable: false, updateOnly: true };
    const model = service({
      entityTypes: [
        entity(
          "Item",
          ["Id"],
          [
            prop("Id"),
            prop("Text", "String", later),
            prop("Done", "Boolean", later),
            prop("Owner", "String", later),
            prop("Maybe", "String", { updateOnly: true }),
          ],
          {
            navs: [
              nav("to_Owner", "Person", { dependent: "local", constraints: [["Owner", "Id"]] }),
            ],
          },
        ),
        entity("Person", ["Id"], [prop("Id")]),
      ],
      sets: [entitySet("Items", q("Item")), entitySet("People", q("Person"))],
    });
    const text = printAs(planService(model, { service: "s" }));
    const compiled = await compileAs({ "model.as": text });
    expect(compiled.diagnostics).toEqual([]);
    const { props } = ((await compiled.load("model.as")).Item as Annotated).type;
    const stored = [...props!].filter(([, node]) => "db.default.store" in metadataOf(node));
    expect(stored.map(([name]) => name)).toEqual(["Text", "Done", "Owner"]);
  });

  it("compiles with @db.default.store next to @db.writable.update", async () => {
    const model = service({
      vendor: "sap",
      entityTypes: [
        entity(
          "Item",
          ["Id"],
          [prop("Id"), prop("Counted", "Int16", { nullable: false, updateOnly: true })],
        ),
      ],
      sets: [entitySet("Items", q("Item"))],
    });
    const text = printAs(planService(model, { service: "s" }));
    expect(text).toContain(
      "@db.writable.update\n    @db.default.store\n    Counted: number.int.int16",
    );
    const compiled = await compileAs({ "model.as": text });
    expect(compiled.diagnostics).toEqual([]);
    const types = await compiled.load("model.as");
    const counted = (types.Item as Annotated).type.props!.get("Counted")!;
    expect(metadataOf(counted)).toMatchObject({
      "db.writable.update": true,
      "db.default.store": true,
    });
  });
});
