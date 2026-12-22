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
  /** The caret's shape (Settings › Writing › Cursor). */
  cursor: "line" | "underscore";
}

export const defaultModes: Modes = { focus: false, focusUnit: "sentence", typewriter: false, typewriterHeight: 0.4, styleCheck: false, cursor: "line" };

/** Transaction meta set when the modes change, so plugins redraw. */
export const MODES_CHANGED = "writerModesChanged";
