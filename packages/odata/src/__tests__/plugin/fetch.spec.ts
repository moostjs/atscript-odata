import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { afterAll, describe, expect, it } from "vite-plus/test";

import { fetchODataMetadata, generateODataModels } from "../../plugin";
import { runODataCli } from "../../plugin/cli";
import { tempDir, removeTempDirs } from "../emit/compile";
import { VALUE_HELPS_DIR, valueHelpFixture } from "../edm/helpers";
import { scriptedFetch, text, type RecordedCall } from "../transport/helpers";

// The RAP layout: value-help services under `srvd_f4`, four levels up from the service root.
const BASE = "https://sap.example.com/sap/opu/odata4/sap/zdemo_vh_orders";
const ROOT = `${BASE}/srvd/sap/zdemo_vh_orders/0001`;
const { xml: orders, documents } = valueHelpFixture();

/**
 * Answers the service's `$metadata` and every value-help document the fixture has (not
 * Carrier's), except those whose URL `fails` matches, which answer 503 (and are read once more).
 */
function service(count = 8, fails?: RegExp, xml = orders) {
  const route = (call: RecordedCall): Response => {
    const url = call.url.replace(/\?.*$/, "");
    if (url === `${ROOT}/$metadata`) return text(xml, "application/xml");
    if (fails?.test(url)) return text("Unavailable", "text/plain", { status: 503 });
    const reference = Object.keys(documents).find(
      (ref) => ref.replace("../../../../", `${BASE}/`) === url,
    );
    return reference
      ? text(documents[reference]!, "application/xml")
      : text("Not Found", "text/plain", { status: 404 });
  };
  return scriptedFetch(...Array.from({ length: count }, () => route));
}

const listed = (dir: string) => readdirSync(dir).toSorted();

describe("fetchODataMetadata", () => {
  afterAll(removeTempDirs);

  it("saves the $metadata, each value-help document and a manifest, with the same options", async () => {
    const root = tempDir();
    const net = service();
    const result = await fetchODataMetadata({
      url: `${ROOT}/$metadata?sap-client=100`,
      out: path.join(root, "src/sap/orders.xml"),
      headers: { Authorization: "Basic dTpw" },
      fetch: net.fetch,
    });

    expect(net.calls).toHaveLength(8);
    for (const call of net.calls) {
      expect(call.url).toMatch(/\?sap-client=100$/);
      expect(call.headers.authorization).toBe("Basic dTpw");
    }
    const sap = path.join(root, "src/sap");
    expect(readFileSync(path.join(sap, "orders.xml"), "utf8")).toBe(orders);
    expect(listed(sap)).toEqual(["orders.value-helps", "orders.value-helps.json", "orders.xml"]);
    expect(listed(path.join(sap, "orders.value-helps"))).toEqual([
      "zdemo_country_vh.country.xml",
      "zdemo_country_vh.shipcountry.xml",
      "zdemo_customer_vh.customerid.xml",
      "zdemo_plant_vh.plant.xml",
      "zdemo_region_vh.region.xml",
      "zdemo_status_vh.status.xml",
    ]);

    const manifest = JSON.parse(readFileSync(path.join(sap, "orders.value-helps.json"), "utf8"));
    const references = Object.keys(documents).toSorted();
    expect(Object.keys(manifest.valueHelps)).toEqual(references);
    for (const reference of references) {
      const file = path.join(sap, manifest.valueHelps[reference]);
      expect(readFileSync(file, "utf8")).toBe(documents[reference]);
    }
    expect(result.manifest).toBe(path.join(sap, "orders.value-helps.json"));
    expect(result.failed).toEqual([
      { reference: expect.stringContaining("zdemo_carrier_vh"), error: "Not Found" },
    ]);
  });

  it("gives the plugin the documents by its manifest, as an explicit valueHelps map does", async () => {
    const fetched = tempDir();
    await fetchODataMetadata({
      url: `${ROOT}/$metadata`,
      out: path.join(fetched, "sap/orders.xml"),
      fetch: service().fetch,
    });
    const [byManifest] = generateODataModels({
      root: fetched,
      services: [{ name: "orders", metadata: "sap/orders.xml" }],
    });

    const explicit = tempDir();
    mkdirSync(path.join(explicit, "sap"));
    copyFileSync(path.join(VALUE_HELPS_DIR, "orders.xml"), path.join(explicit, "sap/orders.xml"));
    const [byMap] = generateODataModels({
      root: explicit,
      services: [
        { name: "orders", metadata: "sap/orders.xml", valueHelps: valueHelpFixture().files },
      ],
    });

    expect(readFileSync(byManifest!.output, "utf8")).toBe(readFileSync(byMap!.output, "utf8"));
    expect(readFileSync(byManifest!.model!.output, "utf8")).toBe(
      readFileSync(byMap!.model!.output, "utf8"),
    );
  });

  it("fetches again into the same files and removes the documents no longer referenced", async () => {
    const root = tempDir();
    const out = path.join(root, "orders.xml");
    const first = await fetchODataMetadata({ url: ROOT, out, fetch: service().fetch });
    const stale = path.join(root, "orders.value-helps/zdemo_gone_vh.gone.xml");
    writeFileSync(stale, "<edmx:Edmx/>");
    const manifest = path.join(root, "orders.value-helps.json");
    const listedBefore = JSON.parse(readFileSync(manifest, "utf8"));
    listedBefore.valueHelps["../gone/$metadata"] = "orders.value-helps/zdemo_gone_vh.gone.xml";
    writeFileSync(manifest, JSON.stringify(listedBefore));
    const stamp = statSync(first.valueHelps[0]!.file).mtimeMs;

    const second = await fetchODataMetadata({ url: ROOT, out, fetch: service().fetch });

    expect(second.valueHelps).toEqual(first.valueHelps);
    expect(second.removed).toEqual([stale]);
    expect(existsSync(stale)).toBe(false);
    expect(statSync(first.valueHelps[0]!.file).mtimeMs).toBe(stamp);
    expect(Object.keys(JSON.parse(readFileSync(manifest, "utf8")).valueHelps)).toEqual(
      Object.keys(documents).toSorted(),
    );
  });

  it("keeps the document an earlier fetch saved for a reference it cannot read now", async () => {
    const root = tempDir();
    const out = path.join(root, "orders.xml");
    const first = await fetchODataMetadata({ url: ROOT, out, fetch: service().fetch });
    const manifest = path.join(root, "orders.value-helps.json");
    const before = readFileSync(manifest, "utf8");
    const status = first.valueHelps.find(({ file }) => file.endsWith("status.xml"))!;

    const second = await fetchODataMetadata({
      url: ROOT,
      out,
      fetch: service(9, /zdemo_status_vh/).fetch,
    });

    expect(second.failed).toContainEqual({
      reference: status.reference,
      error: "Unavailable",
      kept: status.file,
    });
    expect(second.removed).toEqual([]);
    expect(readFileSync(status.file, "utf8")).toBe(documents[status.reference]);
    expect(readFileSync(manifest, "utf8")).toBe(before);

    // The command reports the failure and the kept document, and removes nothing.
    const lines: string[] = [];
    const code = await runODataCli(["fetch", ROOT, "--out", out], {
      env: {},
      fetch: service(9, /zdemo_status_vh/).fetch,
      log: (line) => lines.push(line),
      error: (line) => lines.push(line),
    });
    expect(code).toBe(1);
    expect(lines).toContainEqual(
      expect.stringMatching(
        /zdemo_status_vh.*: Unavailable; kept .*status\.xml from the last fetch$/,
      ),
    );
    expect(lines.filter((line) => line.startsWith("Removed"))).toEqual([]);

    // Every read fails: every document and the manifest stay as they were.
    const third = await fetchODataMetadata({ url: ROOT, out, fetch: service(15, /srvd_f4/).fetch });
    expect(third.valueHelps).toEqual([]);
    expect(third.failed.filter((f) => f.kept)).toHaveLength(6);
    expect(third.removed).toEqual([]);
    expect(readFileSync(manifest, "utf8")).toBe(before);
    expect(listed(path.join(root, "orders.value-helps"))).toHaveLength(6);
  });

  it("names every document inside its folder, whatever the reference holds", async () => {
    const root = tempDir();
    const plant = Object.keys(documents).find((ref) => ref.includes("zdemo_plant_vh"))!;
    const crafted =
      "../../../../srvd_f4/sap/zdemo_plant_vh/../../../x/0001;ps='p';va='a.b\\..\\c'/$metadata";
    const known = new Set(
      Object.keys(documents).map((ref) => ref.replace("../../../../", `${BASE}/`)),
    );
    // The main document with the crafted reference; the crafted one answers Plant's document.
    const route = (call: RecordedCall): Response => {
      if (call.url === `${ROOT}/$metadata`) {
        return text(orders.replace(plant, crafted), "application/xml");
      }
      const reference = Object.keys(documents).find(
        (ref) => ref.replace("../../../../", `${BASE}/`) === call.url,
      );
      if (reference) return text(documents[reference]!, "application/xml");
      return known.has(call.url) || call.url.includes("carrier")
        ? text("Not Found", "text/plain", { status: 404 })
        : text(documents[plant]!, "application/xml");
    };
    const net = scriptedFetch(...Array.from({ length: 8 }, () => route));
    const result = await fetchODataMetadata({
      url: ROOT,
      out: path.join(root, "orders.xml"),
      fetch: net.fetch,
    });

    const folder = path.join(root, "orders.value-helps");
    const entry = result.valueHelps.find((v) => v.reference === crafted)!;
    expect(path.basename(entry.file)).toBe("x._c.xml");
    for (const { file } of result.valueHelps) {
      expect(path.dirname(file)).toBe(folder);
      expect(path.basename(file)).toMatch(/^[A-Za-z0-9._-]+\.xml$/);
    }
    const manifest = JSON.parse(readFileSync(path.join(root, "orders.value-helps.json"), "utf8"));
    expect(manifest.valueHelps[crafted]).toBe("orders.value-helps/x._c.xml");
    expect(listed(root)).toEqual(["orders.value-helps", "orders.value-helps.json", "orders.xml"]);
  });

  it("runs as the atscript-odata fetch command with basic authentication from the environment", async () => {
    const root = tempDir();
    const net = service();
    const errors: string[] = [];
    const code = await runODataCli(
      [
        "fetch",
        `${ROOT}/$metadata`,
        "--out",
        path.join(root, "orders.xml"),
        "--user",
        "u",
        "--query",
        "sap-client=100",
        "--header",
        "x-trace: on",
      ],
      {
        env: { ODATA_PASSWORD: "p" },
        fetch: net.fetch,
        log: () => {},
        error: (l) => errors.push(l),
      },
    );

    // Carrier's document is missing: the others are saved, and the command says so.
    expect(code).toBe(1);
    expect(errors).toEqual([expect.stringMatching(/zdemo_carrier_vh.*: Not Found$/)]);
    expect(net.calls[0]!.url).toBe(`${ROOT}/$metadata?sap-client=100`);
    expect(net.calls[0]!.headers).toMatchObject({ authorization: "Basic dTpw", "x-trace": "on" });
    expect(listed(path.join(root, "orders.value-helps"))).toHaveLength(6);
  });

  it("fills ${NAME} and ${NAME:-default} in the URL from the environment, in any shell", async () => {
    const root = tempDir();
    const out = path.join(root, "orders.xml");
    // As a package script passes it where the shell expands nothing (Windows cmd, quotes).
    const url = ROOT.replace("https://sap.example.com", "${ODATA_HOST}").replace(
      /0001$/,
      "${ODATA_VERSION:-0001}",
    );
    const quiet = { log: () => {}, error: () => {} };

    const net = service();
    const env = { ODATA_HOST: "https://sap.example.com" };
    expect(
      await runODataCli(["fetch", url, "--out", out], { env, fetch: net.fetch, ...quiet }),
    ).toBe(1);
    expect(net.calls[0]!.url).toBe(`${ROOT}/$metadata`);
    expect(existsSync(out)).toBe(true);

    // A variable that is set wins over the default, as in a shell.
    const other = service(1);
    await runODataCli(["fetch", url, "--out", out], {
      env: { ...env, ODATA_VERSION: "0002" },
      fetch: other.fetch,
      ...quiet,
    });
    expect(other.calls.map((call) => call.url)).toEqual([
      `${BASE}/srvd/sap/zdemo_vh_orders/0002/$metadata`,
    ]);

    // One that is not set and has no default is a usage error: nothing is called.
    const errors: string[] = [];
    const none = service(0);
    const code = await runODataCli(["fetch", url, "--out", out], {
      env: {},
      fetch: none.fetch,
      log: () => {},
      error: (line) => errors.push(line),
    });
    expect(code).toBe(2);
    expect(errors).toEqual(["The URL names ${ODATA_HOST}, which is not set"]);
    expect(none.calls).toEqual([]);
  });

  it("reads every document in --language and writes the language to the manifest", async () => {
    const root = tempDir();
    const net = service();
    const logs: string[] = [];
    const code = await runODataCli(
      ["fetch", ROOT, "--out", path.join(root, "orders.xml"), "--language", "DE"],
      { env: {}, fetch: net.fetch, log: (l) => logs.push(l), error: () => {} },
    );
    expect(code).toBe(1);
    expect(net.calls).toHaveLength(8);
    for (const call of net.calls) {
      expect(new URL(call.url).searchParams.get("sap-language")).toBe("DE");
      expect(call.headers["accept-language"]).toBe("DE");
    }
    const manifest = JSON.parse(readFileSync(path.join(root, "orders.value-helps.json"), "utf8"));
    expect(manifest.language).toBe("DE");
    expect(logs.join("\n")).not.toContain("No --language");
    // The plugin takes it as the service's language.
    const [generated] = generateODataModels({
      root,
      services: [{ name: "orders", metadata: "orders.xml" }],
    });
    expect(readFileSync(generated!.model!.output, "utf8")).toContain('"language":"DE"');
  });

  it("says when it read the documents in no language of its choice", async () => {
    const root = tempDir();
    const logs: string[] = [];
    await runODataCli(["fetch", ROOT, "--out", path.join(root, "orders.xml")], {
      env: {},
      fetch: service().fetch,
      log: (l) => logs.push(l),
      error: () => {},
    });
    expect(logs.join("\n")).toContain("No --language");
    expect(existsSync(path.join(root, "orders.value-helps.json"))).toBe(true);
    const manifest = JSON.parse(readFileSync(path.join(root, "orders.value-helps.json"), "utf8"));
    expect(manifest).not.toHaveProperty("language");
  });

  it("sends an Authorization header given with --header instead of basic authentication", async () => {
    const root = tempDir();
    const net = service();
    const code = await runODataCli(
      [
        "fetch",
        ROOT,
        "--out",
        path.join(root, "orders.xml"),
        "--header",
        "authorization: Bearer t",
      ],
      {
        env: { ODATA_USER: "u", ODATA_PASSWORD: "p" },
        fetch: net.fetch,
        log: () => {},
        error: () => {},
      },
    );
    expect(code).toBe(1);
    for (const call of net.calls) expect(call.headers.authorization).toBe("Bearer t");
  });
});
