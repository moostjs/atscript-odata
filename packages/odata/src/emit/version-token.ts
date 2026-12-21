/**
 * The name of the version token of an entity set with optimistic concurrency. Services do not
 * name properties so (v2 JSON keeps `__` for its own members: `__metadata`, `__deferred`); one
 * that does gets no token, and the plan reports it.
 */
export const VERSION_TOKEN = "__etag";
