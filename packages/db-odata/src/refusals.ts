import type { ODataConnection, ODataOperationRef, ODataOperationVerdict } from "@atscript/odata";

/** The verdict refusing `operation` among a connection's refusals; `undefined` when it fits. */
export function refusalIn(
  connection: ODataConnection | undefined,
  operation: ODataOperationRef<any, unknown, unknown>,
): ODataOperationVerdict | undefined {
  const verdict = connection?.refusals?.[operation.paramsType];
  return verdict && verdict.operation.operation === operation.operation ? verdict : undefined;
}
