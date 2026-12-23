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
