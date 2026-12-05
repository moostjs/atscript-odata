import { readdirSync } from "node:fs";

import { describe, expect, it } from "vite-plus/test";

import { parseMetadata } from "../../edm/parse";
import { FIXTURES_DIR, NS, parseFixture } from "./helpers";

const SAP_DATA = "http://www.sap.com/Protocols/SAPData";

/** Who produced each fixture. */
const FIXTURE_VENDORS: Record<string, "sap" | undefined> = {
  // A real RAP document: `com.sap.gateway.srvd.…` namespace and `SAP__` aliases.
  "sap-v4.xml": "sap",
  "rap-value-help-v4-synthetic.xml": "sap",
  "apply-rap-v4-synthetic.xml": "sap",
  // Gateway v2: declares the SAP data namespace.
  "gateway-v2-synthetic.xml": "sap",
  "constraints-v2-synthetic.xml": "sap",
  "texts-v2-synthetic.xml": "sap",
  "drafts-v2-sadl-synthetic.xml": "sap",
  "drafts-v2-rap-synthetic.xml": "sap",
  // CAP served as v2: declares the SAP data namespace too, but signs itself as CAP.
  "cap-v2.xml": undefined,
  "drafts-cap-v2-synthetic.xml": undefined,
  // CAP: SAP vocabularies under the plain `Common` / `Core` aliases.
  "hana-v4-param.xml": undefined,
  "v4-features-synthetic.xml": undefined,
  "drafts-v4-synthetic.xml": undefined,
  "drafts-rap-v4-synthetic.xml": "sap",
  "drafts-cap-v4-synthetic.xml": undefined,
  "apply-v4-synthetic.xml": undefined,
  "constraints-v4-synthetic.xml": undefined,
  "texts-v4-synthetic.xml": undefined,
  // Neither.
  "northwind-v2.xml": undefined,
  "northwind-v4.xml": undefined,
  "TripPinRESTierService.xml": undefined,
  "odata-v2.xml": undefined,
  "odata-v2-with-actions.xml": undefined,
  "post-functions-v2.xml": undefined,
  "task-service-v4.xml": undefined,
};

function v2(
  rootAttributes: string,
  schemaAttributes = "",
  references = "",
  schemaBody = "",
): string {
  return `
    <edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" ${rootAttributes}>
      ${references}
      <edmx:DataServices>
        <Schema Namespace="ZSRV" xmlns="http://schemas.microsoft.com/ado/2008/09/edm" ${schemaAttributes}>
          ${schemaBody}
        </Schema>
      </edmx:DataServices>
    </edmx:Edmx>`;
}

const SAP_ROOT = `xmlns:sap="${SAP_DATA}"`;

/** Where SAP Gateway serves a vocabulary from. */
const GATEWAY_VOCABULARY =
  "./IWFND/CATALOGSERVICE;v=2/Vocabularies(TechnicalName='%2FIWBEP%2FVOC_CORE',Version='0001',SAP__Origin='LOCAL')/$value";
/** Where the CDS compiler points for the same vocabulary. */
const PUBLIC_VOCABULARY =
  "https://oasis-tcs.github.io/odata-vocabularies/vocabularies/Org.OData.Core.V1.xml";

/** The annotation the CDS compiler writes into every schema it generates. */
function coreLinks(term: string, href: string): string {
  return `
    <Annotation Term="${term}" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <Collection>
        <Record>
          <PropertyValue Property="rel" String="author"/>
          <PropertyValue Property="href" String="${href}"/>
        </Record>
      </Collection>
    </Annotation>`;
}

function v4(namespace: string, references = "", rootAttributes = ""): string {
  return `
    <edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" ${rootAttributes}>
      ${references}
      <edmx:DataServices>
        <Schema Namespace="${namespace}" xmlns="http://docs.oasis-open.org/odata/ns/edm"/>
      </edmx:DataServices>
    </edmx:Edmx>`;
}

function reference(namespace: string, alias: string, uri = "vocabulary.xml"): string {
  return `<edmx:Reference Uri="${uri}" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
      <edmx:Include Namespace="${namespace}" Alias="${alias}"/>
    </edmx:Reference>`;
}

describe("vendor", () => {
  it("has an expectation for every fixture", () => {
    const fixtures = readdirSync(FIXTURES_DIR).filter((file) => file.endsWith(".xml"));
    expect(Object.keys(FIXTURE_VENDORS).toSorted()).toEqual(fixtures.toSorted());
  });

  it.each(Object.entries(FIXTURE_VENDORS))("%s → %s", (file, vendor) => {
    const { model } = parseFixture(file);
    if (vendor === undefined) expect(model).not.toHaveProperty("vendor");
    else expect(model.vendor).toBe(vendor);
  });

  it("marks a v2 document that declares the SAP data namespace, under any prefix", () => {
    expect(parseMetadata(v2(`xmlns:sap="${SAP_DATA}"`)).vendor).toBe("sap");
    expect(parseMetadata(v2(`xmlns:s4="${SAP_DATA}"`)).vendor).toBe("sap");
  });

  it("finds the declaration on the schema as well as on the root", () => {
    expect(parseMetadata(v2("", `xmlns:sap="${SAP_DATA}"`)).vendor).toBe("sap");
  });

  it("does not mark a v2 document without the SAP data namespace", () => {
    expect(parseMetadata(v2(""))).not.toHaveProperty("vendor");
    // SAP vocabularies alone say nothing about the server.
    expect(parseMetadata(v2("", "", reference(NS.Common, "Common")))).not.toHaveProperty("vendor");
  });

  it("still marks a Gateway v2 document that references vocabularies from its catalog service", () => {
    const references = reference(NS.Core, "Core", GATEWAY_VOCABULARY);
    expect(parseMetadata(v2(SAP_ROOT, "", references)).vendor).toBe("sap");
    // …also when it carries a Core.Links annotation of its own, pointing somewhere else.
    const links = coreLinks("Core.Links", "https://example.org/docs");
    expect(parseMetadata(v2(SAP_ROOT, "", references, links)).vendor).toBe("sap");
  });

  it("does not mark a v2 document that CAP has signed, however the term is written", () => {
    const gatewayStyle = reference(NS.Core, "Core", GATEWAY_VOCABULARY);
    for (const term of ["Core.Links", `${NS.Core}.Links`]) {
      const signed = coreLinks(term, "https://cap.cloud.sap");
      expect(parseMetadata(v2(SAP_ROOT, "", gatewayStyle, signed))).not.toHaveProperty("vendor");
      expect(parseMetadata(v2(SAP_ROOT, "", "", signed))).not.toHaveProperty("vendor");
    }
    const aliased = reference(NS.Core, "C", GATEWAY_VOCABULARY);
    const deepLink = coreLinks("C.Links", "https://cap.cloud.sap/docs/");
    expect(parseMetadata(v2(SAP_ROOT, "", aliased, deepLink))).not.toHaveProperty("vendor");
  });

  it("does not mark a v2 document that references vocabularies at their public address", () => {
    const references = reference(NS.Core, "Core", PUBLIC_VOCABULARY);
    expect(parseMetadata(v2(SAP_ROOT, "", references))).not.toHaveProperty("vendor");
    const common = reference(
      NS.Common,
      "Common",
      "https://sap.github.io/odata-vocabularies/vocabularies/Common.xml",
    );
    expect(parseMetadata(v2(SAP_ROOT, "", common))).not.toHaveProperty("vendor");
  });

  it("applies the CAP markers to v2 only", () => {
    const references = reference(NS.Core, "SAP__core", PUBLIC_VOCABULARY);
    expect(parseMetadata(v4("my.service", references)).vendor).toBe("sap");
  });

  it("marks a v4 document in a com.sap.gateway. namespace", () => {
    expect(parseMetadata(v4("com.sap.gateway.srvd.zdemo.v0001")).vendor).toBe("sap");
    expect(parseMetadata(v4("com.sap.gateway.default.zdemo.v0001")).vendor).toBe("sap");
  });

  it("marks a v4 document that references vocabularies under SAP__ aliases", () => {
    const document = v4("my.service", reference(NS.Common, "SAP__common"));
    expect(parseMetadata(document).vendor).toBe("sap");
  });

  it("does not mark a CAP-style v4 document that uses SAP vocabularies under plain aliases", () => {
    const references = reference(NS.Common, "Common") + reference(NS.UI, "UI");
    expect(parseMetadata(v4("CatalogService", references))).not.toHaveProperty("vendor");
    expect(parseMetadata(v4("com.sap.other"))).not.toHaveProperty("vendor");
  });

  it("looks at the SAP data namespace for v2 only", () => {
    expect(parseMetadata(v4("my.service", "", `xmlns:sap="${SAP_DATA}"`))).not.toHaveProperty(
      "vendor",
    );
  });
});
