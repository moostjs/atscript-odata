import { buildServiceTypes, createODataService } from "@atscript/odata";
import { describe, expect, it } from "vite-plus/test";

import { createODataSpace, ODataAdapter } from "../index";
import { HOST, ORDERS, scriptedFetch, stack, v4, valueHelpModel } from "./helpers";

const KEY = "../../../../srvd_f4/sap/zdemo_country_vh/0001";
const COUNTRY_ROOT = `${HOST}/sap/opu/odata4/sap/zdemo_vh_orders/srvd_f4/sap/zdemo_country_vh/0001;ps='srvd-zdemo_vh_orders-0001';va='com.sap.gateway.srvd.zdemo_vh_orders.v0001.et-zdemo_order.country'`;

describe("a table of a value-help service's entity set", () => {
  it("reads the set at the value-help service's root, with the space's credentials", async () => {
    const s = stack(
      valueHelpModel(),
      ORDERS,
      [v4([{ Country: "DE", CountryName: "Germany" }], { "@odata.count": 1 })],
      { space: { init: () => ({ headers: { authorization: "Bearer anna" } }) } },
    );
    const table = s.table("ZDEMO_COUNTRY_VHType");

    const result = await table.findManyWithCount({ filter: {}, controls: { $limit: 20 } });

    expect(result).toEqual({ data: [{ Country: "DE", CountryName: "Germany" }], count: 1 });
    expect(s.net.urls()).toEqual([`${COUNTRY_ROOT}/ZDEMO_COUNTRY_VH?$top=20&$count=true`]);
    expect(s.net.calls[0]!.headers.authorization).toBe("Bearer anna");
    const adapter = (table as unknown as { adapter: ODataAdapter }).adapter;
    expect(adapter.service).toBe(s.service.valueHelpService(KEY));
    expect(adapter.entitySet.name).toBe("ZDEMO_COUNTRY_VH");
  });

  it("refuses a type of a value-help service the service's model does not hold", () => {
    // The service created from the $metadata alone, not from the generated model module.
    const service = createODataService({
      model: valueHelpModel(false),
      baseUrl: ORDERS,
      fetch: scriptedFetch(ORDERS).fetch,
    });
    const { types } = buildServiceTypes(valueHelpModel(), { service: "orders" });
    const space = createODataSpace({ service });
    expect(() => space.getTable(types.ZDEMO_COUNTRY_VHType!)).toThrow(
      `The OData service has no value-help service "${KEY}" (table "ZDEMO_COUNTRY_VH")`,
    );
  });
});
