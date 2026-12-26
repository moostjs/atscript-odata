import { createODataSpace } from "@atscript/db-odata";
import {
  clearDbSpaces,
  provideDbSpace,
  ReadableController,
  TableController,
} from "@atscript/moost-db";
import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { afterAll, afterEach, describe, expect, it } from "vite-plus/test";

import { ODataReadableController, ODataTableController } from "../index";
import { generateService, removeCompiled } from "./compile";
import { serve, stopServers } from "./helpers";
import { shop, SHOP, SHOP_XML, type Version } from "./owner-service";

/**
 * An entity set the live service no longer has: the server starts, every endpoint over the set
 * answers 404, and the rest of the service is served.
 */

afterEach(stopServers);
afterEach(clearDbSpaces);
afterAll(removeCompiled);

/** The document without entity set `<type>s`; `whole`: without its type and what leads to it. */
function without(version: Version, type: "Customer" | "Order", whole: boolean): string {
  const drop = (xml: string, ...parts: RegExp[]) =>
    parts.reduce((text, part) => {
      expect(text, String(part)).toMatch(part);
      return text.replace(new RegExp(part, "g"), "");
    }, xml);
  const set = `${type}s`;
  let xml = drop(
    SHOP_XML[version],
    version === "v4" && type === "Order"
      ? new RegExp(`<EntitySet Name="${set}"[\\s\\S]*?</EntitySet>`)
      : new RegExp(`<EntitySet Name="${set}"[^>]*/>`),
  );
  xml =
    version === "v4"
      ? drop(xml, new RegExp(`<NavigationPropertyBinding [^>]*Target="${set}"/>`))
      : drop(
          xml,
          new RegExp(
            `<AssociationSet (?:(?!</AssociationSet>)[\\s\\S])*EntitySet="${set}"[\\s\\S]*?</AssociationSet>`,
          ),
        );
  if (type === "Order") {
    xml = drop(
      xml,
      version === "v4"
        ? /<Annotations [\s\S]*?<\/Annotations>/
        : /<FunctionImport[\s\S]*?<\/FunctionImport>/,
    );
  }
  if (!whole) return xml;
  xml = drop(xml, new RegExp(`<EntityType Name="${type}">[\\s\\S]*?</EntityType>`));
  if (version === "v2") {
    return drop(
      xml,
      new RegExp(
        `<Association (?:(?!</Association>)[\\s\\S])*Type="SHOP.${type}"[\\s\\S]*?</Association>`,
      ),
      new RegExp(
        `<NavigationProperty [^>]*Relationship="SHOP.${type === "Order" ? "OrderItems" : "OrderCustomer"}"[^>]*/>`,
      ),
    );
  }
  return drop(
    xml,
    new RegExp(`<NavigationProperty [^>]*Type="self.${type}"[^>]*>[\\s\\S]*?</NavigationProperty>`),
    ...(type === "Order" ? [/<Action [\s\S]*?<\/Action>/] : []),
  );
}

const APP = `import { Customer, Order } from './shop'
@meta.label 'Our customer'
export annotate Customer {
  @meta.label 'Called'
  Name
}
@db.view 'CustomerRows'
@db.space 'shop'
@db.view.for Customer
@db.view.writable
export interface CustomerRow extends Customer {}
export annotate Customer as CustomerForm {
  @meta.label 'In the form'
  Name
}
`;

const owner = (type: string) =>
  `@db.table.ownedBy 'Tenant'\nexport annotate ${type} {\n  @db.column.collate 'binary'\n  Tenant\n}\n`;

async function world(version: Version, live: string, sources: Record<string, string> = {}) {
  const generated = await generateService(
    SHOP_XML[version],
    { name: "shop", controllers: { writable: ["Orders"] } },
    { app: APP, ...sources },
  );
  const service = shop(version, { live });
  const space = createODataSpace({
    baseUrl: SHOP,
    fetch: service.net.fetch,
    model: generated.module.model,
    types: generated.types,
    copies: [generated.own.app!.CustomerForm as TAtscriptAnnotatedType],
    logger: { warn() {}, error() {}, info() {}, log() {}, debug() {} } as never,
  });
  provideDbSpace(space, "shop");
  return { ...service, ...generated, types: generated.types as Record<string, any>, space };
}

const NOT_FOUND = { statusCode: 404, code: "NOT_FOUND", message: "Not found", error: "Not Found" };

describe.each(["v4", "v2"] as const)("an entity set gone live, OData %s", (version) => {
  describe.each([
    ["its type is still there", false],
    ["its type is gone too", true],
  ])("%s", (_name, whole) => {
    it.each(["type", "table"])("answers 404 everywhere, bound by %s", async (by) => {
      const given = await world(version, without(version, "Customer", whole));
      const { types, space, own } = given;
      const bound = (type: any) => (by === "type" ? type : space.getTable(type));
      @TableController(bound(types.Customer), "customers")
      class Customers extends ODataTableController {}
      @ReadableController(own.app!.CustomerRow as any, "rows")
      class CustomerRows extends ODataReadableController {}
      @TableController(bound(types.Order), "orders")
      class Orders extends ODataTableController {}
      await space.connect();
      const app = await serve((moost) =>
        moost.registerControllers(Customers, CustomerRows, Orders),
      );

      for (const at of ["customers", "rows"]) {
        for (const path of ["query", "pages", "meta", "one/A", "query?$count"]) {
          expect((await app.get(`/${at}/${path}`)).body, `${at}/${path}`).toEqual(NOT_FOUND);
        }
      }
      for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
        const answer = await app.send(`/customers${method === "DELETE" ? "/A" : ""}`, {
          method,
          headers: { "content-type": "application/json" },
          ...(method === "DELETE" ? {} : { body: JSON.stringify({ Id: "A", Tenant: "acme" }) }),
        });
        expect(answer.body, method).toEqual(NOT_FOUND);
      }
      expect(given.sent).toEqual([]);

      // The orders are served, without what led to the customers.
      const orders = await app.get("/orders/query?$select=Id,CustomerId&$limit=1");
      expect(orders.body).toEqual([expect.objectContaining({ Id: "1", CustomerId: "A" })]);
      expect((await app.get("/orders/query?$with=Customer")).body).toMatchObject({
        statusCode: 400,
      });
      const written = await app.send("/orders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ Id: "9", Tenant: "acme", CustomerId: "nobody" }),
      });
      expect(written.status).toBe(201);
      expect(app.logs).toEqual([]);
    });

    it("answers 404 for a parent of living sets, its operations too, each with an owner", async () => {
      const rules = `import { Order, Item, Customer } from './shop'\n${["Order", "Item", "Customer"].map(owner).join("")}`;
      const given = await world(version, without(version, "Order", whole), { rules });
      const { types, space, controllers } = given;
      const owned = (type: any, path: string, Base: any): Function => {
        @TableController(type, path)
        class Owned extends Base {
          rowOwner() {
            return "acme";
          }
        }
        return Owned;
      };
      const all = [
        owned(types.Order, "orders", controllers.OrdersBase),
        owned(types.Item, "items", ODataTableController),
        owned(types.Customer, "customers", ODataTableController),
      ];
      await space.connect();
      const app = await serve((moost) => moost.registerControllers(...all));
      const post = (path: string, body: object) =>
        app.send(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });

      for (const path of ["query?$with=Items", "one/1", "meta"]) {
        expect((await app.get(`/orders/${path}`)).body, path).toEqual(NOT_FOUND);
      }
      const release = await post("/orders/actions/release", { ids: [{ Id: "1" }] });
      expect(release.body).toEqual(NOT_FOUND);
      expect((await post("/orders", { Id: "9", Items: [{ Id: "i9" }] })).body).toEqual(NOT_FOUND);
      expect(given.sent).toEqual([]);

      const items = await app.get("/items/query?$select=Id");
      expect(items.body.map((row: any) => row.Id)).toEqual(["i1", "i2"]);
      expect((await post("/items", { Id: "i9", OrderId: "nobody" })).status).toBe(201);
      expect(given.rows.Items!.at(-1)).toMatchObject({ Id: "i9", Tenant: "acme" });
      expect(app.logs).toEqual([]);
    });
  });
});
