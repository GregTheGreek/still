/** The review layer's entry point, loaded lazily by the app only when AI is
 *  on: `const { startReview } = await import("../review")`. It attaches to
 *  the editor through `EditorHandle` alone (ARCHITECTURE.md, sections 3, 7-12). */

import { createElement } from "react";
import { Plugin, TextSelection } from "prosemirror-state";
import { createRoot } from "react-dom/client";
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
import { isMac } from "../platform/system";
import type { Review } from "../practice/review";

/** A Practice review shown in the margin: its Keep and Try notes. */
export interface PracticeMargin {
  review: Review;
  /** The writer dismissed the note at this index of `review.notes`. */
  onDismiss(index: number): void;
}

const PRACTICE_ID = "practice-";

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
  /** The research panel or the activity log opened, in the window's right-hand
   *  spot; the window closes Practice, which uses the same spot. */
  onPanelOpen?: () => void;
  backend?: AiBackend;
}

export interface ReviewSession {
  /** Menu and shortcut actions (see `MENU_ACTIONS`). */
  action(id: MenuAction): void;
  setOptions(options: Partial<Pick<ReviewOptions, "ambient" | "research">>): void;
  /** Research runs for the library's Research section. */
  research: {
    list(): Promise<Dossier[]>;
    /** Opens a run in the research panel. */
    open(id: string): void;
    /** Calls back when a run starts or changes phase. */
    onChange(cb: () => void): () => void;
  };
  /** Closes the research panel and the activity log, for Practice to open in their place. */
  closePanels(): void;
  /** Shows a Practice review's notes in the margin, replacing any before; null removes them. */
  setPractice(practice: PracticeMargin | null): void;
  /** The Practice panel opened or closed: the margin steps aside while it shows. */
  setPracticeOpen(open: boolean): void;
  /** Stops the trigger, cancels the document's work and removes the UI. The
   *  editor keeps the plugins' (empty) state until it is recreated. */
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
  activityOpen: boolean;
  /** A passing message: a provider error or a proposal that failed. */
  notice: string | null;
  marginHidden: boolean;
  /** The Practice panel covers the right-hand side of the window. */
  practiceOpen: boolean;
  suggestion: (Suggestion & ReturnType<typeof describeSuggestion>) | null;
  /** The ⌘J prompt, open under the selection. */
  prompt: { top: number; left: number; selection: string } | null;
  /** A proposal on its way. */
  waiting: number | null;
  research: { open: boolean; asking: string | null; dossier: Dossier | null; past: Dossier[] | null };
}

export type ReviewStore = Store<ReviewState>;

/** What the UI can ask of the session. */
export interface ReviewActions {
  decide(id: string, decision: CardDecision): void;
  showEdit(id: string): void;
  copy(id: string): void;
  hover(id: string | null): void;
  /** Selects a card's words and scrolls to them. */
  jump(id: string): void;
  answer(remember: boolean): void;
  propose(instruction: string): void;
  closePrompt(): void;
  accept(id: string): void;
  reject(id: string): void;
  decideSentence(id: string, index: number, take: boolean | null): void;
  research: {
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
  let options = { ambient: opts.ambient, research: opts.research };

  const store = new Store<ReviewState>({
    feedback: {},
    notes: [],
    hot: null,
    proposals: [],
    status: { running: 0, queued: 0, paused: null, runsThisHour: 0, maxRunsPerHour: 0, tokensToday: 0, dailyTokenBudget: 0 },
    activity: [],
    devMode: localStorage.getItem(DEV_MODE_KEY) === "on",
    activityOpen: false,
    notice: null,
    marginHidden: false,
    practiceOpen: false,
    suggestion: null,
    prompt: null,
    waiting: null,
    research: { open: false, asking: null, dossier: null, past: null },
  });

  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  const notice = (message: string) => {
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
    if (e.key === DEV_MODE_KEY) store.set({ devMode: e.newValue === "on", activityOpen: false });
  };
  window.addEventListener("storage", onStorage);

  editor.addPlugin(notesPlugin((notes, hot) => store.set({ notes, hot })));

  // Practice notes: placed from the review Practice keeps, and marked stale
  // once the reviewed excerpt is no longer in the text.
  let practice: PracticeMargin | null = null;
  let practiceStale = false;
  const docText = () => view.state.doc.textBetween(0, view.state.doc.content.size, "\n\n");
  const practiceFeedback = (): Record<string, Feedback> => {
    if (!practice) return {};
    const { review } = practice;
    return Object.fromEntries(
      review.notes.flatMap((n, i) =>
        n.dismissed
          ? []
          : [
              [
                `${PRACTICE_ID}${i}`,
                {
                  id: `${PRACTICE_ID}${i}`,
                  reviewer: "reasoning",
                  kind: n.kind,
                  quote: n.quote,
                  before: n.before,
                  after: n.after,
                  comment: n.effect,
                  sources: [],
                  confidence: 1,
                  status: "open",
                  created: review.created,
                  practice: { kind: n.kind, experiment: n.experiment, stale: practiceStale },
                } satisfies Feedback,
              ],
            ],
      ),
    );
  };
  const withoutPractice = (f: Record<string, Feedback>) => Object.fromEntries(Object.entries(f).filter(([k]) => !k.startsWith(PRACTICE_ID)));
  editor.addPlugin(
    new Plugin({
      view: () => ({
        update(v, prev) {
          if (!practice || v.state.doc === prev.doc) return;
          const stale = !docText().includes(practice.review.excerpt.trim());
          if (stale === practiceStale) return;
          practiceStale = stale;
          store.set({ feedback: { ...withoutPractice(store.get().feedback), ...practiceFeedback() } });
        },
      }),
    }),
  );
  const proposals = createProposals(editor, (list) => store.set({ proposals: list }));
  editor.addPlugin(proposals.plugin);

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
    const items = (await commands.feedback(opts.doc())).filter((f) => f.status !== "dismissed");
    const found = locateOwnNotes(view.state.doc, items);
    const placed = items.flatMap((f, i) => (found[i] ? [{ id: f.id, ...found[i]!, quote: f.quote, changed: false }] : []));
    store.set({ feedback: Object.fromEntries(items.map((f) => [f.id, f])) });
    view.dispatch(notesMeta(view.state.tr, { type: "add", notes: placed }));
  }

  let requestSeq = 0;
  // The latest dossier of each run, from its events: a run's first event
  // arrives before researchStart returns its id.
  const dossiers = new Map<string, Dossier>();
  const unlisten = await backend.onEvent((event) => {
    if ("doc" in event && event.doc !== opts.doc()) return;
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
        store.set({ waiting: null });
        fail("The edit request failed")(e);
      });
  }

  function logEdit(changes: { before: string; after: string; take: boolean | null }[]) {
    const entries = editDecisions(changes.map((c) => ({ before: c.before, after: c.after, taken: c.take === true })));
    if (entries.length) commands.record(opts.doc(), entries).then(checkLearning, fail("Couldn't record the decision"));
  }

  const research = (patch: Partial<ReviewState["research"]>) => store.set({ research: { ...store.get().research, ...patch } });

  const actions: ReviewActions = {
    decide(id, decision) {
      const f = store.get().feedback[id];
      if (!f) return;
      // Practice keeps its own notes: nothing is recorded or learned from them.
      if (f.practice) {
        removeNotes([id]);
        practice?.onDismiss(Number(id.slice(PRACTICE_ID.length)));
        return;
      }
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
    jump(id) {
      const note = store.get().notes.find((n) => n.id === id);
      if (!note) return;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, note.from, note.to)).scrollIntoView());
      view.focus();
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
      start(question) {
        const index = Math.max(0, blockIndexAt(view.state.selection.from));
        const { selection } = selectionBlocks();
        research({ asking: null, dossier: null, past: null });
        commands
          .researchStart(opts.doc(), question, { ...contextAt(index), selection })
          .then(async (id) => {
            const saved = await commands.researchGet(id);
            research({ dossier: dossiers.get(id) ?? saved });
          }, fail("Research couldn't start"));
      },
      ask: () => research({ asking: "", dossier: null, past: null }),
      cancel() {
        const d = store.get().research.dossier;
        if (d) commands.researchCancel(d.id).catch(fail("Couldn't cancel"));
      },
      async open(id) {
        research({ dossier: await commands.researchGet(id), past: null, asking: null });
      },
      close: () => {
        research({ open: false });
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
      async past() {
        research({ open: true, past: await commands.researchList() });
      },
    },
    openUrl(url) {
      // Sources open in the default browser through Rust; in a plain browser, a new tab.
      window.open(url, "_blank", "noopener");
    },
    toggleActivity: () => store.set({ activityOpen: !store.get().activityOpen }),
  };

  function action(id: MenuAction) {
    switch (id) {
      case "ai-review": {
        const index = blockIndexAt(view.state.selection.from);
        const block = editor.blocks()[index];
        if (block) submitBlock(block, "on_demand", contextAt(index)).catch(fail("The review failed"));
        break;
      }
      case "ai-propose": {
        const { from, to } = view.state.selection;
        if (from === to) {
          notice("Select the text you want edited first.");
          break;
        }
        const end = view.coordsAtPos(to);
        const start = view.coordsAtPos(from);
        store.set({ prompt: { top: end.bottom + 8, left: Math.min(start.left, window.innerWidth - 380), selection: view.state.doc.textBetween(from, to, " ") } });
        break;
      }
      case "ai-research":
        if (!options.research) {
          notice("Turn on research in Settings › AI first.");
          break;
        }
        research({ open: true, asking: selectionBlocks().selection ?? "", dossier: null, past: null });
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
        store.set({ activityOpen: devMode });
        break;
      }
    }
  }

  const onKey = (e: KeyboardEvent) => {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (!mod) return;
    // ⌥ changes e.key on a Mac (⌥⇧A is "Å"), so this one goes by the key's position.
    if (e.altKey) {
      if (!e.shiftKey || e.code !== "KeyA") return;
      e.preventDefault();
      return action("ai-review-activity");
    }
    const key = e.key.toLowerCase();
    const id: MenuAction | null =
      e.shiftKey && key === "r" ? "ai-review" : !e.shiftKey && key === "j" ? "ai-propose" : e.shiftKey && key === "e" ? "ai-research" : e.shiftKey && key === "m" ? "ai-toggle-margin" : null;
    if (!id) return;
    e.preventDefault();
    action(id);
  };
  window.addEventListener("keydown", onKey, true);

  // The margin lives beside the editor's column, inside the element the
  // editor is mounted in, so it scrolls with the text.
  const column = view.dom.parentElement!;
  if (getComputedStyle(column).position === "static") column.style.position = "relative";
  const host = document.createElement("div");
  host.className = "review-host";
  column.append(host);
  const root = createRoot(host);
  root.render(createElement(ReviewUI, { store, actions, view, column }));

  await reopen().catch(fail("Couldn't load saved feedback"));
  void checkLearning().catch(() => {});

  // Only one panel uses the right-hand side of the window at a time.
  const panelOpen = () => store.get().research.open || store.get().activityOpen;
  let wasOpen = panelOpen();
  const unwatchPanels = store.subscribe(() => {
    const now = panelOpen();
    if (now && !wasOpen) opts.onPanelOpen?.();
    wasOpen = now;
  });

  return {
    action,
    setOptions(next) {
      const ambientChanged = next.ambient !== undefined && next.ambient !== options.ambient;
      options = { ...options, ...next };
      if (ambientChanged) setTrigger();
      if (!options.research) research({ open: false });
    },
    research: {
      list: () => commands.researchList(),
      open(id) {
        research({ open: true });
        void actions.research.open(id);
      },
      onChange(cb) {
        const key = () => `${store.get().research.dossier?.id}:${store.get().research.dossier?.phase}`;
        let last = key();
        return store.subscribe(() => {
          if (key() === last) return;
          last = key();
          cb();
        });
      },
    },
    setPractice(next) {
      practice = next;
      const old = store.get().notes.filter((n) => n.id.startsWith(PRACTICE_ID)).map((n) => n.id);
      practiceStale = !!next && !docText().includes(next.review.excerpt.trim());
      const feedback = practiceFeedback();
      store.set({ feedback: { ...withoutPractice(store.get().feedback), ...feedback } });
      const shown = next ? next.review.notes.map((n, i) => ({ n, id: `${PRACTICE_ID}${i}` })).filter(({ n, id }) => n.anchored && feedback[id]) : [];
      const found = locateOwnNotes(view.state.doc, shown.map(({ n }) => n));
      const placed = shown.flatMap(({ n, id }, i) => (found[i] ? [{ id, ...found[i]!, quote: n.quote, changed: false }] : []));
      const tr = notesMeta(view.state.tr, { type: "remove", ids: old });
      view.dispatch(notesMeta(tr, { type: "add", notes: placed }));
    },
    setPracticeOpen: (open) => store.set({ practiceOpen: open }),
    closePanels() {
      if (panelOpen()) store.set({ research: { ...store.get().research, open: false }, activityOpen: false });
    },
    stop() {
      unwatchPanels();
      trigger?.stop();
      unlisten();
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("storage", onStorage);
      clearTimeout(noticeTimer);
      commands.cancel(opts.doc()).catch(() => {});
      root.unmount();
      host.remove();
      column.style.transform = "";
      // Closing a tab destroys its editor before the review stops, and a
      // destroyed editor throws on dispatch; there are no notes left to clear.
      if (!view.isDestroyed) view.dispatch(notesMeta(view.state.tr, { type: "remove", ids: notesOf(view.state).notes.map((n) => n.id) }));
    },
  };
}

