/** The review layer's entry point, loaded lazily by the app only when AI is
 *  on: `const { startReview } = await import("../review")`. It attaches to
 *  the editor through `EditorHandle` alone (ARCHITECTURE.md, sections 3, 7-12). */

import { createElement, type ReactNode } from "react";
import type { EditorHandle } from "../editor/editor-handle";
import {
  errorMessage,
  type CardDecision,
  type DocKey,
  type Dossier,
  type Feedback,
  type PauseReason,
  type ReviewContext,
} from "../platform/commands";
import { AmbientTrigger, reviewContext } from "./ambient-trigger";
import { defaultBackend, type AiBackend } from "./backend";
import { describeSuggestion, editDecisions, suggestion, type Suggestion } from "./learning";
import { notesMeta, notesOf, notesPlugin, type PlacedNote } from "./notes-plugin";
import { findUnique, locateOwnNotes } from "./own-notes";
import { createProposals, type PendingProposal } from "./proposals-plugin";
import { Store } from "./store";
import { ReviewUI } from "./ReviewUI";
import "./review.css";

export interface ReviewOptions {
  editor: EditorHandle;
  /** The document's key now: it changes when the file is renamed. */
  doc: () => DocKey;
  /** The document's title, sent as context. */
  title: () => string;
  /** Ambient review (settings `ai.ambient.enabled`); on-demand works either way. */
  ambient: boolean;
  /** Research (settings `ai.research.enabled`). */
  research: boolean;
  /** Where "Save as document" puts a dossier: the library folder in view. */
  libraryFolder?: () => string;
  /** The window closes Practice when research or the activity log opens. */
  onPanelOpen?: () => void;
  /** The tab may close or turn AI off while the backend starts. */
  signal?: AbortSignal;
  backend?: AiBackend;
}

export interface ReviewSession {
  /** Render only in the active tab. The model outlives the mounted controls. */
  readonly ui: ReactNode;
  /** Menu and shortcut actions (see `MENU_ACTIONS`). */
  action(id: MenuAction): void;
  setOptions(options: Partial<Pick<ReviewOptions, "ambient" | "research">>): void;
  research: {
    /** The tab's layout subscribes to the panel's visibility, not its content. */
    isOpen(): boolean;
    subscribe(listener: () => void): () => void;
    /** Runs for the library's Research section. */
    list(): Promise<Dossier[]>;
    /** Opens a run in the research panel. */
    open(id: string): void;
    /** Calls back when a run starts or changes phase. */
    onChange(cb: () => void): () => void;
  };
  /** Closes the research panel and the activity log, for Practice to open in their place. */
  closePanels(): void;
  /** The Practice panel opened or closed: the margin steps aside while it shows. */
  setPracticeOpen(open: boolean): void;
  /** Stop the trigger and cancel the document's work. The caller unmounts `ui`. */
  stop(): void;
}

/** The `menu-action` ids the review layer handles, with their shortcuts. */
export const MENU_ACTIONS = {
  "ai-review": "⌘⇧R",
  "ai-propose": "⌘J",
  "ai-research": "⌘⇧E",
  "ai-toggle-margin": "⌘⇧M",
  "ai-past-research": "",
  "ai-review-activity": "⌘⌥⇧A",
} as const;
export type MenuAction = keyof typeof MENU_ACTIONS;

/** One line of the developer activity log. `faint` is a skip; `card` a
 *  review that added cards; `error` a failure or a pause. */
export interface ActivityEntry {
  at: number;
  tone: "plain" | "faint" | "card" | "error";
  text: string;
}

/** Developer mode keeps the dot visible and opens the activity log from it.
 *  Saved per Mac, like a view preference, and shared by every window. */
const DEV_MODE_KEY = "still.reviewActivity";
const LOG_SIZE = 200;
const PAUSED_LOG: Record<PauseReason, string> = {
  hourly_limit: "paused · this hour's run limit is reached",
  daily_budget: "paused · today's token budget is spent",
  offline: "paused · offline",
  provider_backoff: "paused · backing off after a provider error",
};

export interface ReviewState {
  feedback: Record<string, Feedback>;
  notes: PlacedNote[];
  hot: string | null;
  proposals: PendingProposal[];
  status: { running: number; queued: number; paused: PauseReason | null; runsThisHour: number; maxRunsPerHour: number; tokensToday: number; dailyTokenBudget: number };
  /** Newest first, at most LOG_SIZE: kept even while developer mode is off. */
  activity: ActivityEntry[];
  devMode: boolean;
  /** Only one panel can occupy the workspace at a time. */
  panel: "research" | "activity" | "practice" | null;
  /** A passing message: a provider error or a proposal that failed. */
  notice: string | null;
  marginHidden: boolean;
  suggestion: (Suggestion & ReturnType<typeof describeSuggestion>) | null;
  /** The ⌘J draft. Empty string is a new prompt, null is closed. */
  prompt: string | null;
  /** A proposal on its way. */
  waiting: number | null;
  research: { asking: string | null; dossier: Dossier | null; past: Dossier[] | null };
}

export type ReviewStore = Store<ReviewState>;

/** What the UI can ask of the session. */
export interface ReviewActions {
  decide(id: string, decision: CardDecision): void;
  showEdit(id: string): void;
  copy(id: string): void;
  hover(id: string | null): void;
  answer(remember: boolean): void;
  setInstruction(text: string): void;
  propose(instruction: string): void;
  closePrompt(): void;
  accept(id: string): void;
  reject(id: string): void;
  decideSentence(id: string, index: number, take: boolean | null): void;
  research: {
    setDraft(question: string): void;
    start(question: string): void;
    /** Shows the question form. */
    ask(): void;
    cancel(): void;
    open(id: string): void;
    close(): void;
    /** One step back: from a run to the list of runs, from anywhere else to the text. */
    back(): void;
    insert(sources: number[]): void;
    save(): void;
    past(): void;
  };
  openUrl(url: string): void;
  toggleActivity(): void;
}

export async function startReview(opts: ReviewOptions): Promise<ReviewSession> {
  const backend = opts.backend ?? (await defaultBackend());
  const { commands } = backend;
  const { editor } = opts;
  const { view } = editor;
  let stopped = false;
  const disposed = () => stopped || opts.signal?.aborted || view.isDestroyed;
  if (disposed()) throw new DOMException("Review stopped", "AbortError");
  let options = { ambient: opts.ambient, research: opts.research };

  const store = new Store<ReviewState>({
    feedback: {},
    notes: [],
    hot: null,
    proposals: [],
    status: { running: 0, queued: 0, paused: null, runsThisHour: 0, maxRunsPerHour: 0, tokensToday: 0, dailyTokenBudget: 0 },
    activity: [],
    devMode: localStorage.getItem(DEV_MODE_KEY) === "on",
    panel: null,
    notice: null,
    marginHidden: false,
    suggestion: null,
    prompt: null,
    waiting: null,
    research: { asking: null, dossier: null, past: null },
  });

  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  const notice = (message: string) => {
    if (disposed()) return;
    clearTimeout(noticeTimer);
    store.set({ notice: message });
    noticeTimer = setTimeout(() => store.set({ notice: null }), 6000);
  };
  const fail = (what: string) => (e: unknown) => notice(`${what}: ${errorMessage(e)}`);

  const log = (tone: ActivityEntry["tone"], text: string) =>
    store.set({ activity: [{ at: Date.now(), tone, text }, ...store.get().activity].slice(0, LOG_SIZE) });
  // The start of each block sent, so the log can say which paragraph a step is about.
  const snippets = new Map<string, string>();
  const snippet = (text: string) => {
    const words = text.trim().split(/\s+/);
    return `“${words.slice(0, 5).join(" ")}${words.length > 5 ? "…" : ""}”`;
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key !== DEV_MODE_KEY) return;
    const { panel } = store.get();
    store.set({ devMode: e.newValue === "on", panel: panel === "activity" ? null : panel });
  };

  const proposals = createProposals(editor, (list) => store.set({ proposals: list }));

  const blockIndexAt = (pos: number) => editor.blocks().findIndex((b) => b.from <= pos && pos < b.to);
  const contextAt = (index: number): ReviewContext => reviewContext(view.state.doc, editor.blocks(), index, opts.title());

  // Cards that came back: placed on their quote in the reviewed block, or
  // dropped when the quote is gone or no longer unique.
  function place(blockId: string, items: Feedback[]) {
    const { doc } = view.state;
    const pending = notesOf(view.state).pending.find((p) => p.blockId === blockId);
    const block = pending ?? editor.blocks().find((b) => b.id === blockId);
    const placed: PlacedNote[] = [];
    if (block)
      for (const item of items) {
        const range = findUnique(doc, block.from, block.to, item.quote);
        if (range) placed.push({ id: item.id, ...range, quote: item.quote, changed: false });
      }
    store.set({ feedback: { ...store.get().feedback, ...Object.fromEntries(items.map((f) => [f.id, f])) } });
    const tr = notesMeta(view.state.tr, { type: "add", notes: placed });
    view.dispatch(notesMeta(tr, { type: "settled", blockId }));
  }

  // Saved cards, placed again by their quote and its surroundings.
  async function reopen() {
    const saved = await commands.feedback(opts.doc());
    if (disposed()) return;
    // Feedback events received during this read take precedence over the saved copy.
    const items = saved.filter((f) => f.status !== "dismissed" && !store.get().feedback[f.id]);
    const found = locateOwnNotes(view.state.doc, items);
    const placed = items.flatMap((f, i) => (found[i] ? [{ id: f.id, ...found[i]!, quote: f.quote, changed: false }] : []));
    store.set({ feedback: { ...store.get().feedback, ...Object.fromEntries(items.map((f) => [f.id, f])) } });
    view.dispatch(notesMeta(view.state.tr, { type: "add", notes: placed }));
  }

  let requestSeq = 0;
  // The latest dossier of each run, from its events: a run's first event
  // arrives before researchStart returns its id.
  const dossiers = new Map<string, Dossier>();
  const unlisten = await backend.onEvent((event) => {
    if (disposed() || ("doc" in event && event.doc !== opts.doc())) return;
    switch (event.type) {
      case "feedback":
        place(event.blockId, event.items);
        break;
      case "feedback_removed":
        view.dispatch(notesMeta(view.state.tr, { type: "remove", ids: event.ids }));
        break;
      case "proposal":
        if (event.requestId !== store.get().waiting) break;
        store.set({ waiting: null });
        if (!proposals.show(event.proposal, event.requestId)) notice("The text changed while the edit was prepared.");
        break;
      case "proposal_failed":
        if (event.requestId !== store.get().waiting) break;
        store.set({ waiting: null });
        notice(event.message);
        break;
      case "status": {
        const was = store.get().status.paused;
        if (event.paused !== was) log(event.paused ? "error" : "plain", event.paused ? PAUSED_LOG[event.paused] : "review resumed");
        const { type: _, ...status } = event;
        store.set({ status });
        break;
      }
      case "activity": {
        const who = event.reviewer || "review";
        const block = snippets.get(event.blockId) ?? "";
        const text = event.step === "done" ? `${who} → ${event.detail}` : `${who} ${event.step} · ${event.detail}`;
        const tone = event.step === "skipped" || event.step === "cancelled" ? "faint" : event.step === "failed" ? "error" : event.step === "done" && /^\d+ (card|source)/.test(event.detail) ? "card" : "plain";
        log(tone, event.step === "queued" || event.step === "failed" ? `${block} ${text}`.trim() : text);
        break;
      }
      case "provider_error":
        notice(`${event.provider}: ${event.message}`);
        break;
      case "research": {
        dossiers.set(event.dossier.id, event.dossier);
        const { research } = store.get();
        if (research.dossier?.id === event.dossier.id) store.set({ research: { ...research, dossier: event.dossier } });
        break;
      }
    }
  });

  // Don't install plugins or a trigger for a tab that closed during startup.
  if (disposed()) {
    unlisten();
    throw new DOMException("Review stopped", "AbortError");
  }
  editor.addPlugin(notesPlugin((notes, hot) => store.set({ notes, hot })));
  editor.addPlugin(proposals.plugin);
  window.addEventListener("storage", onStorage);

  const submitBlock = (block: { id: string; from: number; to: number; markdown: string }, trigger: "sentence" | "paragraph" | "on_demand", context: ReviewContext) => {
    view.dispatch(notesMeta(view.state.tr, { type: "pending", review: { blockId: block.id, from: block.from, to: block.to } }));
    const node = view.state.doc.nodeAt(block.from);
    const text = node?.textContent ?? "";
    snippets.set(block.id, snippet(text));
    const words = text.split(/\s+/).filter(Boolean).length;
    log("plain", `${snippet(text)} sent · ${trigger === "on_demand" ? "Review this" : `${trigger} end`} · ${words} words`);
    return commands.submit({ doc: opts.doc(), blockId: block.id, markdown: block.markdown, text: node?.textContent ?? "", trigger, context });
  };

  let trigger: AmbientTrigger | null = null;
  const setTrigger = () => {
    trigger?.stop();
    trigger = options.ambient
      ? new AmbientTrigger({ editor, title: opts.title, submit: submitBlock, onSkip: (text, why) => log("faint", `${snippet(text)} not sent · ${why}`) })
      : null;
  };
  setTrigger();

  async function checkLearning() {
    const s = suggestion(await commands.decisions(), Date.now());
    store.set({ suggestion: s && { ...s, ...describeSuggestion(s) } });
  }

  const removeNotes = (ids: string[]) => view.dispatch(notesMeta(view.state.tr, { type: "remove", ids }));

  function selectionBlocks() {
    const { from, to, empty } = view.state.selection;
    const blocks = editor.blocks();
    const touched = blocks.filter((b) => b.to > from && b.from < (empty ? from + 1 : to));
    return { blocks: touched, selection: empty ? null : view.state.doc.textBetween(from, to, " "), index: blocks.indexOf(touched[0]) };
  }

  function requestProposal(instruction: string, feedbackId: string | null, blockIndex?: number) {
    const sel = blockIndex === undefined ? selectionBlocks() : { blocks: [editor.blocks()[blockIndex]], selection: null, index: blockIndex };
    if (sel.blocks.length === 0 || sel.index < 0) return;
    const requestId = ++requestSeq;
    store.set({ waiting: requestId, prompt: null });
    commands
      .propose({
        doc: opts.doc(),
        requestId,
        instruction,
        blocks: sel.blocks.map((b) => ({ id: b.id, markdown: b.markdown })),
        selection: sel.selection,
        feedbackId,
        context: contextAt(sel.index),
      })
      .catch((e) => {
        if (store.get().waiting !== requestId) return;
        store.set({ waiting: null });
        fail("The edit request failed")(e);
      });
  }

  function logEdit(changes: { before: string; after: string; take: boolean | null }[]) {
    const entries = editDecisions(changes.map((c) => ({ before: c.before, after: c.after, taken: c.take === true })));
    if (entries.length) commands.record(opts.doc(), entries).then(checkLearning, fail("Couldn't record the decision"));
  }

  function showPanel(panel: ReviewState["panel"], research = store.get().research) {
    if (panel !== store.get().panel && (panel === "research" || panel === "activity")) opts.onPanelOpen?.();
    store.set({ panel, research });
  }

  const ask = (asking: string) => showPanel("research", { asking, dossier: null, past: null });

  // Claim the panel before starting I/O. A late list or dossier shouldn't
  // reopen it over Practice, replace a newer question, or take focus back.
  async function loadResearch(load: () => Promise<Dossier | Dossier[]>, failure: string) {
    const previous = store.get().research;
    const pending = { asking: null, dossier: null, past: null };
    showPanel("research", pending);
    const current = () => !disposed() && store.get().panel === "research" && store.get().research === pending;
    try {
      const result = await load();
      if (!current()) return;
      const research = Array.isArray(result) ? { ...pending, past: result } : { ...pending, dossier: dossiers.get(result.id) ?? result };
      store.set({ research });
    } catch (e) {
      if (!current()) return;
      if (previous.asking !== null || previous.dossier || previous.past) store.set({ research: previous });
      else showPanel(null);
      fail(failure)(e);
    }
  }

  const actions: ReviewActions = {
    decide(id, decision) {
      const f = store.get().feedback[id];
      if (!f) return;
      commands.decide(opts.doc(), id, decision).then(checkLearning, fail("Couldn't record the decision"));
      if (decision === "helpful") {
        store.set({ feedback: { ...store.get().feedback, [id]: { ...f, status: "helpful" } } });
        return;
      }
      // "Don't flag this kind again" clears that kind's open cards too.
      const gone =
        decision === "never"
          ? store.get().notes.filter((n) => {
              const g = store.get().feedback[n.id];
              return g && g.reviewer === f.reviewer && g.kind === f.kind;
            })
          : store.get().notes.filter((n) => n.id === id);
      removeNotes(gone.map((n) => n.id));
    },
    showEdit(id) {
      const note = store.get().notes.find((n) => n.id === id);
      if (!note) return;
      const index = blockIndexAt(note.from);
      if (index >= 0) requestProposal("Reword this passage to address the comment.", id, index);
    },
    copy(id) {
      const f = store.get().feedback[id];
      if (!f) return;
      const sources = f.sources.map((s) => `- ${s.title} (${s.url}): “${s.excerpt}”`).join("\n");
      void navigator.clipboard?.writeText(sources ? `${f.comment}\n\n${sources}` : f.comment);
    },
    hover(id) {
      if (notesOf(view.state).hot !== id) view.dispatch(notesMeta(view.state.tr, { type: "hot", id }));
    },
    answer(remember) {
      const s = store.get().suggestion;
      if (!s) return;
      store.set({ suggestion: null });
      const entry = { reviewer: s.reviewer, kind: s.kind, decision: remember ? ("remembered" as const) : ("later" as const) };
      commands.record(opts.doc(), [entry]).catch(fail("Couldn't record the answer"));
      if (remember)
        commands
          .memoryAdd({ kind: "requirement", scope: "personal", text: s.rule, source: "decision" })
          .then(() => notice("Remembered. You can see and edit it in Settings › AI › Memory."), fail("Couldn't save the memory"));
    },
    setInstruction: (prompt) => store.set({ prompt }),
    propose: (instruction) => requestProposal(instruction, null),
    closePrompt: () => {
      store.set({ prompt: null });
      view.focus();
    },
    accept(id) {
      logEdit(proposals.accept(id));
      view.focus();
    },
    reject(id) {
      logEdit(proposals.reject(id));
      view.focus();
    },
    decideSentence: (id, index, take) => proposals.decide(id, index, take),
    research: {
      setDraft: (asking) => store.set({ research: { ...store.get().research, asking } }),
      start(question) {
        const index = Math.max(0, blockIndexAt(view.state.selection.from));
        const { selection } = selectionBlocks();
        void loadResearch(async () => {
          const id = await commands.researchStart(opts.doc(), question, { ...contextAt(index), selection });
          return dossiers.get(id) ?? commands.researchGet(id);
        }, "Research couldn't start");
      },
      ask: () => ask(""),
      cancel() {
        const d = store.get().research.dossier;
        if (d) commands.researchCancel(d.id).catch(fail("Couldn't cancel"));
      },
      open(id) {
        void loadResearch(() => commands.researchGet(id), "Couldn't open the dossier");
      },
      close: () => {
        showPanel(null, { ...store.get().research, asking: null });
        view.focus();
      },
      back() {
        const { dossier, past } = store.get().research;
        if (dossier && !past) void actions.research.past();
        else actions.research.close();
      },
      insert(sources) {
        const d = store.get().research.dossier;
        const index = blockIndexAt(view.state.selection.from);
        if (!d || index < 0) return;
        const block = editor.blocks()[index];
        const cites = sources
          .map((n) => d.sources.find((s) => s.n === n))
          .flatMap((s) => (s ? [`[${s.title}](${s.url})`] : []))
          .join("; ");
        // Through a proposal like any other change to the text: the citation
        // goes at the end of the block holding the caret.
        const after = block.markdown.replace(/\s*$/, (end) => ` (${cites})${end}`);
        const requestId = ++requestSeq;
        if (!proposals.show({ id: `cite-${requestId}`, note: "Insert citation", edits: [{ blockId: block.id, before: block.markdown, after }] }, requestId))
          notice("Put the caret in a paragraph to insert a citation.");
      },
      save() {
        const d = store.get().research.dossier;
        if (d)
          commands
            .researchSave(d.id, opts.libraryFolder?.() ?? "")
            .then((path) => notice(`Saved as ${path.split("/").pop()}`), fail("Couldn't save the dossier"));
      },
      past() {
        void loadResearch(() => commands.researchList(), "Couldn't load past research");
      },
    },
    openUrl(url) {
      // Sources open in the default browser through Rust; in a plain browser, a new tab.
      window.open(url, "_blank", "noopener");
    },
    toggleActivity: () => showPanel(store.get().panel === "activity" ? null : "activity"),
  };

  function action(id: MenuAction) {
    switch (id) {
      case "ai-review": {
        const index = blockIndexAt(view.state.selection.from);
        const block = editor.blocks()[index];
        if (block) submitBlock(block, "on_demand", contextAt(index)).catch(fail("The review failed"));
        break;
      }
      case "ai-propose":
        if (view.state.selection.empty) notice("Select the text you want edited first.");
        else store.set({ prompt: store.get().prompt ?? "" });
        break;
      case "ai-research":
        if (!options.research) {
          notice("Turn on research in Settings › AI first.");
          break;
        }
        ask(store.get().research.asking ?? selectionBlocks().selection ?? "");
        break;
      case "ai-toggle-margin":
        store.set({ marginHidden: !store.get().marginHidden });
        break;
      case "ai-past-research":
        void actions.research.past();
        break;
      case "ai-review-activity": {
        const devMode = !store.get().devMode;
        const newValue = devMode ? "on" : "off";
        localStorage.setItem(DEV_MODE_KEY, newValue);
        // Other windows hear "storage" by themselves; other tabs in this one don't.
        window.dispatchEvent(new StorageEvent("storage", { key: DEV_MODE_KEY, newValue }));
        if (devMode) showPanel("activity");
        break;
      }
    }
  }

  // Keep layout updates separate from dossier phase changes in the library.
  const isOpen = () => store.get().panel === "research";
  const phase = () => `${store.get().research.dossier?.id}:${store.get().research.dossier?.phase}`;
  function watch(key: () => boolean | string, cb: () => void) {
    let last = key();
    return store.subscribe(() => {
      const next = key();
      if (next === last) return;
      last = next;
      cb();
    });
  }

  void reopen().catch(fail("Couldn't load saved feedback"));
  void checkLearning().catch(() => {});

  return {
    ui: createElement(ReviewUI, { store, actions, action, view }),
    action,
    setOptions(next) {
      const ambientChanged = next.ambient !== undefined && next.ambient !== options.ambient;
      options = { ...options, ...next };
      if (ambientChanged) setTrigger();
      if (!options.research && store.get().panel === "research") showPanel(null);
    },
    research: {
      isOpen,
      subscribe: (cb) => watch(isOpen, cb),
      list: () => commands.researchList(),
      open: actions.research.open,
      onChange: (cb) => watch(phase, cb),
    },
    setPracticeOpen(open) {
      if (open) showPanel("practice");
      else if (store.get().panel === "practice") showPanel(null);
    },
    closePanels() {
      if (store.get().panel !== "practice") showPanel(null);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      trigger?.stop();
      unlisten();
      window.removeEventListener("storage", onStorage);
      clearTimeout(noticeTimer);
      commands.cancel(opts.doc()).catch(() => {});
      // Closing a tab destroys its editor before the review stops, and a
      // destroyed editor throws on dispatch; there are no notes left to clear.
      if (!view.isDestroyed) view.dispatch(notesMeta(view.state.tr, { type: "remove", ids: notesOf(view.state).notes.map((n) => n.id) }));
    },
  };
}

