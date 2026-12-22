import { describe, expect, it } from "vite-plus/test";

import { decodeValue, encodeValue, formatLiteral, ODataValueError } from "../../codec";
import type { EdmPrimitive } from "../../edm/model";
import { featuresV4, primitive, SAP_V2, SAP_V4, STD_V4, tripPin } from "./helpers";

const GUID = "01234567-89ab-cdef-0123-456789abcdef";
const INSTANT = Date.UTC(2024, 0, 31, 10, 20, 30);

/** [type, Atscript-side value, v2 wire, v4 wire (IEEE754Compatible, under both presets)] */
const ROUND_TRIPS: [EdmPrimitive, unknown, unknown, unknown][] = [
  ["String", "Chai", "Chai", "Chai"],
  ["Boolean", true, true, true],
  ["Byte", 255, 255, 255],
  ["SByte", -5, -5, -5],
  ["Int16", 12, 12, 12],
  ["Int32", 42, 42, 42],
  ["Int64", "9007199254740993", "9007199254740993", "9007199254740993"],
  ["Decimal", "12.340", "12.340", "12.340"],
  ["Double", 1.5, "1.5", 1.5],
  ["Single", 0.25, "0.25", 0.25],
  ["Guid", GUID, GUID, GUID],
  ["Date", "2024-01-31", "2024-01-31", "2024-01-31"],
  ["TimeOfDay", "12:30:00", "12:30:00", "12:30:00"],
  ["Duration", "PT2H30M", "PT2H30M", "PT2H30M"],
  ["Binary", "3q2+7w==", "3q2+7w==", "3q2+7w=="],
];

describe("values, both directions", () => {
  it.each(ROUND_TRIPS)("%s %s", (name, value, v2, v4) => {
    const type = primitive(name);
    expect(encodeValue(value, type, SAP_V2)).toStrictEqual(v2);
    expect(decodeValue(v2, type, SAP_V2)).toStrictEqual(value);
    for (const ctx of [SAP_V4, STD_V4]) {
      expect(encodeValue(value, type, ctx)).toStrictEqual(v4);
      expect(decodeValue(v4, type, ctx)).toStrictEqual(value);
    }
  });

  it("reads v4 Int64 and Decimal sent as JSON numbers too, by a service ignoring IEEE754Compatible", () => {
    for (const ctx of [SAP_V4, STD_V4]) {
      // A long's text all the same: exact up to 2^53, as a JSON number is.
      expect(decodeValue(9007199254740991, primitive("Int64"), ctx)).toBe("9007199254740991");
      // A JSON number cannot carry the trailing zero of a decimal.
      expect(decodeValue(12.34, primitive("Decimal"), ctx)).toBe("12.34");
      expect(decodeValue(100, primitive("Decimal"), ctx)).toBe("100");
    }
  });

  it("passes null and undefined through for every type", () => {
    for (const name of ["String", "Int64", "Decimal", "DateTime", "Binary"] as const) {
      for (const ctx of [SAP_V2, SAP_V4]) {
        expect(decodeValue(null, primitive(name), ctx)).toBeNull();
        expect(encodeValue(null, primitive(name), ctx)).toBeNull();
        expect(decodeValue(undefined, primitive(name), ctx)).toBeUndefined();
        expect(encodeValue(undefined, primitive(name), ctx)).toBeUndefined();
      }
    }
  });
});

describe("v2 dates and times", () => {
  it("reads /Date(ms)/ of a timestamp as epoch milliseconds", () => {
    const type = primitive("DateTime");
    expect(decodeValue(`/Date(${INSTANT})/`, type, SAP_V2)).toBe(INSTANT);
    expect(decodeValue("/Date(-62135596800000)/", type, SAP_V2)).toBe(-62135596800000);
    // The offset of a DateTime carries no information: the ticks are UTC already.
    expect(decodeValue(`/Date(${INSTANT}+0060)/`, type, SAP_V2)).toBe(INSTANT);
    expect(encodeValue(INSTANT, type, SAP_V2)).toBe(`/Date(${INSTANT})/`);
    expect(encodeValue(new Date(INSTANT), type, SAP_V2)).toBe(`/Date(${INSTANT})/`);
    expect(encodeValue("2024-01-31T10:20:30Z", type, SAP_V2)).toBe(`/Date(${INSTANT})/`);
    // Some v2 services send ISO text; it is read as UTC.
    expect(decodeValue("2024-01-31T10:20:30", type, SAP_V2)).toBe(INSTANT);
  });

  it("reads /Date(ms)/ of a date-only property as YYYY-MM-DD in UTC", () => {
    const type = primitive("DateTime", { dateOnly: true });
    const midnight = Date.UTC(2024, 0, 31);
    expect(decodeValue(`/Date(${midnight})/`, type, SAP_V2)).toBe("2024-01-31");
    expect(decodeValue("/Date(253402214400000)/", type, SAP_V2)).toBe("9999-12-31");
    expect(decodeValue("/Date(-62135596800000)/", type, SAP_V2)).toBe("0001-01-01");
    expect(encodeValue("2024-01-31", type, SAP_V2)).toBe(`/Date(${midnight})/`);
    expect(encodeValue("0001-01-01", type, SAP_V2)).toBe("/Date(-62135596800000)/");
    // A time of day handed in for a calendar date is cut off.
    expect(encodeValue(new Date(INSTANT), type, SAP_V2)).toBe(`/Date(${midnight})/`);
  });

  it("refuses a calendar date given as bare digits, as ABAP writes one, or as epoch milliseconds", () => {
    const dates = [
      [primitive("DateTime", { dateOnly: true }), SAP_V2],
      [primitive("Date"), SAP_V4],
    ] as const;
    for (const [type, ctx] of dates) {
      for (const write of [encodeValue, formatLiteral]) {
        // An unquoted value of a URL query arrives as a number.
        for (const value of ["20240131", 20240131, INSTANT]) {
          expect(() => write(value, type, ctx)).toThrow(ODataValueError);
        }
        expect(() => write(new Date(INSTANT), type, ctx)).not.toThrow();
      }
    }
    // A timestamp takes epoch milliseconds as text.
    expect(encodeValue(String(INSTANT), primitive("DateTime"), SAP_V2)).toBe(`/Date(${INSTANT})/`);
  });

  it("reads a v2 DateTimeOffset as an ISO string with its offset, and writes the instant without one", () => {
    const type = primitive("DateTimeOffset");
    expect(decodeValue(`/Date(${INSTANT})/`, type, SAP_V2)).toBe("2024-01-31T10:20:30.000Z");
    expect(decodeValue(`/Date(${INSTANT}+0060)/`, type, SAP_V2)).toBe("2024-01-31T11:20:30+01:00");
    expect(decodeValue(`/Date(${INSTANT + 5}-0210)/`, type, SAP_V2)).toBe(
      "2024-01-31T06:50:30.005-03:30",
    );
    expect(encodeValue("2024-01-31T10:20:30Z", type, SAP_V2)).toBe(`/Date(${INSTANT})/`);
    expect(encodeValue("2024-01-31T11:20:30+01:00", type, SAP_V2)).toBe(`/Date(${INSTANT})/`);
    expect(encodeValue("2024-01-31T06:50:30-03:30", type, SAP_V2)).toBe(`/Date(${INSTANT})/`);
    expect(encodeValue(new Date(INSTANT), type, SAP_V2)).toBe(`/Date(${INSTANT})/`);
  });

  it("converts Edm.Time between PT12H30M00S and 12:30:00", () => {
    const type = primitive("Time");
    expect(decodeValue("PT12H30M00S", type, SAP_V2)).toBe("12:30:00");
    expect(decodeValue("PT00H00M00S", type, SAP_V2)).toBe("00:00:00");
    expect(decodeValue("PT7H5M", type, SAP_V2)).toBe("07:05:00");
    expect(decodeValue("PT0S", type, SAP_V2)).toBe("00:00:00");
    expect(decodeValue("PT23H59M59.123S", type, SAP_V2)).toBe("23:59:59.123");
    expect(encodeValue("12:30:00", type, SAP_V2)).toBe("PT12H30M00S");
    expect(encodeValue("07:05", type, SAP_V2)).toBe("PT07H05M00S");
    expect(encodeValue("PT12H30M00S", type, SAP_V2)).toBe("PT12H30M00S");
  });
});

describe("v4 dates and times", () => {
  it("keeps a DateTimeOffset as the service wrote it, completed to a full ISO string", () => {
    const type = primitive("DateTimeOffset");
    expect(decodeValue("2024-01-31T10:20:30Z", type, SAP_V4)).toBe("2024-01-31T10:20:30Z");
    expect(decodeValue("2024-01-31T10:20:30.1234567Z", type, SAP_V4)).toBe(
      "2024-01-31T10:20:30.1234567Z",
    );
    expect(decodeValue("2024-01-31T11:20:30+01:00", type, SAP_V4)).toBe(
      "2024-01-31T11:20:30+01:00",
    );
    expect(decodeValue("2024-01-31T10:20Z", type, SAP_V4)).toBe("2024-01-31T10:20:00Z");
    expect(encodeValue("2024-01-31T10:20:30Z", type, SAP_V4)).toBe("2024-01-31T10:20:30Z");
    expect(encodeValue(INSTANT, type, SAP_V4)).toBe("2024-01-31T10:20:30.000Z");
    expect(encodeValue(new Date(INSTANT), type, SAP_V4)).toBe("2024-01-31T10:20:30.000Z");
    expect(encodeValue("2024-01-31", type, SAP_V4)).toBe("2024-01-31T00:00:00Z");
  });

  it("writes a Date from a Date object as the UTC calendar date", () => {
    expect(encodeValue(new Date(INSTANT), primitive("Date"), SAP_V4)).toBe("2024-01-31");
    expect(encodeValue("12:30", primitive("TimeOfDay"), SAP_V4)).toBe("12:30:00");
  });
});

describe("numbers", () => {
  it("reads v2 numbers sent as strings", () => {
    expect(decodeValue("42", primitive("Int64"), SAP_V2)).toBe("42");
    expect(decodeValue("-7", primitive("Int32"), SAP_V2)).toBe(-7);
    expect(decodeValue("1.5E+10", primitive("Double"), SAP_V2)).toBe(1.5e10);
    expect(decodeValue("3.25", primitive("Single"), SAP_V2)).toBe(3.25);
    expect(decodeValue("INF", primitive("Double"), SAP_V2)).toBe(Number.POSITIVE_INFINITY);
    expect(decodeValue("-INF", primitive("Double"), SAP_V4)).toBe(Number.NEGATIVE_INFINITY);
    expect(decodeValue("NaN", primitive("Double"), SAP_V4)).toBeNaN();
    expect(decodeValue("1234567.890", primitive("Decimal"), SAP_V2)).toBe("1234567.890");
  });

  it("reads v4 Int64 and Decimal sent as a number or a string as a string", () => {
    expect(decodeValue(42, primitive("Int64"), SAP_V4)).toBe("42");
    expect(decodeValue("42", primitive("Int64"), STD_V4)).toBe("42");
    expect(decodeValue(12.5, primitive("Decimal"), SAP_V4)).toBe("12.5");
    expect(decodeValue("12.50", primitive("Decimal"), STD_V4)).toBe("12.50");
    expect(decodeValue(1e-7, primitive("Decimal"), SAP_V4)).toBe("0.0000001");
    expect(decodeValue(1e21, primitive("Decimal"), SAP_V4)).toBe("1000000000000000000000");
    expect(decodeValue(0, primitive("Decimal"), SAP_V4)).toBe("0");
  });

  it("writes numbers the way the version and dialect want them", () => {
    expect(encodeValue("12.50", primitive("Decimal"), SAP_V2)).toBe("12.50");
    expect(encodeValue(12.5, primitive("Decimal"), SAP_V2)).toBe("12.5");
    expect(encodeValue("12.50", primitive("Decimal"), SAP_V4)).toBe("12.50");
    expect(encodeValue("12.50", primitive("Decimal"), STD_V4)).toBe("12.50");
    expect(encodeValue("42", primitive("Int64"), SAP_V4)).toBe("42");
    expect(encodeValue(42, primitive("Int64"), STD_V4)).toBe("42");
    expect(encodeValue("9223372036854775807", primitive("Int64"), SAP_V2)).toBe(
      "9223372036854775807",
    );
    expect(encodeValue("7", primitive("Int32"), SAP_V2)).toBe(7);
    expect(encodeValue(Number.POSITIVE_INFINITY, primitive("Double"), SAP_V4)).toBe("INF");
    expect(encodeValue(Number.NaN, primitive("Double"), SAP_V2)).toBe("NaN");
    expect(encodeValue("1.5", primitive("Double"), SAP_V4)).toBe(1.5);
  });

  it("reads an Int64 as a long: its canonical integer text, exact beyond 2^53", () => {
    for (const ctx of [SAP_V2, SAP_V4, STD_V4]) {
      expect(decodeValue("9007199254740993", primitive("Int64"), ctx)).toBe("9007199254740993");
      expect(decodeValue("-9223372036854775808", primitive("Int64"), ctx)).toBe(
        "-9223372036854775808",
      );
      expect(decodeValue("+007", primitive("Int64"), ctx)).toBe("7");
    }
    // What is no Int64 is kept as it came, as for any other type.
    expect(decodeValue("9223372036854775808", primitive("Int64"), STD_V4)).toBe(
      "9223372036854775808",
    );
    expect(decodeValue(1.5, primitive("Int64"), STD_V4)).toBe(1.5);
  });

  it("refuses numeric text no JS number holds for a double, not as an infinity", () => {
    expect(() => encodeValue("1e400", primitive("Double"), SAP_V4)).toThrow(ODataValueError);
    expect(() => encodeValue("0x10", primitive("Double"), SAP_V4)).toThrow(ODataValueError);
    expect(encodeValue("INF", primitive("Double"), SAP_V4)).toBe("INF");
    expect(encodeValue(" -1.5e3 ", primitive("Double"), SAP_V4)).toBe(-1500);
  });

  it("writes v4 Int64 and Decimal as strings, so no digit is lost", () => {
    for (const ctx of [SAP_V4, STD_V4, SAP_V2]) {
      expect(encodeValue("9007199254740993", primitive("Int64"), ctx)).toBe("9007199254740993");
      expect(encodeValue("1234567890123456789.12", primitive("Decimal"), ctx)).toBe(
        "1234567890123456789.12",
      );
      expect(encodeValue("0.1234567890123456789", primitive("Decimal"), ctx)).toBe(
        "0.1234567890123456789",
      );
    }
  });

  it("refuses to write an Int64 from a number beyond 2^53, which has been rounded", () => {
    for (const ctx of [SAP_V4, STD_V4, SAP_V2]) {
      expect(() => encodeValue(2 ** 53, primitive("Int64"), ctx)).toThrow(
        /write a long as its text/,
      );
      expect(encodeValue(2 ** 53 - 1, primitive("Int64"), ctx)).toBe("9007199254740991");
      expect(encodeValue(2n ** 53n + 1n, primitive("Int64"), ctx)).toBe("9007199254740993");
    }
  });

  it("follows a type definition to its primitive", () => {
    const m = featuresV4();
    const sku = m.entityTypes["demo.shop.v1.Order"]!.properties.sku!;
    expect(decodeValue("AB1", sku, SAP_V4, m)).toBe("AB1");
    expect(encodeValue(42, sku, SAP_V4, m)).toBe("42");
  });
});

describe("binary", () => {
  it("normalizes the base64url a v4 service may send", () => {
    expect(decodeValue("3q2-7w", primitive("Binary"), SAP_V4)).toBe("3q2+7w==");
    expect(decodeValue("_wAQ", primitive("Binary"), SAP_V4)).toBe("/wAQ");
    expect(decodeValue("3q2+7w==", primitive("Binary"), SAP_V2)).toBe("3q2+7w==");
    expect(encodeValue("3q2-7w", primitive("Binary"), SAP_V4)).toBe("3q2+7w==");
    expect(encodeValue(new Uint8Array([222, 173, 190, 239]), primitive("Binary"), SAP_V2)).toBe(
      "3q2+7w==",
    );
  });
});

describe("enums", () => {
  const m = tripPin();
  const gender = m.entityTypes["Trippin.Person"]!.properties.Gender!;
  const features = m.entityTypes["Trippin.Person"]!.properties.Features!;

  it("keeps a member name and resolves a number", () => {
    expect(decodeValue("Female", gender, STD_V4, m)).toBe("Female");
    expect(decodeValue(1, gender, STD_V4, m)).toBe("Female");
    expect(decodeValue("2", gender, STD_V4, m)).toBe("Unknown");
    expect(decodeValue(9, gender, STD_V4, m)).toBe(9);
    expect(encodeValue("Male", gender, STD_V4, m)).toBe("Male");
    expect(encodeValue(0, gender, STD_V4, m)).toBe("Male");
    expect(() => encodeValue("Robot", gender, STD_V4, m)).toThrow(ODataValueError);
  });

  it("handles flags and collections of enums", () => {
    const f = featuresV4();
    const permissions = f.entityTypes["demo.shop.v1.Order"]!.properties.permissions!;
    expect(decodeValue("Read,Write", permissions, STD_V4, f)).toBe("Read,Write");
    expect(decodeValue(5, permissions, STD_V4, f)).toBe("Read,Delete");
    expect(encodeValue(["Read", "Write"], permissions, STD_V4, f)).toBe("Read,Write");
    expect(encodeValue(6, permissions, STD_V4, f)).toBe("Write,Delete");
    expect(decodeValue(["Feature1", 2], features, STD_V4, m)).toEqual(["Feature1", "Feature3"]);
    expect(encodeValue(["Feature1", 3], features, STD_V4, m)).toEqual(["Feature1", "Feature4"]);
  });
});

describe("complex types and collections", () => {
  const m = tripPin();
  const person = m.entityTypes["Trippin.Person"]!.properties;

  it("decodes a complex value recursively and drops its control information", () => {
    const wire = {
      "@odata.type": "#Trippin.Location",
      Address: "187 Suffolk Ln.",
      City: { Name: "Boise", CountryRegion: "United States", Region: "ID", "Name@odata.type": "x" },
    };
    expect(decodeValue(wire, person.HomeAddress!, STD_V4, m)).toEqual({
      Address: "187 Suffolk Ln.",
      City: { Name: "Boise", CountryRegion: "United States", Region: "ID" },
    });
  });

  it("decodes collections of primitives and of complex values", () => {
    expect(decodeValue(["a@b.c", "d@e.f"], person.Emails!, STD_V4, m)).toEqual(["a@b.c", "d@e.f"]);
    expect(decodeValue([], person.AddressInfo!, STD_V4, m)).toEqual([]);
    expect(decodeValue([{ Address: "x", City: null }], person.AddressInfo!, STD_V4, m)).toEqual([
      { Address: "x", City: null },
    ]);
    // The v2 wrapper of a collection.
    const tags = primitive("Int64", { collection: true });
    expect(decodeValue({ results: ["1", "2"] }, tags, SAP_V2)).toEqual(["1", "2"]);
    expect(
      decodeValue({ __metadata: { type: "Collection(Edm.Int64)" }, results: [] }, tags, SAP_V2),
    ).toEqual([]);
  });

  it("types the members of a complex value by their declaration", () => {
    const f = featuresV4();
    const order = f.entityTypes["demo.shop.v1.Order"]!.properties;
    expect(decodeValue({ amount: 12.5, currency: "EUR" }, order.price!, SAP_V4, f)).toEqual({
      amount: "12.5",
      currency: "EUR",
    });
    expect(encodeValue({ amount: "12.50", currency: "EUR" }, order.price!, SAP_V4, f)).toEqual({
      amount: "12.50",
      currency: "EUR",
    });
    expect(encodeValue({ amount: "12.50", currency: "EUR" }, order.price!, STD_V4, f)).toEqual({
      amount: "12.50",
      currency: "EUR",
    });
    // Inherited members of a derived complex type, and undeclared ones of an open type.
    expect(
      decodeValue({ street: "Main St", postalCode: "123", floor: 3 }, order.shipTo!, SAP_V4, f),
    ).toEqual({ street: "Main St", postalCode: "123", floor: 3 });
  });

  it("encodes collections and refuses a non-array", () => {
    expect(encodeValue(["a", 1], person.Emails!, STD_V4, m)).toEqual(["a", "1"]);
    expect(() => encodeValue("a", person.Emails!, STD_V4, m)).toThrow(/expected an array/);
    expect(() => encodeValue("x", person.HomeAddress!, STD_V4, m)).toThrow(/expected an object/);
  });

  it("names the nested member a value is wrong for", () => {
    try {
      encodeValue({ Address: "x", City: { Name: {} } }, person.HomeAddress!, STD_V4, m);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ODataValueError);
      expect((error as ODataValueError).property).toBe("City.Name");
    }
  });
});

describe("tolerance and strictness", () => {
  it("returns a wire value of an unexpected shape as it came", () => {
    expect(decodeValue("soon", primitive("DateTime"), SAP_V2)).toBe("soon");
    expect(decodeValue("abc", primitive("Int32"), SAP_V2)).toBe("abc");
    expect(decodeValue({ odd: true }, primitive("Decimal"), SAP_V4)).toEqual({ odd: true });
    expect(decodeValue("???", primitive("Time"), SAP_V2)).toBe("???");
    expect(decodeValue("x", primitive("String", { collection: true }), SAP_V4)).toBe("x");
    expect(decodeValue({ a: 1 }, primitive("Untyped"), SAP_V4)).toEqual({ a: 1 });
  });

  it("reads booleans sent as text", () => {
    expect(decodeValue("true", primitive("Boolean"), SAP_V2)).toBe(true);
    expect(decodeValue(false, primitive("Boolean"), SAP_V2)).toBe(false);
  });

  it.each([
    ["Int32", "abc"],
    ["Int32", 1.5],
    ["Byte", 300],
    ["Decimal", "1,5"],
    ["Boolean", "maybe"],
    ["Guid", "nope"],
    ["DateTime", "soon"],
    ["DateTimeOffset", "soon"],
    ["Date", 5 + "x"],
    ["Time", "25:61"],
    ["Duration", "an hour"],
    ["Binary", "***"],
    ["String", {}],
  ] as [EdmPrimitive, unknown][])("refuses to write %s %s", (name, value) => {
    for (const ctx of [SAP_V2, SAP_V4, STD_V4]) {
      expect(() => encodeValue(value, primitive(name), ctx)).toThrow(ODataValueError);
    }
  });
});
