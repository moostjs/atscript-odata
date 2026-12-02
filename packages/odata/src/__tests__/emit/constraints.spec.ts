import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { planService } from "../../emit/plan";
import { printAs } from "../../emit/print-as";
import type { PlanProp } from "../../emit/types";
import { parseFixture } from "../edm/helpers";
import { compileAs, removeTempDirs, type Compiled, type Loaded } from "./compile";

afterAll(removeTempDirs);

const FIXTURE = "constraints-v4-synthetic.xml";
const V2_FIXTURE = "constraints-v2-synthetic.xml";
const ITEM = "demo.stock.v1.Item";
const RESTOCK = "demo.stock.v1.restock(demo.stock.v1.Item)";

/** A property as the `.as` file writes it: its annotations but the patterns, then its name. */
function written(p: PlanProp): string[] {
  return [
    ...p.annotations
      .filter((a) => a.key !== "expect.pattern")
      .map((a) => {
        const args = a.args.map((arg) => (arg.type === "query" ? "…" : String(arg.value)));
        return [`@${a.key}`, ...(args.length > 0 ? [args.join(", ")] : [])].join(" ");
      }),
    `${p.name}${p.optional ? "?" : ""}`,
  ];
}

describe("field control and value bounds in the service model", () => {
  const { model, warnings } = parseFixture(FIXTURE);
  const item = model.entityTypes[ITEM]!;
  const property = (name: string) => item.properties[name]!;
  const parameter = (name: string) => model.operations[0]!.parameters.find((p) => p.name === name)!;

  it("reads a static field control by name and by code, and a dynamic one as its path", () => {
    expect(warnings).toEqual([]);
    expect(property("title").fieldControl).toEqual({ static: "Mandatory" });
    expect(property("code").fieldControl).toEqual({ static: "Mandatory" });
    expect(property("note").fieldControl).toEqual({ static: "ReadOnly" });
    expect(property("origin").fieldControl).toEqual({ static: "ReadOnly" });
    expect(property("legacy").fieldControl).toEqual({ static: "Inapplicable" });
    expect(property("internal").fieldControl).toEqual({ static: "Hidden" });
    expect(property("remark").fieldControl).toEqual({ static: "Optional" });
    expect(property("comment").fieldControl).toEqual({ path: "commentControl" });
  });

  it("takes a static ReadOnly as Core.Computed, as SAP CAP does, but on a key", () => {
    for (const name of ["note", "origin", "stamp"])
      expect(property(name).computed, name).toBe(true);
    expect(property("ID").fieldControl).toEqual({ static: "ReadOnly" });
    expect(property("ID").computed).toBe(false);
  });

  it("reads Validation.Minimum and Validation.Maximum with Validation.Exclusive", () => {
    expect(property("stock")).toMatchObject({ minimum: { value: 0 }, maximum: { value: 9999 } });
    expect(property("ratio").minimum).toEqual({ value: 0, exclusive: true });
    expect(property("ratio").maximum).toEqual({ value: 1.5, exclusive: true });
    expect(property("price")).toMatchObject({ minimum: { value: 0 }, maximum: { value: 1000 } });
    expect(property("delta")).toMatchObject({ minimum: { value: -50 }, maximum: { value: 50 } });
    expect(property("tolerance")).toMatchObject({
      minimum: { value: 1e-7 },
      maximum: { value: 1e21 },
    });
    // A bound that is no number keeps its text, as does one beyond a JS number.
    expect(property("since").minimum).toEqual({ value: "2000-01-01" });
    expect(property("huge")).toMatchObject({
      minimum: { value: "-INF" },
      maximum: { value: "1e400" },
    });
    // Every annotation above is folded into a field.
    for (const p of Object.values(item.properties)) expect(p.annotations, p.name).toEqual({});
  });

  it("reads the field control and bounds of an operation's parameters", () => {
    expect(parameter("quantity")).toMatchObject({
      fieldControl: { static: "Mandatory" },
      minimum: { value: 1 },
    });
    // `Validation.Exclusive` false: the bound itself is allowed.
    expect(parameter("quantity").maximum).toEqual({ value: 999 });
    expect(parameter("clerk").fieldControl).toEqual({ static: "ReadOnly" });
    for (const p of model.operations[0]!.parameters) expect(p.annotations, p.name).toEqual({});
  });
});

describe("field control and value bounds in the generated types", () => {
  const plan = planService(parseFixture(FIXTURE).model, { service: "stock" });
  const iface = (name: string) => plan.interfaces.find((i) => i.name === name)!;
  const prop = (type: string, name: string) => iface(type).props.find((p) => p.name === name)!;
  const item = (name: string) => written(prop("Item", name));

  it("requires a Mandatory property: not optional, and a text must not be empty", () => {
    expect(item("title")).toEqual(["@meta.required", "@expect.maxLength 40", "title"]);
    expect(item("code")).toEqual(["@meta.required", "@expect.maxLength 10", "code"]);
    // `@meta.required` is for text only: on a boolean it would demand `true`, and Atscript
    // refuses it on a decimal or a long (SAP CAP's `price : Decimal(9,2) @mandatory`).
    expect(item("rank")).toEqual(["rank"]);
    expect(item("active")).toEqual(["active"]);
    expect(item("amount")).toEqual(["@db.column.precision 9, 2", "amount"]);
    expect(item("serial")).toEqual(["serial"]);
  });

  it("takes a ReadOnly property as computed: read-only, the service's, unchecked; a key stays writable", () => {
    const computed = ["@meta.readonly", "@db.default.store"];
    expect(item("note")).toEqual([...computed, "note?"]);
    expect(item("origin")).toEqual([...computed, "origin?"]);
    // Not nullable: still no `@expect.maxLength`, and a create may leave it out.
    expect(item("stamp")).toEqual([...computed, "stamp"]);
    expect(item("ID")).toEqual(["@meta.id", "ID"]);
  });

  it("hides a Hidden or Inapplicable property as UI.Hidden does", () => {
    const hidden = ["@ui.table.exclude", "@ui.form.hidden"];
    expect(item("internal")).toEqual([...hidden, "internal?"]);
    expect(item("legacy")).toEqual([...hidden, "legacy?"]);
  });

  it("leaves a property as it is for Optional and for a dynamic field control", () => {
    expect(item("remark")).toEqual(["remark?"]);
    // UI state per entity, like the layout annotations: not in the trailer either (below).
    expect(item("comment")).toEqual(["comment?"]);
  });

  it("leaves a computed property as the service computes it", () => {
    expect(item("summary")).toEqual(["@meta.readonly", "@db.default.store", "summary?"]);
  });

  it("bounds a number with @expect.min / @expect.max, exclusive bounds with their own", () => {
    expect(item("stock")).toEqual(["@expect.min 0", "@expect.max 9999", "stock?"]);
    expect(item("ratio")).toEqual(["@expect.exclusiveMin 0", "@expect.exclusiveMax 1.5", "ratio?"]);
    expect(item("delta")).toEqual(["@expect.min -50", "@expect.max 50", "delta?"]);
    expect(item("tolerance")).toEqual(["@expect.min 1e-7", "@expect.max 1e+21", "tolerance?"]);
    // No narrower than the range of `number.int.uint8`, which the type checks already.
    expect(item("level")).toEqual(["level?"]);
    // An exclusive bound goes next to the range of the type, which stays.
    expect(item("grade")).toEqual(["@expect.exclusiveMin 0", "@expect.exclusiveMax 255", "grade?"]);
  });

  it("requires and bounds a foreign key, typed as the key it references", () => {
    expect(item("warehouse_ID")).toEqual([
      "@expect.min 1",
      "@expect.max 9999",
      "@db.rel.FK",
      "warehouse_ID",
    ]);
    expect(prop("Item", "warehouse_ID").type).toEqual({
      kind: "ref",
      name: "Warehouse",
      path: ["ID"],
    });
  });

  it("leaves out what Atscript cannot check: a decimal's bounds, a date's, an enum's, a collection's items', one beyond a JS number", () => {
    expect(item("price")).toEqual(["@db.column.precision 9, 2", "price?"]);
    expect(item("since")).toEqual(["since?"]);
    expect(item("tier")).toEqual(["tier?"]);
    expect(item("scores")).toEqual(["scores?"]);
    expect(item("huge")).toEqual(["huge?"]);
  });

  it("applies Mandatory and the bounds to an operation's parameters", () => {
    const params = iface("ItemRestockParams").props.map(written);
    expect(params).toEqual([
      ["@expect.min 1", "@expect.max 999", "quantity"],
      ["@meta.required", "reason"],
      ["clerk?"],
      // The maximum length of its items: in the trailer.
      ["codes?"],
    ]);
  });

  it("lists in the trailer what the types leave out", () => {
    const where = (path: string) => `${ITEM}/${path}`;
    expect(plan.skipped).toEqual([
      {
        kind: "annotation",
        where: where("price"),
        what: "minimum 0",
        why: "@expect.min and @expect.max check numbers, and a decimal is text in Atscript",
      },
      {
        kind: "annotation",
        where: where("price"),
        what: "maximum 1000",
        why: "@expect.min and @expect.max check numbers, and a decimal is text in Atscript",
      },
      {
        kind: "annotation",
        where: where("since"),
        what: "minimum 2000-01-01",
        why: "@expect.min and @expect.max check numbers only",
      },
      {
        kind: "annotation",
        where: where("scores"),
        what: "minimum 1",
        why: "constraints on the items of a collection cannot be annotated on the property",
      },
      {
        kind: "annotation",
        where: where("huge"),
        what: "minimum -INF",
        why: "the bound is not a JS number",
      },
      {
        kind: "annotation",
        where: where("huge"),
        what: "maximum 1e400",
        why: "the bound is not a JS number",
      },
      {
        kind: "annotation",
        where: where("tier"),
        what: "minimum 1",
        why: "@expect.min and @expect.max check numbers only",
      },
      {
        kind: "annotation",
        where: `${RESTOCK}/clerk`,
        what: "field control ReadOnly",
        why: "only Mandatory applies to a parameter",
      },
      {
        kind: "annotation",
        where: `${RESTOCK}/codes`,
        what: "maximum length",
        why: "constraints on the items of a collection cannot be annotated on the parameter",
      },
    ]);
    expect(printAs(plan)).toContain(
      `// - ${ITEM}/price: minimum 0 (@expect.min and @expect.max check numbers, and a decimal is text in Atscript)`,
    );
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

    it("validates what the service declares, before any request", () => {
      const valid = (type: string, value: Record<string, unknown>) =>
        types[type]!.validator().validate(value, true);
      const base = { ID: "6f1c2a52-0e4b-4f43-9d0c-3e6f3b1f6a01", title: "Bolt", code: "B1" };
      const row = {
        ...base,
        rank: 1,
        active: false,
        stamp: "S1",
        amount: "12.50",
        serial: "9007199254740993",
        warehouse_ID: 1,
      };
      expect(valid("Item", row)).toBe(true);
      expect(valid("Item", { ...row, title: " " })).toBe(false);
      expect(valid("Item", { ...row, title: undefined })).toBe(false);
      expect(valid("Item", { ...row, rank: undefined })).toBe(false);
      expect(valid("Item", { ...row, stock: 0 })).toBe(true);
      expect(valid("Item", { ...row, stock: 10000 })).toBe(false);
      expect(valid("Item", { ...row, ratio: 0 })).toBe(false);
      expect(valid("Item", { ...row, ratio: 1.49 })).toBe(true);
      expect(valid("Item", { ...row, level: 255 })).toBe(true);
      expect(valid("Item", { ...row, level: 256 })).toBe(false);
      expect(valid("Item", { ...row, amount: undefined })).toBe(false);
      expect(valid("Item", { ...row, serial: undefined })).toBe(false);
      expect(valid("Item", { ...row, delta: -50 })).toBe(true);
      expect(valid("Item", { ...row, delta: -51 })).toBe(false);
      expect(valid("Item", { ...row, tolerance: 1e-7 })).toBe(true);
      expect(valid("Item", { ...row, tolerance: 1e-8 })).toBe(false);
      expect(valid("Item", { ...row, tolerance: 1e21 })).toBe(true);
      expect(valid("Item", { ...row, tolerance: 2e21 })).toBe(false);
      expect(valid("Item", { ...row, grade: 0 })).toBe(false);
      expect(valid("Item", { ...row, grade: 1 })).toBe(true);
      expect(valid("Item", { ...row, grade: 254 })).toBe(true);
      expect(valid("Item", { ...row, grade: 255 })).toBe(false);
      expect(valid("Item", { ...row, warehouse_ID: 0 })).toBe(false);
      expect(valid("Item", { ...row, warehouse_ID: undefined })).toBe(false);

      expect(valid("ItemRestockParams", { quantity: 999, reason: "count" })).toBe(true);
      expect(valid("ItemRestockParams", { quantity: 0, reason: "count" })).toBe(false);
      expect(valid("ItemRestockParams", { reason: "count" })).toBe(false);
      expect(valid("ItemRestockParams", { quantity: 1, reason: "" })).toBe(false);
    });
  });
});

describe("field control and value bounds in an OData v2 service's vocabulary annotations", () => {
  const { model, warnings } = parseFixture(V2_FIXTURE);
  const plan = planService(model, { service: "stock" });
  const written2 = (type: string) =>
    plan.interfaces.find((i) => i.name === type)!.props.map(written);

  it("reads them on properties and on a function import's parameters (Container/Import/Parameter)", () => {
    expect(warnings).toEqual([]);
    const item = model.entityTypes["ZDEMO_STOCK_SRV.Item"]!.properties;
    expect(item.Title!.fieldControl).toEqual({ static: "Mandatory" });
    expect(item.Quantity).toMatchObject({ minimum: { value: 0 }, maximum: { value: 999 } });
    expect(item.CreatedBy!.computed).toBe(true);
    expect(item.ItemId!.computed).toBe(false);
    const restock = model.operations.find((op) => op.name === "Restock")!;
    const parameter = (name: string) => restock.parameters.find((p) => p.name === name)!;
    expect(parameter("Quantity")).toMatchObject({
      fieldControl: { static: "Mandatory" },
      minimum: { value: 1 },
    });
    expect(parameter("Reason").fieldControl).toEqual({ static: "Mandatory" });
    expect(parameter("Clerk").fieldControl).toEqual({ static: "ReadOnly" });
  });

  it("applies them as on v4", async () => {
    expect(written2("Item")).toEqual([
      ["@meta.id", "@expect.maxLength 10", "ItemId"],
      ["@meta.required", "@expect.maxLength 40", "Title"],
      ["@expect.min 0", "@expect.max 999", "Quantity?"],
      ["@meta.readonly", "@db.default.store", "CreatedBy"],
      ["@expect.maxLength 10", "@ui.table.exclude", "@ui.form.hidden", "Internal?"],
    ]);
    // The key parameter is the entity's: not in the type.
    expect(written2("RestockParams")).toEqual([
      ["@expect.min 1", "Quantity"],
      ["@meta.required", "@expect.maxLength 40", "Reason"],
      ["Clerk?"],
    ]);
    expect(plan.skipped).toEqual([
      {
        kind: "annotation",
        where: "Restock/Clerk",
        what: "field control ReadOnly",
        why: "only Mandatory applies to a parameter",
      },
    ]);
    const compiled = await compileAs({ "model.as": printAs(plan) });
    expect(compiled.diagnostics).toEqual([]);
  });
});
