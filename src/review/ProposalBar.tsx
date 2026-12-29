/** The ⌘J prompt under a selection and the bar that accepts or rejects a
 *  proposed edit (ARCHITECTURE.md, section 12). */

import { useLayoutEffect, useRef } from "react";
import type { EditorView } from "prosemirror-view";
import type { ReviewActions } from "./index";
import type { PendingProposal } from "./proposals-plugin";
import { keys } from "../platform/system";

const PRESETS: [label: string, instruction: string][] = [
  ["Tighten", "Tighten this passage: cut words that add nothing, keep the meaning and the voice."],
  ["Clarify", "Make this passage clearer without changing what it says."],
  ["Fix grammar", "Fix grammar, spelling and punctuation only."],
  ["Rephrase", "Rephrase this passage, keeping its meaning and the writer's voice."],
];

const pill =
  "rounded-full border border-[var(--review-line)] px-2.5 py-0.5 text-[12px] text-ink hover:border-ink-faint focus-visible:outline focus-visible:outline-1";
const bar =
  "fixed left-1/2 z-40 -translate-x-1/2 rounded-xl border border-[var(--review-line)] bg-[var(--review-card)] font-sans text-[13px] text-ink shadow-[0_6px_24px_rgba(0,0,0,0.12)]";

export function ProposalPrompt({ text, view, actions }: { text: string; view: EditorView; actions: ReviewActions }) {
  const prompt = useRef<HTMLDivElement>(null);
  // The draft belongs to the tab; its screen position doesn't. Re-anchor it
  // on return to the tab and when a docked panel resizes the writing area.
  useLayoutEffect(() => {
    const el = prompt.current!;
    const page = view.dom.closest(".page-scroller");
    const place = () => {
      if (view.isDestroyed) return;
      const { from, to } = view.state.selection;
      const start = view.coordsAtPos(from);
      const below = view.coordsAtPos(to).bottom + 8;
      const { top, left, right, bottom } = page?.getBoundingClientRect() ?? { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight };
      el.style.maxWidth = `${Math.max(0, right - left - 16)}px`;
      el.style.left = `${Math.max(left + 8, Math.min(start.left, right - el.offsetWidth - 8))}px`;
      const end = bottom - el.offsetHeight - 8;
      const y = below <= end ? below : Math.min(start.top - el.offsetHeight - 8, end);
      el.style.top = `${Math.max(top + 8, y)}px`;
    };
    place();
    if (!document.activeElement?.closest("[data-customize]")) el.querySelector("input")?.focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    if (page) observer.observe(page);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [view]);
  return (
    <div
      role="dialog"
      aria-label="Ask for an edit"
      className="review-panel-enter fixed z-40 w-[360px] rounded-xl border border-[var(--review-line)] bg-[var(--review-card)] p-2 font-sans text-[13px] shadow-[0_6px_24px_rgba(0,0,0,0.12)]"
      ref={prompt}
      data-review-prompt
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) actions.propose(text.trim());
        }}
      >
        <input
          value={text}
          onChange={(e) => actions.setInstruction(e.target.value)}
          placeholder="Ask for an edit, or “What would a sceptic say?”"
          className="w-full rounded-md bg-transparent px-2 py-1.5 text-ink outline-none placeholder:text-ink-faint"
        />
      </form>
      <div className="mt-1 flex flex-wrap gap-1.5 px-1 pb-1">
        {PRESETS.map(([label, instruction]) => (
          <button key={label} type="button" className={pill} onClick={() => actions.propose(instruction)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ProposalBar({ proposal, waiting, actions }: { proposal: PendingProposal | null; waiting: boolean; actions: ReviewActions }) {
  if (!proposal)
    return waiting ? (
      <div className={`${bar} bottom-10 px-4 py-2 text-ink-faint`} role="status">
        Preparing an edit…
      </div>
    ) : null;

  const changes = proposal.edits.flatMap((e) => e.changes);
  const taken = changes.filter((c) => c.take !== false).length;
  return (
    <div className={`${bar} review-panel-enter bottom-10 flex items-center gap-3 py-1.5 pr-1.5 pl-4`} role="region" aria-label="Proposed edit">
      <span className="max-w-[320px] truncate">{proposal.note ?? "Proposed edit"}</span>
      {changes.length > 1 && (
        <span className="text-ink-faint">
          {taken} of {changes.length} sentences
        </span>
      )}
      <span className="flex gap-1">
        <button
          type="button"
          className="rounded-lg px-3 py-1 text-ink-faint hover:bg-[color-mix(in_srgb,var(--color-ink)_7%,transparent)] hover:text-ink"
          onClick={() => actions.reject(proposal.id)}
          title="Reject (Esc)"
        >
          Reject
        </button>
        <button
          type="button"
          className="rounded-lg bg-ink px-3 py-1 text-paper hover:opacity-90 disabled:opacity-40"
          disabled={taken === 0}
          onClick={() => actions.accept(proposal.id)}
          title={keys("Accept (⌘↩)")}
        >
          Accept
        </button>
      </span>
    </div>
  );
}
