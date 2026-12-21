import type { AnnotationMap, ServiceModel } from "./model";
import { isObject, own, VOCABULARY } from "./names";

const BATCH_SUPPORTED = `@${VOCABULARY.Capabilities}.BatchSupported`;
const BATCH_SUPPORT = `@${VOCABULARY.Capabilities}.BatchSupport`;

/**
 * Whether the service model's container allows `$batch`: unless it says so with
 * `Capabilities.BatchSupported` false, or `Supported` false in the newer `Capabilities.BatchSupport`.
 */
export function batchSupported(model: ServiceModel): boolean {
  const support = own(model.annotations, BATCH_SUPPORT);
  const supported = isObject(support) ? support.Supported : undefined;
  return own(model.annotations, BATCH_SUPPORTED) !== false && supported !== false;
}

/**
 * The annotations {@link batchSupported} reads, of a container that has no `$batch`: kept where a
 * model is pruned for shipping (`pruneModel` drops the rest). None where `$batch` is allowed.
 */
export function batchAnnotations(model: ServiceModel): AnnotationMap {
  return batchSupported(model) ? {} : { [BATCH_SUPPORTED]: false };
}
