// Typed wrappers around Tauri's `invoke`: the frontend's only way into Rust
// (ARCHITECTURE.md, sections 6 and 7). Each group adds its own section.

import { Channel, invoke } from "@tauri-apps/api/core";
import type { Workspace, Workspaces } from "../workspace/model";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

// ---------------------------------------------------------------------------
// Files, library, settings and windows (sections 5 and 6). Every path must be
// inside the library folder; commands refuse others with `OutsideLibrary`.
// Commands reject with a `CommandError`.
// ---------------------------------------------------------------------------

export interface CommandError {
  kind: "Conflict" | "NotFound" | "OutsideLibrary" | "Exists" | "Invalid" | "Io";
  message: string;
}

export function isCommandError(e: unknown, kind?: CommandError["kind"]): e is CommandError {
  return (
    typeof e === "object" && e !== null && "kind" in e && "message" in e &&
    (kind === undefined || (e as CommandError).kind === kind)
  );
}

/** A message to show the writer for any rejected command. */
export function errorMessage(e: unknown): string {
  if (isCommandError(e)) return e.message;
  return e instanceof Error ? e.message : String(e);
}

export interface DocumentFile {
  path: string;
  text: string;
  /** Modification time in microseconds since the epoch; pass it back to `save`. */
  mtime: number;
  /** The file isn't UTF-8: `text` is a lossy copy and must not be saved. */
  readOnly: boolean;
}

export interface DocumentEntry {
  name: string;
  path: string;
  /** The first line, without Markdown markers; may be empty. */
  title: string;
  /** Milliseconds since the epoch. */
  modified: number;
}

/** Folders by name, then documents newest first. */
export interface FolderEntry {
  name: string;
  path: string;
  folders: FolderEntry[];
  documents: DocumentEntry[];
}

export type SearchEvent =
  | {
      kind: "hit";
      path: string;
      name: string;
      title: string;
      /** Null for a match on the file name. */
      line: string | null;
      lineNumber: number | null;
    }
  | { kind: "done"; truncated: boolean };

export interface WritingSettings {
  font: "mono" | "sans" | "serif";
  size: number;
  width: "narrow" | "medium" | "wide";
  smartPunctuation: boolean;
  /** Focus mode (View › Focus Mode), shared by every tab and window. */
  focus: boolean;
  /** Typewriter mode (View › Typewriter Mode), shared by every tab and window. */
  typewriter: boolean;
  focusUnit: "sentence" | "paragraph";
  typewriterHeight: number;
  cursor: "line" | "underscore";
  theme: "system" | "light" | "dark";
  /** What Syntax Highlight colors (View › Highlighted Words). */
  syntaxParts: SyntaxPart[];
}

/** `settings.json`. Each group owns its section; `ai` belongs to section 7. */
export interface Settings {
  version: number;
  writing: WritingSettings;
  /** Untrusted until readWorkspaces has checked the saved version and fields. */
  workspaces?: unknown;
  /** The find panel's options, shared by every tab and window. */
  find: { matchCase: boolean; wholeWord: boolean };
  library: { folder: string };
  updates: { automatic: boolean };
  /** Practice feedback is its own opt-in, apart from Adapt (section 20). */
  practice?: { feedback?: boolean };
  ai?: { enabled?: boolean; [key: string]: unknown };
}

/** A nested partial of `Settings`, for `settings.set`. */
export type SettingsPatch = {
  [K in Exclude<keyof Settings, "workspaces">]?: Settings[K] extends object ? Partial<Settings[K]> : Settings[K];
};

export interface UpdateInfo {
  version: string;
  notes: string | null;
}

/** One tab of a document window, as `windows.json` keeps it. */
export interface TabDoc {
  /** Null for a new, untitled document. */
  path: string | null;
  caret: number;
  autoName: boolean;
  /** Text left unsaved at the last quit because of a conflict. */
  unsaved?: string | null;
}

export type WindowInit =
  | {
      kind: "document";
      tabs: TabDoc[];
      /** Index of the tab in front. */
      active: number;
      /** Where a new document in this window is created. */
      folder: string;
      /** The Practice panel's width in this window, once resized. */
      practiceWidth?: number | null;
    }
  | { kind: "settings"; tab: string; version: string };

export const files = {
  open: (path: string) => invoke<DocumentFile>("open_document", { path }),
  /** Atomic write. With `expectedMtime`, rejects with `Conflict` when the file changed on disk. */
  save: (path: string, text: string, expectedMtime: number | null) =>
    invoke<{ mtime: number }>("save_document", { path, text, expectedMtime }),
  /** Creates an empty file named after `firstLine`; returns its path. */
  create: (folder: string, firstLine: string) =>
    invoke<string>("create_document", { folder, firstLine }),
  /** Rejects with `Exists` when the name is taken. Returns the new path. */
  /** Renames an automatically named document after its first line (adds -2… when taken). */
  retitle: (path: string, firstLine: string) =>
    invoke<string>("retitle_document", { path, firstLine }),
  move: (path: string, folder: string) => invoke<string>("move_document", { path, folder }),
  trash: (path: string) => invoke<void>("trash_document", { path }),
  /** Copies an image next to the document, into `images/`; returns the relative path. */
  copyImage: (docPath: string, srcPath: string) =>
    invoke<string>("copy_image", { docPath, srcPath }),
};

export const library = {
  list: () => invoke<FolderEntry>("list_library"),
  /** Streams hits to `onEvent`, ending with `done`. A new search stops the previous one. */
  search: (query: string, onEvent: (e: SearchEvent) => void) => {
    const channel = new Channel<SearchEvent>();
    channel.onmessage = onEvent;
    return invoke<void>("search_library", { query, onEvent: channel });
  },
  /** Copies files from elsewhere (and their relative images) into `folder`; returns the copies. */
  import: (paths: string[], folder: string) => invoke<string[]>("import_files", { paths, folder }),
  /** Shows the Import panel; returns the picked files, or none. */
  chooseImportFiles: () => invoke<string[]>("choose_import_files"),
  chooseFolder: (title: string) => invoke<string | null>("choose_folder", { title }),
  createFolder: (parent: string, name: string) => invoke<string>("create_folder", { parent, name }),
  /** Renames a folder in place; open tabs and feedback follow. Returns the new path. */
  renameFolder: (path: string, name: string) => invoke<string>("rename_folder", { path, name }),
  /** Moves a folder into `folder`, keeping its name; open tabs and feedback follow. Returns the new path. */
  moveFolder: (path: string, folder: string) => invoke<string>("move_folder", { path, folder }),
  revealInFinder: (path: string) => invoke<void>("reveal_in_finder", { path }),
  /** Moves the library: copy, verify, then the old folder goes to the Trash. */
  setFolder: (path: string) => invoke<Settings>("set_library_folder", { path }),
};

export const links = {
  /** Opens an http(s) or mailto link in the default app, through /usr/bin/open. */
  open: (url: string) => invoke<void>("open_url", { url }),
};

/** One Style check underline; offsets count Unicode scalar values in the text sent. */
export interface StyleFinding {
  rule: string;
  label: string;
  start: number;
  end: number;
  original: string;
  suggestion: string | null;
  message: string;
}

/** One Syntax Highlight word; offsets as for `StyleFinding`. */
export interface SyntaxWord {
  start: number;
  end: number;
  part: "adjective" | "noun" | "adverb" | "verb" | "conjunction" | null;
  repeated: boolean;
}

/** What Syntax Highlight can color. */
export type SyntaxPart = "adjectives" | "nouns" | "adverbs" | "verbs" | "conjunctions" | "repetition";

export const style = {
  /** The Style check for one paragraph (writer-rules). */
  check: (text: string, language = "en") => invoke<StyleFinding[]>("check_style", { text, language }),
  /** Syntax Highlight for one paragraph: parts of speech from Apple's on-device tagger. */
  highlight: (text: string) => invoke<SyntaxWord[]>("syntax_highlight", { text }),
};

export const settings = {
  get: () => invoke<Settings>("get_settings"),
  /** Merges `patch`, saves, and broadcasts `settings-changed`. */
  set: (patch: SettingsPatch) => invoke<Settings>("set_settings", { patch }),
  /** Null when Still is up to date. */
  checkForUpdate: () => invoke<UpdateInfo | null>("check_for_update"),
  /** Installs the update the last check found, then restarts Still into it after every window saves. */
  installUpdate: () => invoke<void>("install_update"),
};

export const workspaces = {
  save: ({ revision, active, items }: Workspaces) =>
    invoke<Settings>("save_workspaces", { expectedRevision: revision, active, items }),
  import: () => invoke<string | null>("import_workspace"),
  export: (workspace: Workspace) => invoke<boolean>("export_workspace", { name: workspace.name, text: JSON.stringify(workspace) }),
  suggest: (request: string, layout: Workspace, catalog: string) =>
    invoke<string>("workspace_suggest", { request, layout, catalog }),
};

export const windows = {
  init: () => invoke<WindowInit>("window_init"),
  /** Tells Rust what this window's tabs show, for windows.json, the title and change events. */
  setPracticeWidth: (width: number) => invoke<void>("set_window_practice_width", { width }),
  setTabs: (tabs: TabDoc[], active: number, folder: string | null) =>
    invoke<void>("set_window_tabs", { tabs, active, folder }),
  /**
   * Shows a document: selects its tab in whichever window has it, or opens
   * it in a new tab of the window used last (`newWindow`: a window of its
   * own). Null opens a new window with an untitled tab.
   */
  open: (path: string | null, folder: string | null = null, newWindow = false) =>
    invoke<void>("open_window", { path, folder, newWindow }),
  /** Documents Still asked this window to show; see the `open-requests` event. */
  takeOpenRequests: () => invoke<string[]>("take_open_requests"),
  /** Shows or hides the traffic lights, which follow the tab bar. */
  setChrome: (visible: boolean) => invoke<void>("set_window_chrome", { visible }),
  openSettings: (tab: string | null = null) => invoke<void>("open_settings", { tab }),
  /** Checkmarks for the View menu's mode items, from the focused window. */
  setMenuChecks: (checks: Record<string, boolean>) => invoke<void>("set_menu_checks", { checks }),
  /** Answers `app-will-quit` once this window has saved and reported its tabs with `setTabs`. */
  readyToQuit: () => invoke<void>("ready_to_quit"),
};

// ---------------------------------------------------------------------------
// AI (section 7). The JSON contract with `writer-ai`:
// - Command arguments are camelCase in TypeScript; Tauri maps them to the
//   snake_case Rust parameters.
// - Every struct crossing the bridge is `#[serde(rename_all = "camelCase")]`.
// - `AiEvent` is `#[serde(tag = "type", rename_all = "snake_case",
//   rename_all_fields = "camelCase")]`, sent on the Tauri event `ai`.
// ---------------------------------------------------------------------------

/** The `ai` section of settings.json (section 6). Secrets are never here. */
export interface AiSettings {
  enabled: boolean;
  providers: { id: string; kind: ProviderKind; auth: "api_key" | "none" | "subscription"; label: string }[];
  ambientModel: { provider: string; model: string };
  onDemandModel: { provider: string; model: string };
  reviewers: Record<ReviewerId, boolean>;
  ambient: { enabled: boolean; maxRunsPerHour: number; maxConcurrent: number; dailyTokenBudget: number };
  research: {
    enabled: boolean;
    webSearch: "none" | "brave" | "tavily" | "exa" | "searxng";
    /** A key for the search service is saved. */
    webSearchKey: boolean;
    /** The SearXNG server's address. */
    webSearchUrl: string;
    maxResearchersAtOnce: number;
  };
  memory: { enabled: boolean; learnFromDecisions: boolean };
}

export const AI_DEFAULTS: AiSettings = {
  enabled: false,
  providers: [],
  ambientModel: { provider: "", model: "" },
  onDemandModel: { provider: "", model: "" },
  reviewers: { claims: false, sources: false, citations: false, counterpoints: false, reasoning: false },
  ambient: { enabled: false, maxRunsPerHour: 30, maxConcurrent: 2, dailyTokenBudget: 300000 },
  research: { enabled: false, webSearch: "none", webSearchKey: false, webSearchUrl: "", maxResearchersAtOnce: 3 },
  memory: { enabled: true, learnFromDecisions: true },
};

/** Settings' `ai` section with defaults for anything missing. */
export function aiSettings(raw: unknown): AiSettings {
  const ai = (raw ?? {}) as Partial<AiSettings>;
  const d = AI_DEFAULTS;
  return {
    ...d,
    ...ai,
    ambientModel: { ...d.ambientModel, ...ai.ambientModel },
    onDemandModel: { ...d.onDemandModel, ...ai.onDemandModel },
    reviewers: { ...d.reviewers, ...ai.reviewers },
    ambient: { ...d.ambient, ...ai.ambient },
    research: { ...d.research, ...ai.research },
    memory: { ...d.memory, ...ai.memory },
  };
}

/** A document's absolute path; "untitled:<window label>:<tab id>" before its first save. */
export type DocKey = string;
export type FeedbackId = string;

/** What the writer did with a card. "never" is "Don't flag this kind of thing again". */
export type CardDecision = "helpful" | "dismiss" | "never";

export type ReviewerId = "claims" | "sources" | "citations" | "counterpoints" | "reasoning";

/** Each reviewer's name, as its prompt file in `writer-ai/prompts/` gives it. */
export const REVIEWER_NAMES: Record<ReviewerId, string> = {
  claims: "Needs evidence",
  sources: "Finds sources",
  citations: "Checks citations",
  counterpoints: "Other views",
  reasoning: "Reasoning check",
};

export interface Source {
  url: string;
  title: string;
  excerpt: string;
  stance: "supports" | "contradicts";
}

/** One margin card, as kept in `feedback/<hash>.json` (section 9). */
export interface Feedback {
  id: FeedbackId;
  reviewer: ReviewerId;
  kind: string;
  /** The exact plain-text words the card is about. */
  quote: string;
  /** Up to 32 characters of plain text before and after the quote. */
  before: string;
  after: string;
  comment: string;
  sources: Source[];
  confidence: number;
  status: "open" | "helpful" | "dismissed";
  created: string;
}

export interface ReviewContext {
  title: string;
  /** Headings above the block, outermost first. */
  headingPath: string[];
  /** Markdown of the two blocks before and the one after, read-only. */
  before: string[];
  after: string[];
}

export interface ReviewRequest {
  doc: DocKey;
  blockId: string;
  markdown: string;
  /** The block's plain text (ProseMirror's textContent). */
  text: string;
  /** "sentence" runs sentence-scope reviewers only; "on_demand" ignores the hourly cap. */
  trigger: "sentence" | "paragraph" | "on_demand";
  context: ReviewContext;
}

export interface ProposalRequest {
  doc: DocKey;
  /** Chosen by the frontend; echoed back on the `proposal` event. */
  requestId: number;
  /** A preset ("tighten", "clarify", "grammar", "rephrase") or the writer's own words. */
  instruction: string;
  /** The blocks the selection touches. */
  blocks: { id: string; markdown: string }[];
  /** The selected plain text, when narrower than the blocks. */
  selection: string | null;
  /** "Show edit" on a card: the card the rewording should address. */
  feedbackId: FeedbackId | null;
  context: ReviewContext;
}

/** A rewrite of whole blocks; the frontend diffs it by sentence. */
export interface Proposal {
  id: string;
  edits: { blockId: string; before: string; after: string }[];
  /** A one-line explanation shown on the proposal bar. */
  note: string | null;
}

export type PauseReason = "hourly_limit" | "daily_budget" | "offline" | "provider_backoff";

export type ActivityStep = "queued" | "skipped" | "running" | "done" | "failed" | "cancelled";

export type ResearchPhase = "planning" | "researching" | "done" | "cancelled" | "failed";

export interface ResearchQuestion {
  id: string;
  text: string;
  state: "queued" | "running" | "done" | "failed";
}

export interface ResearchSource {
  /** The number notes cite it by, unique across the dossier. */
  n: number;
  url: string;
  title: string;
  site: string;
}

export interface ResearchNote {
  id: string;
  questionId: string;
  claim: string;
  evidence: string;
  quote: string | null;
  /** The source's passage the note rests on. */
  excerpt: string | null;
  grounding: "read" | "snippet" | "unchecked" | "unmatched";
  sources: number[];
}

export interface ResearchBudget {
  searches: [used: number, limit: number];
  scholarly: [used: number, limit: number];
  pages: [used: number, limit: number];
}

/** A dossier as a whole; each `research` event carries the latest one. */
export interface Dossier {
  id: string;
  question: string;
  created: string;
  phase: ResearchPhase;
  questions: ResearchQuestion[];
  notes: ResearchNote[];
  sources: ResearchSource[];
  budget: ResearchBudget;
}

export type AiEvent =
  | { type: "feedback"; doc: DocKey; blockId: string; items: Feedback[] }
  | { type: "feedback_removed"; doc: DocKey; ids: FeedbackId[] }
  | { type: "proposal"; doc: DocKey; requestId: number; proposal: Proposal }
  | { type: "proposal_failed"; doc: DocKey; requestId: number; message: string }
  | {
      type: "status";
      running: number;
      queued: number;
      paused: PauseReason | null;
      runsThisHour: number;
      maxRunsPerHour: number;
      tokensToday: number;
      dailyTokenBudget: number;
    }
  | { type: "activity"; doc: DocKey; blockId: string; reviewer: string; step: ActivityStep; detail: string }
  | { type: "provider_error"; provider: string; message: string }
  | { type: "research"; dossier: Dossier };

export type ProviderKind =
  | "anthropic"
  | "openai"
  | "openai_compatible"
  | "chat_completions"
  | "chatgpt_subscription"
  | "claude_subscription";

export interface ProviderInfo {
  id: string;
  kind: ProviderKind;
  label: string;
  baseUrl: string | null;
  /** A key or sign-in token is saved. */
  signedIn: boolean;
  /** Nanocode's model list for this provider, small and fast ones first. */
  models: string[];
}

export interface NewProvider {
  kind: ProviderKind;
  label: string;
  baseUrl: string | null;
  /** Goes to Still's secrets file; never stored in settings. */
  apiKey: string | null;
}

export type SignInStart =
  | { method: "device_code"; verificationUrl: string; userCode: string }
  /** The browser opened at `url`; with `paste`, its page shows a code to paste into Still, otherwise Still finishes by itself. */
  | { method: "browser"; url: string; paste: boolean };

export type MemoryKind = "requirement" | "preference" | "style" | "project";

export interface MemoryInfo {
  id: string;
  kind: MemoryKind;
  /** "personal" or "project:<top-level folder>". */
  scope: string;
  source: "written" | "decision" | "conversation";
  updated: string;
  /** The memory's first line. */
  preview: string;
}

/** One line of `preferences/events.jsonl`; never any document text. */
export interface DecisionEntry {
  /** A reviewer id, or "edit" for a proposed edit's change kind. */
  reviewer: string;
  kind: string;
  decision: "helpful" | "dismiss" | "never" | "accept" | "reject" | "remembered" | "later";
  /** A hash of the document's path, so rules can count documents. */
  doc: string;
  /** Milliseconds since the epoch. */
  at: number;
}

/** A confidence threshold raised by learned preferences (section 11). */
export interface Threshold {
  reviewer: string;
  kind: string;
  base: number;
  current: number;
}

/** After an untitled window's first save, moves its feedback and its AI setting to the new path. */
export const adoptFeedback = (from: DocKey, to: string) => invoke<void>("ai_adopt_feedback", { from, to });

/** AI for one page: on unless the writer turned it off there (section 7). */
export const pageAi = {
  get: (doc: DocKey) => invoke<boolean>("ai_page", { doc }),
  set: (doc: DocKey, on: boolean) => invoke<void>("ai_set_page", { doc, on }),
};

/** A page's AI was turned on or off, in this window or another. */
export function onPageAi(cb: (doc: DocKey, on: boolean) => void): Promise<UnlistenFn> {
  return listen<{ doc: DocKey; on: boolean }>("ai-page", (e) => cb(e.payload.doc, e.payload.on));
}

export const ai = {
  submit: (request: ReviewRequest) => invoke<void>("ai_submit", { request }),
  cancel: (doc: DocKey) => invoke<void>("ai_cancel", { doc }),
  feedback: (doc: DocKey) => invoke<Feedback[]>("ai_feedback", { doc }),
  decide: (doc: DocKey, id: FeedbackId, decision: CardDecision) =>
    invoke<void>("ai_decide", { doc, id, decision }),
  propose: (request: ProposalRequest) => invoke<void>("ai_propose", { request }),
  /** Logs decisions made outside a card: proposal change kinds and "Remember this?" answers. */
  record: (doc: DocKey, entries: Pick<DecisionEntry, "reviewer" | "kind" | "decision">[]) =>
    invoke<void>("ai_record", { doc, entries }),
  decisions: () => invoke<DecisionEntry[]>("ai_decisions"),
  thresholds: () => invoke<Threshold[]>("ai_thresholds"),
  resetThreshold: (reviewer: string, kind: string) =>
    invoke<void>("ai_reset_threshold", { reviewer, kind }),

  providers: () => invoke<ProviderInfo[]>("ai_providers"),
  addProvider: (provider: NewProvider) => invoke<ProviderInfo>("ai_add_provider", { provider }),
  removeProvider: (id: string) => invoke<void>("ai_remove_provider", { id }),
  testProvider: (id: string) => invoke<{ ok: boolean; message: string }>("ai_test_provider", { id }),
  signInStart: (kind: ProviderKind) => invoke<SignInStart>("ai_sign_in_start", { kind }),
  /** Finishes a sign-in with a pasted code, or with "" waits for the browser (up to fifteen minutes). */
  signInFinish: (kind: ProviderKind, code: string) =>
    invoke<ProviderInfo>("ai_sign_in_finish", { kind, code }),
  signInCancel: (kind: ProviderKind) => invoke<void>("ai_sign_in_cancel", { kind }),
  /** Stores a web search service's key; null removes it. */
  setSearchKey: (service: string, key: string | null) =>
    invoke<void>("ai_set_search_key", { service, key }),

  memoryList: () => invoke<MemoryInfo[]>("ai_memory_list"),
  memoryOpen: (id: string) => invoke<void>("ai_memory_open", { id }),
  memoryDelete: (id: string) => invoke<void>("ai_memory_delete", { id }),
  memoryAdd: (memory: { kind: MemoryKind; scope: string; text: string; source: MemoryInfo["source"] }) =>
    invoke<MemoryInfo>("ai_memory_add", { memory }),

  /** `doc` is the page the question is asked on; Rust refuses it while AI is off there. */
  researchStart: (doc: DocKey, question: string, context: ReviewContext & { selection: string | null }) =>
    invoke<string>("ai_research_start", { doc, question, context }),
  researchCancel: (id: string) => invoke<void>("ai_research_cancel", { id }),
  researchList: () => invoke<Dossier[]>("ai_research_list"),
  researchGet: (id: string) => invoke<Dossier>("ai_research_get", { id }),
  /** Writes the dossier into the library as Markdown; returns the new file's path. */
  researchSave: (id: string, folder: string) => invoke<string>("ai_research_save", { id, folder }),
};

export type AiCommands = typeof ai;

export function onAiEvent(cb: (event: AiEvent) => void): Promise<UnlistenFn> {
  return listen<AiEvent>("ai", (e) => cb(e.payload));
}
