# Deploy into an SAP system (BSP)

A browser-client app uploaded into an SAP ABAP system's BSP repository is served from the same host as the system's OData services: same origin, the user's own SAP logon, no proxy or server. `bspApp()` makes `dist/` uploadable as it is.

## Quick start

```ts
// vite.config.ts
import vue from "@vitejs/plugin-vue";
import { bspApp } from "@atscript/odata-client/vite";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [vue(), bspApp({ app: "zui_my_app" })] }); // React: react()
```

```ts
// src/router.ts: hash routes, under the base
const router = createRouter({ history: createWebHashHistory(import.meta.env.BASE_URL), routes });
// React Router: const router = createHashRouter(routes);

// src/main.ts: root-relative service URL; pass the page's sap-client on
const sapClient = new URLSearchParams(location.search).get("sap-client");
const odata = createODataClientFactory({
  services: [
    {
      baseUrl: "/sap/opu/odata/sap/ZMY_SERVICE_SRV",
      query: sapClient ? { "sap-client": sapClient } : {},
      model,
      types: sales,
    },
  ],
});
```

```bash
# .env.local (never commit it): the dev server forwards /sap/opu and /sap/public here
SAP_HOST=https://my-sap-host
SAP_USER=DEVELOPER          # basic auth…
SAP_PASSWORD=… # with a # or $: single quotes, a backslash before each $: 'ab#cd\$ef'
# SAP_COOKIE=…              # …or the Cookie header of a signed-in browser tab (SSO); wins when both are set
```

Upload: `npx vite build`, then SE38 → `/UI5/UI5_REPOSITORY_LOAD` → app name `ZUI_MY_APP` → Upload → the `dist/` folder → package, description, transport request, code page UTF-8. Open `https://my-sap-host/sap/bc/ui5_ui5/sap/zui_my_app/index.html`; a launchpad tile is a URL-type app pointing there.

## Rules

| #   | Rule                                                                                                                                                                                                                                                                          |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `app` = the exact name uploaded under; `base` is built from it (`/sap/bc/ui5_ui5/sap/<app>/`, `/sap/bc/ui5_ui5/<ns>/<app>/` for `/ns/app`). Renamed app → build again.                                                                                                        |
| 2   | Routes in the hash (`createWebHashHistory(import.meta.env.BASE_URL)`, React Router `createHashRouter(routes)`): the system serves existing files only, no `index.html` fallback. `?sap-client=…` goes before the `#`, in tile and bookmark URLs too.                          |
| 3   | Service `baseUrl` root-relative (`/sap/opu/odata/sap/<SERVICE>/`), never an absolute host.                                                                                                                                                                                    |
| 4   | A URL written as a plain string in code gets no base from Vite: prefix it with `import.meta.env.BASE_URL`. Vite handles `index.html`, CSS `url()`, imported assets, static `src` in Vue templates; a `src` string in JSX is a plain string.                                   |
| 5   | The build fails on a file extension the upload doesn't know (not in `.Ui5RepositoryBinaryFiles`, not html/js/css/json): add it to `binary: ["heic"]`. Images, fonts, pdf, xlsx, zip, mp4, webm are listed by default.                                                         |
| 6   | Credentials for dev live only in env (`SAP_HOST`, `SAP_COOKIE` or `SAP_USER`/`SAP_PASSWORD`), read with Vite's env files; there are no plugin options for them.                                                                                                               |
| 7   | Never proxy `/sap` as a whole in `server.proxy`: it captures the app's own base. Add other system paths one by one.                                                                                                                                                           |
| 8   | Corporate CA on the dev system: `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`; no insecure-TLS switch.                                                                                                                                                                                |
| 9   | The upload mirrors the folder (missing files are deleted in the system): upload a fresh build. Hard-reload the page after an upload.                                                                                                                                          |
| 10  | Session expired: `ClientError` 401 (a `401`, or the logon page with `200` → `UNEXPECTED_CONTENT`) or `TransportError` (SSO redirect to another host). Fix: ask, then `location.reload()`; the hash route keeps the place. Skip an aborted `TransportError` (`error.aborted`). |

## Troubleshooting

| Symptom                                                          | Fix                                                           |
| ---------------------------------------------------------------- | ------------------------------------------------------------- |
| Blank page, 404s for `/sap/bc/ui5_ui5/sap/<other-name>/assets/…` | Uploaded under another name than `app`: rebuild with it       |
| An image is missing                                              | Plain-string path in code: prefix `import.meta.env.BASE_URL`  |
| Reload or link gives 404                                         | Use hash routes (rule 2)                                      |
| Dev: logon page or 401 from `/sap/opu/…`                         | Credentials in `.env.local` expired or wrong: update, restart |

## Key imports

```ts
import { bspApp, type BspAppOptions } from "@atscript/odata-client/vite"; // vite.config.ts only; vite is an optional peer
```

## References

| Domain         | File                                   | When                                                 |
| -------------- | -------------------------------------- | ---------------------------------------------------- |
| Browser client | [browser-client.md](browser-client.md) | The client factory, registrations, `query`, sessions |
| Errors         | [errors.md](errors.md)                 | Catching a `401` when the SAP session is gone        |

## See also

- https://odata.atscript.dev/guide/deploy-bsp · https://odata.atscript.dev/api/odata-client#atscript-odata-client-vite
