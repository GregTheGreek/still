// A session's review in the Practice panel (ARCHITECTURE.md section 20):
// the focus and the question, feedback from the writer's provider on the
// selection or the whole draft, Compare revision, a takeaway to pin for the
// next exercise, and Mark complete. Before anything is sent, the panel
// shows where it goes and exactly what it holds. Model text is plain text.

import { useEffect, useRef, useState } from "react";
import { aiSettings, errorMessage, pageAi, settings as settingsApi, type Settings } from "../platform/commands";
import { practice, type FeedbackRequest, type Practice } from "./api";
import { changedLines, isStale, readComparison, readReview, type Review, type ReviewNote, type Scope } from "./review";

/** What the panel can do with the draft's tab in this window. */
export interface DraftAccess {
  practiceText(): { text: string; selection: string | null };
  showQuote(note: { quote: string; before: string; after: string }): boolean;
}

const button = "rounded-lg px-3 py-1 text-[13px] font-medium";
const primary = `${button} bg-ink text-paper disabled:opacity-40`;
const secondary = `${button} text-ink hover:bg-ink/10 disabled:opacity-40`;
const quiet = "rounded px-1.5 py-0.5 text-[12px] text-ink-faint hover:bg-ink/5 hover:text-ink disabled:opacity-40";
const label = "text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-faint";

type Pending = { compare: boolean; scope: Scope; text: string; request: FeedbackRequest };

export function SessionReview(props: {
  state: Practice;
  number: number;
  settings: Settings;
  /** The draft's tab in this window, or null when it isn't open here. */
  draft(): DraftAccess | null;
  onOpenDraft(): Promise<void>;
  onComplete(): void;
  onBack(): void;
}) {
  const { state, number } = props;
  const s = state.plan.sessions[number - 1];
  const draftPath = state.drafts[number];
  const review: Review | undefined = state.reviews?.[number];
  const ai = aiSettings(props.settings.ai);
  const feedbackOn = props.settings.practice?.feedback === true;
  const provider = ai.providers.find((p) => p.id === ai.onDemandModel.provider);
  const hasModel = !!provider && !!ai.onDemandModel.model;
  const [pageOn, setPageOn] = useState<boolean | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pin, setPin] = useState("");
  const pinField = useRef<HTMLInputElement>(null);
  // The draft changes while the panel is open; look again when the pointer comes back.
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!draftPath) return;
    let current = true;
    pageAi.get(draftPath).then((on) => current && setPageOn(on), () => current && setPageOn(null));
    return () => {
      current = false;
    };
  }, [draftPath]);

  const draft = props.draft();
  const stale = review && draft ? isStale(review, draft.practiceText().text) : false;

  /** The text for a scope, or a reason there is none. */
  const textFor = (scope: Scope): string | { error: string } => {
    const d = props.draft();
    if (!d) return { error: "Open the draft in this window first." };
    const { text, selection } = d.practiceText();
    const chosen = (scope === "selection" ? selection : text)?.trim() ?? "";
    if (!chosen) return { error: scope === "selection" ? "Select a passage in the draft first." : "The draft is empty." };
    return chosen;
  };

  const prepare = async (compare: boolean, scope: Scope) => {
    setError(null);
    setNote(null);
    const text = textFor(scope);
    if (typeof text !== "string") return setError(text.error);
    if (compare && review && text === review.excerpt.trim())
      return setError("This is the text you had feedback on. Edit it, then compare.");
    try {
      setPending({ compare, scope, text, request: await practice.feedbackRequest(number, text, compare) });
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const send = async () => {
    if (!pending) return;
    setSending(true);
    setError(null);
    try {
      const reply = await practice.feedback(number, pending.text, pending.compare);
      if (pending.compare && review) {
        const r = readComparison(reply, pending.text, pending.scope);
        if (!r.ok) throw new Error(r.error);
        await practice.setReview(number, { ...review, comparison: r.value });
      } else {
        const r = readReview(reply, pending.text, pending.scope);
        if (!r.ok) throw new Error(r.error);
        await practice.setReview(number, r.value);
        if (r.dropped) setNote(`Still left out ${r.dropped === 1 ? "a note" : `${r.dropped} notes`} that didn't quote your text or weren't Keep or Try.`);
      }
      setPending(null);
    } catch (e) {
      // The draft and progress are as they were.
      setError(`No feedback this time: ${errorMessage(e)}`);
    }
    setSending(false);
  };

  const show = async (n: ReviewNote) => {
    if (props.draft()?.showQuote(n)) return;
    await props.onOpenDraft();
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 150));
      const d = props.draft();
      if (d) {
        if (!d.showQuote(n)) setError("That passage isn't in the draft any more.");
        return;
      }
    }
  };

  const dismiss = (i: number) => {
    if (!review) return;
    void practice.setReview(number, { ...review, notes: review.notes.map((n, k) => (k === i ? { ...n, dismissed: true } : n)) }).catch((e) => setError(errorMessage(e)));
  };

  const scopeButtons = (compare: boolean) => (
    <div className="flex flex-wrap items-center gap-1">
      <button type="button" className={secondary} onClick={() => void prepare(compare, "selection")}>
        Selection
      </button>
      <button type="button" className={secondary} onClick={() => void prepare(compare, "draft")}>
        Full draft
      </button>
    </div>
  );

  // Why feedback can't be asked for now, if it can't.
  const blocked = !ai.enabled
    ? "Feedback uses AI, which is off. Turn it on in Settings › AI to use it."
    : !hasModel
      ? "Feedback uses AI. Choose a model for on-demand requests in Settings › AI to use it."
      : pageOn === false
        ? "AI is off for this draft, so Still won't send it anywhere."
        : !draftPath
          ? "Start this session to write a draft first."
          : null;

  const visible = review?.notes.map((n, i) => ({ n, i })).filter(({ n }) => !n.dismissed) ?? [];

  return (
    <div className="space-y-4 p-4" onPointerEnter={() => setTick((t) => t + 1)}>
      <div className="space-y-2">
        <p className="text-[12px] text-ink-faint">
          Session {number} · {s.title}
        </p>
        {s.focus && (
          <p className="text-[12px] text-ink/80">
            <span className="text-ink-faint">Focus </span>
            {s.focus}
          </p>
        )}
        <p className="font-serif text-[17px] leading-snug text-ink">{s.reflection}</p>
      </div>

      <section aria-label="Feedback" className="space-y-2 border-t border-ink/10 pt-3">
        {review && (
          <div className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <p className={label}>Feedback on your {review.scope === "selection" ? "selection" : "draft"}</p>
              {stale && <span className="text-[12px] text-ink-faint">Stale · you've edited since</span>}
            </div>
            {review.missing && <p className="rounded-md bg-ink/5 px-2 py-1.5 text-[12px] text-ink/80">Missing: {review.missing}</p>}
            {visible.map(({ n, i }) => (
              <article key={i} aria-label={n.kind === "keep" ? "Keep" : "Try"} className={`space-y-1 rounded-lg border border-ink/10 p-3 ${stale ? "opacity-60" : ""}`}>
                <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-faint">{n.kind === "keep" ? "Keep" : "Try"}</p>
                <blockquote className="border-l-2 border-ink/15 pl-2 font-serif text-[14px] italic text-ink/85">“{n.quote}”</blockquote>
                <p>{n.effect}</p>
                {n.experiment && <p className="text-ink/80">Try: {n.experiment}</p>}
                {!n.anchored && <p className="text-[12px] text-ink-faint">These words occur more than once, so the note isn't marked in the text.</p>}
                <div className="flex flex-wrap gap-1 pt-1">
                  {n.anchored && (
                    <button type="button" className={quiet} onClick={() => void show(n)}>
                      Show in text
                    </button>
                  )}
                  <button
                    type="button"
                    className={quiet}
                    onClick={() => {
                      setPin(n.experiment ?? n.effect);
                      pinField.current?.focus();
                    }}
                  >
                    Pin…
                  </button>
                  <button type="button" className={quiet} onClick={() => dismiss(i)}>
                    Dismiss
                  </button>
                </div>
              </article>
            ))}
            {review.notes.length > 0 && visible.length === 0 && <p className="text-[12px] text-ink-faint">You dismissed every note.</p>}
            {review.comparison && <ComparisonView review={review} />}
          </div>
        )}
        {note && (
          <p role="status" className="text-[12px] text-ink-faint">
            {note}
          </p>
        )}

        {pending ? (
          <div role="dialog" aria-label="What will be sent" className="space-y-2 rounded-lg border border-ink/15 p-3">
            <p className="font-medium">
              {pending.compare ? "Compare revision" : "Get feedback"} sends this to {pending.request.provider} ({pending.request.model}), and nothing else:
            </p>
            <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-md bg-ink/5 p-2 font-mono text-[11px] leading-relaxed text-ink/85">{pending.request.prompt}</pre>
            <details className="text-[12px] text-ink-faint">
              <summary className="cursor-pointer">Still's instructions, sent with it</summary>
              <pre className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed">{pending.request.instructions}</pre>
            </details>
            <p className="text-[12px] text-ink-faint">
              No other session, draft or writing history goes with it, and the model can't use tools. Your draft won't change.
            </p>
            <div className="flex gap-2">
              <button type="button" className={primary} disabled={sending} onClick={() => void send()}>
                {sending ? "Waiting…" : "Send"}
              </button>
              <button type="button" className={secondary} disabled={sending} onClick={() => setPending(null)}>
                Cancel
              </button>
            </div>
          </div>
        ) : blocked ? (
          <p className="text-[12px] text-ink-faint">{blocked} You can review it yourself: answer the question from your draft.</p>
        ) : !feedbackOn ? (
          <div className="space-y-2">
            <p className="text-[12px] text-ink-faint">
              Feedback sends the text you choose, with this session's exercise, focus and question, to {provider!.label || provider!.kind}. You see exactly what goes before
              each request. It's separate from Adapt.
            </p>
            <button
              type="button"
              className={secondary}
              onClick={() => void settingsApi.set({ practice: { feedback: true } }).catch((e) => setError(errorMessage(e)))}
            >
              Turn on feedback
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="space-y-1">
              <p className="font-medium">{review ? "Get feedback again" : "Get feedback"}</p>
              {scopeButtons(false)}
            </div>
            {review && (
              <div className="space-y-1">
                <p className="font-medium">Compare revision</p>
                <p className="text-[12px] text-ink-faint">Asks the same question of the text you had feedback on and your revision.</p>
                {scopeButtons(true)}
              </div>
            )}
            {!review && <p className="text-[12px] text-ink-faint">Or review it yourself: answer the question from your draft.</p>}
          </div>
        )}
        {error && (
          <p role="alert" className="rounded-md bg-ink/5 px-2 py-1.5 text-[12px] text-ink/80">
            {error}
          </p>
        )}
        {review && !pending && (
          <button type="button" className={quiet} onClick={() => void practice.setReview(number, null).catch((e) => setError(errorMessage(e)))}>
            Clear feedback
          </button>
        )}
      </section>

      <section aria-label="Takeaway" className="space-y-1.5 border-t border-ink/10 pt-3">
        <label htmlFor="practice-pin" className="block font-medium">
          Pin a takeaway <span className="font-normal text-ink-faint">(optional)</span>
        </label>
        <p className="text-[12px] text-ink-faint">One thing to remember. It shows beside your next exercises.</p>
        <div className="flex gap-1">
          <input
            id="practice-pin"
            ref={pinField}
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            maxLength={300}
            placeholder="Show where the ink lands"
            className="min-w-0 flex-1 rounded-md bg-ink/5 px-2 py-1 outline-none placeholder:text-ink-faint focus:ring-1 focus:ring-ink/20"
          />
          <button
            type="button"
            className={secondary}
            disabled={!pin.trim()}
            onClick={() =>
              void practice.pin({ session: number, text: pin.trim() }).then(
                () => setPin(""),
                (e) => setError(errorMessage(e)),
              )
            }
          >
            Pin
          </button>
        </div>
        {state.pinned && (
          <p className="flex items-baseline gap-2 text-[12px] text-ink/80">
            <span className="min-w-0 flex-1">
              Pinned from session {state.pinned.session}: <span className="italic">{state.pinned.text}</span>
            </span>
            <button type="button" className={quiet} onClick={() => void practice.pin(null).catch((e) => setError(errorMessage(e)))}>
              Unpin
            </button>
          </p>
        )}
      </section>

      <div className="space-y-2 border-t border-ink/10 pt-3">
        <p className="text-[12px] text-ink-faint">There's no grade and no word count. Finish whenever you like.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondary} onClick={props.onBack}>
            Back to the text
          </button>
          <button type="button" className={primary} onClick={props.onComplete}>
            Mark complete
          </button>
        </div>
      </div>
    </div>
  );
}

/** The lines that changed, side by side, and what the model said changed. */
function ComparisonView({ review }: { review: Review }) {
  const c = review.comparison!;
  const lines = changedLines(review.excerpt, c.excerpt);
  return (
    <section aria-label="Comparison" className="space-y-2 rounded-lg border border-ink/10 p-3">
      <p className={label}>Compare revision</p>
      {lines.length > 0 && (
        <div className="grid grid-cols-2 gap-2 text-[12.5px]">
          <p className="text-[11px] text-ink-faint">Before</p>
          <p className="text-[11px] text-ink-faint">After</p>
          {lines.map((l, i) => (
            <div key={i} className="contents">
              <p className="rounded bg-ink/5 p-1.5 font-serif">{l.before || "—"}</p>
              <p className="rounded bg-ink/5 p-1.5 font-serif">{l.after || "—"}</p>
            </div>
          ))}
        </div>
      )}
      <dl className="space-y-1">
        {(
          [
            ["Clearer", c.clearer],
            ["Lost", c.lost],
            ["Unresolved", c.unresolved],
          ] as const
        ).map(([k, v]) =>
          v ? (
            <div key={k}>
              <dt className="inline font-medium">{k}: </dt>
              <dd className="inline">{v}</dd>
            </div>
          ) : null,
        )}
      </dl>
      <p className="text-[12px] text-ink-faint">Both versions are yours; Still changed neither.</p>
    </section>
  );
}
