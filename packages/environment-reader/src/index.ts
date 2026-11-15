// Public API of @repo/environment-reader: what reads the admin API of an environment, in the
// browser as in Node. The network is the caller's: a transport.
export {
  ADMIN_TIMEOUT_MS,
  type AdminReaderOptions,
  AdminReader,
  type AdminTarget,
  type Answer,
  connectionError,
  isTimeout,
  MAX_ANSWER_BYTES,
  MAX_APP_BYTES,
  MAX_OPENAPI_BYTES,
  META_TTL_MS,
  problemOf,
  type Reading,
  requestOf,
  type Transport,
} from "./admin-reader";
export {
  type Deployed,
  type EnvironmentParams,
  EnvironmentReader,
  type EnvironmentReaderOptions,
} from "./environment-reader";
export { stateOf } from "./environment-state";
export { EnvironmentError, RelayRefusal } from "./errors";
export { type ApplicationReading, healthOf, type RunsReading } from "./health";
export { type OpenApiDocument, openApiDocumentSchema, routesOf } from "./routes";
export { asQuery, needsRevision3 } from "./runs-query";
