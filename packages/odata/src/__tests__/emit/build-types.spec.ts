import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  annotate,
  serializeAnnotatedType,
  userTextOf,
  type TAtscriptAnnotatedType,
  type TSerializeOptions,
} from "@atscript/typescript/utils";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { mergeValueHelps } from "../../edm/value-help";
import { annotate as planAnnotation } from "../../emit/annotations";
import { buildServiceTypes, buildTypes } from "../../emit/build-types";
import { planService } from "../../emit/plan";
import { printAs } from "../../emit/print-as";
import type { PlanType, ServicePlan } from "../../emit/types";
import { FIXTURES_DIR, parseFixture, valueHelpFixture } from "../edm/helpers";
import { compileAs, removeTempDirs, type Compiled } from "./compile";
import { edgeCases } from "./edge-cases";
import { showcase } from "./showcase";

type Node = TAtscriptAnnotatedType & {
  type: {
    kind: string;
    designType?: string;
    tags: Set<string>;
    props?: Map<string, Node>;
    of?: Node;
    items?: Node[];
    value?: unknown;
  };
};
type Types = Record<string, Node>;

const metadataOf = (node: TAtscriptAnnotatedType) =>
  node.metadata as unknown as Map<string, unknown>;

/**
 * What the comparison serializes with: references stripped, shallow targets, full targets (a
 * foreign key's table, a navigation's), and targets of targets.
 */
const VARIANTS: [string, TSerializeOptions][] = [
  ["without references", {}],
  ["with shallow reference targets", { refDepth: 0.5 }],
  ["with reference targets", { refDepth: 1 }],
  ["with reference targets and their shallow targets", { refDepth: 1.5 }],
  ["with two levels of reference targets", { refDepth: 2 }],
];

function serialized(types: Record<string, TAtscriptAnnotatedType>, names: string[]) {
  const out = new Map<string, string>();
  for (const [variant, options] of VARIANTS) {
    for (const name of names) {
      out.set(`${variant}: ${name}`, JSON.stringify(serializeAnnotatedType(types[name], options)));
    }
  }
  return out;
}

interface Case {
  name: string;
  plan: ServicePlan;
  names: string[];
  built: Types;
  /** The built types serialized before any compiled module is loaded (see below). */
  early: Map<string, string>;
}

function prepare(name: string, plan: ServicePlan): Case {
  const names = [...plan.aliases, ...plan.interfaces].map((d) => d.name);
  const built = buildTypes(plan) as Types;
  return { name, plan, names, built, early: serialized(built, names) };
}

/**
 * A plan `planService` does not produce today, with the type expressions and annotation mixes the
 * plan types allow: the builder follows the plan, not the planner's current habits.
 */
function handWritten(): ServicePlan {
  const plan = planService(showcase(), { service: "sales" });
  const source = { kind: "enumType", name: "NS.HandWritten" } as const;
  const pq: PlanType = { kind: "union", literals: ["P", "Q"] };
  const order = plan.interfaces.find((i) => i.name === "SalesOrder")!;
  // An annotation of its own over the one its primitive implies.
  order.props
    .find((p) => p.name === "Reason_fc")!
    .annotations.unshift(planAnnotation("expect.max", 7));
  order.props.push(
    {
      name: "Inline",
      optional: true,
      type: pq,
      annotations: [planAnnotation("meta.label", "Inline")],
    },
    { name: "One", optional: false, type: { kind: "union", literals: ["P"] }, annotations: [] },
    { name: "InlineMany", optional: true, type: { kind: "array", of: pq }, annotations: [] },
    {
      name: "Customers",
      optional: true,
      type: { kind: "array", of: { kind: "ref", name: "Customer", path: ["Customer"] } },
      annotations: [planAnnotation("meta.label", "Customers")],
    },
    {
      name: "Statuses",
      optional: true,
      type: { kind: "array", of: { kind: "ref", name: "Status" } },
      annotations: [planAnnotation("ui.literalLabel", "Closed", "Closed order")],
    },
    {
      name: "OwnStatus",
      optional: true,
      type: { kind: "ref", name: "Status" },
      annotations: [planAnnotation("ui.literalLabel", "Closed", "Closed order")],
    },
    {
      name: "Street",
      optional: true,
      type: { kind: "ref", name: "Customer", path: ["Address", "Street"] },
      annotations: [],
    },
    { name: "Day", optional: true, type: { kind: "ref", name: "Day" }, annotations: [] },
    { name: "Days", optional: true, type: { kind: "ref", name: "Days" }, annotations: [] },
    {
      name: "Matrix",
      optional: true,
      type: {
        kind: "array",
        of: { kind: "array", of: { kind: "primitive", name: "string.uuid" } },
      },
      annotations: [],
    },
  );
  plan.aliases.push(
    {
      name: "Day",
      annotations: [
        planAnnotation("expect.pattern", "^2", "", "Not this millennium"),
        planAnnotation("meta.label", "Day"),
      ],
      type: { kind: "primitive", name: "string.day" },
      source,
    },
    {
      name: "Days",
      annotations: [planAnnotation("meta.label", "Days")],
      type: { kind: "array", of: { kind: "primitive", name: "string.day" } },
      source,
    },
  );
  return plan;
}

/**
 * Built while the file is collected, so before any compiled module ran in this worker: a compiled
 * module registers the reference behaviour of every annotation of every plugin (`$ak`, `$nr`),
 * and the builder has to get by with its own registration.
 */
const CASES: Case[] = [
  prepare("the showcase model", planService(showcase(), { service: "sales" })),
  prepare("the edge cases model", planService(edgeCases(), { service: "edge" })),
  prepare("a hand-written plan", handWritten()),
  ...readdirSync(FIXTURES_DIR)
    .filter((file) => file.endsWith(".xml"))
    .map((file) => prepare(file, planService(parseFixture(file).model, { service: "fixture" }))),
  (() => {
    const { model, documents } = valueHelpFixture();
    const merged = mergeValueHelps(model, documents);
    return prepare("value-helps/orders.xml merged", planService(merged, { service: "orders" }));
  })(),
];

/** What the runtime knew about user-facing text once the builder had run, and no compiled module. */
const USER_TEXT = Object.fromEntries(
  ["meta.label", "meta.description", "ui.literalLabel"].map((key) => [key, userTextOf(key)]),
);

/** Every type reference an annotation value holds (the compiler stores a function per reference). */
function targetsIn(value: unknown, out: TAtscriptAnnotatedType[] = []): TAtscriptAnnotatedType[] {
  if (typeof value === "function") out.push((value as () => TAtscriptAnnotatedType)());
  else if (Array.isArray(value)) for (const item of value) targetsIn(item, out);
  else if (value && typeof value === "object") {
    for (const item of Object.values(value)) targetsIn(item, out);
  }
  return out;
}

/**
 * Walks two type graphs side by side and checks they share objects alike: whenever the compiled
 * graph reaches one node (or one type definition) by two routes, so does the built one, and the
 * reverse. Property order, references and the types annotations point to are part of the graph.
 * Returns the number of nodes paired.
 */
function expectSameGraph(compiled: Types, built: Types, names: string[]): number {
  const toBuilt = new Map<object, object>();
  const toCompiled = new Map<object, object>();
  const pair = (where: string, c: object, b: object): boolean => {
    if (toBuilt.has(c) || toCompiled.has(b)) {
      if (toBuilt.get(c) !== b || toCompiled.get(b) !== c) {
        throw new Error(`${where}: the built graph shares this object differently`);
      }
      return false;
    }
    toBuilt.set(c, b);
    toCompiled.set(b, c);
    return true;
  };

  const queue: [string, Node, Node][] = names.map((name) => [name, compiled[name], built[name]]);
  let nodes = 0;
  for (let next = queue.pop(); next; next = queue.pop()) {
    const [where, c, b] = next;
    if (!pair(where, c, b)) continue;
    nodes++;
    expect(b.id, `${where}: id`).toBe(c.id);
    expect(b.type.kind, `${where}: kind`).toBe(c.type.kind);
    if (pair(`${where}: type definition`, c.type, b.type)) {
      expect([...(b.type.props?.keys() ?? [])], `${where}: properties`).toEqual([
        ...(c.type.props?.keys() ?? []),
      ]);
      for (const [name, prop] of c.type.props ?? []) {
        queue.push([`${where}.${name}`, prop, b.type.props!.get(name)!]);
      }
      if (c.type.of) queue.push([`${where}[]`, c.type.of, b.type.of!]);
      expect(b.type.items?.length, `${where}: items`).toBe(c.type.items?.length);
      for (const [i, item] of (c.type.items ?? []).entries()) {
        queue.push([`${where}|${i}`, item, b.type.items![i]]);
      }
    }
    expect(b.ref?.field, `${where}: ref field`).toBe(c.ref?.field);
    if (c.ref) queue.push([`${where} → ref`, c.ref.type() as Node, b.ref!.type() as Node]);
    expect([...metadataOf(b).keys()], `${where}: annotation keys`).toEqual([
      ...metadataOf(c).keys(),
    ]);
    for (const [key, value] of metadataOf(c)) {
      const targets = targetsIn(value);
      const builtTargets = targetsIn(metadataOf(b).get(key));
      expect(builtTargets.length, `${where} @${key}`).toBe(targets.length);
      for (const [i, target] of targets.entries()) {
        queue.push([`${where} @${key}`, target as Node, builtTargets[i] as Node]);
      }
    }
  }
  return nodes;
}

/** Every node reachable from the types, through properties, items, references and annotations. */
function reachable(types: Types): Set<Node> {
  const seen = new Set<Node>();
  const queue = Object.values(types);
  for (let node = queue.pop(); node; node = queue.pop()) {
    if (seen.has(node)) continue;
    seen.add(node);
    queue.push(...(node.type.props?.values() ?? []), ...(node.type.items ?? []));
    if (node.type.of) queue.push(node.type.of);
    if (node.ref) queue.push(node.ref.type() as Node);
    for (const value of metadataOf(node).values()) queue.push(...(targetsIn(value) as Node[]));
  }
  return seen;
}

/** Values of every kind a property may take or refuse: wrong types, long texts, bad formats. */
const CANDIDATES: unknown[] = [
  "a",
  "A",
  "",
  "x".repeat(300),
  "EUR",
  "eur",
  "2024-01-31",
  "31/01/2024",
  // A day that does not exist, and the last of February in a leap year.
  "2024-02-30",
  "2023-02-29",
  "2024-02-29",
  "yesterday",
  "2024-01-31T10:00:00Z",
  "2024-01-31 10:00",
  "23:59:59",
  "24:00:00",
  "P1DT2H30M",
  "P",
  "6f9619ff-8b86-d011-b42d-00c04fc964ff",
  "not-a-guid",
  "12.50",
  "-0.001",
  "1e5",
  "12,50",
  // A long's text, and one beyond int64.
  "9007199254740993",
  "9223372036854775808",
  0,
  1,
  -1,
  1.5,
  255,
  256,
  40000,
  3e9,
  2 ** 60,
  1700000000000,
  true,
  null,
  {},
  [],
  ["a"],
  ["2024-01-31"],
  ["2024-02-30"],
  [1],
  [{}],
];

interface Verdict {
  ok: boolean;
  errors: unknown;
}

function verdict(type: TAtscriptAnnotatedType, value: unknown): Verdict {
  const validator = type.validator();
  const ok = validator.validate(value, true);
  return { ok, errors: validator.errors };
}

describe.each(CASES)("types built at runtime from $name", ({ plan, names, built, early }) => {
  let compiled: Compiled;
  let types: Types;

  beforeAll(async () => {
    compiled = await compileAs({ "model.as": printAs(plan) });
    types = (await compiled.load("model.as")) as Types;
  });
  afterAll(removeTempDirs);

  it("are the declarations of the plan, by name and in plan order", () => {
    expect(compiled.diagnostics).toEqual([]);
    expect(Object.keys(built)).toEqual(names);
    for (const name of names) {
      expect(built[name].id, name).toBe(name);
      expect(types[name].id, name).toBe(name);
      // The one difference from a compiled module: it declares a class per type, with a static
      // `toJsonSchema`; the builder returns plain nodes. Nothing serialized or validated
      // depends on it.
      expect([typeof types[name], "toJsonSchema" in types[name]], name).toEqual(["function", true]);
      expect([typeof built[name], "toJsonSchema" in built[name]], name).toEqual(["object", false]);
    }
  });

  it.each(VARIANTS)("serialize like the compiled types, %s", (variant, options) => {
    for (const name of names) {
      const expected = serializeAnnotatedType(types[name], options);
      const actual = serializeAnnotatedType(built[name], options);
      expect(actual, name).toEqual(expected);
      // Key order too: properties, annotations.
      expect(JSON.stringify(actual), name).toBe(JSON.stringify(expected));
      // The builder's own registration of annotation behaviour was enough.
      expect(early.get(`${variant}: ${name}`), name).toBe(JSON.stringify(expected));
    }
  });

  it("share nodes and type definitions the way the compiled types do", () => {
    const nodes = expectSameGraph(types, built, names);
    expect(nodes).toBeGreaterThanOrEqual(names.length);
  });

  it("refer to the built types themselves, never to copies", () => {
    const own = new Set<TAtscriptAnnotatedType>(Object.values(built));
    const nodes = reachable(built);
    let references = 0;
    for (const node of nodes) {
      const targets = node.ref ? [node.ref.type()] : [];
      for (const value of metadataOf(node).values()) targets.push(...targetsIn(value));
      for (const target of targets) {
        references++;
        // Also for a chain reference: it names the interface whose property it takes.
        expect(own.has(target), `reference to ${target.id}`).toBe(true);
      }
    }
    const planned = plan.interfaces.flatMap((i) => i.props).filter((p) => refersTo(p.type));
    expect(references).toBeGreaterThanOrEqual(planned.length);
    // Nothing of the compiled module is reachable from them.
    const compiledNodes = reachable(types);
    for (const node of nodes) expect(compiledNodes.has(node)).toBe(false);
  });

  it("validate like the compiled types", () => {
    let samples = 0;
    for (const iface of plan.interfaces) {
      const builtProps = built[iface.name].type.props!;
      const compiledProps = types[iface.name].type.props!;
      const valid: Record<string, unknown> = {};
      const invalid = new Map<string, unknown>();
      let complete = true;
      for (const [name, prop] of builtProps) {
        let accepted = false;
        for (const candidate of CANDIDATES) {
          const actual = verdict(prop, candidate);
          expect(actual, `${iface.name}.${name} = ${JSON.stringify(candidate)}`).toEqual(
            verdict(compiledProps.get(name)!, candidate),
          );
          if (actual.ok && !accepted) {
            valid[name] = candidate;
            accepted = true;
          }
          if (!actual.ok && !invalid.has(name)) invalid.set(name, candidate);
        }
        if (!accepted && !prop.optional) complete = false;
      }

      const whole = (value: unknown, expected?: boolean) => {
        const actual = verdict(built[iface.name], value);
        expect(actual, `${iface.name}: ${JSON.stringify(value)}`).toEqual(
          verdict(types[iface.name], value),
        );
        if (expected !== undefined) expect(actual.ok, JSON.stringify(value)).toBe(expected);
      };
      whole(valid, complete ? true : undefined);
      whole("a", false);
      for (const [name, prop] of builtProps) {
        if (!prop.optional) {
          const { [name]: _, ...missing } = valid;
          whole(missing, false);
        }
        if (invalid.has(name)) whole({ ...valid, [name]: invalid.get(name) }, false);
      }
      if (complete) samples++;
    }
    // An interface has a valid sample when its required properties all take a scalar: most do.
    expect(samples).toBeGreaterThanOrEqual(plan.interfaces.length * 0.75);
  });

  it("build afresh on every call, leaving earlier builds as they were", () => {
    const again = buildTypes(plan) as Types;
    const first = serialized(built, names);
    expect(first).toEqual(early);
    expect(serialized(again, names)).toEqual(early);
    const before = reachable(built);
    for (const node of reachable(again)) expect(before.has(node)).toBe(false);
  });
});

function refersTo(type: PlanType): boolean {
  return type.kind === "ref" || (type.kind === "array" && refersTo(type.of));
}

const order = (p: ServicePlan) => p.interfaces.find((i) => i.name === "SalesOrder")!;

describe("types built at runtime from the showcase model", () => {
  const { types, plan } = buildServiceTypes(showcase(), { service: "sales" });
  const built = types as Types;
  const prop = (type: string, name: string): Node => {
    const found = built[type].type.props?.get(name);
    if (!found) throw new Error(`${type}.${name} was not built`);
    return found;
  };

  it("plans the service the way planService does", () => {
    expect(plan).toEqual(planService(showcase(), { service: "sales" }));
  });

  it("registers the user-facing texts of the annotations it writes", () => {
    expect(USER_TEXT).toEqual({
      "meta.label": true,
      "meta.description": true,
      "ui.literalLabel": ["label"],
    });
  });

  it("links foreign keys to the property they refer to", () => {
    const soldTo = prop("SalesOrder", "SoldTo");
    expect(soldTo.ref?.type()).toBe(built.Customer);
    expect(soldTo.ref?.field).toBe("Customer");
    expect(soldTo.type).toBe(prop("Customer", "Customer").type);
    expect(soldTo.optional).toBe(true);
    // Its own annotations, then what the referred property passes on; the key stays behind.
    expect(Object.fromEntries(metadataOf(soldTo))).toEqual({
      "meta.label": "Sold-to party",
      "expect.maxLength": { length: 10 },
      "normalize.uppercase": true,
      "db.writable.create": true,
      "db.rel.FK": "to_Customer",
    });
    expect(metadataOf(prop("Customer", "Customer")).get("meta.id")).toBe(true);

    // A chain of foreign keys: ScheduleLine → SalesOrderItem → SalesOrder.
    const line = prop("ScheduleLine", "SalesOrder");
    expect(line.ref?.type()).toBe(built.SalesOrderItem);
    expect(line.type).toBe(prop("SalesOrder", "SalesOrder").type);
    expect(metadataOf(line).get("meta.id")).toBe(true);
  });

  it("carries the write lifecycle as a compiled type does: a scalar, a complex value, a collection", () => {
    expect(metadataOf(prop("SalesOrder", "Reason")).get("db.writable.update")).toBe(true);
    expect(metadataOf(prop("Customer", "Address")).get("db.writable.create")).toBe(true);
    expect(metadataOf(prop("Customer", "Tags")).get("db.writable.update")).toBe(true);
  });

  it("links navigations, complex types, enumerations and value helps", () => {
    expect(prop("SalesOrder", "to_Customer").ref?.type()).toBe(built.Customer);
    expect(prop("SalesOrder", "to_Customer").type).toBe(built.Customer.type);
    expect(prop("Customer", "to_Orders").type.of?.ref?.type()).toBe(built.SalesOrder);
    expect(prop("Customer", "Address").ref?.type()).toBe(built.Address);
    // The type's label reaches the property; the table identity does not.
    expect(metadataOf(prop("Customer", "Address")).get("meta.label")).toBe("Address");
    expect(metadataOf(prop("SalesOrder", "to_Customer")).get("meta.label")).toBe("Customer");
    expect(metadataOf(prop("SalesOrder", "to_Customer")).get("db.table")).toBeUndefined();
    expect(prop("SalesOrder", "Status").ref?.type()).toBe(built.Status);
    expect(metadataOf(prop("SalesOrder", "Status")).get("ui.literalLabel")).toEqual([
      { value: "Open", label: "Open order" },
    ]);
    const help = metadataOf(prop("SalesOrder", "Currency")).get("ui.valueHelp") as {
      target: () => unknown;
      field: string;
    };
    expect(help.target()).toBe(built.Currency);
    expect(help.field).toBe("Code");
    // A filter's host field refers to the built interface declaring the bound field.
    const city = metadataOf(prop("Address", "City")).get("ui.valueHelp") as {
      target: () => unknown;
      filter: { right: { type: () => unknown; field: string } };
    };
    expect(city.target()).toBe(built.City);
    expect(city.filter.right.type()).toBe(built.Address);
    expect(city.filter.right.field).toBe("Country");
  });

  it("gives an interface the property nodes of the interface it extends", () => {
    // Its own navigation follows the inherited properties.
    expect([...built.Invoice.type.props!.keys()]).toEqual([
      "Id",
      "Title",
      "Currency",
      "Total",
      "to_Payments",
    ]);
    expect(prop("Invoice", "Id")).toBe(prop("Document", "Id"));
    expect(prop("Friends", "Name")).toBe(prop("Person", "Name"));
  });

  it("puts a declaration's own pattern before the one its primitive implies", () => {
    const { Day } = buildTypes(handWritten());
    const patterns = metadataOf(Day!).get("expect.pattern") as {
      message: string;
    }[];
    expect(patterns.map((p) => p.message)).toEqual([
      "Not this millennium",
      "Expected a real day such as 2026-12-31.",
    ]);
  });

  it("accepts valid entities and rejects invalid ones", () => {
    const order = built.SalesOrder.validator();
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
    const rejects = (data: Record<string, unknown>) => !order.validate({ ...valid, ...data }, true);
    expect(order.validate({ SoldTo: "C1" }, true), "missing required").toBe(false);
    expect(rejects({ CreatedAt: "yesterday" }), "wrong type").toBe(true);
    expect(rejects({ SalesOrder: "00000000001" }), "too long").toBe(true);
    expect(rejects({ SoldTo: "C1234567890" }), "too long for the referred key").toBe(true);
    expect(rejects({ Amount: 100.5 }), "decimal as a number").toBe(true);
    expect(rejects({ Amount: "a lot" }), "bad decimal").toBe(true);
    expect(rejects({ Status: "Lost" }), "not a member").toBe(true);
    expect(rejects({ Reason_fc: 256 }), "out of range").toBe(true);
    expect(rejects({ to_Customer: { Name: "no key" } }), "invalid navigation").toBe(true);
    expect(rejects({ to_Customer: { Customer: "C1" } })).toBe(false);

    const all = built.AllTypes.validator();
    const values = { Id: 1, String: "text", Date: "2024-01-31", DateOnly: "2024-01-31" };
    expect(all.validate(values, true)).toBe(true);
    const invalid = (data: Record<string, unknown>) => !all.validate({ ...values, ...data }, true);
    expect(invalid({ Date: "31/01/2024" }), "bad date").toBe(true);
    expect(invalid({ DateOnly: "2024-1-31" }), "bad date").toBe(true);
    expect(invalid({ DateTimeOffset: "2024-01-31" }), "bad timestamp").toBe(true);
    expect(invalid({ Guid: "not-a-guid" })).toBe(true);
    expect(invalid({ Int64: 42 }), "a long as a number").toBe(true);
    expect(invalid({ Int64: "9007199254740993" })).toBe(false);
    expect(invalid({ Email: "" }), "an unfilled email address").toBe(false);
    expect(invalid({ Dates: ["2024-01-31", "soon"] }), "bad date in a collection").toBe(true);
    expect(invalid({ String: undefined }), "missing required").toBe(true);
  });

  it("rejects a plan that cannot be built", () => {
    const broken = (change: (p: ServicePlan) => void) => {
      const copy = structuredClone(plan);
      change(copy);
      return () => buildTypes(copy);
    };
    expect(
      broken((p) => {
        order(p).props[0].type = { kind: "ref", name: "Nowhere" };
      }),
    ).toThrow('SalesOrder.SalesOrder refers to "Nowhere", which the plan does not declare');
    expect(
      broken((p) => {
        order(p).props[0].type = { kind: "ref", name: "Customer", path: ["Nothing"] };
      }),
    ).toThrow("SalesOrder.SalesOrder: Customer.Nothing is not a property of the plan");
    expect(
      broken((p) => {
        order(p).props[0].type = { kind: "ref", name: "SalesOrder", path: ["SalesOrder"] };
      }),
    ).toThrow("refers back to itself");
    expect(broken((p) => p.interfaces.push(order(p)))).toThrow("more than once");
    expect(
      broken((p) => {
        order(p).extends = "Status";
      }),
    ).toThrow('"SalesOrder" extends "Status", which is not an interface of the plan');
    expect(
      broken((p) => {
        p.aliases[0].type = { kind: "union", literals: [] };
      }),
    ).toThrow("Status is a union of no literals");
    // The planner never aliases another declaration; the builder says so instead of guessing.
    expect(
      broken((p) => {
        p.aliases[0].type = { kind: "ref", name: "Permissions" };
      }),
    ).toThrow('Alias "Status" refers to another declaration');
  });
});

/**
 * Runtime-built types have no overlay API of their own: they are enriched with the standard
 * Atscript runtime calls checked here.
 */
describe("enriching runtime-built types with the standard Atscript runtime API", () => {
  const build = () => buildTypes(planService(showcase(), { service: "sales" })) as Types;
  const json = (type: TAtscriptAnnotatedType) =>
    serializeAnnotatedType(type) as unknown as {
      metadata: Record<string, unknown>;
      type: { props: Record<string, { metadata: Record<string, unknown> }> };
    };

  it("sets and overrides an annotation of a type", () => {
    const { Customer, SalesOrder } = build();
    Customer.metadata.set("meta.label", "Business partner");
    Customer.metadata.set("ui.table.exclude", true);
    expect(json(Customer).metadata).toMatchObject({
      "meta.label": "Business partner",
      "ui.table.exclude": true,
      "db.table": "Customers",
    });
    // A property typed by it reads the change, for the annotations that pass a reference.
    const toCustomer = SalesOrder.type.props!.get("to_Customer")!;
    expect(metadataOf(toCustomer).get("meta.label")).toBe("Business partner");
    expect(metadataOf(toCustomer).get("ui.table.exclude")).toBeUndefined();
    expect(json(SalesOrder).type.props.to_Customer.metadata["meta.label"]).toBe("Business partner");
  });

  it("sets and overrides an annotation of a property, and validators see it", () => {
    const { Customer } = build();
    const name = Customer.type.props!.get("Name")!;
    const earlier = Customer.validator();
    const sample = { Customer: "C1", Name: "A name of twenty chars" };
    expect(earlier.validate(sample, true)).toBe(true);

    name.metadata.set("meta.label", "Full name");
    name.metadata.set("expect.maxLength", { length: 5, message: "Too long" });
    expect(json(Customer).type.props.Name.metadata).toMatchObject({
      "meta.label": "Full name",
      "expect.maxLength": { length: 5, message: "Too long" },
      "meta.description": "Name of the customer",
    });
    const later = Customer.validator();
    for (const validator of [earlier, later]) {
      expect(validator.validate(sample, true)).toBe(false);
      expect(validator.errors).toEqual([
        expect.objectContaining({ path: "Name", message: "Too long" }),
      ]);
      expect(validator.validate({ ...sample, Name: "Short" }, true)).toBe(true);
    }

    name.metadata.delete("expect.maxLength");
    expect(later.validate({ ...sample, Name: "x".repeat(500) }, true)).toBe(true);
  });

  it("adds to a repeatable annotation with annotate(…, true)", () => {
    const { Customer, Status, SalesOrder } = build();
    const id = Customer.type.props!.get("Customer")!;
    annotate(id.metadata, "expect.pattern", { pattern: "^C", message: "No C" }, true);
    annotate(id.metadata, "expect.pattern", { pattern: "\\d$" }, true);
    expect(metadataOf(id).get("expect.pattern")).toEqual([
      { pattern: "^C", message: "No C" },
      { pattern: "\\d$" },
    ]);
    const validator = Customer.validator();
    expect(validator.validate({ Customer: "C1" }, true)).toBe(true);
    expect(validator.validate({ Customer: "X1" }, true)).toBe(false);
    expect(validator.errors[0].message).toBe("No C");
    // A foreign key reads the patterns of the key it refers to.
    expect(
      SalesOrder.validator().validate({ SalesOrder: "1", SoldTo: "X1", CreatedAt: 1 }, true),
    ).toBe(false);

    annotate(Status.metadata, "ui.literalLabel", { value: "Closed", label: "Done" }, true);
    expect(json(Status).metadata["ui.literalLabel"]).toEqual([
      { value: "Open", label: "Open order" },
      { value: "Closed", label: "Done" },
    ]);
    const status = SalesOrder.type.props!.get("Status")!;
    expect(metadataOf(status).get("ui.literalLabel")).toHaveLength(2);
  });

  it("overrides on a foreign key without touching the key it refers to", () => {
    const { Customer, SalesOrder } = build();
    const soldTo = SalesOrder.type.props!.get("SoldTo")!;
    const key = Customer.type.props!.get("Customer")!;
    soldTo.metadata.set("expect.maxLength", { length: 2 });
    expect(metadataOf(key).get("expect.maxLength")).toEqual({ length: 10 });
    const order = { SalesOrder: "1", CreatedAt: 1 };
    expect(SalesOrder.validator().validate({ ...order, SoldTo: "C12" }, true)).toBe(false);
    expect(Customer.validator().validate({ Customer: "C12" }, true)).toBe(true);
    // What the key passes on still shows where the foreign key has no value of its own.
    key.metadata.set("meta.description", "Customer number");
    expect(metadataOf(soldTo).get("meta.description")).toBe("Customer number");
  });

  it("shares an inherited property with the interface it comes from", () => {
    const { Invoice, Document } = build();
    Invoice.type.props!.get("Title")!.metadata.set("meta.label", "Title");
    expect(metadataOf(Document.type.props!.get("Title")!).get("meta.label")).toBe("Title");
  });

  it("leaves other builds alone", () => {
    const first = build();
    const second = build();
    first.Customer.metadata.set("meta.label", "Changed");
    first.Customer.type.props!.get("Name")!.metadata.set("meta.label", "Changed");
    expect(metadataOf(second.Customer).get("meta.label")).toBe("Customer");
    expect(metadataOf(second.Customer.type.props!.get("Name")!).get("meta.label")).toBe(
      "Customer name",
    );
  });
});

describe("the runtime builder module", () => {
  it("is browser-safe and independent of the compiler, with everything it imports", () => {
    const emit = path.resolve(import.meta.dirname, "../../emit");
    const seen = new Set<string>();
    const queue = [path.join(emit, "build-types.ts")];
    const external = new Set<string>();
    for (let file = queue.pop(); file; file = queue.pop()) {
      if (seen.has(file)) continue;
      seen.add(file);
      const source = readFileSync(file, "utf8");
      for (const [statement, specifier] of source.matchAll(
        /^(?:import|export)\s[^;]*?from\s+"([^"]+)";/gms,
      )) {
        if (/^(?:import|export)\s+type\s/.test(statement)) continue;
        if (specifier.startsWith("."))
          queue.push(`${path.resolve(path.dirname(file), specifier)}.ts`);
        else external.add(specifier);
      }
    }
    expect(seen.size).toBeGreaterThan(3);
    expect([...external].toSorted()).toEqual(["@atscript/typescript/utils"]);
  });
});
