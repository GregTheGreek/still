import { Schema, type MarkSpec, type NodeSpec } from "prosemirror-model";

/**
 * Still's document model (ARCHITECTURE.md §4): prosemirror-markdown's schema,
 * with the attributes that let a file's own spelling survive (list bullets,
 * emphasis delimiters, rule markup), task items, GFM tables, footnotes, and
 * `source_block` for every block-level construct the editor shows as source.
 */

const nodes: Record<string, NodeSpec> = {
  doc: { content: "block+" },

  paragraph: {
    content: "inline*",
    group: "block",
    parseDOM: [{ tag: "p" }],
    toDOM: () => ["p", 0],
  },

  blockquote: {
    content: "block+",
    group: "block",
    parseDOM: [{ tag: "blockquote" }],
    toDOM: () => ["blockquote", 0],
  },

  horizontal_rule: {
    group: "block",
    attrs: { markup: { default: "---" } },
    parseDOM: [{ tag: "hr" }],
    toDOM: () => ["div", { class: "hr" }, ["hr"]],
  },

  heading: {
    attrs: { level: { default: 1 } },
    content: "inline*",
    group: "block",
    defining: true,
    parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({ tag: `h${level}`, attrs: { level } })),
    toDOM: (node) => [`h${node.attrs.level}`, 0],
  },

  code_block: {
    content: "text*",
    group: "block",
    code: true,
    defining: true,
    marks: "",
    attrs: { info: { default: "" } },
    parseDOM: [{ tag: "pre", preserveWhitespace: "full", getAttrs: () => ({ info: "" }) }],
    toDOM: () => ["pre", { class: "code-block" }, ["code", 0]],
  },

  // A GFM table. The first row is the header; each cell remembers its
  // column's alignment. Cells hold one line of inline content.
  table: {
    content: "table_row+",
    group: "block",
    isolating: true,
    parseDOM: [{ tag: "table" }],
    toDOM: () => ["table", ["tbody", 0]],
  },

  table_row: {
    content: "table_cell+",
    parseDOM: [{ tag: "tr" }],
    toDOM: () => ["tr", 0],
  },

  table_cell: {
    content: "(text | image | footnote_ref)*",
    isolating: true,
    attrs: { header: { default: false }, align: { default: null } },
    parseDOM: ["th", "td"].map((tag) => ({
      tag,
      getAttrs: (dom: HTMLElement) => {
        const align = dom.style.textAlign;
        return { header: tag === "th", align: ["left", "center", "right"].includes(align) ? align : null };
      },
    })),
    toDOM: (node) => [node.attrs.header ? "th" : "td", node.attrs.align ? { style: `text-align: ${node.attrs.align}` } : {}, 0],
  },

  // A footnote's text, `[^label]: text`, drawn as a note under a short rule.
  footnote_def: {
    content: "inline*",
    group: "block",
    attrs: { label: {} },
    parseDOM: [{ tag: "div.footnote", getAttrs: (dom) => ({ label: (dom as HTMLElement).dataset.label ?? "1" }) }],
    toDOM: (node) => ["div", { class: "footnote", "data-label": node.attrs.label }, 0],
  },

  // Front matter, HTML blocks, link definitions, footnotes of more than one
  // paragraph and maths blocks: shown as editable source with a faint
  // label, written back as is.
  source_block: {
    content: "text*",
    group: "block",
    code: true,
    defining: true,
    marks: "",
    attrs: { kind: { default: "Source" } },
    parseDOM: [
      {
        tag: "pre.source-block",
        preserveWhitespace: "full",
        getAttrs: (dom) => ({ kind: (dom as HTMLElement).dataset.kind ?? "Source" }),
      },
    ],
    toDOM: (node) => [
      "pre",
      { class: "source-block", "data-kind": node.attrs.kind, "aria-label": `${node.attrs.kind}, as Markdown source`, spellcheck: "false" },
      ["code", 0],
    ],
  },

  ordered_list: {
    content: "list_item+",
    group: "block",
    attrs: { order: { default: 1 }, tight: { default: false }, delim: { default: "." } },
    parseDOM: [
      {
        tag: "ol",
        getAttrs: (dom) => {
          const el = dom as HTMLElement;
          return {
            order: el.hasAttribute("start") ? Number(el.getAttribute("start")) : 1,
            tight: el.hasAttribute("data-tight"),
          };
        },
      },
    ],
    toDOM: (node) => [
      "ol",
      {
        start: node.attrs.order === 1 ? null : node.attrs.order,
        "data-tight": node.attrs.tight ? "true" : null,
      },
      0,
    ],
  },

  bullet_list: {
    content: "list_item+",
    group: "block",
    attrs: { tight: { default: false }, bullet: { default: "-" } },
    parseDOM: [{ tag: "ul", getAttrs: (dom) => ({ tight: (dom as HTMLElement).hasAttribute("data-tight") }) }],
    toDOM: (node) => ["ul", { "data-tight": node.attrs.tight ? "true" : null }, 0],
  },

  list_item: {
    content: "block+",
    defining: true,
    // null: a plain item; true or false: a task, ticked or not.
    attrs: { checked: { default: null } },
    parseDOM: [
      {
        tag: "li",
        getAttrs: (dom) => {
          const checked = (dom as HTMLElement).dataset.checked;
          return { checked: checked === undefined ? null : checked === "true" };
        },
      },
    ],
    toDOM: (node) =>
      node.attrs.checked === null
        ? ["li", 0]
        : ["li", { class: "task-item", "data-checked": String(node.attrs.checked) }, 0],
  },

  text: { group: "inline" },

  image: {
    inline: true,
    attrs: { src: {}, alt: { default: null }, title: { default: null } },
    group: "inline",
    draggable: true,
    parseDOM: [
      {
        tag: "img[src]",
        getAttrs: (dom) => {
          const el = dom as HTMLElement;
          return { src: el.getAttribute("src"), title: el.getAttribute("title"), alt: el.getAttribute("alt") };
        },
      },
    ],
    // The editor's image view resolves `src` against the document's folder.
    toDOM: (node) => ["img", { src: node.attrs.src, alt: node.attrs.alt, title: node.attrs.title }],
  },

  // A footnote reference, `[^label]`, drawn as its label in superscript.
  footnote_ref: {
    inline: true,
    group: "inline",
    atom: true,
    attrs: { label: {} },
    leafText: () => "",
    parseDOM: [{ tag: "sup.footnote-ref", getAttrs: (dom) => ({ label: (dom as HTMLElement).dataset.label ?? "1" }) }],
    toDOM: (node) => ["sup", { class: "footnote-ref", "data-label": node.attrs.label }, node.attrs.label],
  },

  hard_break: {
    inline: true,
    group: "inline",
    selectable: false,
    parseDOM: [{ tag: "br" }],
    toDOM: () => ["br"],
  },
};

const marks: Record<string, MarkSpec> = {
  em: {
    attrs: { delim: { default: "*" } },
    parseDOM: [{ tag: "i" }, { tag: "em" }, { style: "font-style=italic" }],
    toDOM: () => ["em"],
  },

  strong: {
    attrs: { delim: { default: "**" } },
    parseDOM: [{ tag: "b" }, { tag: "strong" }, { style: "font-weight=bold" }],
    toDOM: () => ["strong"],
  },

  strike: {
    parseDOM: [{ tag: "s" }, { tag: "del" }, { style: "text-decoration=line-through" }],
    toDOM: () => ["s"],
  },

  link: {
    attrs: { href: {}, title: { default: null } },
    inclusive: false,
    parseDOM: [
      {
        tag: "a[href]",
        getAttrs: (dom) => {
          const el = dom as HTMLElement;
          return { href: el.getAttribute("href"), title: el.getAttribute("title") };
        },
      },
    ],
    toDOM: (node) => ["a", { href: node.attrs.href, title: node.attrs.title }],
  },

  code: {
    parseDOM: [{ tag: "code" }],
    toDOM: () => ["code"],
  },
};

export const schema = new Schema({ nodes, marks });
