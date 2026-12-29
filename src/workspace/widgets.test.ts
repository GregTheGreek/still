import { describe, expect, it, vi } from "vitest";
import { BLOCK_LABELS, defaultBlock, validateWidgets, WIDGET_GUIDE, WIDGET_TEMPLATES, type WidgetBlock } from "./widgets";

const widget = (block: unknown) => ({ title: "Draft", blocks: [block] });

describe("widget language", () => {
  it("keeps the presets, defaults and guide in sync with the supported blocks", () => {
    const presets = validateWidgets(WIDGET_TEMPLATES);
    expect(presets).toEqual(WIDGET_TEMPLATES);
    expect(presets[0].blocks[0]).not.toBe(WIDGET_TEMPLATES[0].blocks[0]);
    for (const kind of Object.keys(BLOCK_LABELS) as WidgetBlock["kind"][]) {
      const block = defaultBlock(kind);
      expect(block.kind).toBe(kind);
      expect(defaultBlock(kind)).not.toBe(block);
      expect(validateWidgets([widget(block)])).toEqual([widget(block)]);
      expect(WIDGET_GUIDE).toContain(`"kind":"${kind}"`);
    }
  });

  it("preserves order, repeats, multiline text and inclusive limits", () => {
    expect(validateWidgets([])).toEqual([]);
    const blocks = [
      { kind: "goal", target: 1 }, { kind: "timer", minutes: 180 }, { kind: "sections", chart: false },
      { kind: "text", text: "A\n" + "b".repeat(498) }, { kind: "goal", target: 1_000_000 }, { kind: "timer", minutes: 1 },
    ];
    const value = Array.from({ length: 12 }, () => ({ title: "x".repeat(60), blocks: [...blocks, ...blocks] }));
    expect(validateWidgets(value)).toEqual(value);
  });

  it("rejects malformed widgets, extra fields, holes and out-of-range lists", () => {
    const good = widget({ kind: "session" });
    for (const bad of [
      null, good, [null], [{}], ["Draft"], new Array(1), Array(13).fill(good), Object.assign([good], { extra: 1 }),
      [{ title: "A" }], [{ ...good, blocks: [] }], [{ ...good, blocks: Array(13).fill({ kind: "session" }) }],
      [{ ...good, style: {} }], [{ ...good, title: 5 }], [{ ...good, title: "  " }], [{ ...good, title: "bad\ntitle" }],
      [{ ...good, title: "x".repeat(61) }], [{ ...good, title: "bad\0title" }],
    ]) expect(() => validateWidgets(bad)).toThrow(Error);
  });

  it("rejects unknown bindings, actions, active content fields and non-data properties", () => {
    const getter = vi.fn(() => "timer");
    for (const bad of [
      { kind: "stat", metric: "selectedText" }, { kind: "stat", metric: "constructor" }, { kind: "constructor" },
      { kind: "text", text: "Hint", html: "<img>" }, { kind: "session", onClick: "save" },
      { kind: "divider", css: "display:none" }, { kind: "sections", chart: true, jumpTo: 123 },
      { kind: "timer", minutes: 5, invoke: "open_link" }, JSON.parse('{"kind":"session","__proto__":{}}'),
      Object.create({ kind: "divider" }), { kind: "session", [Symbol()]: 1 }, Object.defineProperty({ minutes: 1 }, "kind", { get: getter }),
    ]) expect(() => validateWidgets([widget(bad)])).toThrow(Error);
    expect(getter).not.toHaveBeenCalled();
  });

  it("won't coerce missing, blank, fractional, nonfinite or out-of-range values", () => {
    for (const bad of [
      [], null, {}, { kind: "stat" }, { kind: "sections", chart: 1 }, { kind: "goal" },
      { kind: "goal", target: 1_000_001 }, { kind: "timer", minutes: 181 },
      ...[null, "10", 0, -1, 1.5, NaN, Infinity].map((minutes) => ({ kind: "timer", minutes })),
      ...[{}, "", "\t\n", "a".repeat(501)].map((text) => ({ kind: "text", text })),
    ]) expect(() => validateWidgets([widget(bad)])).toThrow(Error);
  });
});
