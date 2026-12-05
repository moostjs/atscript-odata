import { decodeEntity, keyProperties, readEntity } from "../codec";
import { appKey, appKeyNames, appLocation } from "../draft/keys";
import type { ServiceModel } from "../edm/model";
import type { ODataMessage, ODataResponse, ProtocolContext } from "../protocol";
import type { WriteTarget } from "./entity";
import { parseEntityKey } from "./location";

/** What the service answered to a create, update or replace. */
export interface WriteResult {
  /**
   * The entity as the service returned it, decoded. Present after a create unless the service
   * answered without content; after an update or replace only on v4 and only when asked for
   * (`returnEntity`).
   */
  row?: Record<string, unknown>;
  /** The entity's new ETag, from the payload or else from the `ETag` response header. */
  etag?: string;
  /**
   * The key of the entity, when the answer tells it: taken from the returned entity, or else
   * from the `OData-EntityId` or `Location` header of an answer without content. The key an app
   * knows: on a draft-enabled set without `IsActiveEntity`.
   */
  key?: Record<string, unknown>;
  /**
   * The `Location` header (or `OData-EntityId`): the URL of the created entity. Of a draft-enabled
   * set, without the draft parts of its key (`IsActiveEntity`), as the app knows it.
   */
  location?: string;
  /** Messages the service attached to the answer (`sap-message` / `sap-messages`). */
  messages?: ODataMessage[];
}

function keyOfRow(
  row: Record<string, unknown>,
  entityType: string,
  model: ServiceModel,
): Record<string, unknown> | undefined {
  try {
    const key: Record<string, unknown> = {};
    const names = keyProperties(entityType, model).map(({ name }) => name);
    for (const name of appKeyNames(model, entityType, names)) {
      if (row[name] === undefined || row[name] === null) return undefined;
      key[name] = row[name];
    }
    return key;
  } catch {
    return undefined;
  }
}

/**
 * Reads the answer to a create, update or replace: the returned entity when there is one
 * (`201` / `200` with a body), else what the headers of a `204` tell (`ETag`, and for a create
 * the key from `OData-EntityId` or `Location`).
 *
 * @throws ODataPayloadError for a body that is not an entity of the service's OData version.
 */
export function readWriteResponse(
  response: ODataResponse,
  target: WriteTarget,
  model: ServiceModel,
  ctx: ProtocolContext,
): WriteResult {
  const result: WriteResult = {};
  const { headers } = response;
  const location = headers.location || headers["odata-entityid"];
  // The URL the app knows: a draft-enabled type's without its draft parts.
  if (location) result.location = appLocation(model, target.entityType, location);
  if (response.messages) result.messages = response.messages;

  const wire = readEntity(response.body, ctx);
  if (wire) {
    const decoded = decodeEntity(wire, target.entityType, model, ctx);
    result.row = decoded.data;
    if (decoded.etag !== undefined) result.etag = decoded.etag;
    const key = keyOfRow(decoded.data, target.entityType, model);
    if (key) result.key = key;
  }
  if (result.etag === undefined && headers.etag) result.etag = headers.etag;
  if (!result.key) {
    // The entity id is the canonical URL; `Location` may be an edit link of another shape.
    for (const url of [headers["odata-entityid"], headers.location]) {
      const key = url ? parseEntityKey(url, target.entityType, model, ctx) : undefined;
      if (key) {
        result.key = appKey(model, target.entityType, key);
        break;
      }
    }
  }
  return result;
}
