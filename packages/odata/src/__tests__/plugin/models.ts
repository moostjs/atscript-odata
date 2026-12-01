import type { ServiceModel } from "../../edm/model";
import { entity, entitySet, nav, prop, service } from "../emit/builders";
import { showcase } from "../emit/showcase";

/** A small model: orders with items, and unrelated products. */
export function shop(extra: { withNote?: boolean } = {}): ServiceModel {
  return service({
    entityTypes: [
      entity("Order", ["Id"], [prop("Id"), ...(extra.withNote ? [prop("Note")] : [])], {
        navs: [
          nav("to_Items", "Item", {
            collection: true,
            dependent: "target",
            constraints: [["Id", "Order"]],
          }),
        ],
      }),
      entity("Item", ["Order", "Pos"], [prop("Order"), prop("Pos"), prop("Geo", "Geography")]),
      entity("Product", ["Id"], [prop("Id")]),
    ],
    sets: [
      entitySet("Orders", "Order"),
      entitySet("Items", "Item"),
      entitySet("Products", "Product"),
    ],
  });
}

/** The shop with annotations the parser left raw, the way a real document has them. */
export function annotatedShop(): ServiceModel {
  const model = shop();
  const raw = { "@com.sap.vocabularies.UI.v1.LineItem": [{ Value: { $Path: "Id" } }] };
  const order = model.entityTypes["NS.Order"];
  order.annotations = raw;
  order.properties.Id.annotations = { "@sap.content-version": "1" };
  order.properties.Id.label = 'it\'s \\ "here"';
  model.entitySets.Orders.annotations = raw;
  model.detachedAnnotations = { "Other.Type/Field": { valueLists: [], annotations: raw } };
  return model;
}

/**
 * Stands in for the metadata parser in the plugin tests: the "metadata" files hold a keyword
 * naming the model to return.
 */
export function modelFor(xml: string): ServiceModel {
  if (xml.includes("showcase")) return showcase();
  if (xml.includes("shop-annotated")) return annotatedShop();
  if (xml.includes("shop-with-note")) return shop({ withNote: true });
  if (xml.includes("shop")) return shop();
  throw new Error("not an EDMX document");
}
