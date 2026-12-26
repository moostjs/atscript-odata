import type { ServiceModel } from "../edm/model";

/** A read of the `Sales` of `apply-v4-synthetic.xml` that is refused before any request. */
export interface Refusal {
  read: "query" | "aggregate";
  query: { filter?: object; controls?: object };
  path: string;
  message: string;
}

const NO_NUMBER_PATTERN = "OData cannot match a text pattern against a number";
const MIXED = "Mixed inclusion/exclusion $select maps are not supported";
const units = { $fn: "max", $field: "Units", $as: "most" };

/** What the browser client and a Moost server refuse alike: `400` `INVALID_QUERY`, one entry. */
export const REFUSALS: Record<string, Refusal> = {
  "sum of a text": {
    read: "aggregate",
    query: {
      controls: {
        $groupBy: ["Region"],
        $select: ["Region", { $fn: "sum", $field: "Product", $as: "total" }],
      },
    },
    path: "$select",
    message: 'Field "Product" is not numeric — sum needs a number, decimal or long field',
  },
  "avg of a date": {
    read: "aggregate",
    query: { controls: { $groupBy: [], $select: [{ $fn: "avg", $field: "SoldOn", $as: "day" }] } },
    path: "$select",
    message: 'Field "SoldOn" is not numeric — avg needs a number, decimal or long field',
  },
  "$having on a field outside the groups": {
    read: "aggregate",
    query: {
      controls: { $groupBy: ["Region"], $select: ["Region"], $having: { Product: "Beans" } },
    },
    path: "Product",
    message: '$having key "Product" must be an aggregate alias or a $groupBy field',
  },
  "$having on another member of a grouped complex value, inside $or": {
    read: "aggregate",
    query: {
      controls: {
        $groupBy: ["ShipTo.City"],
        $select: ["ShipTo.City", units],
        $having: { $or: [{ most: { $gt: 1 } }, { "ShipTo.Country": "NO" }] },
      },
    },
    path: "ShipTo.Country",
    message: '$having key "ShipTo.Country" must be an aggregate alias or a $groupBy field',
  },
  "$sort by a field outside the groups": {
    read: "aggregate",
    query: { controls: { $groupBy: ["Region"], $select: ["Region"], $sort: { Product: 1 } } },
    path: "Product",
    message: '$sort key "Product" must be an aggregate alias or a $groupBy field',
  },
  "a pattern on a number the rows are grouped by": {
    read: "aggregate",
    query: {
      controls: { $groupBy: ["Units"], $select: ["Units"], $having: { Units: { $regex: "/^1/" } } },
    },
    path: "Units",
    message: `"Units": ${NO_NUMBER_PATTERN}`,
  },
  "a pattern on the largest number of a group": {
    read: "aggregate",
    query: {
      controls: {
        $groupBy: ["Region"],
        $select: ["Region", units],
        $having: { most: { $regex: "/^1/" } },
      },
    },
    path: "most",
    message: `"most": ${NO_NUMBER_PATTERN}`,
  },
  "a $select that includes and excludes": {
    read: "query",
    query: { controls: { $select: { Region: 1, Product: 0 } } },
    path: "$select",
    message: MIXED,
  },
  "a $select of related rows that includes and excludes": {
    read: "query",
    query: {
      controls: { $with: [{ name: "Item", controls: { $select: { Name: 1, Price: 0 } } }] },
    },
    path: "$select",
    message: MIXED,
  },
};

const grouped = (entry: object, more: object = {}) => ({
  $groupBy: ["Region"],
  $select: ["Region", entry],
  ...more,
});
const first = { $fn: "first", $field: "Units", $as: "unit" };
const rowOrder = { $rowOrder: { SoldOn: 1 } };

/** `apply-v4-synthetic.xml` with `search` among the transformations of the `Sales`. */
export const listsSearch = (model: ServiceModel): ServiceModel => {
  const copy = structuredClone(model);
  copy.entitySets.Sales!.capabilities.applySearch = true;
  return copy;
};

/** A grouped read of the `Sales` with a search, and what the service receives for it. */
export const SEARCHED = {
  controls: grouped(units, { $search: "beans" }),
  request: 'Sales?$apply=search("beans")/groupby((Region),aggregate(Units with max as most))',
};

/**
 * Grouped reads of the same `Sales` that `$apply` has no form for: both hosts answer `400` with the
 * code Atscript DB has for each, one entry at the control. The words are each host's own.
 */
export const AGGREGATE_REFUSALS: Record<string, { controls: object; code: string; path: string }> =
  {
    "a conditional aggregate": {
      controls: grouped({ $fn: "sum", $field: "Units", $where: { Product: "Beans" }, $as: "n" }),
      code: "AGG_WHERE_NOT_SUPPORTED",
      path: "$select",
    },
    "countDistinct of several fields": {
      controls: grouped({ $fn: "countDistinct", $field: ["Units", "Product"], $as: "n" }),
      code: "AGG_FIELD_LIST_NOT_SUPPORTED",
      path: "$select",
    },
    "an aggregate of an expression": {
      controls: grouped({ $fn: "sum", $expr: { $op: "*", $args: ["Units", 2] }, $as: "n" }),
      code: "AGG_EXPR_NOT_SUPPORTED",
      path: "$select",
    },
    "arithmetic over an aggregate": {
      controls: {
        $groupBy: ["Region"],
        $select: ["Region", units, { $expr: { $op: "*", $args: ["most", 2] }, $as: "n" }],
      },
      code: "AGG_EXPR_NOT_SUPPORTED",
      path: "$select",
    },
    "two levels": {
      controls: {
        $from: grouped(units),
        $groupBy: [],
        $select: [{ $fn: "avg", $field: "most", $as: "n" }],
      },
      code: "AGG_NESTED_NOT_SUPPORTED",
      path: "$from",
    },
    "a text search": {
      controls: grouped(units, { $search: "beans" }),
      code: "AGG_SEARCH_NOT_SUPPORTED",
      path: "$search",
    },
    "first with its $rowOrder": {
      controls: grouped(first, rowOrder),
      code: "AGG_FN_NOT_SUPPORTED",
      path: "$select",
    },
    "first without a $rowOrder": {
      controls: grouped(first),
      code: "INVALID_QUERY",
      path: "$rowOrder",
    },
    "a $rowOrder without first or last": {
      controls: grouped(units, rowOrder),
      code: "INVALID_QUERY",
      path: "$rowOrder",
    },
    "an unknown function": {
      controls: grouped({ $fn: "median", $field: "Units", $as: "n" }),
      code: "INVALID_QUERY",
      path: "$select",
    },
  };

/**
 * What an update refuses as `$cas`, alike on both hosts: `400` `INVALID_QUERY`, one entry. The set
 * is one with the version token `__etag`, or (`token: false`) one without.
 */
export const CAS_REFUSALS: Record<
  string,
  { cas: unknown; path: string; message: string; token?: false }
> = {
  "an integer version": {
    cas: { version: 3 },
    path: "$cas.version",
    message: '$cas operator: key "version" does not match version column "__etag"',
  },
  "a number as the token": {
    cas: { __etag: 3 },
    path: "$cas.__etag",
    message: '$cas operator: value for "__etag" must be a non-empty string (a version token)',
  },
  "no version": {
    cas: {},
    path: "$cas",
    message: "$cas operator: must contain a single version entry",
  },
  "a bare token": {
    cas: 'W/"1"',
    path: "$cas",
    message: "$cas operator: must be a plain object",
  },
  "a set without a token": {
    cas: { version: 3 },
    path: "$cas",
    message: "$cas operator: table has no @db.column.version; cannot use $cas",
    token: false,
  },
};
