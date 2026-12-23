import {
  InputRule,
  inputRules,
  textblockTypeInputRule,
  wrappingInputRule,
  smartQuotes,
  emDash,
  ellipsis,
} from "prosemirror-inputrules";
import type { MarkType } from "prosemirror-model";
import type { EditorState, Plugin, Transaction } from "prosemirror-state";
import { schema } from "./schema";
import { footnoteInputRules } from "./footnotes";

/**
 * Typed Markdown turns into structure (ARCHITECTURE.md §4). Backspace right
 * after a rule fires undoes it (`undoInputRule`, bound in keymap.ts).
 */

type Handler = (state: EditorState, match: RegExpMatchArray, start: number, end: number, text: string) => Transaction | null;
const handlerOf = (rule: InputRule) => (rule as unknown as { handler: Handler }).handler;

/** `**word**` and the like: the delimiters go, the mark stays. The
 *  delimiter is remembered so the block saves the way it was typed. */
function markRule(pattern: RegExp, type: MarkType, attrs: (delim: string) => Record<string, unknown> | null) {
  return new InputRule(
    pattern,
    (state, match, start, end) => {
      const [, lead, delim, text] = match;
      const from = start + lead.length;
      const marks = [...state.doc.resolve(from).marks(), type.create(attrs(delim))];
      return state.tr.replaceWith(from, end, schema.text(text, marks)).removeStoredMark(type);
    },
    { inCodeMark: false },
  );
}

const before = "(^|[\\s([{\"'“‘])";

/** The rules, in the order they are tried. `smart()` says whether smart
 *  quotes, dashes and the ellipsis are on (a setting). */
export function buildInputRules(smart: () => boolean): Plugin {
  const { nodes, marks } = schema;
  const bullet = wrappingInputRule(/^\s*([-+*])\s$/, nodes.bullet_list, (m) => ({ bullet: m[1], tight: true }));
  // `- [ ] ` and `- [x] ` start a task list: a bullet list whose item is a task.
  const taskWrap = wrappingInputRule(/^\s*([-+*])\s\[([ xX]?)\]\s$/, nodes.bullet_list, (m) => ({ bullet: m[1], tight: true }));
  const task = new InputRule(/^\s*([-+*])\s\[([ xX]?)\]\s$/, (state, match, start, end) => {
    const tr = handlerOf(taskWrap)(state, match, start, end, " ");
    if (!tr) return null;
    const $from = tr.selection.$from;
    for (let d = $from.depth; d > 0; d--) {
      if ($from.node(d).type !== nodes.list_item) continue;
      tr.setNodeMarkup($from.before(d), undefined, { checked: match[2].toLowerCase() === "x" });
      break;
    }
    return tr;
  });
  // `[ ] ` at the start of a plain list item (typed after `- ` made the list).
  const taskInItem = new InputRule(/^\[([ xX]?)\]\s$/, (state, match, start, end) => {
    const $start = state.doc.resolve(start);
    const item = $start.node(-1);
    if (!item || item.type !== nodes.list_item || item.attrs.checked !== null || $start.index(-1) !== 0) return null;
    if (start !== $start.start()) return null;
    return state.tr.delete(start, end).setNodeMarkup($start.before(-1), undefined, { checked: match[1].toLowerCase() === "x" });
  });
  const rules: InputRule[] = [
    taskInItem,
    textblockTypeInputRule(/^(#{1,6})\s$/, nodes.heading, (m) => ({ level: m[1].length })),
    wrappingInputRule(/^\s*>\s$/, nodes.blockquote),
    task,
    bullet,
    wrappingInputRule(
      /^(\d+)([.)])\s$/,
      nodes.ordered_list,
      (m) => ({ order: Number(m[1]), delim: m[2], tight: true }),
      (m, node) => node.childCount + node.attrs.order === Number(m[1]),
    ),
    markRule(new RegExp(`${before}(\\*\\*|__)([^*_\\s](?:[^*_]*[^*_\\s])?)\\2$`), marks.strong, (d) => ({ delim: d })),
    markRule(new RegExp(`${before}(\\*)([^*\\s](?:[^*]*[^*\\s])?)\\*$`), marks.em, (d) => ({ delim: d })),
    markRule(new RegExp(`${before}(_)([^_\\s](?:[^_]*[^_\\s])?)_$`), marks.em, (d) => ({ delim: d })),
    markRule(new RegExp(`${before}(~~)([^~\\s](?:[^~]*[^~\\s])?)~~$`), marks.strike, () => null),
    markRule(/(^|[^`])(`)([^`]+)`$/, marks.code, () => null),
    ...footnoteInputRules(),
  ];
  const smartRules = [...smartQuotes, emDash, ellipsis].map(
    (rule) =>
      new InputRule(
        (rule as unknown as { match: RegExp }).match,
        (state, match, start, end, text) => {
          if (!smart()) return null;
          // Dashes alone on a line may become `---`, a rule.
          if (rule === emDash && /^-*$/.test(state.doc.textBetween(state.doc.resolve(start).start(), start))) return null;
          return handlerOf(rule)(state, match, start, end, text);
        },
        { inCodeMark: false },
      ),
  );
  return inputRules({ rules: [...rules, ...smartRules] });
}
