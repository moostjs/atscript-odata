import { describe, expect, it } from "vite-plus/test";

import {
  decodeEntity,
  formatLiteral,
  isODataPayloadError,
  isODataValueError,
  ODataPayloadError,
  ODataValueError,
  readCollection,
  readCount,
  readEntity,
} from "../../codec";
import { northwindV2, northwindV4, SAP_V2, SAP_V4, STD_V4 } from "./helpers";

describe("readCollection, v2", () => {
  it("reads d.results with __count and __next", () => {
    const body = {
      d: {
        __count: "77",
        results: [
          { __metadata: { uri: "…/Products(1)" }, ProductID: 1, UnitPrice: "18.0000" },
          { __metadata: { uri: "…/Products(2)" }, ProductID: 2, UnitPrice: "19.0000" },
        ],
        __next: "https://host/Northwind.svc/Products?$skiptoken=2",
      },
    };
    const payload = readCollection(body, SAP_V2);
    expect(payload).toEqual({
      items: body.d.results,
      count: 77,
      nextLink: "https://host/Northwind.svc/Products?$skiptoken=2",
    });
    expect(
      payload.items.map(
        (item) => decodeEntity(item, "NorthwindModel.Product", northwindV2(), SAP_V2).data,
      ),
    ).toEqual([
      { ProductID: 1, UnitPrice: "18.0000" },
      { ProductID: 2, UnitPrice: "19.0000" },
    ]);
  });

  it("reads a page with no count and no next link", () => {
    expect(readCollection({ d: { results: [] } }, SAP_V2)).toEqual({ items: [] });
    expect(readCollection({ d: { results: [{ a: 1 }], __count: 1 } }, SAP_V2)).toEqual({
      items: [{ a: 1 }],
      count: 1,
    });
  });

  it("reads the old-style d as a bare array", () => {
    expect(readCollection({ d: [{ ProductID: 1 }] }, SAP_V2)).toEqual({
      items: [{ ProductID: 1 }],
    });
  });

  it("refuses anything else", () => {
    for (const body of [
      undefined,
      null,
      "<html>",
      { value: [] },
      { d: { ProductID: 1 } },
      { d: null },
    ]) {
      expect(() => readCollection(body, SAP_V2)).toThrow(ODataPayloadError);
    }
    expect(() => readCollection({ d: { results: [1, 2] } }, SAP_V2)).toThrow(
      "A collection payload must hold JSON objects",
    );
  });
});

describe("readCollection, v4", () => {
  it("reads value with @odata.count and @odata.nextLink", () => {
    const body = {
      "@odata.context": "$metadata#Products",
      "@odata.count": 77,
      value: [
        { ProductID: 1, UnitPrice: 18 },
        { ProductID: 2, UnitPrice: 19 },
      ],
      "@odata.nextLink": "Products?$skiptoken=2",
    };
    const payload = readCollection(body, SAP_V4);
    expect(payload).toEqual({ items: body.value, count: 77, nextLink: "Products?$skiptoken=2" });
    expect(
      decodeEntity(payload.items[0], "NorthwindModel.Product", northwindV4(), SAP_V4).data,
    ).toEqual({
      ProductID: 1,
      UnitPrice: "18",
    });
  });

  it("reads a count sent as a string (IEEE754Compatible) and the 4.01 names", () => {
    expect(readCollection({ value: [], "@odata.count": "12" }, STD_V4)).toEqual({
      items: [],
      count: 12,
    });
    expect(readCollection({ value: [], "@count": 3, "@nextLink": "next" }, STD_V4)).toEqual({
      items: [],
      count: 3,
      nextLink: "next",
    });
    expect(readCollection({ value: [] }, STD_V4)).toEqual({ items: [] });
  });

  it("refuses anything else", () => {
    for (const body of [undefined, "text", { d: { results: [] } }, { value: {} }, []]) {
      expect(() => readCollection(body, SAP_V4)).toThrow(ODataPayloadError);
    }
  });
});

describe("readEntity", () => {
  it("unwraps d on v2", () => {
    const entity = { __metadata: { etag: 'W/"1"' }, ProductID: 1 };
    expect(readEntity({ d: entity }, SAP_V2)).toBe(entity);
    expect(() => readEntity(entity, SAP_V2)).toThrow(ODataPayloadError);
    expect(() => readEntity({ d: [entity] }, SAP_V2)).toThrow(ODataPayloadError);
  });

  it("takes the object itself on v4", () => {
    const entity = { "@odata.context": "…", "@odata.etag": 'W/"1"', ProductID: 1 };
    expect(readEntity(entity, SAP_V4)).toBe(entity);
    expect(() => readEntity("x", SAP_V4)).toThrow(ODataPayloadError);
    expect(() => readEntity([entity], SAP_V4)).toThrow(ODataPayloadError);
  });
});

describe("readEntity, a collection", () => {
  it("refuses a collection answer, which is no entity", () => {
    const context = "https://host/svc/$metadata#Airlines";
    expect(() =>
      readEntity({ "@odata.context": context, value: [{ AirlineCode: "AA" }] }, STD_V4),
    ).toThrow('Not an OData v4 entity response: received a collection ({ "value": [...] })');
    expect(() => readEntity({ value: [], "@odata.nextLink": "next" }, SAP_V4)).toThrow(
      ODataPayloadError,
    );
    expect(() => readEntity({ d: { results: [], __count: "0" } }, SAP_V2)).toThrow(
      'Not an OData v2 entity response: received a collection ({ "d": { "results": [...] } })',
    );
  });

  it("keeps an entity with a property of that name", () => {
    const v4 = { "@odata.etag": 'W/"1"', ID: 1, value: [1, 2] };
    expect(readEntity(v4, STD_V4)).toBe(v4);
    const v2 = { __metadata: { uri: "x" }, ID: 1, results: [] };
    expect(readEntity({ d: v2 }, SAP_V2)).toBe(v2);
  });
});

describe("readEntity, no entity", () => {
  it("reads an empty to-one navigation as undefined", () => {
    // 204 No Content on v4, { "d": null } on some v2 services.
    for (const ctx of [SAP_V2, SAP_V4, STD_V4]) {
      expect(readEntity(undefined, ctx)).toBeUndefined();
      expect(readEntity(null, ctx)).toBeUndefined();
    }
    expect(readEntity({ d: null }, SAP_V2)).toBeUndefined();
    // Not an empty answer: a v2 body with no envelope at all.
    expect(() => readEntity({}, SAP_V2)).toThrow(ODataPayloadError);
    expect(() => readEntity("", SAP_V4)).toThrow(ODataPayloadError);
  });
});

describe("readCount", () => {
  it("reads the plain-text number of a /$count answer", () => {
    expect(readCount("77", SAP_V2)).toBe(77);
    expect(readCount("0", SAP_V4)).toBe(0);
    expect(readCount(" 12\r\n", SAP_V2)).toBe(12);
    expect(readCount("\uFEFF12\n", SAP_V2)).toBe(12);
    expect(readCount("007", SAP_V4)).toBe(7);
  });

  it("reads a number a transport already parsed", () => {
    expect(readCount(3, STD_V4)).toBe(3);
    expect(readCount(0, STD_V4)).toBe(0);
  });

  it("refuses anything that is not a non-negative whole number", () => {
    for (const body of [
      "",
      " ",
      "-1",
      "1.5",
      "12 rows",
      "1e3",
      "0x10",
      "NaN",
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      2 ** 60,
      undefined,
      null,
      true,
      { value: 3 },
      { d: { __count: "3" } },
      [3],
      "<html>",
    ]) {
      expect(() => readCount(body, SAP_V4)).toThrow(ODataPayloadError);
    }
    expect(() => readCount("abc", SAP_V2)).toThrow(
      "Not a $count response: expected a non-negative whole number",
    );
  });
});

const foreign = (name: string, code: string): Error =>
  Object.assign(new Error("x"), { name, code });

describe("error guards", () => {
  it("recognizes codec errors, also from another copy of the package", () => {
    const payload = new ODataPayloadError("x");
    const value = new ODataValueError("INVALID_VALUE", "x");
    expect(isODataPayloadError(payload)).toBe(true);
    expect(isODataValueError(value)).toBe(true);
    expect(isODataPayloadError(value)).toBe(false);
    expect(isODataValueError(payload)).toBe(false);
    try {
      formatLiteral(
        "abc",
        { type: { kind: "primitive", name: "Int32" }, collection: false, nullable: true },
        SAP_V2,
      );
      expect.unreachable();
    } catch (error) {
      expect(isODataValueError(error)).toBe(true);
    }
    expect(isODataPayloadError(foreign("ODataPayloadError", "INVALID_PAYLOAD"))).toBe(true);
    expect(isODataValueError(foreign("ODataValueError", "MISSING_KEY"))).toBe(true);
    for (const other of [
      new Error("x"),
      foreign("ODataError", "x"),
      { name: "ODataValueError" },
      undefined,
    ]) {
      expect(isODataPayloadError(other)).toBe(false);
      expect(isODataValueError(other)).toBe(false);
    }
  });
});
