import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { planService } from "../../emit/plan";
import { printAs } from "../../emit/print-as";
import type { PlanProp } from "../../emit/types";
import { parseFixture } from "../edm/helpers";
import { compileAs, removeTempDirs, type Compiled, type Loaded } from "./compile";

afterAll(removeTempDirs);

const FIXTURE = "constraints-v4-synthetic.xml";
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

  it("reads Validation.Minimum and Validation.Maximum with Validation.Exclusive", () => {
    expect(property("stock")).toMatchObject({ minimum: { value: 0 }, maximum: { value: 9999 } });
    expect(property("ratio").minimum).toEqual({ value: 0, exclusive: true });
    expect(property("ratio").maximum).toEqual({ value: 1.5, exclusive: true });
    expect(property("price")).toMatchObject({ minimum: { value: 0 }, maximum: { value: 1000 } });
    // A bound that is no number keeps its text.
    expect(property("since").minimum).toEqual({ value: "2000-01-01" });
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
    // `@meta.required` is for text only: on a boolean it would demand `true`.
    expect(item("rank")).toEqual(["rank"]);
    expect(item("active")).toEqual(["active"]);
  });

  it("makes a ReadOnly property read-only", () => {
    expect(item("note")).toEqual(["@meta.readonly", "note?"]);
    expect(item("origin")).toEqual(["@meta.readonly", "origin?"]);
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
    // No narrower than the range of `number.int.uint8`, which the type checks already.
    expect(item("level")).toEqual(["level?"]);
  });

  it("leaves out what Atscript cannot check: a decimal's bounds, a date's, a collection's items'", () => {
    expect(item("price")).toEqual(["@db.column.precision 9, 2", "price?"]);
    expect(item("since")).toEqual(["since?"]);
    expect(item("scores")).toEqual(["scores?"]);
  });

  it("applies Mandatory and the bounds to an operation's parameters", () => {
    const params = iface("ItemRestockParams").props.map(written);
    expect(params).toEqual([
      ["@expect.min 1", "@expect.max 999", "quantity"],
      ["@meta.required", "reason"],
      ["clerk?"],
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
        where: `${RESTOCK}/clerk`,
        what: "field control ReadOnly",
        why: "only Mandatory applies to a parameter",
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
      const row = { ...base, rank: 1, active: false };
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

      expect(valid("ItemRestockParams", { quantity: 999, reason: "count" })).toBe(true);
      expect(valid("ItemRestockParams", { quantity: 0, reason: "count" })).toBe(false);
      expect(valid("ItemRestockParams", { reason: "count" })).toBe(false);
      expect(valid("ItemRestockParams", { quantity: 1, reason: "" })).toBe(false);
    });
  });
});
