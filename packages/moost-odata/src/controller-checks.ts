import type { AtscriptDbReadable, AtscriptDbView, TCrudPermissions } from "@atscript/db";
import { ODataAdapter } from "@atscript/db-odata";
import { notFoundError } from "@atscript/moost-db";

/**
 * The adapter of a readable when it is one of `@atscript/db-odata`: a table's own, or, for a
 * managed view read through its entity set, its entry table's. On a table with an owner
 * (`@db.table.ownedBy`) it is guarded: it tells about the entity set and reaches no rows but the
 * owner's.
 */
export function odataAdapterOf(
  readable: AtscriptDbReadable<any> | undefined,
): ODataAdapter | undefined {
  const adapter = readable?.getAdapter();
  if (adapter instanceof ODataAdapter) return adapter;
  // atscript-db's `ViewReadThroughAdapter` (not exported) of a managed view.
  if (!adapter || !("entryAdapter" in adapter)) return undefined;
  const entry = (readable as unknown as AtscriptDbView).entryTable.getAdapter();
  return entry instanceof ODataAdapter ? entry : undefined;
}

/**
 * `crud` without the writes the entity set does not allow: `insert`, `update` and `replace`,
 * `remove`, by `allowedWrites` of the adapter (`crud` as it is for a table of another adapter).
 * What `ODataTableController` does in `buildCrud`; a moost-db controller of another base over an
 * OData table (an ARBAC controller of aooth) does the same:
 *
 * ```ts
 * protected override buildCrud() {
 *   return allowedCrud(super.buildCrud(), this.readable);
 * }
 * ```
 */
export function allowedCrud(
  crud: TCrudPermissions,
  readable: AtscriptDbReadable<any>,
): TCrudPermissions {
  const adapter = odataAdapterOf(readable);
  if (!adapter) return crud;
  const allowed = adapter.allowedWrites;
  const pruned = { ...crud };
  if (!allowed.insert) delete pruned.insert;
  if (!allowed.update) {
    delete pruned.update;
    delete pruned.replace;
  }
  if (!allowed.delete) delete pruned.remove;
  return pruned;
}

/**
 * Refuses every endpoint of a table whose entity set the live service no longer has, `/meta`
 * included: moost-db's `404` `NOT_FOUND` (`notFoundError()`), the answer of a missing row. The
 * adapter itself would answer such a table with a plain `Error` (`500`), a fault of the server's
 * build. Nothing for any other table. What the OData bases do in `prepareRequest`, which moost-db
 * runs first on every endpoint; a moost-db controller of another base does the same:
 *
 * ```ts
 * protected override async prepareRequest(ctx: TDbRequestContext) {
 *   refuseGoneEntitySet(this.readable);
 *   await super.prepareRequest?.(ctx); // the base's own, when it has one (aooth's ARBAC check)
 * }
 * ```
 */
export function refuseGoneEntitySet(readable: AtscriptDbReadable<any>): void {
  if (odataAdapterOf(readable)?.gone) throw notFoundError();
}
