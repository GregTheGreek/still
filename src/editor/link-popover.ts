import type { Mark } from "prosemirror-model";
import { Plugin, PluginKey, TextSelection, type Command, type EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { schema } from "./schema";

/**
 * The link popover (ARCHITECTURE.md §4): while the caret is in a link, its
 * URL shows under it with Edit and Open. ⌘K edits the link under the caret,
 * or makes the selection a link. ⌘-click opens a link in the browser.
 */

const linkKey = new PluginKey<{ editing: boolean }>("link-popover");

/** The link mark around `pos` and the range it covers in its textblock. */
export function linkAt(state: EditorState, pos: number): { from: number; to: number; mark: Mark } | null {
  const $pos = state.doc.resolve(pos);
  const type = schema.marks.link;
  const parent = $pos.parent;
  const index = $pos.index();
  // The caret just after a link's last character still counts as in it.
  const inLink = (i: number) => i >= 0 && i < parent.childCount && type.isInSet(parent.child(i).marks);
  let at = inLink(index) ? index : $pos.textOffset === 0 && inLink(index - 1) ? index - 1 : -1;
  if (at < 0) return null;
  const mark = type.isInSet(parent.child(at).marks)!;
  let start = at;
  while (start > 0 && mark.isInSet(parent.child(start - 1).marks)) start--;
  let end = at + 1;
  while (end < parent.childCount && mark.isInSet(parent.child(end).marks)) end++;
  let from = $pos.start();
  for (let i = 0; i < start; i++) from += parent.child(i).nodeSize;
  let to = from;
  for (let i = start; i < end; i++) to += parent.child(i).nodeSize;
  return { from, to, mark };
}

/** ⌘K: opens the popover's URL field for the link under the caret or the
 *  selection. Does nothing with an empty selection outside a link. */
export const editLink: Command = (state, dispatch) => {
  const { from, to, empty } = state.selection;
  if (empty && !linkAt(state, from)) return false;
  if (!empty && !state.doc.resolve(from).sameParent(state.doc.resolve(to))) return false;
  dispatch?.(state.tr.setMeta(linkKey, { editing: true }));
  return true;
};

/** Sets (or, with an empty `href`, removes) the link over `from`–`to`. */
export function setLink(view: EditorView, from: number, to: number, href: string) {
  const type = schema.marks.link;
  const tr = view.state.tr.removeMark(from, to, type);
  if (href.trim()) tr.addMark(from, to, type.create({ href: href.trim() }));
  tr.setSelection(TextSelection.create(tr.doc, to)).setMeta(linkKey, { editing: false });
  view.dispatch(tr);
  view.focus();
}

class Popover {
  private dom: HTMLElement;
  private url: HTMLAnchorElement;
  private input: HTMLInputElement;
  private range: { from: number; to: number } | null = null;

  constructor(
    private view: EditorView,
    private openLink: (href: string) => void,
  ) {
    const dom = document.createElement("div");
    dom.className = "link-popover";
    dom.setAttribute("role", "dialog");
    dom.setAttribute("aria-label", "Link");
    dom.hidden = true;
    this.url = document.createElement("a");
    this.url.className = "link-popover-url";
    this.url.addEventListener("mousedown", (e) => e.preventDefault());
    this.url.addEventListener("click", (e) => {
      e.preventDefault();
      this.open();
    });
    this.input = document.createElement("input");
    this.input.type = "url";
    this.input.placeholder = "https://";
    this.input.setAttribute("aria-label", "Link address");
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (this.range) setLink(this.view, this.range.from, this.range.to, this.input.value);
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.view.dispatch(this.view.state.tr.setMeta(linkKey, { editing: false }));
        this.view.focus();
      }
    });
    const edit = this.button("Edit", () => this.view.dispatch(this.view.state.tr.setMeta(linkKey, { editing: true })));
    const open = this.button("Open", () => this.open());
    dom.append(this.url, this.input, edit, open);
    this.dom = dom;
    const parent = view.dom.parentElement!;
    if (getComputedStyle(parent).position === "static") parent.style.position = "relative";
    parent.append(dom);
    this.update();
  }

  private button(label: string, onClick: () => void) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.dataset.action = label.toLowerCase();
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", onClick);
    return b;
  }

  private open() {
    const href = this.url.dataset.href;
    if (href) this.openLink(href);
  }

  update() {
    const { state } = this.view;
    const editing = linkKey.getState(state)?.editing ?? false;
    const { from, to, empty } = state.selection;
    const link = linkAt(state, from);
    this.range = link && (empty || (from >= link.from && to <= link.to)) ? link : empty ? null : { from, to };
    const show = (link && empty) || (editing && this.range);
    if (!show || !this.range || !this.view.editable) {
      this.dom.hidden = true;
      return;
    }
    const href: string = link?.mark.attrs.href ?? "";
    this.dom.hidden = false;
    this.dom.classList.toggle("editing", editing);
    this.url.textContent = href;
    this.url.dataset.href = href;
    this.url.title = href;
    if (editing && document.activeElement !== this.input) {
      this.input.value = href;
      queueMicrotask(() => this.input.focus());
    }
    const start = this.view.coordsAtPos(this.range.from);
    const box = this.dom.parentElement!.getBoundingClientRect();
    const room = box.width - this.dom.offsetWidth;
    this.dom.style.left = `${Math.max(0, Math.min(start.left - box.left, room))}px`;
    this.dom.style.top = `${start.bottom - box.top + 6}px`;
  }

  destroy() {
    this.dom.remove();
  }
}

export function linkPopover(openLink: (href: string) => void) {
  return new Plugin<{ editing: boolean }>({
    key: linkKey,
    state: {
      init: () => ({ editing: false }),
      apply(tr, value) {
        const meta = tr.getMeta(linkKey) as { editing: boolean } | undefined;
        if (meta) return meta;
        // Moving the caret away ends editing.
        return value.editing && (tr.docChanged || tr.selectionSet) ? { editing: false } : value;
      },
    },
    view: (view) => new Popover(view, openLink),
    props: {
      handleClick(view, pos, event) {
        if (!(event.metaKey || event.ctrlKey)) return false;
        const link = linkAt(view.state, pos);
        if (!link) return false;
        openLink(link.mark.attrs.href);
        return true;
      },
    },
  });
}
