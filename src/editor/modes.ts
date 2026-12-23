/** What Syntax Highlight can show (View › Highlighted Words). */
export type SyntaxPart = "adjectives" | "nouns" | "adverbs" | "verbs" | "conjunctions" | "repetition";

/** The writing modes a window turns on (ARCHITECTURE.md §2). */
export interface Modes {
  focus: boolean;
  focusUnit: "sentence" | "paragraph";
  typewriter: boolean;
  /** Where the caret line sits in typewriter mode, as a fraction of the
   *  scroll container's height from its top. */
  typewriterHeight: number;
  /** The Style check's underlines (View › Style Check). */
  styleCheck: boolean;
  /** Syntax Highlight and the readability score (View › Syntax Highlight). */
  syntax: boolean;
  /** Which words Syntax Highlight colors (settings, from View › Highlighted Words). */
  syntaxParts: SyntaxPart[];
  /** The caret's shape (Settings › Writing › Cursor). */
  cursor: "line" | "underscore";
}

export const defaultModes: Modes = { focus: false, focusUnit: "sentence", typewriter: false, typewriterHeight: 0.4, styleCheck: false, syntax: false, syntaxParts: ["adjectives", "adverbs", "repetition"], cursor: "line" };

/** Transaction meta set when the modes change, so plugins redraw. */
export const MODES_CHANGED = "writerModesChanged";
