import "./editor.css";
import { history, redo, undo } from "prosemirror-history";
import type { Node } from "prosemirror-model";
import { EditorState, Plugin, TextSelection, type Transaction } from "prosemirror-state";
import { keymap } from "prosemirror-keymap";
import { EditorView } from "prosemirror-view";
import { blockIds } from "./blocks";
import type { Block, EditorHandle } from "./editor-handle";
import { buildInputRules } from "./input-rules";
import { buildKeymap } from "./keymap";
import { taskItems } from "./task-items";
import { footnotesPlugin } from "./footnotes";
import { focusPlugin } from "./focus-plugin";
import { typewriterPlugin } from "./typewriter-plugin";
import { headingMarkers } from "./heading-marker-plugin";
import { defaultModes, MODES_CHANGED, type Modes } from "./modes";
import { cursorPlugin } from "./cursor-plugin";
import { placeholderPlugin } from "./placeholder-plugin";
import { countText, docText, LARGE_DOCUMENT_WORDS, readingEase, type Stats } from "./stats";
import { formatCommands, formatState } from "./keymap";
import { KeystrokeTimer } from "./perf-overlay";
import { lastTransaction, styleCheckPlugin, type CheckStyle } from "./style-check";
import { syntaxHighlightPlugin, type HighlightSyntax } from "./syntax-highlight";
import { linkPopover } from "./link-popover";
import { findNext, findPlugin, type FindOptions, findStatus, replaceAll, replaceCurrent, setQuery } from "./find";
import { imagesPlugin, insertImage } from "./images";
import { parseMarkdown } from "./markdown";
import { blockMarkdown, openMarkdown, writeMarkdown, type Source } from "./source-preserving";

export interface EditorOptions {
  /** Called with the file contents after every change to the document;
   *  `typed` is whether a key in the editor made the change, rather than
   *  the pointer, a menu or the program. */
  onChange?(markdown: string, typed: boolean): void;
  /** Called when the selection or the document changes. */
  onSelection?(): void;
  /** Whether smart quotes and dashes are on; read as the writer types. */
  smartPunctuation?: () => boolean;
  /** Opens a link in the default browser (⌘-click, the popover's Open). */
  openLink?(href: string): void;
  /** Turns an image's `src` as written into a URL the webview can load. */
  resolveImage?(src: string): string;
  /** Runs the Style check on one paragraph (Rust's check_style). */
  checkStyle?: CheckStyle;
  /** Tags one paragraph's words for Syntax Highlight (Rust's syntax_highlight). */
  highlightSyntax?: HighlightSyntax;
  /** Plugins of the window's own. */
  plugins?: Plugin[];
}

/** What the window holds: the handle, plus loading and caret plumbing. */
export interface Editor extends EditorHandle {
  /** Replaces the whole document, as when a file loads or reloads. */
  setText(text: string, caret: number): void;
  /** Same as `markdown()`. */
  text(): string;
  caret(): number;
  selectedText(): string;
  /** Words, characters and reading time of the selection, or else of the
   *  document. Past 5,000 words the document's count is refreshed only once
   *  typing pauses; `onSelection` fires when it is. While Syntax Highlight
   *  is on, also the readability, which always waits for typing to pause. */
  stats(): Stats;
  /** The same cached document counts, even with a selection. No readability. */
  documentStats(): Stats;
  /** The same updates as EditorOptions.onSelection, including file loads
   *  and delayed counts. Returns an unsubscribe. */
  onUpdate(cb: (reason: Update) => void): () => void;
  /** Turns writing modes on or off, or changes their settings. */
  setModes(modes: Partial<Modes>): void;
  modes(): Modes;
  /** Runs a Format menu command: "bold", "heading-2", "task-list", "link"… */
  format(name: string): boolean;
  /** The Format commands that describe the selection, and those that would
   *  do something now; names as for `format`. */
  formatState(): { active: Set<string>; available: Set<string> };
  /** Searches the document for `query` and selects the first match from the
   *  selection on; an empty query clears the highlights. Case is ignored
   *  and matches may sit inside words, unless `options` say otherwise. */
  find(query: string, options?: FindOptions): void;
  /** Selects the next match, or the previous one, wrapping around. */
  findNext(backwards?: boolean): void;
  /** Replaces the selected match and selects the next. */
  replace(text: string): void;
  /** Replaces every match as one undo step; returns how many. */
  replaceAll(text: string): number;
  /** The query, how many matches, and which one is selected (-1 for none). */
  findStatus(): { query: string; count: number; current: number };
  /** Undoes or redoes the last change, for when the keyboard is elsewhere (the find bar). */
  undo(): boolean;
  redo(): boolean;
  /** Inserts an image at the caret; `src` is relative to the document's folder. */
  insertImage(src: string, alt?: string): void;
  /** The document's top-level headings that have text, in order (View › Outline). */
  outline(): OutlineItem[];
  /** Outline with body word counts up to the next heading. Read on idle. */
  sections(): (OutlineItem & { words: number })[];
  /** Puts the caret at the start of the heading at `pos` and scrolls it to the top. */
  jumpTo(pos: number): void;
  focus(): void;
  destroy(): void;
}

type Update = "load" | "edit" | "selection" | "counts";

export interface OutlineItem {
  level: number;
  text: string;
  /** The heading's ProseMirror position, for `jumpTo`. */
  pos: number;
}

/** How soon after a key a change still counts as typed: input reaches the
 *  document a few milliseconds after its key. */
const TYPED_MS = 300;

/** Mounts a ProseMirror editor in `parent`. React never re-renders it. */
export function createEditor(parent: HTMLElement, options: EditorOptions = {}): Editor {
  let source: Source | null = null;
  let modes: Modes = { ...defaultModes };
  // Whether a file has been loaded, so "Start writing…" waits for it.
  let loaded = false;
  const timer = new KeystrokeTimer();
  // When a key last went down in the editor, or the browser last reported typed input.
  let lastKey = -Infinity;
  const keyed = () => ((lastKey = performance.now()), false);
  const own = [
    buildInputRules(options.smartPunctuation ?? (() => true)),
    ...buildKeymap(),
    history({ newGroupDelay: 500 }),
    taskItems,
    footnotesPlugin,
    headingMarkers,
    focusPlugin(() => modes),
    typewriterPlugin(() => modes),
    cursorPlugin(() => modes),
    placeholderPlugin(() => loaded, () => modes),
    linkPopover((href) => options.openLink?.(href)),
    imagesPlugin(options.resolveImage ?? ((src) => src)),
    styleCheckPlugin(() => modes, options.checkStyle ?? (async () => [])),
    syntaxHighlightPlugin(() => modes, options.highlightSyntax ?? (async () => [])),
    findPlugin,
    keymap({ "Mod-Alt-Shift-p": () => (timer.toggle(), true) }),
    new Plugin({
      props: {
        handleDOMEvents: {
          keydown: () => (timer.start(), keyed()),
          beforeinput: () => (timer.start(), keyed()),
          compositionend: keyed,
          keyup: () => (timer.cancel(), false),
        },
      },
    }),
    ...(options.plugins ?? []),
  ];
  const added: Plugin[] = [];
  const changeListeners = new Set<(tr: Transaction) => void>();
  const idleListeners = new Set<{ ms: number; cb: () => void; timer: ReturnType<typeof setTimeout> | null }>();
  const updateListeners = new Set<(reason: Update) => void>();
  const updated = (reason: Update) => {
    options.onSelection?.();
    for (const cb of updateListeners) cb(reason);
  };
  // Markdown, blocks and headings are computed once per document.
  const blockWords = new WeakMap<Node, number>();
  let cache: { doc: Node; markdown?: string; blocks?: Block[]; outline?: OutlineItem[]; sections?: ReturnType<Editor["sections"]> } | null = null;
  const cached = () => (cache?.doc === view.state.doc ? cache : (cache = { doc: view.state.doc }));

  const stateFor = (doc: Node, caret: number) => {
    const state = EditorState.create({ doc, plugins: [...own, ...added] });
    const at = Math.max(0, Math.min(caret, doc.content.size));
    return state.apply(state.tr.setSelection(TextSelection.near(state.doc.resolve(at))));
  };

  const initial = openMarkdown("");
  source = initial.source;
  const view: EditorView = new EditorView(parent, {
    state: stateFor(initial.doc, 0),
    attributes: { class: "writer-editor", role: "textbox", "aria-multiline": "true", "aria-label": "Document", spellcheck: "true" },
    dispatchTransaction(tr) {
      const docChanged = tr.docChanged;
      const selectionChanged = !tr.selection.eq(view.state.selection);
      lastTransaction.set(view, tr);
      view.updateState(view.state.apply(tr));
      if (docChanged) timer.finish();
      for (const cb of changeListeners) cb(tr);
      if (docChanged) {
        options.onChange?.(handle.markdown(), performance.now() - lastKey < TYPED_MS);
        for (const idle of idleListeners) {
          if (idle.timer) clearTimeout(idle.timer);
          idle.timer = setTimeout(() => {
            idle.timer = null;
            idle.cb();
          }, idle.ms);
        }
      }
      if (docChanged || selectionChanged) updated(docChanged ? "edit" : "selection");
    },
  });

  // Counts, cached per document and selection.
  let counted: { doc: Node; from: number; to: number; stats: Stats } | null = null;
  let docStats: { doc: Node; stats: Stats } | null = null;
  let recount: { doc: Node; timer: ReturnType<typeof setTimeout> } | null = null;
  // Readability, refreshed when typing pauses: the status line is hidden while typing.
  let ease: { doc: Node; from: number; to: number; value: number | undefined } | null = null;
  let reease: ReturnType<typeof setTimeout> | null = null;
  const measureEase = () => {
    const { doc, selection } = view.state;
    const { from, to } = selection;
    const text = from !== to ? docText(doc, from, to) : docText(doc);
    ease = { doc, from, to, value: countText(text).words >= 10 ? readingEase(text) : undefined };
    return ease.value;
  };
  const readability = () => {
    const { doc, selection } = view.state;
    if (ease && ease.doc === doc && ease.from === selection.from && ease.to === selection.to) return ease.value;
    // A new selection in the same text is measured now; an edit waits.
    if (!ease || ease.doc === doc) return measureEase();
    if (reease) clearTimeout(reease);
    reease = setTimeout(() => {
      reease = null;
      measureEase();
      updated("counts");
    }, 1000);
    return ease.value;
  };
  const withEase = (stats: Stats): Stats => (modes.syntax ? { ...stats, readability: readability() } : stats);

  const handle: Editor = {
    view,
    markdown() {
      const c = cached();
      return (c.markdown ??= writeMarkdown(c.doc, source));
    },
    blocks() {
      const c = cached();
      if (c.blocks) return c.blocks;
      const parts: Omit<Block, "id">[] = [];
      c.doc.forEach((node, pos) => {
        parts.push({ kind: node.type.name, markdown: blockMarkdown(node, source).trimEnd(), from: pos, to: pos + node.nodeSize });
      });
      const ids = blockIds(parts.map((p) => p.markdown));
      return (c.blocks = parts.map((p, i) => ({ ...p, id: ids[i] })));
    },
    onChange(cb) {
      changeListeners.add(cb);
      return () => changeListeners.delete(cb);
    },
    onUpdate(cb) {
      updateListeners.add(cb);
      return () => updateListeners.delete(cb);
    },
    onIdle(ms, cb) {
      const idle = { ms, cb, timer: null as ReturnType<typeof setTimeout> | null };
      idleListeners.add(idle);
      return () => {
        if (idle.timer) clearTimeout(idle.timer);
        idleListeners.delete(idle);
      };
    },
    addPlugin(plugin) {
      // A plugin added again (the review layer restarting) replaces the one
      // with its key.
      const key = (p: Plugin) => (p as unknown as { key: string }).key;
      const others = (list: readonly Plugin[]) => list.filter((p) => key(p) !== key(plugin));
      added.splice(0, added.length, ...others(added), plugin);
      view.updateState(view.state.reconfigure({ plugins: [...others(view.state.plugins), plugin] }));
    },
    replaceBlocks(from, to, markdown) {
      const content = parseMarkdown(markdown).content;
      view.dispatch(view.state.tr.replaceWith(from, to, content).scrollIntoView());
    },
    setText(text, caret) {
      const opened = openMarkdown(text);
      source = opened.source;
      loaded = true;
      // Loading a file isn't typing: don't carry counts over from the old text.
      if (recount) clearTimeout(recount.timer);
      if (reease) clearTimeout(reease);
      recount = reease = null;
      counted = docStats = ease = null;
      view.updateState(stateFor(opened.doc, caret));
      updated("load");
    },
    text: () => handle.markdown(),
    caret: () => view.state.selection.head,
    selectedText() {
      const { from, to } = view.state.selection;
      return view.state.doc.textBetween(from, to, "\n\n", " ");
    },
    stats() {
      const { doc, selection } = view.state;
      const { from, to } = selection;
      if (from === to) {
        counted = null;
        return withEase(handle.documentStats());
      }
      if (!counted || counted.doc !== doc || counted.from !== from || counted.to !== to) {
        counted = { doc, from, to, stats: countText(docText(doc, from, to), true) };
      }
      return withEase(counted.stats);
    },
    documentStats() {
      const { doc } = view.state;
      if (docStats?.doc === doc) return docStats.stats;
      if (docStats && docStats.stats.words > LARGE_DOCUMENT_WORDS) {
        // Keep the last count until typing pauses. Reading it again (another
        // widget, a selection change) mustn't postpone the recount.
        if (recount?.doc !== doc) {
          if (recount) clearTimeout(recount.timer);
          const timer = setTimeout(() => {
            recount = null;
            docStats = { doc: view.state.doc, stats: countText(docText(view.state.doc)) };
            updated("counts");
          }, 1000);
          recount = { doc, timer };
        }
        return docStats.stats;
      }
      docStats = { doc, stats: countText(docText(doc)) };
      return docStats.stats;
    },
    setModes(next) {
      modes = { ...modes, ...next };
      if (!modes.syntax) ease = null;
      view.dispatch(view.state.tr.setMeta(MODES_CHANGED, true));
    },
    modes: () => modes,
    format(name) {
      const command = formatCommands[name];
      if (!command) return false;
      view.focus();
      return command(view.state, view.dispatch, view);
    },
    formatState: () => formatState(view.state),
    find: (query, options) => setQuery(view, query, options),
    findNext: (backwards) => findNext(view, backwards),
    replace: (text) => replaceCurrent(view, text),
    replaceAll: (text) => replaceAll(view, text),
    findStatus: () => findStatus(view.state),
    undo: () => undo(view.state, view.dispatch),
    redo: () => redo(view.state, view.dispatch),
    insertImage(src, alt) {
      insertImage(src, alt)(view.state, view.dispatch);
      view.focus();
    },
    outline() {
      const c = cached();
      if (c.outline) return c.outline;
      const items: OutlineItem[] = [];
      c.doc.forEach((node, pos) => {
        if (node.type.name !== "heading") return;
        const text = node.textContent.trim();
        if (text) items.push({ level: node.attrs.level as number, text, pos });
      });
      return (c.outline = items);
    },
    sections() {
      const c = cached();
      if (c.sections) return c.sections;
      const items = handle.outline().map((heading) => ({ ...heading, words: 0 }));
      if (!items.length) return (c.sections = items);
      // One pass, reusing counts for unchanged ProseMirror nodes across edits.
      let section = -1;
      c.doc.forEach((node, pos) => {
        if (pos === items[section + 1]?.pos) {
          section++;
          return;
        }
        if (section < 0) return;
        let words = blockWords.get(node);
        if (words === undefined) {
          words = countText(docText(node)).words;
          blockWords.set(node, words);
        }
        items[section].words += words;
      });
      return (c.sections = items);
    },
    jumpTo(pos) {
      // Focus first: WebKit scrolls back to the old caret when the editor takes focus.
      view.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 1)));
      // Typewriter mode has already put the caret line at its own height.
      if (!modes.typewriter) (view.nodeDOM(pos) as HTMLElement | null)?.scrollIntoView({ block: "start" });
    },
    focus: () => view.focus(),
    destroy() {
      if (recount) clearTimeout(recount.timer);
      if (reease) clearTimeout(reease);
      timer.destroy();
      for (const idle of idleListeners) if (idle.timer) clearTimeout(idle.timer);
      idleListeners.clear();
      changeListeners.clear();
      updateListeners.clear();
      view.destroy();
    },
  };
  return handle;
}
