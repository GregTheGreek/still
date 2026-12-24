import { InputRule } from "prosemirror-inputrules";
import type { Node } from "prosemirror-model";
import { Plugin, TextSelection, type Command, type EditorState, type Transaction } from "prosemirror-state";
import { schema } from "./schema";
import { modKey } from "../platform/system";

/**
 * Footnotes (ARCHITECTURE.md §4): a reference, `[^label]`, drawn as its
 * label in superscript, and the note, `[^label]: text`, a block of its own
 * that the document keeps at its end. Insert Footnote adds both and puts the
 * caret in the note; Enter there goes back to the reference. Clicking a
 * reference goes to its note.
 */

const { footnote_ref, footnote_def, paragraph } = schema.nodes;

/** Where the note labelled `label` starts, among the top-level blocks. */
function noteFor(doc: Node, label: string): number | null {
  let found: number | null = null;
  doc.forEach((node, pos) => {
    if (found === null && node.type === footnote_def && node.attrs.label === label) found = pos;
  });
  return found;
}

/** Where the first reference to `label` ends. */
function referenceTo(doc: Node, label: string): number | null {
  let found: number | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.type === footnote_ref && node.attrs.label === label) found = pos + 1;
    return node.type !== footnote_def;
  });
  return found;
}

/** The next free number: one more than the largest numeric label. */
function nextLabel(doc: Node): string {
  let max = 0;
  doc.descendants((node) => {
    if (node.type === footnote_ref || node.type === footnote_def) {
      if (/^\d+$/.test(node.attrs.label)) max = Math.max(max, Number(node.attrs.label));
    }
  });
  return String(max + 1);
}

/** Inserts a reference after the selection and its note after the last
 *  note (or at the end of the document), with the caret in the note. */
export const insertFootnote: Command = (state, dispatch) => {
  const { $to } = state.selection;
  const parent = $to.parent;
  if (parent.type === footnote_def || !parent.inlineContent) return false;
  if (!parent.canReplaceWith($to.index(), $to.index(), footnote_ref)) return false;
  if (dispatch) {
    const label = nextLabel(state.doc);
    const tr = state.tr.insert($to.pos, footnote_ref.create({ label }));
    let at = tr.doc.content.size;
    tr.doc.forEach((node, pos) => {
      if (node.type === footnote_def) at = pos + node.nodeSize;
    });
    tr.insert(at, footnote_def.create({ label }));
    dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView());
  }
  return true;
};

/** Enter in a note: back to just after its reference, or, without one, a
 *  new paragraph after the note. */
export const leaveNote: Command = (state, dispatch) => {
  const { $head } = state.selection;
  if ($head.parent.type !== footnote_def) return false;
  if (dispatch) {
    const ref = referenceTo(state.doc, $head.parent.attrs.label);
    const tr = state.tr;
    if (ref !== null) tr.setSelection(TextSelection.create(tr.doc, ref));
    else {
      const after = $head.after();
      tr.insert(after, paragraph.create()).setSelection(TextSelection.create(tr.doc, after + 1));
    }
    dispatch(tr.scrollIntoView());
  }
  return true;
};

/** Clicking a reference puts the caret at the end of its note. */
export const footnotesPlugin = new Plugin({
  props: {
    handleClickOn(view, _pos, node, _nodePos, event, direct) {
      if (!direct || node.type !== footnote_ref || modKey(event) || event.shiftKey) return false;
      const note = noteFor(view.state.doc, node.attrs.label);
      if (note === null) return false;
      const end = note + view.state.doc.nodeAt(note)!.nodeSize - 1;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)).scrollIntoView());
      return true;
    },
  },
});

/** Typed `[^label]` becomes a reference, and `[^label]: ` at the start of a
 *  paragraph its note. */
export function footnoteInputRules(): InputRule[] {
  const ref = new InputRule(/\[\^([^\]\s]+)\]$/, (state: EditorState, match, start, end): Transaction | null => {
    const $start = state.doc.resolve(start);
    // At a paragraph's start this may become a note; wait for the colon.
    if ($start.parent.type === paragraph && start === $start.start() && $start.depth === 1) return null;
    if (!$start.parent.canReplaceWith($start.index(), $start.index(), footnote_ref)) return null;
    return state.tr.replaceWith(start, end, footnote_ref.create({ label: match[1] }));
  }, { inCodeMark: false });
  const note = new InputRule(/^\[\^([^\]\s]+)\]:\s$/, (state, match, start, end) => {
    const $start = state.doc.resolve(start);
    if ($start.parent.type !== paragraph || $start.depth !== 1) return null;
    return state.tr.delete(start, end).setBlockType(start, start, footnote_def, { label: match[1] });
  });
  return [note, ref];
}
