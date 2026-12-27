/** Everything the review layer draws: the margin beside the text, and, over
 *  the window, the proposal bar, the ⌘J prompt, the research panel, the
 *  status dot and its developer activity log, passing notices and the "Stop flagging?" question. */

import { createPortal } from "react-dom";
import type { EditorView } from "prosemirror-view";
import type { ActivityEntry, ReviewActions, ReviewState, ReviewStore } from "./index";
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

/** Shows while a review runs or is paused. In developer mode it stays, faint
 *  while idle, and opens the activity log. */
function StatusDot({ status, devMode, onClick }: { status: ReviewState["status"]; devMode: boolean; onClick: () => void }) {
  const { running, queued, paused } = status;
  const idle = !paused && running + queued === 0;
  if (idle && !devMode) return null;
  const label = paused
    ? PAUSED[paused]
    : idle
      ? "Ambient review is idle"
      : `Reviewing ${running} ${running === 1 ? "passage" : "passages"}${queued ? `, ${queued} waiting` : ""}`;
  const dot = <span className={`h-2 w-2 rounded-full ${paused ? "bg-[#c9a227]" : idle ? "bg-ink-faint opacity-40" : "animate-pulse bg-ink-faint"}`} />;
  const place = "fixed right-4 bottom-3 z-40 flex h-4 w-4 items-center justify-center";
  if (!devMode)
    return (
      <div className={place} title={label} role="status" aria-label={label}>
        {dot}
      </div>
    );
  return (
    <button type="button" className={`${place} cursor-pointer`} title={`${label}. Click for review activity.`} aria-label={`${label}. Review activity`} onClick={onClick}>
      {dot}
    </button>
  );
}

const thousands = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const TONE: Record<ActivityEntry["tone"], string> = { plain: "", faint: "text-ink-faint", card: "font-semibold", error: "text-[var(--review-accent)]" };

/** The developer activity log: every step of ambient review, newest first. */
function ActivityPanel({ status, activity }: { status: ReviewState["status"]; activity: ActivityEntry[] }) {
  return (
    <div className={`${card} review-panel-enter right-4 bottom-9 flex max-h-[min(420px,60vh)] w-[360px] flex-col overflow-hidden`} role="log" aria-label="Review activity">
      <div className="flex items-baseline justify-between gap-2 border-b border-[var(--review-line)] px-3 py-2">
        <span className="font-medium">Review activity</span>
        <span className="text-[12px] text-ink-faint">
          {status.runsThisHour}/{status.maxRunsPerHour} runs this hour · {thousands(status.tokensToday)}/{thousands(status.dailyTokenBudget)} tokens today
        </span>
      </div>
      {activity.length === 0 ? (
        <p className="px-3 py-3 text-ink-faint">Nothing yet. Finish a sentence or a paragraph.</p>
      ) : (
        <ol className="overflow-y-auto px-3 py-2 font-mono text-[11.5px] leading-[1.5]">
          {activity.map((e, i) => (
            <li key={activity.length - i} className={`grid grid-cols-[58px_1fr] gap-1.5 py-px ${TONE[e.tone]}`}>
              <time className="font-normal text-ink-faint">{clock(e.at)}</time>
              <span className="break-words">{e.text}</span>
            </li>
          ))}
        </ol>
      )}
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
        hidden={s.marginHidden || s.research.open || s.practiceOpen}
        view={view}
        column={column}
        actions={actions}
      />
      {createPortal(
        <>
          <ProposalBar proposal={proposal} waiting={s.waiting !== null} actions={actions} />
          {s.prompt && <ProposalPrompt top={s.prompt.top} left={s.prompt.left} actions={actions} />}
          {s.research.open && <ResearchPanel research={s.research} actions={actions} column={column} proposalOpen={!!proposal} />}
          <StatusDot status={s.status} devMode={s.devMode} onClick={actions.toggleActivity} />
          {s.devMode && s.activityOpen && <ActivityPanel status={s.status} activity={s.activity} />}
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
