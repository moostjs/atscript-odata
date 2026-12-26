import type { AtscriptDbReadable, FilterExpr } from "@atscript/db";
import {
  AsDbReadableController,
  badRequest,
  type TDbActionInfo,
  type TDbRequestContext,
} from "@atscript/moost-db";
import type { ODataCallAnswer, ODataRowsAnswer } from "@atscript/odata";
import type { TAtscriptAnnotatedType, TAtscriptDataType } from "@atscript/typescript/utils";
import { Inherit } from "moost";

import { refuseGoneEntitySet } from "./controller-checks";
import {
  refuseRefusedOperation,
  runSetOperation,
  withoutRefusedActions,
  type ODataOperationInput,
  type OperationHost,
} from "./operations";

/**
 * Refuses a `$search` that moost-db's `applySearchFallback` returned unapplied (`applied` is the
 * filter it was given) because neither the table nor a `@db.column.searchable` field can take it:
 * `400` `INVALID_QUERY` on `$search`, where moost-db would answer every row unsearched. What the
 * OData bases do; a moost-db controller of another base does the same:
 *
 * ```ts
 * protected override applySearchFallback(filter: FilterExpr | undefined, controls: Record<string, unknown>) {
 *   const applied = super.applySearchFallback(filter, controls);
 *   refuseUnappliedSearch(this.readable, filter, controls, applied);
 *   return applied;
 * }
 * ```
 */
export function refuseUnappliedSearch(
  readable: AtscriptDbReadable<any>,
  filter: FilterExpr | undefined,
  controls: Record<string, unknown>,
  applied: FilterExpr | undefined,
): void {
  if (
    applied === filter &&
    controls.$search &&
    controls.$vector === undefined &&
    !readable.isSearchable()
  ) {
    throw badRequest("$search", `"${readable.tableName}" has no free-text search`, "INVALID_QUERY");
  }
}

/**
 * The read-only controller of `@atscript/moost-db` (`AsDbReadableController`) for an entity set of
 * an OData service. Declare one per entity set, as with any moost-db controller:
 *
 * ```ts
 * ‎@ReadableController(sales.Customer, "api/sales/CustomerSet")
 * export class CustomerSetController extends ODataReadableController<typeof sales.Customer> {}
 * ```
 *
 * The model token resolves the space the application registered under the types' `@db.space`
 * (`provideDbSpace(space, "sales")`); a table of the space (`space.getTable(sales.Customer)`)
 * binds as well.
 *
 * What it adds to moost-db's controller:
 *
 * - **`$search`** on an entity set the service cannot search is refused with `400`; moost-db would
 *   answer with every row unsearched. A type whose fields carry `@db.column.searchable` keeps
 *   moost-db's substring search over those fields.
 * - **An entity set the live service no longer has** answers every endpoint, `/meta` included,
 *   with moost-db's `404` `NOT_FOUND`, from `prepareRequest`. A subclass that implements
 *   `prepareRequest` itself calls `super.prepareRequest(ctx)` first.
 *
 * A failure of the service needs nothing of it: the adapter throws atscript-db's `STORE_FAILED`,
 * `STORE_TIMEOUT` or `STORE_THROTTLED`, which every moost-db controller answers `502`, `504` or
 * `429` (with `Retry-After`) and logs.
 *
 * A class of your own between yours and this one needs Moost's `@Inherit()`, as with any Moost
 * controller base.
 */
export class ODataReadableController<
  T extends TAtscriptAnnotatedType = TAtscriptAnnotatedType,
  DataType = TAtscriptDataType<T>,
> extends AsDbReadableController<T, DataType> {
  protected override applySearchFallback(
    filter: FilterExpr | undefined,
    controls: Record<string, unknown>,
  ): FilterExpr | undefined {
    const applied = super.applySearchFallback(filter, controls);
    refuseUnappliedSearch(this.readable, filter, controls, applied);
    return applied;
  }

  /** The table as it was bound; in a request on one with an owner, `readable` is that owner's. */
  private readonly boundReadable = this.readable;

  private get operationHost(): OperationHost {
    return {
      bound: this.boundReadable,
      readable: this.readable,
      ctor: this.constructor,
      app: this.app,
    };
  }

  /**
   * Refuses a set the live service no longer has (`404` on every endpoint, `/meta` included) and
   * an operation of the build it no longer fits (an action of the controller: `404` when the
   * service no longer has it, `500` when it changed it). A subclass that implements it calls
   * `super.prepareRequest(ctx)` first.
   */
  protected override prepareRequest(ctx: TDbRequestContext): void | Promise<void> {
    refuseGoneEntitySet(this.readable);
    refuseRefusedOperation(this.operationHost, ctx);
  }

  /**
   * The db actions, without the operations the live service no longer fits: what `/meta`,
   * `$actions` and `/meta/actions` list.
   */
  protected override buildActions(): TDbActionInfo[] {
    return withoutRefusedActions(this.operationHost, super.buildActions());
  }

  /**
   * Calls the OData operation the current method is marked with (`@ODataOperation`), bound to the
   * controller's entity set: on `rows` (`@DbActionRows()`; each row's `__etag` is sent as
   * `If-Match`) or `ids` (`@DbActionIDs()`) for an operation called on rows, with `params` (the
   * `@InputForm`) and, on OData v2, `extra` (parameters the operation does not declare, set in
   * code). An id the row load did not find answers `404`, before any call; on a table with an owner
   * (`@db.table.ownedBy`) so does any row but those the action was asked for.
   *
   * On rows it answers `ODataRowsAnswer`: moost-db's action target summary (`matched`,
   * `processed`, `skipped` by the availability gate, `failed` with each row's `status` and
   * `code`) with one `value` per row that ran and the service's messages. Several rows go out as
   * one `$batch` by the mark's grouping: `isolated` (each row on its own; the rows that ran stay
   * applied when others fail) or `changeSet` (all or none: a refused run answers its one error,
   * nothing applied). Every row failed: the first row's error, with the entries of every row at
   * `[i]`; one row: its own error (a stale `__etag`: moost-db's `409` `VERSION_MISMATCH` with the
   * current token). On the collection it answers `{ value, message?, messages?, details? }`.
   */
  protected runOperation<R = unknown>(
    input: ODataOperationInput & ({ rows: readonly object[] } | { ids: readonly object[] }),
  ): Promise<ODataRowsAnswer<R>>;
  protected runOperation<R = unknown>(input?: ODataOperationInput): Promise<ODataCallAnswer<R>>;
  protected runOperation(input: ODataOperationInput = {}): Promise<unknown> {
    // Called for a 412 on a row's own token, which only a set with a version token sends.
    return runSetOperation(this.operationHost, input, (id) =>
      this._disambiguateMismatch(id, this.readable.versionColumn!),
    );
  }
}

// What `@Inherit()` on the class does: keep the routes and the constructor injection of the base.
Inherit()(ODataReadableController);
