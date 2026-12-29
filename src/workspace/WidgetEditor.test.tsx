// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { WidgetEditor } from "./WidgetEditor";
import { defaultBlock, validateWidgets, WIDGET_LIMITS, WIDGET_TEMPLATES, type Widget } from "./widgets";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLElement;
let changes: Widget[][];

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  changes = [];
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  for (const widgets of changes) expect(validateWidgets(widgets)).toEqual(widgets);
});

function open(initial: Widget[] = []) {
  function render(widgets: Widget[]) {
    root.render(<WidgetEditor widgets={widgets} onChange={(next) => { changes.push(next); render(next); }} />);
  }
  act(() => render(initial));
}
type Control = HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const named = (label: string) => host.querySelector<Control>(`[aria-label="${label}"]`)!;
function click(label: string) {
  const button = named(label) ?? [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
  act(() => button.click());
}
function input(label: string, value: string) {
  const field = named(label);
  act(() => {
    field.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
}

it("composes a widget, moves a block with its settings, and keeps at least one block", () => {
  open();
  click("Add custom widget");
  expect(document.activeElement).toBe(named("Title"));
  input("Title", "Draft plan");
  input("Document metric", "characters");
  input("Block to add", "timer");
  click("Add block");
  expect(document.activeElement).toBe(named("Block 2 type"));
  input("Minutes", "45");
  click("Move block 2 (Countdown) up");
  expect(changes.at(-1)).toEqual([{
    title: "Draft plan", blocks: [{ kind: "timer", minutes: 45 }, { kind: "stat", metric: "characters" }],
  }]);
  click("Remove block 2 (Characters)");
  expect(named("Remove block 1 (Countdown)").disabled).toBe(true);
  input("Block 1 type", "sections");
  act(() => host.querySelector<HTMLInputElement>('[type="checkbox"]')!.click());
  expect(changes.at(-1)![0].blocks).toEqual([{ kind: "sections", chart: false }]);
});

it("adds independent presets, follows the open widget on reorder and removes the last widget", () => {
  open();
  click("Add Writing sprint widget");
  click("Add Writing sprint widget");
  input("Minutes", "12");
  const original = WIDGET_TEMPLATES.find((w) => w.title === "Writing sprint")!;
  expect(changes.at(-1)![0]).toEqual(original);
  expect(changes.at(-1)![1].blocks[0]).not.toBe(original.blocks[0]);
  click("Move widget 2 (Writing sprint) up");
  expect(named("Minutes").value).toBe("12");
  click("Remove widget 1 (Writing sprint)");
  expect(changes.at(-1)).toEqual([original]);
  click("Remove widget 1 (Writing sprint)");
  expect(changes.at(-1)).toEqual([]);
  expect(document.activeElement).toBe(named("Add custom widget"));
});

it("keeps invalid drafts out of the workspace and restores the last valid value on blur", () => {
  open([{ title: "Plan", blocks: [defaultBlock("text"), defaultBlock("timer"), defaultBlock("goal")] }]);
  for (const [label, value] of [["Title", "  "], ["Title", "a\u2028b"], ["Text", ""], ["Minutes", "181"],
    ["Target words", ""], ["Target words", "1.5"], ["Target words", "1000001"]]) {
    const field = named(label);
    const saved = field.value;
    input(label, value);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    act(() => field.blur());
    expect(field.value).toBe(saved);
  }
  expect(changes).toHaveLength(0);
  input("Text", "");
  input("Text", "What changed?\nWhy?");
  expect(changes.at(-1)![0].blocks[0]).toEqual({ kind: "text", text: "What changed?\nWhy?" });
});

it("offers no additions beyond either limit", () => {
  open(Array.from({ length: WIDGET_LIMITS.widgets }, () => ({
    title: "Plan", blocks: Array.from({ length: WIDGET_LIMITS.blocks }, () => defaultBlock("divider")),
  })));
  expect(named("Add custom widget")).toBeNull();
  expect(named("Block to add")).toBeNull();
  click("Remove block 1 (Divider)");
  expect(named("Block to add")).not.toBeNull();
  click("Remove widget 1 (Plan)");
  expect(named("Add custom widget")).not.toBeNull();
});
