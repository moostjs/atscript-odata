import { serializeAnnotatedType } from "@atscript/typescript/utils";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import type { OperationModel, ServiceModel } from "../../edm/model";
import { parseMetadata } from "../../edm/parse";
import { buildTypes } from "../../emit/build-types";
import { planService } from "../../emit/plan";
import { printAs } from "../../emit/print-as";
import { printModelModule } from "../../emit/print-model";
import { pruneModel } from "../../emit/prune-model";
import type { PlanInterface, ServicePlan } from "../../emit/types";
import { selectOperations } from "../../operations";
import { SALES_V2, SALES_V4 } from "../operations/fixtures";
import { entity, entitySet, prop, q, service } from "./builders";
import { compileAs, removeTempDirs, type Loaded } from "./compile";

afterAll(removeTempDirs);

const v2 = () => parseMetadata(SALES_V2);
const v4 = () => parseMetadata(SALES_V4);

const operationTypes = (plan: ServicePlan) =>
  plan.interfaces.filter((iface) => iface.source.kind === "operation");
const block = (plan: ServicePlan, name: string): string =>
  printAs({
    ...plan,
    aliases: [],
    interfaces: plan.interfaces.filter((i) => i.name === name),
    skipped: [],
  })
    .split("\n\n")
    .slice(1)
    .join("\n\n")
    .trim();
const typeOf = (plan: ServicePlan, name: string): PlanInterface =>
  plan.interfaces.find((iface) => iface.name === name)!;

describe("the operation types of an OData v2 service", () => {
  const plan = planService(v2(), { service: "sales" });

  it("gives every operation of the selection a <Name>Params type after the other declarations, drafts never", () => {
    expect(operationTypes(plan).map((iface) => iface.name)).toEqual([
      "ReleaseOrderParams",
      "CopyOrderParams",
      "CheckOrderParams",
      "GetPriceParams",
      "RecalcPricesParams",
      "ListProductsParams",
    ]);
    expect(plan.interfaces.slice(-6)).toEqual(operationTypes(plan));
    // The draft lifecycle import is neither generated nor listed.
    expect(JSON.stringify(plan)).not.toContain("C_MemoEdit");
  });

  it("makes each a plain Atscript interface: the operation's label, the parameters as fields", () => {
    expect(block(plan, "ReleaseOrderParams")).toBe(
      [
        "@meta.label 'Release'",
        "export interface ReleaseOrderParams {",
        "    @meta.label 'Note'",
        "    @expect.maxLength 40",
        "    Note?: string",
        "}",
      ].join("\n"),
    );
    expect(block(plan, "GetPriceParams")).toBe(
      [
        "export interface GetPriceParams {",
        "    @expect.maxLength 40",
        "    Material: string",
        "",
        "    @db.column.precision 13, 3",
        "    Quantity?: decimal",
        "",
        "    On?: string.date",
        "}",
      ].join("\n"),
    );
    // An operation without parameters gets an empty interface.
    expect(block(plan, "RecalcPricesParams")).toBe("export interface RecalcPricesParams {}");
    // The facts stay in the model: no annotation of its own.
    expect(printAs(plan)).not.toContain("@odata.operation");
  });

  it("calls a bound import rows when its parameters cover the key, which then leaves the form", () => {
    expect(plan.operations.find((op) => op.type === "ReleaseOrderParams")).toEqual({
      type: "ReleaseOrderParams",
      operation: "ReleaseOrder",
      localName: "ReleaseOrder",
      binding: { type: "ZSALES_SRV.Order", collection: false },
      level: "rows",
      entitySets: ["OrderSet"],
      keyParameters: ["OrderId"],
      // The availability path a row is checked by: a Boolean of the entity.
      available: "Release_ac",
      result: { kind: "ref", name: "Order" },
    });
    // A path no row gate can use is no gate.
    expect(plan.operations.find((op) => op.type === "CheckOrderParams")!.available).toBeUndefined();
    // A parameter that does not cover the key: table, every parameter in the form.
    expect(plan.operations.find((op) => op.type === "CopyOrderParams")).toMatchObject({
      level: "table",
      entitySets: ["OrderSet"],
    });
    expect(typeOf(plan, "CopyOrderParams").props.map((p) => p.name)).toEqual(["SourceOrder"]);
    expect(plan.operations.find((op) => op.type === "GetPriceParams")).toEqual({
      type: "GetPriceParams",
      operation: "GetPrice",
      localName: "GetPrice",
      result: { kind: "ref", name: "PriceResult" },
    });
    expect(plan.operations.find((op) => op.type === "RecalcPricesParams")!.result).toBeUndefined();
  });

  it("lists what it leaves out: an availability no row gate can use, a parameter the engine cannot send", () => {
    expect(block(plan, "CheckOrderParams")).toBe("export interface CheckOrderParams {}");
    expect(plan.skipped.slice(-3)).toEqual([
      {
        kind: "operation",
        where: "CopyOrder",
        what: "availability Release_ac",
        why: "it is called on the entity set, with no row to check the path on",
      },
      {
        kind: "operation",
        where: "CheckOrder",
        what: "availability Note",
        why: '"Note" is not a Boolean',
      },
      {
        kind: "operation",
        where: "SumValues",
        what: "operation",
        why: "parameter Values: an OData v2 function import takes primitive parameters only",
      },
    ]);
    expect(printAs(plan)).toContain(
      "// - SumValues: operation (parameter Values: an OData v2 function import takes primitive parameters only)",
    );
  });
});

describe("the operation types of an OData v4 service", () => {
  const plan = planService(v4(), { service: "sales" });

  it("names a bound operation after its type and the local name; its label is the type's", () => {
    expect(operationTypes(plan).map((iface) => iface.name)).toEqual([
      "OrderReleaseParams",
      "OrderCloseAllParams",
      "OrderPreviewParams",
      "CountOpenParams",
    ]);
    expect(block(plan, "OrderReleaseParams")).toBe(
      [
        "@meta.label 'Release order'",
        "export interface OrderReleaseParams {",
        "    @expect.maxLength 40",
        "    note?: string",
        "}",
      ].join("\n"),
    );
    // An unbound one by its import; the engine calls it by that name.
    expect(typeOf(plan, "CountOpenParams").annotations).toEqual([]);
    expect(plan.operations.at(-1)).toMatchObject({
      type: "CountOpenParams",
      operation: "CountOpen",
    });
  });

  it("is rows on an entity, table on the collection, a function as an action", () => {
    expect(plan.operations.map((op) => [op.type, op.level, op.entitySets])).toEqual([
      ["OrderReleaseParams", "rows", ["Orders"]],
      ["OrderCloseAllParams", "table", ["Orders"]],
      ["OrderPreviewParams", "rows", ["Orders"]],
      ["CountOpenParams", undefined, undefined],
    ]);
    // On v4 the key is in the path: nothing is left out of the form.
    expect(plan.operations[0]!.keyParameters).toBeUndefined();
  });

  it("never generates an operation the service marks never available; lists one it does not expose", () => {
    expect(JSON.stringify(plan)).not.toContain("purge");
    expect(plan.skipped.at(-1)).toEqual({
      kind: "operation",
      where: "demo.sales.ping",
      what: "operation",
      why: "the service does not expose it: it has no function or action import",
    });
  });
});

describe("the selection", () => {
  it("leaves out what operations.exclude names, by import, local or qualified name, unlisted", () => {
    const plan = planService(v2(), {
      service: "sales",
      operations: { exclude: ["CopyOrder", "RecalcPrices"] },
    });
    expect(plan.operations.map((op) => op.operation)).toEqual([
      "ReleaseOrder",
      "CheckOrder",
      "GetPrice",
      "ListProducts",
    ]);
    expect(JSON.stringify(plan)).not.toContain("CopyOrder");
    const four = planService(v4(), {
      service: "sales",
      operations: { exclude: ["release", "demo.sales.preview", "CountOpen"] },
    });
    expect(four.operations.map((op) => op.operation)).toEqual(["demo.sales.closeAll"]);
  });

  it("pulls in a complex result outside the entity sets; skips and lists a result of entities outside", () => {
    const plan = planService(v2(), { service: "sales", entitySets: ["OrderSet"] });
    expect(plan.operations.map((op) => op.operation)).toEqual([
      "ReleaseOrder",
      "CopyOrder",
      "CheckOrder",
      "GetPrice",
      "RecalcPrices",
    ]);
    // PriceResult is in no entity set's closure: GetPrice brings it.
    expect(plan.interfaces.map((iface) => iface.name)).toContain("PriceResult");
    const without = planService(v2(), {
      service: "sales",
      entitySets: ["OrderSet"],
      operations: { exclude: ["GetPrice"] },
    });
    expect(without.interfaces.map((iface) => iface.name)).not.toContain("PriceResult");
    expect(plan.skipped.filter((item) => item.what === "operation")).toEqual([
      {
        kind: "operation",
        where: "ListProducts",
        what: "operation",
        why: "it returns entities of ProductSet, which is not part of the selected entity sets",
      },
      {
        kind: "operation",
        where: "SumValues",
        what: "operation",
        why: "parameter Values: an OData v2 function import takes primitive parameters only",
      },
    ]);
  });

  it("selects a bound operation only with an entity set of its type", () => {
    const plan = planService(v2(), { service: "sales", entitySets: ["ProductSet"] });
    // The imports bound to Order are outside the selection: neither generated nor listed.
    expect(plan.operations.map((op) => op.operation)).toEqual([
      "GetPrice",
      "RecalcPrices",
      "ListProducts",
    ]);
    expect(JSON.stringify(plan.skipped)).not.toContain("Order");
  });

  it("skips overloads a call cannot tell apart, listed once", () => {
    const model = v4();
    const release = model.operations.find((op) => op.localName === "release")!;
    model.operations.push({ ...release, parameters: [] });
    const plan = planService(model, { service: "sales" });
    expect(plan.operations.map((op) => op.localName)).toEqual(["closeAll", "preview", "countOpen"]);
    expect(plan.skipped.filter((item) => item.kind === "operation")).toEqual([
      {
        kind: "operation",
        where: "demo.sales.release(demo.sales.Order)",
        what: "operation",
        why: "it has 2 overloads bound alike, which a call cannot tell apart",
      },
      expect.objectContaining({ where: "demo.sales.ping" }),
    ]);
    expect(printAs(plan).match(/overloads/g)).toHaveLength(1);
  });

  it("is what selectOperations answers, by the build record of a model module", () => {
    const model = v2();
    expect(selectOperations(model)).toEqual(planService(model, { service: "" }).operations);
    const built: ServiceModel = {
      ...model,
      build: {
        service: "sales",
        entitySets: ["OrderSet"],
        operations: { exclude: ["CopyOrder"] },
        metadata: "0",
        valueHelps: {},
      },
    };
    expect(selectOperations(built).map((op) => op.operation)).toEqual([
      "ReleaseOrder",
      "CheckOrder",
      "GetPrice",
      "RecalcPrices",
    ]);
    expect(selectOperations(built, {}).map((op) => op.operation)).toContain("ListProducts");
  });
});

const names = (ops: OperationModel[]) => ops.map((op) => op.importName ?? op.name);

describe("pruneModel", () => {
  it("keeps exactly the operations the plan selects", () => {
    expect(names(pruneModel(v2()).operations)).toEqual([
      "ReleaseOrder",
      "CopyOrder",
      "CheckOrder",
      "GetPrice",
      "RecalcPrices",
      "ListProducts",
    ]);
    expect(names(pruneModel(v4()).operations)).toEqual([
      "demo.sales.release",
      "demo.sales.closeAll",
      "demo.sales.preview",
      "CountOpen",
    ]);
    const limited = pruneModel(v2(), {
      entitySets: ["OrderSet"],
      operations: { exclude: ["CheckOrder"] },
    });
    expect(names(limited.operations)).toEqual([
      "ReleaseOrder",
      "CopyOrder",
      "GetPrice",
      "RecalcPrices",
    ]);
    // What the operations use stays: the complex result.
    expect(Object.keys(limited.complexTypes)).toEqual(["ZSALES_SRV.PriceResult"]);
  });

  it("plans as the full model does, operations and types alike", () => {
    for (const options of [
      {},
      { entitySets: ["OrderSet"] },
      { operations: { exclude: ["GetPrice"] } },
    ]) {
      const full = planService(v2(), { service: "s", ...options });
      const pruned = planService(pruneModel(v2(), options), { service: "s", ...options });
      expect(pruned.operations).toEqual(full.operations);
      expect(pruned.interfaces).toEqual(full.interfaces);
    }
  });
});

describe("the operation types compiled by Atscript", () => {
  const plans = {
    v2: planService(v2(), { service: "sales" }),
    v4: planService(v4(), { service: "sales" }),
  };
  const compiled: Record<string, { diagnostics: string[]; types: Loaded }> = {};

  beforeAll(async () => {
    for (const [name, plan] of Object.entries(plans)) {
      const project = await compileAs({ "model.as": printAs(plan) });
      compiled[name] = { diagnostics: project.diagnostics, types: await project.load("model.as") };
    }
  });

  it.each(["v2", "v4"] as const)(
    "%s: compile without diagnostics and equal the runtime builder's, empty ones included",
    (version) => {
      const plan = plans[version];
      const { diagnostics, types } = compiled[version]!;
      expect(diagnostics).toEqual([]);
      const built = buildTypes(plan);
      const names = operationTypes(plan).map((iface) => iface.name);
      expect(names.length).toBeGreaterThan(3);
      for (const name of [...plan.aliases, ...plan.interfaces].map((d) => d.name)) {
        expect(JSON.stringify(serializeAnnotatedType(built[name]!)), name).toBe(
          JSON.stringify(serializeAnnotatedType(types[name]!)),
        );
      }
      const empty = version === "v2" ? "RecalcPricesParams" : "OrderPreviewParams";
      expect(types[empty]!.type.kind).toBe("object");
      expect((types[empty]!.type as { props: Map<string, unknown> }).props.size).toBe(0);
      expect([...types[empty]!.metadata.keys()]).toEqual([]);
    },
  );
});

describe("printModelModule with a plan", () => {
  it("writes the typed handles: unbound by import name, bound under their entity set by local name", () => {
    const model = v2();
    const plan = planService(model, { service: "sales" });
    const text = printModelModule(pruneModel(model), "sales", { plan, types: "./sales.as" });
    // A namespace import: a declaration may be named like anything of the module (`model`).
    expect(text).toContain('import type * as T from "./sales.as";');
    expect(text).toContain("export const model: ServiceModel = /* @__PURE__ */ JSON.parse('");
    expect(text.slice(text.indexOf("export const ops"))).toBe(
      [
        "export const ops = {",
        '  GetPrice: { service: "sales", operation: "GetPrice", paramsType: "GetPriceParams" } as ODataOperationRef<T.GetPriceParams, T.PriceResult>,',
        '  RecalcPrices: { service: "sales", operation: "RecalcPrices", paramsType: "RecalcPricesParams" } as ODataOperationRef<T.RecalcPricesParams, void>,',
        '  ListProducts: { service: "sales", operation: "ListProducts", paramsType: "ListProductsParams" } as ODataOperationRef<T.ListProductsParams, T.Product[]>,',
        "  OrderSet: {",
        '    ReleaseOrder: { service: "sales", operation: "ReleaseOrder", entitySet: "OrderSet", paramsType: "ReleaseOrderParams" } as ODataOperationRef<T.ReleaseOrderParams, T.Order, Pick<T.Order, "OrderId"> & Partial<Pick<T.Order, "__etag">>>,',
        '    CopyOrder: { service: "sales", operation: "CopyOrder", entitySet: "OrderSet", paramsType: "CopyOrderParams" } as ODataOperationRef<T.CopyOrderParams, T.Order>,',
        '    CheckOrder: { service: "sales", operation: "CheckOrder", entitySet: "OrderSet", paramsType: "CheckOrderParams" } as ODataOperationRef<T.CheckOrderParams, void, Pick<T.Order, "OrderId"> & Partial<Pick<T.Order, "__etag">>>,',
        "  },",
        "};",
        "",
        "export default model;",
        "",
      ].join("\n"),
    );
  });

  it("gives a colliding key the _ suffix, and types results by the Edm mapping", () => {
    const model = service({
      version: "v4",
      entityTypes: [entity("Order", ["Id"], [prop("Id", "Int32")])],
      sets: [entitySet("Orders", "Order")],
    });
    const op = (extra: Partial<OperationModel>): OperationModel => ({
      name: q("cancel"),
      localName: "cancel",
      kind: "action",
      httpMethod: "POST",
      bound: true,
      binding: { type: { kind: "entity", name: q("Order") }, collection: false },
      parameters: [],
      annotations: {},
      ...extra,
    });
    model.operations = [
      op({}),
      op({ binding: { type: { kind: "entity", name: q("Order") }, collection: true } }),
      op({
        name: q("Orders"),
        localName: "Orders",
        bound: false,
        binding: undefined,
        importName: "Orders",
        returnType: {
          type: { kind: "primitive", name: "Decimal" },
          collection: true,
          nullable: true,
        },
      }),
      op({
        name: q("raw"),
        localName: "raw",
        bound: false,
        binding: undefined,
        importName: "raw",
        returnType: {
          type: { kind: "primitive", name: "Stream" },
          collection: false,
          nullable: true,
        },
      }),
    ];
    const plan = planService(model, { service: "s" });
    const text = printModelModule(model, "s", { plan, types: "./s.as" });
    expect(text.slice(text.indexOf("export const ops"), text.indexOf("export default"))).toBe(
      [
        "export const ops = {",
        '  Orders_: { service: "s", operation: "Orders", paramsType: "OrdersParams" } as ODataOperationRef<T.OrdersParams, string[]>,',
        '  raw: { service: "s", operation: "raw", paramsType: "rawParams" } as ODataOperationRef<T.rawParams, unknown>,',
        "  Orders: {",
        '    cancel: { service: "s", operation: "NS.cancel", entitySet: "Orders", paramsType: "OrderCancelParams" } as ODataOperationRef<T.OrderCancelParams, void, Pick<T.Order, "Id">>,',
        '    cancel_: { service: "s", operation: "NS.cancel", entitySet: "Orders", paramsType: "OrderCancelParams_2" } as ODataOperationRef<T.OrderCancelParams_2, void>,',
        "  },",
        "};",
        "",
        "",
      ].join("\n"),
    );
  });

  it("writes an empty ops without a type import when the service has no operation", () => {
    const model = service({
      entityTypes: [entity("A", ["Id"], [prop("Id")])],
      sets: [entitySet("As", "A")],
    });
    const text = printModelModule(model, "s", {
      plan: planService(model, { service: "s" }),
      types: "./s.as",
    });
    expect(text).toContain('import type { ServiceModel } from "@atscript/odata";\n\n');
    expect(text).toContain("export const ops = {};");
    // Without a plan, as before: the model alone.
    expect(printModelModule(model, "s")).not.toContain("ops");
  });
});
