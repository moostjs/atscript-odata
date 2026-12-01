import { copyFileSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, describe, expect, it } from "vite-plus/test";

import type { ServiceModel } from "../../edm/model";
import {
  generateODataModels,
  odataPlugin,
  type TODataGenerationCache,
  type TODataPluginService,
} from "../../plugin";
import { compileDir, plainTempDir, removeTempDirs, tempDir } from "../emit/compile";
import { VALUE_HELPS_DIR, valueHelpFixture } from "../edm/helpers";

const KEY = (service: string) => `../../../../srvd_f4/sap/${service}/0001`;

/**
 * A project with the service's `$metadata` in `src/sap/orders.xml` and its value-help documents
 * in `src/sap/vh/`, and the service options naming them by reference.
 */
function project(): { root: string; service: TODataPluginService } {
  const root = tempDir();
  mkdirSync(path.join(root, "src/sap/vh"), { recursive: true });
  copyFileSync(path.join(VALUE_HELPS_DIR, "orders.xml"), path.join(root, "src/sap/orders.xml"));
  const valueHelps: Record<string, string> = {};
  for (const [reference, file] of Object.entries(valueHelpFixture().files)) {
    copyFileSync(file, path.join(root, "src/sap/vh", path.basename(file)));
    valueHelps[reference] = `sap/vh/${path.basename(file)}`;
  }
  return { root, service: { name: "orders", metadata: "sap/orders.xml", valueHelps } };
}

/**
 * A project with the service's `$metadata` in `src/sap/orders.xml` and, beside it, its value-help
 * documents and their manifest as `atscript-odata fetch` saves them.
 */
function fetchedProject(): { root: string; status: string } {
  const root = tempDir();
  const folder = path.join(root, "src/sap/orders.value-helps");
  mkdirSync(folder, { recursive: true });
  copyFileSync(path.join(VALUE_HELPS_DIR, "orders.xml"), path.join(root, "src/sap/orders.xml"));
  const valueHelps: Record<string, string> = {};
  let status = "";
  for (const [reference, file] of Object.entries(valueHelpFixture().files)) {
    copyFileSync(file, path.join(folder, path.basename(file)));
    valueHelps[reference] = `orders.value-helps/${path.basename(file)}`;
    if (file.endsWith("status.xml")) status = reference;
  }
  writeFileSync(
    path.join(root, "src/sap/orders.value-helps.json"),
    JSON.stringify({ valueHelps }, null, 2),
  );
  return { root, status };
}

describe("odataPlugin with value-help documents", () => {
  afterAll(removeTempDirs);

  it("reads the manifest beside the metadata file by itself, an explicit entry winning", async () => {
    const { root, status } = fetchedProject();
    const compiled = await compileDir(
      path.join(root, "src"),
      odataPlugin({ services: [{ name: "orders", metadata: "sap/orders.xml" }] }),
    );
    expect(compiled.diagnostics).toEqual([]);
    const props = (
      (await compiled.load("sap/orders.as")).OrderType!.type as {
        props: Map<string, any>;
      }
    ).props;
    expect(props.get("Country").metadata.get("ui.valueHelp")).toBeDefined();
    expect(props.get("Status").metadata.get("ui.type")).toBe("select");

    const [result] = generateODataModels({
      root: path.join(root, "src"),
      services: [
        { name: "orders", metadata: "sap/orders.xml", valueHelps: { [status]: "sap/gone.xml" } },
      ],
    });
    expect(result!.skipped).toContainEqual(
      expect.objectContaining({ why: expect.stringMatching(/could not be read: .*gone\.xml/) }),
    );
  });

  it("fails the build over a manifest it cannot read", () => {
    const { root } = fetchedProject();
    writeFileSync(path.join(root, "src/sap/orders.value-helps.json"), '{ "valueHelps": [] }');
    expect(() =>
      generateODataModels({
        root: path.join(root, "src"),
        services: [{ name: "orders", metadata: "sap/orders.xml" }],
      }),
    ).toThrow(
      /value-help manifest of service "orders" cannot be read: .*orders\.value-helps\.json/,
    );
  });

  it("generates the bound value-help sets, which compile with no diagnostics", async () => {
    const { root, service } = project();
    const compiled = await compileDir(path.join(root, "src"), odataPlugin({ services: [service] }));
    expect(compiled.diagnostics).toEqual([]);

    const types = await compiled.load("sap/orders.as");
    const country = types.ZDEMO_COUNTRY_VHType!;
    expect(country.metadata.get("odata.valueHelpService" as never)).toBe(KEY("zdemo_country_vh"));
    expect(country.metadata.get("db.table" as never)).toBe("ZDEMO_COUNTRY_VH");
    expect(country.metadata.get("db.space" as never)).toBe("orders");
    const props = (types.OrderType!.type as { props: Map<string, any> }).props;
    for (const name of ["Country", "ShipCountry"]) {
      // A compiled reference is a thunk.
      expect(props.get(name).metadata.get("ui.valueHelp").target(), name).toBe(country);
    }
    expect(props.get("Status").metadata.get("ui.type")).toBe("select");

    const text = readFileSync(path.join(root, "src/sap/orders.as"), "utf8");
    expect(text).toContain(`@odata.valueHelpService '${KEY("zdemo_region_vh")}'`);
    expect(text.slice(text.indexOf("// Not expressed"))).toMatch(
      /Region: value list reference .*zdemo_region_alt_vh.*only the first value-help document of a property is read[\s\S]*Carrier: value list \(the value-help document .*zdemo_carrier_vh.* was not given\)/,
    );
  });

  it("writes the value-help services the types bind into the model module", async () => {
    const { root, service } = project();
    const [result] = generateODataModels({ root: path.join(root, "src"), services: [service] });
    // (loaded from a copy outside node_modules, where Node strips the types of a .ts file)
    const copy = path.join(plainTempDir(), "model.gen.ts");
    copyFileSync(result!.model!.output, copy);
    const { model } = (await import(/* @vite-ignore */ pathToFileURL(copy).href)) as {
      model: ServiceModel;
    };

    const services = model.valueHelpServices!;
    expect(Object.keys(services)).toEqual([
      KEY("zdemo_customer_vh"),
      KEY("zdemo_country_vh"),
      KEY("zdemo_region_vh"),
      KEY("zdemo_status_vh"),
      KEY("zdemo_plant_vh"),
    ]);
    expect(services[KEY("zdemo_country_vh")]!.path).toMatch(
      /^\.\.\/\.\.\/\.\.\/\.\.\/srvd_f4\/sap\/zdemo_country_vh\/0001;ps='.*';va='.*\.country'$/,
    );
    expect(Object.keys(services[KEY("zdemo_country_vh")]!.model.entitySets)).toEqual([
      "ZDEMO_COUNTRY_VH",
    ]);
    expect(services[KEY("zdemo_country_vh")]!.model.annotations).toEqual({});
    const order = Object.values(model.entityTypes)[0]!;
    expect(order.properties.Carrier).not.toHaveProperty("valueListReferenceProblem");
    expect(order.properties.Country!.valueLists[0]!.service).toBe(KEY("zdemo_country_vh"));
  });

  it("never fails over a document it cannot read, and reads it again once it changed", () => {
    const { root, service } = project();
    const status = Object.entries(service.valueHelps!).find(([, file]) =>
      file.endsWith("status.xml"),
    )!;
    const missing = { ...service.valueHelps, [status[0]]: "sap/vh/gone.xml" };
    const cache: TODataGenerationCache = new Map();
    const options = {
      root: path.join(root, "src"),
      services: [{ ...service, valueHelps: missing }],
    };

    const [first] = generateODataModels(options, cache);
    expect(first!.skipped).toContainEqual(
      expect.objectContaining({
        what: "value list",
        why: expect.stringMatching(/could not be read: .*gone\.xml/),
      }),
    );

    const gone = path.join(root, "src/sap/vh/gone.xml");
    writeFileSync(gone, readFileSync(path.join(root, "src", status[1]), "utf8"));
    utimesSync(gone, new Date(), new Date(Date.now() + 5000));
    const [second] = generateODataModels(options, cache);
    expect(second!.written).toBe(true);
    expect(second!.skipped.map((s) => s.where)).not.toContain(
      first!.skipped.find((s) => s.why.includes("gone.xml"))!.where,
    );
  });
});
