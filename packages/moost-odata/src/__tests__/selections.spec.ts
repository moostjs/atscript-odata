import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  answered,
  editable,
  roastery,
  savesWhatItRead,
  SELECTIONS,
} from "../../../odata/src/__tests__/selections";
import {
  HOST,
  json,
  readableController,
  serve,
  served,
  stopServers,
  tableController,
} from "./helpers";

afterEach(stopServers);

describe("the row of a read holds what the browser client's does", () => {
  it.each(Object.entries(SELECTIONS))("%s", async (_name, { set, controls, row }) => {
    const service = served(roastery(), HOST, ({ path }) => {
      const answer = answered(path);
      return json(/^\w+\(/.test(path) ? answer : { value: [answer], "@odata.count": 1 });
    });
    const server = await serve((app) =>
      app.registerControllers(readableController(service.tableOf(set), "rows")),
    );
    const client = server.client("/rows");
    const query = { controls } as never;
    expect(await client.query(query)).toEqual([row]);
    expect((await client.pages(query, 1, 10)).data).toEqual([row]);
    expect(await client.one(row.ID as never, query)).toEqual(row);
  });
});

it("a row read with a $select is saved with a conflict check, a change without a version is not", async () => {
  const store = editable();
  const service = served(roastery(), HOST, (call) => store(call.path, call));
  const server = await serve((app) =>
    app.registerControllers(tableController(service.tableOf("Coffees"), "rows")),
  );
  await savesWhatItRead(server.client("/rows") as never);
});

it("a complex value is left out next to a member of it, a collection too", async () => {
  const City = { Name: "Boise" };
  const person = { UserName: "a", HomeAddress: { City }, AddressInfo: [{ City }] };
  const service = served("TripPinRESTierService.xml", HOST, () => json({ value: [person] }));
  const server = await serve((app) =>
    app.registerControllers(readableController(service.table("Person"), "p")),
  );
  for (const name of ["HomeAddress", "AddressInfo"]) {
    const { [name as "HomeAddress"]: _left, ...rest } = person;
    const { status, body } = await server.get(`/p/query?$select=-${name},-${name}.City`);
    expect([status, body]).toEqual([200, [rest]]);
  }
});
