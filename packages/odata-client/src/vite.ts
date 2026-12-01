import { readdirSync } from "node:fs";

import { loadEnv, type Plugin, type ProxyOptions } from "vite";

/** The file that tells the BSP upload which files to store byte for byte. */
const BINARY_FILE = ".Ui5RepositoryBinaryFiles";

/** Extensions listed in {@link BINARY_FILE} by default. */
const BINARY = [
  ..."png jpg jpeg gif webp avif ico svg".split(" "),
  ..."woff2 woff ttf otf eot".split(" "),
  ..."pdf xlsx zip mp4 webm".split(" "),
];

/** Extensions the upload stores as text without being told. */
const TEXT = ["html", "js", "css", "json"];

export interface BspAppOptions {
  /**
   * The name the app is uploaded under in `/UI5/UI5_REPOSITORY_LOAD` (`zui_my_app`, or
   * `/abc/myapp` in a namespace). The base URL is built from it, so a renamed app is built again.
   */
  app: string;
  /** Further extensions to upload byte for byte, beyond the defaults: `["heic"]`. */
  binary?: string[];
}

/**
 * A Vite plugin that builds a browser-client app for the BSP repository of an SAP ABAP system:
 * `base` is the app's URL there, `.Ui5RepositoryBinaryFiles` lists the binary file types, and a
 * build with a file type the upload would skip fails. With `SAP_HOST` in the environment (or
 * `.env.local`), the dev server forwards `/sap/opu` and `/sap/public` to it, signed in with
 * `SAP_COOKIE`, else `SAP_USER` / `SAP_PASSWORD`.
 */
export function bspApp({ app, binary = [] }: BspAppOptions): Plugin {
  const name = app.toLowerCase().replace(/^\/+|\/+$/g, "");
  const base = `/sap/bc/ui5_ui5/${name.includes("/") ? name : `sap/${name}`}/`;
  const types = [...BINARY, ...binary];
  return {
    name: "atscript-odata:bsp-app",
    config(config, { command, mode }) {
      if (command !== "serve") return { base };
      const env = loadEnv(mode, config.root ?? process.cwd(), "SAP_");
      return env.SAP_HOST ? { base, server: { proxy: sapProxy(env) } } : { base };
    },
    generateBundle() {
      const source = types.map((ext) => `^.*\\.${ext}$\n`).join("");
      this.emitFile({ type: "asset", fileName: BINARY_FILE, source });
    },
    writeBundle({ dir }) {
      const known = new Set([...TEXT, ...types]);
      for (const file of readdirSync(dir ?? "", { recursive: true, withFileTypes: true })) {
        const ext = /\.([^.]+)$/.exec(file.name)?.[1];
        if (!file.isFile() || file.name === BINARY_FILE || (ext && known.has(ext))) continue;
        this.error(
          `The BSP upload would skip "${file.name}": ` +
            (ext ? `add "${ext}" to the binary option of bspApp()` : "give it an extension"),
        );
      }
    },
  };
}

/** The dev server's routes to the SAP system, signed in with the cookie or else the user. */
function sapProxy(env: Record<string, string>): Record<string, ProxyOptions> {
  const route: ProxyOptions = { target: env.SAP_HOST, changeOrigin: true };
  if (env.SAP_COOKIE) route.headers = { cookie: env.SAP_COOKIE };
  else if (env.SAP_USER) route.auth = `${env.SAP_USER}:${env.SAP_PASSWORD ?? ""}`;
  return { "/sap/opu": route, "/sap/public": { ...route } };
}
