import { readdirSync } from "node:fs";

import { serializeAnnotatedType } from "@atscript/typescript/utils";
import { describe, expect, it } from "vite-plus/test";

import { decodeEntity } from "../../codec";
import { draftAnnotations } from "../../draft/descriptor";
import { draftMachineryTypes } from "../../draft/members";
import type {
  EdmPrimitive,
  EntityTypeModel,
  PropertyModel,
  ServiceModel,
  TypeRef,
} from "../../edm/model";
import { mergeValueHelps } from "../../edm/value-help";
import { buildServiceTypes } from "../../emit/build-types";
import { planService } from "../../emit/plan";
import { pruneModel } from "../../emit/prune-model";
import type { ReadSpec } from "../../protocol";
import { planRead } from "../../query";
import { createODataService } from "../../service";
import { context } from "../codec/helpers";
import { FIXTURES_DIR, parseFixture, valueHelpFixture } from "../edm/helpers";
import { json, scriptedFetch } from "../transport/helpers";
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
} from "./builders";

const FIXTURES = readdirSync(FIXTURES_DIR).filter((file) => file.endsWith(".xml"));

// ---------------------------------------------------------------------------------------------
// Probing a model through the layers that read it

/** The properties of an entity type, inherited ones first. */
function allProperties(model: ServiceModel, type: EntityTypeModel): PropertyModel[] {
  const base = type.baseType ? model.entityTypes[type.baseType] : undefined;
  return [...(base ? allProperties(model, base) : []), ...Object.values(type.properties)];
}

function keyOf(model: ServiceModel, type: EntityTypeModel): string[] {
  if (type.key.length > 0) return type.key;
  const base = type.baseType ? model.entityTypes[type.baseType] : undefined;
  return base ? keyOf(model, base) : [];
}

/** A value of each Edm type as a v2 or v4 payload writes it. */
function wireValue(type: TypeRef, v2: boolean): unknown {
  if (type.kind !== "primitive") return null;
  const values: Partial<Record<EdmPrimitive, unknown>> = {
    String: "text",
    Boolean: true,
    Byte: 7,
    SByte: -7,
    Int16: 16,
    Int32: 32,
    Int64: v2 ? "64" : 64,
    Decimal: v2 ? "12.50" : 12.5,
    Double: v2 ? "1.5" : 1.5,
    Single: v2 ? "2.5" : 2.5,
    Guid: "6f9619ff-8b86-d011-b42d-00c04fc964ff",
    DateTime: "/Date(1700000000000)/",
    DateTimeOffset: v2 ? "/Date(1700000000000+0060)/" : "2023-11-14T22:13:20Z",
    Date: "2023-11-14",
    TimeOfDay: "22:13:20",
    Time: "PT22H13M20S",
    Duration: "P1DT2H",
    Binary: "AQID",
  };
  return values[type.name] ?? null;
}

/** A value of each Edm type as a query takes it (Atscript side). */
function queryValue(type: TypeRef): unknown {
  if (type.kind !== "primitive") return "x";
  if (["Byte", "SByte", "Int16", "Int32", "Int64", "Double", "Single"].includes(type.name))
    return 1;
  if (type.name === "Boolean") return true;
  if (type.name === "Guid") return "6f9619ff-8b86-d011-b42d-00c04fc964ff";
  if (type.name === "Decimal") return "1.5";
  return "x";
}

function outcome(run: () => unknown): unknown {
  try {
    return { ok: run() };
  } catch (error) {
    return { error: `${(error as Error).name}: ${(error as Error).message}` };
  }
}

/** The reads to try on an entity set, taken from the model that will be compared with another. */
function readsOf(model: ServiceModel, entitySetName: string): ReadSpec[] {
  const set = model.entitySets[entitySetName];
  const type = model.entityTypes[set.entityType];
  const props = allProperties(model, type).filter((p) => !p.collection);
  const scalar = props.filter((p) => p.type.kind === "primitive");
  const key = Object.fromEntries(
    keyOf(model, type).map((name) => [name, queryValue(props.find((p) => p.name === name)!.type)]),
  );
  const reads: ReadSpec[] = [
    { entitySet: set.name },
    {
      entitySet: set.name,
      top: 3,
      skip: 2,
      count: true,
      select: scalar.slice(0, 3).map((p) => p.name),
      orderBy: scalar.slice(0, 1).map((p) => ({ path: p.name, desc: true })),
    },
    { entitySet: set.name, search: "abc" },
    { entitySet: set.name, key },
  ];
  for (const p of scalar.slice(0, 4)) {
    reads.push({ entitySet: set.name, filter: { [p.name]: queryValue(p.type) } });
  }
  for (const navigation of Object.keys(type.navigations)) {
    reads.push({ entitySet: set.name, expand: [{ navigation, top: 2 }] });
  }
  return reads;
}

/**
 * Everything the layers above the parser answer for the given entity sets of a model: planned
 * reads, a decoded entity, and a read through the service engine over a scripted `fetch`. Thrown
 * errors are part of the answer.
 */
async function probe(
  model: ServiceModel,
  sets: string[],
  reads: Map<string, ReadSpec[]>,
): Promise<Record<string, unknown>> {
  const ctx = context(model.version);
  const v2 = model.version === "v2";
  const answers: Record<string, unknown> = {};
  for (const name of sets) {
    const set = model.entitySets[name];
    const type = model.entityTypes[set.entityType];
    const wire: Record<string, unknown> = Object.fromEntries(
      allProperties(model, type).map((p) => [p.name, p.collection ? [] : wireValue(p.type, v2)]),
    );
    const envelope = v2
      ? { d: { results: [wire, wire], __count: "2" } }
      : { value: [wire, wire], "@odata.count": 2 };

    // The service engine, once with a count and once without.
    const net = scriptedFetch(json(envelope), json(envelope));
    const engine = createODataService({
      model,
      baseUrl: "https://example.com/svc",
      fetch: net.fetch,
    });
    const read: unknown[] = [];
    for (const count of [true, false]) {
      try {
        read.push({ ok: await engine.read({ entitySet: name, top: 2, count }) });
      } catch (error) {
        read.push({ error: `${(error as Error).name}: ${(error as Error).message}` });
      }
    }
    answers[name] = {
      planned: reads.get(name)!.map((spec) => outcome(() => planRead(spec, model, ctx))),
      decoded: outcome(() => decodeEntity(wire, set.entityType, model, ctx)),
      read,
      called: net.log(),
    };
  }
  return answers;
}

/** The types a model builds, serialized. */
function builtTypes(model: ServiceModel, entitySets?: string[]): Record<string, unknown> {
  const { types } = buildServiceTypes(model, { service: "svc", entitySets });
  return Object.fromEntries(
    Object.entries(types).map(([name, type]) => [name, serializeAnnotatedType(type)]),
  );
}

/** Every reference of a model to one of its own elements that leads nowhere. */
function danglingReferences(model: ServiceModel): string[] {
  const dangling: string[] = [];
  const check = (where: string, type: TypeRef | undefined) => {
    if (!type || type.kind === "primitive") return;
    const record = {
      entity: model.entityTypes,
      complex: model.complexTypes,
      enum: model.enumTypes,
      typeDefinition: model.typeDefinitions,
    }[type.kind];
    if (!Object.hasOwn(record, type.name)) dangling.push(`${where} -> ${type.name}`);
  };
  for (const type of Object.values(model.entityTypes)) {
    if (type.baseType) check(`${type.name} base`, { kind: "entity", name: type.baseType });
  }
  for (const type of Object.values(model.complexTypes)) {
    if (type.baseType) check(`${type.name} base`, { kind: "complex", name: type.baseType });
  }
  for (const type of [...Object.values(model.entityTypes), ...Object.values(model.complexTypes)]) {
    for (const p of Object.values(type.properties)) check(`${type.name}/${p.name}`, p.type);
    for (const n of Object.values(type.navigations)) {
      check(`${type.name}/${n.name}`, { kind: "entity", name: n.target });
    }
  }
  for (const set of [...Object.values(model.entitySets), ...Object.values(model.singletons)]) {
    check(set.name, { kind: "entity", name: set.entityType });
    for (const [path, target] of Object.entries(set.navigationBindings)) {
      if (!Object.hasOwn(model.entitySets, target))
        dangling.push(`${set.name}/${path} -> ${target}`);
    }
  }
  for (const op of model.operations) {
    check(`${op.name} binding`, op.binding?.type);
    check(`${op.name} return`, op.returnType?.type);
    for (const p of op.parameters) check(`${op.name}(${p.name})`, p.type);
    if (op.returnEntitySet !== undefined && !Object.hasOwn(model.entitySets, op.returnEntitySet)) {
      dangling.push(`${op.name} -> ${op.returnEntitySet}`);
    }
  }
  return dangling;
}

/** The paths of every non-empty raw annotation map left in a model. */
function rawAnnotations(value: unknown, path = "", found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) rawAnnotations(item, `${path}[${i}]`, found);
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      const isMap = key === "annotations" && !("type" in (child as object));
      if (isMap && Object.keys(child as object).length > 0) found.push(`${path}.${key}`);
      else if (!isMap) rawAnnotations(child, `${path}.${key}`, found);
    }
  }
  return found;
}

// ---------------------------------------------------------------------------------------------

describe.each(FIXTURES)("pruneModel on %s", (fixture) => {
  const full = parseFixture(fixture).model;
  const allSets = Object.keys(full.entitySets).filter((name) =>
    Object.hasOwn(full.entityTypes, full.entitySets[name].entityType),
  );
  // Those a selection generates: none of the draft machinery's.
  const machinery = draftMachineryTypes(full);
  const appSets = allSets.filter((name) => !machinery.has(full.entitySets[name].entityType));

  it("without the raw annotations, answers every layer like the full model", async () => {
    const pruned = pruneModel(full);
    // Only what the draft steps of a draft-enabled set read stays.
    expect(rawAnnotations(pruned)).toEqual(
      Object.values(full.entitySets)
        .filter((set) => Object.keys(draftAnnotations(set)).length > 0)
        .map((set) => `.entitySets.${set.name}.annotations`),
    );
    expect(pruned.detachedAnnotations).toBeUndefined();

    // The generator: the same plan, down to what it reports as left out, but for the operations
    // it left out, which the pruned model no longer has.
    const fullPlan = planService(full, { service: "svc" });
    expect(planService(pruned, { service: "svc" })).toEqual({
      ...fullPlan,
      skipped: fullPlan.skipped.filter((item) => item.what !== "operation"),
    });
    // The runtime builder: the same types.
    expect(builtTypes(pruned)).toEqual(builtTypes(full));
    // Query, codec and the service engine: the same requests, rows and refusals.
    const reads = new Map(allSets.map((name) => [name, readsOf(pruned, name)]));
    const answers = await probe(pruned, allSets, reads);
    expect(answers).toEqual(await probe(full, allSets, reads));
    if (allSets.length > 0) expect(JSON.stringify(answers)).toContain('"ok"');
  });

  it("is a model like the one the parser gives, less the raw annotations", () => {
    const snapshot = JSON.stringify(full);
    const pruned = pruneModel(full);
    expect(JSON.stringify(full)).toBe(snapshot);
    // Everything but the raw annotations is still there, in the same order.
    const stripped = JSON.parse(snapshot, (key, value: unknown) =>
      key === "detachedAnnotations" ? undefined : value,
    ) as ServiceModel;
    expect(Object.keys(pruned)).toEqual(Object.keys(stripped));
    expect(Object.keys(pruned.entityTypes)).toEqual(Object.keys(full.entityTypes));
    expect(pruned.entitySets).toEqual(
      Object.fromEntries(
        Object.entries(full.entitySets).map(([name, set]) => [
          name,
          { ...set, annotations: draftAnnotations(set) },
        ]),
      ),
    );
    expect(JSON.stringify(pruned).length).toBeLessThanOrEqual(snapshot.length);
    expect(danglingReferences(pruned)).toEqual(danglingReferences(full));
  });

  it.runIf(appSets.length > 0)(
    "limited to entity sets, covers what the types cover and answers alike",
    async () => {
      // The first set alone, then the first and the last together.
      for (const selection of [[appSets[0]], [appSets[0], appSets.at(-1)!]]) {
        const pruned = pruneModel(full, { entitySets: selection });
        const plan = planService(full, { service: "svc", entitySets: selection });

        // The same closure as the generated types.
        const sources = (kind: string) =>
          [...plan.aliases, ...plan.interfaces]
            .filter((d) => d.source.kind === kind)
            .map((d) => d.source.name)
            .toSorted();
        expect(Object.keys(pruned.entityTypes).toSorted()).toEqual(sources("entityType"));
        expect(Object.keys(pruned.complexTypes).toSorted()).toEqual(sources("complexType"));
        expect(Object.keys(pruned.enumTypes).toSorted()).toEqual(sources("enumType"));
        const tables = plan.interfaces.flatMap((i) =>
          i.annotations
            .filter((a) => a.key === "db.table")
            .map((a) => a.args[0])
            .flatMap((arg) => (arg?.type === "string" ? [arg.value] : [])),
        );
        expect(Object.keys(pruned.entitySets).toSorted()).toEqual(tables.toSorted());
        for (const name of selection) expect(Object.keys(pruned.entitySets)).toContain(name);

        // A model in its own right.
        expect(danglingReferences(pruned)).toEqual([]);
        const again = planService(pruned, { service: "svc" });
        expect(again.aliases).toEqual(plan.aliases);
        expect(again.interfaces).toEqual(plan.interfaces);
        expect(builtTypes(pruned)).toEqual(builtTypes(full, selection));

        // Reads of the sets it holds, written from what it knows, answer as on the full model.
        const sets = Object.keys(pruned.entitySets);
        const reads = new Map(sets.map((name) => [name, readsOf(pruned, name)]));
        expect(await probe(pruned, sets, reads)).toEqual(await probe(full, sets, reads));
      }
    },
  );
});

describe("pruneModel", () => {
  const noted = { "@Some.Vocabulary.Term": "raw" };
  const model = (): ServiceModel => ({
    ...service({
      version: "v4",
      enumTypes: [
        { ...enumeration("Status", [{ name: "Open", label: "Open" }]), annotations: noted },
        enumeration("Unused", ["X"]),
      ],
      complexTypes: [
        {
          ...complex("Address", [prop("City", "String", { annotations: noted })]),
          annotations: noted,
        },
        complex("Spare", [prop("X")]),
      ],
      typeDefinitions: [
        {
          name: q("Code"),
          localName: "Code",
          underlyingType: "String",
          maxLength: 4,
          annotations: noted,
        },
        { name: q("Idle"), localName: "Idle", underlyingType: "String", annotations: {} },
      ],
      entityTypes: [
        entity(
          "Order",
          ["Id"],
          [
            prop("Id", "String", { label: "Order", annotations: noted }),
            prop("annotations", "String", { label: "A property that happens to be called so" }),
            prop("Status", enumRef("Status")),
            prop("ShipTo", complexRef("Address")),
            prop("Code", { kind: "typeDefinition", name: q("Code") }),
            prop("Amount", "Decimal", { unit: { kind: "currency", path: "Currency" } }),
            prop("Currency", "String", {
              valueLists: [
                {
                  collectionPath: "Currencies",
                  searchSupported: true,
                  parameters: [
                    { kind: "Out", localProperty: "Currency", valueListProperty: "Code" },
                  ],
                },
              ],
            }),
          ],
          {
            label: "Order",
            annotations: noted,
            navs: [
              {
                ...nav("Items", "Item", {
                  collection: true,
                  dependent: "target",
                  constraints: [["Id", "Order"]],
                }),
                annotations: noted,
              },
              // Served by two entity sets and bound to neither: no relation leads to Note.
              nav("Notes", "Note", { collection: true }),
            ],
          },
        ),
        entity("Item", ["Order", "Pos"], [prop("Order"), prop("Pos")]),
        entity("Note", ["Id"], [prop("Id")]),
        entity("Currency", ["Code"], [prop("Code")]),
      ],
      sets: [
        {
          ...entitySet("Orders", "Order", { nonSortable: ["Amount"] }, { label: "Orders" }),
          navigationBindings: { Items: "Items" },
          annotations: noted,
        },
        entitySet("Items", "Item"),
        entitySet("Notes", "Note"),
        entitySet("OldNotes", "Note"),
        entitySet("Currencies", "Currency"),
      ],
      singletons: [
        {
          name: "LastOrder",
          entityType: q("Order"),
          navigationBindings: { Notes: "Notes" },
          annotations: noted,
        },
        { name: "LastNote", entityType: q("Note"), navigationBindings: {}, annotations: {} },
      ],
    }),
    annotations: noted,
    detachedAnnotations: { [`${q("Order")}/Id`]: { valueLists: [], annotations: noted } },
    operations: [
      {
        name: q("Close"),
        localName: "Close",
        kind: "action",
        httpMethod: "POST",
        bound: true,
        binding: { type: { kind: "entity", name: q("Order") }, collection: false },
        parameters: [
          { ...prop("Reason", { kind: "typeDefinition", name: q("Code") }), annotations: noted },
        ],
        annotations: noted,
      },
      {
        name: q("Annotate"),
        localName: "Annotate",
        kind: "action",
        httpMethod: "POST",
        bound: true,
        binding: { type: { kind: "entity", name: q("Note") }, collection: false },
        parameters: [],
        annotations: {},
      },
      {
        name: q("Latest"),
        localName: "Latest",
        kind: "function",
        httpMethod: "GET",
        bound: false,
        importName: "Latest",
        parameters: [],
        returnType: {
          type: { kind: "entity", name: q("Order") },
          collection: true,
          nullable: false,
        },
        returnEntitySet: "Orders",
        annotations: {},
      },
      {
        name: q("Ping"),
        localName: "Ping",
        kind: "function",
        httpMethod: "GET",
        bound: false,
        importName: "Ping",
        parameters: [],
        returnType: {
          type: { kind: "primitive", name: "String" },
          collection: false,
          nullable: false,
        },
        annotations: {},
      },
    ],
  });

  it("drops every raw annotation map and nothing else by default", () => {
    const full = model();
    const pruned = pruneModel(full);
    // Only what the draft steps of a draft-enabled set read stays.
    expect(rawAnnotations(pruned)).toEqual(
      Object.values(full.entitySets)
        .filter((set) => Object.keys(draftAnnotations(set)).length > 0)
        .map((set) => `.entitySets.${set.name}.annotations`),
    );
    expect("detachedAnnotations" in pruned).toBe(false);
    expect(rawAnnotations(full).length).toBeGreaterThan(8);

    const order = pruned.entityTypes[q("Order")];
    // Normalized facts stay: labels, units, value lists, capabilities, bindings.
    expect(order.label).toBe("Order");
    expect(order.properties.Id).toEqual({
      ...full.entityTypes[q("Order")].properties.Id,
      annotations: {},
    });
    expect(order.properties.Amount.unit).toEqual({ kind: "currency", path: "Currency" });
    expect(order.properties.Currency.valueLists).toEqual(
      full.entityTypes[q("Order")].properties.Currency.valueLists,
    );
    expect(order.navigations.Items.constraints).toEqual([
      { property: "Id", referencedProperty: "Order" },
    ]);
    expect(pruned.entitySets.Orders.capabilities).toEqual(full.entitySets.Orders.capabilities);
    expect(pruned.entitySets.Orders.label).toBe("Orders");
    expect(pruned.enumTypes[q("Status")].members).toEqual([{ name: "Open", label: "Open" }]);
    expect(pruned.typeDefinitions[q("Code")].maxLength).toBe(4);
    expect(pruned.operations.map((op) => op.localName)).toEqual([
      "Close",
      "Annotate",
      "Latest",
      "Ping",
    ]);
    // A property is not mistaken for an annotation map because of its name.
    expect(order.properties.annotations.label).toBe("A property that happens to be called so");
    expect(Object.keys(order.properties)).toEqual(
      Object.keys(full.entityTypes[q("Order")].properties),
    );
  });

  it("limits the model to the closure of the selected entity sets", () => {
    const pruned = pruneModel(model(), { entitySets: ["Orders"] });
    // Order → Item (to-many relation), Status, Address, Currency (value help); nothing leads to
    // Note, whose sets Order's navigation binds none of.
    expect(Object.keys(pruned.entitySets)).toEqual(["Orders", "Items", "Currencies"]);
    expect(Object.keys(pruned.entityTypes)).toEqual([q("Order"), q("Item"), q("Currency")]);
    expect(Object.keys(pruned.complexTypes)).toEqual([q("Address")]);
    expect(Object.keys(pruned.enumTypes)).toEqual([q("Status")]);
    // What led out of the closure is gone with it.
    expect(Object.keys(pruned.entityTypes[q("Order")].navigations)).toEqual(["Items"]);
    expect(pruned.entitySets.Orders.navigationBindings).toEqual({ Items: "Items" });
    expect(pruned.singletons).toEqual({
      LastOrder: {
        name: "LastOrder",
        entityType: q("Order"),
        navigationBindings: {},
        annotations: {},
      },
    });
    // A type definition stays while something uses it; an operation while all it names is there.
    expect(Object.keys(pruned.typeDefinitions)).toEqual([q("Code")]);
    expect(pruned.operations.map((op) => op.localName)).toEqual(["Close", "Latest", "Ping"]);
    expect(danglingReferences(pruned)).toEqual([]);
    expect(pruned.version).toBe("v4");
    expect(pruned.container).toBe(q("Container"));
  });

  it("refuses an entity set the service does not have, like planService", () => {
    expect(() => pruneModel(model(), { entitySets: ["Ordrs"] })).toThrow(
      'Entity set "Ordrs" is not part of service',
    );
  });

  it("gives plain JSON that survives a round trip", () => {
    const pruned = pruneModel(model(), { entitySets: ["Orders"] });
    expect(JSON.parse(JSON.stringify(pruned))).toEqual(pruned);
  });
});

/** The key of a value-help service of the RAP fixture. */
const key = (service: string) => `../../../../srvd_f4/sap/${service}/0001`;

describe("pruneModel with value-help services", () => {
  const { model, documents } = valueHelpFixture();
  const merged = mergeValueHelps(model, documents);

  it("keeps the value-help services the types bind, each cut to the bound sets", () => {
    const pruned = pruneModel(merged);
    expect(Object.keys(pruned.valueHelpServices!)).toEqual(Object.keys(merged.valueHelpServices!));
    const country = pruned.valueHelpServices![key("zdemo_country_vh")]!;
    expect(country.path).toBe(merged.valueHelpServices![key("zdemo_country_vh")]!.path);
    expect(country.model).toEqual(
      pruneModel(merged.valueHelpServices![key("zdemo_country_vh")]!.model),
    );
    expect(pruneModel(merged, { entitySets: ["Orders"] }).valueHelpServices).toEqual(
      pruned.valueHelpServices,
    );
    const carrier = Object.values(pruned.entityTypes)[0]!.properties.Carrier!;
    expect(carrier).not.toHaveProperty("valueListReferenceProblem");
  });

  it("drops a value-help service no value help binds", () => {
    const copy = structuredClone(merged);
    const order = Object.values(copy.entityTypes)[0]!;
    order.properties.Region!.valueLists = [];
    expect(Object.keys(pruneModel(copy).valueHelpServices!)).not.toContain(key("zdemo_region_vh"));
    for (const prop of Object.values(order.properties)) prop.valueLists = [];
    expect(pruneModel(copy)).not.toHaveProperty("valueHelpServices");
  });
});
