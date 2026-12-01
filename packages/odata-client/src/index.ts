export {
  DEFAULT_QUERY_LIMIT,
  ODataClient,
  type ODataClientConstructor,
  type ODataClientOptions,
  type ODataClientTarget,
} from "./client";
export type { ODataClientBatch, ODataClientCallOptions, ODataClientChangeset } from "./batch";
export { buildMeta, type BuildMetaOptions } from "./meta";
export type { ODataClientView } from "./views";
export {
  DEFAULT_ODATA_PREFIX,
  createODataClientFactory,
  type ODataClientFactory,
  type ODataClientFactoryCallOptions,
  type ODataClientFactoryOptions,
  type ClientServiceRegistration,
  type FixedServiceRegistration,
  type LiveServiceConnection,
  type LiveServiceRegistration,
} from "./factory";
export type {
  ODataOperationCallOptions,
  ODataOperationName,
  ODataUntypedCallInput,
} from "./operations";
export {
  messagePath,
  toClientError,
  unsupportedOperation,
  type ODataClientErrorCode,
  type ODataClientErrorEntry,
  type ODataClientErrorContext,
} from "./errors";
