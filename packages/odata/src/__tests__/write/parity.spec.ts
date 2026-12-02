import { describe, expect, it } from "vite-plus/test";

import type { ServiceModel } from "../../edm/model";
import type { ODataDialectName } from "../../protocol";
import { createODataService, type ODataService } from "../../service";
import { json, scriptedFetch, type ScriptedFetch } from "../transport/helpers";
import { invoices, taskService, tripPin } from "./helpers";

/**
 * The requests notsapodata's own tests expect for function and action calls
 * (`not-sap/packages/odata/src/codegen/__test__`: `actions-functions-e2e.spec.ts` with
 * `fixtures/task-service-v4`, `fixtures/post-functions-v2`; `trippin-e2e.spec.ts` with
 * `fixtures/trippin/function-*.json`), reproduced with the `sap` dialect.
 *
 * Every URL and method is reproduced exactly. Intended differences, each asserted below:
 *
 * 1. Results are decoded by the declared return type instead of handed on raw: the v4
 *    `@odata.context` is gone, and a v2 primitive result is the value itself, not
 *    `{ <FunctionName>: value }`.
 * 2. An `Edm.Decimal` result is a decimal string, as everywhere in this package.
 * 3. Required parameters are checked before the call; the prototype sent whatever it was given.
 * 4. A v4 unbound operation is addressed by its import name; the prototype used the name of the
 *    operation. The two are the same in every prototype fixture.
 * 5. Protocol headers the prototype did not send: the OData version headers and, for calls that
 *    are not `GET`, a CSRF token fetched first (switched off here to compare the calls alone).
 *    Nothing else is added: like the prototype, a call without a body declares no content type,
 *    on v2 and on v4.
 * 6. A v4 action sends its parameters as a JSON body, and a bound v4 operation is named by its
 *    qualified name. The prototype wrote the parameters inline in the URL with no body and the
 *    bare name; recorded SAP RAP traffic answers both with 404.
 * 7. A v2 function import called for an entity is called at the service root, the key as
 *    parameters, under both presets: where OData 2 defines function imports, and where SAP
 *    Gateway, UI5 and the prototype's production path call them. The prototype's test fixture
 *    wrote the entity in front.
 */
const HOST = "https://example.test/odata/path";
const TASK = "0f8fad5b-d9cb-469f-a165-70867728950e";

function sapService(
  model: ServiceModel,
  root: string,
  net: ScriptedFetch,
  dialect: ODataDialectName = "sap",
): ODataService {
  return createODataService({ model, baseUrl: root, fetch: net.fetch, csrf: false, dialect });
}

describe("parity with notsapodata: calls", () => {
  it("v4 unbound action: parameters as a JSON body (complete-task.json, difference 6)", async () => {
    const net = scriptedFetch(
      json({
        "@odata.context": "https://example.test/odata/task-service-v4/$metadata#Tasks/$entity",
        Id: TASK,
        Title: "Prepare Quarterly Budget",
        Status: "Completed",
        Owner: "ROOT",
      }),
    );
    const service = sapService(taskService(), `${HOST}/task-service-v4`, net);
    const result = await service.call("CompleteTask", { TaskId: TASK, Comment: "Done", Rating: 5 });
    expect(net.log()).toEqual([`POST ${HOST}/task-service-v4/CompleteTask`]);
    expect(JSON.parse(net.calls[0]!.body as string)).toEqual({
      TaskId: TASK,
      Comment: "Done",
      Rating: 5,
    });
    // Difference 1: decoded, no control information.
    expect(result).toEqual({
      value: { Id: TASK, Title: "Prepare Quarterly Budget", Status: "Completed", Owner: "ROOT" },
    });
  });

  it("v4 bound action: behind the entity, by its qualified name (reassign-task.json, difference 6)", async () => {
    const net = scriptedFetch(json({ Id: TASK, Status: "InProgress", Owner: "Sally" }));
    const service = sapService(taskService(), `${HOST}/task-service-v4`, net);
    const result = await service.call(
      "ReassignTask",
      { NewOwner: "Sally" },
      {
        bound: { entitySet: "Tasks", key: { Id: TASK } },
      },
    );
    expect(net.log()).toEqual([
      `POST ${HOST}/task-service-v4/Tasks(Id=${TASK})/TaskService.ReassignTask`,
    ]);
    expect(JSON.parse(net.calls[0]!.body as string)).toEqual({ NewOwner: "Sally" });
    expect(result.value).toMatchObject({ Owner: "Sally" });
  });

  it("v2 POST function import: parameters as query literals (create-invoice.json)", async () => {
    const net = scriptedFetch(
      json({ d: { InvoiceID: 9001, Customer: "ALFKI", Amount: 250.75, Status: "Created" } }),
    );
    const service = sapService(invoices(), `${HOST}/post-functions-v2`, net);
    const result = await service.call("CreateInvoice", { Customer: "ALFKI", Amount: 250.75 });
    expect(net.log()).toEqual([
      `POST ${HOST}/post-functions-v2/CreateInvoice?Customer='ALFKI'&Amount=250.75`,
    ]);
    expect(net.calls[0]!.body).toBeUndefined();
    // No content type, as in the prototype; the version headers are difference 5.
    expect(net.calls[0]!.rawHeaders).toEqual({
      Accept: "application/json",
      DataServiceVersion: "2.0",
      MaxDataServiceVersion: "2.0",
    });
    // Difference 2: the decimal is a string.
    expect(result).toEqual({
      value: { InvoiceID: 9001, Customer: "ALFKI", Amount: "250.75", Status: "Created" },
    });
  });

  it("v2 function import called for an entity: at the service root under both presets (close-invoice.json)", async () => {
    const reply = (): Response => json({ d: { CloseInvoice: true } });
    const net = scriptedFetch(reply(), reply());
    const invoice = { entitySet: "Invoices", key: { InvoiceID: 9001 } };
    const parameters = { InvoiceID: 9001, Reason: "Paid in full" };

    const service = sapService(invoices(), `${HOST}/post-functions-v2`, net);
    const result = await service.call("CloseInvoice", parameters, { bound: invoice });
    const standard = sapService(invoices(), `${HOST}/post-functions-v2`, net, "standard");
    await standard.call("CloseInvoice", parameters, { bound: invoice });

    // Difference 7: the prototype's fixture wrote `Invoices(InvoiceID=9001)/` in front.
    expect(net.log()).toEqual([
      `POST ${HOST}/post-functions-v2/CloseInvoice?InvoiceID=9001&Reason='Paid%20in%20full'`,
      `POST ${HOST}/post-functions-v2/CloseInvoice?InvoiceID=9001&Reason='Paid%20in%20full'`,
    ]);
    // Difference 1: the value itself, where the prototype answered `{ CloseInvoice: true }`.
    expect(result).toEqual({ value: true });
  });

  it("v4 functions: parameters inline, empty parentheses without any (function-*.json)", async () => {
    const ROOT = "https://services.odata.org/TripPinRESTierService";
    const net = scriptedFetch(
      json({ "@odata.context": `${ROOT}/$metadata#People/$entity`, UserName: "russellwhyte" }),
      json({ "@odata.context": `${ROOT}/$metadata#Airports/$entity`, IcaoCode: "KJFK" }),
    );
    const service = sapService(tripPin(), ROOT, net);
    expect(await service.call("GetPersonWithMostFriends")).toEqual({
      value: { UserName: "russellwhyte" },
    });
    expect(await service.call("GetNearestAirport", { lat: 33.63, lon: -84.42 })).toEqual({
      value: { IcaoCode: "KJFK" },
    });
    expect(net.log()).toEqual([
      `GET ${ROOT}/GetPersonWithMostFriends()`,
      `GET ${ROOT}/GetNearestAirport(lat=33.63,lon=-84.42)`,
    ]);
  });

  it("checks required parameters before the call (difference 3)", async () => {
    const net = scriptedFetch();
    const service = sapService(taskService(), `${HOST}/task-service-v4`, net);
    await expect(service.call("CompleteTask", { Comment: "Done" })).rejects.toMatchObject({
      name: "ODataWriteError",
      code: "MISSING_PARAMETER",
      path: "TaskId",
    });
    // A nullable parameter whose field control is `Mandatory` is required too.
    const model = structuredClone(taskService());
    model.operations
      .find((op) => op.localName === "CompleteTask")!
      .parameters.find((p) => p.name === "Comment")!.fieldControl = { static: "Mandatory" };
    const mandatory = sapService(model, `${HOST}/task-service-v4`, net);
    await expect(mandatory.call("CompleteTask", { TaskId: TASK, Rating: 5 })).rejects.toMatchObject(
      { name: "ODataWriteError", code: "MISSING_PARAMETER", path: "Comment" },
    );
    expect(net.calls).toEqual([]);
  });

  it("sends the protocol headers the prototype did not (difference 5)", async () => {
    const net = scriptedFetch(json({ Id: TASK }));
    const service = sapService(taskService(), `${HOST}/task-service-v4`, net);
    await service.call("CompleteTask", { TaskId: TASK, Rating: 5 });
    // The prototype sent `accept: application/json` and nothing else. The action's JSON body
    // (difference 6) is declared as such.
    expect(net.calls[0]!.rawHeaders).toEqual({
      Accept: "application/json;IEEE754Compatible=true",
      "Content-Type": "application/json;IEEE754Compatible=true",
      "OData-Version": "4.0",
      "OData-MaxVersion": "4.0",
    });
  });
});

describe("parity with notsapodata: updates", () => {
  it("replace is the prototype's update: PUT with the properties given", async () => {
    // `updateRecordByKey(key, change)` sent `PUT <key>` with `change` as the body, whatever it
    // held. Here that is `replace`; `update` is the partial update of the version (MERGE / PATCH).
    const net = scriptedFetch(
      new Response(null, { status: 204 }),
      new Response(null, { status: 204 }),
    );
    const service = sapService(invoices(), `${HOST}/post-functions-v2`, net);
    await service.replace("Invoices", { InvoiceID: 9001 }, { Status: "Closed" });
    await service.update("Invoices", { InvoiceID: 9001 }, { Status: "Closed" });
    expect(net.log()).toEqual([
      `PUT ${HOST}/post-functions-v2/Invoices(InvoiceID=9001)`,
      `MERGE ${HOST}/post-functions-v2/Invoices(InvoiceID=9001)`,
    ]);
    expect(net.calls.map((call) => JSON.parse(call.body as string))).toEqual([
      { Status: "Closed" },
      { Status: "Closed" },
    ]);
  });
});
