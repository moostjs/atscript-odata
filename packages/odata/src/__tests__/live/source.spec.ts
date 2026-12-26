import {
  isSameProp,
  serializeAnnotatedType,
  type TAtscriptAnnotatedType,
} from "@atscript/typescript/utils";
import { afterAll, describe, expect, it, vi } from "vite-plus/test";

import { createODataSource, metadataDigest, type ODataDrift } from "../../live";
import { removeTempDirs } from "../emit/compile";
import { compileProject, fixture, HOST, routedFetch, valueHelpFile } from "./helpers";

afterAll(removeTempDirs);

const XML = fixture("v4-features-synthetic.xml");
const ROOT = `${HOST}/svc`;

/** The app's own annotate blocks over the generated `svc.as`. */
const APP = `import { Order, Document, Address } from './svc'

@meta.label 'Sales order'
annotate Order {
    @meta.label 'Order number'
    @expect.pattern '^[0-9]+$'
    number

    @meta.label 'Created on'
    createdAt

    @annotate.reset 'expect.maxLength'
    sku

    @meta.label 'Ship-to city'
    shipTo.city

    @annotate.reset 'expect.pattern'
    @expect.pattern '^[0-9a-f-]+$'
    customer_id
}

annotate Document {
    @meta.label 'ID'
    id
}

annotate Address {
    @meta.label 'Street'
    street
}

export annotate Order as OrderForm {
    @meta.label 'Form number'
    number
}

export annotate Order as OrderView {}

export interface MyOrder extends Order {
    note?: string
}
`;

/** The live document: a longer `number`, a new property, one gone, a new label of `Order`. */
const LIVE = XML.replace(
  '<Property Name="number" Type="Edm.String" MaxLength="10"',
  '<Property Name="number" Type="Edm.String" MaxLength="20"',
)
  .replace(
    '<Property Name="statusText" Type="Edm.String" />',
    '<Property Name="note2" Type="Edm.String" MaxLength="40" />',
  )
  .replace(
    '<Annotation Term="Common.Label" String="Order" />',
    '<Annotation Term="Common.Label" String="Bestellung" />',
  );

/** Orders and the products their value help lists. */
const PRODUCTS = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"
    xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">
  <edmx:DataServices m:DataServiceVersion="2.0">
    <Schema Namespace="ZSRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
      <EntityType Name="Order">
        <Key><PropertyRef Name="OrderId"/></Key>
        <Property Name="OrderId" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="ProductId" Type="Edm.String" MaxLength="10"/>
        <Property Name="Note" Type="Edm.String" MaxLength="10"/>
      </EntityType>
      <EntityType Name="Product">
        <Key><PropertyRef Name="ProductId"/></Key>
        <Property Name="ProductId" Type="Edm.String" Nullable="false" MaxLength="10"/>
      </EntityType>
      <EntityContainer Name="ZSRV_Entities" m:IsDefaultEntityContainer="true">
        <EntitySet Name="OrderSet" EntityType="ZSRV.Order"/>
        <EntitySet Name="ProductSet" EntityType="ZSRV.Product"/>
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

/** A value help to `Product` on the class, and one on a copy (listed in `copies`). */
const PRODUCTS_APP = `import { Order, Product } from './svc'

annotate Order {
    @ui.valueHelp Product, 'ProductId'
    ProductId
}

export annotate Order as OrderForm {
    @ui.valueHelp Product, 'ProductId'
    Note
}
`;

const serialized = (types: Record<string, TAtscriptAnnotatedType>) =>
  Object.fromEntries(
    Object.entries(types).map(([name, type]) => [
      name,
      JSON.stringify(serializeAnnotatedType(type)),
    ]),
  );

const prop = (type: TAtscriptAnnotatedType, ...path: string[]) => {
  let node = type;
  for (const step of path)
    node = (node.type as { props: Map<string, TAtscriptAnnotatedType> }).props.get(step)!;
  return node;
};

const meta = (node: TAtscriptAnnotatedType, key: string) => node.metadata.get(key as never);

const hasProp = (node: TAtscriptAnnotatedType, name: string) =>
  node.type.kind === "object" && node.type.props.has(name);

const ORDER = {
  id: "6f9619ff-8b86-d011-b42d-00c04fc964ff",
  permissions: "Read",
  tags: [],
  customer_id: "6f9619ff-8b86-d011-b42d-00c04fc964ff",
  __etag: "W/1",
};

describe("metadataDigest", () => {
  it("is the same for a copy saved with other line ends, indentation or a byte order mark", () => {
    const digest = metadataDigest(XML);
    expect(digest).toMatch(/^[0-9a-f]{16}$/);
    expect(metadataDigest(XML.replace(/\n/g, "\r\n"))).toBe(digest);
    expect(metadataDigest(`﻿  ${XML.replace(/>\s*</g, ">\n\t\t<")}\n`)).toBe(digest);
  });

  it("differs for any other change", () => {
    expect(metadataDigest(LIVE)).not.toBe(metadataDigest(XML));
    expect(metadataDigest(XML.replace('String="Order"', 'String="order"'))).not.toBe(
      metadataDigest(XML),
    );
  });
});

describe("createODataSource over a generated module", () => {
  it("takes the fast path when the live documents are the saved ones, in the saved language", async () => {
    const project = await compileProject(XML, APP, { language: "EN" });
    const before = serialized(project.types);
    const net = routedFetch({ "/svc/$metadata": XML.replace(/\n/g, "\r\n") });
    const onDrift = vi.fn();
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: net.fetch,
      model: project.model,
      types: project.types,
      onDrift,
    });
    expect(source.name).toBe("s");
    expect(source.language).toBe("EN");

    const connection = await source.connect();
    expect(connection.fast).toBe(true);
    expect(connection.plan).toBeUndefined();
    expect(connection.types.Order).toBe(project.types.Order);
    expect(serialized(project.types)).toEqual(before);
    expect(connection.service.model).toBe(project.model);
    expect(onDrift).not.toHaveBeenCalled();
    // The metadata is read in the saved language, both ways.
    expect(net.calls).toHaveLength(1);
    expect(net.calls[0]!.url).toBe(`${ROOT}/$metadata?sap-language=EN`);
    expect(net.calls[0]!.headers["accept-language"]).toBe("EN");
    // Connected once: the same connection ever after, no other read.
    expect(await source.connect()).toBe(connection);
    expect(net.calls).toHaveLength(1);
  });

  it("rebuilds the generated classes in place from a live document, the app's annotations on them", async () => {
    const project = await compileProject(XML, APP);
    const { Order, Document, PostalAddress } = project.types;
    const early = Order!.validator();
    const drifts: ODataDrift[] = [];
    const net = routedFetch({ "/svc/$metadata": LIVE });
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: net.fetch,
      model: project.model,
      types: project.types,
      onDrift: (drift) => drifts.push(drift),
    });
    const connection = await source.connect();
    expect(connection.fast).toBe(false);
    // The same objects, now live.
    expect(connection.types.Order).toBe(Order);
    expect(
      connection.service.model.entityTypes["demo.shop.v1.Order"]!.properties.note2,
    ).toBeDefined();
    expect(meta(prop(Order!, "number"), "expect.maxLength")).toEqual({ length: 20 });
    expect(prop(Order!, "note2")).toBeDefined();
    expect(hasProp(Order!, "statusText")).toBe(false);

    // The app's annotations, written again.
    expect(meta(Order!, "meta.label")).toBe("Sales order");
    expect(meta(prop(Order!, "number"), "meta.label")).toBe("Order number");
    expect(meta(prop(Order!, "number"), "expect.pattern")).toEqual([{ pattern: "^[0-9]+$" }]);
    expect(meta(prop(Order!, "sku"), "expect.maxLength")).toBeUndefined();
    expect(meta(prop(Order!, "customer_id"), "expect.pattern")).toEqual([
      { pattern: "^[0-9a-f-]+$" },
    ]);
    // On the derived interface only; on the base where the app put it.
    expect(meta(prop(Order!, "createdAt"), "meta.label")).toBe("Created on");
    expect(meta(prop(Document!, "createdAt"), "meta.label")).toBeUndefined();
    expect(meta(prop(Document!, "id"), "meta.label")).toBe("ID");
    expect(meta(prop(Order!, "id"), "meta.label")).toBe("ID");
    // A path annotate reaches its path, not the type it goes through.
    expect(meta(prop(Order!, "shipTo", "city"), "meta.label")).toBe("Ship-to city");
    expect(meta(prop(PostalAddress!, "city"), "meta.label")).toBeUndefined();
    expect(meta(prop(PostalAddress!, "street"), "meta.label")).toBe("Street");

    // A validator made before the rebuild judges by the live document.
    expect(early.validate({ ...ORDER, number: "123456789012345" }, true)).toBe(true);
    expect(Order!.validator().validate({ ...ORDER, number: "1".repeat(21) }, true)).toBe(false);

    // The drift: structure only, the new label is no drift.
    expect(drifts).toHaveLength(1);
    expect(connection.drift).toEqual(drifts[0]);
    expect(drifts[0]).toEqual({
      entitySets: { added: [], removed: [] },
      writes: [],
      properties: { added: ["Order.note2"], removed: ["Order.statusText"] },
      changed: [
        "Order.number: expect.maxLength 10 → 20",
        "Order.status: ui.valueLabel statusText, text → none",
      ],
      dropped: [],
    });
  });

  it("reports a changed write lifecycle as any other annotation, and makes it live", async () => {
    const project = await compileProject(XML, APP);
    const { Order } = project.types;
    expect(meta(prop(Order!, "number"), "db.writable.create")).toBe(true);
    const live = XML.replace('<Annotation Term="Core.Immutable" Bool="true" />', "");
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": live }).fetch,
      model: project.model,
      types: project.types,
      onDrift: vi.fn(),
    });
    const connection = await source.connect();
    expect(connection.drift?.changed).toEqual(["Order.number: db.writable.create set → none"]);
    expect(meta(prop(Order!, "number"), "db.writable.create")).toBeUndefined();
  });

  it("gives the compiled classes back when the live document means the saved one", async () => {
    // The main test of the overlay: rebuilt from the saved document, with the app's changes
    // written again, every class serializes as compiled.
    const project = await compileProject(XML, APP);
    const before = serialized(project.types);
    const same = XML.replace(
      '<Annotation Term="Common.Label" String="Order" />',
      '<Annotation String="Order" Term="Common.Label" />',
    );
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": same }).fetch,
      model: project.model,
      types: project.types,
      onDrift: vi.fn(),
    });
    const connection = await source.connect();
    expect(connection.fast).toBe(false);
    expect(connection.drift?.dropped).toEqual([]);
    expect(serialized(project.types)).toEqual(before);
  });

  it("makes listed `annotate … as` copies copies of the live declaration again", async () => {
    const project = await compileProject(XML, APP);
    const { OrderForm, OrderView, MyOrder } = project.app;
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": LIVE }).fetch,
      model: project.model,
      types: project.types,
      copies: [OrderForm!],
      onDrift: vi.fn(),
    });
    await source.connect();
    expect(prop(OrderForm!, "note2")).toBeDefined();
    expect(meta(prop(OrderForm!, "number"), "expect.maxLength")).toEqual({ length: 20 });
    expect(meta(prop(OrderForm!, "number"), "meta.label")).toBe("Form number");
    expect(meta(prop(project.types.Order!, "number"), "meta.label")).toBe("Order number");
    expect(meta(OrderForm!, "meta.label")).toBe("Sales order");
    // A copy that annotates no property shares the def: it follows by itself.
    expect(OrderView!.type).toBe(project.types.Order!.type);
    // `extends` took the properties at import: it keeps the saved structure (a limitation).
    expect(hasProp(MyOrder!, "note2")).toBe(false);
  });

  it("drops a copy's entry that refers to a declaration gone live, as the class's own, and says so", async () => {
    const live = PRODUCTS.replace(/<EntityType Name="Product">[\s\S]*?<\/EntityType>/, "").replace(
      /<EntitySet Name="ProductSet"[^>]*\/>/,
      "",
    );
    const connect = async (onDrift?: (drift: ODataDrift, message: string) => void) => {
      const project = await compileProject(PRODUCTS, PRODUCTS_APP);
      expect(project.diagnostics).toEqual([]);
      const { OrderForm } = project.app;
      const connection = await createODataSource({
        baseUrl: ROOT,
        fetch: routedFetch({ "/svc/$metadata": live }).fetch,
        model: project.model,
        types: project.types,
        copies: [OrderForm!],
        ...(onDrift ? { onDrift, verdicts: true } : {}),
      }).connect();
      expect(meta(prop(connection.types.Order!, "ProductId"), "ui.valueHelp")).toBeUndefined();
      expect(meta(prop(OrderForm!, "Note"), "ui.valueHelp")).toBeUndefined();
      return connection;
    };

    // The server: dropped, and reported with the class's entry.
    const onDrift = vi.fn();
    const server = await connect(onDrift);
    expect(server.drift?.dropped).toEqual([
      "Order.ProductId (ui.valueHelp)",
      "OrderForm.Note (ui.valueHelp)",
    ]);
    expect(onDrift.mock.calls[0]![1]).toContain("OrderForm.Note (ui.valueHelp)");
    // The browser (no drift report): dropped all the same.
    expect(await connect()).not.toHaveProperty("drift");
  });

  it("refuses as a copy what is no `annotate … as` copy of the module", async () => {
    const project = await compileProject(XML, APP);
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": LIVE }).fetch,
      model: project.model,
      types: project.types,
      copies: [project.app.MyOrder!],
    });
    await expect(source.connect()).rejects.toThrow(
      /"MyOrder" in `copies` is no `annotate … as` copy/,
    );
  });

  it("drops an annotation whose property is gone, and says so", async () => {
    const project = await compileProject(
      XML,
      "import { Order } from './svc'\nannotate Order {\n    @meta.label 'Text'\n    statusText\n}\n",
    );
    const onDrift = vi.fn();
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": LIVE }).fetch,
      model: project.model,
      types: project.types,
      onDrift,
    });
    const connection = await source.connect();
    expect(connection.drift?.dropped).toEqual(["Order.statusText (meta.label)"]);
    expect(onDrift.mock.calls[0]![1]).toContain("1 annotate change(s) not carried over");
  });

  it("lists entity sets gone; the live model lacks them", async () => {
    const project = await compileProject(XML);
    const live = XML.replace(/<EntitySet Name="Customers"[\s\S]*?<\/EntitySet>/, "");
    const onDrift = vi.fn();
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": live }).fetch,
      model: project.model,
      types: project.types,
      onDrift,
    });
    const connection = await source.connect();
    expect(connection.drift?.entitySets.removed).toEqual(["Customers"]);
    expect(connection.service.model.entitySets.Customers).toBeUndefined();
    expect(connection.types.Customer?.metadata.get("db.table" as never)).toBeUndefined();
    expect(onDrift.mock.calls[0]![1]).toMatch(/entity set\(s\) gone: Customers/);
  });

  it.each([
    ["its type is still there", (xml: string) => xml],
    [
      "its type is gone too",
      (xml: string) => xml.replace(/<EntityType Name="Product">[\s\S]*?<\/EntityType>/, ""),
    ],
    [
      "another set of its type is new",
      (xml: string) =>
        xml.replace("<EntitySet ", '<EntitySet Name="Goods" EntityType="ZSRV.Product"/>$&'),
    ],
  ])("keeps the class of an entity set gone live as compiled: %s", async (_name, change) => {
    const app = `${PRODUCTS_APP}
@meta.label 'Our product'
annotate Product {
    @meta.label 'Its number'
    ProductId
}

export annotate Product as ProductForm {
    @meta.label 'In the form'
    ProductId
}

@db.view.for Product
export interface ProductRow extends Product {}
`;
    const project = await compileProject(PRODUCTS, app);
    expect(project.diagnostics).toEqual([]);
    const { Product } = project.types;
    const { ProductForm, ProductRow } = project.app;
    const kept = { Product: Product!, ProductForm: ProductForm!, ProductRow: ProductRow! };
    const before = serialized(kept);
    const live = change(PRODUCTS.replace(/<EntitySet Name="ProductSet"[^>]*\/>/, ""));
    const connection = await createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": live }).fetch,
      model: project.model,
      types: project.types,
      copies: [ProductForm!],
      onDrift: vi.fn(),
    }).connect();
    connection.rebase!(ProductRow!);

    expect(serialized(kept)).toEqual(before);
    expect(meta(Product!, "db.table")).toBe("ProductSet");
    // What lives is told apart from it, and refers to it no longer.
    expect(Object.values(connection.types)).not.toContain(Product);
    expect(meta(prop(project.types.Order!, "ProductId"), "ui.valueHelp")).toBeUndefined();
    expect(connection.drift).toMatchObject({
      entitySets: { removed: ["ProductSet"] },
      properties: { added: [], removed: [] },
      changed: [],
      dropped: ["Order.ProductId (ui.valueHelp)"],
    });
  });

  it("lists an entity set of the plugin's `entitySets` gone live, and connects without it", async () => {
    const live = XML.replace(/<EntitySet Name="Customers"[\s\S]*?<\/EntitySet>/, "");
    for (const entitySets of [["Orders", "Customers"], ["Customers"]]) {
      const project = await compileProject(XML, "", { entitySets });
      const source = createODataSource({
        baseUrl: ROOT,
        fetch: routedFetch({ "/svc/$metadata": live }).fetch,
        model: project.model,
        types: project.types,
        onDrift: vi.fn(),
      });
      const connection = await source.connect();
      expect(connection.drift?.entitySets.removed).toContain("Customers");
      // Nothing outside the selection comes in, also when no set of it is left.
      expect(connection.drift?.entitySets.added).toEqual([]);
      expect("Orders" in connection.service.model.entitySets).toBe(true);
    }
  });

  it("connects to a changed service when `entitySets` names the draft machinery's set", async () => {
    const xml = fixture("drafts-rap-v4-synthetic.xml");
    const project = await compileProject(xml, "", {
      entitySets: ["Projects", "I_DraftAdministrativeData"],
    });
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": xml.replace(/MaxLength="\d+"/, 'MaxLength="77"') })
        .fetch,
      model: project.model,
      types: project.types,
      onDrift: vi.fn(),
    });
    const connection = await source.connect();
    expect(connection.fast).toBe(false);
    expect(connection.drift?.entitySets).toEqual({ added: [], removed: [] });
  });

  it("knows the generated declarations of a set selected of several of its type", async () => {
    const xml = PRODUCTS.replace(
      '<EntitySet Name="OrderSet" EntityType="ZSRV.Order"/>',
      '$&<EntitySet Name="OpenOrders" EntityType="ZSRV.Order"/>',
    );
    const project = await compileProject(
      xml,
      "import { OpenOrders } from './svc'\n\n@meta.label 'My open orders'\nannotate OpenOrders {}\n",
      { entitySets: ["OpenOrders"] },
    );
    const { OpenOrders } = project.types;
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({
        "/svc/$metadata": xml.replace(
          'Name="Note" Type="Edm.String" MaxLength="10"',
          'Name="Note" Type="Edm.String" MaxLength="20"',
        ),
      }).fetch,
      model: project.model,
      types: project.types,
      onDrift: vi.fn(),
    });
    const { drift, types } = await source.connect();
    expect(types.OpenOrders).toBe(OpenOrders);
    expect(meta(OpenOrders!, "meta.label")).toBe("My open orders");
    expect(drift).toEqual({
      entitySets: { added: [], removed: [] },
      writes: [],
      properties: { added: [], removed: [] },
      changed: ["Order.Note: expect.maxLength 10 → 20"],
      dropped: [],
    });
  });

  it("lists entity sets that allow fewer writes", async () => {
    const xml = fixture("gateway-v2-synthetic.xml");
    const project = await compileProject(xml);
    const live = xml.replace(
      '<EntitySet Name="OrderSet" EntityType="ZDEMO_ORDERS_SRV.Order"',
      '<EntitySet Name="OrderSet" EntityType="ZDEMO_ORDERS_SRV.Order" sap:updatable="false"',
    );
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": live }).fetch,
      model: project.model,
      types: project.types,
      onDrift: vi.fn(),
    });
    expect((await source.connect()).drift?.writes).toEqual(["OrderSet: update"]);
  });

  it("binds a generated module to one live version per process", async () => {
    const project = await compileProject(XML, APP);
    const first = createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": LIVE }).fetch,
      model: project.model,
      types: project.types,
      onDrift: vi.fn(),
    });
    const connection = await first.connect();
    // The same documents: the same live state, nothing rebuilt again.
    const onDrift = vi.fn();
    const again = createODataSource({
      baseUrl: `${HOST}/other`,
      fetch: routedFetch({ "/other/$metadata": LIVE }).fetch,
      model: project.model,
      types: project.types,
      onDrift,
    });
    const second = await again.connect();
    expect(second.types).toBe(connection.types);
    expect(second.service).not.toBe(connection.service);
    expect(onDrift).toHaveBeenCalledTimes(1);
    // Other documents: refused.
    const other = createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": XML }).fetch,
      model: project.model,
      types: project.types,
    });
    await expect(other.connect()).rejects.toThrow(/already connected to other metadata/);
  });

  it("shares one read between callers and reads again after a failure", async () => {
    const project = await compileProject(XML);
    let answer: string | number = 503;
    const calls: string[] = [];
    const fetch = async (url: string) => {
      calls.push(url);
      return typeof answer === "number"
        ? new Response("down", { status: answer })
        : new Response(answer, { headers: { "content-type": "application/xml" } });
    };
    const source = createODataSource({
      baseUrl: ROOT,
      fetch,
      model: project.model,
      types: project.types,
    });
    const [a, b] = await Promise.allSettled([source.connect(), source.connect()]);
    expect(a.status).toBe("rejected");
    expect(b.status).toBe("rejected");
    expect(calls).toHaveLength(1);
    expect(source.connection).toBeUndefined();
    answer = XML;
    expect((await source.connect()).fast).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it("ends the waiting of a caller whose signal aborts, not the read the others share", async () => {
    const project = await compileProject(XML);
    let answer: ((response: Response) => void) | undefined;
    let calls = 0;
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: (_url, init) => {
        calls++;
        return new Promise((resolve, reject) => {
          answer = resolve;
          init.signal?.addEventListener("abort", () => reject(init.signal!.reason));
        });
      },
      model: project.model,
      types: project.types,
    });
    const controller = new AbortController();
    const aborted = source.connect({ signal: controller.signal });
    const other = source.connect();
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ name: "ODataError", kind: "aborted" });
    // A call made with a signal that has aborted reads nothing.
    await expect(source.connect({ signal: controller.signal })).rejects.toMatchObject({
      kind: "aborted",
    });
    answer!(new Response(XML, { headers: { "content-type": "application/xml" } }));
    expect((await other).fast).toBe(true);
    expect(calls).toBe(1);
  });

  it("cancels a read all callers gave up, and reads anew on the next call", async () => {
    const project = await compileProject(XML);
    const signals: AbortSignal[] = [];
    let hangs = true;
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: (_url, init) => {
        signals.push(init.signal!);
        // A connection that hangs, and does not even hear that the read is cancelled.
        if (hangs) return new Promise(() => undefined);
        return Promise.resolve(
          new Response(XML, { headers: { "content-type": "application/xml" } }),
        );
      },
      model: project.model,
      types: project.types,
    });
    const [first, second] = [new AbortController(), new AbortController()];
    const one = source.connect({ signal: first.signal });
    const two = source.connect({ signal: second.signal });
    first.abort();
    await expect(one).rejects.toMatchObject({ kind: "aborted" });
    expect(signals.map((signal) => signal.aborted)).toEqual([false]);
    second.abort();
    await expect(two).rejects.toMatchObject({ kind: "aborted" });
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);
    hangs = false;
    expect((await source.connect({ signal: AbortSignal.timeout(5000) })).fast).toBe(true);
    expect(signals).toHaveLength(2);
  });

  it("refuses types without the model module's build record", async () => {
    const project = await compileProject(XML);
    const { build: _build, ...model } = project.model;
    expect(() => createODataSource({ baseUrl: ROOT, model, types: project.types })).toThrow(
      /model.build/,
    );
    expect(() => createODataSource({ baseUrl: ROOT })).toThrow(/name the service/);
  });
});

/** An app's own view of the generated Order: its fields, a host-computed one, a label of its own. */
const VIEW_APP = `import { Order } from './svc'

@db.view 'OrderRows'
@db.view.for Order
@db.view.writable
export interface OrderRow extends Order {
    @meta.label 'Lines'
    @db.compute.host 'id'
    lineCount?: number
}

annotate OrderRow {
    @meta.label 'Row number'
    number
}

annotate Order {
    @meta.label 'Order number'
    number
}
`;

const keys = (type: TAtscriptAnnotatedType) =>
  type.type.kind === "object" ? [...type.type.props.keys()] : [];

const propsOf = (type: TAtscriptAnnotatedType) =>
  (type.type as { props: Map<string, TAtscriptAnnotatedType> }).props;

/** Whether every property of `entry` is the same field in `view`. */
const inherits = (view: TAtscriptAnnotatedType, entry: TAtscriptAnnotatedType) =>
  entry.type.kind === "object" &&
  [...entry.type.props].every(([name, node]) => isSameProp(node, prop(view, name)));

describe("an owned view of a generated declaration (ODataConnection.rebase)", () => {
  const connect = async (xml: string) => {
    const project = await compileProject(XML, VIEW_APP);
    expect(project.diagnostics.filter((d) => d.startsWith("E:"))).toEqual([]);
    const { Order } = project.types;
    const { OrderRow } = project.app;
    const compiled = new Map(propsOf(OrderRow!));
    const connection = await createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": xml }).fetch,
      model: project.model,
      types: project.types,
    }).connect();
    return { connection, Order: Order!, OrderRow: OrderRow!, compiled };
  };

  it("follows the live entry on the slow path: its properties, the view's own last, the block's label kept", async () => {
    const { connection, Order, OrderRow } = await connect(LIVE);
    expect(connection.fast).toBe(false);
    // Before the rebase the view holds the saved properties, no longer the entry's fields.
    expect(hasProp(OrderRow, "note2")).toBe(false);
    expect(inherits(OrderRow, Order)).toBe(false);
    connection.rebase!(OrderRow);
    // Every inherited property is the entry's field again (what writable views judge by).
    expect(inherits(OrderRow, Order)).toBe(true);
    expect(keys(OrderRow)).toEqual([...keys(Order), "lineCount"]);
    // A property only the live service has comes, one it dropped goes.
    expect(prop(OrderRow, "note2")).toBe(prop(Order, "note2"));
    expect(hasProp(OrderRow, "statusText")).toBe(false);
    expect(meta(prop(OrderRow, "number"), "expect.maxLength")).toEqual({ length: 20 });
    // The view's own annotate block, written again on the live field; the entry keeps its own.
    expect(meta(prop(OrderRow, "number"), "meta.label")).toBe("Row number");
    expect(meta(prop(Order, "number"), "meta.label")).toBe("Order number");
    expect(meta(prop(OrderRow, "lineCount"), "db.compute.host")).toEqual(["id"]);
    expect(meta(prop(OrderRow, "lineCount"), "meta.label")).toBe("Lines");
    // Validators judge by the live entry.
    expect(OrderRow.validator().validate({ ...ORDER, number: "1".repeat(15) }, true)).toBe(true);
    // Once per view.
    const after = new Map(propsOf(OrderRow));
    connection.rebase!(OrderRow);
    expect(new Map(propsOf(OrderRow))).toEqual(after);
  });

  it("leaves the view as compiled on the fast path, where its block's label is the same", async () => {
    const { connection, Order, OrderRow, compiled } = await connect(XML);
    expect(connection.fast).toBe(true);
    connection.rebase!(OrderRow);
    const props = propsOf(OrderRow);
    expect([...props]).toEqual([...compiled]);
    for (const [name, node] of compiled) expect(props.get(name)).toBe(node);
    expect(inherits(OrderRow, Order)).toBe(true);
    expect(meta(prop(OrderRow, "number"), "meta.label")).toBe("Row number");
    expect(meta(prop(Order, "number"), "meta.label")).toBe("Order number");
  });

  it("makes an `annotate … as` copy of the view follow it: a copy of the live view, its own labels kept", async () => {
    const project = await compileProject(
      XML,
      `${VIEW_APP}
export annotate OrderRow as OrderRowForm {
    @meta.label 'Form number'
    number
}

export annotate OrderRow as OrderRowCard {
    @meta.label 'Line count'
    lineCount
}

export annotate OrderRow as OrderRowPlain {}
`,
    );
    expect(project.diagnostics.filter((d) => d.startsWith("E:"))).toEqual([]);
    const { OrderRow, OrderRowForm, OrderRowCard, OrderRowPlain } = project.app;
    const connection = await createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": LIVE }).fetch,
      model: project.model,
      types: project.types,
    }).connect();
    expect(connection.fast).toBe(false);

    // A host's own path of a copy (a Moost route bound to it) stays; no overlay carries it.
    (OrderRowCard!.metadata as Map<string, unknown>).set("db.http.path", "/api/cards");
    // The copy first: its view is rebased with it.
    connection.rebase!(OrderRowForm!);
    expect(keys(OrderRow!)).toContain("note2");
    for (const copy of [OrderRowForm!, OrderRowCard!, OrderRowPlain!]) {
      connection.rebase!(copy);
      expect(keys(copy)).toEqual(keys(OrderRow!));
      expect(prop(copy, "note2")).toBe(prop(OrderRow!, "note2"));
    }
    // A copy's labelled field follows the live field too; the view keeps its own label.
    expect(meta(prop(OrderRowForm!, "number"), "expect.maxLength")).toEqual({ length: 20 });
    expect(meta(prop(OrderRowForm!, "number"), "meta.label")).toBe("Form number");
    expect(meta(prop(OrderRow!, "number"), "meta.label")).toBe("Row number");
    expect(meta(prop(OrderRowCard!, "lineCount"), "meta.label")).toBe("Line count");
    expect(meta(prop(OrderRowCard!, "lineCount"), "db.compute.host")).toEqual(["id"]);
    expect(meta(prop(OrderRowCard!, "number"), "meta.label")).toBe("Row number");
    expect(meta(prop(OrderRow!, "lineCount"), "meta.label")).toBe("Lines");
    expect(meta(OrderRowCard!, "db.http.path")).toBe("/api/cards");
    expect(OrderRowForm!.validator().validate({ ...ORDER, number: "1".repeat(15) }, true)).toBe(
      true,
    );
  });

  it("keeps the lists its block and its copy write over inherited ones, as compiled", async () => {
    // A list replaces the inherited one; one declared with `append` is added to it.
    const project = await compileProject(
      XML,
      `import { Order } from './svc'

annotate Order {
    @ui.form.attr 'a', '1'
    @ui.table.classes 'order'
    @expect.pattern '^[0-9]*$'
    number
}

@db.view 'OrderRows'
@db.view.for Order
export interface OrderRow extends Order {}

annotate OrderRow {
    @ui.form.attr 'a', '1'
    @ui.form.attr 'b', '2'
    @ui.table.classes 'row'
    @expect.pattern '^1'
    number
}

export annotate OrderRow as OrderRowForm {
    @ui.form.attr 'c', '3'
    @ui.form.attr 'a', '1'
    number
}
`,
    );
    expect(project.diagnostics.filter((d) => d.startsWith("E:"))).toEqual([]);
    const { OrderRow, OrderRowForm } = project.app;
    const names = (type: TAtscriptAnnotatedType) => {
      const list = (key: string) => meta(prop(type, "number"), key) as Record<string, string>[];
      return {
        attr: list("ui.form.attr").map((attr) => attr.name),
        classes: list("ui.table.classes"),
        pattern: list("expect.pattern").map((rule) => rule.pattern),
      };
    };
    const added = { classes: ["order", "row"], pattern: ["^[0-9]*$", "^1"] };
    const compiled = [
      { attr: ["a", "b"], ...added },
      { attr: ["c", "a"], ...added },
    ];
    expect([names(OrderRow!), names(OrderRowForm!)]).toEqual(compiled);

    const connection = await createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": LIVE }).fetch,
      model: project.model,
      types: project.types,
    }).connect();
    expect(connection.fast).toBe(false);
    connection.rebase!(OrderRow!);
    connection.rebase!(OrderRowForm!);
    expect(hasProp(OrderRowForm!, "note2")).toBe(true);
    expect([names(OrderRow!), names(OrderRowForm!)]).toEqual(compiled);
  });

  it("leaves a type that is no view of a generated declaration as it is", async () => {
    const { connection, Order } = await connect(LIVE);
    const before = keys(Order);
    connection.rebase!(Order);
    expect(keys(Order)).toEqual(before);
  });
});

const references = (model: { build?: { valueHelps: Record<string, string | null> } }) =>
  Object.keys(model.build!.valueHelps);
const doc = (property: string) =>
  `va='com.sap.gateway.srvd.zdemo_vh_orders.v0001.et-zdemo_order.${property}'/$metadata`;

describe("createODataSource with value-help documents", () => {
  const ORDERS = valueHelpFile("orders.xml");
  const RAP = `${HOST}/sap/opu/odata4/sap/zdemo/srvd/sap/zdemo_vh_orders/0001`;
  const files = {
    "customerid.xml": valueHelpFile("customerid.xml"),
    "country.xml": valueHelpFile("country.xml"),
  };

  async function project() {
    const parsedRefs = (await import("../../edm/parse")).parseMetadata(ORDERS);
    const { valueHelpReferences } = await import("../../edm/value-help");
    const refs = valueHelpReferences(parsedRefs);
    const valueHelps = Object.fromEntries(
      refs.flatMap((ref) => {
        const property = /\.(\w+)'\/\$metadata$/.exec(ref)![1]!;
        return files[`${property}.xml` as keyof typeof files] ? [[ref, `${property}.xml`]] : [];
      }),
    );
    return compileProject(ORDERS, "", { valueHelps }, files);
  }

  it("records a digest per reference, null for those not saved", async () => {
    const { model } = await project();
    const recorded = Object.entries(model.build!.valueHelps);
    expect(
      recorded
        .filter(([, digest]) => digest !== null)
        .map(([ref]) => /\.(\w+)'\/\$metadata$/.exec(ref)![1]),
    ).toEqual(["customerid", "country"]);
    expect(recorded.some(([, digest]) => digest === null)).toBe(true);
  });

  it("is on the fast path while the documents read as saved, and the unsaved ones still fail", async () => {
    const { model, types } = await project();
    const net = routedFetch({
      "/0001/$metadata": ORDERS,
      [doc("customerid")]: files["customerid.xml"],
      [doc("country")]: files["country.xml"],
    });
    const source = createODataSource({ baseUrl: RAP, fetch: net.fetch, model, types });
    const connection = await source.connect();
    expect(connection.fast).toBe(true);
    expect(net.calls).toHaveLength(1 + references(model).length);
  });

  it("takes the slow path for a changed document or one that reads now", async () => {
    for (const routes of [
      { [doc("country")]: files["country.xml"].replace("Country", "Land") },
      { [doc("plant")]: valueHelpFile("plant.xml") },
    ]) {
      const { model, types } = await project();
      const net = routedFetch({
        "/0001/$metadata": ORDERS,
        [doc("customerid")]: files["customerid.xml"],
        [doc("country")]: files["country.xml"],
        ...routes,
      });
      const connection = await createODataSource({
        baseUrl: RAP,
        fetch: net.fetch,
        model,
        types,
        onDrift: vi.fn(),
      }).connect();
      expect(connection.fast).toBe(false);
    }
  });
});

describe("a value-help document that fails at connect", () => {
  const ORDERS = valueHelpFile("orders.xml");
  const RAP = `${HOST}/sap/opu/odata4/sap/zdemo/srvd/sap/zdemo_vh_orders/0001`;
  const COUNTRY = valueHelpFile("country.xml");

  /**
   * Connects over the module built with the country document only; the first `failures` reads of
   * it answer `status` (0: no answer), any other document is a 404 as at build time.
   */
  async function connect(status: number, failures: number, live = ORDERS) {
    const { parseMetadata } = await import("../../edm/parse");
    const { valueHelpReferences } = await import("../../edm/value-help");
    const country = valueHelpReferences(parseMetadata(ORDERS)).find((ref) =>
      ref.endsWith(doc("country")),
    )!;
    const { model, types } = await compileProject(
      ORDERS,
      "",
      { valueHelps: { [country]: "country.xml" } },
      { "country.xml": COUNTRY },
    );
    let reads = 0;
    const others = routedFetch({ "/0001/$metadata": live });
    const onDrift = vi.fn<(drift: ODataDrift, message: string) => void>();
    const connection = await createODataSource({
      baseUrl: RAP,
      fetch: async (url, init) => {
        if (!decodeURIComponent(url).includes(doc("country"))) return others.fetch(url, init);
        if (++reads > failures) return new Response(COUNTRY);
        if (status === 0) throw new TypeError("fetch failed");
        return new Response("busy", { status });
      },
      model,
      types,
      onDrift,
    }).connect();
    const picker = Object.values(connection.types).some((type) =>
      keys(type).some((name) => meta(prop(type, name), "ui.valueHelp")),
    );
    return { connection, picker, reads, onDrift, country };
  }

  it("is read once more after a passing failure", async () => {
    for (const status of [0, 408, 429, 503]) {
      const { connection, picker, reads, onDrift } = await connect(status, 1);
      expect({ reads, picker, fast: connection.fast }).toEqual({
        reads: 2,
        picker: true,
        fast: true,
      });
      expect(onDrift).not.toHaveBeenCalled();
      expect(connection).not.toHaveProperty("drift");
    }
  });

  it("counts as unchanged when it fails again: the fast path and the pickers stay, the report says why", async () => {
    const { connection, picker, reads, onDrift, country } = await connect(503, 2);
    expect({ reads, picker, fast: connection.fast }).toEqual({
      reads: 2,
      picker: true,
      fast: true,
    });
    expect(connection.drift?.entitySets.removed).toEqual([]);
    expect(connection.drift?.unreadable).toHaveLength(1);
    const [line] = connection.drift!.unreadable!;
    expect(line!.startsWith(`${country}: `)).toBe(true);
    expect(line).toMatch(/503.*\(the saved one is used\)$/);
    expect(onDrift).toHaveBeenCalledOnce();
    const message = onDrift.mock.calls[0]![1];
    expect(message).toContain("1 value-help document(s) that could not be read");
    expect(message).not.toContain("differs from the saved one");
  });

  it("keeps the saved value help on the slow path too", async () => {
    const live = ORDERS.replace(/MaxLength="\d+"/, 'MaxLength="77"');
    expect(live).not.toBe(ORDERS);
    const { connection, picker } = await connect(0, 2, live);
    expect(connection.fast).toBe(false);
    expect(picker).toBe(true);
    expect(connection.drift?.entitySets).toEqual({ added: [], removed: [] });
    expect(connection.drift?.changed).toHaveLength(1);
    expect(connection.drift?.unreadable).toHaveLength(1);
    // The engine reads the picker's rows from the saved value-help service.
    expect(Object.keys(connection.service.model.valueHelpServices ?? {})).toHaveLength(1);
  });

  it("is gone after a refusal: read once, its fields without a value help", async () => {
    for (const status of [401, 403, 404]) {
      const { connection, picker, reads } = await connect(status, 2);
      expect({ reads, picker, fast: connection.fast }).toEqual({
        reads: 1,
        picker: false,
        fast: false,
      });
      expect(connection.drift?.entitySets.removed).toHaveLength(1);
      expect(connection.drift?.unreadable).toEqual([
        expect.stringMatching(/\(its fields have no value help\)$/),
      ]);
    }
  });
});

describe("createODataSource without a build (runtime-only)", () => {
  it("builds the types from the live document", async () => {
    const net = routedFetch({ "/svc/$metadata": XML });
    const connection = await createODataSource({
      name: "live",
      baseUrl: ROOT,
      fetch: net.fetch,
      entitySets: ["Orders"],
    }).connect();
    expect(connection.fast).toBe(false);
    expect(connection.plan?.service).toBe("live");
    expect(connection.types.Order?.metadata.get("db.space" as never)).toBe("live");
    expect(connection.drift).toBeUndefined();
  });
});

describe("the drift report", () => {
  it("is computed only for a source with onDrift: without it nothing is logged", async () => {
    const project = await compileProject(XML);
    const logged = (["warn", "log", "info", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    try {
      const connection = await createODataSource({
        baseUrl: ROOT,
        fetch: routedFetch({ "/svc/$metadata": LIVE }).fetch,
        model: project.model,
        types: project.types,
      }).connect();
      expect(connection.fast).toBe(false);
      expect(connection).not.toHaveProperty("drift");
      expect(meta(prop(project.types.Order!, "number"), "expect.maxLength")).toEqual({
        length: 20,
      });
      for (const spy of logged) expect(spy).not.toHaveBeenCalled();

      // A source over the same bound module that asks for it gets it, and its report.
      const onDrift = vi.fn();
      const again = await createODataSource({
        baseUrl: `${HOST}/other`,
        fetch: routedFetch({ "/other/$metadata": LIVE }).fetch,
        model: project.model,
        types: project.types,
        onDrift,
      }).connect();
      expect(again.types).toBe(connection.types);
      expect(again.drift?.properties.removed).toEqual(["Order.statusText"]);
      expect(onDrift).toHaveBeenCalledTimes(1);
    } finally {
      for (const spy of logged) spy.mockRestore();
    }
  });

  it("is handed to every source that asks for it, also one over a module another bound", async () => {
    const project = await compileProject(XML);
    const connect = (root: string, onDrift: (drift: ODataDrift, message: string) => void) =>
      createODataSource({
        baseUrl: root,
        fetch: routedFetch({ "/$metadata": LIVE }).fetch,
        model: project.model,
        types: project.types,
        onDrift,
      }).connect();
    const first = vi.fn();
    const second = vi.fn();
    const one = await connect(ROOT, first);
    const two = await connect(`${HOST}/other`, second);
    expect(two.types).toBe(one.types);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(second.mock.calls[0]).toEqual(first.mock.calls[0]);
    expect(second.mock.calls[0]![1]).toContain("property(ies) gone: Order.statusText");
  });
});
