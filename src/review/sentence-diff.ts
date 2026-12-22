// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src/panels/ai/revision/sentence-diff.ts and src/platform/utils/lcs.ts (lcsSteps), commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

/** Sentence-level diff for partially accepting a rewrite. Sentences, not
 *  words, as word-level picks make broken grammar; the pieces join back into
 *  the text exactly. */

export type SentenceHunk =
  /** A sentence both keep; `before` and `after` differ only in the
   *  whitespace after it. */
  | { kind: "same"; before: string; after: string }
  | { kind: "change"; before: string; after: string };

const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });

/** `text` cut into sentences, each with the whitespace after it, so the
 *  pieces join back into `text` exactly. */
export function splitSentences(text: string): string[] {
  return [...segmenter.segment(text)].map((s) => s.segment);
}

/** The most cells the LCS table may have; past that the whole is one change. */
const LCS_MAX_CELLS = 250_000;

/** Sentences compared without the whitespace around them. */
const norm = (s: string) => s.trim();

/** Units diffed by LCS, runs of non-matching ones becoming changes. */
export function diffSentenceLists(a: string[], b: string[]): SentenceHunk[] {
  const n = a.length;
  const m = b.length;
  const same = (i: number, j: number) => norm(a[i]) === norm(b[j]);
  const hunks: SentenceHunk[] = [];
  let before: string[] = [];
  let after: string[] = [];
  // A run rewriting as many sentences as it had is one change per sentence,
  // so each can be taken or kept; otherwise the run is one change.
  const flush = () => {
    if (before.length === after.length)
      before.forEach((b, k) => hunks.push({ kind: "change", before: b, after: after[k] }));
    else hunks.push({ kind: "change", before: before.join(""), after: after.join("") });
    before = [];
    after = [];
  };
  if (n * m > LCS_MAX_CELLS) {
    hunks.push({ kind: "change", before: a.join(""), after: b.join("") });
    return hunks;
  }
  // keep[i][j]: the common length of a[i..] and b[j..].
  const keep = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      keep[i][j] = same(i, j) ? keep[i + 1][j + 1] + 1 : Math.max(keep[i + 1][j], keep[i][j + 1]);
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && same(i, j)) {
      flush();
      hunks.push({ kind: "same", before: a[i], after: b[j] });
      i++;
      j++;
    } else if (j >= m || (i < n && keep[i + 1][j] >= keep[i][j + 1])) {
      before.push(a[i++]);
    } else {
      after.push(b[j++]);
    }
  }
  flush();
  return hunks;
}

/** The sentence diff of two versions of a block's Markdown. */
export function diffSentences(before: string, after: string): SentenceHunk[] {
  return diffSentenceLists(splitSentences(before), splitSentences(after));
}

/** The text with only the chosen changes applied (`take[k]` for the k-th
 *  change hunk; unlisted ones are taken). */
export function composeSentences(hunks: SentenceHunk[], take: readonly boolean[]): string {
  let k = 0;
  const taken = hunks.map((h) => (h.kind === "change" ? (take[k++] ?? true) : null));
  return hunks
    .map((h, i) => {
      if (h.kind === "change") return taken[i] ? h.after : h.before;
      // A kept sentence is spaced as the version that follows it: the
      // original's before a change turned down, else the rewrite's. Last, as
      // the change before it was decided.
      const next = taken[i + 1] ?? (i === hunks.length - 1 ? [...taken].reverse().find((t) => t !== null) : true);
      return next === false ? h.before : h.after;
    })
    .join("");
}

/** A line's leading marks: a quote's `>`s, then a heading's `#`s or a list
 *  item's marker. */
const LINE_MARKS = /^(?:>[ \t]?)*(?:#{1,6}[ \t]+|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d+[.)][ \t]+)?/gm;

/** Markdown as it reads, near enough to find it in the editor's plain text:
 *  line marks, emphasis, code ticks and link targets left out. */
export function plainOf(markdown: string): string {
  let text = markdown.replace(LINE_MARKS, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
  // Nested emphasis ("**a *b* c**") comes off one layer per pass.
  for (let pass = 0; pass < 3; pass++) {
    const next = text.replace(/(\*\*|__|~~|\*|\b_|`)(?=\S)([^]*?\S)\1/g, "$2");
    if (next === text) break;
    text = next;
  }
  return text.replace(/\\([\\`*_{}[\]()#+\-.!>~])/g, "$1").replace(/[ \t]*\n[ \t]*/g, " ");
}
