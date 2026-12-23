// Words, characters and reading time for the document or the selection,
// and its readability while Syntax Highlight is on (ARCHITECTURE.md
// section 2). Hidden while the writer types.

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
