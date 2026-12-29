// @vitest-environment happy-dom
import { TextSelection } from "prosemirror-state";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEditor, type Editor } from "../editor/editor-handle";
import { Widgets } from "./WidgetView";
import { validateWidgets, type Widget, type WidgetBlock } from "./widgets";

let page: HTMLDivElement;
let host: HTMLDivElement;
let root: Root;
let editor: Editor;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  page = document.createElement("div");
  host = document.createElement("div");
  document.body.append(page, host);
  root = createRoot(host);
  editor = createEditor(page);
});

afterEach(() => {
  act(() => root.unmount());
  editor.destroy();
  page.remove();
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function show(widgets: Widget[], active = true, source: Editor | null = editor) {
  act(() => root.render(<Widgets widgets={widgets} active={active} editor={source} />));
}
const draft = (...blocks: WidgetBlock[]): Widget[] => [{ title: "Draft", blocks }];
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const insert = (text: string, pos = 1) => act(() => editor.view.dispatch(editor.view.state.tr.insertText(text, pos)));
const progress = () => host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow");
const values = () => [...host.querySelectorAll("dd")].map((el) => el.textContent);
function select(from: number, to: number) {
  const { view } = editor;
  act(() => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to))));
}
function click(label: string) {
  const button = [...host.querySelectorAll("button")].find((el) => el.textContent === label)!;
  act(() => button.click());
}

describe("document counts in the dock", () => {
  it("shares the cached counts with the status line, never counting just the selection", () => {
    editor.setText("one **two** 雨\n", 1);
    const counts = editor.documentStats();
    expect(counts).toBe(editor.stats());
    expect(counts).toEqual({ words: 3, characters: 7, minutes: 1, selection: false });
    show(draft({ kind: "stat", metric: "minutes" }, { kind: "stat", metric: "words" }, { kind: "goal", target: 4 }, { kind: "stat", metric: "characters" }));
    select(1, 4);
    expect(editor.stats()).toMatchObject({ words: 1, selection: true });
    expect(editor.documentStats()).toBe(counts);
    expect(values()).toEqual(["1 min", "3", "7"]);
    expect(progress()).toBe("3");
    insert("a new ");
    expect(editor.documentStats().words).toBe(5);
    expect(progress()).toBe("4");
    expect(host.textContent).toContain("Goal reached");
  });

  it("counts a long edit once typing pauses, even if other readers keep asking", () => {
    editor.setText("word ".repeat(5001), 1);
    show(draft({ kind: "goal", target: 10_000 }));
    const cached = editor.documentStats();
    insert("new ");
    advance(700);
    insert("more ");
    advance(800);
    expect(editor.stats()).toBe(cached);
    select(1, 5);
    expect(editor.documentStats()).toBe(cached);
    expect(progress()).toBe("5001");
    advance(200);
    expect(progress()).toBe("5003");
    expect(editor.stats().words).toBe(1);
    insert("later ");
    act(() => editor.setText("short file", 1));
    expect(progress()).toBe("2");
    advance(1200);
    expect(editor.documentStats().words).toBe(2);
  });
});

it("renders ordered cards and blocks, including markup and links only as inert text", () => {
  const title = '<img src="file:///private">';
  const text = '<script>bad()</script>\n[open](javascript:bad()) {{document}}';
  show(validateWidgets([
    { title, blocks: [{ kind: "text", text }, { kind: "divider" }, { kind: "text", text: "Second" }] },
    { title: "Other", blocks: [{ kind: "stat", metric: "words" }] },
  ]), true, null);
  expect([...host.querySelectorAll("h3")].map((h) => h.textContent)).toEqual([title, "Other"]);
  expect([...host.querySelectorAll("p")].map((p) => p.textContent)).toEqual([text, "Second"]);
  expect(host.querySelector("hr")).not.toBeNull();
  expect(host.querySelector("img,script,style,a,iframe")).toBeNull();
});

it("shares heading counts, refreshes only on idle and resolves jumps against the live outline", () => {
  editor.setText("Intro.\n\n# One\n\nSnow and *rain*.\n\n## Two\n\n- 雪\n- 雨\n", 0);
  const items = editor.sections();
  expect(editor.sections()).toBe(items);
  expect(items.map(({ text, words }) => [text, words])).toEqual([["One", 3], ["Two", 2]]);
  const read = vi.spyOn(editor, "sections");
  show(draft({ kind: "sections", chart: true }, { kind: "sections", chart: false }));
  const [chart, plain] = host.querySelectorAll("nav");
  expect(chart.querySelectorAll("[aria-hidden]")).toHaveLength(2);
  expect(plain.querySelector("[aria-hidden]")).toBeNull();
  const jump = () => act(() => chart.querySelector<HTMLButtonElement>('[title="Two"]')!.click());
  insert("Changed ");
  insert("again ");
  advance(400);
  expect(read).toHaveBeenCalledTimes(1);
  jump();
  expect(editor.caret()).toBe(editor.outline()[1].pos + 1);
  advance(100);
  expect(read).toHaveBeenCalledTimes(2);
  expect(chart.querySelector("[aria-current]")?.getAttribute("title")).toBe("Two");
  const { view } = editor;
  act(() => view.dispatch(view.state.tr.delete(editor.outline()[1].pos, view.state.doc.content.size)));
  const caret = editor.caret();
  jump(); // stale button: its heading has gone
  expect(editor.caret()).toBe(caret);
  advance(500);
  expect(plain.querySelector('[title="Two"]')).toBeNull();
});

it("pages long outlines without changing how section bars are scaled", () => {
  const chapters = Array.from({ length: 41 }, (_, i) => `# Chapter ${i + 1}\n\n${i === 40 ? "Two words" : "One"}`);
  editor.setText(chapters.join("\n\n"), 0);
  show(draft({ kind: "sections", chart: true }));
  expect(host.querySelectorAll("button[title]")).toHaveLength(40);
  expect(host.querySelector<HTMLElement>("[aria-hidden] span")!.style.width).toBe("50%");
  click("Show more");
  expect(host.querySelectorAll("button[title]")).toHaveLength(41);
});

it("doesn't read or walk hidden documents; the loaded file is not a session gain", () => {
  const widgets = draft({ kind: "session" }, { kind: "sections", chart: false });
  const counts = vi.spyOn(editor, "documentStats");
  const sections = vi.spyOn(editor, "sections");
  show(widgets, false);
  act(() => editor.setText("one two", 1));
  insert("zero ");
  advance(60_000);
  expect(counts).not.toHaveBeenCalled();
  expect(sections).not.toHaveBeenCalled();
  show(widgets);
  expect(values()).toEqual(["0 min", "0"]);
  act(() => editor.setText("reloaded from the disk", 1));
  expect(values()).toEqual(["0 min", "0"]);
  insert("new ");
  show(widgets, false);
  advance(59_000);
  show(widgets);
  advance(1000);
  expect(values()).toEqual(["1 min", "+1"]);
  click("Reset session");
  expect(values()).toEqual(["0 min", "0"]);
  act(() => { editor.undo(); });
  expect(values()).toEqual(["0 min", "-1"]);
});

it("runs and pauses a local countdown across tab changes without ticking in a hidden tab", () => {
  const widgets = draft({ kind: "timer", minutes: 1 });
  const time = () => host.querySelector('[role="timer"]')?.textContent;
  const stats = vi.spyOn(editor, "documentStats");
  show(widgets);
  click("Start");
  click("Pause");
  click("Resume");
  advance(9000);
  expect(time()).toBe("00:51");
  show(widgets, false);
  advance(21_000);
  expect(time()).toBe("00:51");
  show(widgets);
  expect(time()).toBe("00:30");
  click("Pause");
  advance(60_000);
  expect(time()).toBe("00:30");
  click("Resume");
  show(widgets, false);
  advance(30_000);
  show(widgets);
  expect(time()).toBe("00:00");
  expect(host.textContent).toContain("Time’s up");
  click("Reset");
  expect(time()).toBe("01:00");
  click("Start");
  show(draft({ kind: "timer", minutes: 3 }));
  expect(time()).toBe("03:00");
  expect(stats).not.toHaveBeenCalled();
});
