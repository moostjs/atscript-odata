import type { ODataAdapter } from "@atscript/db-odata";
import {
  declaredFields,
  keepDeclared,
  runResult,
  type ODataCallAnswer,
  type ODataOperationConnection,
  type ODataRunInput,
} from "@atscript/odata";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";

/**
 * The answer of an operation as a controller hands it on. An entity the operation returns (or a
 * complex value, or several) holds what a read of its type serves: what the type declares, without
 * its `@db.writeOnly` and `@db.ignore` fields, nested and related ones too. The type is the
 * controller's own (`table`) for the entities of its set, else the generated one. The service's
 * link to a message's long text is left out: a page cannot reach the service.
 *
 * The controller's hooks (`hasField`, `transformProjection`) do not run on it.
 */
export function servedAnswer(
  answer: ODataCallAnswer,
  input: ODataRunInput,
  connection: ODataOperationConnection | undefined,
  table?: { adapter: ODataAdapter; type: TAtscriptAnnotatedType },
): ODataCallAnswer {
  const result = connection && runResult(connection, input);
  if (result) {
    const set = table?.adapter.entitySet;
    const own =
      result.entityType === set?.entityType && (result.entitySet ?? set?.name) === set?.name;
    const type = table && own ? table.type : result.type;
    keepDeclared(answer.value, declaredFields(type, ["db.writeOnly"]));
  }
  const details = answer.details?.map(({ longtextUrl: _link, ...message }) => message);
  return { ...answer, ...(details ? { details } : {}) };
}
