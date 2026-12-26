// Words, characters and reading time for the document or the selection,
// and its readability while Syntax Highlight is on (ARCHITECTURE.md
// section 2), and whether AI is on for the page (section 7). Hidden while
// the writer types.

import type { PageAi } from "./useReview";

const WORDS_PER_MINUTE = 230;

export interface Counts {
  words: number;
  characters: number;
}

export function count(text: string): Counts {
  const words = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
  return { words, characters: [...text.replace(/\s/g, "")].length };
}

export function StatusLine(props: {
  counts: Counts;
  selection: boolean;
  hidden: boolean;
  note: string | null;
  /** The readability score, while Syntax Highlight is on. */
  readability?: string;
}) {
  const { words, characters } = props.counts;
  const minutes = Math.max(1, Math.round(words / WORDS_PER_MINUTE));
  return (
    <footer
      aria-label="Document statistics"
      className={`pointer-events-none absolute inset-x-0 bottom-0 flex justify-center gap-5 bg-gradient-to-t from-paper from-60% to-transparent pb-3 pt-6 font-sans text-[12px] text-ink-faint transition-opacity duration-300 ${
        props.hidden ? "opacity-0" : "opacity-100"
      }`}
    >
      {props.note && <span>{props.note}</span>}
      <span>
        {words.toLocaleString()} {words === 1 ? "word" : "words"}
        {props.selection ? " selected" : ""}
      </span>
      <span>{characters.toLocaleString()} characters</span>
      {words > 0 && <span>{minutes} min read</span>}
      {props.readability && <span>{props.readability}</span>}
    </footer>
  );
}

/** While AI is on in Settings: a faint "AI on" or "AI off" in the window's
 *  bottom-right corner, beside the review status dot, which turns AI off or
 *  back on for this page alone. It stays put when the formatting bar lifts
 *  the status line. */
export function PageAiSwitch(props: { ai: PageAi | null; hidden: boolean }) {
  const { ai, hidden } = props;
  if (!ai || ai.on === null) return null;
  return (
    <button
      type="button"
      aria-pressed={ai.on}
      tabIndex={hidden ? -1 : 0}
      title={ai.on ? "AI reviews this page. Click to turn AI off for this page only." : "AI is off for this page. Click to turn it back on."}
      onClick={ai.toggle}
      className={`absolute bottom-3 right-10 z-30 flex h-4 items-center gap-1.5 font-sans text-[12px] text-ink-faint transition-opacity duration-300 hover:text-ink print:hidden ${
        hidden ? "pointer-events-none opacity-0" : "opacity-100"
      }`}
    >
      <span aria-hidden className={`h-[5px] w-[5px] rounded-full ${ai.on ? "bg-current" : "border border-current"}`} />
      {ai.on ? "AI on" : "AI off"}
    </button>
  );
}
