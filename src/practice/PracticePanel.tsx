// The Practice panel (ARCHITECTURE.md section 20): choose a course, preview
// and optionally adapt it, then start, resume, finish and reflect on one
// session at a time. It slides in from the right when opened from the
// library and loads nothing before that. Course text is shown as plain text.

import { useEffect, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { order } from "../workspace/layout";
import { PANELS, type Side } from "../workspace/model";
import { aiSettings, errorMessage, type Settings } from "../platform/commands";
import { nextSession, onPracticeChanged, practice, type Practice } from "./api";
import crossingBook from "./crossing-book.md?raw";
// Kept in docs/ as plain files so the website can link them too.
import coursePrompt from "../../docs/practice/prompt.md?raw";
import courseTemplate from "../../docs/practice/template.md?raw";
import { SessionReview, type DraftAccess } from "./SessionReview";
import { FORMAT_EXAMPLE, displayParagraphs, parseAdaptReply, parsePlanMarkdown, planToMarkdown, type Plan } from "./plan";

export interface PracticePanelProps {
  settings: Settings;
  /** This window’s panel width in CSS pixels. */
  width: number;
  side: Side;
  available: number;
  docked: boolean;
  /** While previewing, use the inspector slider instead of the grip. */
  onResize?(width: number): void;
  /** Saves a width the writer chose. */
  onWidth(width: number): void;
  onClose(): void;
  /** Opens a document in a tab, or selects the tab that has it. */
  onOpen(path: string): Promise<void>;
  /** Unfolds a session's exercise card above its draft. */
  onShowExercise(number: number): void;
  /** The tab in this window that has the draft at `path`, if one does. */
  draft(path: string): DraftAccess | null;
}

interface Source {
  /** The course text Adapt would send. */
  text: string;
  /** The imported file, or null for the bundled course. */
  path: string | null;
  name: string;
  aiOff: boolean;
}

type View =
  | { kind: "home"; note?: string }
  | { kind: "choose"; errors?: string[] }
  | { kind: "preview"; source: Source; plan: Plan | null; warnings: string[]; adapted: boolean; errors?: string[] }
  | { kind: "reflect"; number: number };

// The writer drags the inside edge of the panel.
const DEFAULT_WIDTH = PANELS.practice.width;

const button = "rounded-lg px-3 py-1 text-[13px] font-medium";
const primary = `${button} bg-ink text-paper disabled:opacity-40`;
const secondary = `${button} text-ink hover:bg-ink/10 disabled:opacity-40`;
const quiet = "rounded px-1.5 py-0.5 text-[12px] text-ink-faint hover:bg-ink/5 hover:text-ink";

function Text({ text, className = "" }: { text: string; className?: string }) {
  return (
    <div className={`space-y-2 ${className}`}>
      {displayParagraphs(text).map((p, i) => (
        <p key={i} className="whitespace-pre-line">
          {p}
        </p>
      ))}
    </div>
  );
}

export function PracticePanel(props: PracticePanelProps) {
  const [state, setState] = useState<Practice | null | undefined>(undefined);
  const [view, setView] = useState<View>({ kind: "home" });
  const [error, setError] = useState<string | null>(null);
  const clampWidth = (w: number) => Math.round(Math.min(Math.max(w, 288), Math.max(288, props.available * 0.7)));
  const width = clampWidth(props.width);
  const left = props.side === "left";
  const chooseWidth = (w: number) => {
    props.onResize?.(w);
    props.onWidth(w);
  };

  useEffect(() => {
    void practice.get().then(setState, (e) => setError(errorMessage(e)));
    const un = onPracticeChanged(setState);
    return () => void un.then((f) => f());
  }, []);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      if (e.target instanceof Element && e.target.closest('[data-customize], [role="search"], [data-review-prompt]')) return;
      props.onClose();
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [props.onClose]);

  const run = async <T,>(f: () => Promise<T>): Promise<T | undefined> => {
    setError(null);
    try {
      return await f();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const preview = (source: Source) => {
    const r = parsePlanMarkdown(source.text);
    setView({ kind: "preview", source, plan: r.ok ? r.plan : null, warnings: [], adapted: false, errors: r.ok ? undefined : r.errors });
  };

  const open = async (number: number, show: boolean) => {
    if (!state) return;
    const path = await run(() => practice.start(number));
    if (!path) return;
    await run(() => props.onOpen(path));
    // Writing starts now; Practice gets out of the way.
    props.onClose();
    if (show) props.onShowExercise(number);
  };

  let body: ReactNode;
  if (state === undefined) {
    body = null;
  } else if (view.kind === "preview") {
    body = (
      <Preview
        key={view.source.text + view.adapted}
        view={view}
        settings={props.settings}
        replacing={state?.plan.title ?? null}
        onBack={() => setView(state ? { kind: "home" } : { kind: "choose" })}
        onAdapted={(plan, warnings) => setView({ ...view, plan, warnings, adapted: true, errors: undefined })}
        onAccept={async (plan) => {
          const next = await run(() => practice.setPlan(plan));
          if (next) {
            setState(next);
            setView({ kind: "home" });
          }
        }}
      />
    );
  } else if (!state || view.kind === "choose") {
    body = (
      <Choose
        errors={view.kind === "choose" ? view.errors : undefined}
        hasPlan={!!state}
        onBack={() => setView({ kind: "home" })}
        onBundled={() => preview({ text: crossingBook, path: null, name: "The Crossing Book", aiOff: false })}
        onImport={async () => {
          const c = await run(() => practice.chooseCourse());
          if (c) preview({ text: c.text, path: c.path, name: c.name, aiOff: c.aiOff });
        }}
        onSaveTemplate={() => void run(() => practice.export("Save template", "Practice template", courseTemplate))}
      />
    );
  } else if (view.kind === "reflect") {
    const s = state.plan.sessions[view.number - 1];
    const path = state.drafts[view.number];
    body = (
      <SessionReview
        state={state}
        number={view.number}
        settings={props.settings}
        draft={() => (path ? props.draft(path) : null)}
        onOpenDraft={async () => {
          if (path) await run(() => props.onOpen(path));
        }}
        onBack={() => {
          setView({ kind: "home" });
          if (path) void run(() => props.onOpen(path));
        }}
        onComplete={async () => {
          const next = await run(() => practice.complete(view.number, true));
          if (next !== undefined) setView({ kind: "home", note: `“${s.title}” is complete.` });
        }}
      />
    );
  } else {
    body = (
      <Home
        state={state}
        note={view.note}
        onStart={(n) => void open(n, true)}
        onResume={(n) => void open(n, false)}
        onShow={(n) => void open(n, true)}
        onFinish={(n) => setView({ kind: "reflect", number: n })}
        onOpenDraft={(path) => void run(() => props.onOpen(path))}
        onUndo={(n) => void run(() => practice.complete(n, false))}
        onChange={() => setView({ kind: "choose" })}
        onExport={() => void run(() => practice.export("Export plan", state.plan.title, planToMarkdown(state.plan)))}
        onRemove={async () => {
          const next = await run(() => practice.setPlan(null));
          if (next === null) setView({ kind: "choose" });
        }}
      />
    );
  }

  const resize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    let last = width;
    const move = (m: PointerEvent) => props.onResize?.((last = clampWidth(left ? m.clientX : props.available - m.clientX)));
    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("lostpointercapture", stop);
      props.onWidth(last);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", stop);
  };

  return (
    <aside
      aria-label="Practice"
      data-workspace-panel="practice"
      data-dock={props.docked}
      data-side={props.side}
      style={{ width, order: order(props.side, 2) }}
      className="flex max-w-full flex-col bg-paper font-sans text-[13px] text-ink"
    >
      <div
        hidden={!props.onResize}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize Practice"
        aria-valuenow={width}
        tabIndex={0}
        title="Drag to resize; double-click to reset"
        onPointerDown={resize}
        onDoubleClick={() => chooseWidth(DEFAULT_WIDTH)}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") chooseWidth(clampWidth(width + (left ? -16 : 16)));
          if (e.key === "ArrowRight") chooseWidth(clampWidth(width + (left ? 16 : -16)));
        }}
        style={{ [left ? "right" : "left"]: -4 }}
        className="absolute inset-y-0 z-10 w-2 touch-none cursor-col-resize outline-none hover:bg-ink/10 focus-visible:bg-ink/10"
      />
      <div className="h-11 shrink-0" data-tauri-drag-region />
      <header className="flex items-center justify-between px-4 pb-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-faint">Practice</h2>
        <button type="button" aria-label="Close Practice" className={quiet} onClick={props.onClose}>
          Close
        </button>
      </header>
      {error && (
        <p role="alert" className="mx-4 mb-2 rounded-md bg-ink/5 px-2 py-1.5 text-[12px] text-ink/80">
          {error}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">{body}</div>
    </aside>
  );
}

function Confirm(props: { text: string; action: string; onYes(): void; onNo(): void }) {
  return (
    <div role="alertdialog" aria-label={props.action} className="space-y-2 border-t border-ink/10 pt-3">
      <p>{props.text}</p>
      <div className="flex gap-2">
        <button type="button" className={primary} onClick={props.onYes}>
          {props.action}
        </button>
        <button type="button" className={secondary} onClick={props.onNo}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function Choose(props: { errors?: string[]; hasPlan: boolean; onBack(): void; onBundled(): void; onImport(): void; onSaveTemplate(): void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-3 p-4">
      <p className="text-ink/80">One small exercise each time you sit down to write. Choose a course to start.</p>
      <button type="button" onClick={props.onBundled} className="block w-full rounded-lg border border-ink/10 p-3 text-left hover:bg-ink/5">
        <span className="block font-serif text-[16px]">The Crossing Book</span>
        <span className="block text-[12px] text-ink-faint">Seven scenes at one crossing place, about fifteen minutes each. Included with Still.</span>
      </button>
      <button type="button" onClick={props.onImport} className="block w-full rounded-lg border border-dashed border-ink/20 p-3 text-left hover:bg-ink/5">
        <span className="block">Import a Markdown file…</span>
        <span className="block text-[12px] text-ink-faint">A finished plan, or with AI on, any course to adapt.</span>
      </button>
      {props.errors && <FormatHelp errors={props.errors} />}
      <section aria-label="Write your own course" className="space-y-1 pt-2">
        <p className="text-[12px] text-ink-faint">
          To write your own course, fill in the template, or paste the prompt into any AI chat with your idea and save its answer as a .md file. Then import it.
        </p>
        <div className="flex flex-wrap gap-1">
          <button type="button" className={quiet} onClick={props.onSaveTemplate}>
            Save template…
          </button>
          <button
            type="button"
            className={quiet}
            onClick={() => void navigator.clipboard.writeText(coursePrompt).then(() => setCopied(true))}
          >
            {copied ? "Prompt copied" : "Copy AI prompt"}
          </button>
        </div>
      </section>
      {props.hasPlan && (
        <button type="button" className={quiet} onClick={props.onBack}>
          Back to your plan
        </button>
      )}
    </div>
  );
}

function FormatHelp({ errors }: { errors: string[] }) {
  return (
    <div role="alert" className="space-y-2 rounded-lg bg-ink/5 p-3">
      <p className="font-medium">This file isn't a finished plan yet.</p>
      <ul className="list-disc space-y-1 pl-4 text-[12px] text-ink/80">
        {errors.slice(0, 6).map((e, i) => (
          <li key={i}>{e}</li>
        ))}
      </ul>
      <p className="text-[12px] text-ink-faint">A finished plan looks like this:</p>
      <pre className="overflow-x-auto whitespace-pre-wrap rounded-md bg-paper p-2 font-mono text-[11px] leading-relaxed text-ink/80">{FORMAT_EXAMPLE}</pre>
    </div>
  );
}

function Preview(props: {
  view: Extract<View, { kind: "preview" }>;
  settings: Settings;
  replacing: string | null;
  onBack(): void;
  onAdapted(plan: Plan, warnings: string[]): void;
  onAccept(plan: Plan): void;
}) {
  const { view } = props;
  const ai = aiSettings(props.settings.ai);
  const provider = ai.providers.find((p) => p.id === ai.onDemandModel.provider);
  const canAdapt = ai.enabled && !!provider && !!ai.onDemandModel.model && !view.source.aiOff;
  const [prefs, setPrefs] = useState("");
  const [sending, setSending] = useState(false);
  const [adaptErrors, setAdaptErrors] = useState<string[] | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);

  const adapt = async () => {
    setSending(true);
    setAdaptErrors(null);
    try {
      const reply = await practice.adapt(view.source.text, prefs, view.source.path);
      const r = parseAdaptReply(reply);
      if (r.ok) props.onAdapted(r.plan, r.warnings);
      else setAdaptErrors(r.errors);
    } catch (e) {
      setAdaptErrors([errorMessage(e)]);
    }
    setSending(false);
  };

  const plan = view.plan;
  // Preferences typed but never sent; Accept would drop them without a word.
  const unsent = canAdapt && !view.adapted && !!prefs.trim();
  return (
    <div className="space-y-4 p-4">
      {plan ? (
        <>
          <div>
            <p className="text-[12px] text-ink-faint">{view.adapted ? "Adapted plan" : view.source.name}</p>
            <h3 className="font-serif text-[18px] leading-snug">{plan.title}</h3>
            <p className="text-[12px] text-ink-faint">
              {plan.sessions.length} {plan.sessions.length === 1 ? "session" : "sessions"}
            </p>
          </div>
          {view.warnings.length > 0 && (
            <div role="note" className="space-y-1 rounded-lg border border-ink/15 p-3">
              <p className="text-[12px] font-medium">The model flagged these in the course. They're advice; check them yourself.</p>
              <ul className="list-disc space-y-1 pl-4 text-[12px] text-ink/80">
                {view.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}
          <section aria-label="First exercise" className="rounded-lg bg-ink/5 p-3">
            <p className="text-[12px] text-ink-faint">First exercise · {plan.sessions[0].title}</p>
            <Text text={plan.sessions[0].exercise} className="mt-1 font-serif text-[15px] leading-relaxed" />
            {plan.sessions[0].focus && <p className="mt-2 text-[12px] text-ink-faint">Focus: {plan.sessions[0].focus}</p>}
            <p className="mt-1 text-[12px] text-ink-faint">Look back: {plan.sessions[0].reflection}</p>
          </section>
          {plan.sessions.length > 1 && (
            <ol start={2} className="list-decimal space-y-0.5 pl-6 text-ink/80">
              {plan.sessions.slice(1).map((s, i) => (
                <li key={i}>
                  {s.title}
                  {s.revisit && <span className="text-ink-faint"> · builds on {s.revisit}</span>}
                </li>
              ))}
            </ol>
          )}
        </>
      ) : (
        <FormatHelp errors={view.errors ?? []} />
      )}

      {!view.adapted && (
        <section aria-label="Adapt" className="space-y-2 border-t border-ink/10 pt-3">
          <label htmlFor="practice-prefs" className="block font-medium">
            Make it yours <span className="font-normal text-ink-faint">(optional)</span>
          </label>
          {canAdapt ? (
            <>
              <input
                id="practice-prefs"
                value={prefs}
                onChange={(e) => {
                  setPrefs(e.target.value);
                  setConfirmReplace(false);
                }}
                onKeyDown={(e) => e.key === "Enter" && !sending && void adapt()}
                placeholder="Morytania, political intrigue, 15 minutes"
                // Place and character names are what people type here.
                autoCorrect="off"
                className="w-full rounded-md bg-ink/5 px-2 py-1 outline-none placeholder:text-ink-faint focus:ring-1 focus:ring-ink/20"
              />
              <p className="text-[12px] text-ink-faint">
                A setting, genre or time budget. Adapt asks AI to rewrite every exercise with them; nothing changes until you Adapt.
              </p>
            </>
          ) : (
            <p className="text-[12px] text-ink-faint">
              {view.source.aiOff
                ? "Fitting a course to your setting or time uses AI, and AI is off for the page this course came from, so Still won't send it anywhere. The plan above works as it is."
                : ai.enabled
                  ? "Fitting a course to your setting or time uses AI. Choose a model for on-demand requests in Settings › AI to use it. The plan above works as it is."
                  : "Fitting a course to your setting or time uses AI, which is off. Turn it on in Settings › AI to use it. The plan above works as it is."}
            </p>
          )}
          {canAdapt && (
            <div className="space-y-1">
              <button type="button" className={secondary} disabled={sending} onClick={() => void adapt()}>
                {sending ? "Adapting…" : "Adapt"}
              </button>
              <p className="text-[12px] text-ink-faint">
                Sends the course ({view.source.text.length.toLocaleString()} characters) and this text to{" "}
                {provider!.label || provider!.kind} ({ai.onDemandModel.model}), and nothing else: no drafts, history, memory or keys.
              </p>
            </div>
          )}
          {adaptErrors && (
            <div role="alert" className="rounded-lg bg-ink/5 p-3 text-[12px] text-ink/80">
              <p className="font-medium text-ink">The adapted plan couldn't be used.</p>
              <ul className="list-disc pl-4">
                {adaptErrors.slice(0, 6).map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {confirmReplace && plan ? (
        <Confirm
          text={[
            unsent ? `“${prefs.trim()}” hasn't been used: only Adapt changes the plan. Accept it as shown?` : "",
            props.replacing ? `This replaces your plan “${props.replacing}”. Your drafts stay in the library.` : "",
          ]
            .filter(Boolean)
            .join(" ")}
          action={props.replacing ? "Replace plan" : "Accept as shown"}
          onYes={() => props.onAccept(plan)}
          onNo={() => setConfirmReplace(false)}
        />
      ) : (
        <div className="flex gap-2 border-t border-ink/10 pt-3">
          <button
            type="button"
            className={primary}
            disabled={!plan}
            onClick={() => {
              if (!plan) return;
              if (props.replacing || unsent) setConfirmReplace(true);
              else props.onAccept(plan);
            }}
          >
            Accept plan
          </button>
          <button type="button" className={secondary} onClick={props.onBack}>
            Discard
          </button>
        </div>
      )}
    </div>
  );
}

function Home(props: {
  state: Practice;
  note?: string;
  onStart(n: number): void;
  onResume(n: number): void;
  onShow(n: number): void;
  onFinish(n: number): void;
  onOpenDraft(path: string): void;
  onUndo(n: number): void;
  onChange(): void;
  onExport(): void;
  onRemove(): void;
}) {
  const { state } = props;
  const { plan, drafts } = state;
  const done = new Set(state.completed);
  const n = nextSession(state);
  const s = n ? plan.sessions[n - 1] : null;
  const started = n !== null && !!drafts[n];
  const earlier = s?.revisit ? drafts[s.revisit] : undefined;
  const [confirmRemove, setConfirmRemove] = useState(false);

  return (
    <div className="space-y-4 p-4">
      <div>
        <h3 className="font-serif text-[18px] leading-snug">{plan.title}</h3>
        <p className="text-[12px] text-ink-faint">
          {done.size} of {plan.sessions.length} complete
        </p>
      </div>
      {props.note && (
        <p role="status" className="text-[12px] text-ink/80">
          {props.note} {s ? "Continue now, or come back whenever you like." : ""}
        </p>
      )}

      {s && n ? (
        <section aria-label={started ? "Unfinished session" : "Next session"} className="space-y-3 rounded-lg bg-ink/5 p-3">
          <p className="text-[12px] text-ink-faint">
            {started ? "Unfinished" : "Next"} · Session {n}
          </p>
          <h4 className="font-serif text-[16px] leading-snug">{s.title}</h4>
          {!started && <Text text={s.exercise} className="font-serif text-[14px] leading-relaxed text-ink/90" />}
          {s.focus && !started && <p className="text-[12px] text-ink/80"><span className="text-ink-faint">Focus </span>{s.focus}</p>}
          {started && <p className="font-serif text-[14px] leading-snug text-ink/90">{s.reflection}</p>}
          {state.pinned && state.pinned.session < n && (
            <p className="text-[12px] text-ink/80">
              <span className="text-ink-faint">Pinned </span>
              <span className="italic">{state.pinned.text}</span>
            </p>
          )}
          {earlier && (
            <button type="button" className={`${quiet} block`} onClick={() => props.onOpenDraft(earlier)}>
              Open “{plan.sessions[s.revisit! - 1].title}” in another tab
            </button>
          )}
          {s.revisit && !earlier && (
            <p className="text-[12px] text-ink-faint">This builds on session {s.revisit}, which has no draft yet.</p>
          )}
          <div className="flex flex-wrap gap-2">
            {started ? (
              <>
                <button type="button" className={primary} onClick={() => props.onResume(n)}>
                  Resume
                </button>
                <button type="button" className={secondary} onClick={() => props.onShow(n)}>
                  Show exercise
                </button>
                <button type="button" className={secondary} onClick={() => props.onFinish(n)}>
                  Review
                </button>
              </>
            ) : (
              <button type="button" className={primary} onClick={() => props.onStart(n)}>
                Start
              </button>
            )}
          </div>
        </section>
      ) : (
        <p className="rounded-lg bg-ink/5 p-3">Every session is complete. Your drafts are in the library under Practice.</p>
      )}

      <ol aria-label="Sessions" className="space-y-0.5">
        {plan.sessions.map((x, i) => {
          const k = i + 1;
          const draft = drafts[k];
          return (
            <li key={k} className="flex items-center gap-2">
              <span aria-label={done.has(k) ? "Complete" : undefined} className="w-4 shrink-0 text-center text-ink-faint">
                {done.has(k) ? "✓" : k}
              </span>
              {draft ? (
                <button type="button" className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => props.onOpenDraft(draft)}>
                  {x.title}
                </button>
              ) : (
                <span className="min-w-0 flex-1 truncate text-ink/60">{x.title}</span>
              )}
              {done.has(k) && (
                <button type="button" className={quiet} onClick={() => props.onUndo(k)} aria-label={`Mark “${x.title}” not complete`}>
                  Undo
                </button>
              )}
            </li>
          );
        })}
      </ol>

      {confirmRemove ? (
        <Confirm
          text={`Remove the plan “${plan.title}”? Your drafts stay in the library.`}
          action="Remove plan"
          onYes={props.onRemove}
          onNo={() => setConfirmRemove(false)}
        />
      ) : (
        <div className="flex flex-wrap gap-1 border-t border-ink/10 pt-3">
          <button type="button" className={quiet} onClick={props.onExport}>
            Export plan…
          </button>
          <button type="button" className={quiet} onClick={props.onChange}>
            Change course…
          </button>
          <button type="button" className={quiet} onClick={() => setConfirmRemove(true)}>
            Remove plan
          </button>
        </div>
      )}
    </div>
  );
}
