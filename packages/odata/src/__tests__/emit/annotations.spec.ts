import {
  AnnotationSpec,
  PluginManager,
  resolveAnnotation,
  type TAnnotationsTree,
} from "@atscript/core";
import { dbPlugin } from "@atscript/db/plugin";
import { tsPlugin } from "@atscript/typescript";
import uiPlugin from "@atscript/ui/plugin";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import {
  ANNOTATIONS,
  ODATA_ANNOTATIONS,
  annotate,
  annotationValue,
  annotationsMetadata,
  type AnnotationDef,
} from "../../emit/annotations";
import { odataPlugin } from "../../plugin";

const defs: Record<string, AnnotationDef> = ANNOTATIONS;

describe("the annotation catalog", () => {
  let tree: TAnnotationsTree;
  const spec = (key: string): AnnotationSpec => {
    const found = resolveAnnotation(key, tree);
    if (!found) throw new Error(`@${key} is not declared by any plugin`);
    return found;
  };

  beforeAll(async () => {
    const manager = new PluginManager({
      plugins: [tsPlugin(), dbPlugin(), uiPlugin(), odataPlugin()],
    });
    tree = (await manager.config()).annotations!;
  });

  it.each(Object.keys(defs))("@%s restates the spec the compiler uses", (key) => {
    const def = defs[key];
    const { config } = spec(key);
    const args = spec(key).arguments;

    // Same arguments in the same positions; the catalog may stop before optional ones.
    expect(def.args.length).toBeLessThanOrEqual(args.length);
    for (const [i, arg] of def.args.entries()) {
      expect({
        name: args[i].name,
        type: args[i].type,
        optional: args[i].optional ?? false,
      }).toEqual({
        name: arg.name,
        type: arg.type,
        optional: arg.optional ?? false,
      });
    }
    expect(args.slice(def.args.length).every((a) => a.optional)).toBe(true);

    const shape = !config.argument ? "flag" : Array.isArray(config.argument) ? "object" : "value";
    expect(def.shape).toBe(shape);
    expect(def.multiple ?? false).toBe(config.multiple ?? false);
    expect(def.append ?? false).toBe(!!config.multiple && config.mergeStrategy === "append");
    expect(def.passedWhenReferred).toBe(config.passedWhenReferred !== false);
  });

  it("declares every @odata.* annotation with a description, an example and a node type", () => {
    const declared: string[] = [];
    const walk = (node: TAnnotationsTree, prefix: string) => {
      for (const [name, child] of Object.entries(node)) {
        const key = name === "$self" ? prefix : `${prefix}.${name}`;
        if (child instanceof AnnotationSpec) declared.push(key);
        else if (child) walk(child, key);
      }
    };
    walk(tree.odata as TAnnotationsTree, "odata");
    expect(declared.toSorted()).toEqual(Object.keys(ODATA_ANNOTATIONS).toSorted());
    expect(declared.toSorted()).toEqual(["odata.valueHelpService"]);
    for (const key of declared) {
      const { config } = spec(key);
      expect(config.description, key).toContain("**Example:**");
      expect(config.description, key).toContain(`@${key}`);
      expect(config.nodeType?.length, key).toBeGreaterThan(0);
      for (const arg of spec(key).arguments)
        expect(arg.description, `${key} ${arg.name}`).toBeTruthy();
    }
  });

  it("declares the details editors and validation rely on", () => {
    expect(spec("odata.valueHelpService").config.nodeType).toEqual(["interface"]);
  });
});

describe("annotate", () => {
  it("names positional values after the spec's arguments", () => {
    expect(annotate("meta.id")).toEqual({ key: "meta.id", args: [] });
    expect(annotate("db.rel.FK", undefined)).toEqual({ key: "db.rel.FK", args: [] });
    expect(annotate("expect.pattern", "^a$", "", "No")).toEqual({
      key: "expect.pattern",
      args: [
        { name: "pattern", type: "string", value: "^a$" },
        { name: "flags", type: "string", value: "" },
        { name: "message", type: "string", value: "No" },
      ],
    });
    expect(annotate("ui.valueHelp", "Currency", "Code").args[0]).toEqual({
      name: "target",
      type: "ref",
      value: "Currency",
    });
  });

  it("refuses arguments the spec would refuse", () => {
    expect(() => annotate("db.column.precision", 10)).toThrow('argument "scale" is required');
    expect(() => annotate("expect.pattern", "^a$", undefined, "No")).toThrow(
      'argument "flags" cannot be skipped',
    );
    expect(() => annotate("expect.maxLength", "10")).toThrow('argument "length" must be a number');
    expect(() => annotate("made.up" as never)).toThrow(
      'Annotation "@made.up" is not known to the plan',
    );
  });
});

describe("annotationValue", () => {
  it("shapes the value the way the compiler stores it", () => {
    expect(annotationValue(annotate("meta.id"))).toBe(true);
    expect(annotationValue(annotate("db.table", "Orders"))).toBe("Orders");
    expect(annotationValue(annotate("db.rel.FK"))).toBe(true);
    expect(annotationValue(annotate("db.rel.FK", "a"))).toBe("a");
    expect(annotationValue(annotate("expect.int"))).toEqual({});
    expect(annotationValue(annotate("expect.maxLength", 5))).toEqual({ length: 5 });
    expect(annotationValue(annotate("expect.pattern", "^a$"))).toEqual({ pattern: "^a$" });
    expect(annotationValue(annotate("ui.valueHelp", "Currency", "Code"))).toEqual({
      target: "Currency",
      field: "Code",
    });
    const Currency = {};
    expect(annotationValue(annotate("ui.valueHelp", "Currency", "Code"), () => Currency)).toEqual({
      target: Currency,
      field: "Code",
    });
    // A filter: one comparison, or `$and` of several; a host field's interface is a reference.
    const Order = {};
    const resolve = (name: string) => (name === "Order" ? Order : Currency);
    const country = { field: "Country", host: { type: "Order", field: "Country" } };
    expect(
      annotationValue(annotate("ui.valueHelp", "Currency", "Code", [country]), resolve),
    ).toEqual({
      target: Currency,
      field: "Code",
      filter: { left: { field: "Country" }, op: "$eq", right: { type: Order, field: "Country" } },
    });
    expect(
      annotationValue(
        annotate("ui.valueHelp", "Currency", "Code", [country, { field: "Active", value: true }]),
        resolve,
      ),
    ).toEqual({
      target: Currency,
      field: "Code",
      filter: {
        $and: [
          { left: { field: "Country" }, op: "$eq", right: { type: Order, field: "Country" } },
          { left: { field: "Active" }, op: "$eq", right: true },
        ],
      },
    });
    expect(() => annotate("ui.valueHelp", "Currency", "Code", [])).toThrow(
      'argument "filter" must be a list of conditions',
    );
  });

  it("collects repeatable annotations into lists", () => {
    const metadata = annotationsMetadata([
      annotate("meta.label", "A"),
      annotate("ui.literalLabel", "a", "A"),
      annotate("ui.literalLabel", "b", "B"),
    ]);
    expect(Object.fromEntries(metadata)).toEqual({
      "meta.label": "A",
      "ui.literalLabel": [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
    });
  });
});
