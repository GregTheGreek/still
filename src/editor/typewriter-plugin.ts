// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src/editor/modes/typewriter-plugin.ts, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

import { Plugin, PluginKey } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import type { Modes } from "./modes";

const typewriterKey = new PluginKey("typewriter");

/** The nearest ancestor that scrolls. */
function scroller(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === "auto" || overflowY === "scroll") return p;
  }
  return document.scrollingElement as HTMLElement;
}

/** Scrolls so the caret line's middle sits `modes.typewriterHeight` down the
 *  scroll container. */
function place(view: EditorView, modes: Modes) {
  if (view.dom.offsetParent === null) return;
  const owner = scroller(view.dom);
  const box = owner.getBoundingClientRect();
  const top = owner === document.scrollingElement ? 0 : box.top;
  const height = owner === document.scrollingElement ? window.innerHeight : box.height;
  const caret = view.coordsAtPos(view.state.selection.head);
  const middle = (caret.top + caret.bottom) / 2 - top;
  const delta = middle - height * modes.typewriterHeight;
  if (Math.abs(delta) > 1) owner.scrollTop += delta;
}

/**
 * Typewriter mode keeps the caret line at a fixed height on every change and
 * whenever the scroll area changes size. It skips during IME composition,
 * and a caret placed with the pointer stays where it was put until the next
 * key, so a click or a drag never scrolls text away from under the pointer.
 */
export function typewriterPlugin(modes: () => Modes) {
  return new Plugin({
    key: typewriterKey,
    props: {
      attributes: (): Record<string, string> => (modes().typewriter ? { "data-typewriter": "" } : {}),
    },
    view(editorView) {
      let pointerPlaced = false;
      const onKey = () => (pointerPlaced = false);
      const onPointer = () => (pointerPlaced = true);
      const onResize = () => {
        if (modes().typewriter && !editorView.composing) place(editorView, modes());
      };
      editorView.dom.addEventListener("keydown", onKey);
      editorView.dom.addEventListener("beforeinput", onKey);
      editorView.dom.addEventListener("pointerdown", onPointer);
      // The scroll area changes size with the window, and when a Practice
      // exercise card above it unfolds or folds away.
      const resize = new ResizeObserver(onResize);
      resize.observe(scroller(editorView.dom));
      let wasOn = modes().typewriter;
      return {
        update(view, prev) {
          const m = modes();
          // Turning the mode on places the caret straight away.
          const justOn = m.typewriter && !wasOn;
          wasOn = m.typewriter;
          if (!m.typewriter || view.composing) return;
          if (!justOn && view.state.doc === prev.doc) {
            if (view.state.selection.eq(prev.selection) || pointerPlaced) return;
          }
          place(view, m);
        },
        destroy() {
          editorView.dom.removeEventListener("keydown", onKey);
          editorView.dom.removeEventListener("beforeinput", onKey);
          editorView.dom.removeEventListener("pointerdown", onPointer);
          resize.disconnect();
        },
      };
    },
  });
}
