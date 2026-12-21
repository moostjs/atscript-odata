import type { TAtscriptAnnotatedType, TAtscriptTypeObject } from "@atscript/typescript/utils";
import { describe, expect, it } from "vite-plus/test";

import { buildServiceTypes } from "../../emit";
import { completePatch } from "../../write";
import { model } from "./helpers";

/** TripPin's `Person`: `HomeAddress { Address?, City? { Name?, CountryRegion?, Region? } }`. */
function person(annotate: Record<string, [key: string, value: unknown]> = {}) {
  const type = buildServiceTypes(model("TripPinRESTierService.xml"), { service: "trip" }).types
    .Person!;
  for (const [path, [key, value]] of Object.entries(annotate)) {
    let node: TAtscriptAnnotatedType = type;
    for (const segment of path.split(".")) {
      node = (node.type as TAtscriptTypeObject).props.get(segment)!;
    }
    (node.metadata as Map<string, unknown>).set(key, value);
  }
  return type;
}

const WRITE_ONLY: [string, unknown] = ["db.writeOnly", true];
const MERGE: [string, unknown] = ["db.patch.strategy", "merge"];

describe("completePatch", () => {
  it("says null for each optional member a complex value leaves out, at every level", () => {
    const patch = { FirstName: "R", HomeAddress: { City: { Name: "Boise", Region: undefined } } };
    expect(completePatch(patch, person())).toEqual({
      FirstName: "R",
      HomeAddress: { Address: null, City: { Name: "Boise", CountryRegion: null, Region: null } },
    });
    // The top level is a partial update: nothing is added there; the patch is not changed.
    expect(completePatch({ LastName: undefined, MiddleName: null }, person())).toEqual({
      MiddleName: null,
    });
    expect(patch.HomeAddress).toEqual({ City: { Name: "Boise", Region: undefined } });
  });

  it("leaves a write-only member out where the caller did, and sends a null it gives", () => {
    const type = person({ "HomeAddress.City.Region": WRITE_ONLY });
    expect(completePatch({ HomeAddress: { City: { Name: "Boise" } } }, type)).toEqual({
      HomeAddress: { Address: null, City: { Name: "Boise", CountryRegion: null } },
    });
    expect(completePatch({ HomeAddress: { City: { Name: "B", Region: null } } }, type)).toEqual({
      HomeAddress: { Address: null, City: { Name: "B", CountryRegion: null, Region: null } },
    });
    // The city holds it: nulling the city would clear it, which only the caller may say.
    expect(completePatch({ HomeAddress: { Address: "Main St" } }, type)).toEqual({
      HomeAddress: { Address: "Main St" },
    });
    expect(completePatch({ HomeAddress: { City: null } }, type)).toEqual({
      HomeAddress: { Address: null, City: null },
    });
    // The mark of a value covers what is inside it.
    const sealed = person({ HomeAddress: WRITE_ONLY });
    const given = { HomeAddress: { City: { Name: "Boise" } } };
    expect(completePatch(given, sealed)).toEqual(given);
    expect(completePatch({ "HomeAddress.City": { Name: "Boise" } }, sealed)).toEqual(given);
  });

  it("leaves everything out a merged value leaves out, and the value itself when it sets nothing", () => {
    const type = person({ HomeAddress: MERGE });
    expect(completePatch({ HomeAddress: { City: { Name: "Boise" } } }, type)).toEqual({
      HomeAddress: { City: { Name: "Boise", CountryRegion: null, Region: null } },
    });
    expect(completePatch({ HomeAddress: { Address: undefined } }, type)).toEqual({});
    const inner = person({ "HomeAddress.City": MERGE });
    expect(completePatch({ HomeAddress: { City: { Name: "Boise" } } }, inner)).toEqual({
      HomeAddress: { Address: null, City: { Name: "Boise" } },
    });
    expect(completePatch({ HomeAddress: { City: {} } }, inner)).toEqual({
      HomeAddress: { Address: null },
    });
  });

  it("writes a dot path into its complex value, and leaves collections as given", () => {
    const patch = {
      "HomeAddress.City": { Name: "Boise" },
      "HomeAddress.Address": "Main St",
      AddressInfo: [{ Address: "A" }],
    };
    expect(completePatch(patch, person())).toEqual({
      HomeAddress: {
        City: { Name: "Boise", CountryRegion: null, Region: null },
        Address: "Main St",
      },
      AddressInfo: [{ Address: "A" }],
    });
  });

  it("adds no relation, ignored or required member", () => {
    const type = person({
      "HomeAddress.Address": ["db.ignore", true],
      "HomeAddress.City": ["db.rel.to", true],
    });
    expect(completePatch({ HomeAddress: {} }, type)).toEqual({ HomeAddress: {} });
    const required = person();
    const home = (required.type as TAtscriptTypeObject).props.get("HomeAddress")!;
    (home.type as TAtscriptTypeObject).props.get("Address")!.optional = undefined;
    expect(completePatch({ HomeAddress: { City: null } }, required)).toEqual({
      HomeAddress: { City: null },
    });
  });
});
