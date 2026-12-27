// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { TextSelection } from "prosemirror-state";
import { createEditor, type Editor } from "./editor";
import { readingEase, readingEaseLabel } from "./stats";

const mac = /Mac/.test(navigator.platform);
let editor: Editor;
afterEach(() => editor?.destroy());

function open(markdown: string, caret?: number, smart = true) {
  const place = document.createElement("div");
  document.body.append(place);
  editor = createEditor(place, { smartPunctuation: () => smart });
  editor.setText(markdown && !markdown.endsWith("\n") ? markdown + "\n" : markdown, caret ?? 0);
  if (caret === undefined) end();
  return editor;
}

/** Puts the caret at the end of the document. */
function end() {
  const { view } = editor;
  view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
}

/** Types `text` one character at a time, as the browser would. */
function type(text: string) {
  const { view } = editor;
  for (const ch of text) {
    const { from, to } = view.state.selection;
    if (!view.someProp("handleTextInput", (f) => f(view, from, to, ch, () => view.state.tr.insertText(ch, from, to))))
      view.dispatch(view.state.tr.insertText(ch, from, to));
  }
}

/** Presses a key; `mod` is ⌘ on macOS and Ctrl elsewhere, as the keymap reads it. */
function press(key: string, mods: { mod?: boolean; shift?: boolean; alt?: boolean } = {}) {
  const { view } = editor;
  const event = new KeyboardEvent("keydown", {
    key,
    shiftKey: !!mods.shift,
    altKey: !!mods.alt,
    metaKey: !!mods.mod && mac,
    ctrlKey: !!mods.mod && !mac,
    bubbles: true,
    cancelable: true,
  });
  const handled = view.someProp("handleKeyDown", (f) => f(view, event));
  if (!handled && key === "Enter") view.dispatch(view.state.tr.split(view.state.selection.from));
  if (!handled && key === "Backspace") {
    const { from, to } = view.state.selection;
    view.dispatch(view.state.tr.delete(from === to ? from - 1 : from, to));
  }
}

const md = () => editor.markdown();

describe("input rules", () => {
  it.each([
    ["# ", "# Title\n"],
    ["### ", "### Title\n"],
    ["> ", "> Title\n"],
    ["- ", "- Title\n"],
    ["* ", "* Title\n"],
    ["+ ", "+ Title\n"],
    ["1. ", "1. Title\n"],
    ["3) ", "3) Title\n"],
    ["- [ ] ", "- [ ] Title\n"],
    ["- [x] ", "- [x] Title\n"],
  ])("%j at the start of a line makes structure", (markup, expected) => {
    open("");
    type(markup + "Title");
    expect(md()).toBe(expected);
  });

  it.each([
    ["**bold**", "strong", "**bold**"],
    ["__bold__", "strong", "__bold__"],
    ["*em*", "em", "*em*"],
    ["_em_", "em", "_em_"],
    ["~~gone~~", "strike", "~~gone~~"],
    ["`code`", "code", "`code`"],
  ])("%j becomes a %s mark and saves as typed", (typed, mark, saved) => {
    open("");
    type("Some " + typed);
    const para = editor.view.state.doc.firstChild!;
    expect(para.lastChild!.marks.map((m) => m.type.name)).toEqual([mark]);
    expect(para.lastChild!.text).toBe(typed.replace(/[*_~`]/g, ""));
    expect(md()).toBe(`Some ${saved}\n`);
  });

  it("leaves a lone asterisk and snake_case alone", () => {
    open("");
    type("2 * 3 and snake_case_name");
    expect(editor.view.state.doc.firstChild!.firstChild!.marks).toEqual([]);
  });

  it("Backspace right after a rule gives back the typed characters", () => {
    open("");
    type("## ");
    expect(editor.view.state.doc.firstChild!.type.name).toBe("heading");
    press("Backspace");
    expect(editor.view.state.doc.firstChild!.type.name).toBe("paragraph");
    expect(editor.view.state.doc.textContent).toBe("## ");
  });

  it("smart punctuation follows its setting", () => {
    open("");
    type('"Hi" -- it\'s');
    expect(editor.view.state.doc.textContent).toBe("“Hi” — it’s");
    open("", undefined, false);
    type('"Hi" -- it\'s');
    expect(editor.view.state.doc.textContent).toBe('"Hi" -- it\'s');
  });

  it("```lang then Enter makes a code block; --- then Enter a rule", () => {
    open("");
    type("```js");
    press("Enter");
    type("let a = 1;");
    expect(md()).toBe("```js\nlet a = 1;\n```\n");
    open("Above");
    press("Enter");
    type("---");
    press("Enter");
    type("Below");
    expect(md()).toBe("Above\n\n---\n\nBelow\n");
  });
});

describe("keys", () => {
  it.each([
    ["b", {}, "**word**"],
    ["i", {}, "*word*"],
    ["x", { shift: true }, "~~word~~"],
    ["e", {}, "`word`"],
  ])("Mod-%s marks the selection", (key, mods, expected) => {
    open("A word here", 0);
    const { view } = editor;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3, 7)));
    press(key, { mod: true, ...mods });
    expect(md()).toBe(`A ${expected} here\n`);
  });

  it("Mod-1 to Mod-6 set the heading level and Mod-0 goes back", () => {
    open("Title");
    press("2", { mod: true });
    expect(md()).toBe("## Title\n");
    press("6", { mod: true });
    expect(md()).toBe("###### Title\n");
    press("0", { mod: true });
    expect(md()).toBe("Title\n");
  });

  it("Shift-Mod-8, 7 and 9 make bullet, numbered and task lists; Shift-Mod-. a quote", () => {
    open("Item");
    press("8", { mod: true, shift: true });
    expect(md()).toBe("- Item\n");
    open("Item");
    press("7", { mod: true, shift: true });
    expect(md()).toBe("1. Item\n");
    open("Item");
    press("9", { mod: true, shift: true });
    expect(md()).toBe("- [ ] Item\n");
    open("Item");
    press(".", { mod: true, shift: true });
    expect(md()).toBe("> Item\n");
  });

  it("Enter continues a list and a task list, and leaves it on an empty item", () => {
    open("- one");
    press("Enter");
    type("two");
    expect(md()).toBe("- one\n- two\n");
    press("Enter");
    press("Enter");
    type("after");
    expect(md()).toBe("- one\n- two\n\nafter\n");
    open("- [x] done");
    press("Enter");
    type("next");
    expect(md()).toBe("- [x] done\n- [ ] next\n");
  });

  it("Tab and Shift-Tab indent and outdent a list item", () => {
    open("- one\n- two");
    press("Tab");
    expect(md()).toBe("- one\n  - two\n");
    press("Tab", { shift: true });
    expect(md()).toBe("- one\n- two\n");
  });

  it("Tab outside a list types a tab and keeps focus in the page", () => {
    open("one two", 4);
    press("Tab");
    expect(md()).toBe("one\t two\n");
    press("Tab", { shift: true });
    expect(md()).toBe("one\t two\n");
  });

  it("Mod-z undoes and Shift-Mod-z redoes", () => {
    open("Text");
    type(" more");
    press("z", { mod: true });
    expect(md()).toBe("Text\n");
    press("z", { mod: true, shift: true });
    expect(md()).toBe("Text more\n");
  });
});

describe("task items", () => {
  it("ticking the checkbox toggles the task, as one undo step", () => {
    open("- [ ] open\n- [x] done\n");
    const boxes = editor.view.dom.querySelectorAll<HTMLInputElement>("input.task-box");
    expect([...boxes].map((b) => b.checked)).toEqual([false, true]);
    boxes[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(md()).toBe("- [x] open\n- [x] done\n");
    press("z", { mod: true });
    expect(md()).toBe("- [ ] open\n- [x] done\n");
  });
});

describe("EditorHandle", () => {
  it("replaceBlocks swaps blocks in one undo step", () => {
    open("# Title\n\nFirst.\n\nSecond.\n");
    const [, first] = editor.blocks();
    editor.replaceBlocks(first.from, first.to, "Replaced *here*.\n\nAnd added.");
    expect(md()).toBe("# Title\n\nReplaced *here*.\n\nAnd added.\n\nSecond.\n");
    press("z", { mod: true });
    expect(md()).toBe("# Title\n\nFirst.\n\nSecond.\n");
  });

  it("blocks carry ids, kinds, Markdown and ranges", () => {
    open("# Notes\n\nThe cat sat. It was warm.\n\nThe cat sat. It was warm.\n");
    const blocks = editor.blocks();
    expect(blocks.map((b) => [b.id, b.kind, b.markdown])).toEqual([
      ["ra51", "heading", "# Notes"],
      ["37em", "paragraph", "The cat sat. It was warm."],
      ["37em-2", "paragraph", "The cat sat. It was warm."],
    ]);
    const doc = editor.view.state.doc;
    expect(doc.slice(blocks[1].from, blocks[1].to).content.firstChild).toBe(doc.child(1));
  });

  it("onIdle fires once after the document settles", async () => {
    open("Text");
    let calls = 0;
    editor.onIdle(20, () => calls++);
    type("abc");
    expect(calls).toBe(0);
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toBe(1);
  });
});

describe("writing modes", () => {
  it("focus mode lights the caret's sentence, or its paragraph", () => {
    open("First one. Second one here! Third.\n\nNext paragraph.", 15);
    editor.setModes({ focus: true, focusUnit: "sentence" });
    const lit = () => [...editor.view.dom.querySelectorAll(".focus-current")].map((el) => el.textContent);
    expect(editor.view.dom.getAttribute("data-focus")).toBe("sentence");
    expect(lit()).toEqual(["Second one here!"]);
    editor.setModes({ focusUnit: "paragraph" });
    expect(lit()).toEqual(["First one. Second one here! Third."]);
    editor.setModes({ focus: false });
    expect(lit()).toEqual([]);
    expect(editor.view.dom.hasAttribute("data-focus")).toBe(false);
  });

  it("focus mode lights a new sentence from its first letter, before macOS capitalises it", () => {
    open("");
    editor.setModes({ focus: true, focusUnit: "sentence" });
    const lit = () => [...editor.view.dom.querySelectorAll(".focus-current")].map((el) => el.textContent);
    type("The first one ends here. ");
    expect(lit()).toEqual(["The first one ends here."]);
    type("n");
    expect(lit()).toEqual(["n"]);
    type("ext one? “Quoted.” s");
    expect(lit()).toEqual(["s"]);
    type("ee e.g. this, i.e. that");
    expect(lit()).toEqual(["see e.g. this, i.e. that"]);
  });

  it("heading markers show each heading's level", () => {
    open("# One\n\nText\n\n### Three\n");
    const marks = [...editor.view.dom.querySelectorAll(".heading-marker")].map((el) => el.textContent);
    expect(marks).toEqual(["#", "###"]);
    expect(editor.markdown()).toBe("# One\n\nText\n\n### Three\n");
  });

  it("Format menu commands run by name", () => {
    open("Title", 1);
    expect(editor.format("heading-3")).toBe(true);
    expect(editor.markdown()).toBe("### Title\n");
    expect(editor.format("no-such-thing")).toBe(false);
  });

  it("onChange says whether a key made the change", () => {
    const changes: boolean[] = [];
    const place = document.createElement("div");
    document.body.append(place);
    editor = createEditor(place, { onChange: (_, typed) => changes.push(typed) });
    editor.setText("Title\n", 1);
    editor.format("heading-2");
    const key = { key: "0", metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true };
    editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", key));
    expect(changes).toEqual([false, true]);
    expect(editor.markdown()).toBe("Title\n");
  });

  it("a list command changes another kind of list, and lifts items out of its own kind", () => {
    open("- a\n- b", 3);
    editor.format("ordered-list");
    expect(md()).toBe("1. a\n2. b\n");
    editor.format("task-list");
    expect(md()).toBe("- [ ] a\n- [ ] b\n");
    editor.format("bullet-list");
    expect(md()).toBe("- a\n- b\n");
    editor.format("bullet-list");
    expect(md()).toBe("a\n\n- b\n");
  });

  it("the quote command wraps a paragraph and lifts it back out", () => {
    open("One\n\nTwo", 1);
    editor.format("quote");
    expect(md()).toBe("> One\n\nTwo\n");
    editor.format("quote");
    expect(md()).toBe("One\n\nTwo\n");
  });

  it("formatState names the selection's formats and the commands that apply", () => {
    open("> - [ ] some **bold** [link](https://x.y)");
    const at = (text: string) => {
      const { view } = editor;
      let pos = 0;
      view.state.doc.descendants((node, p) => {
        const i = node.isText ? node.text!.indexOf(text) : -1;
        if (i >= 0 && !pos) pos = p + i + 1;
      });
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
      return editor.formatState();
    };
    const bold = at("bold");
    expect([...bold.active].sort()).toEqual(["bold", "paragraph", "quote", "task-list"]);
    expect(bold.available.has("link")).toBe(false);
    const link = at("link");
    expect(link.active.has("link")).toBe(true);
    expect(link.active.has("bold")).toBe(false);
    expect(link.available.has("link")).toBe(true);
    open("## Title", 3);
    expect([...editor.formatState().active]).toEqual(["heading-2"]);
  });
});

describe("Start writing placeholder", () => {
  const shown = () => editor.view.dom.querySelector(".writer-placeholder");

  it("types itself out on a loaded empty page, is never saved, and goes when the writer types", () => {
    vi.useFakeTimers();
    try {
      const place = document.createElement("div");
      document.body.append(place);
      editor = createEditor(place);
      // Still loading: an empty editor shows nothing yet.
      expect(shown()).toBeNull();
      editor.setText("", 0);
      expect(shown()?.textContent).toBe("");
      vi.advanceTimersByTime(10_000);
      expect(shown()?.textContent).toBe("Start writing…");
      expect(editor.view.dom.getAttribute("aria-placeholder")).toBe("Start writing…");
      expect(md()).toBe("");
      type("H");
      expect(shown()).toBeNull();
      expect(md()).toBe("H\n");
      // Emptied again, it rests without typing.
      press("Backspace");
      expect(shown()?.textContent).toBe("Start writing…");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not show on a page with text", () => {
    open("Hello");
    expect(shown()).toBeNull();
  });
});

describe("stats", () => {
  it("counts the document's words, not its Markdown", () => {
    open("# A title\n\nSome **bold** text, [a link](https://example.com/x).\n\n- one\n- two");
    expect(editor.stats()).toMatchObject({ words: 9, selection: false });
  });

  it("counts the selection when there is one", () => {
    open("One two three four.", 0);
    const { view } = editor;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5, 14)));
    expect(editor.stats()).toMatchObject({ words: 2, characters: 8, selection: true });
  });

  it("counts Chinese characters as words", async () => {
    const { countText } = await import("./stats");
    expect(countText("雨下了 and rain").words).toBe(5);
  });
});

describe("links and images", () => {
  const popover = () => editor.view.dom.parentElement!.querySelector<HTMLElement>(".link-popover")!;

  it("shows the URL under a link while the caret is in it, and opens it", () => {
    const opened: string[] = [];
    const place = document.createElement("div");
    document.body.append(place);
    editor = createEditor(place, { openLink: (h) => opened.push(h) });
    editor.setText("Read [the docs](https://example.com/docs) now.\n", 9);
    expect(popover().hidden).toBe(false);
    expect(popover().querySelector(".link-popover-url")!.textContent).toBe("https://example.com/docs");
    popover().querySelector<HTMLButtonElement>('button[data-action="open"]')!.click();
    expect(opened).toEqual(["https://example.com/docs"]);
    const { view } = editor;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)));
    expect(popover().hidden).toBe(true);
  });

  it("Mod-k makes the selection a link, and an empty address removes it", () => {
    open("Read the docs now.", 0);
    const { view } = editor;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 6, 14)));
    press("k", { mod: true });
    const input = popover().querySelector("input")!;
    expect(popover().classList.contains("editing")).toBe(true);
    input.value = "https://example.com";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(md()).toBe("Read [the docs](https://example.com) now.\n");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 8)));
    press("k", { mod: true });
    input.value = "";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(md()).toBe("Read the docs now.\n");
  });

  it("shows images through the resolver and keeps src as written", () => {
    const place = document.createElement("div");
    document.body.append(place);
    editor = createEditor(place, { resolveImage: (src) => `asset://doc-folder/${src}` });
    editor.setText("![A cat](images/my%20cat.png) and ![remote](https://example.com/a.png)\n", 0);
    const srcs = [...editor.view.dom.querySelectorAll("img:not(.ProseMirror-separator)")].map((img) => img.getAttribute("src"));
    expect(srcs).toEqual(["asset://doc-folder/images/my cat.png", "https://example.com/a.png"]);
    editor.insertImage("images/new one.png", "New");
    expect(md()).toBe("![New](images/new%20one.png)![A cat](images/my%20cat.png) and ![remote](https://example.com/a.png)\n");
  });
});

describe("Style check", () => {
  // A stand-in for Rust's check_style: flags "basically", and records what it was sent.
  const sent: string[] = [];
  const check = async (text: string) => {
    sent.push(text);
    const at = [...text].join("").indexOf("basically");
    return at < 0 ? [] : [{ label: "Filler", start: [...text.slice(0, at)].length, end: [...text.slice(0, at)].length + 9, suggestion: null, message: "Filler." }];
  };
  const flags = () => [...editor.view.dom.querySelectorAll(".style-flag")].map((el) => el.textContent);
  const settle = () => vi.advanceTimersByTimeAsync(1100);

  afterEach(() => vi.useRealTimers());

  it("underlines every paragraph when turned on, and nothing when off", async () => {
    vi.useFakeTimers();
    sent.length = 0;
    const place = document.createElement("div");
    document.body.append(place);
    editor = createEditor(place, { checkStyle: check });
    editor.setText("It is basically done.\n\n🎉 Café, `basically` basically.\n", 0);
    expect(flags()).toEqual([]);
    editor.setModes({ styleCheck: true });
    await settle();
    // Offsets count scalars, so the emoji and é don't shift the underline;
    // inline code is hidden from the rules.
    expect(flags()).toEqual(["basically", "basically"]);
    expect(sent[1]).toBe("🎉 Café, ￼￼￼￼￼￼￼￼￼ basically.");
    expect(editor.view.dom.querySelector(".style-flag")!.getAttribute("title")).toBe("Filler. Filler.");
    editor.setModes({ styleCheck: false });
    expect(flags()).toEqual([]);
    expect(editor.markdown()).toBe("It is basically done.\n\n🎉 Café, `basically` basically.\n");
  });

  it("drops an edited paragraph's underlines and checks it again once typing pauses", async () => {
    vi.useFakeTimers();
    const place = document.createElement("div");
    document.body.append(place);
    editor = createEditor(place, { checkStyle: check });
    editor.setText("First is basically fine.\n\nSecond basically too.\n", 0);
    editor.setModes({ styleCheck: true });
    await settle();
    expect(flags()).toEqual(["basically", "basically"]);
    sent.length = 0;
    editor.view.dispatch(editor.view.state.tr.insertText("Now ", 1));
    expect(flags()).toEqual(["basically"]);
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual([]);
    await settle();
    expect(sent).toEqual(["Now First is basically fine."]);
    expect(flags()).toEqual(["basically", "basically"]);
  });
});

describe("Syntax Highlight", () => {
  // A stand-in for Rust's syntax_highlight: "-ly" words are adverbs, and a
  // word said twice is repeated.
  const sent: string[] = [];
  const highlight = async (text: string) => {
    sent.push(text);
    const words = [...text.matchAll(/[a-z]+/gi)];
    return words.map((m) => {
      const start = [...text.slice(0, m.index)].length;
      return {
        start,
        end: start + m[0].length,
        part: m[0].endsWith("ly") ? ("adverb" as const) : null,
        repeated: words.filter((w) => w[0] === m[0]).length > 1,
      };
    }).filter((w) => w.part || w.repeated);
  };
  const marked = (cls: string) => [...editor.view.dom.querySelectorAll(`.${cls}`)].map((el) => el.textContent);
  const settle = () => vi.advanceTimersByTimeAsync(1100);

  afterEach(() => vi.useRealTimers());

  it("tags every paragraph when turned on, shows only the chosen parts, and clears when off", async () => {
    vi.useFakeTimers();
    const place = document.createElement("div");
    document.body.append(place);
    editor = createEditor(place, { highlightSyntax: highlight });
    editor.setText("She ran quickly and ran.\n\n🎉 Café `slowly` softly.\n", 0);
    await settle();
    expect(marked("syntax-adverb")).toEqual([]);
    editor.setModes({ syntax: true, syntaxParts: ["adverbs"] });
    await settle();
    // Scalar offsets: the emoji and é don't shift the color; code is hidden.
    expect(marked("syntax-adverb")).toEqual(["quickly", "softly"]);
    expect(marked("syntax-repeat")).toEqual(["ran", "ran"]);
    expect(editor.view.dom.getAttribute("data-syntax")).toBe("adverbs");
    editor.setModes({ syntaxParts: ["adverbs", "repetition"] });
    expect(editor.view.dom.getAttribute("data-syntax")).toBe("adverbs repetition");
    editor.setModes({ syntax: false });
    expect(marked("syntax-adverb")).toEqual([]);
    expect(editor.view.dom.hasAttribute("data-syntax")).toBe(false);
    expect(editor.markdown()).toBe("She ran quickly and ran.\n\n🎉 Café `slowly` softly.\n");
  });

  it("an edit uncolors only the word it touches until typing pauses", async () => {
    vi.useFakeTimers();
    const place = document.createElement("div");
    document.body.append(place);
    editor = createEditor(place, { highlightSyntax: highlight });
    editor.setText("Gladly and badly.\n", 0);
    editor.setModes({ syntax: true });
    await settle();
    expect(marked("syntax-adverb")).toEqual(["Gladly", "badly"]);
    sent.length = 0;
    // Typing inside "Gladly", then a word after "badly".
    editor.view.dispatch(editor.view.state.tr.insertText("x", 3));
    editor.view.dispatch(editor.view.state.tr.insertText(" madly", 18));
    expect(marked("syntax-adverb")).toEqual(["badly"]);
    await settle();
    expect(sent).toEqual(["Glxadly and badly madly."]);
    expect(marked("syntax-adverb")).toEqual(["Glxadly", "badly", "madly"]);
  });

  it("puts the Flesch Reading Ease in the stats while on, refreshed once typing pauses", async () => {
    vi.useFakeTimers();
    editor = createEditor(document.createElement("div"));
    editor.setText("# Practice\n\nReading is easy. Writing clearly takes practice and real patience.\n", 0);
    expect(editor.stats().readability).toBeUndefined();
    editor.setModes({ syntax: true });
    // Each line is a sentence: 11 words, 18 syllables, 3 sentences:
    // 206.835 − 1.015 × 11/3 − 84.6 × 18/11 = 64.7.
    expect(editor.stats().readability).toBe(65);
    editor.view.dispatch(editor.view.state.tr.insertText(" Incomprehensible terminology obfuscates.", 77));
    expect(editor.stats().readability).toBe(65);
    await vi.advanceTimersByTimeAsync(1100);
    expect(editor.stats().readability).toBeLessThan(40);
    expect(readingEase("Reading is easy. Writing clearly takes practice and patience.")).toBe(61);
    expect(readingEaseLabel(61)).toBe("plain English");
  });
});

describe("performance overlay", () => {
  it("Mod-Alt-Shift-p shows keystroke timings and hides them again", () => {
    open("Text");
    press("p", { mod: true, shift: true, alt: true });
    const overlay = document.querySelector(".perf-overlay");
    expect(overlay?.textContent).toContain("Keystrokes");
    press("p", { mod: true, shift: true, alt: true });
    expect(document.querySelector(".perf-overlay")).toBeNull();
  });
});

describe("find and replace", () => {
  const found = () => editor.selectedText();

  it("matches across marks and inline images, ignoring case and curly quotes", () => {
    open("A ![x](x.png) **Wri**ter isn’t WRITER.", 0);
    editor.find("writer");
    expect(editor.findStatus()).toEqual({ query: "writer", count: 2, current: 0 });
    expect(found()).toBe("Writer");
    editor.find("isn't");
    expect(found()).toBe("isn’t");
  });

  it("matches case only when asked, still treating quotes alike", () => {
    open("Writer, writer, WRITER’s", 0);
    editor.find("writer", { matchCase: true, wholeWord: false });
    expect(editor.findStatus()).toMatchObject({ count: 1, current: 0 });
    expect(editor.view.state.selection.from).toBe(9);
    editor.find("WRITER's", { matchCase: true, wholeWord: false });
    expect(found()).toBe("WRITER’s");
    editor.replaceAll("x");
    expect(md()).toBe("Writer, writer, x\n");
  });

  it("finds whole words only when asked, past a match inside a word", () => {
    open("catcat cat, cat_x (cat) concat", 0);
    editor.find("cat", { matchCase: false, wholeWord: true });
    expect(editor.findStatus()).toMatchObject({ count: 2, current: 0 });
    expect(editor.view.state.selection.from).toBe(8);
    editor.replaceAll("dog");
    expect(md()).toBe("catcat dog, cat_x (dog) concat\n");
    editor.find("cat", { matchCase: false, wholeWord: false });
    expect(editor.findStatus().count).toBe(4);
  });

  it("steps forward and back, wrapping around", () => {
    open("one cat\n\ntwo cat\n\nthree cat", 0);
    editor.find("cat");
    editor.findNext();
    editor.findNext();
    expect(editor.findStatus().current).toBe(2);
    editor.findNext();
    expect(editor.findStatus().current).toBe(0);
    editor.findNext(true);
    expect(editor.findStatus().current).toBe(2);
  });

  it("replaces one match at a time, then all of them in one undo step", () => {
    open("cat, cat and cat", 0);
    editor.find("cat");
    editor.replace("dog");
    expect(md()).toBe("dog, cat and cat\n");
    expect(editor.findStatus()).toMatchObject({ count: 2, current: 0 });
    expect(editor.replaceAll("cow")).toBe(2);
    expect(md()).toBe("dog, cow and cow\n");
    press("z", { mod: true });
    expect(md()).toBe("dog, cat and cat\n");
  });

  it("clears its highlights when the query is emptied", () => {
    open("cat cat", 0);
    editor.find("cat");
    expect(document.querySelectorAll(".find-match")).toHaveLength(2);
    editor.find("");
    expect(document.querySelectorAll(".find-match")).toHaveLength(0);
  });
});

describe("outline", () => {
  it("lists top-level headings with text, and jumps the caret into one", () => {
    open("Intro.\n\n## Early days\n\nText.\n\n#\n\n> # Quoted\n\n# Later, *much* later\n\n### Detail\n");
    const items = editor.outline();
    expect(items.map((h) => [h.level, h.text])).toEqual([
      [2, "Early days"],
      [1, "Later, much later"],
      [3, "Detail"],
    ]);
    editor.jumpTo(items[1].pos);
    const { $head } = editor.view.state.selection;
    expect($head.parent.textContent).toBe("Later, much later");
    expect($head.parentOffset).toBe(0);
  });
});

describe("tables", () => {
  it("Insert Table, Tab and Enter fill it in, and Enter on an empty last row leaves it", () => {
    open("");
    expect(editor.format("table")).toBe(true);
    type("Plan");
    press("Tab");
    type("Price");
    press("Tab");
    press("Tab");
    type("Solo");
    press("Tab");
    type("$8");
    press("Tab");
    press("Tab");
    type("Team");
    press("Enter");
    press("Enter");
    type("After.");
    expect(md()).toBe(
      "| Plan | Price |     |\n| ---- | ----- | --- |\n| Solo | $8    |     |\n| Team |       |     |\n\nAfter.\n",
    );
  });

  it("a line typed as | a | b | becomes a table on Enter", () => {
    open("");
    type("| Name | Notes \\| more |");
    press("Enter");
    type("Ada");
    expect(md()).toBe("| Name | Notes \\| more |\n| ---- | ------------- |\n| Ada  |               |\n");
  });

  it("adds and deletes rows and columns, keeping alignment; deleting the header promotes the next row", () => {
    open("| a | b |\n|:-:|--:|\n| 1 | 2 |", 3);
    editor.format("table-add-column");
    type("c");
    editor.format("table-add-row");
    type("3");
    expect(md()).toBe("|  a  | c   |   b |\n| :-: | --- | --: |\n|     | 3   |     |\n|  1  |     |   2 |\n");
    editor.format("table-delete-column");
    editor.format("table-delete-row");
    editor.format("table-delete-row");
    expect(md()).toBe("|  1  |   2 |\n| :-: | --: |\n");
    editor.format("table-delete");
    expect(md()).toBe("");
  });

  it("an edited table is written in house style, its pipes escaped, other blocks kept as they were", () => {
    open("Intro  \nkept.\n\n|a|b|\n|-|-|\n|1|2|\n\n* end", 0);
    const { view } = editor;
    let cell = 0;
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === "2") cell = pos;
    });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, cell)));
    type("x|y");
    expect(md()).toBe("Intro  \nkept.\n\n| a   | b     |\n| --- | ----- |\n| 1   | x\\|y2 |\n\n* end\n");
    expect(editor.formatState().active.has("table")).toBe(true);
    expect(editor.formatState().available.has("table")).toBe(false);
  });

  it("the arrow keys leave a table that ends the document, which stays as it was", () => {
    open("| a |\n|---|\n| b |", 8);
    press("ArrowDown");
    type("Below");
    expect(md()).toBe("| a |\n|---|\n| b |\n\nBelow\n");
  });
});

describe("footnotes", () => {
  it("Insert Footnote adds a reference and its note; Enter in the note goes back to the text", () => {
    open("Claim");
    expect(editor.format("footnote")).toBe(true);
    type("Source one.");
    press("Enter");
    type(" and more");
    editor.format("footnote");
    type("Source two.");
    expect(md()).toBe("Claim[^1] and more[^2]\n\n[^1]: Source one.\n[^2]: Source two.\n");
  });

  it("typed [^label] becomes a reference and [^label]: a note", () => {
    open("");
    type("Text[^a] more");
    press("Enter");
    type("[^a]: The note.");
    const { doc } = editor.view.state;
    expect(doc.child(0).child(1).type.name).toBe("footnote_ref");
    expect(doc.child(1).type.name).toBe("footnote_def");
    expect(md()).toBe("Text[^a] more\n\n[^a]: The note.\n");
  });

  it("clicking a reference puts the caret at the end of its note", () => {
    open("A[^n] b.\n\n[^n]: Note.", 0);
    const { view } = editor;
    const node = view.state.doc.child(0).child(1);
    view.someProp("handleClickOn", (f) => f(view, 2, node, 2, new MouseEvent("click"), true));
    expect(view.state.selection.$head.parent.type.name).toBe("footnote_def");
    expect(view.state.selection.$head.parentOffset).toBe(5);
  });
});
