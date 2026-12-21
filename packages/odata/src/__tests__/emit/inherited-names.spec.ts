import { afterAll, describe, expect, it } from "vite-plus/test";

import type { OperationModel, ParameterModel } from "../../edm/model";
import { planService } from "../../emit/plan";
import { printAs } from "../../emit/print-as";
import { entity, entitySet, nav, prop, q, service } from "./builders";
import { compileAs, removeTempDirs } from "./compile";

afterAll(removeTempDirs);

const WHY = "every JavaScript object inherits a member of that name, so no type can declare it";

const parameter = (name: string, nullable: boolean): ParameterModel => ({
  name,
  type: { kind: "primitive", name: "String" },
  collection: false,
  nullable,
  annotations: {},
});

const action = (name: string, ...parameters: ParameterModel[]): OperationModel => ({
  name: q(name),
  localName: name,
  kind: "action",
  httpMethod: "POST",
  bound: false,
  importName: name,
  parameters,
  annotations: {},
});

/** Cars with members named like `Object.prototype`'s, a type keyed by one, and two actions. */
function cars() {
  const model = service({
    version: "v4",
    entityTypes: [
      entity("Car", ["ID"], [prop("ID"), prop("constructor"), prop("label")], {
        navs: [nav("valueOf", "Car"), nav("next", "Car")],
      }),
      entity("Part", ["toString"], [prop("toString"), prop("Name")]),
    ],
    sets: [entitySet("Cars", "Car"), entitySet("Parts", "Part")],
  });
  model.operations = [
    action("Wash", parameter("Soap", false), parameter("toString", true)),
    action("Sell", parameter("constructor", false)),
  ];
  return model;
}

describe("names every JavaScript object inherits", () => {
  const plan = planService(cars(), { service: "s" });
  const iface = (name: string) => plan.interfaces.find((i) => i.name === name);

  it("leave out a property and a navigation, and list them", () => {
    expect(iface("Car")!.props.map((p) => p.name)).toEqual(["ID", "label", "next"]);
    expect(plan.skipped).toEqual(
      expect.arrayContaining([
        { kind: "property", where: "NS.Car/constructor", what: "property", why: WHY },
        { kind: "navigation", where: "NS.Car/valueOf", what: "navigation", why: WHY },
      ]),
    );
  });

  it("leave out the table of a type keyed by one, also when it is selected", () => {
    const listed = {
      kind: "type",
      where: "Parts",
      what: "entity set",
      why: `its key property "toString": ${WHY}`,
    };
    expect(iface("Part")!.annotations).toEqual([]);
    expect(plan.skipped).toContainEqual(listed);

    const selected = planService(cars(), { service: "s", entitySets: ["Parts", "Cars"] });
    expect(selected.interfaces.map((i) => i.name)).not.toContain("Part");
    expect(selected.skipped).toContainEqual(listed);
    const other = planService(cars(), { service: "s", entitySets: ["Cars"] });
    expect(other.skipped).not.toContainEqual(listed);
  });

  it("leave out an optional parameter, and the operation of a required one", () => {
    expect(plan.operations.map((op) => op.operation)).toEqual(["Wash"]);
    expect(iface("WashParams")!.props.map((p) => p.name)).toEqual(["Soap"]);
    expect(plan.skipped).toEqual(
      expect.arrayContaining([
        { kind: "annotation", where: "Wash/toString", what: "parameter", why: WHY },
        {
          kind: "operation",
          where: "Sell",
          what: "operation",
          why: `parameter constructor: ${WHY}`,
        },
      ]),
    );
  });

  it("are in no generated declaration, only in the trailer", async () => {
    const text = printAs(plan);
    const [declarations, trailer] = text.split("// Not expressed in these types");
    expect(declarations).not.toMatch(/\b(?:constructor|toString|valueOf)\b/);
    expect(trailer).toContain(`// - NS.Car/constructor: property (${WHY})`);
    expect((await compileAs({ "svc.as": text })).diagnostics).toEqual([]);
  });
});
