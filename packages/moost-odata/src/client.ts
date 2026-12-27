import {
  ClientError,
  TransportError,
  type ClientOptions,
  type ServerError,
} from "@atscript/db-client";
import type { ODataCallAnswer, ODataOperationRef } from "@atscript/odata";

/**
 * Options of {@link operationsClient}: the `fetch` and `headers` of `@atscript/db-client`'s
 * `ClientOptions`, as the page's tables have them.
 */
export type ODataOperationsClientOptions = Pick<ClientOptions, "fetch" | "headers">;

/** The caller of a Moost server's operations routes; see {@link operationsClient}. */
export interface ODataOperationsClient {
  /**
   * Calls an unbound operation by its handle of the model module's `ops` (`ops.GetPrice`):
   * `POST <baseUrl>/<operation>`, the parameters as the JSON body. The handle types the call:
   * `params` is required when the operation has a required parameter, and the answer's `value`
   * is its result. Answers what the route answers, `{ value, message?, messages?, details? }`.
   *
   * @throws `ClientError` of `@atscript/db-client` for an answer that is not `2xx` (its JSON body,
   * the status text for a body that is none: a `400` with the parameters' entries, `404` for an
   * operation the live service no longer has; the wait of a `Retry-After` on a `429` or `503` as
   * `errors[0].params.retryAfter`, in seconds, as `Client` has it), `TransportError` when the server cannot be reached
   * or its answer is no JSON, and `Error` for a handle of a bound operation (a db action of its
   * table's controller: `client.action(name, ids, input)`).
   */
  call<P, R>(
    operation: ODataOperationRef<P, R>,
    ...params: {} extends P ? [params?: NoInfer<P>] : [params: NoInfer<P>]
  ): Promise<ODataCallAnswer<R>>;
}

/**
 * The body of an answer `429` or `503` with the wait its `Retry-After` names, in seconds, where
 * `Client` of db-client puts it: on the first entry, or on one of its own with the body's message
 * when there is none. A Moost server that names the wait in an entry itself is left as it is.
 */
function withRetryAfter(body: ServerError, res: Response): ServerError {
  const value = res.status === 429 || res.status === 503 ? res.headers.get("retry-after") : null;
  if (!value?.trim()) return body;
  const seconds = /^\d+$/.test(value.trim())
    ? Number(value)
    : Math.max(0, Math.ceil((Date.parse(value) - Date.now()) / 1000));
  const errors = body.errors ?? [];
  if (Number.isNaN(seconds) || errors.some((entry) => entry.params?.retryAfter !== undefined)) {
    return body;
  }
  const [first = { path: "", message: body.message }, ...rest] = errors;
  const params = { ...first.params, retryAfter: seconds };
  return { ...body, errors: [{ ...first, params }, ...rest] };
}

/**
 * The browser's caller of a Moost server's operations controller, the leaf you declare over the
 * generated operations base (`@Controller("api/sales/ops")`): `baseUrl` is that controller's
 * path. It ships no OData and no server code, only `fetch`:
 *
 * ```ts
 * import { operationsClient } from "@atscript/moost-odata/client";
 * import { ops } from "./odata/sales.model.gen";
 *
 * const salesOps = operationsClient("/api/sales/ops");
 * const { value } = await salesOps.call(ops.GetPrice, { Material: "M-100" });
 * ```
 *
 * Importing `ops` costs the page the handles only: the bundler drops the model they sit next to.
 */
export function operationsClient(
  baseUrl: string,
  options: ODataOperationsClientOptions = {},
): ODataOperationsClient {
  const base = baseUrl.replace(/\/+$/, "");
  return {
    async call(operation: ODataOperationRef<unknown>, params?: unknown) {
      if (operation.entitySet !== undefined) {
        throw new Error(
          `operationsClient: "${operation.operation}" is bound to "${operation.entitySet}"; the operations controller serves unbound operations only, a bound one is a db action of its table's controller`,
        );
      }
      const url = `${base}/${encodeURIComponent(operation.operation)}`;
      const own = typeof options.headers === "function" ? await options.headers() : options.headers;
      const init: RequestInit = {
        method: "POST",
        headers: { ...own, "Content-Type": "application/json" },
        body: JSON.stringify(params ?? {}),
      };
      let res: Response;
      try {
        res = await (options.fetch ?? fetch)(url, init);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        throw new TransportError("POST", url, message, cause);
      }
      if (!res.ok) {
        const said: unknown = await res.json().catch(() => undefined);
        const body =
          typeof said === "object" && said !== null && !Array.isArray(said)
            ? (said as ServerError)
            : { message: res.statusText || `HTTP ${res.status}`, statusCode: res.status };
        throw new ClientError(res.status, withRetryAfter(body, res));
      }
      return res.json().catch((cause: unknown) => {
        throw new TransportError("POST", url, `HTTP ${res.status} body is not JSON`, cause);
      });
    },
  } as ODataOperationsClient;
}
