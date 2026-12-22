import { describe, expect, it } from "vitest";
import { CHIP_HEIGHT, STACK_GAP, stackCards, toPlace } from "./margin-layout";

describe("stackCards", () => {
  it("keeps cards level with their passages when they have room", () => {
    const placed = [toPlace("b", 400, 2), toPlace("a", 100, 1)];
    stackCards(placed, () => 80);
    expect(placed.map((p) => [p.key, p.top, p.cut])).toEqual([
      ["a", 100, null],
      ["b", 400, null],
    ]);
  });

  it("pushes an overlapping card below the one above, a gap apart", () => {
    const placed = [toPlace("a", 100, 1), toPlace("b", 120, 1)];
    stackCards(placed, () => 60);
    expect(placed[1].top).toBe(100 + 60 + STACK_GAP);
    expect(placed[1].drift).toBe(60 + STACK_GAP - 20);
  });

  it("cuts a crowded run to chips, then groups a paragraph's cards into one", () => {
    // Ten tall cards on passages 10 px apart: even chips drift far.
    const placed = Array.from({ length: 10 }, (_, i) => toPlace(`n${i}`, i * 10, i < 6 ? 1 : 2));
    stackCards(placed, () => 200);
    expect(placed.every((p) => p.chip)).toBe(true);
    expect(new Set(placed.slice(0, 6).map((p) => p.group))).toEqual(new Set(["n0"]));
    expect(new Set(placed.slice(6).map((p) => p.group))).toEqual(new Set(["n6"]));
    // The second group stands clear of the first.
    expect(placed[6].top).toBeGreaterThanOrEqual(placed[0].top + CHIP_HEIGHT + STACK_GAP);
  });
});
