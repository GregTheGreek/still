// A session's review in the Practice panel (ARCHITECTURE.md section 20):
// the focus and the question, feedback from the writer's provider on the
// selection or the whole draft as a short write-up whose quoted lines select
// their passage, Compare revision, a takeaway to pin for the
// next exercise, and Mark complete. One click sends, as Adapt does (Greg's
// call on 2026-12-27); a line under the buttons says where it goes and what
// it holds. Model text is plain text.

import { useEffect, useRef, useState } from "react";
import { aiSettings, errorMessage, pageAi, settings as settingsApi, type Settings } from "../platform/commands";
import { practice, type Practice } from "./api";
import { changedLines, isStale, readComparison, readReview, type Point, type Quote, type Review, type Scope } from "./review";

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

  const send = async (compare: boolean, scope: Scope) => {
    setError(null);
    setNote(null);
    const text = textFor(scope);
    if (typeof text !== "string") return setError(text.error);
    if (compare && review && text === review.excerpt.trim())
      return setError("This is the text you had feedback on. Edit it, then compare.");
    setSending(true);
    try {
      const reply = await practice.feedback(number, text, compare);
      let dropped: number;
      if (compare && review) {
        const r = readComparison(reply, review.excerpt, text, scope);
        if (!r.ok) throw new Error(r.error);
        await practice.setReview(number, { ...review, comparison: r.value });
        dropped = r.dropped;
      } else {
        const r = readReview(reply, text, scope);
        if (!r.ok) throw new Error(r.error);
        await practice.setReview(number, r.value);
        dropped = r.dropped;
      }
      if (dropped) setNote(`Still left out ${dropped === 1 ? "one part" : `${dropped} parts`} of the answer that quoted words not in your text or didn't fit the format.`);
    } catch (e) {
      // The draft and progress are as they were.
      setError(`No feedback this time: ${errorMessage(e)}`);
    }
    setSending(false);
  };

  const show = async (q: Quote) => {
    const n = { quote: q.text, before: q.before, after: q.after };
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

  const scopeButtons = (compare: boolean) => (
    <div className="flex flex-wrap items-center gap-1">
      <button type="button" className={secondary} disabled={sending} onClick={() => void send(compare, "selection")}>
        Selection
      </button>
      <button type="button" className={secondary} disabled={sending} onClick={() => void send(compare, "draft")}>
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

  const pinText = (text: string) => {
    setPin(text.length > 300 ? `${text.slice(0, 299)}…` : text);
    pinField.current?.focus();
  };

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
            <FeedbackView review={review} question={s.reflection} faded={stale} onShow={show} onPin={pinText} />
            {review.comparison && <ComparisonView review={review} onShow={show} onPin={pinText} />}
          </div>
        )}
        {note && (
          <p role="status" className="text-[12px] text-ink-faint">
            {note}
          </p>
        )}

        {blocked ? (
          <p className="text-[12px] text-ink-faint">{blocked} You can review it yourself: answer the question from your draft.</p>
        ) : !feedbackOn ? (
          <div className="space-y-2">
            <p className="text-[12px] text-ink-faint">
              Feedback sends the text you choose, with this session's exercise, focus and question, to {provider!.label || provider!.kind} as soon as you click.
              It's separate from Adapt.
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
            <p className="text-[12px] text-ink-faint">
              {sending
                ? "Waiting for feedback…"
                : `Sends the text you choose${review ? " (to compare, with the text you had feedback on)" : ""}, with this session's exercise, focus and question, to ${provider!.label || provider!.kind} (${ai.onDemandModel.model}), and nothing else: no other session, draft or writing history. The model can't use tools or change your draft.`}
            </p>
            {!review && <p className="text-[12px] text-ink-faint">Or review it yourself: answer the question from your draft.</p>}
          </div>
        )}
        {error && (
          <p role="alert" className="rounded-md bg-ink/5 px-2 py-1.5 text-[12px] text-ink/80">
            {error}
          </p>
        )}
        {review && !sending && (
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

/** A quoted line from the text. A click selects it in the draft when the
 *  words occur once there; otherwise it is only shown. */
function QuoteLine({ quote, onShow }: { quote: Quote; onShow?: (q: Quote) => void }) {
  const text = <span className="font-serif text-[14px] italic leading-snug text-ink/85">“{quote.text}”</span>;
  return onShow && quote.anchored ? (
    <button
      type="button"
      title="Show in text"
      className="block w-full rounded-r border-l-2 border-ink/15 py-0.5 pl-2 text-left hover:border-ink/40 hover:bg-ink/5"
      onClick={() => onShow(quote)}
    >
      {text}
    </button>
  ) : (
    <blockquote className="border-l-2 border-ink/15 py-0.5 pl-2">{text}</blockquote>
  );
}

/** A numbered list of points: headline, quoted lines, why and what to try. */
function Points(props: { title: string; points: Point[]; onShow?: (q: Quote) => void; onPin(text: string): void }) {
  if (!props.points.length) return null;
  return (
    <section aria-label={props.title} className="space-y-2">
      <h3 className={label}>{props.title}</h3>
      <ol className="space-y-3">
        {props.points.map((p, i) => (
          <li key={i} className="space-y-1.5">
            <p className="font-medium leading-snug">
              <span className="text-ink-faint">{i + 1}. </span>
              {p.point}
            </p>
            {p.quotes.map((q, k) => (
              <QuoteLine key={k} quote={q} onShow={props.onShow} />
            ))}
            <p className="leading-relaxed text-ink/90">{p.why}</p>
            {p.try && (
              <p className="leading-relaxed text-ink/90">
                <span className="font-medium">Try: </span>
                {p.try}{" "}
                <button type="button" className={quiet} onClick={() => props.onPin(p.try!)}>
                  Pin…
                </button>
              </p>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The review as a short write-up, in the order a teacher would give it. */
function FeedbackView(props: { review: Review; question: string; faded: boolean; onShow(q: Quote): void; onPin(text: string): void }) {
  const r = props.review;
  return (
    <div className={`space-y-4 ${props.faded ? "opacity-60" : ""}`}>
      {r.summary && <p className="font-serif text-[15px] leading-relaxed text-ink">{r.summary}</p>}
      {r.missing && <p className="rounded-md bg-ink/5 px-2 py-1.5 text-[12px] text-ink/80">Missing: {r.missing}</p>}
      <Points title="What works" points={r.works} onShow={props.onShow} onPin={props.onPin} />
      <Points title="What to improve" points={r.improve} onShow={props.onShow} onPin={props.onPin} />
      {r.lookBack && (
        <section aria-label="Your Look back question" className="space-y-1.5">
          <h3 className={label}>Your Look back question</h3>
          <p className="text-ink/80">{props.question}</p>
          <QuoteLine quote={r.lookBack.quote} onShow={props.onShow} />
          <p className="leading-relaxed text-ink/90">{r.lookBack.why}</p>
        </section>
      )}
      {r.next && (
        <section aria-label="For your next session" className="space-y-1.5 rounded-lg bg-ink/5 p-3">
          <h3 className={label}>For your next session</h3>
          <p className="leading-relaxed">{r.next}</p>
          <button type="button" className={quiet} onClick={() => props.onPin(r.next!)}>
            Pin…
          </button>
        </section>
      )}
    </div>
  );
}

/** The lines that changed, side by side, and what the model said changed. */
function ComparisonView({ review, onShow, onPin }: { review: Review; onShow(q: Quote): void; onPin(text: string): void }) {
  const c = review.comparison!;
  const lines = changedLines(review.excerpt, c.excerpt);
  return (
    <section aria-label="Comparison" className="space-y-3 rounded-lg border border-ink/10 p-3">
      <p className={label}>Compare revision</p>
      {c.summary && <p className="font-serif text-[15px] leading-relaxed text-ink">{c.summary}</p>}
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
      <Points title="Clearer" points={c.clearer} onShow={onShow} onPin={onPin} />
      {/* Quotes from the earlier version, which the draft no longer holds. */}
      <Points title="Lost" points={c.lost} onPin={onPin} />
      <Points title="Still open" points={c.unresolved} onShow={onShow} onPin={onPin} />
      {c.next && (
        <p className="leading-relaxed">
          <span className="font-medium">Next: </span>
          {c.next}{" "}
          <button type="button" className={quiet} onClick={() => onPin(c.next!)}>
            Pin…
          </button>
        </p>
      )}
      <p className="text-[12px] text-ink-faint">Both versions are yours; Still changed neither.</p>
    </section>
  );
}
