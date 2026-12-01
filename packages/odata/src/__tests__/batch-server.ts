/**
 * A fake OData service for `$batch` tests, self-contained so the tests of other packages can use
 * it too: single calls go to a handler as they are, a `$batch` part by part, answered as SAP
 * Gateway and SAP CAP answer one.
 */

const CRLF = "\r\n";

export interface ServerOptions {
  /** `false`: the service has no batch endpoint, a `$batch` is answered `404`. */
  batch?: false;
}

/** A request as the handler sees it, sent alone or as a part of a `$batch`. */
export interface Received {
  method: string;
  /** The URL below the service root, percent-encoding undone: `OrderSet('1')?$top=2`. */
  resource: string;
  headers: Record<string, string>;
  body?: string;
  /** The part's Content-ID, in a `$batch` changeset on v4. */
  contentId?: string;
}

export type Handler = (request: Received) => Response | Promise<Response>;

/** A part of a `$batch` request: a request line, or a changeset of them. */
export type SentItem = string | { changeset: string[] };

export interface Server {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** `METHOD resource` of every HTTP call, the token fetches included. */
  log: string[];
  /** The request lines of every `$batch`, by item. */
  batches: SentItem[][];
  /** The headers of every HTTP call, lower-case names. */
  headers: Record<string, string>[];
  /** The signal of every HTTP call. */
  signals: (AbortSignal | undefined)[];
  /** Holds every answer back until this resolves. */
  gate?: Promise<void>;
}

function lowerCase(headers: HeadersInit | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  new Headers(headers).forEach((value, name) => {
    map[name] = value;
  });
  return map;
}

/** The texts between the delimiters of `boundary`, each without its own line ends around it. */
function partsOf(body: string, boundary: string): string[] {
  return body
    .split(`--${boundary}`)
    .slice(1)
    .filter((chunk) => !chunk.startsWith("--"))
    .map((chunk) => chunk.replace(/^\r\n/, "").replace(/\r\n$/, ""));
}

function splitHead(text: string): [head: string, rest: string] {
  const at = text.indexOf(CRLF + CRLF);
  return at < 0 ? [text, ""] : [text.slice(0, at), text.slice(at + 4)];
}

function headerLines(head: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of head.split(CRLF)) {
    const colon = line.indexOf(":");
    if (colon > 0)
      headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return headers;
}

/** The request of a part: its request line, headers and body. */
function partRequest(part: string): Received & { line: string } {
  const [mime, http] = splitHead(part);
  const [head, body] = splitHead(http);
  const [line = "", ...rest] = head.split(CRLF);
  const [method = "", target = ""] = line.split(" ");
  const received: Received & { line: string } = {
    line: `${method} ${decodeURIComponent(target)}`,
    method,
    resource: decodeURIComponent(target),
    headers: headerLines(rest.join(CRLF)),
  };
  if (body !== "") received.body = body;
  const contentId = headerLines(mime)["content-id"];
  if (contentId !== undefined) received.contentId = contentId;
  return received;
}

async function answerPart(response: Response, contentId?: string): Promise<string> {
  const head: string[] = [];
  response.headers.forEach((value, name) => head.push(`${name}: ${value}`));
  const inner = [
    `HTTP/1.1 ${response.status} ${response.statusText}`,
    ...head,
    "",
    await response.text(),
  ];
  const mime = ["Content-Type: application/http", "Content-Transfer-Encoding: binary"];
  if (contentId !== undefined) mime.push(`Content-ID: ${contentId}`);
  return [...mime, "", ...inner].join(CRLF);
}

function multipart(boundary: string, parts: string[]): string {
  return (
    parts.map((part) => `--${boundary}${CRLF}${part}${CRLF}`).join("") + `--${boundary}--${CRLF}`
  );
}

const isOk = (response: Response): boolean => response.status >= 200 && response.status < 300;

/**
 * Answers a `$batch` as SAP Gateway and SAP CAP do: every part by the handler, a changeset whose
 * requests all succeed as a nested multipart, one that fails as its first failure alone.
 */
async function answerBatch(
  server: Server,
  handler: Handler,
  body: string,
  type: string,
): Promise<Response> {
  const boundary = /boundary=(\S+)/.exec(type)![1]!;
  const sent: SentItem[] = [];
  const parts: string[] = [];
  for (const part of partsOf(body, boundary)) {
    const [mime, rest] = splitHead(part);
    const nested = /boundary=(\S+)/.exec(headerLines(mime)["content-type"] ?? "")?.[1];
    if (!nested) {
      const request = partRequest(part);
      sent.push(request.line);
      parts.push(await answerPart(await handler(request)));
      continue;
    }
    const requests = partsOf(rest, nested).map(partRequest);
    sent.push({ changeset: requests.map((request) => request.line) });
    const answers = await Promise.all(requests.map(async (request) => handler(request)));
    const failed = answers.findIndex((answer) => !isOk(answer));
    if (failed >= 0) {
      parts.push(await answerPart(answers[failed]!, requests[failed]!.contentId));
      continue;
    }
    const inner = await Promise.all(
      answers.map((answer, index) => answerPart(answer, requests[index]!.contentId)),
    );
    parts.push(`Content-Type: multipart/mixed; boundary=cs${CRLF}${CRLF}${multipart("cs", inner)}`);
  }
  server.batches.push(sent);
  return new Response(multipart("b", parts), {
    status: 202,
    headers: { "content-type": "multipart/mixed; boundary=b" },
  });
}

export function server(root: string, handler: Handler, options: ServerOptions = {}): Server {
  const self: Server = {
    log: [],
    batches: [],
    headers: [],
    signals: [],
    fetch: async (url, init) => {
      const method = init.method ?? "GET";
      const resource = decodeURIComponent(url.slice(root.length + 1));
      const headers = lowerCase(init.headers);
      self.log.push(`${method} ${resource}`);
      self.headers.push(headers);
      self.signals.push(init.signal ?? undefined);
      if (init.signal?.aborted) throw init.signal.reason;
      await self.gate;
      if (init.signal?.aborted) throw init.signal.reason;
      if (method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { "x-csrf-token": "T1", "set-cookie": "sid=s1; path=/" },
        });
      }
      const body = typeof init.body === "string" ? init.body : undefined;
      if (resource.startsWith("$batch")) {
        if (options.batch === false) return new Response("Not Found", { status: 404 });
        return answerBatch(self, handler, body ?? "", headers["content-type"] ?? "");
      }
      const received: Received = { method, resource, headers };
      if (body !== undefined) received.body = body;
      return handler(received);
    },
  };
  return self;
}
