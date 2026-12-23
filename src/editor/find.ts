import type { Node } from "prosemirror-model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";

/**
 * Find and replace in the open document. Matching is plain text, ignores
 * case unless asked to match it, and treats straight and curly quotes alike, since smart punctuation
 * turns typed quotes curly. A match never spans two blocks. The current
 * match is the one the selection covers, so the caret and the find bar
 * never disagree.
 */

export interface Match {
  from: number;
  to: number;
}

interface FindState {
  query: string;
  matchCase: boolean;
  matches: Match[];
  decorations: DecorationSet;
}

const findKey = new PluginKey<FindState>("find");
const SET_QUERY = "find-query";

/** Folds a string for matching without changing its length. */
function fold(text: string, matchCase: boolean): string {
  let out = text;
  if (!matchCase) {
    out = "";
    for (const ch of text) {
      const lower = ch.toLowerCase();
      out += lower.length === ch.length ? lower : ch;
    }
  }
  return out.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
}

/** Every match of `query` in `doc`, in document order. */
export function findMatches(doc: Node, query: string, matchCase = false): Match[] {
  const needle = fold(query, matchCase);
  if (!needle) return [];
  const out: Match[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // A text node's characters line up with positions; any other inline
    // node takes one position, so one placeholder keeps them in step.
    let text = "";
    node.forEach((child) => (text += child.isText ? child.text! : "￼"));
    const hay = fold(text, matchCase);
    for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length))
      out.push({ from: pos + 1 + i, to: pos + 1 + i + needle.length });
    return false;
  });
  return out;
}

function decorate(doc: Node, matches: Match[], selection: { from: number; to: number }): DecorationSet {
  return DecorationSet.create(
    doc,
    matches.map((m) =>
      Decoration.inline(m.from, m.to, {
        class: m.from === selection.from && m.to === selection.to ? "find-match find-current" : "find-match",
      }),
    ),
  );
}

export const findPlugin = new Plugin<FindState>({
  key: findKey,
  state: {
    init: () => ({ query: "", matchCase: false, matches: [], decorations: DecorationSet.empty }),
    apply(tr: Transaction, prev: FindState, _old: EditorState, state: EditorState): FindState {
      const set: { query: string; matchCase: boolean } | undefined = tr.getMeta(SET_QUERY);
      if (set === undefined && !prev.query) return prev;
      const { query, matchCase } = set ?? prev;
      const matches = set !== undefined || tr.docChanged ? findMatches(state.doc, query, matchCase) : prev.matches;
      if (matches === prev.matches && !tr.selectionSet) return prev;
      return { query, matchCase, matches, decorations: decorate(state.doc, matches, state.selection) };
    },
  },
  props: {
    decorations: (state) => findKey.getState(state)?.decorations,
  },
});

/** The query, its matches, and which one the selection covers (-1 for none). */
export function findStatus(state: EditorState): { query: string; count: number; current: number } {
  const s = findKey.getState(state);
  if (!s) return { query: "", count: 0, current: -1 };
  const { from, to } = state.selection;
  return { query: s.query, count: s.matches.length, current: s.matches.findIndex((m) => m.from === from && m.to === to) };
}

function select(view: EditorView, tr: Transaction, m: Match | undefined) {
  if (m) tr.setSelection(TextSelection.create(tr.doc, m.from, m.to)).scrollIntoView();
  view.dispatch(tr);
}

/** Searches for `query` and selects the first match at or after the selection's start. */
export function setQuery(view: EditorView, query: string, matchCase = false) {
  const tr = view.state.tr.setMeta(SET_QUERY, { query, matchCase }).setMeta("addToHistory", false);
  const matches = findMatches(view.state.doc, query, matchCase);
  const from = view.state.selection.from;
  select(view, tr, matches.find((m) => m.from >= from) ?? matches[0]);
}

/** Selects the next match after the selection, or the previous one before it, wrapping around. */
export function findNext(view: EditorView, backwards = false) {
  const matches = findKey.getState(view.state)?.matches ?? [];
  const { from, to } = view.state.selection;
  const m = backwards
    ? ([...matches].reverse().find((m) => m.from < from) ?? matches[matches.length - 1])
    : (matches.find((m) => m.from >= to && !(m.from === from && m.to === to)) ?? matches[0]);
  if (m) select(view, view.state.tr, m);
}

/** Replaces the selected match and selects the next one; with no match
 *  selected, only selects the next. One undo step per replacement. */
export function replaceCurrent(view: EditorView, text: string) {
  const { current } = findStatus(view.state);
  if (current < 0) return findNext(view);
  const { from, to } = view.state.selection;
  const tr = view.state.tr.insertText(text, from, to);
  const after = from + text.length;
  const { query, matchCase } = findKey.getState(view.state)!;
  const next = findMatches(tr.doc, query, matchCase);
  select(view, tr, next.find((m) => m.from >= after) ?? next[0]);
}

/** Replaces every match as one undo step. Returns how many it replaced. */
export function replaceAll(view: EditorView, text: string): number {
  const matches = findKey.getState(view.state)?.matches ?? [];
  if (!matches.length) return 0;
  const tr = view.state.tr;
  for (const m of [...matches].reverse()) tr.insertText(text, m.from, m.to);
  view.dispatch(tr.scrollIntoView());
  return matches.length;
}
