import { describe, expect, it } from "vite-plus/test";

import { hasMessageTarget, messageEntries, messagePath, type ODataMessages } from "../../service";
import { featuresV4, gatewayV2 } from "./helpers";

const orders = { model: gatewayV2(), entitySet: "OrderSet" };

describe("message targets", () => {
  it("counts an empty or pseudo target as none", () => {
    for (const target of [
      undefined,
      "",
      "  ",
      "/",
      "/#TRANSIENT#",
      "#TRANSIENT#",
      "/#PERSISTENT#",
    ]) {
      expect(hasMessageTarget(target), String(target)).toBe(false);
    }
    for (const target of ["CustomerId", "/OrderSet('1')/NetAmount", "in/price"]) {
      expect(hasMessageTarget(target), target).toBe(true);
    }
  });

  it("maps a target to the field path of the entity set", () => {
    expect(messagePath("CustomerId", orders)).toBe("CustomerId");
    expect(messagePath("/OrderSet('4500000001')/NetAmount", orders)).toBe("NetAmount");
    expect(messagePath("Items(OrderId='1',ItemNo='10')/Product", orders)).toBe("Items.Product");
    const v4 = { model: featuresV4(), entitySet: "Orders" };
    expect(messagePath("_it/shipTo/city", v4)).toBe("shipTo.city");
    expect(messagePath("in/price/amount", v4)).toBe("price.amount");
  });

  it("maps a target that names a parameter of the operation the call ran to that parameter, bound or not", () => {
    // A bound action on the set: its parameters are no properties of the entity type.
    const bound = { ...orders, parameters: ["percent", "address"] };
    expect(messagePath("percent", bound)).toBe("percent");
    expect(messagePath("address/City", bound)).toBe("address.City");
    // The entity's properties as before; without the parameters a parameter names nothing.
    expect(messagePath("/OrderSet('1')/NetAmount", bound)).toBe("NetAmount");
    expect(messagePath("percent", orders)).toBe("");
    // A v4 binding parameter is no parameter: `in/…` is the bound entity's property.
    const v4 = { model: featuresV4(), entitySet: "Orders", parameters: ["note"] };
    expect(messagePath("in/price/amount", v4)).toBe("price.amount");
    expect(messagePath("note", v4)).toBe("note");
    // Unbound: as it was, the parameter's name.
    expect(messagePath("quantity", { model: gatewayV2(), parameters: ["quantity"] })).toBe(
      "quantity",
    );
  });

  it("maps no target, a pseudo target and one that names no property to the root", () => {
    expect(messagePath(undefined, orders)).toBe("");
    expect(messagePath("/#TRANSIENT#", orders)).toBe("");
    expect(messagePath("/#TRANSIENT#")).toBe("");
    expect(messagePath("OrderSet('1')", orders)).toBe("");
    expect(messagePath("CustomerId/Nope", orders)).toBe("");
  });
});

/** CAP's answer to a write with two refused fields; `target` is the top-level one. */
const twoMessages = (target?: string): ODataMessages => ({
  message: "Multiple errors occurred, see details below.",
  code: "MULTIPLE_ERRORS",
  ...(target === undefined ? {} : { target }),
  details: [
    { message: "This label is not allowed", target: "label", code: "LABEL" },
    { message: "This value is not allowed", target: "value", code: "VALUE" },
  ],
});

/** CAP's answer to a conflict that names no field. */
const locked = (target?: string): ODataMessages => ({
  message: "The counter is locked",
  ...(target === undefined ? {} : { target }),
  details: [],
});

/**
 * The shapes of a CAP writes service, `Counters`. CAP v4 sends a
 * summary without a target and the messages of the fields as details; its v2 adapter gives every
 * top-level message the target `/#TRANSIENT#`.
 */
describe("messageEntries", () => {
  const counters = {};

  it("lists a message for each field the messages name, the summary in neither version", () => {
    const expected = [
      { path: "label", message: "This label is not allowed", code: "LABEL" },
      { path: "value", message: "This value is not allowed", code: "VALUE" },
    ];
    expect(messageEntries(twoMessages(), counters)).toEqual(expected);
    expect(messageEntries(twoMessages("/#TRANSIENT#"), counters)).toEqual(expected);
  });

  it("lists nothing for a message that names no field, in either version", () => {
    expect(messageEntries(locked(), counters)).toEqual([]);
    expect(messageEntries(locked("/#TRANSIENT#"), counters)).toEqual([]);
  });

  it("lists the leading message when it names a field", () => {
    expect(
      messageEntries({ message: "This label is not allowed", target: "label", details: [] }),
    ).toEqual([{ path: "label", message: "This label is not allowed" }]);
    expect(
      messageEntries({ message: "Not this order", target: "/OrderSet('1')", details: [] }, orders),
    ).toEqual([{ path: "", message: "Not this order" }]);
  });

  it("lists a detail without a target at the root, unless it repeats the leading message", () => {
    // SAP Gateway v2 repeats the leading message as the first detail.
    const entries = messageEntries(
      {
        message: "Invalid shipper",
        details: [
          { message: "Invalid shipper", target: "" },
          { message: "Phone is malformed", target: "Phone" },
          { message: "Check the shipper data" },
          { message: "Check the shipper data", target: "/#TRANSIENT#" },
        ],
      },
      counters,
    );
    expect(entries).toEqual([
      { path: "Phone", message: "Phone is malformed" },
      { path: "", message: "Check the shipper data" },
    ]);
  });

  it("leaves out SAP Gateway's framework remark next to a real message, not where it is all there is", () => {
    const remark = {
      message: "An exception was raised",
      code: "/IWBEP/CX_MGW_BUSI_EXCEPTION",
      target: "",
      severity: "error",
    };
    const real = { message: "Customer is blocked", code: "ZSD/012" };
    expect(messageEntries({ ...real, details: [{ ...real }, remark] }, orders)).toEqual([]);
    // One at a field, or one of several under a leading message that is such a remark itself, stays.
    const atField = { ...remark, target: "CustomerId" };
    expect(messageEntries({ ...real, details: [atField] }, orders)).toHaveLength(1);
    const other = { ...remark, message: "Credit limit exceeded" };
    const { target: _target, severity: _severity, ...leading } = remark;
    expect(messageEntries({ ...leading, details: [remark, other] }, orders)).toEqual([
      { path: "", message: "Credit limit exceeded", code: remark.code },
    ]);
  });

  it("gives every target its entry, and leaves out warnings and notes", () => {
    const entries = messageEntries(
      {
        message: "Refused",
        details: [
          { message: "Out of range", target: "CustomerId", additionalTargets: ["NetAmount"] },
          { message: "Rounded", target: "NetAmount", severity: "warning" },
          { message: "Saved as draft", severity: "info" },
          { message: "Out of range", target: "CustomerId", severity: "error" },
        ],
      },
      orders,
    );
    expect(entries).toEqual([
      { path: "CustomerId", message: "Out of range" },
      { path: "NetAmount", message: "Out of range" },
    ]);
  });
});
