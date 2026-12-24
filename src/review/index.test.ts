// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { startReview, type ReviewSession } from "./index";
import { fakeBackend } from "./fake-ai";
import { testEditor } from "./test-editor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = "/Users/greg/Still/Essay.md";
const TEXT = "# Essay\n\nSmokers are three times more likely to develop a chronic cough than other people.\n";

let session: ReviewSession | null = null;
afterEach(() => {
  act(() => session?.stop());
  session = null;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

async function setup(research = false) {
  vi.useFakeTimers();
  const editor = testEditor(TEXT);
  const backend = fakeBackend();
  session = await act(() => startReview({ editor, doc: () => DOC, title: () => "Essay", ambient: false, research, backend }));
  return { editor, backend };
}

// happy-dom lays nothing out, so the margin has no room and shows dots:
// a card is its dot until opened.
const cards = () => [...document.querySelectorAll(".review-host article, .review-host .review-dot")];
const openCard = () => act(() => (document.querySelector(".review-dot") as HTMLElement | null)?.click());
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === label)!;

describe("review session", () => {
  it("places a reviewed paragraph's card on its words", async () => {
    const { editor } = await setup();
    editor.caret(editor.blocks()[1].from + 3);
    act(() => session!.action("ai-review"));
    await act(() => vi.advanceTimersByTimeAsync(1500));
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
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Do cats dream?");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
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
