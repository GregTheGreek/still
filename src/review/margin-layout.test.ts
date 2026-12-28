import { describe, expect, it } from "vitest";
import { CHIP_HEIGHT, STACK_GAP, openCard, stackCards, toPlace } from "./margin-layout";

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

  it("opens a cut card whole and pushes only the cards it would cover", () => {
    // Passages 150 px apart beside 160 px cards that drift too far: cut.
    const placed = Array.from({ length: 4 }, (_, i) => toPlace(`n${i}`, i * 150, i));
    placed.push(toPlace("far", 2000, 9));
    const heights: Record<string, number> = { n0: 160, n1: 300, n2: 160, n3: 160, far: 80 };
    const heightOf = (key: string) => heights[key];
    stackCards(placed, heightOf);
    expect(placed[1].cut).not.toBeNull();
    const before = placed.map((p) => p.top);
    openCard(placed, "n1", heightOf);
    expect(placed[1]).toMatchObject({ top: before[1], cut: null, chip: false, open: true });
    // Each card below stands clear of the one above it, as drawn.
    for (let i = 2; i < placed.length; i++) {
      const above = placed[i - 1];
      const shown = above.chip ? CHIP_HEIGHT : (above.cut ?? heightOf(above.key));
      expect(placed[i].top).toBeGreaterThanOrEqual(above.top + shown + STACK_GAP);
    }
    expect(placed[4].top).toBe(2000);
  });
});
