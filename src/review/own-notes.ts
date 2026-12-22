// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src/editor/notes/own-notes.ts and src/editor/text-positions.ts, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

/** Finding a card's words in the document: when a review comes back
 *  (the quote, once, in the reviewed block) and when a document opens (the
 *  quote whose surroundings match best). ARCHITECTURE.md, section 9. */

import type { Node as ProseNode } from "prosemirror-model";

/** Text out of a document, and where each of its characters stands. */
export interface TextPositions {
  text: string;
  /** The document position of the character at `index` (< text.length). */
  pos(index: number): number;
}

/** The text in [from, to) and where each character stands, kept as one
 *  entry per text node, not one per character. Textblocks are joined with
 *  `separator`, which maps to the position after the previous block. */
export function textWithPositions(doc: ProseNode, from: number, to: number, separator = ""): TextPositions {
  const starts: number[] = [];
  const at: number[] = [];
  const parts: string[] = [];
  let length = 0;
  let seenBlock = false;
  const add = (a: number, text: string) => {
    starts.push(length);
    at.push(a);
    parts.push(text);
    length += text.length;
  };
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isTextblock) {
      if (seenBlock && separator) add(Math.max(from, pos), separator);
      seenBlock = true;
    }
    if (!node.isText || !node.text) return true;
    const a = Math.max(pos, from);
    const b = Math.min(pos + node.nodeSize, to);
    if (b > a) add(a, node.text.slice(a - pos, b - pos));
    return true;
  });
  const text = parts.join("");
  return {
    text,
    pos: (index) => {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= index) lo = mid;
        else hi = mid - 1;
      }
      return at[lo] + index - starts[lo];
    },
  };
}

/** The range of `quote` in [from, to) when it occurs there exactly once;
 *  null when it is gone or ambiguous. */
export function findUnique(doc: ProseNode, from: number, to: number, quote: string): { from: number; to: number } | null {
  if (!quote) return null;
  const read = textWithPositions(doc, from, to, "\n");
  const at = read.text.indexOf(quote);
  if (at === -1 || read.text.indexOf(quote, at + 1) !== -1) return null;
  return { from: read.pos(at), to: read.pos(at + quote.length - 1) + 1 };
}

export interface StoredNote {
  quote: string;
  before: string;
  after: string;
}

/** How many characters `a` and `b` share, counted from their ends (`fromEnd`)
 *  or their starts. */
function shared(a: string, b: string, fromEnd: boolean): number {
  let n = 0;
  const most = Math.min(a.length, b.length);
  while (n < most && (fromEnd ? a[a.length - 1 - n] === b[b.length - 1 - n] : a[n] === b[n])) n++;
  return n;
}

/** Where each kept note is in `doc` now, in one walk over the document: its
 *  quote where the text around it matches best, else null when the quote is
 *  gone. A quote may not span textblocks. */
export function locateOwnNotes(doc: ProseNode, notes: readonly StoredNote[]): ({ from: number; to: number } | null)[] {
  const best: ({ from: number; to: number; score: number } | null)[] = notes.map(() => null);
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const read = textWithPositions(doc, pos + 1, pos + node.nodeSize - 1);
    const { text } = read;
    notes.forEach((note, i) => {
      if (!note.quote) return;
      for (let at = text.indexOf(note.quote); at !== -1; at = text.indexOf(note.quote, at + 1)) {
        const end = at + note.quote.length;
        const score =
          shared(text.slice(Math.max(0, at - note.before.length), at), note.before, true) +
          shared(text.slice(end, end + note.after.length), note.after, false);
        if (!best[i] || score > best[i]!.score)
          best[i] = { from: read.pos(at), to: read.pos(end - 1) + 1, score };
      }
    });
    return false;
  });
  return best.map((found) => (found ? { from: found.from, to: found.to } : null));
}
