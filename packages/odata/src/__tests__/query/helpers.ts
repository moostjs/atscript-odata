import type { FilterExpr } from "@uniqu/core";

import type { ServiceModel } from "../../edm/model";
import type { ODataRequest, ProtocolContext, ReadSpec } from "../../protocol";
import { buildReadRequest, ODataQueryError, type ReadRequestOptions } from "../../query";

export * from "../codec/helpers";

/** The request as one readable line: path, then the raw query options in order. */
export function urlOf(request: ODataRequest): string {
  const query = (request.query ?? []).map(([name, value]) => `${name}=${value}`).join("&");
  return query ? `${request.path}?${query}` : request.path;
}

export function option(request: ODataRequest, name: string): string | undefined {
  return request.query?.find(([key]) => key === name)?.[1];
}

/** A function that reads one entity set of one service and returns the request line. */
export function reader(
  model: ServiceModel,
  ctx: ProtocolContext,
  entitySet: string,
  options?: ReadRequestOptions,
): (spec?: Omit<ReadSpec, "entitySet">) => string {
  return (spec = {}) => urlOf(buildReadRequest({ entitySet, ...spec }, model, ctx, options));
}

/** A function that translates a filter on one entity set and returns `$filter`. */
export function filterer(
  model: ServiceModel,
  ctx: ProtocolContext,
  entitySet: string,
  options?: ReadRequestOptions,
): (filter: FilterExpr) => string | undefined {
  return (filter) =>
    option(buildReadRequest({ entitySet, filter }, model, ctx, options), "$filter");
}

/** Runs `run` and returns the query error it throws. */
export function queryError(run: () => unknown): ODataQueryError {
  try {
    run();
  } catch (error) {
    if (error instanceof ODataQueryError) return error;
    throw error;
  }
  throw new Error("Expected an ODataQueryError");
}
