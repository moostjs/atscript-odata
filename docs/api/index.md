# API Reference

Complete export reference for the four Atscript OData packages, one page per package. The [Guide](/guide/) explains how they fit together; these pages hold the exact signatures.

::: info Preview release
The packages are a preview (0.0.x): their APIs may still change between releases.
:::

| Package                  | Entry points                            | What it does                                                                                                  | Reference                                              |
| ------------------------ | --------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `@atscript/odata`        | `.` (browser and Node)                  | Core: live source, `$metadata` parser, service engine, query and write translation, codecs, transport, errors | [`@atscript/odata`](./odata)                           |
|                          | `./plugin` (Node), CLI `atscript-odata` | Atscript plugin that generates `.as` models, `fetchODataMetadata`, the `fetch` command                        | [`@atscript/odata/plugin` and CLI](./odata-plugin)     |
| `@atscript/odata-client` | `.`                                     | Browser client: a `ClientLike` of `@atscript/db-client` that talks OData directly                             | [`@atscript/odata-client`](./odata-client)             |
|                          | `./vite` (Node)                         | `bspApp()`: a Vite plugin that builds the app for the BSP repository of an SAP system                         | [`/vite`](./odata-client#atscript-odata-client-vite)   |
| `@atscript/db-odata`     | `.`                                     | Atscript DB adapter that uses an OData service as the database, its space and sessions                        | [`@atscript/db-odata`](./db-odata)                     |
| `@atscript/moost-odata`  | `.`                                     | Moost controllers, credentials strategies and error mapping for a Moost server                                | [`@atscript/moost-odata`](./moost-odata)               |
|                          | `./client` (browser)                    | `operationsClient`: a page's typed caller of the operations routes                                            | [`/client`](./moost-odata#atscript-moost-odata-client) |

## Which page for which task

| You want to                                                  | Start at                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Generate `.as` models from a saved `$metadata`               | [`odataPlugin`](./odata-plugin#odataplugin), [`atscript-odata fetch`](./odata-plugin#cli-atscript-odata-fetch)                                                                                                                                                                                                                                                                                |
| Connect the live service over the generated models           | the hosts below; [`createODataSource`](./odata#createodatasource) for a host of your own                                                                                                                                                                                                                                                                                                      |
| Build everything at runtime, without a build step            | a registration without `model` ([`LiveServiceRegistration`](./odata-client#liveserviceregistration)), [`createODataSource`](./odata#createodatasource)                                                                                                                                                                                                                                        |
| Point atscript-ui tables and forms at OData from the browser | [`createODataClientFactory`](./odata-client#createodataclientfactory)                                                                                                                                                                                                                                                                                                                         |
| Serve an OData service through a Moost server                | [`createODataSpace`](./db-odata#createodataspace), [`ODataTableController`](./moost-odata#odatatablecontroller)                                                                                                                                                                                                                                                                               |
| Give the server its credentials for the service              | [`basicAuth`](./moost-odata#basicauth), [`bearerAuth`](./moost-odata#bearerauth), [`combineAuth`](./moost-odata#combineauth); sessions: [`ODataSessionOptions`](./db-odata#odatasessionoptions)                                                                                                                                                                                               |
| Call a function import or an action from code of your own    | the model module's `ops` ([`ODataOperationRef`](./odata#odataoperationref)) with the host's typed call: [`odata.call`](./odata-client#odataclientfactory) in the browser, [`space.callOperation`](./db-odata#odataspace) on a server, [`operationsClient`](./moost-odata#operationsclient) on a Moost page; in a controller, the bases' [`runOperation()`](./moost-odata#runoperation) method |
| Handle errors                                                | [Errors guide](/guide/errors), then each package's error classes                                                                                                                                                                                                                                                                                                                              |

## Dependencies between the packages

```
@atscript/odata                 core, browser + Node; ./plugin is Node only
    ├── @atscript/odata-client  + @atscript/db-client
    └── @atscript/db-odata      + @atscript/db
            └── @atscript/moost-odata  + @atscript/moost-db, moost, @moostjs/event-http
```

Each package depends on the one above it; the `+` names its main peer dependencies. See [Installation](/guide/installation) for the full install command of each setup.
