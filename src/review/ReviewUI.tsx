/** Everything the review layer draws: the margin beside the text, and, over
 *  the window, the proposal bar, the ⌘J prompt, the research panel, the
 *  status dot, passing notices and the "Stop flagging?" question. */

import { createPortal } from "react-dom";
import type { EditorView } from "prosemirror-view";
import type { ReviewActions, ReviewState, ReviewStore } from "./index";
import { Margin } from "./Margin";
import { ProposalBar, ProposalPrompt } from "./ProposalBar";
import { ResearchPanel } from "./ResearchPanel";
import { useStore } from "./store";

const PAUSED: Record<NonNullable<ReviewState["status"]["paused"]>, string> = {
  hourly_limit: "Ambient review paused: this hour's limit is reached",
  daily_budget: "Ambient review paused: today's token budget is spent",
  offline: "Ambient review paused: offline",
  provider_backoff: "Ambient review paused after a provider error; retrying soon",
};

function StatusDot({ status }: { status: ReviewState["status"] }) {
  const { running, queued, paused } = status;
  if (!paused && running + queued === 0) return null;
  const label = paused
    ? PAUSED[paused]
    : `Reviewing ${running} ${running === 1 ? "passage" : "passages"}${queued ? `, ${queued} waiting` : ""}`;
  return (
    <div className="fixed right-4 bottom-3 z-40 flex h-4 w-4 items-center justify-center" title={label} role="status" aria-label={label}>
      <span className={`h-2 w-2 rounded-full ${paused ? "bg-[#c9a227]" : "animate-pulse bg-ink-faint"}`} />
    </div>
  );
}

const card =
  "fixed z-40 rounded-xl border border-[var(--review-line)] bg-[var(--review-card)] font-sans text-[13px] text-ink shadow-[0_6px_24px_rgba(0,0,0,0.12)]";

export function ReviewUI({ store, actions, view, column }: { store: ReviewStore; actions: ReviewActions; view: EditorView; column: HTMLElement }) {
  const s = useStore(store, (x) => x);
  const proposal = s.proposals[s.proposals.length - 1] ?? null;
  return (
    <>
      <Margin
        notes={s.notes}
        feedback={s.feedback}
        hot={s.hot}
        hidden={s.marginHidden || s.research.open}
        view={view}
        column={column}
        actions={actions}
      />
      {createPortal(
        <>
          <ProposalBar proposal={proposal} waiting={s.waiting !== null} actions={actions} />
          {s.prompt && <ProposalPrompt top={s.prompt.top} left={s.prompt.left} actions={actions} />}
          {s.research.open && <ResearchPanel research={s.research} actions={actions} column={column} proposalOpen={!!proposal} />}
          <StatusDot status={s.status} />
          {s.notice && (
            <div className={`${card} review-panel-enter bottom-24 left-1/2 max-w-[420px] -translate-x-1/2 px-4 py-2`} role="status">
              {s.notice}
            </div>
          )}
          {s.suggestion && (
            <div className={`${card} review-panel-enter right-4 bottom-10 w-[300px] p-3`} role="dialog" aria-label={s.suggestion.question}>
              <p className="font-medium">{s.suggestion.question}</p>
              <p className="mt-1 text-ink-faint">{s.suggestion.what}</p>
              <p className="mt-1 text-[12px] text-ink-faint">Saved to memory as: “{s.suggestion.rule}”</p>
              <div className="mt-2 flex justify-end gap-1">
                <button
                  type="button"
                  className="rounded-lg px-3 py-1 text-ink-faint hover:text-ink"
                  onClick={() => actions.answer(false)}
                >
                  Not now
                </button>
                <button type="button" className="rounded-lg bg-ink px-3 py-1 text-paper" onClick={() => actions.answer(true)}>
                  Yes
                </button>
              </div>
            </div>
          )}
        </>,
        document.body,
      )}
    </>
  );
}
