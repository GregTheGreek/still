import "./editor.css";
import { history } from "prosemirror-history";
import type { Node } from "prosemirror-model";
import { EditorState, TextSelection, type Plugin, type Transaction } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { blockIds } from "./blocks";
import type { Block, EditorHandle } from "./editor-handle";
import { buildInputRules } from "./input-rules";
import { buildKeymap } from "./keymap";
import { taskItems } from "./task-items";
import { parseMarkdown } from "./markdown";
import { blockMarkdown, openMarkdown, writeMarkdown, type Source } from "./source-preserving";

export interface EditorOptions {
  /** Called with the file contents after every change to the document. */
  onChange?(markdown: string): void;
  /** Called when the selection or the document changes. */
  onSelection?(): void;
  /** Whether smart quotes and dashes are on; read as the writer types. */
  smartPunctuation?: () => boolean;
  /** Plugins of the window's own (writing modes, the style check). */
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
  focus(): void;
  destroy(): void;
}

/** Mounts a ProseMirror editor in `parent`. React never re-renders it. */
export function createEditor(parent: HTMLElement, options: EditorOptions = {}): Editor {
  let source: Source | null = null;
  const own = [
    buildInputRules(options.smartPunctuation ?? (() => true)),
    ...buildKeymap(),
    history({ newGroupDelay: 500 }),
    taskItems,
    ...(options.plugins ?? []),
  ];
  const added: Plugin[] = [];
  const changeListeners = new Set<(tr: Transaction) => void>();
  const idleListeners = new Set<{ ms: number; cb: () => void; timer: ReturnType<typeof setTimeout> | null }>();
  // Markdown and blocks are computed once per document.
  let cache: { doc: Node; markdown?: string; blocks?: Block[] } | null = null;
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
      view.updateState(view.state.apply(tr));
      for (const cb of changeListeners) cb(tr);
      if (docChanged) {
        options.onChange?.(handle.markdown());
        for (const idle of idleListeners) {
          if (idle.timer) clearTimeout(idle.timer);
          idle.timer = setTimeout(() => {
            idle.timer = null;
            idle.cb();
          }, idle.ms);
        }
      }
      if (docChanged || selectionChanged) options.onSelection?.();
    },
  });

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
      view.updateState(stateFor(opened.doc, caret));
      options.onSelection?.();
    },
    text: () => handle.markdown(),
    caret: () => view.state.selection.head,
    selectedText() {
      const { from, to } = view.state.selection;
      return view.state.doc.textBetween(from, to, "\n\n", " ");
    },
    focus: () => view.focus(),
    destroy() {
      for (const idle of idleListeners) if (idle.timer) clearTimeout(idle.timer);
      idleListeners.clear();
      changeListeners.clear();
      view.destroy();
    },
  };
  return handle;
}
