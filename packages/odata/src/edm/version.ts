/** OData protocol generation a service speaks. */
export type ODataVersion = "v2" | "v4";

/**
 * Maps the `Version` attribute of the `edmx:Edmx` root element of a `$metadata` document to the
 * protocol generation. EDMX `1.0` wraps OData v1–v3 schemas (SAP Gateway serves v2); `4.0` and
 * `4.01` are OData v4.
 */
export function odataVersionFromEdmx(edmxVersion: string): ODataVersion {
  const major = Number.parseInt(edmxVersion.trim(), 10);
  if (major === 1) return "v2";
  if (major === 4) return "v4";
  throw new Error(`Unsupported EDMX version "${edmxVersion}"`);
}
