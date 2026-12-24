// The timing pattern (debounce per pause, a check before acting, a 30-second
// backoff after failures) follows Textus's grammar-check-plugin.ts and
// debounced-task.ts (https://github.com/CatVinci-Studio/Textus, commit e25b701);
// the code is Still's own.

/** Decides when a block has settled and hands it to the scheduler
 *  (ARCHITECTURE.md, section 8). No network here: `submit` is `ai_submit`. */

import type { Node as ProseNode } from "prosemirror-model";
import type { Transaction } from "prosemirror-state";
import type { Block, EditorHandle } from "../editor/editor-handle";
import type { ReviewContext, ReviewRequest } from "../platform/commands";

export const SENTENCE_PAUSE_MS = 2000;
export const PARAGRAPH_PAUSE_MS = 6000;
export const FAILURE_BACKOFF_MS = 30_000;
const MIN_WORDS = 8;
/** Blocks never reviewed: their words aren't prose. */
const SKIPPED = new Set(["heading", "code_block", "source_block", "table", "footnote_def", "horizontal_rule", "image"]);
/** A sentence's end, optionally closed by a quote or bracket, at the caret. */
const SENTENCE_END = /[.?!…]["'”’)\]]?$/;

export interface TriggerOptions {
  editor: EditorHandle;
  title: () => string;
  submit: (block: Block, trigger: ReviewRequest["trigger"], context: ReviewContext) => Promise<void>;
  /** A settled block that wasn't sent, and why: for the activity log. */
  onSkip?: (text: string, reason: string) => void;
  /** The window is in front and visible. */
  active?: () => boolean;
  now?: () => number;
}

/** The two blocks before `index`, the one after, the document's title and
 *  the headings above it: what a review or a proposal is sent with. */
export function reviewContext(doc: ProseNode, blocks: Block[], index: number, title: string): ReviewContext {
  const headingPath: string[] = [];
  const levels: number[] = [];
  for (let i = 0; i < index && i < doc.childCount; i++) {
    const node = doc.child(i);
    if (node.type.name !== "heading") continue;
    const level = Number(node.attrs.level ?? 1);
    while (levels.length && levels[levels.length - 1] >= level) {
      levels.pop();
      headingPath.pop();
    }
    levels.push(level);
    headingPath.push(node.textContent);
  }
  return {
    title,
    headingPath,
    before: blocks.slice(Math.max(0, index - 2), index).map((b) => b.markdown),
    after: blocks.slice(index + 1, index + 2).map((b) => b.markdown),
  };
}

const wordCount = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/** The top-level block holding `pos`: its start, or null outside any. */
function blockStartAt(doc: ProseNode, pos: number): number | null {
  if (doc.childCount === 0) return null;
  const $pos = doc.resolve(Math.min(Math.max(pos, 0), doc.content.size));
  if ($pos.depth === 0) return null;
  return $pos.before(1);
}

export class AmbientTrigger {
  /** A position inside the block edited since its last review, mapped
   *  through every change; null when nothing waits. */
  private edited: number | null = null;
  private sentenceTimer: ReturnType<typeof setTimeout> | undefined;
  private pauseTimer: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;
  private pausedUntil = 0;
  private readonly unlisten: () => void;
  private readonly now: () => number;
  private readonly active: () => boolean;

  constructor(private readonly opts: TriggerOptions) {
    this.now = opts.now ?? Date.now;
    this.active = opts.active ?? (() => document.visibilityState === "visible" && document.hasFocus());
    this.unlisten = opts.editor.onChange((tr) => this.onTransaction(tr));
  }

  stop() {
    this.unlisten();
    clearTimeout(this.sentenceTimer);
    clearTimeout(this.pauseTimer);
  }

  private onTransaction(tr: Transaction) {
    const { view } = this.opts.editor;
    const doc = tr.doc;
    const head = tr.selection.head;
    const caretBlock = blockStartAt(doc, head);
    if (this.edited !== null && tr.docChanged) this.edited = tr.mapping.map(this.edited, -1);
    const editedBlock = this.edited === null ? null : blockStartAt(doc, this.edited);

    // The caret left an edited block (Enter at its end, arrows, a click).
    if (editedBlock !== null && caretBlock !== editedBlock) {
      this.edited = null;
      this.clearTimers();
      this.fire(editedBlock, "paragraph");
    }
    if (!tr.docChanged || caretBlock === null || view.composing) return;

    this.edited = caretBlock + 1;
    const mySeq = ++this.seq;
    clearTimeout(this.pauseTimer);
    this.pauseTimer = setTimeout(() => this.onPause(mySeq, "paragraph"), PARAGRAPH_PAUSE_MS);
    clearTimeout(this.sentenceTimer);
    const typed = doc.textBetween(Math.max(caretBlock + 1, head - 2), head);
    if (SENTENCE_END.test(typed))
      this.sentenceTimer = setTimeout(() => this.onPause(mySeq, "sentence"), SENTENCE_PAUSE_MS);
  }

  private onPause(mySeq: number, trigger: "sentence" | "paragraph") {
    // A later edit superseded this pause.
    if (mySeq !== this.seq || this.edited === null) return;
    const doc = this.opts.editor.view.state.doc;
    const start = blockStartAt(doc, this.edited);
    if (start === null) return;
    if (trigger === "paragraph") this.edited = null;
    this.fire(start, trigger);
  }

  private clearTimers() {
    clearTimeout(this.sentenceTimer);
    clearTimeout(this.pauseTimer);
    this.seq++;
  }

  /** Sends the block at `start` when nothing rules it out. */
  private fire(start: number, trigger: "sentence" | "paragraph") {
    const { editor } = this.opts;
    const { view } = editor;
    const { state } = view;
    if (view.composing) return;
    const node = state.doc.nodeAt(start);
    if (!node) return;
    const why =
      this.now() < this.pausedUntil
        ? "paused after a failed submit"
        : !state.selection.empty
          ? "text is selected"
          : !this.active()
            ? "window is in the background"
            : SKIPPED.has(node.type.name)
              ? `${node.type.name.replace("_", " ")}s aren't reviewed`
              : wordCount(node.textContent) < MIN_WORDS
                ? `under ${MIN_WORDS} words`
                : null;
    if (why) return this.opts.onSkip?.(node.textContent, why);
    const blocks = editor.blocks();
    const index = blocks.findIndex((b) => b.from === start);
    if (index === -1) return;
    const context = reviewContext(state.doc, blocks, index, this.opts.title());
    this.opts.submit(blocks[index], trigger, context).catch(() => {
      this.pausedUntil = this.now() + FAILURE_BACKOFF_MS;
    });
  }
}
