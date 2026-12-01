import { resolveDialect } from "../../dialect";
import type { EdmPrimitive, ServiceModel } from "../../edm/model";
import type { CodecType } from "../../codec";
import type { ODataDialect, ODataDialectName, ProtocolContext } from "../../protocol";
import { parseFixture } from "../edm/helpers";

/**
 * A preset, or (to test one switch of the internal preset table) a preset with single switches
 * set differently. Services take presets only.
 */
export type TestDialect =
  | ODataDialectName
  | (Partial<ODataDialect> & { preset?: ODataDialectName });

export function context(version: "v2" | "v4", dialect: TestDialect = "sap"): ProtocolContext {
  if (typeof dialect === "string") return { version, dialect: resolveDialect(dialect) };
  const { preset, ...switches } = dialect;
  return { version, dialect: { ...resolveDialect(preset), ...switches } };
}

export const SAP_V2 = context("v2", "sap");
export const SAP_V4 = context("v4", "sap");
export const STD_V2 = context("v2", "standard");
export const STD_V4 = context("v4", "standard");
/** Every version and preset, for behaviour that must not depend on either. */
export const ALL = [SAP_V2, SAP_V4, STD_V2, STD_V4];

export function primitive(name: EdmPrimitive, extra: Partial<CodecType> = {}): CodecType {
  return { type: { kind: "primitive", name }, collection: false, nullable: true, ...extra };
}

const cache = new Map<string, ServiceModel>();

export function model(fixture: string): ServiceModel {
  let parsed = cache.get(fixture);
  if (!parsed) {
    parsed = parseFixture(fixture).model;
    cache.set(fixture, parsed);
  }
  return parsed;
}

export const northwindV2 = (): ServiceModel => model("northwind-v2.xml");
export const northwindV4 = (): ServiceModel => model("northwind-v4.xml");
export const tripPin = (): ServiceModel => model("TripPinRESTierService.xml");
export const gatewayV2 = (): ServiceModel => model("gateway-v2-synthetic.xml");
export const featuresV4 = (): ServiceModel => model("v4-features-synthetic.xml");
export const sapV4 = (): ServiceModel => model("sap-v4.xml");
export const odataV2 = (): ServiceModel => model("odata-v2.xml");
export const draftsV4 = (): ServiceModel => model("drafts-v4-synthetic.xml");
