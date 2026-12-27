import { Plugin, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { Modes } from "./modes";

export const PLACEHOLDER = "Start writing…";

/** Before the first letter, so the page settles first. */
const START_MS = 700;
/** Between letters, give or take a third, like a person at a typewriter. */
const LETTER_MS = 130;
/** The extra breath before the ellipsis. */
const PAUSE_MS = 450;

const empty = (state: EditorState) => {
  const { doc } = state;
  return doc.childCount === 1 && doc.firstChild!.type.name === "paragraph" && doc.firstChild!.content.size === 0;
};

/**
 * "Start writing…" on an empty page: a widget beside the editable text,
 * never in the document, so it is never saved. The first time a loaded page
 * is empty it types itself out with a soft cursor, then rests; after that,
 * or with reduced motion, it just shows. It goes the moment there is text.
 * `loaded` is false until the file has arrived, so a page that is only
 * empty while it loads shows nothing.
 */
export function placeholderPlugin(loaded: () => boolean, modes: () => Modes) {
  const dom = document.createElement("span");
  dom.className = "writer-placeholder";
  dom.setAttribute("aria-hidden", "true");
  dom.contentEditable = "false";
  const text = dom.appendChild(document.createTextNode(""));
  const cursor = document.createElement("span");
  cursor.className = "writer-placeholder-cursor";
  let typed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const type = () => {
    typed = true;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      text.data = PLACEHOLDER;
      return;
    }
    text.data = "";
    cursor.dataset.shape = modes().cursor;
    dom.classList.add("typing");
    dom.appendChild(cursor);
    let i = 0;
    const next = () => {
      if (i === PLACEHOLDER.length) {
        timer = null;
        dom.classList.remove("typing");
        // The cursor fades out in CSS and stays, invisible, until the text goes.
        cursor.classList.add("rest");
        return;
      }
      text.data = PLACEHOLDER.slice(0, ++i);
      const pause = PLACEHOLDER[i] === "…" ? PAUSE_MS : 0;
      timer = setTimeout(next, LETTER_MS * (0.67 + Math.random() * 0.66) + pause);
    };
    timer = setTimeout(next, START_MS);
  };

  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    text.data = PLACEHOLDER;
    dom.classList.remove("typing");
    cursor.remove();
  };

  const shown = (state: EditorState) => loaded() && empty(state);

  return new Plugin({
    props: {
      decorations: (state) =>
        shown(state) ? DecorationSet.create(state.doc, [Decoration.widget(1, () => dom, { key: "placeholder", side: -1, ignoreSelection: true })]) : null,
      attributes: (state): Record<string, string> => (shown(state) ? { "aria-placeholder": PLACEHOLDER } : {}),
    },
    view(view) {
      const update = () => {
        if (!shown(view.state)) stop();
        else if (!typed) type();
      };
      update();
      // No destroy: ProseMirror remakes plugin views whenever the plugin list
      // changes (a load, the review layer), and the typing should carry on.
      // It touches only this element and ends by itself within seconds.
      return { update };
    },
  });
}
