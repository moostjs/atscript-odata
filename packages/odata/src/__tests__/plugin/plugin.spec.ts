import {
  existsSync,
  readdirSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import type { TAtscriptConfig } from "@atscript/core";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { afterAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { parseMetadata } from "../../edm/parse";
import { generateODataModels, odataPlugin, type TODataPluginOptions } from "../../plugin";
import { compileDir, removeTempDirs, tempDir } from "../emit/compile";

// The plugin is tested against hand-built service models: the "metadata" files of these tests
// hold a keyword, and this stand-in parser returns the model it names (see ./models).
vi.mock("../../edm/parse", async () => {
  const { modelFor } = await import("./models");
  return { parseMetadata: vi.fn((xml: string) => modelFor(xml)) };
});

const parser = vi.mocked(parseMetadata);
const LONG_AGO = new Date("2001-01-01T00:00:00Z");

/** A project directory with the given files. */
function project(files: Record<string, string>): string {
  const dir = tempDir();
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

/** Starts a build the way `build()` and the bundler plugin do, with the resolved `rootDir`. */
const start = (plugin: ReturnType<typeof odataPlugin>, rootDir: string) =>
  plugin.buildStart!({ rootDir }) as void;

/** Runs the plugin's `config` hook the way Atscript does. */
const configOf = (plugin: ReturnType<typeof odataPlugin>) =>
  plugin.config!({}) as TAtscriptConfig | undefined;

const read = (...segments: string[]) => readFileSync(path.join(...segments), "utf8");

function propOf(type: TAtscriptAnnotatedType, name: string): TAtscriptAnnotatedType {
  return (type.type as { props: Map<string, TAtscriptAnnotatedType> }).props.get(name)!;
}

/** Makes a later rewrite of `file` visible: a rewritten file gets a current modification time. */
function age(file: string): void {
  utimesSync(file, LONG_AGO, LONG_AGO);
}
const rewritten = (file: string) => statSync(file).mtimeMs !== LONG_AGO.getTime();

describe("odataPlugin", () => {
  beforeEach(() => {
    parser.mockClear();
  });
  afterAll(removeTempDirs);

  it("declares the @odata.* annotations, with or without services", () => {
    const config = configOf(odataPlugin());
    expect(Object.keys(config!.annotations!)).toEqual(["odata"]);
    expect(Object.keys(config!.annotations!.odata!).toSorted()).toEqual(["valueHelpService"]);
    expect(odataPlugin().name).toBe("odata");
    expect(parser).not.toHaveBeenCalled();
  });

  it("lists the .as files it generates in the config's generated, as the services give them", () => {
    expect(configOf(odataPlugin())!.generated).toEqual([]);
    const services: TODataPluginOptions["services"] = [
      { name: "sales", metadata: "odata/sales.xml" },
      { name: "shop", metadata: "odata/shop.edmx", output: "gen/shop.as", model: false },
      { name: "hr", metadata: "/abs/hr.xml", output: "/abs/out/hr.as" },
    ];
    // Relative to the Atscript rootDir, as `generated` takes them; absolute stays absolute.
    expect(configOf(odataPlugin({ services }))!.generated).toEqual([
      "odata/sales.as",
      "gen/shop.as",
      "/abs/out/hr.as",
    ]);
    // With `root`, taken from it: absolute.
    const root = path.resolve("/work/app");
    expect(configOf(odataPlugin({ root, services }))!.generated).toEqual([
      path.join(root, "odata/sales.as"),
      path.join(root, "gen/shop.as"),
      path.resolve("/abs/out/hr.as"),
    ]);
    // Only the .as files: neither the metadata nor the TypeScript modules.
    expect(
      configOf(odataPlugin({ services: [{ name: "x", metadata: "x.xml", controllers: true }] }))!
        .generated,
    ).toEqual(["x.as"]);
  });

  it("escapes glob characters in the paths it lists, so each matches its file only", () => {
    const services = [{ name: "s", metadata: "odata/[draft] {a,b} (x)*?.xml" }];
    expect(configOf(odataPlugin({ services }))!.generated).toEqual([
      path.sep === "\\"
        ? "odata/[[]draft[]] [{]a,b[}] [(]x[)][*][?].as"
        : "odata/\\[draft\\] \\{a,b\\} \\(x\\)\\*\\?.as",
    ]);
  });

  it("warns once, at the start of a build, of a second instance: its generated files go unlisted", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const rootDir = tempDir();
      const first = odataPlugin();
      const second = odataPlugin();
      const config = { rootDir, plugins: [first, second] };
      for (let build = 0; build < 2; build++) {
        void first.buildStart!(config);
        void second.buildStart!(config);
      }
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toContain("List every service in one odataPlugin()");
      void first.buildStart!({ rootDir, plugins: [first] });
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("does nothing when it is created or asked for its config: the editor never generates", () => {
    const root = project({ "sap/shop.xml": "shop" });
    const plugin = odataPlugin({ root, services: [{ name: "shop", metadata: "sap/shop.xml" }] });
    expect(configOf(plugin)!.annotations).toBeDefined();
    // Not even a broken service is noticed before a build starts.
    expect(
      configOf(odataPlugin({ root: "relative", services: [{ name: "x", metadata: "" }] })),
    ).toBeDefined();
    expect(parser).not.toHaveBeenCalled();
    expect(existsSync(path.join(root, "sap/shop.as"))).toBe(false);
  });

  it("generates at the start of a build, which finds and compiles the files in the same run", async () => {
    const root = project({
      "src/sap/sales.xml": "showcase",
      "src/app.as": [
        "import { Customer, SalesOrder } from './sap/sales'",
        "",
        "@meta.label 'Client'",
        "export annotate Customer as Client {",
        "    @meta.label 'Client name'",
        "    Name",
        "}",
        "",
        "export interface Basket {",
        "    order: SalesOrder",
        "}",
        "",
      ].join("\n"),
    });
    const output = path.join(root, "src/sap/sales.as");
    expect(existsSync(output)).toBe(false);

    // Relative paths are taken from the Atscript rootDir, here <root>/src.
    const plugin = odataPlugin({ services: [{ name: "sales", metadata: "sap/sales.xml" }] });
    expect(existsSync(output)).toBe(false);

    // One `build()`, as the `asc` CLI runs it: `buildStart` writes the file, then the build
    // collects the .as files, the new one included.
    const compiled = await compileDir(path.join(root, "src"), plugin);
    expect(read(output)).toContain("@db.space 'sales'");
    expect(existsSync(path.join(root, "src/sap/sales.model.gen.ts"))).toBe(true);
    expect(compiled.diagnostics).toEqual([]);
    const sales = await compiled.load("sap/sales.as");
    expect(sales.SalesOrder.metadata.get("db.space" as never)).toBe("sales");
    expect(sales.SalesOrder.metadata.get("db.table" as never)).toBe("SalesOrders");
    expect(sales.SalesOrder.validator().validate({ SalesOrder: "1", CreatedAt: 1 }, true)).toBe(
      true,
    );

    // The developer's own file builds on the generated types.
    const app = await compiled.load("app.as");
    expect(propOf(app.Basket, "order").ref?.type()).toBe(sales.SalesOrder);
    expect(app.Client.metadata.get("meta.label" as never)).toBe("Client");
    expect(app.Client.metadata.get("db.table" as never)).toBe("Customers");
    expect(propOf(app.Client, "Name").metadata.get("meta.label" as never)).toBe("Client name");
    expect(propOf(sales.Customer, "Name").metadata.get("meta.label" as never)).toBe(
      "Customer name",
    );
  });

  it("lets a mutating annotate block enrich a generated type: the generated file's uses do not warn", async () => {
    // `SalesOrder` of the generated `sales.as` references `Customer`, which the app enriches.
    const labels = [
      "import { Customer } from './sales'",
      "",
      "annotate Customer {",
      "    @meta.label 'Client name'",
      "    Name",
      "}",
      "",
    ].join("\n");
    const root = project({ "sales.xml": "showcase", "labels.as": labels });
    const plugin = odataPlugin({ services: [{ name: "sales", metadata: "sales.xml" }] });
    const compiled = await compileDir(root, plugin);
    expect(read(root, "sales.as")).toMatch(/export interface SalesOrder \{[^}]*: Customer\b/);
    // The generated file cannot import the developer's file: its uses of `Customer` do not count.
    expect(compiled.diagnostics).toEqual([]);
    const sales = await compiled.load("sales.as");
    await compiled.load("labels.as");
    expect(propOf(sales.Customer, "Name").metadata.get("meta.label" as never)).toBe("Client name");

    // Also in a folder whose name is a glob: `generated` lists the file as it is.
    const odd = project({
      "gen[1]/sales.xml": "showcase",
      "labels.as": labels.replace("./sales", "./gen[1]/sales"),
    });
    const listed = await compileDir(
      odd,
      odataPlugin({ services: [{ name: "sales", metadata: "gen[1]/sales.xml" }] }),
    );
    expect(listed.diagnostics).toEqual([]);

    // A file of the app using `Customer` without importing the block's file still warns (and
    // the generated file is listed as an absolute path now, taken from `root`).
    writeFileSync(
      path.join(root, "basket.as"),
      "import { Customer } from './sales'\n\nexport interface Basket {\n    customer: Customer\n}\n",
    );
    const again = await compileDir(
      root,
      odataPlugin({ root, services: [{ name: "sales", metadata: "sales.xml" }] }),
    );
    expect(again.diagnostics).toEqual([
      'W: labels.as:3: "Customer" (declared in ./sales.as) is used by ./basket.as without importing this file ' +
        "(directly or not): this annotate applies only in builds including this file — export this " +
        'annotate (export annotate Customer) and import "Customer" from this file, or import this ' +
        'file from the files using "Customer"',
    ]);
  });

  it("writes the file only when its content changes", () => {
    const root = project({ "sap/shop.xml": "shop" });
    const options: TODataPluginOptions = {
      root,
      services: [{ name: "shop", metadata: "sap/shop.xml" }],
    };
    const output = path.join(root, "sap/shop.as");

    const plugin = odataPlugin(options);
    start(plugin, root);
    const first = read(output);
    age(output);

    // The next builds of the same process (watch rebuilds, a second output format): the
    // metadata has not changed, so it is not even read.
    start(plugin, root);
    start(plugin, root);
    expect(parser).toHaveBeenCalledTimes(1);
    expect(rewritten(output)).toBe(false);

    // A new process: the metadata is read and planned again, the result is the same, no write.
    start(odataPlugin(options), root);
    expect(parser).toHaveBeenCalledTimes(2);
    expect(rewritten(output)).toBe(false);
    expect(read(output)).toBe(first);
  });

  it("regenerates when the metadata changes or the file is gone", () => {
    const root = project({ "sap/shop.xml": "shop" });
    const metadata = path.join(root, "sap/shop.xml");
    const output = path.join(root, "sap/shop.as");
    const plugin = odataPlugin({ root, services: [{ name: "shop", metadata: "sap/shop.xml" }] });
    start(plugin, root);
    expect(read(output)).not.toContain("Note?: string");
    age(output);

    writeFileSync(metadata, "shop-with-note, saved again from the system");
    start(plugin, root);
    expect(rewritten(output)).toBe(true);
    expect(read(output)).toContain("Note?: string");

    rmSync(output);
    start(plugin, root);
    expect(read(output)).toContain("Note?: string");
  });

  it("limits a service to the selected entity sets and what they reference", async () => {
    const root = project({ "shop.xml": "shop" });
    const plugin = odataPlugin({
      root,
      services: [
        { name: "shop", metadata: "shop.xml", output: "models/orders.as", entitySets: ["Orders"] },
      ],
    });
    start(plugin, root);
    expect(existsSync(path.join(root, "shop.as"))).toBe(false);
    const text = read(root, "models/orders.as");
    expect(text).toContain("export interface Order {");
    // Items are referenced by the to-many navigation of Order; products by nothing.
    expect(text).toContain("export interface Item {");
    expect(text).not.toContain("Product");
    // What was left out of the selected interfaces is still reported in the file.
    expect(text).toContain("// - NS.Item/Geo: property (Edm.Geography has no Atscript type)");

    const compiled = await compileDir(path.join(root, "models"), plugin);
    expect(compiled.diagnostics).toEqual([]);
    expect(Object.keys(await compiled.load("orders.as")).toSorted()).toEqual(["Item", "Order"]);
  });

  it("generates several services, each into its own file", () => {
    const root = project({ "a/sales.xml": "showcase", "b/shop.edmx": "shop" });
    start(
      odataPlugin({
        services: [
          { name: "sales", metadata: "a/sales.xml" },
          { name: "shop", metadata: path.join(root, "b/shop.edmx") },
        ],
      }),
      root,
    );
    expect(read(root, "a/sales.as")).toContain("@db.space 'sales'");
    expect(read(root, "b/shop.as")).toContain("@db.space 'shop'");
  });

  it("takes relative paths from the Atscript rootDir, or from root when it is given", () => {
    const root = project({ "src/sap/shop.xml": "shop", "metadata/shop.xml": "shop" });
    const rootDir = path.join(root, "src");

    start(odataPlugin({ services: [{ name: "shop", metadata: "sap/shop.xml" }] }), rootDir);
    expect(read(rootDir, "sap/shop.as")).toContain("@db.table 'Orders'");

    // `root` wins: metadata kept outside rootDir, the generated files written inside it.
    const outside = odataPlugin({
      root,
      services: [{ name: "shop", metadata: "metadata/shop.xml", output: "src/gen/shop.as" }],
    });
    start(outside, rootDir);
    expect(read(rootDir, "gen/shop.as")).toContain("@db.table 'Orders'");
    expect(existsSync(path.join(rootDir, "gen/shop.model.gen.ts"))).toBe(true);
    expect(existsSync(path.join(root, "metadata/shop.as"))).toBe(false);

    // Absolute paths need neither.
    const elsewhere = project({ "shop.xml": "shop" });
    start(
      odataPlugin({
        services: [
          {
            name: "shop",
            metadata: path.join(elsewhere, "shop.xml"),
            output: path.join(elsewhere, "out/shop.as"),
          },
        ],
      }),
      rootDir,
    );
    expect(read(elsewhere, "out/shop.as")).toContain("@db.table 'Orders'");
  });

  it("survives overlapping starts: one plugin, several plugins, several builds at once", async () => {
    const root = project({ "sap/shop.xml": "shop" });
    const output = path.join(root, "sap/shop.as");
    const module = path.join(root, "sap/shop.model.gen.ts");
    const options: TODataPluginOptions = { services: [{ name: "shop", metadata: "sap/shop.xml" }] };
    const shared = odataPlugin(options);
    const config = { rootDir: root };

    // Hosts await the hook, and several of them may call it before any call has returned.
    await Promise.all([1, 2, 3].map(async () => shared.buildStart!(config)));
    expect(parser).toHaveBeenCalledTimes(1);
    const text = read(output);
    const model = read(module);
    expect(text).toContain("export interface Order {");
    age(output);
    age(module);

    // Other plugin instances over the same files (another config load): same content, no write.
    await Promise.all([1, 2].map(async () => odataPlugin(options).buildStart!(config)));
    expect(rewritten(output)).toBe(false);
    expect(rewritten(module)).toBe(false);

    // Two builds in parallel sharing the plugin instance, as two output formats do.
    const builds = await Promise.all([compileDir(root, shared), compileDir(root, shared)]);
    for (const build of builds) expect(build.diagnostics).toEqual([]);
    expect(read(output)).toBe(text);
    expect(read(module)).toBe(model);
    // No temporary file is left behind.
    expect(readdirSync(path.join(root, "sap")).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  describe("fails the build from buildStart", () => {
    const failing = (options: TODataPluginOptions, rootDir = options.root ?? "/") => {
      const plugin = odataPlugin(options);
      configOf(plugin);
      return () => start(plugin, rootDir);
    };

    it("for a root that is not absolute", () => {
      expect(failing({ root: "relative/dir", services: [] })).toThrow(
        '@atscript/odata: "root" must be an absolute path, got "relative/dir"',
      );
    });

    it("and so does the build itself", async () => {
      const root = project({});
      const plugin = odataPlugin({ services: [{ name: "shop", metadata: "nope.xml" }] });
      await expect(compileDir(root, plugin)).rejects.toThrow(
        `@atscript/odata: metadata file of service "shop" not found: ${path.join(root, "nope.xml")}`,
      );
    });

    it("for a missing metadata file", () => {
      const root = project({});
      expect(failing({ root, services: [{ name: "shop", metadata: "nope.xml" }] })).toThrow(
        `@atscript/odata: metadata file of service "shop" not found: ${path.join(root, "nope.xml")}`,
      );
    });

    it("for metadata that cannot be parsed, leaving the previous file alone", () => {
      const root = project({ "shop.xml": "garbage", "shop.as": "// previous\n" });
      expect(failing({ root, services: [{ name: "shop", metadata: "shop.xml" }] })).toThrow(
        `@atscript/odata: cannot generate models of service "shop" from ${path.join(root, "shop.xml")}: not an EDMX document`,
      );
      expect(read(root, "shop.as")).toBe("// previous\n");
    });

    it("for an entity set the service does not have", () => {
      const root = project({ "shop.xml": "shop" });
      expect(
        failing({
          root,
          services: [{ name: "shop", metadata: "shop.xml", entitySets: ["Order"] }],
        }),
      ).toThrow(
        'Entity set "Order" is not part of service "shop". Entity sets: Orders, Items, Products',
      );
      expect(existsSync(path.join(root, "shop.as"))).toBe(false);
    });

    it("for outputs that collide or are not .as files", () => {
      const root = project({ "shop.xml": "shop", "model.as": "shop" });
      const service = { name: "a", metadata: "shop.xml" };
      expect(failing({ root, services: [service, { ...service, name: "b" }] })).toThrow(
        'services "a" and "b" both write',
      );
      expect(failing({ root, services: [{ ...service, output: "shop.txt" }] })).toThrow(
        "must be a .as file",
      );
      expect(failing({ root, services: [{ name: "a", metadata: "model.as" }] })).toThrow(
        "would overwrite its metadata file",
      );
      expect(read(root, "model.as")).toBe("shop");
    });

    it("for a service named default, the space of the application's own database", () => {
      const root = project({ "shop.xml": "shop" });
      expect(failing({ root, services: [{ name: "default", metadata: "shop.xml" }] })).toThrow(
        'a service cannot be named "default"',
      );
      expect(existsSync(path.join(root, "shop.as"))).toBe(false);
    });
  });
});

describe("generateODataModels", () => {
  afterAll(removeTempDirs);

  it("says what it wrote and what the models do not express", () => {
    const root = project({ "shop.xml": "shop" });
    const options = { root, services: [{ name: "shop", metadata: "shop.xml" }] };
    const [first] = generateODataModels(options);
    expect(first).toEqual({
      service: "shop",
      metadata: path.join(root, "shop.xml"),
      output: path.join(root, "shop.as"),
      written: true,
      model: { output: path.join(root, "shop.model.gen.ts"), written: true },
      skipped: [
        {
          kind: "property",
          where: "NS.Item/Geo",
          what: "property",
          why: "Edm.Geography has no Atscript type",
        },
      ],
      warnings: [],
    });
    expect(generateODataModels(options)[0]).toMatchObject({
      written: false,
      model: { written: false },
    });
    expect(generateODataModels({})).toEqual([]);
    // Called directly, it has no Atscript rootDir to take relative paths from.
    expect(() => generateODataModels({ services: options.services })).toThrow(
      'service "shop" uses the relative path "shop.xml", which needs a "root" to be taken from',
    );
  });
});
