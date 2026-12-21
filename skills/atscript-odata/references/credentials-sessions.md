# Credentials and sessions (Moost server)

A Moost server authenticates and authorizes its own users (Aooth https://aooth.moost.org, or any Moost auth). Its connection to the OData service is an integration with a **technical user**: the service never sees the end users, and the server never passes on the incoming request's `Authorization` header or cookies. The space's `init` holds those credentials; the space keeps the sessions with the service by itself. In the browser there is nothing to configure: the browser's login and cookies are the credentials.

## Quick start

```ts
import { createODataSpace } from "@atscript/db-odata";
import { basicAuth, callTimeout, combineAuth } from "@atscript/moost-odata";

const space = createODataSpace({
  baseUrl: "https://my-gateway.example.com/sap/opu/odata/sap/ZDEMO_ORDERS_SRV",
  query: { "sap-client": "100" },
  model,
  types: sales,
  init: combineAuth(
    basicAuth({ user: process.env.ODATA_USER!, password: process.env.ODATA_PASSWORD! }),
    callTimeout(15_000),
  ),
  // sessions: { ttl: 20 * 60_000, max: 100 }, // optional; false = none
});
```

`init` runs once per table operation inside the HTTP request (Wooks' `AsyncLocalStorage` event context), and once for `space.connect()`'s `$metadata` read at start (outside any request). The ETag read, CSRF fetch and the write itself all carry its result.

## Strategies (each an `ODataAuth`)

| Strategy                         | Sends                                                                                  |
| -------------------------------- | -------------------------------------------------------------------------------------- |
| `basicAuth({ user, password })`  | `Authorization: Basic …`                                                               |
| `bearerAuth(token)`              | `Authorization: Bearer …`, fixed token                                                 |
| `bearerAuth((request) => token)` | token asked at every table operation: cache + refresh there (OAuth client-credentials) |
| `staticHeaders({ … })`           | fixed headers: a credential in a header of its own (API key)                           |
| `callTimeout(ms)`                | abort signal per table operation (`504` on timeout)                                    |
| `combineAuth(a, b, …)`           | all merged in order; later header (any case) / session wins; signals combined          |
| own function                     | whatever `{ headers, signal, … }` it returns; `currentIncomingRequest()` inside        |

```ts
// a token that expires
let token: { value: string; expiresAt: number } | undefined;
const auth = bearerAuth(async () => {
  if (!token || token.expiresAt < Date.now() + 60_000) token = await fetchClientCredentialsToken(); // yours
  return token.value;
});

// own function: per-tenant technical token
const perTenant: ODataAuth = async () => {
  const tenant = currentIncomingRequest().header("x-tenant") ?? "default";
  return { headers: { Authorization: `Bearer ${await tokenOfTenant(tenant)}` } };
};
```

## Sessions (automatic)

- One per credential the calls send: key = SHA-256 of the call's headers, `Accept-Language` and trace headers (`traceparent`, `tracestate`, `x-request-id`, `x-correlation-id`, `sap-passport`) left out; any other per-call header → a new session per call. A `headers` function on the space is called as `init` is (once per operation; `init` wins) and keys the session alike. One technical user → one session; a rotated token → a new one. Two credentials never share a session or CSRF token.
- Holds the service's cookies and the CSRF token a write needs (SAP binds it to the session cookie).
- `sessions: { ttl, max }` on `createODataSpace`: defaults `DEFAULT_SESSION_TTL` (30 min) and `DEFAULT_MAX_SESSIONS` (1000) from `@atscript/db-odata`; type `ODataSessionOptions`. `sessions: false` = none. A dropped session is no error.
- Calls without credentials stay stateless.

## Rules

| #   | Rule                                                                                                                                                                                                                                                     |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Authorization of end users is the server's job (guards, scopes, moost-db hooks, Aooth) — the service cannot tell users apart. The technical user needs the rights of everything served.                                                                  |
| 2   | Never forward the incoming `Authorization` header or cookies; there is no strategy for it.                                                                                                                                                               |
| 3   | Refused credentials are the server's fault: service `401`/`403` → `502` `STORE_FAILED`; an HTML login page or a redirected write → `502` `STORE_FAILED` ([errors.md](errors.md)).                                                                        |
| 4   | A write without a session (no credentials, or `sessions: false`) → `502` `STORE_FAILED`, the remedy in the logged cause ([invariants.md](invariants.md) #8).                                                                                             |
| 5   | Keep `ttl` ≤ the service's own session idle timeout.                                                                                                                                                                                                     |
| 6   | Credentials stay on the server (env / secret store), never in the browser bundle.                                                                                                                                                                        |
| 7   | Outside an HTTP request (the start read, jobs, scripts) `currentIncomingRequest()` has no headers. `cookie(name)` is Wooks' `useCookies`: name matched in any case, split only at `"; "`, an empty value → `undefined`, a quoted value keeps its quotes. |
| 8   | An error thrown by a strategy reaches the caller unchanged; throw an `HttpError` to choose the status.                                                                                                                                                   |

## Key imports

```ts
import {
  basicAuth,
  bearerAuth,
  staticHeaders,
  callTimeout,
  combineAuth,
  currentIncomingRequest,
} from "@atscript/moost-odata";
import type { ODataAuth, IncomingRequest } from "@atscript/moost-odata";
import { DEFAULT_SESSION_TTL, DEFAULT_MAX_SESSIONS } from "@atscript/db-odata";
import type { ODataSessionOptions } from "@atscript/db-odata";
```

## References

| Domain | File                   | When                                  |
| ------ | ---------------------- | ------------------------------------- |
| Server | [server.md](server.md) | The space, `connect()`, controllers   |
| Writes | [writes.md](writes.md) | CSRF and sessions from the write side |
| Errors | [errors.md](errors.md) | How refused credentials are answered  |

## See also

- https://odata.atscript.dev/guide/credentials-sessions · https://odata.atscript.dev/api/moost-odata · https://odata.atscript.dev/api/db-odata#odatasessionoptions
