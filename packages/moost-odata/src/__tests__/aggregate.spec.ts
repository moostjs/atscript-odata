import { Inherit } from "moost";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { ODataReadableController } from "../index";
import { HOST, json, readableController, serve, served, stopServers } from "./helpers";

afterEach(stopServers);

const RAP = `${HOST}/sap/opu/odata4/sap/z_demo_items_o4/srvd/sap/z_demo_items/0001`;

/** The RAP-shaped synthetic service behind an `ODataReadableController`, as an application declares it. */
async function lineItems(answer: unknown) {
  const service = served("apply-rap-v4-synthetic.xml", RAP, () => json(answer));
  const server = await serve((app) =>
    app.registerControllers(readableController(service.table("LineItemsType"), "sap/LineItems")),
  );
  return { ...service, server };
}

describe("aggregation through moost-db's /query", () => {
  it("answers a grouped URL query with one $apply request to the service", async () => {
    const { server, net } = await lineItems({
      value: [
        { CompanyCode: "1000", Currency: "EUR", total: "1500.25" },
        { CompanyCode: "1000", Currency: "USD", total: "-20.00" },
      ],
    });

    const answer = await server.get(
      "/sap/LineItems/query?CompanyCode=1000&$groupBy=CompanyCode,Currency" +
        "&$select=CompanyCode,Currency,sum(Amount):total&$sort=-total",
    );

    expect(answer.status).toBe(200);
    expect(answer.body).toEqual([
      { CompanyCode: "1000", Currency: "EUR", total: "1500.25" },
      { CompanyCode: "1000", Currency: "USD", total: "-20.00" },
    ]);
    expect(net.paths()).toEqual([
      "LineItems?$apply=filter(CompanyCode eq '1000')/groupby((CompanyCode,Currency)," +
        "aggregate(Amount with sum as total))&$orderby=total desc",
    ]);
  });

  it("serves db-client's aggregate() and advertises the functions in /meta", async () => {
    const { server, net } = await lineItems({ "@odata.count": 3, value: [] });
    const client = server.client("/sap/LineItems");

    const counted = await client.aggregate({
      controls: { $groupBy: ["Status"], $select: ["Status"], $count: true },
    } as never);

    expect(counted).toEqual([{ count: 3 }]);
    expect(net.paths()).toEqual(["LineItems?$apply=groupby((Status))&$top=0&$count=true"]);
    expect((await client.meta()).aggregateFns).toEqual(["sum", "avg", "min", "max"]);
  });

  it("answers a grouped read without $select with its group keys only", async () => {
    const { server, net } = await lineItems({
      value: [
        { CompanyCode: "1000", Currency: "EUR" },
        { CompanyCode: "2000", Currency: "USD" },
      ],
    });

    const answer = await server.get("/sap/LineItems/query?$groupBy=CompanyCode,Currency");
    const rows = await server
      .client("/sap/LineItems")
      .aggregate({ controls: { $groupBy: ["Currency"] } } as never);

    expect(answer.status).toBe(200);
    expect(answer.body).toEqual([
      { CompanyCode: "1000", Currency: "EUR" },
      { CompanyCode: "2000", Currency: "USD" },
    ]);
    expect(rows).toEqual([{ Currency: "EUR" }, { Currency: "USD" }]);
    expect(net.paths()).toEqual([
      "LineItems?$apply=groupby((CompanyCode,Currency))",
      "LineItems?$apply=groupby((Currency))",
    ]);
  });

  it("takes an empty $select for the group keys, and refuses one that excludes", async () => {
    const { server, net, space, types } = await lineItems({ value: [{ Currency: "EUR" }] });
    const controls = { $groupBy: ["Currency"], $select: [] };

    expect(await space.getTable(types.LineItemsType!).aggregate({ controls } as never)).toEqual([
      { Currency: "EUR" },
    ]);
    expect(net.paths()).toEqual(["LineItems?$apply=groupby((Currency))"]);

    const refused = await server.get("/sap/LineItems/query?$groupBy=Currency&$select=-Currency");
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: "INVALID_QUERY", errors: [{ path: "$select" }] });
    expect(net.paths()).toHaveLength(1);
  });

  it("answers a grouped read the engine cannot express with 400 NOT_SUPPORTED", async () => {
    const { server, net } = await lineItems({ value: [] });

    const answer = await server.get(
      "/sap/LineItems/query?$groupBy=Currency&$select=Currency,sum(Note):notes",
    );

    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject({ statusCode: 400, code: "NOT_SUPPORTED" });
    expect(answer.body.message).toMatch(/"Note" is not a number/);
    expect(answer.body.errors).toMatchObject([{ path: "Note" }]);
    expect(net.calls).toHaveLength(0);
  });

  it("filters the rows by the controller's scope before grouping them", async () => {
    const service = served("apply-rap-v4-synthetic.xml", RAP, () => json({ value: [] }));
    // (marked, so Moost hands the routes down to the declared controller)
    @Inherit()
    class Scoped extends ODataReadableController {
      protected override transformFilter(filter: any): any {
        return { ...filter, CompanyCode: "1000" };
      }
    }
    const server = await serve((app) =>
      app.registerControllers(
        readableController(service.table("LineItemsType"), "sap/LineItems", Scoped),
      ),
    );

    const answer = await server.get(
      "/sap/LineItems/query?Status=open&$groupBy=Currency&$select=Currency,sum(Amount):total",
    );

    expect(answer.status).toBe(200);
    expect(service.net.paths()).toEqual([
      "LineItems?$apply=filter((Status eq 'open' and CompanyCode eq '1000'))" +
        "/groupby((Currency),aggregate(Amount with sum as total))",
    ]);
  });
});
