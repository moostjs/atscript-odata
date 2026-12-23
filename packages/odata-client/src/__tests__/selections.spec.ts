import { describe, expect, it } from "vite-plus/test";

import { answered, roastery, SELECTIONS } from "../../../odata/src/__tests__/selections";
import { ODataClient } from "../index";
import { fixture, json, v4Rows, type Reply } from "./helpers";

const ROOT = "https://odata.example.com/roastery";

describe("the row of a read holds what a Moost server's does", () => {
  const reply: Reply = ({ url }) => {
    const path = decodeURIComponent(url).replace(`${ROOT}/`, "");
    return /^\w+\(/.test(path) ? json(answered(path)) : v4Rows([answered(path)], 1);
  };

  it.each(Object.entries(SELECTIONS))("%s", async (_name, { set, controls, row }) => {
    const f = fixture(roastery(), ROOT, [reply, reply, reply], {}, "roastery");
    const type = f.types[set.slice(0, -1)]!;
    const client = new ODataClient({ service: f.service, entitySet: set, type });
    const query = { controls } as never;
    expect(await client.query(query)).toEqual([row]);
    expect((await client.pages(query, 1, 10)).data).toEqual([row]);
    expect(await client.one(row.ID as never, query)).toEqual(row);
  });
});
