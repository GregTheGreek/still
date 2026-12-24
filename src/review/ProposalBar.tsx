/** The ⌘J prompt under a selection and the bar that accepts or rejects a
 *  proposed edit (ARCHITECTURE.md, section 12). */

import { useEffect, useRef, useState } from "react";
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

export function ProposalPrompt({ top, left, actions }: { top: number; left: number; actions: ReviewActions }) {
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  return (
    <div
      role="dialog"
      aria-label="Ask for an edit"
      className="review-panel-enter fixed z-40 w-[360px] rounded-xl border border-[var(--review-line)] bg-[var(--review-card)] p-2 font-sans text-[13px] shadow-[0_6px_24px_rgba(0,0,0,0.12)]"
      style={{ top, left }}
      onKeyDown={(e) => e.key === "Escape" && actions.closePrompt()}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) actions.propose(text.trim());
        }}
      >
        <input
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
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
  useEffect(() => {
    if (!proposal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") actions.reject(proposal.id);
      else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        actions.accept(proposal.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [proposal, actions]);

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
