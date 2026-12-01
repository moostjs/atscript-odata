import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { build, type ConfigEnv, type UserConfig } from "vite-plus";

import { bspApp, type BspAppOptions } from "../vite";

const FIXTURE = path.resolve(import.meta.dirname, "fixtures/bsp-app");
const SCRATCH = path.resolve(import.meta.dirname, "../../node_modules/.odata-client-tests");

let scratch: string;

beforeAll(() => {
  mkdirSync(SCRATCH, { recursive: true });
  scratch = mkdtempSync(path.join(SCRATCH, "bsp-"));
});

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

afterEach(() => vi.unstubAllEnvs());

/** A fresh directory under the test's scratch directory. */
function dir(name: string): string {
  const created = path.join(scratch, name);
  mkdirSync(created, { recursive: true });
  return created;
}

function config(options: BspAppOptions, env: ConfigEnv, user: UserConfig = {}): UserConfig {
  const hook = bspApp(options).config as (config: UserConfig, env: ConfigEnv) => UserConfig;
  return hook(user, env);
}

const BUILD: ConfigEnv = { command: "build", mode: "production" };
const SERVE: ConfigEnv = { command: "serve", mode: "development" };

describe("bspApp: base", () => {
  it("is the app's URL in the BSP repository, lower-case", () => {
    expect(config({ app: "ZUI_MY_APP" }, BUILD)).toEqual({
      base: "/sap/bc/ui5_ui5/sap/zui_my_app/",
    });
    expect(config({ app: "zui_my_app" }, SERVE).base).toBe("/sap/bc/ui5_ui5/sap/zui_my_app/");
  });

  it("puts a namespaced app under its namespace", () => {
    expect(config({ app: "/ABC/MYAPP" }, BUILD).base).toBe("/sap/bc/ui5_ui5/abc/myapp/");
  });
});

describe("bspApp: .Ui5RepositoryBinaryFiles", () => {
  function emitted(options: BspAppOptions): { fileName: string; source: string } {
    const emitFile = vi.fn();
    (bspApp(options).generateBundle as (this: unknown) => void).call({ emitFile });
    expect(emitFile).toHaveBeenCalledTimes(1);
    return emitFile.mock.calls[0]![0] as { fileName: string; source: string };
  }

  it("lists one pattern per binary extension, LF endings", () => {
    const file = emitted({ app: "zui_my_app" });
    expect(file.fileName).toBe(".Ui5RepositoryBinaryFiles");
    const lines = file.source.split("\n");
    expect(lines.at(-1)).toBe("");
    expect(lines).toContain("^.*\\.png$");
    expect(lines).toContain("^.*\\.woff2$");
    expect(lines).not.toContain("^.*\\.js$");
    expect(file.source).not.toContain("\r");
  });

  it("adds the extensions of the binary option", () => {
    expect(emitted({ app: "zui_my_app", binary: ["heic"] }).source).toMatch(
      /\n\^\.\*\\\.heic\$\n$/,
    );
  });
});

describe("bspApp: the file type check", () => {
  function check(options: BspAppOptions, out: string): void {
    const hook = bspApp(options).writeBundle as (this: unknown, output: { dir: string }) => void;
    const context = {
      error(message: string): never {
        throw new Error(message);
      },
    };
    hook.call(context, { dir: out });
  }

  function output(name: string, files: string[]): string {
    const out = dir(name);
    for (const file of files) {
      mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
      writeFileSync(path.join(out, file), "");
    }
    return out;
  }

  const COVERED = [
    "index.html",
    ".Ui5RepositoryBinaryFiles",
    "assets/index-1a2b.js",
    "assets/index-1a2b.css",
    "assets/logo-1a2b.png",
    "fonts/inter.woff2",
    "data.json",
  ];

  it("passes when the upload knows every file type", () => {
    expect(() => check({ app: "zui_my_app" }, output("covered", COVERED))).not.toThrow();
  });

  it("fails on a type the upload does not know, naming the extension to add", () => {
    const out = output("uncovered", [...COVERED, "assets/photo-1a2b.heic"]);
    expect(() => check({ app: "zui_my_app" }, out)).toThrow(
      'The BSP upload would skip "photo-1a2b.heic": add "heic" to the binary option of bspApp()',
    );
    expect(() => check({ app: "zui_my_app", binary: ["heic"] }, out)).not.toThrow();
  });
});

describe("bspApp: dev proxy", () => {
  let root: string;

  beforeAll(() => {
    root = dir("env");
  });

  function proxy(): UserConfig["server"] {
    return config({ app: "zui_my_app" }, SERVE, { root }).server;
  }

  it("is not set up without SAP_HOST", () => {
    vi.stubEnv("SAP_HOST", "");
    vi.stubEnv("SAP_USER", "DEVELOPER");
    expect(proxy()).toBeUndefined();
  });

  it("forwards /sap/opu and /sap/public with basic auth", () => {
    vi.stubEnv("SAP_HOST", "https://my-sap-host");
    vi.stubEnv("SAP_USER", "DEVELOPER");
    vi.stubEnv("SAP_PASSWORD", "secret");
    vi.stubEnv("SAP_COOKIE", "");
    const route = { target: "https://my-sap-host", changeOrigin: true, auth: "DEVELOPER:secret" };
    expect(proxy()).toEqual({ proxy: { "/sap/opu": route, "/sap/public": route } });
  });

  it("sends the cookie, preferred over the user", () => {
    vi.stubEnv("SAP_HOST", "https://my-sap-host");
    vi.stubEnv("SAP_USER", "DEVELOPER");
    vi.stubEnv("SAP_COOKIE", "MYSAPSSO2=abc; SAP_SESSIONID_XYZ_100=def");
    const route = {
      target: "https://my-sap-host",
      changeOrigin: true,
      headers: { cookie: "MYSAPSSO2=abc; SAP_SESSIONID_XYZ_100=def" },
    };
    expect(proxy()).toEqual({ proxy: { "/sap/opu": route, "/sap/public": route } });
  });

  it("reads .env.local", () => {
    vi.stubEnv("SAP_HOST", undefined);
    vi.stubEnv("SAP_USER", undefined);
    vi.stubEnv("SAP_COOKIE", undefined);
    const local = dir("env-local");
    writeFileSync(path.join(local, ".env.local"), "SAP_HOST=https://my-sap-host\n");
    const server = config({ app: "zui_my_app" }, SERVE, { root: local }).server;
    expect(server?.proxy?.["/sap/opu"]).toEqual({
      target: "https://my-sap-host",
      changeOrigin: true,
    });
  });
});

describe("bspApp: a Vite build", () => {
  function viteBuild(outDir: string, publicDir?: string): ReturnType<typeof build> {
    return build({
      root: FIXTURE,
      configFile: false,
      logLevel: "silent",
      publicDir: publicDir ?? false,
      plugins: [bspApp({ app: "zui_my_app" })],
      build: { outDir, assetsInlineLimit: 0 },
    });
  }

  it("writes the base into index.html and the control file at the root", async () => {
    const out = dir("build");
    await viteBuild(out);
    const html = readFileSync(path.join(out, "index.html"), "utf8");
    expect(html).toMatch(/src="\/sap\/bc\/ui5_ui5\/sap\/zui_my_app\/assets\/[\w-]+\.js"/);
    expect(html).toMatch(/src="\/sap\/bc\/ui5_ui5\/sap\/zui_my_app\/assets\/logo-[\w-]+\.png"/);
    const control = readFileSync(path.join(out, ".Ui5RepositoryBinaryFiles"), "utf8");
    expect(control.split("\n")).toContain("^.*\\.png$");
  });

  it("fails on a file type the upload does not know", async () => {
    await expect(viteBuild(dir("build-heic"), path.join(FIXTURE, "heic"))).rejects.toThrow(
      /photo\.heic.*add "heic" to the binary option/,
    );
  });
});
