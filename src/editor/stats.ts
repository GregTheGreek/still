import type { Node } from "prosemirror-model";

/** Words, characters (spaces left out) and reading time. */
export interface Stats {
  words: number;
  characters: number;
  minutes: number;
  /** Whether these count the selection rather than the whole document. */
  selection: boolean;
}

const WORDS_PER_MINUTE = 230;
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;

/** Counts plain text. Each Chinese or Japanese character counts as a word. */
export function countText(text: string, selection = false): Stats {
  const cjk = text.match(CJK)?.length ?? 0;
  const words = (text.replace(CJK, " ").match(WORD)?.length ?? 0) + cjk;
  let characters = 0;
  for (const ch of text) if (!/\s/.test(ch)) characters++;
  return { words, characters, minutes: words ? Math.max(1, Math.round(words / WORDS_PER_MINUTE)) : 0, selection };
}

/** The document's text as the writer reads it: blocks on their own lines,
 *  no Markdown markers. */
export function docText(doc: Node, from = 0, to = doc.content.size): string {
  return doc.textBetween(from, to, "\n", " ");
}

/** Past this many words, counts wait for typing to pause (ARCHITECTURE.md §4). */
export const LARGE_DOCUMENT_WORDS = 5000;
