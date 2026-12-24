import { describe, expect, it } from "vite-plus/test";

import type { ODataRequest } from "../../protocol";
import { isODataError, ODataError, parseErrorBody } from "../../transport";
import { json, ROOT, scriptedFetch, text, v2, v4 } from "./helpers";

const READ: ODataRequest = { method: "GET", path: "Orders('4711')" };

async function failure(reply: Response, version: "v2" | "v4" = "v2"): Promise<ODataError> {
  const transport = (version === "v2" ? v2 : v4)(scriptedFetch(reply).fetch);
  const error = await transport.send(READ).then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ODataError);
  return error as ODataError;
}

/** SAP Gateway (OData v2) business error, as `/IWBEP/CX_MGW_BUSI_EXCEPTION` produces it. */
const GATEWAY_V2 = {
  error: {
    code: "ZORDER/012",
    message: { lang: "en", value: "Sales order 4711 is locked by user SMITH" },
    innererror: {
      application: {
        component_id: "SD-SLS",
        service_namespace: "/SAP/",
        service_id: "ZSALES_SRV",
        service_version: "0001",
      },
      transactionid: "6A0D2B5F1C9E00F0E0064A1B2C3D4E5F",
      timestamp: "20240612101523.4172340",
      Error_Resolution: {
        SAP_Transaction:
          "Run transaction /IWFND/ERROR_LOG on SAP Gateway hub system and search for entries with the timestamp above for more details",
        SAP_Note:
          "See SAP Note 1797736 for error analysis (https://service.sap.com/sap/support/notes/1797736)",
      },
      errordetails: [
        {
          ContentID: "",
          code: "ZORDER/012",
          message: "Sales order 4711 is locked by user SMITH",
          longtext_url:
            "/sap/opu/odata/iwbep/message_text;o=LOCAL/T100_longtexts(MSGID='ZORDER',MSGNO='012')/$value",
          propertyref: "",
          severity: "error",
          target: "",
          transition: false,
        },
        {
          ContentID: "",
          code: "ZORDER/020",
          message: "Quantity must be greater than zero",
          propertyref: "Quantity",
          severity: "error",
          target: "",
          transition: false,
        },
        {
          ContentID: "",
          code: "ZORDER/031",
          message: "Plant 1000 is not maintained for material M-01",
          propertyref: "",
          severity: "warning",
          target: "Items(OrderID='4711',ItemNo='000010')/Plant",
          transition: false,
        },
        {
          ContentID: "",
          code: "/IWBEP/CX_MGW_BUSI_EXCEPTION",
          message: "Business Error",
          propertyref: "",
          severity: "error",
          target: "",
          transition: false,
        },
      ],
    },
  },
};

/** RAP (OData v4) error with SAP's Common vocabulary additions. */
const RAP_V4 = {
  error: {
    code: "ZCM_ORDER/003",
    message: "Delivery date must not be in the past",
    target: "DeliveryDate",
    "@SAP__common.longtextUrl":
      "../../../../default/iwbep/common/0001/T100Longtexts(MSGID='ZCM_ORDER',MSGNO='003',MESSAGE_V1='',MESSAGE_V2='',MESSAGE_V3='',MESSAGE_V4='')/Documentation",
    "@SAP__common.ExceptionCategory": "Provider_Application_Error",
    "@SAP__common.numericSeverity": 4,
    details: [
      {
        code: "ZCM_ORDER/007",
        message: "Quantity 0 is not allowed for item 10",
        target: "_Items(OrderID='4711',ItemNo='000010')/Quantity",
        "@SAP__common.numericSeverity": 4,
        "@SAP__common.additionalTargets": ["_Items(OrderID='4711',ItemNo='000010')/Unit"],
      },
      {
        code: "ZCM_ORDER/009",
        message: "Customer ACME has an open credit block",
        "@Common.numericSeverity": 3,
        "@Common.longtextUrl": "../T100Longtexts(MSGID='ZCM_ORDER',MSGNO='009')/Documentation",
        additionalTargets: ["Customer", "CreditStatus"],
      },
      {
        code: "ZCM_ORDER/010",
        message: "Pricing was carried out again",
        "@com.sap.vocabularies.Common.v1.numericSeverity": 2,
      },
    ],
    innererror: {
      ErrorDetails: {
        "@SAP__common.Application": {
          ComponentId: "SD-SLS",
          ServiceRepository: "SRVD_A2X",
          ServiceId: "ZUI_ORDER",
          ServiceVersion: "0001",
        },
        "@SAP__common.TransactionId": "6A0D2B5F1C9E00F0E0064A1B2C3D4E5F",
        "@SAP__common.Timestamp": "20240612101523.417234",
        "@SAP__common.ErrorResolution": {
          Analysis:
            'Use ADT feed reader "SAP Gateway Error Log" or run transaction /IWFND/ERROR_LOG on SAP Gateway hub system and search for entries with the timestamp above for more details',
          Note: "See SAP Note 1797736 for error analysis (https://service.sap.com/sap/support/notes/1797736)",
        },
      },
    },
  },
};

/** What Gateway sends when the failure happens before content negotiation. */
const GATEWAY_V2_XML = `<?xml version="1.0" encoding="utf-8"?>
<error xmlns="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">
  <code>/IWFND/CM_MGW/004</code>
  <message xml:lang="en">Metadata cache on hub system outdated; execute OData request again to refresh &lt;ZSALES_SRV&gt; &amp; reload</message>
  <innererror>
    <application>
      <component_id>OPU-FND-CS</component_id>
      <service_namespace>/SAP/</service_namespace>
      <service_id>ZSALES_SRV</service_id>
      <service_version>0001</service_version>
    </application>
    <transactionid>6A0D2B5F1C9E00F0E0064A1B2C3D4E5F</transactionid>
    <timestamp>20240612101523.4172340</timestamp>
    <Error_Resolution>
      <SAP_Transaction>Run transaction /IWFND/ERROR_LOG on SAP Gateway hub system and search for entries with the timestamp above for more details</SAP_Transaction>
      <SAP_Note>See SAP Note 1797736 for error analysis (https://service.sap.com/sap/support/notes/1797736)</SAP_Note>
    </Error_Resolution>
    <errordetails>
      <errordetail>
        <ContentID/>
        <code>/IWFND/CM_MGW/004</code>
        <message>Metadata cache on hub system outdated</message>
        <propertyref/>
        <severity>error</severity>
        <target/>
        <transition>false</transition>
      </errordetail>
      <errordetail>
        <code>ZORDER/020</code>
        <message><![CDATA[Quantity must be > 0]]></message>
        <propertyref>Quantity</propertyref>
        <severity>warning</severity>
        <target/>
      </errordetail>
    </errordetails>
  </innererror>
</error>`;

describe("ODataError", () => {
  it("v2 JSON: code, message and the error details of SAP Gateway", async () => {
    const error = await failure(
      json(GATEWAY_V2, {
        status: 400,
        statusText: "Bad Request",
        type: "application/json;charset=utf-8",
      }),
    );
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("ODataError");
    expect(error.kind).toBe("http");
    expect(error.status).toBe(400);
    expect(error.code).toBe("ZORDER/012");
    expect(error.message).toBe("Sales order 4711 is locked by user SMITH");
    expect(error.target).toBeUndefined();
    expect(error.details).toEqual([
      {
        code: "ZORDER/012",
        message: "Sales order 4711 is locked by user SMITH",
        severity: "error",
        longtextUrl:
          "/sap/opu/odata/iwbep/message_text;o=LOCAL/T100_longtexts(MSGID='ZORDER',MSGNO='012')/$value",
      },
      {
        code: "ZORDER/020",
        message: "Quantity must be greater than zero",
        target: "Quantity",
        severity: "error",
      },
      {
        code: "ZORDER/031",
        message: "Plant 1000 is not maintained for material M-01",
        target: "Items(OrderID='4711',ItemNo='000010')/Plant",
        severity: "warning",
      },
      { code: "/IWBEP/CX_MGW_BUSI_EXCEPTION", message: "Business Error", severity: "error" },
    ]);
    expect(error.body).toEqual(GATEWAY_V2);
    expect(error.request).toEqual({ method: "GET", url: `${ROOT}/Orders('4711')` });
    expect(error.headers["content-type"]).toBe("application/json;charset=utf-8");
    expect(isODataError(error)).toBe(true);
  });

  it("v2 JSON without inner error (a non-SAP service)", async () => {
    const error = await failure(
      json(
        {
          error: {
            code: "",
            message: { lang: "en-US", value: "Resource not found for the segment 'Order'." },
          },
        },
        { status: 404, type: "application/json;odata=verbose" },
      ),
    );
    expect(error.code).toBeUndefined();
    expect(error.message).toBe("Resource not found for the segment 'Order'.");
    expect(error.details).toEqual([]);
  });

  it("v2 XML: read by pattern, entities decoded, details kept apart from the leading error", async () => {
    const error = await failure(text(GATEWAY_V2_XML, "application/xml", { status: 503 }));
    expect(error.kind).toBe("http");
    expect(error.status).toBe(503);
    expect(error.code).toBe("/IWFND/CM_MGW/004");
    expect(error.message).toBe(
      "Metadata cache on hub system outdated; execute OData request again to refresh <ZSALES_SRV> & reload",
    );
    expect(error.details).toEqual([
      {
        code: "/IWFND/CM_MGW/004",
        message: "Metadata cache on hub system outdated",
        severity: "error",
      },
      {
        code: "ZORDER/020",
        message: "Quantity must be > 0",
        target: "Quantity",
        severity: "warning",
      },
    ]);
    expect(error.body).toBe(GATEWAY_V2_XML);
  });

  it("v2 XML with namespace prefixes and no declared XML content type", async () => {
    const xml =
      '<?xml version="1.0" encoding="utf-8" standalone="yes"?>' +
      '<m:error xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">' +
      "<m:code /><m:message xml:lang=\"en-US\">Resource not found for the segment 'Orders&#39;x&#x27;'.</m:message>" +
      "</m:error>";
    const error = await failure(text(xml, "text/plain", { status: 404 }));
    expect(error.code).toBeUndefined();
    expect(error.message).toBe("Resource not found for the segment 'Orders'x''.");
    expect(error.details).toEqual([]);
  });

  it("v4 JSON: target, details and the SAP additions under any alias", async () => {
    const error = await failure(json(RAP_V4, { status: 400 }), "v4");
    expect(error.kind).toBe("http");
    expect(error.code).toBe("ZCM_ORDER/003");
    expect(error.message).toBe("Delivery date must not be in the past");
    expect(error.target).toBe("DeliveryDate");
    expect(error.severity).toBe("error");
    expect(error.details).toEqual([
      {
        code: "ZCM_ORDER/007",
        message: "Quantity 0 is not allowed for item 10",
        target: "_Items(OrderID='4711',ItemNo='000010')/Quantity",
        severity: "error",
        additionalTargets: ["_Items(OrderID='4711',ItemNo='000010')/Unit"],
      },
      {
        code: "ZCM_ORDER/009",
        message: "Customer ACME has an open credit block",
        severity: "warning",
        additionalTargets: ["Customer", "CreditStatus"],
        longtextUrl: "../T100Longtexts(MSGID='ZCM_ORDER',MSGNO='009')/Documentation",
      },
      { code: "ZCM_ORDER/010", message: "Pricing was carried out again", severity: "info" },
    ]);
    expect(error.body).toEqual(RAP_V4);
  });

  it("v4 JSON of a generic service", async () => {
    const error = await failure(
      json(
        {
          error: {
            code: "501",
            message: "Unsupported functionality",
            details: [
              { code: "301", target: "$search", message: "$search query option not supported" },
            ],
            innererror: { trace: ["at Service.read"], context: {} },
          },
        },
        { status: 501, type: "application/json;odata.metadata=minimal" },
      ),
      "v4",
    );
    expect(error.status).toBe(501);
    expect(error.code).toBe("501");
    expect(error.message).toBe("Unsupported functionality");
    expect(error.details).toEqual([
      { code: "301", message: "$search query option not supported", target: "$search" },
    ]);
  });

  it("v4 JSON with details in innererror.errordetails (SAP Gateway v4)", async () => {
    const error = await failure(
      json(
        {
          error: {
            code: "/IWBEP/CM_V4_APPS/001",
            message: "Entity not found",
            innererror: {
              errordetails: [
                { code: "ZMSG/001", message: "Order 4711 does not exist", severity: "error" },
              ],
            },
          },
        },
        { status: 404 },
      ),
      "v4",
    );
    expect(error.details).toEqual([
      { code: "ZMSG/001", message: "Order 4711 does not exist", severity: "error" },
    ]);
  });

  it("other JSON error shapes", async () => {
    const gateway = await failure(
      json({ message: "API rate limit exceeded", code: 429 }, { status: 429 }),
    );
    expect(gateway.message).toBe("API rate limit exceeded");
    expect(gateway.code).toBe("429");

    const oauth = await failure(
      json(
        { error: "invalid_token", error_description: "The access token expired" },
        { status: 401 },
      ),
    );
    expect(oauth.message).toBe("The access token expired");

    const problem = await failure(
      json(
        { type: "about:blank", title: "Forbidden", status: 403, detail: "Destination not allowed" },
        { status: 403, type: "application/problem+json" },
      ),
    );
    expect(problem.message).toBe("Destination not allowed");

    const bare = await failure(json({ error: "upstream unavailable" }, { status: 502 }));
    expect(bare.message).toBe("upstream unavailable");

    const unknown = await failure(
      json({ ok: false }, { status: 500, statusText: "Internal Server Error" }),
    );
    expect(unknown.message).toBe("HTTP 500 Internal Server Error");
    expect(unknown.body).toEqual({ ok: false });
  });

  it("plain text", async () => {
    const error = await failure(
      text("  CSRF token validation failed\n", "text/plain;charset=utf-8", { status: 403 }),
    );
    expect(error.kind).toBe("http");
    expect(error.message).toBe("CSRF token validation failed");
    expect(error.code).toBeUndefined();
    expect(error.details).toEqual([]);
    expect(error.body).toBe("  CSRF token validation failed\n");
  });

  it("long plain text is shortened in the message and kept whole in the body", async () => {
    const dump = "x".repeat(5000);
    const error = await failure(text(dump, "text/plain", { status: 500 }));
    expect(error.message).toHaveLength(1001);
    expect(error.message.endsWith("…")).toBe(true);
    expect(error.body).toBe(dump);
  });

  it("HTML: the page title, not the markup", async () => {
    const page = `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN">
<html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<title>Logon Error
 Message</title><style>body { font-family: arial; }</style></head>
<body><h1>500 SAP Internal Server Error</h1>
<p>ERROR: The current application triggered a termination with a short dump. (termination: RABAX_STATE)</p>
</body></html>`;
    const error = await failure(text(page, "text/html; charset=utf-8", { status: 500 }));
    expect(error.kind).toBe("http");
    expect(error.status).toBe(500);
    expect(error.message).toBe("Logon Error Message");
    expect(error.body).toBe(page);
  });

  it("HTML without a title falls back to the first heading, then to the status", async () => {
    const heading = await failure(
      text("<html><body><h1>503 Service <b>Unavailable</b></h1></body></html>", "text/html", {
        status: 503,
      }),
    );
    expect(heading.message).toBe("503 Service Unavailable");

    const nothing = await failure(
      text("<html><body><p>try later</p></body></html>", "text/html", {
        status: 503,
        statusText: "Service Unavailable",
      }),
    );
    expect(nothing.message).toBe("HTTP 503 Service Unavailable");
  });

  it("an empty body: the status line", async () => {
    const withText = await failure(new Response(null, { status: 401, statusText: "Unauthorized" }));
    expect(withText.message).toBe("HTTP 401 Unauthorized");
    expect(withText.body).toBeUndefined();
    expect(withText.headers).toEqual({});

    const http2 = await failure(new Response(null, { status: 404 }));
    expect(http2.message).toBe("HTTP 404");
  });

  // The caller of either host reads this message: what the web server in front says is no help.
  it.each<[number, string]>([
    [405, "The service does not allow PUT on this resource (HTTP 405)"],
    [501, "The service does not implement this PUT request (HTTP 501)"],
  ])("a %i without an OData error: the method and what it means", async (status, message) => {
    const page = "<!DOCTYPE html><html><head><title>Method Not Allowed</title></head></html>";
    const plain = "Cannot PUT http://internal:4004/Cafes(1)";
    for (const [body, type] of [
      [undefined, ""],
      ["  ", "text/plain"],
      [page, "text/html"],
      [page, ""],
      [plain, "text/plain"],
      [JSON.stringify({ title: "Method Not Allowed", detail: plain }), "application/problem+json"],
      [JSON.stringify({ error: "nope" }), "application/json"],
      ["{", "application/json"],
    ] as const) {
      const headers = type ? { "content-type": type } : undefined;
      const reply = new Response(body, { status, statusText: "Method Not Allowed", headers });
      const transport = v2(scriptedFetch(reply).fetch, { csrf: false });
      const error = await transport.send({ method: "PUT", path: "Cafes(1)", body: {} }).then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect((error as ODataError).message, String(body)).toBe(message);
      // What was answered stays in the error.
      if (body === plain) expect((error as ODataError).body).toBe(plain);
    }
  });

  it.each([405, 501])("a %i with an OData error: the service's message", async (status) => {
    const xml =
      '<?xml version="1.0"?><error xmlns="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"><code>X</code><message xml:lang="en">Use MERGE</message></error>';
    for (const reply of [
      json({ error: { code: "X", message: "Use MERGE" } }, { status }),
      json({ error: { code: "X", message: { lang: "en", value: "Use MERGE" } } }, { status }),
      text(xml, "application/xml", { status }),
    ]) {
      expect(await failure(reply)).toMatchObject({ code: "X", message: "Use MERGE" });
    }
    // One without a text is worded as an empty body.
    const bare = await failure(json({ error: { code: "X", message: "" } }, { status }));
    expect(bare.message).toMatch(new RegExp(`^The service does not .*HTTP ${status}`));
  });

  it("a JSON content type with a body that is not JSON is reported as text", async () => {
    const error = await failure(text("Bad Gateway", "application/json", { status: 502 }));
    expect(error.kind).toBe("http");
    expect(error.message).toBe("Bad Gateway");
    expect(error.body).toBe("Bad Gateway");
  });

  it("keeps the response headers", async () => {
    const error = await failure(
      new Response(null, {
        status: 401,
        headers: { "WWW-Authenticate": 'Basic realm="SAP NetWeaver Application Server [GWD/100]"' },
      }),
    );
    expect(error.headers["www-authenticate"]).toBe(
      'Basic realm="SAP NetWeaver Application Server [GWD/100]"',
    );
  });

  it("isODataError accepts an error of another copy of the package and nothing else", () => {
    const foreign = Object.assign(new Error("x"), { name: "ODataError", kind: "http" });
    expect(isODataError(foreign)).toBe(true);
    expect(isODataError(new Error("x"))).toBe(false);
    expect(isODataError({ name: "ODataError", kind: "http" })).toBe(false);
    expect(isODataError(undefined)).toBe(false);
  });
});

describe("parseErrorBody", () => {
  it("returns nothing for bodies without information", () => {
    expect(parseErrorBody(undefined)).toEqual({ details: [] });
    expect(parseErrorBody("   ")).toEqual({ details: [] });
    expect(parseErrorBody(["x"])).toEqual({ details: [] });
  });

  it("drops detail entries without code and message, and uses the code for a missing message", () => {
    const parsed = parseErrorBody({
      error: {
        code: "E1",
        message: "m",
        details: [{}, "x", { code: "D1" }, { message: "only text" }],
      },
    });
    expect(parsed.details).toEqual([{ code: "D1", message: "D1" }, { message: "only text" }]);
  });

  it("keeps an entity named like a member of Object.prototype as written", () => {
    const xml =
      '<error xmlns="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">' +
      "<code>E1</code><message>a &constructor; b &Constructor; c &toString; &amp;</message></error>";
    expect(parseErrorBody(xml, "application/xml").message).toBe(
      "a &constructor; b &Constructor; c &toString; &",
    );
    expect(parseErrorBody("<html><title>x &constructor;</title></html>", "text/html").message).toBe(
      "x &constructor;",
    );
  });

  it("reads the first 64 KB of a markup body, which a broken one cannot make slow", () => {
    const detail = "<errordetail><message>d</message></errordetail>";
    const xml = `<error><code>E1</code><message>m</message><innererror>${detail.repeat(3000)}`;
    const parsed = parseErrorBody(xml, "application/xml");
    expect(parsed).toMatchObject({ code: "E1", message: "m" });
    expect(parsed.details.length).toBe(
      Math.floor((64 * 1024 - xml.indexOf(detail)) / detail.length),
    );
  });

  it("passes an unknown severity through", () => {
    const parsed = parseErrorBody({
      error: {
        message: "m",
        details: [
          { message: "a", severity: "Abort" },
          { message: "b", "@Common.numericSeverity": 7 },
        ],
      },
    });
    expect(parsed.details.map((detail) => detail.severity)).toEqual(["abort", "7"]);
  });
});
