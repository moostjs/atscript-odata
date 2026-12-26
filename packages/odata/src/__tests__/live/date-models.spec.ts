import type { TAtscriptAnnotatedType } from "@atscript/typescript/utils";
import { afterAll, describe, expect, it, vi } from "vite-plus/test";

import { createODataSource } from "../../live";
import { compileAs, removeTempDirs } from "../emit/compile";
import { compileProject, HOST, routedFetch } from "./helpers";

afterAll(removeTempDirs);

const ROOT = `${HOST}/svc`;

const XML = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="days" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="Order">
        <Key><PropertyRef Name="id"/></Key>
        <Property Name="id" Type="Edm.String" Nullable="false" MaxLength="10"/>
        <Property Name="ordered" Type="Edm.Date"/>
        <Property Name="paid" Type="Edm.Date"/>
        <Property Name="due" Type="Edm.Date"/>
        <Property Name="visits" Type="Collection(Edm.Date)" Nullable="false"/>
        <Property Name="remark" Type="Edm.String"/>
      </EntityType>
      <EntityContainer Name="Container">
        <EntitySet Name="Orders" EntityType="days.Order"/>
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

/** The live document: `note` is new, `remark` is gone. */
const LIVE = XML.replace(
  '<Property Name="remark" Type="Edm.String"/>',
  '<Property Name="note" Type="Edm.String"/>',
);

/** The model of the saved document as release 0.0.31 generated it. */
const DATE_MODEL = String.raw`@db.table 'Orders'
@db.space 's'
export interface Order {
    @meta.id
    @expect.maxLength 10
    id: string

    @expect.pattern '^\d{4}-\d{2}-\d{2}$', '', 'Invalid date (expected YYYY-MM-DD).'
    ordered?: string.date

    @expect.pattern '^\d{4}-\d{2}-\d{2}$', '', 'Invalid date (expected YYYY-MM-DD).'
    paid?: string.date

    @expect.pattern '^\d{4}-\d{2}-\d{2}$', '', 'Invalid date (expected YYYY-MM-DD).'
    due?: string.date

    visits: string.date[]

    remark?: string
}
`;

const APP = `import { Order } from './svc'

annotate Order {
    @meta.label 'Ordered on'
    ordered

    @expect.pattern '^20', '', 'Not this century.'
    paid

    @annotate.reset 'expect.pattern'
    @expect.pattern '^2026-', '', 'Not this year.'
    due
}
`;

type Types = Record<string, TAtscriptAnnotatedType>;

const prop = (types: Types, name: string) =>
  (types.Order!.type as { props: Map<string, TAtscriptAnnotatedType> }).props.get(name)!;
const tags = (node: TAtscriptAnnotatedType) => [
  ...(node.type as unknown as { tags: Set<string> }).tags,
];
const accepts = (node: TAtscriptAnnotatedType, value: unknown) =>
  node.validator().validate(value, true);

/** Connects the `string.date` model, the app's blocks on it, to the live document. */
async function connected(live: string) {
  const { model } = await compileProject(XML, APP);
  const compiled = await compileAs({ "svc.as": DATE_MODEL, "app.as": APP });
  expect(compiled.diagnostics).toEqual([]);
  await compiled.load("app.as");
  const types = (await compiled.load("svc.as")) as Types;
  const onDrift = vi.fn();
  const connection = await createODataSource({
    baseUrl: ROOT,
    fetch: routedFetch({ "/svc/$metadata": live }).fetch,
    model,
    types,
    onDrift,
  }).connect();
  return { connection, types, onDrift };
}

describe("a model that types a day `string.date`, as release 0.0.31 generated it", () => {
  it("runs as compiled while the service is the saved one", async () => {
    const { connection, types, onDrift } = await connected(XML);
    expect(connection.fast).toBe(true);
    expect(onDrift).not.toHaveBeenCalled();
    expect(tags(prop(types, "ordered"))).toEqual(["date", "string"]);
    expect(accepts(prop(types, "ordered"), "2026-12-31")).toBe(true);
    expect(accepts(prop(types, "ordered"), "31.12.2026")).toBe(false);
  });

  it("keeps its days, and the app's patterns on them, when the service changed elsewhere", async () => {
    const { connection, types } = await connected(LIVE);
    expect(connection.fast).toBe(false);
    // The report has what the service changed, and nothing about a day.
    expect(connection.drift).toEqual({
      entitySets: { added: [], removed: [] },
      writes: [],
      properties: { added: ["Order.note"], removed: ["Order.remark"] },
      changed: [],
      dropped: [],
    });
    expect(tags(prop(types, "ordered"))).toEqual(["day", "string"]);
    expect(accepts(prop(types, "ordered"), "2026-02-28")).toBe(true);
    expect(accepts(prop(types, "ordered"), "28.02.2026")).toBe(false);
    expect(accepts(prop(types, "visits"), ["2026-02-28"])).toBe(true);
    // Added by the app to the generator's.
    expect(accepts(prop(types, "paid"), "2026-02-28")).toBe(true);
    expect(accepts(prop(types, "paid"), "1999-02-28")).toBe(false);
    // Written by the app in place of the generator's.
    expect(accepts(prop(types, "due"), "2026-02-28")).toBe(true);
    expect(accepts(prop(types, "due"), "2025-02-28")).toBe(false);
  });

  it("refuses the values of a day that became a date with a time, and reports the change", async () => {
    const live = XML.replace(
      '<Property Name="ordered" Type="Edm.Date"/>',
      '<Property Name="ordered" Type="Edm.DateTimeOffset"/>',
    );
    const { connection, types, onDrift } = await connected(live);
    expect(onDrift).toHaveBeenCalledTimes(1);
    expect(connection.drift?.changed).toEqual(["Order.ordered: type string.day → string.isoDate"]);
    // The check of the day it was generated with holds beside that of the live type.
    expect(accepts(prop(types, "ordered"), "2026-02-28T10:00:00Z")).toBe(false);
    expect(accepts(prop(types, "ordered"), "2026-02-28")).toBe(false);
  });
});
