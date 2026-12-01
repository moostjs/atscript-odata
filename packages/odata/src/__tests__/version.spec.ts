import { describe, expect, it } from "vite-plus/test";

import { odataVersionFromEdmx } from "../edm/version";

describe("odataVersionFromEdmx", () => {
  it("maps EDMX 1.0 to v2", () => {
    expect(odataVersionFromEdmx("1.0")).toBe("v2");
  });

  it("maps EDMX 4.0 and 4.01 to v4", () => {
    expect(odataVersionFromEdmx("4.0")).toBe("v4");
    expect(odataVersionFromEdmx("4.01")).toBe("v4");
  });

  it("rejects unknown versions", () => {
    expect(() => odataVersionFromEdmx("3.0")).toThrow(/Unsupported EDMX version/);
  });
});
