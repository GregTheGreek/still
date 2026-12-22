import { describe, expect, it } from "vitest";
import { EditorState } from "prosemirror-state";
import { serializeNode } from "./markdown";
import { openMarkdown, writeMarkdown } from "./source-preserving";

// The round-trip corpus (ARCHITECTURE.md §17). Most fixtures start from
// Textus's save-roundtrip-snippets.ts (MIT, commit e25b701).
const fixtures = Object.entries(
  import.meta.glob<string>("./fixtures/roundtrip/*.md", { query: "?raw", import: "default", eager: true }),
).map(([path, text]) => [path.split("/").pop()!, text] as const);

describe("Markdown round trip", () => {
  it("has the corpus", () => expect(fixtures.length).toBeGreaterThan(50));

  it.each(fixtures)("%s opens and saves without changing a byte", (_name, text) => {
    const { doc, source } = openMarkdown(text);
    // Through an editor state, as the app holds it.
    const state = EditorState.create({ doc });
    expect(writeMarkdown(state.doc, source)).toBe(text);
  });

  it.each(fixtures)("%s: editing one block changes only that block", (_name, text) => {
    const { doc, source } = openMarkdown(text);
    let target = -1;
    doc.forEach((node, _pos, i) => {
      if (target < 0 && node.type.name === "paragraph" && node.textContent.length > 0) target = i;
    });
    if (target < 0) return;
    let pos = 0;
    for (let i = 0; i < target; i++) pos += doc.child(i).nodeSize;
    const state = EditorState.create({ doc });
    const edited = state.apply(state.tr.insertText("Edited ", pos + 1)).doc;
    const out = writeMarkdown(edited, source);

    // Expected: the file with that block's own text swapped for the new
    // block in house style, every other byte unchanged.
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const original = source.stretches.get(doc.child(target))!.text.replace(/\n/g, eol);
    const replaced = serializeNode(edited.child(target)).replace(/\n/g, eol);
    const at = text.indexOf(original);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(out).toBe(text.slice(0, at) + replaced + text.slice(at + original.length));
  });

  it.each(fixtures)("%s: saving twice in house style gives the same as once", (_name, text) => {
    const once = writeMarkdown(openMarkdown(text).doc, null);
    const twice = writeMarkdown(openMarkdown(once).doc, null);
    expect(twice).toBe(once);
  });

  it("keeps untouched blocks when one block is removed", () => {
    const text = "# A\n\n* star list\n* item\n\nMiddle.\n\n_em_ end\n";
    const { doc, source } = openMarkdown(text);
    const state = EditorState.create({ doc });
    const from = doc.child(0).nodeSize + doc.child(1).nodeSize;
    const out = writeMarkdown(state.apply(state.tr.delete(from, from + doc.child(2).nodeSize)).doc, source);
    expect(out).toBe("# A\n\n* star list\n* item\n\n_em_ end\n");
  });

  it("writes typed text into an empty file in house style", () => {
    const { doc, source } = openMarkdown("");
    expect(writeMarkdown(doc, source)).toBe("");
    const state = EditorState.create({ doc });
    expect(writeMarkdown(state.apply(state.tr.insertText("Hello *world*", 1)).doc, source)).toBe(
      "Hello \\*world\\*\n",
    );
  });

  it.each([
    ["- not a list", "\\- not a list"],
    ["1. not a list", "1\\. not a list"],
    ["# not a heading", "\\# not a heading"],
    ["foo\n# bar\n- baz", "foo\n\\# bar\n\\- baz"],
    ["\tnot code", "&#9;not code"],
  ])("escapes typed text %j that would read as markup", (typed, written) => {
    const { doc, source } = openMarkdown("");
    const state = EditorState.create({ doc });
    const out = writeMarkdown(state.apply(state.tr.insertText(typed, 1)).doc, source);
    expect(out).toBe(written + "\n");
    expect(openMarkdown(out).doc.textContent).toBe(typed.replace(/\n/g, "\n"));
  });
});
