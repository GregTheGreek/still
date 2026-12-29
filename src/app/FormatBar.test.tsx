// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEditor, type Editor } from "../editor/editor-handle";
import { DEFAULT_TOOLBAR, TOOLBAR_LABELS } from "../workspace/toolbar";
import { FormatBar } from "./FormatBar";

let editor: Editor;
let page: HTMLElement;
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  page = document.createElement("div");
  host = document.createElement("div");
  document.body.append(page, host);
  editor = createEditor(page);
  editor.setText("Writing\n", 1);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  editor.destroy();
  page.remove();
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function render(props: Partial<ComponentProps<typeof FormatBar>> = {}) {
  act(() => {
    root.render(<FormatBar editor={editor} typing={false} {...props}><footer>1 word</footer></FormatBar>);
  });
}

const bar = () => host.querySelector('[role="toolbar"]');
const shown = () => bar()?.getAttribute("aria-hidden") === "false";
const menu = () => host.querySelector('[role="menu"]');
const labels = () => [...host.querySelectorAll("button[aria-label]")].map((b) => b.getAttribute("aria-label"));
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const click = (label: string) => act(() => button(label).click());
const choose = (label: string) => act(() => [...menu()!.querySelectorAll("button")].find((b) => b.textContent.includes(label))!.click());
const move = (y: number) => act(() => { window.dispatchEvent(new MouseEvent("mousemove", { clientY: y })); });
const key = (key: string) => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });

describe("workspace formatting bar", () => {
  it("keeps the original commands and reveals only near the edge by default", () => {
    vi.useFakeTimers();
    const watch = vi.spyOn(editor, "onChange");
    render({ active: false });
    move(window.innerHeight);
    render();
    expect(DEFAULT_TOOLBAR).toEqual([
      "heading", "bold", "italic", "strike", "code", "link", "bullet-list", "ordered-list", "task-list", "quote", "footnote", "table",
    ]);
    expect(shown()).toBe(false);
    expect(bar()?.hasAttribute("inert")).toBe(true);
    expect(watch).not.toHaveBeenCalled();
    move(window.innerHeight - 20);
    expect(shown()).toBe(true);
    expect(labels()).toEqual(DEFAULT_TOOLBAR.map((name) => name === "table" ? "Insert Table" : TOOLBAR_LABELS[name]));
    expect(watch).toHaveBeenCalledTimes(1);
    move(0);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(shown()).toBe(false);
    move(window.innerHeight);
    click("Heading");
    render({ typing: true });
    expect(shown()).toBe(false);
    expect(menu()).toBeNull();
    render();
    expect(shown()).toBe(false);
  });

  it("previews hover, pins through typing, and leaves the statistics independent of the controls", () => {
    render({ preview: true });
    expect(shown()).toBe(true);
    render();
    expect(shown()).toBe(false);
    render({ mode: "pinned", typing: true });
    expect(shown()).toBe(true);
    const stats = host.querySelector("footer");
    const state = vi.spyOn(editor, "formatState");
    for (const props of [{ mode: "hidden" as const }, { items: [] }, { active: false }, { editor: null }]) {
      render({ mode: "pinned", preview: true, ...props });
      move(window.innerHeight);
      act(() => { editor.format("bold"); });
      expect(bar()).toBeNull();
      expect(host.querySelector("footer")).toBe(stats);
      expect(host.textContent).toBe("1 word");
    }
    expect(state).not.toHaveBeenCalled();
  });

  it("reorders both menus among the ordinary commands and follows the real editor selection", () => {
    render({ mode: "pinned", items: ["table", "bold", "heading", "bold"] });
    expect(labels()).toEqual(["Insert Table", "Bold", "Heading"]);
    click("Bold");
    expect(button("Bold").getAttribute("aria-pressed")).toBe("true");
    click("Heading");
    choose("Heading 2");
    expect(editor.markdown()).toBe("## Writing\n");
    expect(button("Heading").textContent).toBe("2");
    click("Insert Table");
    expect(menu()).toBeNull();
    expect(button("Heading").disabled).toBe(true);
    expect(button("Table").getAttribute("aria-haspopup")).toBe("menu");
    click("Table");
    choose("Add Row");
    expect(page.querySelectorAll("tr")).toHaveLength(3);
    click("Table");
    choose("Delete Table");
    expect(page.querySelector("table")).toBeNull();
    expect(button("Insert Table").hasAttribute("aria-haspopup")).toBe(false);
  });

  it("forgets a removed menu, an inactive tab, or a menu that no longer applies", () => {
    render({ mode: "pinned" });
    click("Heading");
    render({ mode: "pinned", items: ["table", "heading"] });
    expect(menu()).not.toBeNull();
    render({ mode: "pinned", items: ["table"] });
    render({ mode: "pinned" });
    expect(menu()).toBeNull();
    click("Insert Table");
    click("Table");
    render({ mode: "pinned", active: false });
    render({ mode: "pinned" });
    expect(menu()).toBeNull();
    click("Table");
    act(() => { editor.format("table-delete"); });
    expect(menu()).toBeNull();
    act(() => { editor.format("table"); });
    expect(button("Table").getAttribute("aria-expanded")).toBe("false");
    editor.setText("### Reloaded\n", 1);
    render({ mode: "pinned" });
    expect(button("Heading").textContent).toBe("3");
  });

  it("leaves the caret in the page for pointer clicks and dismisses on an outside click", () => {
    render({ mode: "pinned" });
    editor.focus();
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    button("Heading").dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    click("Heading");
    expect(document.activeElement).toBe(editor.view.dom);
    expect(menu()).not.toBeNull();
    act(() => { document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(menu()).toBeNull();
  });

  it("holds the hover bar for keyboard focus, skips disabled commands and returns focus on Escape", () => {
    vi.useFakeTimers();
    render({ items: ["bold", "link", "heading"] });
    move(window.innerHeight);
    expect(button("Link").disabled).toBe(true);
    act(() => button("Bold").focus());
    move(0);
    act(() => { vi.advanceTimersByTime(1100); });
    expect(shown()).toBe(true);
    key("ArrowRight");
    expect(document.activeElement).toBe(button("Heading"));
    key("ArrowDown");
    expect(document.activeElement?.getAttribute("role")).toBe("menuitemradio");
    key("ArrowUp");
    expect(document.activeElement?.textContent).toContain("Heading 3");
    key("Escape");
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(button("Heading"));
    key("Escape");
    expect(document.activeElement).toBe(editor.view.dom);
    expect(shown()).toBe(false);
  });
});
