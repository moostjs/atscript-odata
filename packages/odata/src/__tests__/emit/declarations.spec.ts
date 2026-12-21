import { readdirSync } from "node:fs";

import { describe, expect, it } from "vite-plus/test";

import type { OperationModel, ServiceModel } from "../../edm/model";
import { mergeValueHelps } from "../../edm/value-help";
import { planService } from "../../emit/plan";
import { pruneModel } from "../../emit/prune-model";
import type { PlanInterface } from "../../emit/types";
import { FIXTURES_DIR, parseFixture, valueHelpFixture } from "../edm/helpers";
import { entity, entitySet, nav, prop, q, service, valueList } from "./builders";

/** The plan of a selection, of the full model and of the model pruned to it, as JSON brings it. */
function plans(model: ServiceModel, entitySets: string[]) {
  const pruned = JSON.parse(JSON.stringify(pruneModel(model, { entitySets }))) as ServiceModel;
  const declared = (of: ServiceModel, sets: string[]) => {
    const { aliases, interfaces, operations } = planService(of, { service: "s", entitySets: sets });
    return { aliases, interfaces, operations };
  };
  // The draft machinery's sets, which a selection may name, are in no pruned model.
  const kept = entitySets.filter((name) => Object.hasOwn(pruned.entitySets, name));
  return { full: declared(model, entitySets), pruned: declared(pruned, kept), model: pruned };
}

const names = (plan: { interfaces: { name: string }[] }) => plan.interfaces.map((i) => i.name);

/** Whether the dictionary `Country` has a label. */
const labelled = (plan: { interfaces: PlanInterface[] }) =>
  plan.interfaces
    .find((i) => i.name === "Country")!
    .props.some((p) => p.annotations.some((a) => a.key === "ui.dict.label"));

describe("a pruned model plans to the declarations of the full one", () => {
  const fixtures = readdirSync(FIXTURES_DIR).filter((name) => name.endsWith(".xml"));

  it.each(fixtures)("for every single entity set of %s", (name) => {
    const { model } = parseFixture(name);
    for (const set of Object.keys(model.entitySets)) {
      const { full, pruned } = plans(model, [set]);
      expect(pruned).toEqual(full);
    }
  });

  it("for one of several entity sets of a type", () => {
    const model = service({
      entityTypes: [entity("Order", ["Id"], [prop("Id")])],
      sets: [entitySet("OpenOrders", "Order"), entitySet("ClosedOrders", "Order")],
    });
    const { full, pruned, model: kept } = plans(model, ["OpenOrders"]);
    expect(names(full)).toEqual(["Order", "OpenOrders"]);
    expect(pruned).toEqual(full);
    expect(kept.declarations).toEqual({ shared: [q("Order")] });
    // With all of them there is nothing to tell.
    expect(plans(model, ["OpenOrders", "ClosedOrders"]).model).not.toHaveProperty("declarations");
  });

  it("for a type whose name another schema or a type outside the selection has too", () => {
    const model = service({
      entityTypes: [
        entity("Order", ["Id"], [prop("Id")]),
        entity("Order", ["Id"], [prop("Id")], { namespace: "Other" }),
        entity("Archive", ["Id"], [prop("Id")]),
        entity("Item", ["Id"], [prop("Id")]),
      ],
      sets: [
        entitySet("Orders", "Order"),
        entitySet("OtherOrders", "Other.Order"),
        entitySet("Archive", "Item"),
        entitySet("Items", "Item"),
      ],
    });
    const { full, pruned, model: kept } = plans(model, ["Orders", "Archive"]);
    expect(names(full)).toEqual(["NS_Order", "Item", "ArchiveSet"]);
    expect(pruned).toEqual(full);
    expect(kept.declarations).toEqual({
      names: { [q("Order")]: "NS_Order", Archive: "ArchiveSet" },
      shared: [q("Item")],
    });
  });

  it("for an operation whose form another one outside the selection has the name of", () => {
    const release = (type: string): OperationModel => ({
      name: q("Release"),
      localName: "Release",
      kind: "action",
      httpMethod: "POST",
      bound: true,
      binding: { type: { kind: "entity", name: type }, collection: false },
      parameters: [],
      annotations: {},
    });
    const model = service({
      version: "v4",
      entityTypes: [
        entity("Order", ["Id"], [prop("Id")]),
        // Its interface has the name the form of `Release` would have.
        entity("OrderReleaseParams", ["Id"], [prop("Id")]),
      ],
      sets: [entitySet("Orders", "Order"), entitySet("Releases", "OrderReleaseParams")],
    });
    model.operations = [release(q("Order"))];
    const { full, pruned } = plans(model, ["Orders"]);
    expect(full.operations.map((op) => op.type)).toEqual(["OrderReleaseParams_2"]);
    expect(pruned).toEqual(full);
  });

  it("for a dictionary only a type outside the selection reads a text of", () => {
    const code = (name: string, text?: string) =>
      prop(name, "String", {
        ...(text ? { text: { path: text } } : {}),
        valueLists: [
          valueList("Countries", [
            { kind: "InOut", localProperty: name, valueListProperty: "Code" },
          ]),
        ],
      });
    const model = service({
      version: "v4",
      entityTypes: [
        entity("Country", ["Code"], [prop("Code"), prop("Region"), prop("Title")]),
        entity("Order", ["Id"], [prop("Id"), code("Country")]),
        entity("Trip", ["Id"], [prop("Id"), code("Country", "to/Title")], {
          navs: [nav("to", "Country")],
        }),
      ],
      sets: [
        entitySet("Countries", "Country"),
        entitySet("Orders", "Order"),
        entitySet("Trips", "Trip"),
      ],
    });
    const orders = plans(model, ["Orders"]);
    expect(orders.pruned).toEqual(orders.full);
    expect(labelled(orders.full)).toBe(false);
    const trips = plans(model, ["Orders", "Trips"]);
    expect(trips.pruned).toEqual(trips.full);
    expect(labelled(trips.full)).toBe(true);
  });

  it("for a value-help service, named in the plan of the service it serves", () => {
    const { model, documents } = valueHelpFixture();
    const merged = mergeValueHelps(model, documents);
    // The value-help type takes the name of a type of the service.
    const [key, country] = Object.entries(merged.valueHelpServices!).find(([name]) =>
      name.includes("country_vh"),
    )!;
    const [type] = Object.values(country.model.entityTypes);
    const [set] = Object.values(country.model.entitySets);
    country.model.entitySets.Second = { ...set!, name: "Second" };
    const clash = entity(type!.localName, ["Id"], [prop("Id")]);
    merged.entityTypes[clash.name] = clash;

    const { full, pruned, model: kept } = plans(merged, ["Orders"]);
    expect(names(full)).not.toContain(type!.localName);
    expect(pruned).toEqual(full);
    const { declarations } = kept.valueHelpServices![key]!.model;
    expect(declarations?.shared).toEqual([type!.name]);
    expect(declarations?.names?.[type!.name]).toBe(
      full.interfaces.find((i) => i.source.name === type!.name)!.name,
    );
  });
});
