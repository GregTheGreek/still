// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AmbientTrigger, FAILURE_BACKOFF_MS, PARAGRAPH_PAUSE_MS, SENTENCE_PAUSE_MS } from "./ambient-trigger";
import { testEditor } from "./test-editor";

const LONG = "The committee met on Tuesday and argued about the budget for hours";
const DOC = `# Title\n\n## Part one\n\n${LONG}\n\nSecond paragraph stays here.\n`;

function setup(markdown = DOC) {
  const editor = testEditor(markdown);
  const calls: { kind: string; trigger: string; text: string; headings: string[] }[] = [];
  const result = { fail: false };
  const skips: string[] = [];
  const trigger = new AmbientTrigger({
    editor,
    title: () => "Essay",
    active: () => true,
    submit: async (block, t, context) => {
      calls.push({ kind: block.kind, trigger: t, text: block.markdown.trim(), headings: context.headingPath });
      if (result.fail) throw new Error("offline");
    },
    onSkip: (_text, why) => skips.push(why),
  });
  // The end of the long paragraph (the third block).
  const para = editor.blocks()[2];
  editor.caret(para.to - 1);
  return { editor, calls, skips, trigger, result, para };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("ambient trigger", () => {
  it("sends a sentence two seconds after it ends, then the paragraph after six", () => {
    const { editor, calls } = setup();
    editor.type(".");
    vi.advanceTimersByTime(SENTENCE_PAUSE_MS - 1);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(calls).toEqual([{ kind: "paragraph", trigger: "sentence", text: `${LONG}.`, headings: ["Title", "Part one"] }]);
    vi.advanceTimersByTime(PARAGRAPH_PAUSE_MS);
    expect(calls.map((c) => c.trigger)).toEqual(["sentence", "paragraph"]);
  });

  it("lets more typing supersede a pause", () => {
    const { editor, calls } = setup();
    editor.type(".");
    vi.advanceTimersByTime(SENTENCE_PAUSE_MS - 500);
    editor.type(" And");
    vi.advanceTimersByTime(SENTENCE_PAUSE_MS);
    expect(calls).toEqual([]);
  });

  it("sends the paragraph at once when the caret leaves it", () => {
    const { editor, calls } = setup();
    editor.type(" too");
    editor.caret(editor.blocks()[3].from + 1);
    expect(calls.map((c) => c.trigger)).toEqual(["paragraph"]);
    // Nothing more once the timers run out: it was already sent.
    vi.advanceTimersByTime(PARAGRAPH_PAUSE_MS * 2);
    expect(calls).toHaveLength(1);
  });

  it("skips headings and short blocks, and says why", () => {
    const { editor, calls, skips } = setup();
    editor.caret(editor.blocks()[0].to - 1);
    editor.type(" again and again and again and again and again.");
    editor.caret(editor.blocks()[3].to - 1);
    editor.type(" Short.");
    vi.advanceTimersByTime(PARAGRAPH_PAUSE_MS);
    expect(calls).toEqual([]);
    // The sentence pause and then the paragraph pause each consider the short block.
    expect(skips).toEqual(["headings aren't reviewed", "under 8 words", "under 8 words"]);
  });

  it("backs off for thirty seconds after a failure", async () => {
    const { editor, calls, result } = setup();
    result.fail = true;
    editor.type(".");
    await vi.advanceTimersByTimeAsync(SENTENCE_PAUSE_MS);
    result.fail = false;
    editor.type(" More words.");
    await vi.advanceTimersByTimeAsync(PARAGRAPH_PAUSE_MS);
    expect(calls).toHaveLength(1);
    vi.advanceTimersByTime(FAILURE_BACKOFF_MS);
    editor.type(" Again.");
    await vi.advanceTimersByTimeAsync(SENTENCE_PAUSE_MS);
    expect(calls).toHaveLength(2);
  });
});
