// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src/editor/markdown/source-preserving.ts, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

import type { Node } from "prosemirror-model";
import { parseWithTokens, serializeNode } from "./markdown";

/**
 * Saving writes back, byte for byte, every top-level block the writer didn't
 * change, and serializes only the ones they did (ARCHITECTURE.md §4). Each
 * top-level node the parser built is paired on open with the stretch of the
 * file it came from, keyed by the node object: ProseMirror keeps an untouched
 * node the same object across transactions. Textus pairs blocks with mdast
 * positions; Still uses markdown-it's token line ranges.
 */

interface Stretch {
  /** The block's own text, as the file had it. */
  text: string;
  /** What came between the previous block (or the file's start) and this one. */
  before: string;
  /** Whether it was the file's first block. */
  first: boolean;
}

export interface Source {
  stretches: WeakMap<Node, Stretch>;
  /** What followed the last block: usually one newline, sometimes none. */
  tail: string;
  /** What came before the first block: blank lines at the top of the file. */
  lead: string;
  eol: "\n" | "\r\n";
}

/** Opens `text`: its document, and what saving needs to keep it as it was. */
export function openMarkdown(text: string): { doc: Node; source: Source } {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lf = eol === "\r\n" ? text.replace(/\r\n/g, "\n") : text;
  const { doc, tokens } = parseWithTokens(lf);
  const stretches = new WeakMap<Node, Stretch>();
  const maps = tokens.filter((t) => t.level === 0 && t.nesting >= 0 && t.map).map((t) => t.map as [number, number]);
  const source: Source = { stretches, tail: "\n", lead: "", eol };
  if (maps.length !== doc.childCount) return { doc, source };

  const lineStart = [0];
  for (let i = 0; i < lf.length; i++) if (lf[i] === "\n") lineStart.push(i + 1);
  const offset = (line: number) => (line < lineStart.length ? lineStart[line] : lf.length);
  let prevEnd = 0;
  maps.forEach(([a, b], i) => {
    const start = Math.max(offset(a), prevEnd);
    let body = lf.slice(start, offset(b));
    // Blank lines a block's range ends with belong to the gap after it.
    body = body.replace(/(?:\n[ \t]*)+$/, "").replace(/^\n+/, "");
    const from = lf.indexOf(body, start);
    stretches.set(doc.child(i), { text: body, before: lf.slice(prevEnd, from), first: i === 0 });
    prevEnd = from + body.length;
  });
  source.tail = lf.slice(prevEnd);
  source.lead = doc.childCount ? stretches.get(doc.child(0))!.before : "";
  return { doc, source };
}

/** A block's Markdown: the file's own text when it is untouched. */
export function blockMarkdown(node: Node, source: Source | null): string {
  return source?.stretches.get(node)?.text ?? serializeNode(node);
}

/** The file contents for `doc`: kept text for untouched blocks, house style
 *  for the rest, with the file's own line endings and final newline. */
export function writeMarkdown(doc: Node, source: Source | null): string {
  let out = "";
  doc.forEach((node, _pos, i) => {
    const kept = source?.stretches.get(node);
    if (kept) {
      const before = i === 0 ? source!.lead : kept.first ? "\n\n" : kept.before;
      out += before + kept.text;
      return;
    }
    const text = serializeNode(node);
    // House style lists footnotes one per line.
    const notes = i > 0 && node.type.name === "footnote_def" && doc.child(i - 1).type.name === "footnote_def";
    out += (i === 0 ? (source?.lead ?? "") : notes ? "\n" : "\n\n") + text;
  });
  if (out.trim() === "" && doc.childCount <= 1 && !doc.firstChild?.content.size) return out;
  out += source ? source.tail : "\n";
  return source?.eol === "\r\n" ? out.replace(/\r?\n/g, "\r\n") : out;
}
