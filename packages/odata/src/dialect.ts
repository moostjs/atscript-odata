import type { ServiceModel } from "./edm/model";
import type { ODataDialect, ODataDialectName } from "./protocol";

const PRESETS: Record<ODataDialectName, ODataDialect> = {
  sap: {
    caseInsensitive: "ignore",
    emptyStringIsNull: true,
    v2NumericSuffixes: false,
    v4SearchTerm: "raw",
    v2OperationContentType: false,
  },
  standard: {
    caseInsensitive: "tolower",
    emptyStringIsNull: false,
    v2NumericSuffixes: true,
    v4SearchTerm: "phrase",
    v2OperationContentType: true,
  },
};

/**
 * The switches of a preset, as a fresh object. `standard` when no preset is named: what
 * {@link dialectFor} picks for a service it knows nothing of, as the engine does for a model that
 * is not an SAP document. Use `dialectFor` to follow a model.
 */
export function resolveDialect(name: ODataDialectName = "standard"): ODataDialect {
  return { ...PRESETS[name] };
}

/**
 * The preset that fits a service when the caller names none: `sap` for a document an SAP Gateway
 * or RAP service produced (see `ServiceModel.vendor`), `standard` for everything else.
 */
export function defaultDialectName(model: Pick<ServiceModel, "vendor">): ODataDialectName {
  return model.vendor === "sap" ? "sap" : "standard";
}

/** The dialect to use for a service: the preset the caller names, else the one the model fits. */
export function dialectFor(
  model: Pick<ServiceModel, "vendor">,
  name?: ODataDialectName,
): ODataDialect {
  return resolveDialect(name ?? defaultDialectName(model));
}
