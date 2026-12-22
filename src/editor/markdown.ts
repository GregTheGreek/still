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

/** A table nested in a quote or list, rebuilt from its cells: its exact text
 *  is only kept for top-level blocks (source preservation keeps those). */
function tableText(tokens: Token[], from: number, to: number): string {
  const rows: string[] = [];
  let cells: string[] = [];
  let aligns: string[] = [];
  let inHead = false;
  for (let i = from; i <= to; i++) {
    const t = tokens[i];
    if (t.type === "thead_open") inHead = true;
    else if (t.type === "thead_close") inHead = false;
    else if (t.type === "th_open" || t.type === "td_open") {
      if (inHead) {
        const style = String(t.attrGet("style") ?? "");
        aligns.push(
          style.includes("center") ? ":-:" : style.includes("right") ? "--:" : style.includes("left") ? ":--" : "---",
        );
      }
    } else if (t.type === "inline") cells.push(t.content.replace(/\|/g, "\\|"));
    else if (t.type === "tr_close") {
      rows.push(`| ${cells.join(" | ")} |`);
      if (rows.length === 1) rows.push(`| ${aligns.join(" | ")} |`);
      cells = [];
    }
  }
  aligns = [];
  return rows.join("\n");
}

function sourceBlock(state: StateCore, map: [number, number], kind: string, content: string, level: number) {
  const token = new state.Token("source_block", "pre", 0);
  token.block = true;
  token.info = kind;
  token.map = map;
  token.level = level;
  token.content = content;
  return token;
}

// After block parsing: tables and HTML blocks become source blocks; source
// lines no block claimed (link and footnote definitions) become source
// blocks too; and footnote labels stop resolving as links.
md.core.ruler.after("block", "writer_blocks", (state) => {
  const refs = state.env.references as Record<string, unknown> | undefined;
  if (refs) for (const label of Object.keys(refs)) if (label.startsWith("^")) delete refs[label];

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
      const kind = /^\s{0,3}\[\^/.test(lines[start]) ? "Footnote" : "Link definitions";
      out.push(sourceBlock(state, [start, end], kind, text, 0));
    }
  };
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.level === 0 && t.nesting >= 0 && t.map) {
      fillGap(t.map[0]);
      covered = Math.max(covered, t.map[1]);
    }
    if (t.type === "table_open") {
      let j = i;
      while (tokens[j].type !== "table_close" || tokens[j].level !== t.level) j++;
      const map = t.map as [number, number];
      const text = t.level === 0 ? lines.slice(map[0], map[1]).join("\n") : tableText(tokens, i, j);
      out.push(sourceBlock(state, map, "Table", text.replace(/\n+$/, ""), t.level));
      i = j;
    } else if (t.type === "html_block") {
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
 *  footnote references, inline maths, inline HTML and entities. */
const LITERAL = /\[\^[^\]\s]+\]|\$[^\s$][^$\n]*\$|<\/?[A-Za-z][^<>\n]*>|<!--[\s\S]*?-->|&#?\w+;/g;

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
    const lineStart = i > 0 || index === 0 || parent.child(index - 1).type.name === "hard_break";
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

/** Writer's house style for blocks the writer edited. */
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
