import { baseKeymap, chainCommands, exitCode, setBlockType, toggleMark, wrapIn } from "prosemirror-commands";
import { redo, undo } from "prosemirror-history";
import { undoInputRule } from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import type { NodeType } from "prosemirror-model";
import { TextSelection, type Command, type Plugin } from "prosemirror-state";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "prosemirror-schema-list";
import { schema } from "./schema";

/** Turns the selected blocks into a list of `type`, or a task list. */
function list(type: NodeType, task = false): Command {
  return (state, dispatch) => {
    if (!wrapInList(type)(state, dispatch && ((tr) => {
      if (task) {
        // Mark each new item as an unticked task.
        const { from, to } = tr.selection;
        tr.doc.nodesBetween(from, to, (node, pos) => {
          if (node.type === schema.nodes.list_item && node.attrs.checked === null)
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: false });
        });
      }
      dispatch(tr);
    }))) return false;
    return true;
  };
}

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
 *  rule, as typed Markdown would. */
const enterRules: Command = (state, dispatch) => {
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

/** ARCHITECTURE.md §4's key bindings, besides focus and typewriter mode,
 *  which the window handles. `Mod` is ⌘ on macOS. */
export function buildKeymap(extra: Record<string, Command> = {}): Plugin[] {
  const { nodes, marks } = schema;
  const heading = (level: number) => setBlockType(nodes.heading, { level });
  const keys: Record<string, Command> = {
    "Mod-z": undo,
    "Shift-Mod-z": redo,
    "Mod-y": redo,
    Backspace: undoInputRule,
    "Mod-b": toggleMark(marks.strong),
    "Mod-i": toggleMark(marks.em),
    "Shift-Mod-x": toggleMark(marks.strike),
    "Mod-e": toggleMark(marks.code),
    "Mod-0": setBlockType(nodes.paragraph),
    "Shift-Mod-8": list(nodes.bullet_list),
    "Shift-Mod-7": list(nodes.ordered_list),
    "Shift-Mod-9": list(nodes.bullet_list, true),
    "Shift-Mod-.": wrapIn(nodes.blockquote),
    Enter: chainCommands(enterRules, splitItem),
    Tab: sinkListItem(nodes.list_item),
    "Shift-Tab": liftListItem(nodes.list_item),
    "Shift-Enter": chainCommands(exitCode, (state, dispatch) => {
      dispatch?.(state.tr.replaceSelectionWith(nodes.hard_break.create()).scrollIntoView());
      return true;
    }),
    ...extra,
  };
  for (let level = 1; level <= 6; level++) keys[`Mod-${level}`] = heading(level);
  return [keymap(keys), keymap(baseKeymap)];
}
