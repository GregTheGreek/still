import { describe, expect, it } from "vitest";
import { blockIds } from "./blocks";
import fixture from "./fixtures/block-ids.json";

describe("block ids", () => {
  it("match the shared fixture the Rust side also reads", () => {
    const { cases } = fixture;
    expect(blockIds(cases.map((c) => c.markdown))).toEqual(cases.map((c) => c.id));
  });
});
