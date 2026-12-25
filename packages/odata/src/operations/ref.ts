import type { TDbActionTargetSummary } from "@atscript/db";

import type { ODataMessage } from "../protocol";

/**
 * A typed handle of an operation, as the model module's `ops` holds them: what names it (the
 * service, the operation as the engine calls it, for a bound one the entity set it was generated
 * on, and the `<Name>Params` declaration of the `.as` module that is its form), and as phantom
 * types its parameters `P`, its result `R` and, for an operation called on rows, the row `K` (the
 * key, and `__etag`, which may be left out, where the set has a version token). Its facts (availability, grouping) are in
 * the service model.
 */
export interface ODataOperationRef<P = Record<string, unknown>, R = unknown, K = never> {
  readonly service: string;
  /** The name the engine calls it by. */
  readonly operation: string;
  /** A bound operation: the entity set it is called on. */
  readonly entitySet?: string;
  /** Its form: the name of its `<Name>Params` declaration in the generated `.as` module. */
  readonly paramsType: string;
  /** Phantom: the types of a typed call. Never set. */
  readonly types?: { params: P; result: R; row: K };
}

/**
 * Parameters an OData v2 function import does not declare, sent untyped: a number or a boolean
 * bare, a string quoted, `null`. OData v4 takes none.
 */
export type ODataExtraParams = Record<string, string | number | boolean | null>;

/** What a call of an operation takes. */
export interface ODataCallInput<P = Record<string, unknown>, K = never> {
  /** The parameters, validated against the operation's `<Name>Params` type. */
  params?: P;
  /** OData v2 only: parameters the operation does not declare, sent untyped. */
  extra?: ODataExtraParams;
  /** An operation called on rows: the row (its key, and its version token). */
  row?: K;
}

/**
 * `params` of a typed call: required when the operation's form `P` has a required property,
 * optional when it has none.
 */
export type ODataParamsOf<P> = {} extends P ? { params?: P } : { params: P };

/**
 * `field` of a typed call on rows: required (typed `V`) for an operation called on rows (`K` is
 * its row), refused for any other (`K` is `never`), optional for a handle whose row type is not
 * known (`unknown`).
 */
export type ODataRowsOf<K, Field extends string, V> = [K] extends [never]
  ? { [F in Field]?: undefined }
  : unknown extends K
    ? { [F in Field]?: V }
    : { [F in Field]: V };

/**
 * What a typed call of the handle `ODataOperationRef<P, R, K>` takes (the browser factory's
 * `call`): `params` required when the form has a required property, `row` required for an
 * operation called on rows and refused for any other.
 */
export type ODataTypedCallInput<P, K> = Pick<ODataCallInput, "extra"> &
  ODataParamsOf<P> &
  ODataRowsOf<K, "row", K>;

/** How an operation called on several rows sends them (`OperationModel.grouping`). */
export type ODataOperationGrouping = "isolated" | "changeSet";

/** A message of an operation's answer: on several rows, with the key of the row it is about. */
export type ODataRowMessage = ODataMessage & {
  /**
   * On several rows, the key of the row whose call the message came with. In a run applied as one
   * changeset (`changeSet`), a message whose target names another row by its key path has that
   * row's key, and one that cannot be told to a row has none.
   */
  id?: Record<string, unknown>;
};

/** What a call of an operation answers. */
export interface ODataCallAnswer<R = unknown> {
  /**
   * What the operation returned; for a call on rows, one value per row, in row order (`null` for
   * a row whose call failed).
   */
  value: R;
  /** The text of the leading message the service attached. */
  message?: string;
  /** The texts of the messages the service attached, each once. */
  messages?: string[];
  /**
   * The messages the service attached (`sap-message` / `sap-messages`), as it sent them; on
   * several rows those of every row that ran, in row order, each with its row's key (`id`, see
   * {@link ODataRowMessage}).
   */
  details?: ODataRowMessage[];
  /**
   * An operation called on several rows, each on its own (`isolated`): the rows whose call failed,
   * by their index in the rows, each with what the engine threw for it, as a call on that row
   * alone would have thrown it. Their `value` is `null`; the other rows ran. Absent when every row
   * ran.
   */
  failed?: { index: number; error: unknown }[];
}

/**
 * What a db action of an operation on rows answers, on both hosts: moost-db's action target
 * summary (`matched`, `processed`, `skipped` by the availability gate, `failed`), which
 * atscript-ui recognises, with the operation's answer: one value per requested row that ran (in
 * request order, `null` for a failed one) and the service's messages. Each `failed` entry is a
 * row whose call failed, with the `status` and `code` that call alone would have been answered
 * with; `status !== undefined` narrows moost-db's entry type to that member.
 */
export interface ODataRowsAnswer<R = unknown> extends TDbActionTargetSummary {
  value: (R | null)[];
  /** The text of the leading message of the rows that ran. */
  message?: string;
  /** The texts of the messages of the rows that ran, each once. */
  messages?: string[];
  /** Their messages, each with its row's key (`id`, see {@link ODataRowMessage}). */
  details?: ODataRowMessage[];
}
