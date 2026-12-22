// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { defaultMarkdownParser } from "prosemirror-markdown";
import { notesMeta, notesOf, notesPlugin, type PlacedNote } from "./notes-plugin";
import { findUnique, locateOwnNotes } from "./own-notes";
import { testEditor } from "./test-editor";

function setup() {
  const editor = testEditor("Smokers are three times more likely to cough.\n\nAnother paragraph.\n");
  let heard: PlacedNote[] = [];
  editor.addPlugin(notesPlugin((notes) => (heard = notes)));
  const { view } = editor;
  const range = findUnique(view.state.doc, 0, view.state.doc.content.size, "three times more likely")!;
  view.dispatch(notesMeta(view.state.tr, { type: "add", notes: [{ id: "n1", ...range, quote: "three times more likely", changed: false }] }));
  return { editor, view, note: () => notesOf(view.state).notes[0], heard: () => heard };
}

describe("notes plugin", () => {
  it("keeps a card on its words as text is typed before and after them", () => {
    const { view, note, editor } = setup();
    view.dispatch(view.state.tr.insertText("Young ", 1));
    view.dispatch(view.state.tr.insertText(" often", note().to));
    expect(view.state.doc.textBetween(note().from, note().to)).toBe("three times more likely");
    expect(note().changed).toBe(false);
    editor.type("x");
    expect(note().changed).toBe(false);
  });

  it("marks a card changed when its words are edited, and drops it when they go", () => {
    const { view, note, heard } = setup();
    view.dispatch(view.state.tr.insertText("much ", note().from + "three times ".length));
    expect(note().changed).toBe(true);
    expect(heard()[0].changed).toBe(true);
    view.dispatch(view.state.tr.delete(note().from, note().to));
    expect(notesOf(view.state).notes).toEqual([]);
  });

  it("underlines only the hot card's words", () => {
    const { view } = setup();
    expect(view.dom.querySelector(".review-anchor-hot")).toBeNull();
    view.dispatch(notesMeta(view.state.tr, { type: "hot", id: "n1" }));
    expect(view.dom.querySelector(".review-anchor-hot")?.textContent).toBe("three times more likely");
  });
});

describe("finding cards again", () => {
  const doc = defaultMarkdownParser.parse("Cats sleep a lot. Dogs bark.\n\nThe *dogs* sleep a lot too, it seems.\n");

  it("refuses a quote that is not unique in the range", () => {
    expect(findUnique(doc, 0, doc.content.size, "sleep a lot")).toBeNull();
    expect(findUnique(doc, 0, doc.content.size, "absent")).toBeNull();
  });

  it("picks the occurrence whose surroundings match", () => {
    const [found] = locateOwnNotes(doc, [{ quote: "sleep a lot", before: "The dogs ", after: " too" }]);
    expect(found).not.toBeNull();
    expect(doc.textBetween(found!.from - 5, found!.to + 4)).toBe("dogs sleep a lot too");
    const [first] = locateOwnNotes(doc, [{ quote: "sleep a lot", before: "Cats ", after: ". Dogs" }]);
    expect(doc.textBetween(first!.from - 5, first!.to)).toBe("Cats sleep a lot");
  });
});
