// Selection-aware statistics and an optional whole-document writing goal.
import { readingEaseLabel, type Stats } from "../editor/editor-handle";
import type { StatusItem, Workspace } from "../workspace/model";
import type { PageAi } from "./useReview";

export function StatusLine({ counts, status, typing, documentWords }: {
  counts: Stats; status: Workspace["status"]; typing: boolean; documentWords: number;
}) {
  if (status.mode === "hidden" || !status.items.length) return null;
  const { words, characters, minutes, readability, selection } = counts;
  const hidden = status.mode === "fade" && typing;
  const items: Record<StatusItem, React.ReactNode> = {
    words: `${words.toLocaleString()} ${words === 1 ? "word" : "words"}${selection ? " selected" : ""}`,
    characters: `${characters.toLocaleString()} characters`,
    minutes: minutes ? `${minutes} min read` : null,
    readability: readability === undefined ? null : `Readability ${readability}, ${readingEaseLabel(readability)}`,
    "word-goal": (
      <span className="inline-flex items-center gap-2 tabular-nums">
        <progress className="h-1.5 w-20" aria-label="Word goal" value={Math.min(documentWords, status.goal)} max={status.goal} />
        {documentWords.toLocaleString()} / {status.goal.toLocaleString()} words
      </span>
    ),
  };
  return (
    <footer aria-label="Document statistics" aria-hidden={hidden}
      className={`pointer-events-none absolute inset-x-0 bottom-0 flex flex-wrap justify-center gap-x-5 gap-y-1 bg-gradient-to-t from-paper from-60% to-transparent px-2 pb-3 pt-6 font-sans text-[12px] text-ink-faint transition-opacity duration-300 ${hidden ? "opacity-0" : ""}`}>
      {status.items.map((id) => items[id] != null && <span key={id}>{items[id]}</span>)}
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
