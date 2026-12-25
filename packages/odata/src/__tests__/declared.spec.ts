import { readdirSync, readFileSync } from "node:fs";

import { defineAnnotatedType, type TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { describe, expect, it } from "vite-plus/test";

import {
  buildServiceTypes,
  declaredFields,
  declaredSelect,
  dropHidden,
  hidesFields,
  keepDeclared,
  parseMetadata,
} from "../index";
import { propsOf } from "./view-type";

type Node = TAtscriptAnnotatedType;

const METADATA = new URL("fixtures/metadata/", import.meta.url);
const model = (file: string) => parseMetadata(readFileSync(new URL(file, METADATA), "utf8"));

const string = () => defineAnnotatedType().designType("string").tags("string").$type;
const mark = (type: Node, path: string, key: string) => {
  let node = type;
  for (const name of path.split(".")) {
    node = propsOf(node.type.kind === "array" ? node.type.of : node).get(name)!;
  }
  (node.metadata as Map<string, unknown>).set(key, true);
};

/** An interface of the named properties of `type`, its own nodes. */
function pick(type: Node, ...names: string[]): Node {
  const handle = defineAnnotatedType("object");
  for (const name of names) handle.prop(name, propsOf(type).get(name)!);
  return handle.id("Picked").$type;
}

describe("declaredSelect", () => {
  it.each(readdirSync(METADATA))(
    "leaves a read of a generated type without $select: %s",
    (file) => {
      const service = model(file);
      const { types } = buildServiceTypes(service, { service: "test" });
      const narrowed: string[] = [];
      for (const [name, type] of Object.entries(types)) {
        const set = (type.metadata as ReadonlyMap<string, unknown>).get("db.table");
        const entitySet = typeof set === "string" ? service.entitySets[set] : undefined;
        if (!entitySet) continue;
        const select = declaredSelect(
          declaredFields(type),
          service,
          entitySet.entityType,
          "undeclared",
        );
        if (select) narrowed.push(name);
      }
      expect(narrowed).toEqual([]);
    },
  );

  it("leaves a generated type without $select whose service has a property no type can declare", () => {
    const service = model("odata-v2.xml");
    const { entityType } = service.entitySets.Suppliers!;
    const { properties } = service.entityTypes[entityType]!;
    // One by its name, one by its type.
    Object.assign(properties, {
      constructor: { ...properties.Name!, name: "constructor" },
      Photo: { ...properties.Name!, name: "Photo", type: { kind: "primitive", name: "Stream" } },
    });
    const { types } = buildServiceTypes(service, { service: "test" });
    const declared = declaredFields(types.Supplier!);
    expect(declared.fields.has("constructor") || declared.fields.has("Photo")).toBe(false);
    expect(declaredSelect(declared, service, entityType, "undeclared")).toBeUndefined();
    // What the service sends of them is not handed on.
    const rows = [{ Name: "Anna", constructor: "x", Photo: "y" }];
    keepDeclared(rows, declared);
    expect(rows).toEqual([{ Name: "Anna" }]);
    // A type that leaves out one of the others still asks for its own.
    const few = declaredFields(pick(types.Supplier!, "Name"));
    expect(declaredSelect(few, service, entityType, "undeclared")).toEqual(["Name"]);
  });

  it("names the declared properties of a type with fewer, and only those the set has", () => {
    const service = model("odata-v2.xml");
    const { types } = buildServiceTypes(service, { service: "test" });
    const { entityType } = service.entitySets.Suppliers!;
    const few = pick(types.Supplier!, "Name", "Address", "Concurrency");
    propsOf(few).set("Nickname", string());

    expect(declaredSelect(declaredFields(few), service, entityType, "undeclared")).toEqual([
      "Name",
      "Address",
      "Concurrency",
    ]);
    // Only what an annotation hides.
    expect(declaredSelect(declaredFields(few), service, entityType, "hidden")).toBeUndefined();
    mark(types.Supplier!, "Concurrency", "db.ignore");
    expect(declaredSelect(declaredFields(few), service, entityType, "hidden")).toEqual([
      "Name",
      "Address",
    ]);
  });
});

/** A person as the service sends one, with members the type does not have. */
const row = () => ({
  Name: "Anna",
  Secret: "s",
  City: { Name: "Boise", Zip: "1", Extra: "x" },
  Mails: [{ Kind: "home", Text: "a", Extra: "x" }],
  Open: "undeclared",
  __etag: "e",
});

describe("keepDeclared", () => {
  /** A person with a nested object, a collection of objects and a relation to itself. */
  function person() {
    const city = defineAnnotatedType("object").prop("Name", string()).prop("Zip", string()).$type;
    const mail = defineAnnotatedType("object").prop("Kind", string()).prop("Text", string()).$type;
    const handle = defineAnnotatedType("object")
      .prop("Name", string())
      .prop("Secret", string())
      .prop("City", city)
      .prop("Mails", defineAnnotatedType("array").of(mail).$type)
      .id("Person");
    const friends = defineAnnotatedType("array").of(handle.$type);
    friends.annotate("db.rel.from" as never, true as never);
    handle.prop("Friends", friends.$type);
    return handle.$type;
  }
  it("takes out what the type does not declare or hides, in nested objects and collections", () => {
    const type = person();
    mark(type, "Secret", "db.ignore");
    mark(type, "City.Zip", "db.writeOnly");
    mark(type, "Mails.Text", "db.writeOnly");
    const rows = [row(), { Name: "Bert", City: null }];

    keepDeclared(rows, declaredFields(type));
    expect(rows).toEqual([
      {
        Name: "Anna",
        City: { Name: "Boise", Zip: "1" },
        Mails: [{ Kind: "home", Text: "a" }],
        __etag: "e",
      },
      { Name: "Bert", City: null },
    ]);

    keepDeclared(rows, declaredFields(type, ["db.writeOnly"]));
    expect(rows[0]).toEqual({
      Name: "Anna",
      City: { Name: "Boise" },
      Mails: [{ Kind: "home" }],
      __etag: "e",
    });
  });

  it("cuts related rows by their type, or keeps only the navigations read", () => {
    const type = person();
    mark(type, "Secret", "db.ignore");
    const related = { Name: "Anna", Friends: [{ Name: "Bert", Secret: "s", Friends: [row()] }] };
    keepDeclared(related, declaredFields(type));
    expect(related).toMatchObject({ Friends: [{ Name: "Bert", Friends: [{ Name: "Anna" }] }] });
    expect(JSON.stringify(related)).not.toContain("Secret");

    const read = { Name: "Anna", Friends: [{ Secret: "s" }] };
    keepDeclared(read, declaredFields(type), ["Friends"]);
    expect(read).toEqual({ Name: "Anna", Friends: [{ Secret: "s" }] });
    keepDeclared(read, declaredFields(type), []);
    expect(read).toEqual({ Name: "Anna" });
  });

  describe("an optional object that shows nothing without its hidden field", () => {
    /** A nested `Box`: optional or not, `Pin` and an `Inner` object of the same shape. */
    function boxed() {
      const box = (inner?: Node) => {
        const handle = defineAnnotatedType("object").prop("Pin", string()).prop("Note", string());
        return (inner ? handle.prop("Inner", inner) : handle).$type;
      };
      const optional = defineAnnotatedType("object").prop("Pin", string());
      return defineAnnotatedType("object")
        .prop("Always", box())
        .prop("Maybe", { ...box(box()), optional: true })
        .prop("Seen", optional.optional().$type)
        .id("Boxed").$type;
    }
    const declared = () => {
      const type = boxed();
      mark(type, "Always.Pin", "db.ignore");
      mark(type, "Maybe.Pin", "db.ignore");
      mark(type, "Maybe.Inner.Pin", "db.ignore");
      return declaredFields(type);
    };

    it.each([
      ["keepDeclared", keepDeclared],
      ["dropHidden", dropHidden],
    ])("is missing, whatever the service sent: %s", (_name, cut) => {
      const rows = [
        {},
        { Maybe: null },
        { Maybe: {} },
        { Maybe: { Pin: "s" } },
        { Maybe: { Pin: "s", Inner: null } },
        // Required, but inside an optional object.
        { Maybe: { Pin: "s", Inner: { Pin: "s" } } },
      ];
      cut(rows, declared());
      expect(rows).toEqual(rows.map(() => ({})));
      expect(rows.flatMap(Object.keys)).toEqual([]);
    });

    it("stays where it shows something, is required, or holds no hidden field", () => {
      const rows = [
        { Maybe: { Pin: "s", Note: null } },
        { Maybe: { Pin: "s", Inner: { Pin: "s", Note: "n" } } },
        { Always: { Pin: "s" } },
        { Seen: null },
      ];
      keepDeclared(rows, declared());
      expect(rows).toEqual([
        { Maybe: { Note: null } },
        { Maybe: { Inner: { Note: "n" } } },
        { Always: {} },
        { Seen: null },
      ]);
    });

    it("stays in a payload, whose null clears it", () => {
      const rows = [{ Maybe: null }, { Maybe: { Pin: "s" } }];
      dropHidden(rows, declared(), true);
      expect(rows).toEqual([{ Maybe: null }, { Maybe: {} }]);
    });
  });

  it("dropHidden takes out the hidden fields alone; hidesFields tells whether there are any", () => {
    const type = person();
    expect(hidesFields(declaredFields(type))).toBe(false);
    mark(type, "City.Zip", "db.ignore");
    const declared = declaredFields(type);
    expect(hidesFields(declared)).toBe(true);
    const rows = [{ ...row(), Friends: [row()] }];
    dropHidden(rows, declared);
    const cut = { ...row(), City: { Name: "Boise", Extra: "x" } };
    expect(rows).toEqual([{ ...cut, Friends: [cut] }]);
  });
});
