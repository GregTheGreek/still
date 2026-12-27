/** One margin card (ARCHITECTURE.md, section 9): the reviewer, the comment,
 *  its sources, and Helpful, Dismiss and a menu. */

import { memo, useEffect, useRef, useState } from "react";
import { REVIEWER_NAMES, type Feedback } from "../platform/commands";
import type { ReviewActions } from "./index";

const siteOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

const btn =
  "rounded px-1.5 py-0.5 text-[12px] text-ink-faint hover:bg-[color-mix(in_srgb,var(--color-ink)_7%,transparent)] hover:text-ink focus-visible:outline focus-visible:outline-1";

export interface NoteCardProps {
  feedback: Feedback;
  changed: boolean;
  hot: boolean;
  /** Cut to this height beside a crowded passage; null for the whole card. */
  cut: number | null;
  chip: boolean;
  actions: ReviewActions;
  onOpen?: () => void;
}

export const NoteCard = memo(function NoteCard({ feedback: f, changed, hot, cut, chip, actions, onOpen }: NoteCardProps) {
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu]);
  const helpful = f.status === "helpful";
  const practice = f.practice;
  const name = practice ? (practice.kind === "keep" ? "Keep" : "Try") : (REVIEWER_NAMES[f.reviewer] ?? f.reviewer);
  const faded = changed || !!practice?.stale;

  return (
    <article
      aria-label={`${name}: ${f.comment}`}
      className={`relative rounded-lg border border-[var(--review-line)] bg-[var(--review-card)] font-sans text-[13px] leading-[1.45] text-ink shadow-[0_1px_2px_rgba(0,0,0,0.04)] ${
        faded ? "opacity-50" : ""
      } ${practice && cut === null ? "cursor-pointer" : ""} ${hot ? "border-[color-mix(in_srgb,var(--review-accent)_70%,var(--review-line))]" : ""}`}
      style={cut !== null ? { maxHeight: cut, overflow: "hidden" } : undefined}
      onMouseEnter={() => actions.hover(f.id)}
      onMouseLeave={() => actions.hover(null)}
      // A Practice note takes the writer to its passage.
      onClick={cut !== null ? onOpen : practice ? (e) => !(e.target as Element).closest("button") && actions.jump(f.id) : undefined}
    >
      {chip ? (
        <p className="flex h-[36px] items-center gap-2 truncate px-3">
          <span className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--review-accent)]">{name}</span>
          <span className="truncate">{f.comment}</span>
        </p>
      ) : (
        <div className="px-3 pt-2.5 pb-2">
          <header className="mb-1 flex items-center gap-2 text-[11px] uppercase tracking-[0.06em] text-ink-faint">
            <span className="font-semibold text-[var(--review-accent)]">{name}</span>
            {practice && <span className="normal-case tracking-normal">Practice</span>}
            {faded && <span className="normal-case tracking-normal">{practice ? "Stale · text changed" : "Text changed"}</span>}
          </header>
          <p>{f.comment}</p>
          {practice?.experiment && <p className="mt-1.5 text-ink/80">Try: {practice.experiment}</p>}
          {f.sources.length > 0 && (
            <ul className="mt-2 space-y-2 border-t border-[var(--review-line)] pt-2">
              {f.sources.map((s) => (
                <li key={s.url}>
                  <a
                    href={s.url}
                    onClick={(e) => {
                      e.preventDefault();
                      actions.openUrl(s.url);
                    }}
                    className="font-medium underline decoration-[var(--review-line)] underline-offset-2 hover:decoration-current"
                  >
                    {s.title}
                  </a>
                  <span className="text-ink-faint">
                    {" · "}
                    {siteOf(s.url)}
                    {" · "}
                    <span className={s.stance === "contradicts" ? "text-[var(--review-accent)]" : "text-[var(--review-ins)]"}>
                      {s.stance === "contradicts" ? "contradicts" : "supports"}
                    </span>
                  </span>
                  <blockquote className="mt-0.5 border-l-2 border-[var(--review-line)] pl-2 text-[12px] text-ink-faint italic">
                    “{s.excerpt}”
                  </blockquote>
                </li>
              ))}
            </ul>
          )}
          {practice ? (
            <footer className="mt-2 flex items-center gap-1">
              <button type="button" className={btn} onClick={() => actions.decide(f.id, "dismiss")}>
                Dismiss
              </button>
            </footer>
          ) : (
          <footer className="mt-2 flex items-center gap-1">
            <button
              type="button"
              className={`${btn} ${helpful ? "text-[var(--review-ins)]" : ""}`}
              aria-pressed={helpful}
              onClick={() => actions.decide(f.id, "helpful")}
            >
              {helpful ? "Helpful ✓" : "Helpful"}
            </button>
            <button type="button" className={btn} onClick={() => actions.decide(f.id, "dismiss")}>
              Dismiss
            </button>
            <button type="button" className={btn} onClick={() => actions.showEdit(f.id)}>
              Show edit
            </button>
            <div className="relative ml-auto" ref={menuRef}>
              <button type="button" className={btn} aria-label="More" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
                ⋯
              </button>
              {menu && (
                <div
                  role="menu"
                  className="absolute right-0 z-20 mt-1 w-60 rounded-md border border-[var(--review-line)] bg-[var(--review-card)] py-1 shadow-lg"
                >
                  {[
                    ["Don't flag this kind of thing again", () => actions.decide(f.id, "never")],
                    ["Copy", () => actions.copy(f.id)],
                  ].map(([label, run]) => (
                    <button
                      key={label as string}
                      role="menuitem"
                      type="button"
                      className="block w-full px-3 py-1 text-left text-[12px] hover:bg-[color-mix(in_srgb,var(--color-ink)_7%,transparent)]"
                      onClick={() => {
                        setMenu(false);
                        (run as () => void)();
                      }}
                    >
                      {label as string}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </footer>
          )}
        </div>
      )}
      {cut !== null && !chip && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 rounded-b-lg bg-gradient-to-t from-[var(--review-card)] to-transparent" />
      )}
    </article>
  );
});
