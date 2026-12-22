import { Plugin } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import type { Modes } from "./modes";

const THICKNESS = 2;

/**
 * The underscore cursor (Settings › Writing › Cursor). The webview's caret
 * can only be a vertical bar, so this draws a blinking bar under the next
 * character in an overlay beside the editable DOM, never inside it, and CSS
 * hides the native caret while `data-cursor="underscore"` is on the editor.
 */
export function cursorPlugin(modes: () => Modes) {
  return new Plugin({
    props: {
      attributes: (): Record<string, string> =>
        modes().cursor === "underscore" ? { "data-cursor": "underscore" } : {},
    },
    view(view) {
      const parent = view.dom.parentElement!;
      if (getComputedStyle(parent).position === "static") parent.style.position = "relative";
      const bar = document.createElement("div");
      bar.className = "writer-cursor";
      bar.setAttribute("aria-hidden", "true");
      parent.appendChild(bar);

      const draw = () => {
        const { selection } = view.state;
        if (modes().cursor !== "underscore" || !selection.empty || !view.hasFocus()) {
          bar.style.display = "none";
          return;
        }
        const head = selection.head;
        const here = view.coordsAtPos(head, 1);
        const box = parent.getBoundingClientRect();
        bar.style.display = "block";
        bar.style.left = `${here.left - box.left}px`;
        bar.style.top = `${here.bottom - box.top - THICKNESS}px`;
        const width = charWidth(view, head, here);
        bar.style.width = width ? `${width}px` : "1ch";
        // Restart the blink, so the cursor stays solid while it moves.
        bar.classList.remove("blink");
        void bar.offsetWidth;
        bar.classList.add("blink");
      };

      const resize = new ResizeObserver(draw);
      resize.observe(view.dom);
      view.dom.addEventListener("focus", draw);
      view.dom.addEventListener("blur", draw);
      draw();
      return {
        update: draw,
        destroy() {
          resize.disconnect();
          view.dom.removeEventListener("focus", draw);
          view.dom.removeEventListener("blur", draw);
          bar.remove();
        },
      };
    },
  });
}

/** The width of the character after the caret, or before it at a line's end,
 *  so the bar matches headings and other sizes. Null when there is neither. */
function charWidth(view: EditorView, head: number, here: { left: number; top: number }): number | null {
  const $head = view.state.doc.resolve(head);
  const sameLine = (c: { top: number }) => Math.abs(c.top - here.top) < 2;
  if (head < $head.end()) {
    const next = view.coordsAtPos(head + 1, -1);
    if (sameLine(next) && next.left > here.left) return next.left - here.left;
  }
  if (head > $head.start()) {
    const prev = view.coordsAtPos(head - 1, 1);
    if (sameLine(prev) && prev.left < here.left) return here.left - prev.left;
  }
  return null;
}
