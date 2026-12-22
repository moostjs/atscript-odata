import {
  decodeEntity,
  decodeValue,
  encodePathSegment,
  encodeValue,
  formatLiteral,
  isODataValueError,
  ODataPayloadError,
  readCollection,
  readEntity,
} from "../codec";
import { untypedLiteral } from "../codec/literal";
import { activeKey } from "../draft/keys";
import type { OperationModel, ParameterModel, ServiceModel } from "../edm/model";
import { isObject, own } from "../edm/names";
import { answersTo, callableParameters, isOptionalParameter } from "../edm/operations";
import type { ODataMessage, ODataRequest, ODataResponse, ProtocolContext } from "../protocol";
import { ODataWriteError } from "./errors";
import { writeEnv, type WriteEnv, type WriteRequestOptions } from "./options";
import { entityPath, openCollection, type WriteCollection } from "./target";

/** A call of a function or an action (a v2 function import, a v4 function or action). */
export interface OperationSpec {
  /**
   * The operation: the name it is exposed under in the entity container (function or action
   * import), its local name, or its qualified name.
   */
  operation: string;
  /** Parameter values by name, Atscript-side. `undefined` members are left out. */
  parameters?: Record<string, unknown>;
  /**
   * What the operation is called on: one entity (`key` given) or the collection of an entity
   * set (no `key`). On v4 this selects a bound operation and is required for one. A v2 function
   * import is not bound to anything and is called at the service root; there the key fills the
   * parameters of the same names that the call does not give (the `sap:action-for` convention).
   */
  bound?: { entitySet: string; key?: Record<string, unknown> };
  /** The ETag of the entity the operation is called on, sent as `If-Match`. */
  etag?: string;
}

export interface OperationPlan {
  request: ODataRequest;
  /** The operation (and overload) the call resolved to; needed to read the answer. */
  operation: OperationModel;
}

export interface OperationResult {
  /**
   * What the operation returned, decoded by its return type: a value, a complex value, an
   * entity, or an array of those. `undefined` when it returns nothing or answered no content.
   */
  value: unknown;
  /** The ETag of a returned entity, from the payload or else from the `ETag` response header. */
  etag?: string;
  /** Messages the service attached to the answer (`sap-message` / `sap-messages`). */
  messages?: ODataMessage[];
}

interface Binding {
  collection: WriteCollection;
  set: string;
  key?: Record<string, unknown>;
}

/** The entity type and its base types. */
function typeChain(name: string | undefined, model: ServiceModel): Set<string> {
  const chain = new Set<string>();
  for (let current = name; current && !chain.has(current); ) {
    chain.add(current);
    current = own(model.entityTypes, current)?.baseType;
  }
  return chain;
}

/** Query option names an undeclared v2 parameter may not take. */
const RESERVED_NAME = /^(\$|sap-)/i;

/**
 * The operation a call names: on v2 the function import of that name; on v4 the one overload
 * that fits the binding (bound to the entity, bound to the collection, or unbound and exposed by
 * an import). Several overloads that fit the binding are refused as ambiguous.
 */
function resolveOperation(
  spec: OperationSpec,
  binding: Binding | undefined,
  env: WriteEnv,
): OperationModel {
  const name = spec.operation;
  const named = env.model.operations.filter((operation) => answersTo(operation, name));
  if (named.length === 0) {
    throw new ODataWriteError("UNKNOWN_OPERATION", `The service has no operation "${name}"`, {
      path: name,
    });
  }
  const chain = typeChain(binding?.collection.members?.name, env.model);
  const bindsTo = (operation: OperationModel): boolean =>
    chain.size === 0 || !operation.binding || chain.has(operation.binding.type.name);

  if (env.ctx.version === "v2") {
    const operation = named.find((candidate) => candidate.importName === name) ?? named[0]!;
    if (binding && !bindsTo(operation)) {
      throw new ODataWriteError(
        "INVALID_BINDING",
        `"${name}" acts on ${operation.binding?.type.name}, not on the entities of ${binding.set}`,
        { path: name },
      );
    }
    return operation;
  }

  let candidates: OperationModel[];
  if (binding) {
    const onCollection = binding.key === undefined;
    candidates = named.filter(
      (operation) =>
        operation.bound && operation.binding?.collection === onCollection && bindsTo(operation),
    );
    if (candidates.length === 0) {
      throw new ODataWriteError(
        "INVALID_BINDING",
        `"${name}" is not bound to ${onCollection ? "the collection" : "an entity"} of ${binding.set}`,
        { path: name },
      );
    }
  } else {
    candidates = named.filter(
      (operation) => !operation.bound && operation.importName !== undefined,
    );
    if (candidates.length === 0) {
      const bound = named.some((operation) => operation.bound);
      throw new ODataWriteError(
        bound ? "INVALID_BINDING" : "UNKNOWN_OPERATION",
        bound
          ? `"${name}" is a bound operation: name the entity or the entity set it is called on`
          : `"${name}" is not exposed by the service: it has no function or action import`,
        { path: name },
      );
    }
  }
  if (candidates.length === 1) return candidates[0]!;
  throw new ODataWriteError(
    "AMBIGUOUS_OPERATION",
    `"${name}" has ${candidates.length} overloads ${binding ? `bound to ${binding.key === undefined ? "the collection" : "an entity"} of ${binding.set}` : "exposed by the service"}; one cannot be told from the other`,
    { path: name },
  );
}

function isStructured(parameter: ParameterModel): boolean {
  return (
    parameter.collection || parameter.type.kind === "complex" || parameter.type.kind === "entity"
  );
}

function invalid(name: string, error: unknown): ODataWriteError {
  const message = error instanceof Error ? error.message : String(error);
  return new ODataWriteError("INVALID_VALUE", `Parameter "${name}": ${message}`, {
    path: name,
    cause: error,
  });
}

/** What `encode` writes of parameter `name`; a value that does not fit is `INVALID_VALUE`. */
function encodeParameter<T>(name: string, encode: () => T): T {
  try {
    return encode();
  } catch (error) {
    if (!isODataValueError(error)) throw error;
    throw invalid(name, error);
  }
}

const literalOf = (name: string, value: unknown, parameter: ParameterModel, env: WriteEnv) =>
  encodeParameter(name, () => formatLiteral(value, parameter, env.ctx, env.model));

function unsupported(name: string, why: string): ODataWriteError {
  return new ODataWriteError("UNSUPPORTED_PARAMETER", `Parameter "${name}": ${why}`, {
    path: name,
  });
}

/**
 * Plans the call of a function or an action.
 *
 * - **v2** function import: its declared HTTP method, always at the service root, the parameters
 *   in the query string as typed literals and no body. With the dialect switch
 *   `v2OperationContentType` (on in `standard`) a call that is not a `GET` still declares
 *   `Content-Type: application/json`: some services read the URL parameters only then.
 *   Parameters have to be primitive. With `bound`, the key of the entity fills the parameters
 *   named like its key properties (`sap:action-for`); the entity is not addressed. A name the
 *   import does not declare is written after the declared ones, untyped: a number or a boolean
 *   bare, a string quoted, `null`; anything else is refused, and so is a name starting with `$`
 *   or `sap-`, which would stand for a query option of the service.
 * - **v4** function: `GET Name(a=1,b='x')`, the parameters inline. They have to be primitive.
 * - **v4** action: `POST Name` with the parameters as a JSON body, under every dialect (RAP
 *   answers an action with its parameters in the URL with 404).
 * - a **bound v4** operation is written behind its entity or entity set by its qualified name:
 *   `Orders(1)/Ns.Release`, `Orders/Ns.CloseAll` (RAP answers the bare name with 404).
 *
 * Parameters are written in declared order. On v4 a parameter the operation does not declare is
 * refused. Leaving out one that is neither nullable nor optional (`Core.OptionalParameter`) is
 * refused on both. A nullable one left out of a v4 function call goes out as `null`: the parameters
 * of the URL say which overload is called, and only an optional one may be missing there. A
 * collection is never `null`: left out of a function call it stays out, and `null` for one in an
 * action's body goes out as the empty collection.
 *
 * @throws ODataWriteError when the call does not single out an operation or does not fit it.
 */
export function planOperation(
  spec: OperationSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): OperationPlan {
  const env = writeEnv(model, ctx, options);
  const v2 = ctx.version === "v2";
  const given = new Map(
    Object.entries(spec.parameters ?? {}).filter(([, value]) => value !== undefined),
  );
  // A v2 function import is called at the service root: the entity set it acts on is not
  // addressed.
  const binding: Binding | undefined = spec.bound && {
    collection: openCollection(spec.bound.entitySet, env, !v2),
    set: spec.bound.entitySet,
    key: spec.bound.key,
  };
  const operation = resolveOperation(spec, binding, env);
  const declared = callableParameters(operation);

  if (v2 && binding?.key) {
    // A draft-enabled type's key parameters include its draft parts: the active entity's.
    const key = activeKey(env.model, binding.collection.set.entityType, binding.key);
    for (const [name, value] of Object.entries(key)) {
      if (!given.has(name) && declared.some((parameter) => parameter.name === name)) {
        given.set(name, value);
      }
    }
  }
  const undeclared: string[] = [];
  for (const name of given.keys()) {
    if (declared.some((parameter) => parameter.name === name)) continue;
    // A v2 service may read a name its metadata does not declare, but not one that would stand
    // for a system query option or an SAP parameter of the service (`sap-client`).
    if (v2 && !RESERVED_NAME.test(name)) {
      undeclared.push(name);
      continue;
    }
    throw new ODataWriteError(
      "UNKNOWN_PARAMETER",
      v2
        ? `"${spec.operation}" has no parameter "${name}", and a name starting with "$" or "sap-" is not sent undeclared`
        : `"${spec.operation}" has no parameter "${name}"`,
      { path: name },
    );
  }
  for (const parameter of declared) {
    if (!given.has(parameter.name) && !isOptionalParameter(parameter)) {
      throw new ODataWriteError(
        "MISSING_PARAMETER",
        `"${spec.operation}" needs the parameter "${parameter.name}"`,
        { path: parameter.name },
      );
    }
  }
  const complete = !v2 && operation.kind === "function";
  const ordered: [string, unknown, ParameterModel][] = [];
  for (const parameter of declared) {
    if (given.has(parameter.name)) {
      ordered.push([parameter.name, given.get(parameter.name), parameter]);
    } else if (complete && parameter.optional !== true && !parameter.collection) {
      ordered.push([parameter.name, null, parameter]);
    }
  }

  const request: ODataRequest = { method: operation.httpMethod, path: "" };
  const query: [string, string][] = [];
  const boundPath = (): string => {
    const { collection, key } = binding!;
    return key ? entityPath(collection, key, env) : collection.path;
  };

  if (v2) {
    for (const [name, value, parameter] of ordered) {
      if (isStructured(parameter)) {
        throw unsupported(name, "an OData v2 function import takes primitive parameters only");
      }
      query.push([name, literalOf(name, value, parameter, env)]);
    }
    for (const name of undeclared) {
      query.push([name, encodeParameter(name, () => untypedLiteral(given.get(name)))]);
    }
    request.path = encodePathSegment(operation.importName ?? operation.name);
  } else {
    let segment = binding ? operation.name : (operation.importName ?? operation.name);
    if (operation.kind === "function") {
      const args = ordered.map(([name, value, parameter]) => {
        if (value !== null && isStructured(parameter)) {
          throw unsupported(
            name,
            "an OData v4 function takes primitive parameters in the URL only",
          );
        }
        return `${name}=${literalOf(name, value, parameter, env)}`;
      });
      segment += `(${args.join(",")})`;
    } else {
      const body: Record<string, unknown> = {};
      for (const [name, value, parameter] of ordered) {
        const sent = value === null && parameter.collection ? [] : value;
        body[name] = encodeParameter(name, () => encodeValue(sent, parameter, env.ctx, env.model));
      }
      request.body = body;
    }
    const encoded = encodePathSegment(segment);
    request.path = binding ? `${boundPath()}/${encoded}` : encoded;
  }

  if (query.length > 0) request.query = query;
  const headers: Record<string, string> = {};
  // The call has no body; the header is for services that read its URL parameters only then.
  if (v2 && operation.httpMethod !== "GET" && ctx.dialect.v2OperationContentType) {
    headers["Content-Type"] = "application/json";
  }
  if (spec.etag !== undefined && spec.etag !== "") headers["If-Match"] = spec.etag;
  if (Object.keys(headers).length > 0) request.headers = headers;
  return { request, operation };
}

/** The request of {@link planOperation}. */
export function buildOperationRequest(
  spec: OperationSpec,
  model: ServiceModel,
  ctx: ProtocolContext,
  options?: WriteRequestOptions,
): ODataRequest {
  return planOperation(spec, model, ctx, options).request;
}

/**
 * Takes a returned value that is not an entity out of its envelope: v4 `{ value }` for
 * primitive values and collections (a single complex value is the body itself); v2 `{ d }`, where
 * the value may be wrapped once more under the name of the function import.
 *
 * A v4 null value comes as control information alone, `@odata.null: true` (`@null` in 4.01), as
 * services built on ODataLib answer a function returning null: it is `null`.
 *
 * @throws ODataPayloadError for a v4 object without `value` where a primitive value or a
 * collection is declared: other control information alone (`@odata.context`) is no value.
 */
function unwrap(
  body: unknown,
  operation: OperationModel,
  collection: boolean,
  complex: boolean,
  ctx: ProtocolContext,
): unknown {
  if (!isObject(body)) return body;
  if (ctx.version !== "v2") {
    if (body["@odata.null"] === true || body["@null"] === true) return null;
    if (!collection && complex) return body;
    if (!("value" in body)) {
      throw new ODataPayloadError(
        `Not an OData v4 result of "${operation.name}": expected { "value": ... } for its ${collection ? "collection" : "value"}`,
      );
    }
    return body.value;
  }
  const d = "d" in body ? body.d : body;
  if (!isObject(d)) return d;
  const members = Object.keys(d).filter((name) => name !== "__metadata");
  const [only] = members;
  return members.length === 1 && only !== undefined && answersTo(operation, only) ? d[only] : d;
}

/**
 * Reads the answer of an operation call by the operation's return type.
 *
 * @throws ODataPayloadError when an entity or entity collection is declared and the body is not
 * one, or on v4 a primitive value or a collection comes without its `value` envelope. Other
 * values are read tolerantly.
 */
export function readOperationResponse(
  response: ODataResponse,
  operation: OperationModel,
  model: ServiceModel,
  ctx: ProtocolContext,
): OperationResult {
  const result: OperationResult = { value: undefined };
  if (response.messages) result.messages = response.messages;
  const { returnType } = operation;
  const { body } = response;
  if (!returnType || body === undefined || body === null) return result;

  const { type, collection } = returnType;
  if (type.kind !== "entity") {
    const complex = type.kind === "complex";
    result.value = decodeValue(
      unwrap(body, operation, collection, complex, ctx),
      returnType,
      ctx,
      model,
    );
    return result;
  }
  if (collection) {
    result.value = readCollection(body, ctx).items.map(
      (item) => decodeEntity(item, type.name, model, ctx).data,
    );
    return result;
  }
  const wire = readEntity(body, ctx);
  if (!wire) return result;
  const decoded = decodeEntity(wire, type.name, model, ctx);
  result.value = decoded.data;
  const etag = decoded.etag ?? response.headers.etag;
  if (etag) result.etag = etag;
  return result;
}
