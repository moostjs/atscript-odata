import { readFileSync } from "node:fs";

import type { AtscriptDbTable } from "@atscript/db";
import { createODataSpace } from "@atscript/db-odata";
import { provideDbSpace } from "@atscript/moost-db";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { Controller, Inherit } from "moost";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { propsOf } from "../../../odata/src/__tests__/view-type";
import { generateService, removeCompiled } from "./compile";
import {
  fakeOData,
  HOST,
  json,
  readableController,
  serve,
  served,
  stopServers,
  text,
} from "./helpers";

afterEach(async () => {
  await stopServers();
  removeCompiled();
});

/** What a service can hold in a complex value of which a reader may see nothing. */
const ADDRESSES = [
  undefined,
  null,
  {},
  { Address: "Secret St. 1", City: { Name: "Boise", CountryRegion: "US", Region: "ID" } },
  { Address: null, City: null },
];
const person = (i: number, more: object = {}) => ({
  UserName: `p${i}`,
  ...(ADDRESSES[i] === undefined ? {} : { HomeAddress: structuredClone(ADDRESSES[i]) }),
  ...more,
});
const PEOPLE = ADDRESSES.map((_, i) => i);

/** Annotates members of a person's `HomeAddress`. */
function annotate(type: TAtscriptAnnotatedType, annotation: string, members: string[]) {
  const address = propsOf(propsOf(type).get("HomeAddress")!);
  for (const member of members) {
    (address.get(member)!.metadata as Map<string, unknown>).set(annotation, true);
  }
}

/** The people, with both members of `HomeAddress` annotated, or only `Address`. */
async function people(annotation: string, members = ["Address", "City"]) {
  const row = (i: number) =>
    person(i, { Friends: PEOPLE.map((j) => person(j)), BestFriend: person(i) });
  const service = served("TripPinRESTierService.xml", `${HOST}/trippin`, ({ path }) => {
    const key = /^People\(.*'p(\d)'\)/.exec(path);
    return json(
      key ? row(Number(key[1])) : { value: PEOPLE.map(row), "@odata.count": PEOPLE.length },
    );
  });
  annotate(service.types.Person!, annotation, members);
  const server = await serve((app) =>
    app.registerControllers(readableController(service.table("Person"), "p")),
  );
  return { server, table: service.table("Person") as AtscriptDbTable<any> };
}

describe("an optional complex value of which the caller may see nothing", () => {
  it.each(["db.writeOnly", "db.ignore"])(
    "is missing in every row, whatever the service holds: @%s",
    async (annotation) => {
      const { server } = await people(annotation);
      for (const query of [
        "",
        "$select=UserName,HomeAddress",
        "$select=-FirstName",
        "$with=Friends,BestFriend",
        "$with=Friends($select=UserName,HomeAddress),BestFriend($select=-FirstName)",
      ]) {
        const { body: rows } = await server.get(`/p/query?${query}`);
        const { body: page } = await server.get(`/p/pages?${query}`);
        const ones = [];
        for (const i of PEOPLE) ones.push((await server.get(`/p/one/p${i}?${query}`)).body);
        const expected = PEOPLE.map((i) => ({
          UserName: `p${i}`,
          ...(query.includes("$with")
            ? {
                Friends: PEOPLE.map((j) => ({ UserName: `p${j}` })),
                BestFriend: { UserName: `p${i}` },
              }
            : {}),
        }));
        expect([query, rows, page.data, ones]).toEqual([query, expected, expected, expected]);
      }
    },
  );

  it("is missing in the answer of an operation too", async () => {
    const file = "../../../odata/src/__tests__/fixtures/metadata/TripPinRESTierService.xml";
    const metadata = readFileSync(new URL(file, import.meta.url), "utf8");
    const { types, module, controllers } = await generateService(metadata, { name: "trippin" });
    annotate(types.Person as TAtscriptAnnotatedType, "db.writeOnly", ["Address", "City"]);
    let next = 0;
    const root = `${HOST}/trippin`;
    const net = fakeOData(root, ({ path }) =>
      path.startsWith("$metadata")
        ? text(metadata, { headers: { "content-type": "application/xml" } })
        : json(person(next++)),
    );
    const { model } = module;
    const space = createODataSpace({ baseUrl: root, fetch: net.fetch, model, types });
    provideDbSpace(space, "trippin");
    await space.connect();
    @Inherit()
    @Controller("ops")
    class Operations extends controllers.TrippinOperationsBase {}
    const server = await serve((app) => app.registerControllers(Operations));
    for (const i of PEOPLE) {
      const { body } = await server.send("/ops/GetPersonWithMostFriends", { method: "POST" });
      expect(body).toEqual({ value: { UserName: `p${i}` } });
    }
  });

  it("keeps what the caller may see", async () => {
    const { server } = await people("db.writeOnly", ["Address"]);
    const { body } = await server.get("/p/query");
    const City = { Name: "Boise", CountryRegion: "US", Region: "ID" };
    expect(body.map((row: any) => row.HomeAddress)).toEqual([
      undefined,
      undefined,
      undefined,
      { City },
      { City: null },
    ]);
  });

  it("is read whole by the server's own code when it is @db.writeOnly", async () => {
    const { table } = await people("db.writeOnly");
    const rows = await table.findMany({ controls: {} } as never);
    expect(rows.map((row: any) => row.HomeAddress)).toEqual(ADDRESSES);
  });
});
