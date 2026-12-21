import { describe, expect, it } from "vite-plus/test";

import type { ServiceModel } from "../../edm/model";
import { mergeValueHelps, valueHelpReferences } from "../../edm/value-help";
import { valueHelpTarget } from "../../edm/value-help-document";
import { ORDERS_NS, valueHelpFixture } from "./helpers";

const REF = (service: string, property: string) =>
  `../../../../srvd_f4/sap/${service}/0001;ps='srvd-zdemo_vh_orders-0001';va='${ORDERS_NS}.et-zdemo_order.${property}'/$metadata`;
const KEY = (service: string) => `../../../../srvd_f4/sap/${service}/0001`;

const order = (model: ServiceModel) => model.entityTypes[`${ORDERS_NS}.OrderType`]!;

describe("valueHelpTarget", () => {
  it("names the service by its root without matrix parameters", () => {
    expect(valueHelpTarget(REF("zdemo_country_vh", "country"))).toEqual({
      path: `${KEY("zdemo_country_vh")};ps='srvd-zdemo_vh_orders-0001';va='${ORDERS_NS}.et-zdemo_order.country'`,
      key: KEY("zdemo_country_vh"),
    });
    expect(valueHelpTarget(" /sap/vh/0001/$metadata?sap-language=EN ")).toEqual({
      path: "/sap/vh/0001",
      key: "/sap/vh/0001",
    });
  });

  it("refuses what is no $metadata URL, or a name the types cannot hold", () => {
    expect(valueHelpTarget("../vh/0001")).toBeUndefined();
    expect(valueHelpTarget("$metadata")).toBeUndefined();
    expect(valueHelpTarget("../my vh/$metadata")).toBeUndefined();
    expect(valueHelpTarget("../it's/$metadata")).toBeUndefined();
  });
});

describe("valueHelpReferences", () => {
  it("lists the first reference of every property without a value list, each once", () => {
    const { model } = valueHelpFixture();
    expect(valueHelpReferences(model)).toEqual([
      REF("zdemo_customer_vh", "customerid"),
      REF("zdemo_country_vh", "country"),
      REF("zdemo_country_vh", "shipcountry"),
      REF("zdemo_region_vh", "region"),
      REF("zdemo_status_vh", "status"),
      REF("zdemo_plant_vh", "plant"),
      REF("zdemo_carrier_vh", "carrier"),
    ]);
    // A property with a value list of its own needs no document.
    order(model).properties.Country!.valueLists = [
      { collectionPath: "X", searchSupported: true, parameters: [] },
    ];
    expect(valueHelpReferences(model)).not.toContain(REF("zdemo_country_vh", "country"));
  });
});

describe("mergeValueHelps", () => {
  const { model, documents } = valueHelpFixture();
  const merged = mergeValueHelps(model, documents);
  const props = order(merged).properties;

  it("moves the mapping of the first reference's document into the property", () => {
    expect(props.CustomerId!.valueLists).toEqual([
      {
        label: "Customers",
        collectionPath: "ZDEMO_CUSTOMER_VH",
        searchSupported: true,
        parameters: [
          { kind: "InOut", localProperty: "CustomerId", valueListProperty: "Customer" },
          { kind: "Out", localProperty: "CustomerName", valueListProperty: "Name" },
          { kind: "DisplayOnly", valueListProperty: "City" },
        ],
        service: KEY("zdemo_customer_vh"),
      },
    ]);
    expect(props.CustomerId!.valueListReferences).toEqual([REF("zdemo_customer_vh", "customerid")]);
    expect(props.Status!.valueListFixed).toBe(true);
    expect(props.Region!.valueLists[0]!.service).toBe(KEY("zdemo_region_vh"));
  });

  it("holds the value-help services with their root and model, without the mappings", () => {
    expect(Object.keys(merged.valueHelpServices!)).toEqual([
      KEY("zdemo_customer_vh"),
      KEY("zdemo_country_vh"),
      KEY("zdemo_region_vh"),
      KEY("zdemo_status_vh"),
      KEY("zdemo_plant_vh"),
    ]);
    const country = merged.valueHelpServices![KEY("zdemo_country_vh")]!;
    expect(country.path).toBe(REF("zdemo_country_vh", "country").replace(/\/\$metadata$/, ""));
    expect(Object.keys(country.model.entitySets)).toEqual(["ZDEMO_COUNTRY_VH"]);
    expect(country.model.vendor).toBe("sap");
    expect(country.model).not.toHaveProperty("detachedAnnotations");
  });

  it("lets the properties of one value-help service share it, the set named in any case", () => {
    expect(props.Country!.valueLists[0]).toMatchObject({
      collectionPath: "ZDEMO_COUNTRY_VH",
      service: KEY("zdemo_country_vh"),
      searchSupported: false,
    });
    expect(props.ShipCountry!.valueLists).toEqual([
      {
        label: "Countries",
        collectionPath: "ZDEMO_COUNTRY_VH",
        searchSupported: false,
        parameters: [{ kind: "InOut", localProperty: "ShipCountry", valueListProperty: "Country" }],
        service: KEY("zdemo_country_vh"),
      },
    ]);
  });

  it("takes a mapping that names the CDS entity of the parent instead of its type", () => {
    expect(props.Plant!.valueLists[0]).toMatchObject({
      collectionPath: "ZDEMO_PLANT_VH",
      service: KEY("zdemo_plant_vh"),
    });
  });

  it("says why a property got no value list, and changes nothing else", () => {
    expect(props.Carrier!.valueLists).toEqual([]);
    expect(props.Carrier!.valueListReferenceProblem).toBe(
      `the value-help document ${REF("zdemo_carrier_vh", "carrier")} was not given`,
    );
    expect(order(model).properties.CustomerId!.valueLists).toEqual([]);
    expect(model).not.toHaveProperty("valueHelpServices");
    expect(mergeValueHelps(merged, documents)).toEqual(merged);
  });

  it.each([
    [{ error: "404 Not Found" }, "could not be read: 404 Not Found"],
    ["<html>login</html>", "is no $metadata document"],
    [documents[REF("zdemo_status_vh", "status")]!, "holds no value list mapping for"],
  ])("leaves a property without a value list when its document is %#", (document, problem) => {
    const reference = REF("zdemo_customer_vh", "customerid");
    const result = mergeValueHelps(model, { ...documents, [reference]: document });
    const customer = order(result).properties.CustomerId!;
    expect(customer.valueLists).toEqual([]);
    expect(customer.valueListReferenceProblem).toContain(problem);
    expect(result.valueHelpServices).not.toHaveProperty(KEY("zdemo_customer_vh"));
  });

  it("leaves a property without a value list when the mapping's set is not in the document", () => {
    const reference = REF("zdemo_status_vh", "status");
    const document = documents[reference]!.replace(
      'String="ZDEMO_STATUS_VH" />',
      'String="ZDEMO_STATUSES" />',
    );
    const status = order(mergeValueHelps(model, { ...documents, [reference]: document })).properties
      .Status!;
    expect(status.valueListReferenceProblem).toBe(
      `the entity set "ZDEMO_STATUSES" of its mapping is not in the value-help document ${reference}`,
    );
  });

  it("returns a model without references as it is", () => {
    const plain = { ...model, entityTypes: {}, complexTypes: {} };
    expect(mergeValueHelps(plain, documents)).toBe(plain);
  });
});
