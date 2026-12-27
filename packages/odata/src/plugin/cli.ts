import path from "node:path";
import { parseArgs } from "node:util";

import type { ODataFetch } from "../transport/types";
import { fetchODataMetadata } from "./fetch";

const USAGE = `Usage: atscript-odata fetch <$metadata URL> --out <file> [options]

Saves the $metadata of an OData service, every value-help document it references
(OData v4 Common.ValueListReferences) and a manifest the OData plugin reads.

The URL may name environment variables, \${NAME} or \${NAME:-default}, filled in
by the command in any shell: http://localhost:\${PORT:-4004}/odata/v4/catalog

Options:
  --out <file>            where to save the $metadata, e.g. src/odata/sales.xml
  --user <name>           basic authentication user (default: $ODATA_USER), unless a
                          --header sets Authorization
  --password <secret>     basic authentication password (default: $ODATA_PASSWORD)
  --header "Name: value"  a header for every call; repeatable
  --query name=value      a query option for every call, e.g. sap-client=100; repeatable
  --language <code>       read the documents in this language (sap-language and
                          Accept-Language), e.g. EN, and write it to the manifest,
                          where the OData plugin takes it as the service's language
  --help                  show this text`;

/** What the CLI runs against; the process's own by default. */
export interface TODataCliIO {
  env?: Record<string, string | undefined>;
  fetch?: ODataFetch;
  log?: (line: string) => void;
  error?: (line: string) => void;
}

/**
 * The URL with `${NAME}` and `${NAME:-default}` filled in from `env`, as a POSIX shell does, so a
 * package script reads the same in every shell (Windows `cmd` expands neither). A variable that
 * is not set or empty takes the default; without one it is an error.
 */
function expandUrl(url: string, env: Record<string, string | undefined>): string {
  return url.replace(
    /\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}/g,
    (_, name: string, fallback?: string) => {
      const value = env[name] || fallback;
      if (value === undefined) throw new Error(`The URL names \${${name}}, which is not set`);
      return value;
    },
  );
}

function pairs(values: string[] | undefined, separator: string, what: string): [string, string][] {
  return (values ?? []).map((value) => {
    const at = value.indexOf(separator);
    if (at <= 0) throw new Error(`${what} "${value}" is not of the form name${separator}value`);
    return [value.slice(0, at).trim(), value.slice(at + 1).trim()];
  });
}

/** A file as the output names it: relative to the working directory. */
const shown = (file: string) => path.relative(process.cwd(), file) || file;

/**
 * Runs `atscript-odata` with the arguments after the program name and resolves with the exit code:
 * `0` when everything was saved, `1` when something could not be read (the rest is saved), `2`
 * for a usage error.
 */
export async function runODataCli(args: string[], io: TODataCliIO = {}): Promise<number> {
  const env = io.env ?? process.env;
  const log = io.log ?? ((line: string) => console.log(line));
  const error = io.error ?? ((line: string) => console.error(line));

  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        out: { type: "string" },
        user: { type: "string" },
        password: { type: "string" },
        header: { type: "string", multiple: true },
        query: { type: "string", multiple: true },
        language: { type: "string" },
        help: { type: "boolean" },
      },
    });
  } catch (caught) {
    error(`${caught instanceof Error ? caught.message : String(caught)}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    log(USAGE);
    return 0;
  }
  const [command, given, ...rest] = positionals;
  if (command !== "fetch" || !given || rest.length > 0 || !values.out) {
    error(USAGE);
    return 2;
  }

  let url: string;
  let headers: Record<string, string>;
  let query: [string, string][];
  try {
    url = expandUrl(given, env);
    headers = Object.fromEntries(pairs(values.header, ":", "The header"));
    query = pairs(values.query, "=", "The query option");
  } catch (caught) {
    error((caught as Error).message);
    return 2;
  }
  // An explicit Authorization header wins over basic authentication from flags or environment.
  const authorized = Object.keys(headers).some((name) => name.toLowerCase() === "authorization");
  const user = authorized ? undefined : (values.user ?? env.ODATA_USER);
  if (user) {
    const password = values.password ?? env.ODATA_PASSWORD;
    if (password === undefined) {
      error(`A password for "${user}" is needed: set ODATA_PASSWORD or pass --password`);
      return 2;
    }
    headers.Authorization = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  }

  try {
    const result = await fetchODataMetadata({
      url,
      out: values.out,
      headers,
      query,
      ...(values.language ? { language: values.language } : {}),
      ...(io.fetch ? { fetch: io.fetch } : {}),
    });
    log(`Saved ${shown(result.metadata)}`);
    if (result.manifest) {
      log(`Saved ${result.valueHelps.length} value-help document(s) and ${shown(result.manifest)}`);
    }
    if (!values.language) {
      log(
        "No --language: the documents are in the language the service picked. Name the language they are in with the service's `language` in the OData plugin, or fetch again with --language.",
      );
    }
    for (const file of result.removed) log(`Removed ${shown(file)}, no longer referenced`);
    for (const { reference, error: reason, kept } of result.failed) {
      const keeping = kept ? `; kept ${shown(kept)} from the last fetch` : "";
      error(`Could not read the value-help document ${reference}: ${reason}${keeping}`);
    }
    return result.failed.length > 0 ? 1 : 0;
  } catch (caught) {
    error(`Could not fetch ${url}: ${caught instanceof Error ? caught.message : String(caught)}`);
    return 1;
  }
}
