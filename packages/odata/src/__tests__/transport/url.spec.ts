import { describe, expect, it } from "vite-plus/test";

import { createTransport, encodeQueryName, encodeQueryValue } from "../../transport";
import { resolveServiceRoot } from "../../transport/url";
import { json, ROOT, SAP, scriptedFetch, v2 } from "./helpers";

const neverFetch = scriptedFetch().fetch;

describe("transport URL building", () => {
  it("joins the service root and the path with one slash", () => {
    for (const baseUrl of [ROOT, `${ROOT}/`, `${ROOT}//`]) {
      const transport = createTransport({
        baseUrl,
        version: "v2",
        dialect: SAP,
        fetch: neverFetch,
      });
      expect(transport.url({ method: "GET", path: "Orders" })).toBe(`${ROOT}/Orders`);
      expect(transport.url({ method: "GET", path: "$metadata" })).toBe(`${ROOT}/$metadata`);
    }
  });

  it("addresses the service root with a trailing slash, as the prototype does", () => {
    expect(v2(neverFetch).url({ method: "HEAD", path: "" })).toBe(`${ROOT}/`);
  });

  it("keeps an absolute service root", () => {
    const transport = createTransport({
      baseUrl: "https://gw.example.com:44300/sap/opu/odata/sap/ZSALES_SRV/",
      version: "v2",
      dialect: SAP,
      fetch: neverFetch,
    });
    expect(transport.url({ method: "GET", path: "Orders", query: [["$top", "5"]] })).toBe(
      "https://gw.example.com:44300/sap/opu/odata/sap/ZSALES_SRV/Orders?$top=5",
    );
  });

  it("refuses a service root with a query string or a fragment", () => {
    for (const baseUrl of [`${ROOT}/?sap-client=100`, `${ROOT}#x`]) {
      expect(() => createTransport({ baseUrl, dialect: SAP, fetch: neverFetch })).toThrow(
        /must be the service root alone: .* in the "query" option/,
      );
    }
  });

  it("does not encode the path again", () => {
    const path = "Orders(OrderID='A%2F1',Created=datetime'2024-06-12T10%3A15%3A00')/Items";
    expect(v2(neverFetch).url({ method: "GET", path })).toBe(`${ROOT}/${path}`);
  });

  it("drops a leading slash of the path", () => {
    expect(v2(neverFetch).url({ method: "GET", path: "/Orders" })).toBe(`${ROOT}/Orders`);
  });

  it("writes query options in the given order", () => {
    const url = v2(neverFetch).url({
      method: "GET",
      path: "Orders",
      query: [
        ["$filter", "Customer eq 'ACME' and Total gt 100.50M"],
        ["$select", "OrderID,Customer,Address/City"],
        ["$expand", "Items,Customer/Contacts"],
        ["$orderby", "Created desc,OrderID"],
        ["$skip", "20"],
        ["$top", "10"],
        ["$inlinecount", "allpages"],
      ],
    });
    expect(url).toBe(
      `${ROOT}/Orders?$filter=Customer%20eq%20'ACME'%20and%20Total%20gt%20100.50M` +
        "&$select=OrderID,Customer,Address/City&$expand=Items,Customer/Contacts" +
        "&$orderby=Created%20desc,OrderID&$skip=20&$top=10&$inlinecount=allpages",
    );
  });

  it("keeps a nested v4 $expand readable", () => {
    const url = v2(neverFetch).url({
      method: "GET",
      path: "Orders",
      query: [["$expand", "Items($filter=Quantity gt 0;$select=ItemNo,Product;$top=5)"]],
    });
    expect(url).toBe(
      `${ROOT}/Orders?$expand=Items($filter=Quantity%20gt%200;$select=ItemNo,Product;$top=5)`,
    );
  });

  it("writes an option with an empty value as its bare name", () => {
    const url = v2(neverFetch).url({
      method: "GET",
      path: "Orders",
      query: [
        ["sap-statistics", ""],
        ["$top", "1"],
      ],
    });
    expect(url).toBe(`${ROOT}/Orders?sap-statistics&$top=1`);
  });

  it("appends static query options to every URL", () => {
    const transport = v2(neverFetch, { query: { "sap-client": "100", "sap-language": "EN" } });
    expect(transport.url({ method: "GET", path: "Orders", query: [["$top", "1"]] })).toBe(
      `${ROOT}/Orders?$top=1&sap-client=100&sap-language=EN`,
    );
    expect(transport.url({ method: "GET", path: "$metadata" })).toBe(
      `${ROOT}/$metadata?sap-client=100&sap-language=EN`,
    );
  });

  it("accepts static query options as ordered pairs", () => {
    const transport = v2(neverFetch, {
      query: [
        ["sap-language", "DE"],
        ["sap-client", "200"],
      ],
    });
    expect(transport.url({ method: "GET", path: "Orders" })).toBe(
      `${ROOT}/Orders?sap-language=DE&sap-client=200`,
    );
  });

  it("does not repeat a static option the request carries itself", () => {
    const transport = v2(neverFetch, { query: { "sap-client": "100", "sap-language": "EN" } });
    expect(transport.url({ method: "GET", path: "Orders", query: [["sap-language", "DE"]] })).toBe(
      `${ROOT}/Orders?sap-language=DE&sap-client=100`,
    );
  });

  it("extends a path that already carries a query string (a paging link)", () => {
    const transport = v2(neverFetch, { query: { "sap-client": "100" } });
    expect(transport.url({ method: "GET", path: "Orders?$skiptoken=A%20B&sap-client=100" })).toBe(
      `${ROOT}/Orders?$skiptoken=A%20B&sap-client=100`,
    );
    expect(
      transport.url({ method: "GET", path: "Orders?$skiptoken=101", query: [["$top", "5"]] }),
    ).toBe(`${ROOT}/Orders?$skiptoken=101&$top=5&sap-client=100`);
  });

  it("calls the URL it reports", async () => {
    const net = scriptedFetch(json({ d: { results: [] } }));
    const transport = v2(net.fetch, { query: { "sap-client": "100" } });
    const request = {
      method: "GET" as const,
      path: "Orders",
      query: [["$filter", "Name eq 'A&B'"]] as [string, string][],
    };
    await transport.send(request);
    expect(net.calls[0]!.url).toBe(transport.url(request));
    expect(net.calls[0]!.url).toBe(`${ROOT}/Orders?$filter=Name%20eq%20'A%26B'&sap-client=100`);
  });
});

describe("query option encoding", () => {
  it("leaves the characters OData query options are written with", () => {
    const readable = "AZaz09-_.!~*'();,/?:@=$";
    expect(encodeQueryValue(readable)).toBe(readable);
  });

  it("encodes a space as %20, never as +", () => {
    expect(encodeQueryValue("Name eq 'New York'")).toBe("Name%20eq%20'New%20York'");
  });

  it("encodes the characters that would change the meaning of the query", () => {
    expect(encodeQueryValue("a&b")).toBe("a%26b");
    expect(encodeQueryValue("a#b")).toBe("a%23b");
    expect(encodeQueryValue("a+b")).toBe("a%2Bb");
    expect(encodeQueryValue("100%")).toBe("100%25");
    expect(encodeQueryValue("A%2F1")).toBe("A%252F1");
  });

  it("keeps a time zone offset from turning into a space", () => {
    expect(encodeQueryValue("Created ge datetimeoffset'2024-06-12T10:15:00+02:00'")).toBe(
      "Created%20ge%20datetimeoffset'2024-06-12T10:15:00%2B02:00'",
    );
  });

  it("encodes everything else as UTF-8", () => {
    expect(encodeQueryValue('"<>[]{}|\\^`')).toBe("%22%3C%3E%5B%5D%7B%7D%7C%5C%5E%60");
    expect(encodeQueryValue("Müller GmbH")).toBe("M%C3%BCller%20GmbH");
    expect(encodeQueryValue("東京")).toBe("%E6%9D%B1%E4%BA%AC");
    expect(encodeQueryValue("a\tb\nc")).toBe("a%09b%0Ac");
    expect(encodeQueryValue("😀")).toBe("%F0%9F%98%80");
  });

  it("replaces a lone surrogate instead of throwing", () => {
    expect(encodeQueryValue("a\uD83Db")).toBe("a%EF%BF%BDb");
    expect(encodeQueryValue("a\uDE00b")).toBe("a%EF%BF%BDb");
  });

  it("encodes = in a name only", () => {
    expect(encodeQueryName("$filter")).toBe("$filter");
    expect(encodeQueryName("a=b c")).toBe("a%3Db%20c");
    expect(encodeQueryValue("a=b")).toBe("a=b");
  });

  it("round-trips through the decoding a server applies", () => {
    const value = "Name eq 'A&B #1 + 50% (x/y)' and Code in ('a','b');ü?=@$*";
    expect(decodeURIComponent(encodeQueryValue(value))).toBe(value);
    const parsed = new URL(`http://h/p?$filter=${encodeQueryValue(value)}&$top=1`);
    expect(parsed.searchParams.get("$filter")).toBe(value);
    expect(parsed.searchParams.get("$top")).toBe("1");
  });
});

describe("resolveServiceRoot", () => {
  it("applies a reference relative to the $metadata URL of the root", () => {
    const root = "https://sap.example.com/sap/opu/odata4/sap/z_demo_o4/srvd/sap/z_demo/0001";
    expect(resolveServiceRoot(root, "../../../../srvd_f4/sap/vh/0001;ps='p';va='v'")).toBe(
      "https://sap.example.com/sap/opu/odata4/sap/z_demo_o4/srvd_f4/sap/vh/0001;ps='p';va='v'",
    );
    expect(resolveServiceRoot(`${root}/`, "./other/0001")).toBe(`${root}/other/0001`);
    expect(resolveServiceRoot("/a/b", "../../../../c")).toBe("/c");
    expect(resolveServiceRoot("https://h", "../c")).toBe("https://h/c");
  });

  it("takes an absolute URL or a root-relative path as it is", () => {
    expect(resolveServiceRoot("https://h/a/b", "/x/y/")).toBe("https://h/x/y");
    expect(resolveServiceRoot("/a/b", "/x/y")).toBe("/x/y");
    expect(resolveServiceRoot("/a/b", "https://other/x")).toBe("https://other/x");
  });
});
