import { serializeAnnotatedType, type TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { afterAll, describe, expect, it, vi } from "vite-plus/test";

import { createODataSource, type ODataDrift } from "../../live";
import { operationsOf } from "../../operations";
import { createODataService } from "../../service";
import { removeTempDirs } from "../emit/compile";
import { SALES_V2 } from "../operations/fixtures";
import { compileProject, HOST, routedFetch } from "./helpers";

afterAll(removeTempDirs);

const ROOT = `${HOST}/svc`;

/** The app's own block on an operation type: its label and a parameter's. */
const APP = `import { ReleaseOrderParams } from './svc'

@meta.label 'Release orders'
annotate ReleaseOrderParams {
    @meta.label 'Comment'
    Note
}
`;

const NOTE = `<Parameter Name="Note" Type="Edm.String" Mode="In" MaxLength="40" Nullable="true"
              sap:label="Note"/>`;

/**
 * The live document: `Note` of ReleaseOrder longer and relabelled, ReleaseOrder relabelled,
 * CopyOrder's parameter retyped, RecalcPrices gone, a new import `Archive`.
 */
const LIVE = SALES_V2.replace(
  NOTE,
  NOTE.replace('MaxLength="40"', 'MaxLength="60"').replace('sap:label="Note"', 'sap:label="Notiz"'),
)
  .replace('sap:label="Release"', 'sap:label="Freigeben"')
  .replace(
    '<Parameter Name="SourceOrder" Type="Edm.String" Mode="In" MaxLength="10" Nullable="false"/>',
    '<Parameter Name="SourceOrder" Type="Edm.Int32" Mode="In" Nullable="false"/>',
  )
  .replace(
    '<FunctionImport Name="RecalcPrices" m:HttpMethod="POST"/>',
    '<FunctionImport Name="Archive" m:HttpMethod="POST"><Parameter Name="Before" Type="Edm.String" Nullable="false"/></FunctionImport>',
  );

const meta = (node: TAtscriptAnnotatedType, key: string) => node.metadata.get(key as never);
const prop = (type: TAtscriptAnnotatedType, name: string) =>
  (type.type as { props: Map<string, TAtscriptAnnotatedType> }).props.get(name)!;
const serialized = (types: Record<string, TAtscriptAnnotatedType>) =>
  Object.fromEntries(
    Object.entries(types).map(([name, type]) => [
      name,
      JSON.stringify(serializeAnnotatedType(type)),
    ]),
  );

describe("the operations of a live source", () => {
  it("rebuilds the operation types in place from the live document and writes the app's block on them again", async () => {
    const project = await compileProject(SALES_V2, APP);
    expect(project.diagnostics).toEqual([]);
    const { ReleaseOrderParams } = project.types;
    expect(meta(ReleaseOrderParams!, "meta.label")).toBe("Release orders");
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": LIVE }).fetch,
      model: project.model,
      types: project.types,
    });
    const connection = await source.connect();
    expect(connection.fast).toBe(false);
    expect(connection.types.ReleaseOrderParams).toBe(ReleaseOrderParams);
    // The app's facts win; the live ones fill the rest.
    expect(meta(ReleaseOrderParams!, "meta.label")).toBe("Release orders");
    expect(meta(prop(ReleaseOrderParams!, "Note"), "meta.label")).toBe("Comment");
    expect(meta(prop(ReleaseOrderParams!, "Note"), "expect.maxLength")).toEqual({ length: 60 });
    // A live-only operation gets its type; one gone live has none.
    expect(prop(connection.types.ArchiveParams!, "Before")).toBeDefined();
    expect(connection.plan!.operations.find((op) => op.operation === "Archive")!.type).toBe(
      "ArchiveParams",
    );
    expect(connection.types.RecalcPricesParams).toBeUndefined();
    expect(connection.plan!.operations.map((op) => op.operation)).toContain("Archive");
  });

  it("gives the compiled operation types back when the live document means the saved one", async () => {
    const project = await compileProject(SALES_V2, APP);
    const before = serialized(project.types);
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({
        "/svc/$metadata": SALES_V2.replace('sap:label="Release"', 'sap:label="Release" '),
      }).fetch,
      model: project.model,
      types: project.types,
      verdicts: true,
      onDrift: vi.fn(),
    });
    const connection = await source.connect();
    expect(connection.fast).toBe(false);
    expect(serialized(project.types)).toEqual(before);
    expect(connection.refusals).toEqual({});
    expect(connection.drift?.operations).toEqual({ added: [], removed: [], incompatible: [] });
  });

  it("computes no verdict and no operation drift for a source without `verdicts` (the browser's)", async () => {
    const project = await compileProject(SALES_V2);
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": LIVE }).fetch,
      model: project.model,
      types: project.types,
      onDrift: vi.fn(),
    });
    const connection = await source.connect();
    expect(connection.refusals).toBeUndefined();
    expect(connection.drift).toBeDefined();
    expect(connection.drift!.operations).toBeUndefined();
    // The operation types are not property drift.
    expect(JSON.stringify(connection.drift)).not.toContain("Params");
  });

  it("holds the refusals of a source with `verdicts` and reports the operations in the drift", async () => {
    const project = await compileProject(SALES_V2);
    const drifts: [ODataDrift, string][] = [];
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": LIVE }).fetch,
      model: project.model,
      types: project.types,
      verdicts: true,
      onDrift: (drift, message) => drifts.push([drift, message]),
    });
    const connection = await source.connect();
    expect(
      Object.fromEntries(
        Object.entries(connection.refusals!).map(([type, v]) => [
          type,
          `${v.verdict}: ${v.reason}`,
        ]),
      ),
    ).toEqual({
      CopyOrderParams: "incompatible: parameter SourceOrder Edm.String → Edm.Int32",
      RecalcPricesParams: "gone: the service no longer has it",
    });
    expect(connection.drift!.operations).toEqual({
      added: ["Archive"],
      removed: ["RecalcPrices"],
      incompatible: ["CopyOrder: parameter SourceOrder Edm.String → Edm.Int32"],
    });
    expect(drifts).toHaveLength(1);
    expect(drifts[0]![1]).toContain(
      "1 operation(s) gone, 1 operation(s) changed incompatibly, 1 operation(s) added",
    );
    expect(drifts[0]![1]).toContain(
      "operation(s) changed incompatibly: CopyOrder: parameter SourceOrder Edm.String → Edm.Int32",
    );
  });

  it("offers on the fast path what the generation selected, and plans a model that does not say", async () => {
    const { model, types } = await compileProject(SALES_V2);
    const { service } = await createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": SALES_V2 }).fetch,
      model,
      types,
    }).connect();
    const selected = operationsOf({ service, types });
    expect(selected).toBe(model.build!.selected);
    expect(selected.map((op) => op.type)).toContain("ReleaseOrderParams");

    // A module generated without the list.
    const { selected: _selected, ...build } = model.build!;
    const older = createODataService({ baseUrl: ROOT, model: { ...model, build } });
    expect(operationsOf({ service: older, types })).toEqual(selected);
    // Its selection may name the draft machinery's set, which the saved model leaves out.
    const naming = { ...build, entitySets: [...Object.keys(model.entitySets), "DraftSet"] };
    const drafts = createODataService({ baseUrl: ROOT, model: { ...model, build: naming } });
    expect(operationsOf({ service: drafts, types })).toEqual(selected);
  });

  it("compares nothing on the fast path, also with `verdicts`", async () => {
    const project = await compileProject(SALES_V2);
    const source = createODataSource({
      baseUrl: ROOT,
      fetch: routedFetch({ "/svc/$metadata": SALES_V2 }).fetch,
      model: project.model,
      types: project.types,
      verdicts: true,
      onDrift: vi.fn(),
    });
    const connection = await source.connect();
    expect(connection.fast).toBe(true);
    expect(connection.refusals).toBeUndefined();
    expect(connection.drift).toBeUndefined();
  });
});
