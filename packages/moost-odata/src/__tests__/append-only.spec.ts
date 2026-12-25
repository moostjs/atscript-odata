import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { viewOf } from "../../../odata/src/__tests__/view-type";
import { HOST, json, serve, served, stopServers, tableController } from "./helpers";

afterEach(stopServers);

const PERSON = {
  UserName: "a",
  FirstName: "Anna",
  Gender: "Female",
  FavoriteFeature: "Feature1",
  Features: [],
};

/** The people, `@db.table.appendOnly`, at `/p` and through a writable view at `/v`. */
async function people() {
  const service = served("TripPinRESTierService.xml", `${HOST}/trippin`, ({ method }) =>
    json(PERSON, { status: method === "POST" ? 201 : 200 }),
  );
  const Person = service.types.Person as TAtscriptAnnotatedType;
  (Person.metadata as Map<string, unknown>).set("db.table.appendOnly", true);
  const view = service.space.getView(viewOf(Person, "PersonRow", { writable: true }));
  const server = await serve((app) =>
    app.registerControllers(
      tableController(service.table("Person"), "p"),
      tableController(view as never, "v"),
    ),
  );
  const send = (method: string, path: string, body?: unknown) =>
    server.send(path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { server, service, send };
}

describe("an @db.table.appendOnly table over OData", () => {
  it.each(["/p", "/v"])(
    "takes inserts only: anything else is a 400 INSERT_ONLY, before any call (%s)",
    async (at) => {
      const { server, service, send } = await people();
      const change = { UserName: "a", FirstName: "Bea" };
      for (const [method, path, body, reason] of [
        ["PATCH", at, change, "updated or replaced"],
        ["PATCH", at, [change], "updated or replaced"],
        ["PUT", at, PERSON, "updated or replaced"],
        ["DELETE", `${at}/a`, undefined, "deleted"],
      ] as const) {
        const message = `Table "People" is insert-only (@db.table.appendOnly): its rows are not ${reason}`;
        const answer = await send(method, path, body);
        expect([method, answer.status]).toEqual([method, 400]);
        expect(answer.body).toMatchObject({
          message,
          statusCode: 400,
          code: "INSERT_ONLY",
          errors: [{ path: "", message, code: "INSERT_ONLY" }],
        });
      }
      expect(service.net.calls).toEqual([]);

      expect((await send("POST", at, PERSON)).body).toEqual({ insertedId: "a" });
      const { crud } = (await server.get(`${at}/meta`)).body;
      expect(Object.keys(crud).toSorted()).toEqual(["insert", "one", "pages", "query"]);
    },
  );
});
