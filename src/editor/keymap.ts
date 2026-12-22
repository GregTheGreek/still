import { baseKeymap, chainCommands, exitCode, setBlockType, toggleMark, wrapIn } from "prosemirror-commands";
import { redo, undo } from "prosemirror-history";
import { undoInputRule } from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import type { NodeType } from "prosemirror-model";
import { TextSelection, type Command, type Plugin } from "prosemirror-state";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "prosemirror-schema-list";
import { editLink } from "./link-popover";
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

const { nodes, marks } = schema;
const heading = (level: number) => setBlockType(nodes.heading, { level });

/** The Format menu's commands, by the name after `format:` in its action. */
export const formatCommands: Record<string, Command> = {
  bold: toggleMark(marks.strong),
  italic: toggleMark(marks.em),
  strike: toggleMark(marks.strike),
  code: toggleMark(marks.code),
  paragraph: setBlockType(nodes.paragraph),
  "bullet-list": list(nodes.bullet_list),
  "ordered-list": list(nodes.ordered_list),
  "task-list": list(nodes.bullet_list, true),
  quote: wrapIn(nodes.blockquote),
  link: editLink,
  ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((level) => [`heading-${level}`, heading(level)])),
};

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
    Enter: chainCommands(enterRules, splitItem),
    Tab: sinkListItem(nodes.list_item),
    "Shift-Tab": liftListItem(nodes.list_item),
    "Shift-Enter": chainCommands(exitCode, (state, dispatch) => {
      dispatch?.(state.tr.replaceSelectionWith(nodes.hard_break.create()).scrollIntoView());
      return true;
    }),
    ...extra,
  };
  for (let level = 1; level <= 6; level++) keys[`Mod-${level}`] = formatCommands[`heading-${level}`];
  return [keymap(keys), keymap(baseKeymap)];
}
