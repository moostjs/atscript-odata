import { describe, expect, it } from "vite-plus/test";

import { formatLiteral, ODataValueError } from "../../codec";
import type { EdmPrimitive } from "../../edm/model";
import {
  ALL,
  context,
  featuresV4,
  primitive,
  SAP_V2,
  SAP_V4,
  STD_V2,
  STD_V4,
  tripPin,
} from "./helpers";

const GUID = "01234567-89ab-cdef-0123-456789abcdef";

/** [type, value, sap v2, sap v4, standard v2, standard v4] */
const LITERALS: [EdmPrimitive, unknown, string, string, string, string][] = [
  ["String", "Chai", "'Chai'", "'Chai'", "'Chai'", "'Chai'"],
  ["String", "O'Neil's", "'O''Neil''s'", "'O''Neil''s'", "'O''Neil''s'", "'O''Neil''s'"],
  ["String", "", "''", "''", "''", "''"],
  ["String", 42, "'42'", "'42'", "'42'", "'42'"],
  ["Boolean", true, "true", "true", "true", "true"],
  ["Boolean", "false", "false", "false", "false", "false"],
  ["Byte", 255, "255", "255", "255", "255"],
  ["SByte", -128, "-128", "-128", "-128", "-128"],
  ["Int16", "32767", "32767", "32767", "32767", "32767"],
  ["Int32", 42, "42", "42", "42", "42"],
  ["Int32", "0042", "42", "42", "42", "42"],
  ["Int64", 42, "42", "42", "42L", "42"],
  [
    "Int64",
    "9223372036854775807",
    "9223372036854775807",
    "9223372036854775807",
    "9223372036854775807L",
    "9223372036854775807",
  ],
  [
    "Int64",
    9007199254740993n,
    "9007199254740993",
    "9007199254740993",
    "9007199254740993L",
    "9007199254740993",
  ],
  ["Decimal", "12.340", "12.340", "12.340", "12.340M", "12.340"],
  ["Decimal", 10, "10", "10", "10M", "10"],
  ["Decimal", 1e-7, "0.0000001", "0.0000001", "0.0000001M", "0.0000001"],
  ["Decimal", "1.5E3", "1500", "1500", "1500M", "1500"],
  ["Decimal", "+7.", "7", "7", "7M", "7"],
  ["Double", 1.5, "1.5", "1.5", "1.5d", "1.5"],
  ["Double", "2", "2", "2", "2.0d", "2"],
  ["Double", Number.POSITIVE_INFINITY, "INF", "INF", "INF", "INF"],
  ["Double", Number.NEGATIVE_INFINITY, "-INF", "-INF", "-INF", "-INF"],
  ["Double", Number.NaN, "NaN", "NaN", "NaN", "NaN"],
  ["Single", 0.25, "0.25", "0.25", "0.25f", "0.25"],
  ["Guid", GUID, `guid'${GUID}'`, GUID, `guid'${GUID}'`, GUID],
  ["DateTime", Date.UTC(2024, 0, 31, 10, 20, 30), ...repeat("datetime'2024-01-31T10:20:30'")],
  [
    "DateTime",
    Date.UTC(2024, 0, 31, 10, 20, 30, 123),
    ...repeat("datetime'2024-01-31T10:20:30.123'"),
  ],
  ["DateTime", new Date(Date.UTC(2024, 0, 31)), ...repeat("datetime'2024-01-31T00:00:00'")],
  ["DateTime", "2024-01-31", ...repeat("datetime'2024-01-31T00:00:00'")],
  ["DateTime", "2024-01-31T12:00:00+02:00", ...repeat("datetime'2024-01-31T10:00:00'")],
  ["DateTime", "/Date(1706696430000)/", ...repeat("datetime'2024-01-31T10:20:30'")],
  ["DateTime", "1706696430000", ...repeat("datetime'2024-01-31T10:20:30'")],
  [
    "DateTimeOffset",
    "2024-01-31T10:20:30Z",
    "datetimeoffset'2024-01-31T10:20:30Z'",
    "2024-01-31T10:20:30Z",
    "datetimeoffset'2024-01-31T10:20:30Z'",
    "2024-01-31T10:20:30Z",
  ],
  [
    "DateTimeOffset",
    "2024-01-31T10:20:30.1234567+05:30",
    "datetimeoffset'2024-01-31T10:20:30.1234567+05:30'",
    "2024-01-31T10:20:30.1234567+05:30",
    "datetimeoffset'2024-01-31T10:20:30.1234567+05:30'",
    "2024-01-31T10:20:30.1234567+05:30",
  ],
  [
    "DateTimeOffset",
    new Date(Date.UTC(2024, 0, 31, 10, 20, 30)),
    "datetimeoffset'2024-01-31T10:20:30.000Z'",
    "2024-01-31T10:20:30.000Z",
    "datetimeoffset'2024-01-31T10:20:30.000Z'",
    "2024-01-31T10:20:30.000Z",
  ],
  [
    "DateTimeOffset",
    "2024-01-31",
    "datetimeoffset'2024-01-31T00:00:00Z'",
    "2024-01-31T00:00:00Z",
    "datetimeoffset'2024-01-31T00:00:00Z'",
    "2024-01-31T00:00:00Z",
  ],
  ["Date", "2024-01-31", ...repeat("2024-01-31")],
  ["Date", new Date(Date.UTC(2024, 0, 31, 23, 59)), ...repeat("2024-01-31")],
  ["Date", "2024-01-31T10:20:30Z", ...repeat("2024-01-31")],
  ["Date", "0001-01-01", ...repeat("0001-01-01")],
  ["TimeOfDay", "12:30:00", ...repeat("12:30:00")],
  ["TimeOfDay", "07:05", ...repeat("07:05:00")],
  ["TimeOfDay", "PT12H30M00S", ...repeat("12:30:00")],
  ["Time", "12:30:00", ...repeat("time'PT12H30M00S'")],
  ["Time", "PT7H5M", ...repeat("time'PT07H05M00S'")],
  ["Time", "23:59:59.5", ...repeat("time'PT23H59M59.5S'")],
  ["Duration", "P1DT2H3M4.5S", ...repeat("duration'P1DT2H3M4.5S'")],
  [
    "Binary",
    "3q2+7w==",
    "binary'DEADBEEF'",
    "binary'3q2-7w=='",
    "binary'DEADBEEF'",
    "binary'3q2-7w=='",
  ],
  [
    "Binary",
    new Uint8Array([255, 0, 16]),
    "binary'FF0010'",
    "binary'_wAQ'",
    "binary'FF0010'",
    "binary'_wAQ'",
  ],
];

function repeat(text: string): [string, string, string, string] {
  return [text, text, text, text];
}

describe("formatLiteral", () => {
  it.each(LITERALS)("%s %s", (name, value, sapV2, sapV4, stdV2, stdV4) => {
    const type = primitive(name);
    expect(formatLiteral(value, type, SAP_V2)).toBe(sapV2);
    expect(formatLiteral(value, type, SAP_V4)).toBe(sapV4);
    expect(formatLiteral(value, type, STD_V2)).toBe(stdV2);
    expect(formatLiteral(value, type, STD_V4)).toBe(stdV4);
  });

  it("writes null the same for every type", () => {
    for (const ctx of ALL) {
      expect(formatLiteral(null, primitive("String"), ctx)).toBe("null");
      expect(formatLiteral(null, primitive("Guid"), ctx)).toBe("null");
      expect(formatLiteral(null, primitive("DateTime"), ctx)).toBe("null");
    }
  });

  it("writes a date-only v2 DateTime at midnight UTC", () => {
    const type = primitive("DateTime", { dateOnly: true });
    expect(formatLiteral("2024-01-31", type, SAP_V2)).toBe("datetime'2024-01-31T00:00:00'");
    expect(formatLiteral(new Date(Date.UTC(2024, 0, 31, 22, 15)), type, SAP_V2)).toBe(
      "datetime'2024-01-31T00:00:00'",
    );
    expect(formatLiteral("9999-12-31", type, SAP_V2)).toBe("datetime'9999-12-31T00:00:00'");
  });

  it("writes guid and datetimeoffset bare on v4 under both presets, as SAP services read them", () => {
    for (const ctx of [SAP_V4, STD_V4]) {
      expect(formatLiteral(GUID, primitive("Guid"), ctx)).toBe(GUID);
      expect(formatLiteral("2024-01-31T10:20:30Z", primitive("DateTimeOffset"), ctx)).toBe(
        "2024-01-31T10:20:30Z",
      );
      // OData 4.0 itself writes these two with a prefix.
      expect(formatLiteral("PT1H", primitive("Duration"), ctx)).toBe("duration'PT1H'");
      expect(formatLiteral("AQID", primitive("Binary"), ctx)).toBe("binary'AQID'");
    }
  });

  it("writes v2 numeric suffixes only when the dialect asks for them", () => {
    const suffixed = context("v2", { preset: "sap", v2NumericSuffixes: true });
    const bare = context("v2", { preset: "standard", v2NumericSuffixes: false });
    expect(formatLiteral("12.50", primitive("Decimal"), bare)).toBe("12.50");
    expect(formatLiteral(42, primitive("Int64"), bare)).toBe("42");
    expect(formatLiteral(42, primitive("Int64"), suffixed)).toBe("42L");
    expect(formatLiteral("12.50", primitive("Decimal"), suffixed)).toBe("12.50M");
    expect(formatLiteral(10, primitive("Decimal"), suffixed)).toBe("10M");
    expect(formatLiteral(1.5, primitive("Double"), suffixed)).toBe("1.5d");
    expect(formatLiteral(2, primitive("Double"), suffixed)).toBe("2.0d");
    expect(formatLiteral(1e21, primitive("Double"), suffixed)).toBe("1e+21d");
    expect(formatLiteral(0.25, primitive("Single"), suffixed)).toBe("0.25f");
    expect(formatLiteral(Number.NaN, primitive("Double"), suffixed)).toBe("NaN");
    expect(formatLiteral(42, primitive("Int32"), suffixed)).toBe("42");
    // The switch is v2 only.
    const v4 = context("v4", { preset: "sap", v2NumericSuffixes: true });
    expect(formatLiteral(42, primitive("Int64"), v4)).toBe("42");
    expect(formatLiteral("12.50", primitive("Decimal"), v4)).toBe("12.50");
  });

  it("writes enum literals with the qualified type name", () => {
    const gender = tripPin().entityTypes["Trippin.Person"]!.properties.Gender!;
    expect(formatLiteral("Female", gender, STD_V4, tripPin())).toBe("Trippin.PersonGender'Female'");
    expect(formatLiteral(1, gender, STD_V4, tripPin())).toBe("Trippin.PersonGender'Female'");
    expect(formatLiteral("2", gender, SAP_V4, tripPin())).toBe("Trippin.PersonGender'Unknown'");
    // No model: a member name is taken on trust.
    expect(formatLiteral("Male", gender, STD_V4)).toBe("Trippin.PersonGender'Male'");
    expect(() => formatLiteral("Robot", gender, STD_V4, tripPin())).toThrow(ODataValueError);
    expect(() => formatLiteral("Male,Female", gender, STD_V4, tripPin())).toThrow(ODataValueError);
  });

  it("writes flags enums from names, lists and numbers", () => {
    const m = featuresV4();
    const permissions = m.entityTypes["demo.shop.v1.Order"]!.properties.permissions!;
    const literal = (value: unknown) => formatLiteral(value, permissions, STD_V4, m);
    expect(literal("Read")).toBe("demo.shop.types.v1.Permission'Read'");
    expect(literal("Read,Write")).toBe("demo.shop.types.v1.Permission'Read,Write'");
    expect(literal(["Read", "Delete"])).toBe("demo.shop.types.v1.Permission'Read,Delete'");
    expect(literal(3)).toBe("demo.shop.types.v1.Permission'Read,Write'");
    expect(literal(7)).toBe("demo.shop.types.v1.Permission'Read,Write,Delete'");
    // A number no member combination stands for stays a number.
    expect(literal(8)).toBe("demo.shop.types.v1.Permission'8'");
    // Members without a declared value count from zero.
    const color = m.entityTypes["demo.shop.v1.Order"]!.properties.color!;
    expect(formatLiteral(1, color, STD_V4, m)).toBe("demo.shop.types.v1.Color'Green'");
  });

  it("follows a type definition to its primitive", () => {
    const m = featuresV4();
    const sku = m.entityTypes["demo.shop.v1.Order"]!.properties.sku!;
    expect(formatLiteral("AB'1", sku, STD_V4, m)).toBe("'AB''1'");
    expect(() => formatLiteral("AB1", sku, STD_V4)).toThrow(/no literal form/);
  });

  it.each([
    ["Boolean", "yes"],
    ["Byte", 256],
    ["Byte", -1],
    ["SByte", 128],
    ["Int16", 40000],
    ["Int32", 1.5],
    ["Int32", "12abc"],
    ["Int32", 2147483648],
    ["Int64", "9223372036854775808"],
    ["Int64", Number.NaN],
    // A JS number beyond 2^53 is already rounded: a long is compared with its text only.
    ["Int64", Number.MAX_SAFE_INTEGER + 1],
    ["Int64", 1e18],
    ["Decimal", "1,5"],
    ["Decimal", Number.POSITIVE_INFINITY],
    ["Decimal", ""],
    ["Double", "abc"],
    ["Guid", "not-a-guid"],
    ["Guid", 5],
    ["DateTime", "yesterday"],
    ["DateTime", "2024-02-30"],
    ["DateTime", new Date(Number.NaN)],
    ["DateTimeOffset", "2024-13-01T00:00:00Z"],
    ["DateTimeOffset", {}],
    ["Date", "31.01.2024"],
    ["TimeOfDay", "25:00:00"],
    ["Time", "noon"],
    ["Duration", "1 hour"],
    ["Binary", "not base64!"],
    ["String", {}],
    ["String", new Date(0)],
    ["Stream", "x"],
    ["Geography", {}],
    ["Untyped", 1],
  ] as [EdmPrimitive, unknown][])("refuses %s %s", (name, value) => {
    for (const ctx of ALL) {
      expect(() => formatLiteral(value, primitive(name), ctx)).toThrow(ODataValueError);
    }
  });

  it("refuses collections and structured types, and names the type in the error", () => {
    expect(() => formatLiteral(["a"], primitive("String", { collection: true }), SAP_V4)).toThrow(
      /collection has no literal form/,
    );
    const price = featuresV4().entityTypes["demo.shop.v1.Order"]!.properties.price!;
    expect(() => formatLiteral({ amount: "1" }, price, SAP_V4, featuresV4())).toThrow(
      /structured type has no literal form/,
    );
    try {
      formatLiteral("abc", primitive("Int32"), SAP_V2);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ODataValueError);
      expect((error as ODataValueError).code).toBe("INVALID_VALUE");
      expect((error as ODataValueError).edmType).toBe("Edm.Int32");
      expect((error as ODataValueError).message).toBe('"abc" is not a valid Edm.Int32 value');
    }
  });
});
