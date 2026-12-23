import type { Node } from "prosemirror-model";

/** Words, characters (spaces left out) and reading time. */
export interface Stats {
  words: number;
  characters: number;
  minutes: number;
  /** Whether these count the selection rather than the whole document. */
  selection: boolean;
  /** Flesch Reading Ease, 0 (hard) to 100 (easy); only while Syntax
   *  Highlight is on, for 10 words or more, refreshed once typing pauses. */
  readability?: number;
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

/** Flesch Reading Ease of English text: 206.835 − 1.015 × words per
 *  sentence − 84.6 × syllables per word, kept within 0 to 100. Each line is
 *  at least one sentence, so headings and list items count as their own. */
export function readingEase(text: string): number {
  let words = 0;
  let syllables = 0;
  let sentences = 0;
  for (const sentence of text.split(/[.!?…]+(?=[\s"'”’)\]]|$)|\n+/)) {
    let found = 0;
    for (const [w] of sentence.matchAll(/[a-z]+/gi)) {
      found++;
      syllables += syllablesIn(w.toLowerCase());
    }
    if (!found) continue;
    sentences++;
    words += found;
  }
  if (!words) return 100;
  const score = 206.835 - 1.015 * (words / sentences) - 84.6 * (syllables / words);
  return Math.round(Math.min(100, Math.max(0, score)));
}

const VOWEL = /[aeiouy]/;

/** Vowel groups, less a silent final "e" ("make", but not "table"), in a
 *  lowercase word. Runs for every word on every keystroke, so no regexes
 *  beyond one character test. */
function syllablesIn(w: string): number {
  if (w.length <= 3) return 1;
  let end = w.length;
  // A final "e", "es" or "ed" after a consonant other than "l" is silent.
  const last = w[end - 1];
  const trail = last === "e" ? 1 : (last === "s" || last === "d") && w[end - 2] === "e" ? 2 : 0;
  if (trail && !VOWEL.test(w[end - trail - 1]) && w[end - trail - 1] !== "l") end -= trail;
  let groups = 0;
  let inVowel = false;
  for (let i = w[0] === "y" ? 1 : 0; i < end; i++) {
    const v = VOWEL.test(w[i]);
    if (v && !inVowel) groups++;
    inVowel = v;
  }
  return Math.max(1, groups);
}

/** How Flesch's table names a score. */
export function readingEaseLabel(score: number): string {
  if (score >= 90) return "very easy";
  if (score >= 80) return "easy";
  if (score >= 70) return "fairly easy";
  if (score >= 60) return "plain English";
  if (score >= 50) return "fairly hard";
  if (score >= 30) return "hard";
  return "very hard";
}

/** The document's text as the writer reads it: blocks on their own lines,
 *  no Markdown markers. */
export function docText(doc: Node, from = 0, to = doc.content.size): string {
  return doc.textBetween(from, to, "\n", " ");
}

/** Past this many words, counts wait for typing to pause (ARCHITECTURE.md §4). */
export const LARGE_DOCUMENT_WORDS = 5000;
