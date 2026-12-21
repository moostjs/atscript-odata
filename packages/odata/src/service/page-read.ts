import type { ReadSpec } from "../protocol";
import type { ODataReadResult } from "./types";

/** A read of one page of a table, planned by {@link pageRead}. */
export interface PageRead {
  /** What to read. */
  spec: ReadSpec;
  /** The page of what was read, with the count of the rows. */
  finish(result: ODataReadResult): ODataReadResult & { count: number };
}

/**
 * Plans the read of a page (`skip`, `top`) with the count a table pages by, as both hosts' `pages`
 * answer it.
 *
 * On a set that counts, the count is the service's. On one that does not (`countable` false:
 * `sap:countable="false"`, `Capabilities.CountRestrictions`) the page is read with one row more,
 * which tells whether there is a next page, and the count is the one known by then: the rows up to
 * the end of the page, and one more while there is a next page. It grows as the pages are read,
 * and is the number of rows on the last one. A read without a `top` is no page: its count is left
 * to the service, which refuses it.
 */
export function pageRead(spec: ReadSpec, countable: boolean): PageRead {
  const { top, skip = 0 } = spec;
  if (countable || top === undefined) {
    return {
      spec: { ...spec, count: true },
      finish: (result) => ({ ...result, count: result.count ?? 0 }),
    };
  }
  return {
    spec: { ...spec, top: top + 1, count: false },
    finish: ({ rows, etags, expandCounts }) => ({
      rows: rows.slice(0, top),
      count: skip + rows.length,
      ...(etags && { etags: etags.slice(0, top) }),
      ...(expandCounts && { expandCounts: expandCounts.slice(0, top) }),
    }),
  };
}
