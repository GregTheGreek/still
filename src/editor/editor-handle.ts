import type { Plugin, Transaction } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";

export { createEditor, type Editor, type EditorOptions, type OutlineItem } from "./editor";
export { IMAGE_FILE } from "./images";
export type { StyleFinding } from "./style-check";
export { readingEaseLabel, type Stats } from "./stats";
export { SYNTAX_PARTS } from "./syntax-highlight";

/**
 * The only thing the rest of the app may import from src/editor/. It knows
 * nothing about AI; the review layer is built on it (ARCHITECTURE.md §4).
 */
export interface EditorHandle {
  /** For decorations and transactions only. */
  view: EditorView;
  /** The file contents a save would write. */
  markdown(): string;
  /** Top-level blocks with ids, text and ranges, in document order. */
  blocks(): Block[];
  /** Called after every transaction that the view applied. Returns an unsubscribe. */
  onChange(cb: (tr: Transaction) => void): () => void;
  /** Called once each time the document has not changed for `ms`. Returns an unsubscribe. */
  onIdle(ms: number, cb: () => void): () => void;
  /** How src/review attaches its plugins. */
  addPlugin(plugin: Plugin): void;
  /** Replaces the top-level blocks between ProseMirror positions `from` and
   *  `to` (block boundaries) with parsed `markdown`, as one transaction and
   *  one undo step. */
  replaceBlocks(from: number, to: number, markdown: string): void;
}

export interface Block {
  /** FNV-1a hash of `markdown`, 4 base-36 chars, with "-2", "-3"… for repeats. */
  id: string;
  /** The node type name: paragraph, heading, bullet_list, source_block… */
  kind: string;
  /** The block's own Markdown, as `markdown()` writes it, without trailing whitespace. */
  markdown: string;
  /** ProseMirror positions: the block is `doc.slice(from, to)`. */
  from: number;
  to: number;
}
