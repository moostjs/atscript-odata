import { ClientError, TransportError, type ClientOptions } from "@atscript/db-client";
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
   * operation the live service no longer has), `TransportError` when the server cannot be reached
   * or its answer is no JSON, and `Error` for a handle of a bound operation (a db action of its
   * table's controller: `client.action(name, ids, input)`).
   */
  call<P, R>(
    operation: ODataOperationRef<P, R>,
    ...params: {} extends P ? [params?: NoInfer<P>] : [params: NoInfer<P>]
  ): Promise<ODataCallAnswer<R>>;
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
        const body = await res.json().catch(() => ({
          message: res.statusText || `HTTP ${res.status}`,
          statusCode: res.status,
        }));
        throw new ClientError(res.status, body);
      }
      return res.json().catch((cause: unknown) => {
        throw new TransportError("POST", url, `HTTP ${res.status} body is not JSON`, cause);
      });
    },
  } as ODataOperationsClient;
}
