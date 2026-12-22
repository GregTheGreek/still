import type { Node } from "prosemirror-model";
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

const headingMarkerKey = new PluginKey<DecorationSet>("heading-marker");

function marker(level: number) {
  return () => {
    const span = document.createElement("span");
    span.className = "heading-marker";
    span.textContent = "#".repeat(level);
    span.setAttribute("aria-hidden", "true");
    return span;
  };
}

function decorate(doc: Node): DecorationSet {
  const decos: Decoration[] = [];
  doc.forEach((node, pos) => {
    if (node.type.name !== "heading") return;
    const level = node.attrs.level as number;
    decos.push(Decoration.widget(pos + 1, marker(level), { side: -1, key: `h${level}`, ignoreSelection: true }));
  });
  return DecorationSet.create(doc, decos);
}

/** The faint `#` marks hanging in the left margin beside each heading, so
 *  the writer can still see its level. Redrawn only when the document
 *  changes, from top-level headings alone. */
export const headingMarkers = new Plugin<DecorationSet>({
  key: headingMarkerKey,
  state: {
    init: (_, state) => decorate(state.doc),
    apply: (tr, set) => (tr.docChanged ? decorate(tr.doc) : set),
  },
  props: {
    decorations: (state) => headingMarkerKey.getState(state),
  },
});
