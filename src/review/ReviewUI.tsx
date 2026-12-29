/** The mounted view of one tab's review session. Only this tab projects
 *  controls and answers shortcuts. Its model stays alive between mounts. */

import { useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import type { EditorView } from "prosemirror-view";
import { modKey } from "../platform/system";
import type { ActivityEntry, MenuAction, ReviewActions, ReviewState, ReviewStore } from "./index";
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
  const place = "absolute right-4 bottom-3 z-30 flex h-4 w-4 items-center justify-center";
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
    <div
      className={`${card} review-panel-enter absolute right-4 bottom-9 flex max-h-[min(420px,60vh)] w-[360px] max-w-[calc(100%_-_32px)] flex-col overflow-hidden`}
      role="log"
      aria-label="Review activity"
    >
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
  "z-40 rounded-xl border border-[var(--review-line)] bg-[var(--review-card)] font-sans text-[13px] text-ink shadow-[0_6px_24px_rgba(0,0,0,0.12)]";

function shortcut(e: KeyboardEvent): MenuAction | null {
  if (!modKey(e)) return null;
  // ⌥ changes e.key on a Mac (⌥⇧A is "Å"), so use the key's position here.
  if (e.altKey) return e.shiftKey && e.code === "KeyA" ? "ai-review-activity" : null;
  const key = e.key.toLowerCase();
  if (!e.shiftKey) return key === "j" ? "ai-propose" : null;
  return key === "r" ? "ai-review" : key === "e" ? "ai-research" : key === "m" ? "ai-toggle-margin" : null;
}

interface Props {
  store: ReviewStore;
  actions: ReviewActions;
  action(id: MenuAction): void;
  view: EditorView;
}

export function ReviewUI({ store, actions, action, view }: Props) {
  const s = useStore(store, (x) => x);
  const column = view.dom.parentElement!;
  // One listener, installed and removed with the projection, so a key cannot
  // both dismiss a prompt and reject a proposal, or act in another tab.
  useLayoutEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || (e.key !== "Escape" && !e.metaKey && !e.ctrlKey)) return;
      const target = e.target instanceof Element ? e.target : document.activeElement;
      if (target?.closest("[data-customize]")) return;
      const { panel, proposals } = store.get();
      const proposal = proposals.at(-1);
      const workspacePanel = target?.closest<HTMLElement>("[data-workspace-panel]");
      const inResearch = panel === "research" && workspacePanel?.dataset.workspacePanel === "research";
      const field = target?.closest("input, textarea, [role=dialog], [role=search], [role=menu]");
      if (e.key === "Escape") {
        if (target?.closest("[data-review-prompt]")) actions.closePrompt();
        else if (panel === "practice" || (!inResearch && (field || workspacePanel))) return;
        else if (proposal) actions.reject(proposal.id);
        else if (inResearch) actions.research.back();
        else return;
      } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && proposal && !field && (!workspacePanel || inResearch)) {
        actions.accept(proposal.id);
      } else if (panel === "research" && e.key === "[" && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
        actions.research.back();
      } else {
        const id = shortcut(e);
        if (!id) return;
        action(id);
      }
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [store, actions, action]);

  // The dot sits next to the page's AI switch, not over a docked panel.
  const page = column.closest("[data-workspace-page]");
  const status = (
    <>
      <StatusDot status={s.status} devMode={s.devMode} onClick={actions.toggleActivity} />
      {s.panel === "activity" && <ActivityPanel status={s.status} activity={s.activity} />}
    </>
  );

  return (
    <>
      {createPortal(
        <div className="review-host">
          <Margin
            notes={s.notes}
            feedback={s.feedback}
            hot={s.hot}
            hidden={s.marginHidden || s.panel === "research" || s.panel === "practice"}
            view={view}
            column={column}
            actions={actions}
          />
        </div>,
        column,
      )}
      {s.panel === "research" && <ResearchPanel research={s.research} actions={actions} />}
      <ProposalBar proposal={s.proposals.at(-1) ?? null} waiting={s.waiting !== null} actions={actions} />
      {s.prompt !== null && <ProposalPrompt text={s.prompt} view={view} actions={actions} />}
      {page ? createPortal(status, page) : status}
      {s.notice && (
        <div className={`${card} review-panel-enter fixed bottom-24 left-1/2 max-w-[420px] -translate-x-1/2 px-4 py-2`} role="status">
          {s.notice}
        </div>
      )}
      {s.suggestion && !s.panel && (
        <div className={`${card} review-panel-enter fixed right-4 bottom-10 w-[300px] p-3`} role="dialog" aria-label={s.suggestion.question}>
          <p className="font-medium">{s.suggestion.question}</p>
          <p className="mt-1 text-ink-faint">{s.suggestion.what}</p>
          <p className="mt-1 text-[12px] text-ink-faint">Saved to memory as: “{s.suggestion.rule}”</p>
          <div className="mt-2 flex justify-end gap-1">
            <button type="button" className="rounded-lg px-3 py-1 text-ink-faint hover:text-ink" onClick={() => actions.answer(false)}>
              Not now
            </button>
            <button type="button" className="rounded-lg bg-ink px-3 py-1 text-paper" onClick={() => actions.answer(true)}>
              Yes
            </button>
          </div>
        </div>
      )}
    </>
  );
}
