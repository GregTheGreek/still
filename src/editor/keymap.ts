import { baseKeymap, chainCommands, exitCode, setBlockType, toggleMark, wrapIn } from "prosemirror-commands";
import { liftTarget } from "prosemirror-transform";
import { redo, undo } from "prosemirror-history";
import { undoInputRule } from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import type { MarkType, Node } from "prosemirror-model";
import { TextSelection, type Command, type EditorState, type Plugin } from "prosemirror-state";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "prosemirror-schema-list";
import { editLink, linkAt } from "./link-popover";
import { schema } from "./schema";
import { insertFootnote, leaveNote } from "./footnotes";
import {
  addColumn,
  addRow,
  arrowOut,
  cellAround,
  deleteColumn,
  deleteRow,
  deleteTable,
  enterInTable,
  insertTable,
  nextCell,
  tableFromLine,
} from "./tables";

type ListKind = "bullet-list" | "ordered-list" | "task-list";

/** The innermost list around the selection's start, and which kind it is. */
function listAround(state: EditorState): { pos: number; node: Node; kind: ListKind } | null {
  const { $from } = state.selection;
  for (let d = $from.depth - 1; d > 0; d--) {
    const node = $from.node(d);
    if (node.type !== schema.nodes.bullet_list && node.type !== schema.nodes.ordered_list) continue;
    const item = $from.node(d + 1);
    const kind = node.type === schema.nodes.ordered_list ? "ordered-list" : item.attrs.checked === null ? "bullet-list" : "task-list";
    return { pos: $from.before(d), node, kind };
  }
  return null;
}

/** Turns the selected blocks into a list of `kind`. In a list of that kind
 *  it lifts the items out of it; in another kind of list it changes the
 *  list's kind, rather than nesting a new list inside it. */
function list(kind: ListKind): Command {
  const type = kind === "ordered-list" ? schema.nodes.ordered_list : schema.nodes.bullet_list;
  const task = kind === "task-list";
  return (state, dispatch) => {
    const around = listAround(state);
    if (around?.kind === kind) return liftListItem(schema.nodes.list_item)(state, dispatch);
    if (around) {
      if (dispatch) {
        const tr = state.tr.setNodeMarkup(around.pos, type, { tight: around.node.attrs.tight });
        around.node.forEach((item, offset) => {
          const checked = task ? (item.attrs.checked ?? false) : null;
          if (item.attrs.checked !== checked) tr.setNodeMarkup(around.pos + 1 + offset, undefined, { ...item.attrs, checked });
        });
        dispatch(tr);
      }
      return true;
    }
    return wrapInList(type)(state, dispatch && ((tr) => {
      if (task) {
        // Mark each new item as an unticked task.
        const { from, to } = tr.selection;
        tr.doc.nodesBetween(from, to, (node, pos) => {
          if (node.type === schema.nodes.list_item && node.attrs.checked === null)
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: false });
        });
      }
      dispatch(tr);
    }));
  };
}

/** Wraps the selected blocks in a quote, or lifts them out of the one they are in. */
const quote: Command = (state, dispatch) => {
  const { $from, $to } = state.selection;
  const range = $from.blockRange($to, (node) => node.type === schema.nodes.blockquote);
  const target = range && liftTarget(range);
  if (range && target != null) {
    dispatch?.(state.tr.lift(range, target).scrollIntoView());
    return true;
  }
  return wrapIn(schema.nodes.blockquote)(state, dispatch);
};

/** Typing Enter in an empty task item ends the list, as in any list; Enter
 *  in a task item starts another unticked task. */
const splitItem: Command = (state, dispatch) => {
  const { $from } = state.selection;
  const item = $from.node(-1);
  if (item?.type !== schema.nodes.list_item || item.attrs.checked === null)
    return splitListItem(schema.nodes.list_item)(state, dispatch);
  return splitListItem(schema.nodes.list_item, { checked: false })(state, dispatch);
};

/** Enter on a paragraph that is only ```lang or --- makes a code block or a
 *  rule, and one that is only `| a | b |` a table, as typed Markdown would. */
const enterRules: Command = (state, dispatch) => {
  if (tableFromLine(state, dispatch)) return true;
  const { $from, empty } = state.selection;
  const para = $from.parent;
  if (!empty || para.type !== schema.nodes.paragraph || $from.parentOffset !== para.content.size) return false;
  const text = para.textContent;
  const fence = /^```([^\s`]*)$/.exec(text);
  const rule = /^(?:---|\*\*\*|___)$/.test(text);
  if (!fence && !rule) return false;
  if (dispatch) {
    const start = $from.before(), end = $from.after();
    const tr = state.tr;
    if (fence) {
      tr.replaceWith(start, end, schema.nodes.code_block.create({ info: fence[1] }));
      tr.setSelection(TextSelection.create(tr.doc, start + 1));
    } else {
      tr.replaceWith(start, end, [schema.nodes.horizontal_rule.create({ markup: text }), schema.nodes.paragraph.create()]);
      tr.setSelection(TextSelection.create(tr.doc, start + 2));
    }
    dispatch(tr.scrollIntoView());
  }
  return true;
};

const { nodes, marks } = schema;
const heading = (level: number) => setBlockType(nodes.heading, { level });

/** The Format menu's commands, by the name after `format:` in its action. */
export const formatCommands: Record<string, Command> = {
  bold: toggleMark(marks.strong),
  italic: toggleMark(marks.em),
  strike: toggleMark(marks.strike),
  code: toggleMark(marks.code),
  paragraph: setBlockType(nodes.paragraph),
  "bullet-list": list("bullet-list"),
  "ordered-list": list("ordered-list"),
  "task-list": list("task-list"),
  quote,
  link: editLink,
  table: insertTable,
  "table-add-row": addRow,
  "table-add-column": addColumn,
  "table-delete-row": deleteRow,
  "table-delete-column": deleteColumn,
  "table-delete": deleteTable,
  footnote: insertFootnote,
  ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((level) => [`heading-${level}`, heading(level)])),
};

const markNames: [string, MarkType][] = [
  ["bold", marks.strong],
  ["italic", marks.em],
  ["strike", marks.strike],
  ["code", marks.code],
];

/** Which Format commands describe the selection ("bold", "heading-2",
 *  "task-list", "quote"…), and which of them would do something now. */
export function formatState(state: EditorState): { active: Set<string>; available: Set<string> } {
  const active = new Set<string>();
  const { from, to, empty, $from } = state.selection;
  for (const [name, mark] of markNames)
    if (empty ? mark.isInSet(state.storedMarks ?? $from.marks()) : state.doc.rangeHasMark(from, to, mark)) active.add(name);
  if (empty ? linkAt(state, from) : state.doc.rangeHasMark(from, to, marks.link)) active.add("link");
  const block = $from.parent;
  if (block.type === nodes.heading) active.add(`heading-${block.attrs.level}`);
  if (block.type === nodes.paragraph) active.add("paragraph");
  const around = listAround(state);
  if (around) active.add(around.kind);
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type === nodes.blockquote) active.add("quote");
  if (cellAround(state)) active.add("table");
  const available = new Set(Object.keys(formatCommands).filter((name) => formatCommands[name](state)));
  return { active, available };
}

/** ARCHITECTURE.md §4's key bindings, besides focus and typewriter mode,
 *  which the window handles. `Mod` is ⌘ on macOS. */
export function buildKeymap(extra: Record<string, Command> = {}): Plugin[] {
  const keys: Record<string, Command> = {
    "Mod-z": undo,
    "Shift-Mod-z": redo,
    "Mod-y": redo,
    Backspace: undoInputRule,
    "Mod-b": formatCommands.bold,
    "Mod-i": formatCommands.italic,
    "Shift-Mod-x": formatCommands.strike,
    "Mod-e": formatCommands.code,
    "Mod-k": formatCommands.link,
    "Mod-0": formatCommands.paragraph,
    "Shift-Mod-8": formatCommands["bullet-list"],
    "Shift-Mod-7": formatCommands["ordered-list"],
    "Shift-Mod-9": formatCommands["task-list"],
    "Shift-Mod-.": formatCommands.quote,
    "Alt-Mod-t": formatCommands.table,
    "Alt-Mod-n": formatCommands.footnote,
    Enter: chainCommands(enterInTable, leaveNote, enterRules, splitItem),
    // In a table Tab moves between cells. Outside a list, Tab types a tab
    // and Shift-Tab does nothing, so the browser never moves focus out of the page.
    Tab: chainCommands(nextCell(false), sinkListItem(nodes.list_item), (state, dispatch) => {
      dispatch?.(state.tr.insertText("\t").scrollIntoView());
      return true;
    }),
    "Shift-Tab": chainCommands(nextCell(true), liftListItem(nodes.list_item), () => true),
    ArrowDown: arrowOut(1),
    ArrowUp: arrowOut(-1),
    // A table cell holds one line.
    "Shift-Enter": chainCommands((state) => !!cellAround(state), exitCode, (state, dispatch) => {
      dispatch?.(state.tr.replaceSelectionWith(nodes.hard_break.create()).scrollIntoView());
      return true;
    }),
    ...extra,
  };
  for (let level = 1; level <= 6; level++) keys[`Mod-${level}`] = formatCommands[`heading-${level}`];
  return [keymap(keys), keymap(baseKeymap)];
}
