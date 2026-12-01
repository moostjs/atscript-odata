import { describe, expect, it } from "vite-plus/test";

import { decodeEntity, encodeEntity, structuredMembers } from "../../codec";
import {
  buildCountRequest,
  buildReadRequest,
  describeEntitySet,
  describeField,
  planAggregate,
  readSpecFromUniquery,
} from "../../query";
import type { ReadSpec } from "../../protocol";
import { model as fixture, northwindV2, northwindV4, queryError, SAP_V2, STD_V4 } from "./helpers";

/** Names every plain object answers through its prototype: never members of a model. */
const NAMES = ["constructor", "toString", "__proto__"];

const SERVICES = [
  { version: "v2", model: northwindV2, ctx: SAP_V2 },
  { version: "v4", model: northwindV4, ctx: STD_V4 },
] as const;

describe.each(SERVICES)("names of Object.prototype on $version", ({ version, model, ctx }) => {
  const read = (spec: Omit<ReadSpec, "entitySet">) => () =>
    buildReadRequest({ entitySet: "Products", ...spec }, model(), ctx);

  it.each(NAMES)("refuses %s in a filter as an unknown property", (name) => {
    for (const filter of [
      { [name]: 1 },
      { [name]: { $ne: null } },
      { [`${name}.x`]: 1 },
      { [`Category.${name}`]: 1 },
      { [name]: { $some: {} } },
    ]) {
      const error = queryError(read({ filter }));
      expect(error.code).toBe("UNKNOWN_PROPERTY");
    }
    // v2 refuses the predicate itself before reading its operand.
    const inner = queryError(read({ filter: { Category: { $some: { [name]: 1 } } } }));
    expect(inner.code).toBe(version === "v2" ? "UNSUPPORTED_ON_V2" : "UNKNOWN_PROPERTY");
  });

  it.each(["toString", "__proto__"])(
    "refuses %s as the operator of a property comparison",
    (name) => {
      const error = queryError(
        read({ filter: { ProductName: { [name]: { $field: "QuantityPerUnit" } } } }),
      );
      expect(error.code).toBe("UNSUPPORTED_FILTER");
      expect(error.message).toBe(`"ProductName": "${name}" cannot compare two properties`);
    },
  );

  it("refuses an operator object with a constructor key as a value", () => {
    // @uniqu/core reads an object whose `constructor` is not `Object` as a value, not as operators.
    const error = queryError(
      read({ filter: { ProductName: { constructor: { $field: "QuantityPerUnit" } } } }),
    );
    expect(error.code).toBe("INVALID_VALUE");
  });

  it.each(NAMES)("refuses %s in $select and $orderby as an unknown property", (name) => {
    for (const run of [
      read({ select: [name] }),
      read({ select: [`${name}.x`] }),
      read({ orderBy: [{ path: name }] }),
      read({ orderBy: [{ path: `Category.${name}` }] }),
    ]) {
      const error = queryError(run);
      expect(error.code).toBe("UNKNOWN_PROPERTY");
    }
  });

  it.each(NAMES)("refuses %s in $expand as an unknown navigation", (name) => {
    const root = queryError(read({ expand: [{ navigation: name }] }));
    expect(root.code).toBe("UNKNOWN_NAVIGATION");
    expect(root.path).toBe(name);
    const nested = queryError(
      read({ expand: [{ navigation: "Category", expand: [{ navigation: name }] }] }),
    );
    expect(nested.code).toBe("UNKNOWN_NAVIGATION");
    expect(nested.path).toBe(`Category.${name}`);
    const uniquery = readSpecFromUniquery(
      "Products",
      { controls: { $with: [name] } },
      {
        model: model(),
      },
    );
    expect(queryError(() => buildReadRequest(uniquery, model(), ctx)).code).toBe(
      "UNKNOWN_NAVIGATION",
    );
  });

  it.each(NAMES)("knows no entity set named %s", (name) => {
    for (const run of [
      () => buildReadRequest({ entitySet: name }, model(), ctx),
      () => buildCountRequest({ entitySet: name }, model(), ctx),
      () => describeEntitySet(model(), name, ctx),
      () => describeField(model(), { entityType: name }, "ProductID", ctx),
    ]) {
      const error = queryError(run);
      expect(error.code).toBe("UNKNOWN_ENTITY_SET");
      expect(error.path).toBe(name);
    }
  });

  it.each(NAMES)("describes %s as an unknown path", (name) => {
    expect(describeField(model(), "Products", name, ctx)).toMatchObject({
      kind: "unknown",
      filterOps: [],
      sortable: false,
    });
  });

  it.each(NAMES)("has no structured type named %s", (name) => {
    expect(structuredMembers(name, "entity", model())).toBeUndefined();
    expect(structuredMembers(name, "complex", model())).toBeUndefined();
  });

  it.each(NAMES)("knows no entity set or property %s in a grouped read", (name) => {
    const sales = fixture("apply-v4-synthetic.xml");
    const group = (entitySet: string, groupBy: string[]) => () =>
      planAggregate({ entitySet, groupBy, aggregates: [] }, sales, STD_V4);
    expect(queryError(group(name, ["Region"])).code).toBe("UNKNOWN_ENTITY_SET");
    expect(queryError(group("Sales", [name])).code).toBe("UNKNOWN_PROPERTY");
    expect(queryError(group("Sales", [`${name}.x`])).code).toBe("UNKNOWN_PROPERTY");
  });

  it("passes constructor and toString through an entity payload as undeclared members", () => {
    const data = { ProductID: 7, constructor: "a", toString: "b" };
    const wire = encodeEntity(data, "NorthwindModel.Product", model(), ctx);
    expect(Object.entries(wire)).toEqual([
      ["ProductID", 7],
      ["constructor", "a"],
      ["toString", "b"],
    ]);
    const decoded = decodeEntity(
      { ...wire, "@odata.type": "#constructor", __metadata: { type: "toString" } },
      "NorthwindModel.Product",
      model(),
      ctx,
    );
    expect(Object.entries(decoded.data)).toEqual([
      ["ProductID", 7],
      ["constructor", "a"],
      ["toString", "b"],
    ]);
  });
});
