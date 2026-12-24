/** The research panel (ARCHITECTURE.md, section 10): slides in from the
 *  right in place of the margin, shows a run's questions as they progress
 *  and its notes as they arrive, and lists past dossiers. */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Dossier, ResearchNote } from "../platform/commands";
import type { ReviewActions, ReviewState } from "./index";
import { keys } from "../platform/system";

const STATE_LABEL = { queued: "Waiting", running: "Searching…", done: "Done", failed: "Failed" } as const;
const PHASE_LABEL = {
  planning: "Planning questions…",
  researching: "Researching…",
  done: "Done",
  cancelled: "Cancelled",
  failed: "Failed",
} as const;
const GROUNDING = {
  read: "Quote found in the page",
  snippet: "From a search snippet",
  unchecked: "Not checked against the source",
  unmatched: "Quote not found in the source",
} as const;

const quiet =
  "whitespace-nowrap rounded px-1.5 py-0.5 text-[12px] text-ink-faint hover:bg-[color-mix(in_srgb,var(--color-ink)_7%,transparent)] hover:text-ink";

function citation(note: ResearchNote, d: Dossier): string {
  const refs = note.sources
    .map((n) => d.sources.find((s) => s.n === n))
    .flatMap((s) => (s ? [`[${s.n}] ${s.title}, ${s.url}`] : []));
  const quote = note.quote ? ` “${note.quote}”` : "";
  return `${note.claim}${quote} ${note.sources.map((n) => `[${n}]`).join("")}\n\n${refs.join("\n")}`;
}

function Ask({ initial, actions }: { initial: string; actions: ReviewActions }) {
  const [q, setQ] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <form
      className="space-y-2 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (q.trim()) actions.research.start(q.trim());
      }}
    >
      <label className="block text-[12px] text-ink-faint" htmlFor="research-q">
        What should Still look into?
      </label>
      <textarea
        id="research-q"
        ref={ref}
        rows={4}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
        }}
        className="w-full resize-none rounded-md border border-[var(--review-line)] bg-transparent p-2 text-ink outline-none focus:border-ink-faint"
        placeholder="A question, or the passage to check"
      />
      <div className="flex justify-between">
        <button type="button" className={quiet} onClick={() => actions.research.past()}>
          Past research
        </button>
        <button type="submit" className="rounded-lg bg-ink px-3 py-1 text-paper disabled:opacity-40" disabled={!q.trim()}>
          Research
        </button>
      </div>
    </form>
  );
}

function DossierView({ d, actions }: { d: Dossier; actions: ReviewActions }) {
  const running = d.phase === "planning" || d.phase === "researching";
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-[var(--review-line)] px-4 pt-1 pb-3">
        <h2 className="font-serif text-[16px] leading-snug">{d.question}</h2>
        <p className="mt-1 text-[12px] text-ink-faint" role="status">
          {PHASE_LABEL[d.phase]} · {d.notes.length} {d.notes.length === 1 ? "note" : "notes"} · {d.sources.length}{" "}
          {d.sources.length === 1 ? "source" : "sources"}
        </p>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
        {d.questions.map((q) => {
          const notes = d.notes.filter((n) => n.questionId === q.id);
          return (
            <section key={q.id} aria-label={q.text}>
              <h3 className="flex items-baseline justify-between gap-2 text-[13px] font-medium">
                <span>{q.text}</span>
                <span className={`shrink-0 text-[11px] font-normal ${q.state === "running" ? "animate-pulse" : ""} text-ink-faint`}>
                  {STATE_LABEL[q.state]}
                </span>
              </h3>
              <ul className="mt-1.5 space-y-2">
                {notes.map((n) => (
                  <li key={n.id} className="rounded-lg border border-[var(--review-line)] p-2.5">
                    <p>
                      {n.claim}{" "}
                      {n.sources.map((s) => {
                        const src = d.sources.find((x) => x.n === s);
                        return (
                          <a
                            key={s}
                            href={src?.url}
                            title={src ? `${src.title} · ${src.site}` : undefined}
                            onClick={(e) => {
                              e.preventDefault();
                              if (src) actions.openUrl(src.url);
                            }}
                            className="align-super text-[10px] text-[var(--review-accent)]"
                          >
                            [{s}]
                          </a>
                        );
                      })}
                    </p>
                    <p className="mt-1 text-[12px] text-ink-faint">{n.evidence}</p>
                    {(n.quote || n.excerpt) && (
                      <blockquote className="mt-1 border-l-2 border-[var(--review-line)] pl-2 text-[12px] text-ink-faint italic">
                        “{n.quote ?? n.excerpt}”
                      </blockquote>
                    )}
                    <div className="mt-1.5 flex items-center gap-1">
                      <span className="mr-auto min-w-0 truncate text-[11px] text-ink-faint" title={GROUNDING[n.grounding]}>
                        {n.grounding === "read" ? "✓ " : n.grounding === "unmatched" ? "⚠ " : ""}
                        {GROUNDING[n.grounding]}
                      </span>
                      <button
                        type="button"
                        className={quiet}
                        onClick={() => {
                          void navigator.clipboard?.writeText(citation(n, d));
                          setCopied(n.id);
                        }}
                      >
                        {copied === n.id ? "Copied" : "Copy with citation"}
                      </button>
                      <button type="button" className={quiet} onClick={() => actions.research.insert(n.sources)}>
                        Insert citation
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {d.phase === "planning" && <p className="animate-pulse text-ink-faint">Splitting the question into searchable parts…</p>}
      </div>
      <footer className="flex items-center gap-1 border-t border-[var(--review-line)] px-3 py-2 text-[12px]">
        <span className="mr-auto text-ink-faint" title="Searches, scholarly lookups and page reads used in this run">
          {d.budget.searches[0]}/{d.budget.searches[1]} searches · {d.budget.pages[0]}/{d.budget.pages[1]} pages
        </span>
        {running ? (
          <button type="button" className={quiet} onClick={actions.research.cancel}>
            Cancel
          </button>
        ) : (
          <button type="button" className={quiet} onClick={actions.research.save}>
            Save as document
          </button>
        )}
      </footer>
    </div>
  );
}

const PANEL_WIDTH = 380;

export function ResearchPanel({
  research,
  actions,
  column,
  proposalOpen,
}: {
  research: ReviewState["research"];
  actions: ReviewActions;
  column: HTMLElement;
  /** A proposal's own Escape (reject) wins while it shows. */
  proposalOpen: boolean;
}) {
  const { asking, dossier, past } = research;
  const panel = useRef<HTMLElement>(null);
  const inRun = !!dossier && !past;
  // The text moves left to stay clear of the panel, as it does for the margin.
  useLayoutEffect(() => {
    const fit = () => {
      column.style.transform = "";
      const over = column.getBoundingClientRect().right + 24 - (window.innerWidth - PANEL_WIDTH);
      const room = column.getBoundingClientRect().left - 24;
      column.style.transition = "transform 220ms ease";
      column.style.transform = over > 0 ? `translateX(${-Math.min(over, Math.max(0, room))}px)` : "";
    };
    fit();
    window.addEventListener("resize", fit);
    return () => {
      window.removeEventListener("resize", fit);
      column.style.transform = "";
    };
  }, [column]);
  // The panel takes focus when its view changes, so Escape reaches it; the
  // question field keeps the focus it took.
  useEffect(() => {
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus();
  }, [inRun, past]);
  // Escape in the panel and ⌘[ anywhere step back: from a run to the list
  // of runs, from the list or the question to the text.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const esc = e.key === "Escape" && !proposalOpen && panel.current?.contains(e.target as Node);
      const back = e.key === "[" && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey;
      if (!esc && !back) return;
      e.preventDefault();
      actions.research.back();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [actions, proposalOpen]);
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Research"
      className="review-panel-enter fixed top-0 right-0 bottom-0 z-30 flex w-[380px] max-w-full flex-col border-l border-[var(--review-line)] bg-paper font-sans text-[13px] leading-[1.45] text-ink outline-none"
    >
      <div className="flex items-center justify-between px-4 pt-10 pb-2">
        {inRun ? (
          <button type="button" className={`${quiet} -ml-1.5`} title={keys("Back to all research (⌘[)")} onClick={actions.research.back}>
            ‹ All research
          </button>
        ) : (
          <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--review-accent)]">Research</span>
        )}
        <span className="flex items-center gap-1">
          {past && (
            <button type="button" className={quiet} onClick={actions.research.ask}>
              New question
            </button>
          )}
          <button type="button" className={quiet} aria-label="Close research" title="Back to writing (Esc)" onClick={actions.research.close}>
            ✕
          </button>
        </span>
      </div>
      {past ? (
        <ul className="min-h-0 flex-1 overflow-y-auto px-2">
          {past.length === 0 && <li className="px-2 py-1 text-ink-faint">No research yet.</li>}
          {[...past]
            .sort((a, b) => b.created.localeCompare(a.created))
            .map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  className="w-full rounded-md px-2 py-1.5 text-left hover:bg-[color-mix(in_srgb,var(--color-ink)_7%,transparent)]"
                  onClick={() => actions.research.open(d.id)}
                >
                  <span className="block truncate">{d.question}</span>
                  <span className="text-[11px] text-ink-faint">
                    {new Date(d.created).toLocaleDateString()} · {d.notes.length} notes
                  </span>
                </button>
              </li>
            ))}
        </ul>
      ) : dossier ? (
        <DossierView d={dossier} actions={actions} />
      ) : asking !== null ? (
        <Ask initial={asking} actions={actions} />
      ) : (
        <p className="animate-pulse px-4 text-ink-faint">Starting…</p>
      )}
    </aside>
  );
}
