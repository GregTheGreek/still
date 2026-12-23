import type { Node } from "prosemirror-model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type { Modes } from "./modes";
import { schema } from "./schema";

/**
 * The Style check (ARCHITECTURE.md §4): underlines from writer-rules, which
 * runs in Rust. It never changes the text; hovering an underline shows the
 * suggestion. Syntax Highlight (syntax-highlight.ts) runs on the same
 * paragraph scheduler.
 */

/** One finding, with offsets in Unicode scalar values into the text sent. */
export interface StyleFinding {
  label: string;
  start: number;
  end: number;
  suggestion: string | null;
  message: string;
}

export type CheckStyle = (text: string) => Promise<StyleFinding[]>;

/** Stands in for inline code and inline leaves, so rules never look inside them. */
const PLACEHOLDER = "￼";
const IDLE_MS = 1000;

const styleKey = new PluginKey<DecorationSet>("style-check");

/** A textblock's text as the rules read it, and each scalar's position. */
export function paragraphText(node: Node, start: number): { text: string; pos: number[] } {
  let text = "";
  const pos: number[] = [];
  node.forEach((child, offset) => {
    const at = start + offset;
    if (!child.isText) {
      text += child.type.name === "hard_break" ? "\n" : PLACEHOLDER;
      pos.push(at);
      return;
    }
    const code = schema.marks.code.isInSet(child.marks);
    let i = 0;
    for (const ch of child.text!) {
      text += code ? PLACEHOLDER : ch;
      pos.push(at + i);
      i += ch.length;
    }
  });
  pos.push(start + node.content.size);
  return { text, pos };
}

function flags(findings: StyleFinding[], pos: number[]): Decoration[] {
  return findings
    .filter((f) => f.start < f.end && f.end < pos.length)
    .map((f) => {
      const tip = f.suggestion ? `${f.label}: “${f.suggestion}”. ${f.message}` : `${f.label}. ${f.message}`;
      return Decoration.inline(pos[f.start], pos[f.end], {
        class: "style-flag",
        title: tip,
        "aria-description": tip,
      });
    });
}

/** Where each step of `tr` changed the document, in its final positions. */
function changedRanges(tr: Transaction): [number, number][] {
  const out: [number, number][] = [];
  tr.mapping.maps.forEach((map, i) => {
    const rest = tr.mapping.slice(i + 1);
    map.forEach((_a, _b, from, to) => out.push([rest.map(from, -1), rest.map(to, 1)]));
  });
  return out;
}

/** Starts of the paragraphs (textblocks with text) around each range. */
function textblocksIn(doc: Node, ranges: [number, number][]): number[] {
  const found = new Set<number>();
  for (const [from, to] of ranges) {
    doc.nodesBetween(Math.max(0, from - 1), Math.min(doc.content.size, to + 1), (node, pos) => {
      if (!node.isTextblock) return true;
      if (!node.type.spec.code) found.add(pos);
      return false;
    });
  }
  return [...found];
}

/** A check that runs in Rust one paragraph at a time and decorates what it finds. */
export interface ParagraphCheck<T> {
  key: PluginKey<DecorationSet>;
  on(): boolean;
  check(text: string): Promise<T[]>;
  decorate(found: T[], pos: number[]): Decoration[];
  /** Whether an edit leaves the rest of its paragraph's decorations in place
   *  until the paragraph is checked again; otherwise the paragraph loses them all. */
  keepWhileTyping?: boolean;
  /** Attributes for the editor's element. */
  attributes?(): Record<string, string>;
}

/** Turning the check on checks every paragraph; after that, only the
 *  paragraphs the writer changed, once typing pauses for a second. */
export function paragraphCheckPlugin<T>(c: ParagraphCheck<T>) {
  const { key } = c;
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set) {
        const meta = tr.getMeta(key) as { from: number; to: number; decos: Decoration[] } | "clear" | undefined;
        if (meta === "clear") return DecorationSet.empty;
        set = set.map(tr.mapping, tr.doc);
        if (tr.docChanged && c.keepWhileTyping) {
          // Only the words an edit touches lose their decorations.
          for (const [from, to] of changedRanges(tr)) set = set.remove(set.find(from, to).filter((d) => d.from < to && d.to > from));
        } else if (tr.docChanged) {
          // An edited paragraph loses its decorations until it is checked again.
          for (const start of textblocksIn(tr.doc, changedRanges(tr))) {
            set = set.remove(set.find(start, start + tr.doc.nodeAt(start)!.nodeSize));
          }
        }
        if (meta) set = set.remove(set.find(meta.from, meta.to)).add(tr.doc, meta.decos);
        return set;
      },
    },
    props: {
      decorations: (state) => key.getState(state),
      attributes: c.attributes,
    },
    view(view) {
      let on = c.on();
      let dirty: number[] = on ? textblocksIn(view.state.doc, [[0, view.state.doc.content.size]]) : [];
      let timer: ReturnType<typeof setTimeout> | null = null;
      let running = false;
      let destroyed = false;

      const schedule = (ms: number) => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void run(), ms);
      };

      // Checks the dirty paragraphs one at a time, dropping results for a
      // paragraph that changed while Rust was looking at it.
      const run = async () => {
        timer = null;
        if (running || destroyed) return;
        running = true;
        try {
          while (dirty.length && c.on() && !destroyed) {
            const start = dirty.shift()!;
            const node = view.state.doc.nodeAt(start);
            if (!node?.isTextblock || !node.textContent.trim()) continue;
            const { text, pos } = paragraphText(node, start + 1);
            let found: T[];
            try {
              found = await c.check(text);
            } catch {
              continue;
            }
            if (destroyed || !c.on() || view.state.doc.nodeAt(start) !== node) continue;
            view.dispatch(
              view.state.tr.setMeta(key, { from: start, to: start + node.nodeSize, decos: c.decorate(found, pos) }).setMeta("addToHistory", false),
            );
          }
        } finally {
          running = false;
          if (dirty.length && c.on() && !destroyed) schedule(IDLE_MS);
        }
      };

      if (on) schedule(0);
      return {
        update(view, prev: EditorState) {
          const nowOn = c.on();
          if (nowOn !== on) {
            on = nowOn;
            if (!on) {
              dirty = [];
              if (timer) clearTimeout(timer);
              view.dispatch(view.state.tr.setMeta(key, "clear"));
              return;
            }
            dirty = textblocksIn(view.state.doc, [[0, view.state.doc.content.size]]);
            schedule(0);
            return;
          }
          if (!on || view.state.doc === prev.doc) return;
          // A paragraph edited since the last check, wherever the caret is now.
          const lastTr = lastTransaction.get(view);
          if (lastTr) {
            dirty = dirty.map((p) => lastTr.mapping.map(p));
            for (const p of textblocksIn(view.state.doc, changedRanges(lastTr))) if (!dirty.includes(p)) dirty.push(p);
          }
          schedule(IDLE_MS);
        },
        destroy() {
          destroyed = true;
          if (timer) clearTimeout(timer);
        },
      };
    },
  });
}

export function styleCheckPlugin(modes: () => Modes, check: CheckStyle) {
  return paragraphCheckPlugin({ key: styleKey, on: () => modes().styleCheck, check, decorate: flags });
}

/** The transaction each view applied last, so the plugin view can see what
 *  changed. Set by the editor's dispatch. */
export const lastTransaction = new WeakMap<EditorView, Transaction>();
