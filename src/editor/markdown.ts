import MarkdownIt, { type StateBlock, type StateCore, type Token } from "markdown-it";
import { MarkdownParser, MarkdownSerializer, MarkdownSerializerState } from "prosemirror-markdown";
import type { Node } from "prosemirror-model";
import { schema } from "./schema";

/**
 * Markdown in and out (ARCHITECTURE.md §4). markdown-it in CommonMark mode,
 * with tables and strikethrough, linkify off and HTML on. Every block-level
 * construct the schema doesn't model becomes a `source_block` holding its
 * exact text; inline ones the schema doesn't model stay literal text.
 */

export const md = MarkdownIt("commonmark", { html: true, linkify: false }).enable([
  "table",
  "strikethrough",
]);

function sourceToken(state: StateBlock, start: number, end: number, kind: string): Token {
  const token = state.push("source_block", "pre", 0);
  token.block = true;
  token.info = kind;
  token.map = [start, end];
  token.content = state.getLines(start, end, state.blkIndent, false);
  return token;
}

// A `---` block on the very first line.
md.block.ruler.before(
  "table",
  "front_matter",
  (state, startLine, endLine, silent) => {
    if (startLine !== 0 || state.level !== 0) return false;
    const line = (n: number) => state.src.slice(state.bMarks[n], state.eMarks[n]);
    if (!/^---[ \t]*$/.test(line(0))) return false;
    for (let n = 1; n < endLine; n++) {
      if (/^(?:---|\.\.\.)[ \t]*$/.test(line(n))) {
        if (silent) return true;
        sourceToken(state, 0, n + 1, "Front matter");
        state.line = n + 1;
        return true;
      }
    }
    return false;
  },
);

// A `$$` maths block, up to the line that ends with `$$`.
md.block.ruler.before(
  "fence",
  "math_block",
  (state, startLine, endLine, silent) => {
    if (state.sCount[startLine] - state.blkIndent >= 4) return false;
    const text = (n: number) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n]);
    const first = text(startLine);
    if (!first.startsWith("$$")) return false;
    let last = startLine;
    if (!(first.length > 4 && first.trimEnd().endsWith("$$"))) {
      last = startLine + 1;
      while (last < endLine && !text(last).trimEnd().endsWith("$$")) {
        if (state.sCount[last] < state.blkIndent) return false;
        last++;
      }
      if (last >= endLine) return false;
    }
    if (silent) return true;
    sourceToken(state, startLine, last + 1, "Maths");
    state.line = last + 1;
    return true;
  },
  { alt: [] },
);

const FOOTNOTE_DEF = /^\[\^([^\]\s]+)\]:[ \t]*/;

// `[^label]: text`, with lines that continue its paragraph. A note of more
// than one paragraph (a blank line, then an indented one) stays source.
md.block.ruler.before("reference", "footnote_def", (state, startLine, endLine, silent) => {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const text = (n: number) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n]);
  const m = FOOTNOTE_DEF.exec(text(startLine));
  if (!m) return false;
  if (silent) return true;
  // Its paragraph ends as any paragraph does, or at the next note.
  const terminators = state.md.block.ruler.getRules("paragraph");
  const parentType = state.parentType;
  state.parentType = "paragraph";
  const lines = [text(startLine).slice(m[0].length)];
  let next = startLine + 1;
  for (; next < endLine && !state.isEmpty(next); next++) {
    if (state.sCount[next] - state.blkIndent < 4 && state.sCount[next] >= 0) {
      if (FOOTNOTE_DEF.test(text(next)) || terminators.some((rule) => rule(state, next, endLine, true))) break;
    }
    lines.push(text(next));
  }
  state.parentType = parentType;
  let after = next;
  while (after < endLine && state.isEmpty(after)) after++;
  if (after > next && after < endLine && state.sCount[after] - state.blkIndent >= 4) {
    let end = after;
    while (end < endLine && (state.isEmpty(end) || state.sCount[end] - state.blkIndent >= 4)) end++;
    while (state.isEmpty(end - 1)) end--;
    sourceToken(state, startLine, end, "Footnote");
    state.line = end;
    return true;
  }
  const open = state.push("footnote_def_open", "div", 1);
  open.meta = { label: m[1] };
  open.map = [startLine, next];
  const inline = state.push("inline", "", 0);
  inline.content = lines.join("\n").trim();
  inline.map = [startLine, next];
  inline.children = [];
  state.push("footnote_def_close", "div", -1);
  state.line = next;
  return true;
});

// `[^label]`: a footnote reference.
md.inline.ruler.before("link", "footnote_ref", (state, silent) => {
  if (state.src.charCodeAt(state.pos) !== 0x5b || state.src.charCodeAt(state.pos + 1) !== 0x5e) return false;
  const m = /^\[\^([^\]\s]+)\]/.exec(state.src.slice(state.pos, state.posMax));
  if (!m) return false;
  if (!silent) state.push("footnote_ref", "sup", 0).meta = { label: m[1] };
  state.pos += m[0].length;
  return true;
});

function sourceBlock(state: StateCore, map: [number, number], kind: string, content: string, level: number) {
  const token = new state.Token("source_block", "pre", 0);
  token.block = true;
  token.info = kind;
  token.map = map;
  token.level = level;
  token.content = content;
  return token;
}

// After block parsing: HTML blocks become source blocks, and so do source
// lines no block claimed (link definitions).
md.core.ruler.after("block", "writer_blocks", (state) => {
  const lines = state.src.split("\n");
  const out: Token[] = [];
  let covered = 0;
  const fillGap = (upTo: number) => {
    let start = covered;
    while (start < upTo && !lines[start].trim()) start++;
    let end = upTo;
    while (end > start && !lines[end - 1].trim()) end--;
    if (end > start) {
      const text = lines.slice(start, end).join("\n");
      out.push(sourceBlock(state, [start, end], "Link definitions", text, 0));
    }
  };
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.level === 0 && t.nesting >= 0 && t.map) {
      fillGap(t.map[0]);
      covered = Math.max(covered, t.map[1]);
    }
    if (t.type === "html_block") {
      out.push(sourceBlock(state, t.map as [number, number], "HTML", t.content.replace(/\n+$/, ""), t.level));
    } else out.push(t);
  }
  fillGap(lines.length);
  state.tokens = out;
});

// A soft line break stays a line break, and inline HTML stays literal text.
md.core.ruler.push("writer_inline_text", (state) => {
  for (const block of state.tokens) {
    for (const t of block.children ?? []) {
      if (t.type === "softbreak") {
        t.type = "text";
        t.content = "\n";
      } else if (t.type === "html_inline") t.type = "text";
    }
  }
});

// After inline parsing: `[ ] ` and `[x] ` at the start of a list item make it
// a task (markdown-it has no task lists).
md.core.ruler.push("writer_tasks", (state) => {
  const tokens = state.tokens;
  for (let i = 0; i + 2 < tokens.length; i++) {
    if (tokens[i].type !== "list_item_open" || tokens[i + 1].type !== "paragraph_open") continue;
    const inline = tokens[i + 2];
    const first = inline.children?.[0];
    const m = first?.type === "text" ? /^\[([ xX])\](?: |$)/.exec(first.content) : null;
    if (!m || !first) continue;
    first.content = first.content.slice(m[0].length);
    tokens[i].meta = { ...tokens[i].meta, checked: m[1] !== " " };
  }
});

function listIsTight(tokens: Token[], i: number) {
  while (++i < tokens.length) if (tokens[i].type !== "list_item_open") return tokens[i].hidden;
  return false;
}

/** The last tokens markdown-it produced, for source preservation. */
let lastTokens: Token[] = [];
const tokenizer = {
  parse(src: string, env: Record<string, unknown>) {
    lastTokens = md.parse(src, env);
    return lastTokens;
  },
};

/** A cell's alignment, from markdown-it's `style="text-align:…"`. */
function cellAlign(tok: Token): string | null {
  return /text-align:(left|center|right)/.exec(String(tok.attrGet("style") ?? ""))?.[1] ?? null;
}

export const parser = new MarkdownParser(schema, tokenizer as unknown as typeof md, {
  blockquote: { block: "blockquote" },
  paragraph: { block: "paragraph" },
  list_item: { block: "list_item", getAttrs: (tok) => ({ checked: tok.meta?.checked ?? null }) },
  bullet_list: {
    block: "bullet_list",
    getAttrs: (tok, tokens, i) => ({ tight: listIsTight(tokens, i), bullet: tok.markup || "-" }),
  },
  ordered_list: {
    block: "ordered_list",
    getAttrs: (tok, tokens, i) => ({
      order: Number(tok.attrGet("start") ?? 1),
      tight: listIsTight(tokens, i),
      delim: tok.markup || ".",
    }),
  },
  heading: { block: "heading", getAttrs: (tok) => ({ level: Number(tok.tag.slice(1)) }) },
  code_block: { block: "code_block", noCloseToken: true },
  fence: { block: "code_block", getAttrs: (tok) => ({ info: tok.info || "" }), noCloseToken: true },
  source_block: { block: "source_block", getAttrs: (tok) => ({ kind: tok.info }), noCloseToken: true },
  table: { block: "table" },
  thead: { ignore: true },
  tbody: { ignore: true },
  tr: { block: "table_row" },
  th: { block: "table_cell", getAttrs: (tok) => ({ header: true, align: cellAlign(tok) }) },
  td: { block: "table_cell", getAttrs: (tok) => ({ align: cellAlign(tok) }) },
  footnote_def: { block: "footnote_def", getAttrs: (tok) => ({ label: tok.meta?.label }) },
  footnote_ref: { node: "footnote_ref", getAttrs: (tok) => ({ label: tok.meta?.label }) },
  hr: { node: "horizontal_rule", getAttrs: (tok) => ({ markup: tok.markup }) },
  image: {
    node: "image",
    getAttrs: (tok) => ({ src: tok.attrGet("src"), title: tok.attrGet("title") || null, alt: tok.content || null }),
  },
  hardbreak: { node: "hard_break" },
  em: { mark: "em", getAttrs: (tok) => ({ delim: tok.markup }) },
  strong: { mark: "strong", getAttrs: (tok) => ({ delim: tok.markup }) },
  s: { mark: "strike" },
  link: { mark: "link", getAttrs: (tok) => ({ href: tok.attrGet("href"), title: tok.attrGet("title") || null }) },
  code_inline: { mark: "code", noCloseToken: true },
});

/** Parses `text`, returning the document and the tokens it came from. */
export function parseWithTokens(text: string): { doc: Node; tokens: Token[] } {
  const doc = parser.parse(text);
  return { doc, tokens: lastTokens };
}

/** Parses Markdown into a document. */
export function parseMarkdown(text: string): Node {
  return parser.parse(text);
}

/** Inline constructs the schema doesn't model, written back unescaped:
 *  inline maths, inline HTML and entities. */
const LITERAL = /\$[^\s$][^$\n]*\$|<\/?[A-Za-z][^<>\n]*>|<!--[\s\S]*?-->|&#?\w+;/g;

/** Whether the link being written is an autolink, whose text isn't escaped. */
let inAutolink = false;

function writeText(state: MarkdownSerializerState, text: string, parent: Node, index: number) {
  if (inAutolink) {
    state.text(text, false);
    return;
  }
  // A heading's closing `#`s would be read as markup.
  if (parent.type.name === "heading" && index === parent.childCount - 1) text = text.replace(/#$/, "\u0000");
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    // A line starting a paragraph's line is read like a block's start: a
    // lazy `# bar` or `- bar` must not turn into a heading or a list, and
    // leading whitespace (from `&#9;`) must not turn into code.
    // A table cell is never a line's start.
    const lineStart =
      parent.type.name !== "table_cell" && (i > 0 || index === 0 || parent.child(index - 1).type.name === "hard_break");
    if (i > 0) state.text("\n", false);
    if (lineStart) {
      const lead = /^[ \t]+/.exec(line)?.[0] ?? "";
      if (lead) state.text(lead.replace(/\t/g, "&#9;").replace(/ /g, "&#32;"), false);
      line = line.slice(lead.length);
    }
    writeLine(state, line, lineStart && (i > 0 || parent.type.name !== "heading"));
  });
}

function writeLine(state: MarkdownSerializerState, text: string, startOfLine: boolean) {
  let at = 0;
  const plain = (part: string) => {
    if (!part) return;
    const escaped = state.esc(part, startOfLine && at === 0).replace("\u0000", "\\#");
    state.text(escaped, false);
  };
  for (const m of text.matchAll(LITERAL)) {
    plain(text.slice(at, m.index));
    state.text(m[0], false);
    at = m.index + m[0].length;
  }
  plain(text.slice(at));
}

function fenceFor(text: string) {
  const runs = text.match(/`{3,}/g);
  const longest = runs ? Math.max(...runs.map((r) => r.length)) : 2;
  return "`".repeat(longest + 1);
}

/** Still's house style for blocks the writer edited. */
export const serializer = new MarkdownSerializer(
  {
    blockquote(state, node) {
      state.wrapBlock("> ", null, node, () => state.renderContent(node));
    },
    code_block(state, node) {
      const fence = fenceFor(node.textContent);
      state.write(fence + (node.attrs.info || "") + "\n");
      state.text(node.textContent, false);
      state.ensureNewLine();
      state.write(fence);
      state.closeBlock(node);
    },
    source_block(state, node) {
      state.text(node.textContent, false);
      state.closeBlock(node);
    },
    table(state, node) {
      tableLines(node).forEach((line, i) => {
        if (i) state.ensureNewLine();
        state.write(line);
      });
      state.closeBlock(node);
    },
    footnote_def(state, node) {
      state.wrapBlock("    ", `[^${node.attrs.label}]: `, node, () => state.renderInline(node));
    },
    footnote_ref(state, node) {
      state.write(`[^${node.attrs.label}]`);
    },
    heading(state, node) {
      state.write("#".repeat(node.attrs.level) + " ");
      state.renderInline(node, false);
      state.closeBlock(node);
    },
    horizontal_rule(state, node) {
      state.write(node.attrs.markup || "---");
      state.closeBlock(node);
    },
    bullet_list(state, node) {
      state.renderList(node, "  ", () => (node.attrs.bullet || "-") + " ");
    },
    ordered_list(state, node) {
      const start: number = node.attrs.order ?? 1;
      const width = String(start + node.childCount - 1).length;
      state.renderList(node, " ".repeat(width + 2), (i) => {
        const n = String(start + i);
        return " ".repeat(width - n.length) + n + (node.attrs.delim || ".") + " ";
      });
    },
    list_item(state, node) {
      if (node.attrs.checked !== null) state.write(node.attrs.checked ? "[x] " : "[ ] ");
      state.renderContent(node);
    },
    paragraph(state, node) {
      state.renderInline(node);
      state.closeBlock(node);
    },
    image(state, node) {
      state.write(
        "![" +
          state.esc(node.attrs.alt || "") +
          "](" +
          node.attrs.src.replace(/[()]/g, "\\$&") +
          (node.attrs.title ? ' "' + node.attrs.title.replace(/"/g, '\\"') + '"' : "") +
          ")",
      );
    },
    hard_break(state, node, parent, index) {
      for (let i = index + 1; i < parent.childCount; i++)
        if (parent.child(i).type !== node.type) {
          state.write("\\\n");
          return;
        }
    },
    text(state, node, parent, index) {
      writeText(state, node.text ?? "", parent, index);
    },
  },
  {
    em: {
      open: (_s, mark) => mark.attrs.delim,
      close: (_s, mark) => mark.attrs.delim,
      mixable: true,
      expelEnclosingWhitespace: true,
    },
    strong: {
      open: (_s, mark) => mark.attrs.delim,
      close: (_s, mark) => mark.attrs.delim,
      mixable: true,
      expelEnclosingWhitespace: true,
    },
    strike: { open: "~~", close: "~~", mixable: true, expelEnclosingWhitespace: true },
    link: {
      open(_state, mark, parent, index) {
        inAutolink = isPlainURL(mark.attrs as { href: string; title: string | null }, parent, index);
        return inAutolink ? "<" : "[";
      },
      close(_state, mark) {
        const auto = inAutolink;
        inAutolink = false;
        return auto
          ? ">"
          : "](" +
              mark.attrs.href.replace(/[()"]/g, "\\$&") +
              (mark.attrs.title ? ` "${mark.attrs.title.replace(/"/g, '\\"')}"` : "") +
              ")";
      },
      mixable: true,
    },
    code: {
      open: (_s, _m, parent, index) => backticksFor(parent.child(index), -1),
      close: (_s, _m, parent, index) => backticksFor(parent.child(index - 1), 1),
      escape: false,
    },
  },
);

/** A serializer state of its own renders each cell (its constructor and
 *  output are public at run time, though not in the typings). */
const CellState = MarkdownSerializerState as unknown as new (
  nodes: MarkdownSerializer["nodes"],
  marks: MarkdownSerializer["marks"],
  options: object,
) => MarkdownSerializerState & { out: string };

/** A table's lines: cells padded to their column's width, `|` escaped,
 *  and the delimiter row after the header giving each column's alignment. */
function tableLines(table: Node): string[] {
  const rows: string[][] = [];
  table.forEach((row) => {
    const cells: string[] = [];
    row.forEach((cell) => {
      const state = new CellState(serializer.nodes, serializer.marks, {});
      state.renderInline(cell);
      cells.push(state.out.replace(/\n/g, " ").replace(/\|/g, "\\|").trim());
    });
    rows.push(cells);
  });
  const header = table.firstChild!;
  const columns = Math.max(...rows.map((r) => r.length));
  const aligns = Array.from({ length: columns }, (_, i) => (i < header.childCount ? header.child(i).attrs.align : null));
  const length = (s: string) => [...s].length;
  const widths = aligns.map((_, i) => Math.max(3, ...rows.map((r) => length(r[i] ?? ""))));
  const pad = (s: string, i: number) => {
    const space = widths[i] - length(s);
    const before = aligns[i] === "right" ? space : aligns[i] === "center" ? Math.floor(space / 2) : 0;
    return " ".repeat(before) + s + " ".repeat(space - before);
  };
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const rule = aligns.map((a, i) => {
    const dashes = "-".repeat(widths[i] - (a === "center" ? 2 : a ? 1 : 0));
    return a === "center" ? `:${dashes}:` : a === "left" ? `:${dashes}` : a === "right" ? `${dashes}:` : dashes;
  });
  const lines = rows.map((r) => line(aligns.map((_, i) => pad(r[i] ?? "", i))));
  lines.splice(1, 0, line(rule));
  return lines;
}

function isPlainURL(attrs: { href: string; title: string | null }, parent: Node, index: number) {
  if (attrs.title || !/^\w+:/.test(attrs.href)) return false;
  const content = parent.child(index);
  if (!content.isText || content.text !== attrs.href) return false;
  const link = content.marks[content.marks.length - 1];
  if (!link || link.type.name !== "link") return false;
  return index === parent.childCount - 1 || !link.isInSet(parent.child(index + 1).marks);
}

function backticksFor(node: Node, side: number) {
  let len = 0;
  if (node.isText) for (const m of node.text!.matchAll(/`+/g)) len = Math.max(len, m[0].length);
  let result = len > 0 && side > 0 ? " `" : "`";
  result += "`".repeat(len);
  if (len > 0 && side < 0) result += " ";
  return result;
}

/** One top-level node in house style, without trailing newlines. */
export function serializeNode(node: Node): string {
  return serializer.serialize(schema.topNodeType.create(null, node)).replace(/\n+$/, "");
}
