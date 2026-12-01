import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "@atscript/core";
import { dbPlugin } from "@atscript/db/plugin";
import { tsPlugin } from "@atscript/typescript";
import uiPlugin from "@atscript/ui/plugin";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vite-plus/test";

import type { ServiceModel } from "../../edm/model";
import { generateODataModels, odataPlugin, type TODataGenerationCache } from "../../plugin";
import { plainTempDir, removeTempDirs } from "../emit/compile";
import { SALES_V2, SALES_V4 } from "../operations/fixtures";

afterAll(removeTempDirs);

const SRC = path.resolve(import.meta.dirname, "../..");

/** A project with the sales service's metadata at `odata/sales.xml`. */
function project(xml = SALES_V2): string {
  const root = plainTempDir();
  mkdirSync(path.join(root, "odata"));
  writeFileSync(path.join(root, "odata/sales.xml"), xml);
  return root;
}

const read = (...segments: string[]) => readFileSync(path.join(...segments), "utf8");

/**
 * Type-checks `files` of a project whose `.as` files were compiled to declarations, with
 * `@atscript/odata` resolved to the model types and the handle type of this package.
 */
function typeErrors(root: string, files: string[]): string[] {
  const odata = path.join(root, "odata-types.ts");
  writeFileSync(
    odata,
    [
      `export type { ServiceModel } from ${JSON.stringify(path.join(SRC, "edm/model.ts"))};`,
      `export type { ODataOperationRef } from ${JSON.stringify(path.join(SRC, "operations/ref.ts"))};`,
    ].join("\n"),
  );
  const program = ts.createProgram(
    files.map((file) => path.join(root, file)),
    {
      noEmit: true,
      strict: true,
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
      verbatimModuleSyntax: true,
      skipLibCheck: true,
      types: [],
      paths: { "@atscript/odata": [odata] },
    },
  );
  return ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.file && !d.file.fileName.endsWith(".d.ts"))
    .map((d) => {
      const { line } = d.file!.getLineAndCharacterOfPosition(d.start!);
      return `${path.basename(d.file!.fileName)}:${line + 1}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
    });
}

describe("generation of operations", () => {
  it("writes the operation types into the .as file and their handles into the model module, which type-check", async () => {
    const root = project();
    // A second service with an entity type named like what the model module declares itself.
    writeFileSync(
      path.join(root, "odata/named.xml"),
      SALES_V2.replaceAll("ZSALES_SRV.Product", "ZSALES_SRV.ServiceModel").replace(
        '<EntityType Name="Product">',
        '<EntityType Name="ServiceModel">',
      ),
    );
    const [result] = generateODataModels({
      root,
      services: [
        { name: "sales", metadata: "odata/sales.xml", model: "gen/sales.model.gen.ts" },
        { name: "named", metadata: "odata/named.xml" },
      ],
    });
    // A plain Atscript interface: the operation's label, its parameters; its facts stay in the model.
    expect(read(root, "odata/sales.as")).toContain(
      "@meta.label 'Release'\nexport interface ReleaseOrderParams {",
    );
    expect(read(root, "odata/sales.as")).not.toContain("@odata.operation");
    expect(
      result!.skipped.filter((item) => item.what === "operation").map((item) => item.where),
    ).toEqual(["SumValues"]);
    const module = read(root, "gen/sales.model.gen.ts");
    // A type-only namespace import of the .as file, relative to the module.
    expect(module).toContain('import type * as T from "../odata/sales.as";');
    expect(read(root, "odata/named.model.gen.ts")).toContain(
      "as ODataOperationRef<T.ListProductsParams, T.ServiceModel[]>",
    );

    const builder = await build({
      rootDir: root,
      plugins: [tsPlugin(), dbPlugin(), uiPlugin(), odataPlugin()],
      unknownAnnotation: "error",
    });
    await builder.write({ format: "dts" });
    writeFileSync(
      path.join(root, "use.ts"),
      [
        'import type { ODataOperationRef } from "@atscript/odata";',
        'import { ops } from "./gen/sales.model.gen.ts";',
        "type Params<H> = H extends ODataOperationRef<infer P, unknown, unknown> ? P : never;",
        "type Result<H> = H extends ODataOperationRef<object, infer R, unknown> ? R : never;",
        "type Row<H> = H extends ODataOperationRef<object, unknown, infer K> ? K : never;",
        'export const price: Params<typeof ops.GetPrice> = { Material: "M-1", Quantity: "2.5" };',
        'export const row: Row<typeof ops.OrderSet.ReleaseOrder> = { OrderId: "1", __etag: "W/1" };',
        "export const result = (r: Result<typeof ops.OrderSet.ReleaseOrder>): string => r.OrderId;",
        "export const empty: Params<typeof ops.RecalcPrices> = {};",
        "// The one error: a parameter of the wrong type.",
        "export const wrong: Params<typeof ops.GetPrice> = { Material: 1 };",
      ].join("\n"),
    );
    const errors = typeErrors(root, [
      "gen/sales.model.gen.ts",
      "odata/named.model.gen.ts",
      "use.ts",
    ]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^use\.ts:11: Type 'number' is not assignable to type 'string'/);

    // The module loads nothing at runtime: the handles are plain data, the model is there.
    const copy = path.join(plainTempDir(), "model.gen.ts");
    writeFileSync(copy, module);
    const loaded = (await import(/* @vite-ignore */ pathToFileURL(copy).href)) as {
      model: ServiceModel;
      ops: Record<string, unknown>;
    };
    // Each handle names its form, the declaration of the .as module the browser finds it by.
    expect(loaded.ops.GetPrice).toEqual({
      service: "sales",
      operation: "GetPrice",
      paramsType: "GetPriceParams",
    });
    expect((loaded.ops.OrderSet as Record<string, unknown>).ReleaseOrder).toEqual({
      service: "sales",
      operation: "ReleaseOrder",
      entitySet: "OrderSet",
      paramsType: "ReleaseOrderParams",
    });
    expect(loaded.model.operations.map((op) => op.name)).toEqual([
      "ReleaseOrder",
      "CopyOrder",
      "CheckOrder",
      "GetPrice",
      "RecalcPrices",
      "ListProducts",
    ]);
    expect(loaded.model.build!.operations).toBeUndefined();
  });

  it("leaves out what operations.exclude names, records it in the build, and regenerates when it changes", () => {
    const root = project(SALES_V4);
    const cache: TODataGenerationCache = new Map();
    const run = (exclude?: string[]) =>
      generateODataModels(
        {
          root,
          services: [
            {
              name: "sales",
              metadata: "odata/sales.xml",
              ...(exclude ? { operations: { exclude } } : {}),
            },
          ],
        },
        cache,
      )[0]!;
    expect(run().written).toBe(true);
    expect(read(root, "odata/sales.as")).toContain("OrderPreviewParams");
    const excluded = run(["preview", "CountOpen"]);
    expect(excluded.written).toBe(true);
    const text = read(root, "odata/sales.as");
    expect(text).not.toContain("OrderPreviewParams");
    expect(text).not.toContain("CountOpenParams");
    const module = read(root, "odata/sales.model.gen.ts");
    expect(module).toContain('"operations":{"exclude":["preview","CountOpen"]}');
    expect(module).not.toContain("preview:");
    expect(run(["preview", "CountOpen"]).written).toBe(false);
  });

  it("fails the build for an exclude name the service lacks", () => {
    const root = project();
    expect(() =>
      generateODataModels({
        root,
        services: [
          { name: "sales", metadata: "odata/sales.xml", operations: { exclude: ["Nope"] } },
        ],
      }),
    ).toThrow('Operation "Nope" of `operations.exclude` is not part of service "sales"');
  });
});
