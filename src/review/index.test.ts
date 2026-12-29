// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TextSelection } from "prosemirror-state";
import { isMac } from "../platform/system";
import { startReview, type ReviewSession } from "./index";
import { fakeBackend } from "./fake-ai";
import { testEditor } from "./test-editor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = "/Users/greg/Still/Essay.md";
const TEXT = "# Essay\n\nSmokers are three times more likely to develop a chronic cough than other people.\n";

let session: ReviewSession | null = null;
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  session?.stop();
  session = null;
  document.body.innerHTML = "";
  localStorage.removeItem("still.reviewActivity");
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function setup(research = false) {
  vi.useFakeTimers();
  const editor = testEditor(TEXT);
  const backend = fakeBackend();
  const onPanelOpen = vi.fn();
  session = await startReview({ editor, doc: () => DOC, title: () => "Essay", ambient: false, research, backend, onPanelOpen });
  const main = document.createElement("main");
  const page = document.createElement("div");
  page.dataset.workspacePage = "";
  page.append(editor.view.dom.parentElement!);
  document.body.append(page, main);
  root = createRoot(main);
  act(() => root!.render(session!.ui));
  return { editor, backend, main, page, onPanelOpen };
}

// happy-dom lays nothing out, so the margin has no room and shows dots:
// a card is its dot until opened.
const cards = () => [...document.querySelectorAll(".review-host article, .review-host .review-dot")];
const openCard = () => act(() => (document.querySelector(".review-dot") as HTMLElement | null)?.click());
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === label)!;

const mod = isMac ? { metaKey: true } : { ctrlKey: true };
const press = (target: EventTarget, init: KeyboardEventInit) =>
  act(() => void target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })));
function typeIn(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("review session", () => {
  it("retains both drafts while unmounted, without capturing shortcuts or stealing focus from Customize", async () => {
    const { editor, backend, main } = await setup(true);
    const submit = vi.spyOn(backend.commands, "submit").mockResolvedValue(undefined);
    const { view } = editor;
    const from = editor.blocks()[1].from + 1;
    act(() => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, from + 7))));
    press(window, { ...mod, shiftKey: true, key: "E" });
    const panel = () => main.querySelector(':scope > aside[data-workspace-panel="research"]');
    const instruction = () => main.querySelector<HTMLInputElement>("[data-review-prompt] input")!;
    expect(panel()?.querySelector("textarea")?.value).toBe("Smokers");
    typeIn(panel()!.querySelector("textarea")!, "Compare figures");
    press(window, { ...mod, key: "j" });
    typeIn(instruction(), "Keep my voice");
    expect(document.activeElement).toBe(instruction());
    expect(view.dom.parentElement!.querySelector(".review-host")).not.toBeNull();

    act(() => root!.render(null));
    expect(document.querySelector(".review-host, [data-review-prompt], aside")).toBeNull();
    const review = { ...mod, shiftKey: true, key: "R" };
    press(window, review);
    press(window, { ...mod, key: "[" });
    expect(session!.research.isOpen()).toBe(true);
    expect(submit).not.toHaveBeenCalled();

    const customize = document.createElement("div");
    customize.dataset.customize = "";
    const field = document.createElement("input");
    customize.append(field);
    document.body.append(customize);
    field.focus();
    act(() => root!.render(session!.ui));
    press(field, review);
    press(field, { ...mod, key: "[" });
    expect(document.activeElement).toBe(field);
    expect(submit).not.toHaveBeenCalled();
    expect(panel()?.querySelector("textarea")?.value).toBe("Compare figures");
    expect(instruction().value).toBe("Keep my voice");
    press(view.dom, review);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("doesn't reject a pending edit on Escape in another prompt, or accept it when submitting a question", async () => {
    const { editor, main } = await setup(true);
    const { view } = editor;
    const from = editor.blocks()[1].from + 1;
    act(() => {
      editor.caret(from);
      editor.type("very ");
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, from + 12)));
      session!.action("ai-propose");
    });
    act(() => button("Tighten").click());
    await act(() => vi.advanceTimersByTimeAsync(1000));
    const proposed = () => main.querySelector('[aria-label="Proposed edit"]');
    expect(proposed()).not.toBeNull();
    act(() => session!.action("ai-propose"));
    press(main.querySelector("input")!, { key: "Escape" });
    expect(main.querySelector("input")).toBeNull();
    expect(proposed()).not.toBeNull();
    act(() => session!.action("ai-research"));
    const question = main.querySelector("textarea")!;
    typeIn(question, "How often?");
    press(question, { ...mod, key: "Enter" });
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(main.querySelector("h2")?.textContent).toBe("How often?");
    expect(proposed()).not.toBeNull();
    expect(editor.markdown()).toContain("very Smokers");
    press(main.querySelector("aside")!, { key: "Escape" });
    expect(proposed()).toBeNull();
    expect(main.querySelector("h2")?.textContent).toBe("How often?");
  });

  it("reserves one panel immediately and ignores late results after Practice or a newer question takes over", async () => {
    const { backend, main, page, onPanelOpen } = await setup(true);
    const { research } = session!;
    const visibility: boolean[] = [];
    const unsubscribe = research.subscribe(() => visibility.push(research.isOpen()));
    let finish!: () => void;
    vi.spyOn(backend.commands, "researchList").mockImplementation(() => new Promise((resolve) => { finish = () => resolve([]); }));
    act(() => session!.action("ai-past-research"));
    expect(onPanelOpen).toHaveBeenCalledTimes(1);
    act(() => session!.setPracticeOpen(true));
    await act(async () => finish());
    expect(main.querySelector("aside")).toBeNull();
    expect(onPanelOpen).toHaveBeenCalledTimes(1);

    act(() => session!.action("ai-past-research"));
    act(() => session!.setPracticeOpen(false));
    act(() => session!.action("ai-research"));
    typeIn(main.querySelector("textarea")!, "Newer");
    await act(async () => finish());
    expect(main.querySelector("textarea")?.value).toBe("Newer");
    act(() => session!.action("ai-review-activity"));
    expect(main.querySelector("aside")).toBeNull();
    expect(page.querySelector("[role=log]")).not.toBeNull();
    expect(page.querySelector('button[aria-label$="Review activity"]')).not.toBeNull();
    act(() => session!.action("ai-research"));
    expect(page.querySelector("[role=log]")).toBeNull();
    expect(main.querySelector("textarea")?.value).toBe("Newer");
    unsubscribe();
    expect(visibility).toEqual([true, false, true, false, true]);
  });

  it("fits cards only inside the scroller and restores the editor's styles on unmount", async () => {
    const { editor } = await setup();
    const column = editor.view.dom.parentElement!;
    const page = document.createElement("div");
    page.className = "page-scroller";
    document.body.append(page);
    page.append(column);
    const observe = vi.spyOn(ResizeObserver.prototype, "observe");
    const disconnect = vi.spyOn(ResizeObserver.prototype, "disconnect");
    let left = 280;
    vi.spyOn(page, "getBoundingClientRect").mockImplementation(() => new DOMRect(left, 0, 1254 - left, 450));
    vi.spyOn(column, "getBoundingClientRect").mockImplementation(() => {
      const x = parseFloat(column.style.transform.replace("translateX(", "")) || 0;
      return new DOMRect(500 + x, 0, 490, 450);
    });
    editor.caret(editor.blocks()[1].from + 3);
    act(() => session!.action("ai-review"));
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(observe).toHaveBeenCalledWith(page);
    expect(column.style.transform).toBe("translateX(-60px)");
    left = 460;
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(column.querySelector(".review-dot")).not.toBeNull();
    expect(column.style.transform).toBe("");
    left = 280;
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(column.style.transform).toBe("translateX(-60px)");
    disconnect.mockClear();
    act(() => root!.render(null));
    expect(disconnect).toHaveBeenCalled();
    expect(column.style.transform).toBe("");
    expect(column.style.transition).toBe("");
  });

  it("doesn't install a late backend on a closed tab", async () => {
    const editor = testEditor(TEXT);
    const backend = fakeBackend();
    const unlisten = vi.fn();
    const controller = new AbortController();
    const addPlugin = vi.spyOn(editor, "addPlugin");
    vi.spyOn(backend, "onEvent").mockResolvedValue(unlisten);
    const starting = startReview({ editor, doc: () => DOC, title: () => "Essay", ambient: false, research: false, backend, signal: controller.signal });
    controller.abort();
    editor.view.destroy();
    await expect(starting).rejects.toMatchObject({ name: "AbortError" });
    expect(unlisten).toHaveBeenCalledTimes(1);
    expect(addPlugin).not.toHaveBeenCalled();
  });

  it("places a reviewed paragraph's card on its words even when it arrives in the background", async () => {
    const { editor } = await setup();
    editor.caret(editor.blocks()[1].from + 3);
    act(() => session!.action("ai-review"));
    act(() => root!.render(null));
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(cards()).toHaveLength(0);
    act(() => root!.render(session!.ui));
    expect(cards()).toHaveLength(1);
    openCard();
    const card = document.querySelector(".review-host article")!;
    expect(card.textContent).toContain("Needs evidence");
    // Hovering the card underlines its words.
    act(() => card.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(document.querySelector(".review-anchor-hot")?.textContent).toBe("three times more likely");
  });

  it("asks to remember after repeated dismissals across documents, and saves the answer", async () => {
    const { editor, backend } = await setup();
    await backend.commands.record("/other.md", [
      { reviewer: "claims", kind: "statistic", decision: "dismiss" },
      { reviewer: "claims", kind: "statistic", decision: "dismiss" },
    ]);
    editor.caret(editor.blocks()[1].from + 3);
    act(() => session!.action("ai-review"));
    await act(() => vi.advanceTimersByTimeAsync(1500));
    openCard();
    await act(async () => button("Dismiss").click());
    expect(cards()).toHaveLength(0);
    expect(document.body.textContent).toContain("Stop flagging this kind of thing?");
    await act(async () => button("Yes").click());
    const memories = await backend.commands.memoryList();
    expect(memories.map((m) => m.preview)).toContain("Don't comment on statistic in my writing (Needs evidence).");
    expect(document.body.textContent).not.toContain("Stop flagging this kind of thing?");
  });

  it("steps back from a research run to the list of runs, then to the text", async () => {
    await setup(true);
    const panel = () => document.querySelector("aside[aria-label=Research]");
    const key = (init: KeyboardEventInit) =>
      act(async () => void panel()!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init })));
    act(() => session!.action("ai-research"));
    const field = document.querySelector("textarea")!;
    typeIn(field, "Do cats dream?");
    await act(async () => button("Research").click());
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(panel()!.querySelector("h2")?.textContent).toBe("Do cats dream?");

    await key({ key: "Escape" });
    expect(panel()!.textContent).toContain("Do cats dream?");
    expect(panel()!.querySelector("h2")).toBeNull();
    await act(async () => panel()!.querySelector<HTMLButtonElement>("li button")!.click());
    expect(panel()!.querySelector("h2")?.textContent).toBe("Do cats dream?");
    await key({ key: "[", metaKey: true });
    expect(panel()!.querySelector("h2")).toBeNull();

    // From the list, a new question; Escape there goes back to the text.
    await act(async () => button("New question").click());
    expect(panel()!.querySelector("textarea")).not.toBeNull();
    await key({ key: "Escape" });
    expect(panel()).toBeNull();

    // Research again, after a run was open, asks a new question.
    await act(async () => session!.action("ai-past-research"));
    await act(async () => panel()!.querySelector<HTMLButtonElement>("li button")!.click());
    act(() => session!.action("ai-research"));
    expect(panel()!.querySelector("h2")).toBeNull();
    expect(panel()!.querySelector("textarea")).not.toBeNull();
  });
});
