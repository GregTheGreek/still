// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { undo } from "prosemirror-history";
import { createProposals, type PendingProposal } from "./proposals-plugin";
import { testEditor } from "./test-editor";

const PARA = "The plan was very good. Everyone agreed. It failed anyway.";

function setup() {
  const editor = testEditor(`# Notes\n\n${PARA}\n\nLast block.\n`);
  let shown: PendingProposal[] = [];
  const proposals = createProposals(editor, (p) => (shown = p));
  editor.addPlugin(proposals.plugin);
  const block = editor.blocks()[1];
  const ok = proposals.show(
    {
      id: "p1",
      note: "Tightened",
      edits: [{ blockId: block.id, before: block.markdown, after: "The plan was good. Everyone agreed. It still failed." }],
    },
    7,
  );
  const text = () => editor.view.state.doc.textBetween(0, editor.view.state.doc.content.size, "\n");
  return { editor, proposals, ok, shown: () => shown, text };
}

describe("proposals", () => {
  it("draws the change without touching the document", () => {
    const { ok, shown, text, editor } = setup();
    expect(ok).toBe(true);
    expect(text()).toBe(`Notes\n${PARA}\nLast block.`);
    expect(shown()[0].edits[0].changes.map((c) => c.before.trim())).toEqual(["The plan was very good.", "It failed anyway."]);
    const struck = [...editor.view.dom.querySelectorAll(".proposal-del")].map((e) => e.textContent);
    expect(struck).toEqual(["The plan was very good.", "It failed anyway."]);
    expect(editor.view.dom.querySelectorAll(".proposal-ins")).toHaveLength(2);
  });

  it("accepts only the sentences taken, in one undo step that brings the proposal back", () => {
    const { proposals, text, editor, shown } = setup();
    proposals.decide("p1", 1, false);
    const logged = proposals.accept("p1");
    expect(logged.map((c) => c.take)).toEqual([true, false]);
    expect(text()).toBe("Notes\nThe plan was good. Everyone agreed. It failed anyway.\nLast block.");
    expect(shown()).toEqual([]);
    undo(editor.view.state, editor.view.dispatch);
    expect(text()).toBe(`Notes\n${PARA}\nLast block.`);
    expect(shown().map((p) => p.id)).toEqual(["p1"]);
  });

  it("drops a proposal when the writer edits its text, and keeps it for edits elsewhere", () => {
    const { editor, shown } = setup();
    const last = editor.blocks()[2];
    editor.view.dispatch(editor.view.state.tr.insertText("!", last.to - 1));
    expect(shown()).toHaveLength(1);
    editor.view.dispatch(editor.view.state.tr.insertText("x", editor.blocks()[1].from + 3));
    expect(shown()).toEqual([]);
  });

  it("refuses a proposal for text that changed while it was prepared", () => {
    const editor = testEditor(`${PARA}\n`);
    const proposals = createProposals(editor, () => {});
    editor.addPlugin(proposals.plugin);
    const block = editor.blocks()[0];
    expect(proposals.show({ id: "p", note: null, edits: [{ blockId: block.id, before: "Older text.", after: "New." }] }, 1)).toBe(false);
  });

  it("rejects without changing anything", () => {
    const { proposals, text, shown } = setup();
    expect(proposals.reject("p1").every((c) => c.take === false)).toBe(true);
    expect(text()).toBe(`Notes\n${PARA}\nLast block.`);
    expect(shown()).toEqual([]);
  });
});
