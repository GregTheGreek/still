import type { Node } from "prosemirror-model";
import { Plugin } from "prosemirror-state";
import type { EditorView, NodeView } from "prosemirror-view";

/** A list item that is a task draws a checkbox the writer can tick; ticking
 *  is one undoable step. Plain items render as ProseMirror would. */
class ListItemView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private box: HTMLInputElement | null = null;

  constructor(
    private node: Node,
    view: EditorView,
    getPos: () => number | undefined,
  ) {
    this.dom = document.createElement("li");
    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "li-content";
    if (node.attrs.checked !== null) {
      const box = document.createElement("input");
      box.type = "checkbox";
      box.className = "task-box";
      box.contentEditable = "false";
      box.setAttribute("aria-label", "Done");
      box.addEventListener("mousedown", (e) => e.preventDefault());
      box.addEventListener("click", (e) => {
        e.preventDefault();
        const pos = getPos();
        if (pos === undefined) return;
        view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, checked: !this.node.attrs.checked }));
      });
      this.box = box;
      this.dom.append(box);
    }
    this.dom.append(this.contentDOM);
    this.render();
  }

  private render() {
    const task = this.node.attrs.checked !== null;
    this.dom.className = task ? "task-item" : "";
    if (task) this.dom.dataset.checked = String(this.node.attrs.checked);
    else delete this.dom.dataset.checked;
    if (this.box) this.box.checked = this.node.attrs.checked === true;
  }

  update(node: Node) {
    if (node.type !== this.node.type || (node.attrs.checked === null) !== (this.node.attrs.checked === null)) return false;
    this.node = node;
    this.render();
    return true;
  }

  stopEvent(e: Event) {
    return e.target === this.box;
  }

  ignoreMutation(m: { target: globalThis.Node }) {
    return m.target === this.box;
  }
}

export const taskItems = new Plugin({
  props: { nodeViews: { list_item: (node, view, getPos) => new ListItemView(node, view, getPos) } },
});
