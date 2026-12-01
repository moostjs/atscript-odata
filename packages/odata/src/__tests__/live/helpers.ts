import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";

import type { ServiceModel } from "../../edm/model";
import { odataPlugin, type TODataPluginService } from "../../plugin";
import type { ODataFetch } from "../../transport/types";
import { compileDir, plainTempDir, tempDir } from "../emit/compile";
import { FIXTURES_DIR, VALUE_HELPS_DIR } from "../edm/helpers";

export const HOST = "https://odata.example.com";

/** A generated module, the app module that annotates it, and the model module. */
export interface LiveProject {
  types: Record<string, TAtscriptAnnotatedType>;
  app: Record<string, TAtscriptAnnotatedType>;
  model: ServiceModel;
  diagnostics: string[];
}

/**
 * Compiles `xml` as the service `s` with the OData plugin (`language` and the other service
 * options as given) next to `app.as`, the app's own annotate blocks, and loads every module
 * afresh: each project is a module of its own.
 */
export async function compileProject(
  xml: string,
  app = "",
  service: Partial<TODataPluginService> = {},
  files: Record<string, string> = {},
): Promise<LiveProject> {
  const root = tempDir();
  const src = path.join(root, "src");
  mkdirSync(src);
  writeFileSync(path.join(src, "svc.xml"), xml);
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(src, name), content);
  writeFileSync(path.join(src, "app.as"), app || 'import { } from "./svc"\n');
  const plugin = odataPlugin({ services: [{ name: "s", metadata: "svc.xml", ...service }] });
  const compiled = await compileDir(src, plugin);
  const appModule = app ? await compiled.load("app.as") : {};
  const types = await compiled.load("svc.as");
  const copy = path.join(plainTempDir(), "model.gen.ts");
  copyFileSync(path.join(src, "svc.model.gen.ts"), copy);
  const { model } = (await import(/* @vite-ignore */ pathToFileURL(copy).href)) as {
    model: ServiceModel;
  };
  return { types, app: appModule, model, diagnostics: compiled.diagnostics };
}

export const fixture = (name: string) => readFileSync(path.join(FIXTURES_DIR, name), "utf8");
export const valueHelpFile = (name: string) =>
  readFileSync(path.join(VALUE_HELPS_DIR, name), "utf8");

export interface Call {
  url: string;
  headers: Record<string, string>;
}

/**
 * A `fetch` answering a `$metadata` read by the first route whose key the decoded URL contains:
 * the XML, or a status for a failure. Anything else is a `404`.
 */
export function routedFetch(routes: Record<string, string | number>): {
  fetch: ODataFetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const fetch: ODataFetch = async (url, init) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries((init.headers ?? {}) as Record<string, string>)) {
      headers[name.toLowerCase()] = value;
    }
    calls.push({ url: decodeURIComponent(url), headers });
    const decoded = decodeURIComponent(url).split("?", 1)[0]!;
    const key = Object.keys(routes).find((route) => decoded.includes(route));
    const answer = key === undefined ? 404 : routes[key]!;
    return typeof answer === "number"
      ? new Response("failed", { status: answer, headers: { "content-type": "text/plain" } })
      : new Response(answer, { status: 200, headers: { "content-type": "application/xml" } });
  };
  return { fetch, calls };
}
