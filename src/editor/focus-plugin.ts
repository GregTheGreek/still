// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src/editor/modes/zen-focus-plugin.ts, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

import { Plugin, PluginKey, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { Modes } from "./modes";

const focusKey = new PluginKey("focus");

const segmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });

/** The range to keep lit: the caret's sentence or its paragraph (the
 *  innermost textblock), or null while focus mode is off. */
export function focusRange(state: EditorState, modes: Modes): { from: number; to: number; inline: boolean } | null {
  if (!modes.focus) return null;
  const { $head } = state.selection;
  if (!$head.parent.isTextblock || $head.depth < 1) return null;
  const start = $head.start();
  const end = $head.end();
  if (modes.focusUnit === "paragraph" || $head.parent.type.spec.code)
    return { from: $head.before(), to: $head.after(), inline: false };
  // Sentences over the block's text, with leaf nodes as one character each,
  // so offsets stay positions.
  const text = state.doc.textBetween(start, end, undefined, "￼");
  const offset = $head.parentOffset;
  for (const { segment, index } of segmenter.segment(text)) {
    const last = index + segment.length;
    if (offset < last || last === text.length) {
      const trimmed = segment.trimEnd().length;
      return { from: start + index, to: start + index + Math.max(trimmed, 1), inline: true };
    }
  }
  return { from: start, to: end, inline: true };
}

/**
 * Focus mode: one decoration marks the current sentence or paragraph as
 * `.focus-current`, and CSS dims the rest while the editor carries
 * `data-focus`. One decoration whatever the document's length.
 */
export function focusPlugin(modes: () => Modes) {
  return new Plugin({
    key: focusKey,
    props: {
      attributes: (): Record<string, string> => (modes().focus ? { "data-focus": modes().focusUnit } : {}),
      decorations(state) {
        const range = focusRange(state, modes());
        if (!range || range.from >= range.to) return null;
        const deco = range.inline
          ? Decoration.inline(range.from, range.to, { class: "focus-current" })
          : Decoration.node(range.from, range.to, { class: "focus-current" });
        return DecorationSet.create(state.doc, [deco]);
      },
    },
  });
}
