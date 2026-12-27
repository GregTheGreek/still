// @vitest-environment happy-dom
// The document window with Rust faked: closing tabs, and documents that are
// deleted or renamed while a tab shows them.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import type { InvokeArgs } from "@tauri-apps/api/core";
import type { Settings, TabDoc } from "../platform/commands";

const LIB = "/lib";
const SETTINGS: Settings = {
  version: 1,
  writing: {
    font: "mono",
    size: 17,
    width: "medium",
    smartPunctuation: true,
    focus: false,
    typewriter: false,
    focusUnit: "sentence",
    typewriterHeight: 0.4,
    cursor: "line",
    theme: "light",
    syntaxParts: [],
  },
  find: { matchCase: false, wholeWord: false },
  library: { folder: LIB },
  updates: { automatic: false },
};

let disk: Map<string, { text: string; mtime: number }>;
let openQueue: string[];
let practice: unknown;
let calls: string[];
let reported: { tabs: TabDoc[]; folder: string } | null;
let errors: unknown[];
let stored: Settings;
let root: Root | null;
let host: HTMLElement;

beforeEach(() => {
  disk = new Map();
  calls = [];
  reported = null;
  errors = [];
  openQueue = [];
  practice = null;
  stored = SETTINGS;
  let clock = 1;
  mockWindows("doc-1");
  mockIPC(
    (cmd: string, args?: InvokeArgs) => {
      const a = (args ?? {}) as Record<string, string>;
      calls.push(cmd);
      switch (cmd) {
        case "open_document": {
          const f = disk.get(a.path);
          if (!f) throw { kind: "NotFound", message: "That file doesn't exist." };
          return { path: a.path, text: f.text, mtime: f.mtime, readOnly: false };
        }
        case "save_document": {
          const f = disk.get(a.path);
          if (a.expectedMtime != null && !f) throw { kind: "NotFound", message: "gone" };
          disk.set(a.path, { text: a.text, mtime: ++clock });
          return { mtime: clock };
        }
        case "create_document": {
          const path = `${a.folder}/${a.firstLine}.md`;
          disk.set(path, { text: "", mtime: ++clock });
          return path;
        }
        case "retitle_document":
          return a.path;
        case "take_open_requests":
          return openQueue.splice(0);
        case "open_window":
          openQueue.push(a.path);
          setTimeout(() => void emit("open-requests"), 0);
          return null;
        case "practice_get":
          return practice;
        case "practice_start": {
          const path = `${LIB}/Practice/T/01 The toll.md`;
          disk.set(path, { text: "", mtime: ++clock });
          practice = { ...(practice as object), drafts: { 1: path } };
          setTimeout(() => void emit("practice-changed", practice), 0);
          return path;
        }
        case "ai_page":
          return true;
        case "ai_feedback":
        case "ai_decisions":
        case "ai_research_list":
          return [];
        case "set_settings": {
          const writing = { ...stored.writing, ...(args as { patch: { writing?: object } }).patch.writing };
          stored = { ...stored, writing };
          setTimeout(() => void emit("settings-changed", stored), 0);
          return stored;
        }
        case "set_window_tabs":
          reported = args as unknown as { tabs: TabDoc[]; folder: string };
          return null;
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  clearMocks();
});

async function openWindow(tabs: TabDoc[], settings: Settings = SETTINGS) {
  const { DocumentWindow } = await import("./Window");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host, { onUncaughtError: (e) => errors.push(e), onCaughtError: (e) => errors.push(e) });
  await act(async () => {
    root!.render(<DocumentWindow init={{ kind: "document", tabs, active: 0, folder: LIB }} initialSettings={settings} />);
  });
  await settle();
}

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => new Promise((r) => setTimeout(r, 0)));
}

const tabTitles = () => [...host.querySelectorAll('[role="tab"]')].map((t) => t.getAttribute("title"));
const doc = (path: string): TabDoc => ({ path, caret: 0, autoName: true });

async function closeTab(title: string) {
  const button = host.querySelector<HTMLButtonElement>(`button[aria-label="Close ${title}"]`)!;
  await act(async () => button.click());
  await settle();
}

async function trash(path: string) {
  disk.delete(path);
  await act(async () => emit("document-moved", { from: path, to: null }));
  await settle();
}

/** Deletes or renames the file behind Still's back, as Finder would. */
async function goneOutside(path: string) {
  disk.delete(path);
  await act(async () => emit("document-changed-on-disk", { path }));
  await settle();
}

const closedWindow = () => calls.includes("plugin:window|close");
const deletedBar = () => host.textContent!.includes("This document was deleted or moved away");

describe("a document moved to the Trash", () => {
  it("closes its tab", async () => {
    disk.set(`${LIB}/Welcome.md`, { text: "Welcome\n", mtime: 1 });
    disk.set(`${LIB}/Page.md`, { text: "Page\n", mtime: 1 });
    await openWindow([doc(`${LIB}/Welcome.md`), doc(`${LIB}/Page.md`)]);
    await trash(`${LIB}/Page.md`);
    expect(tabTitles()).toEqual(["Welcome"]);
    expect(errors).toEqual([]);
  });

  it("leaves an untitled tab when it was the only one", async () => {
    disk.set(`${LIB}/Page.md`, { text: "Page\n", mtime: 1 });
    await openWindow([doc(`${LIB}/Page.md`)]);
    await trash(`${LIB}/Page.md`);
    expect(tabTitles()).toEqual(["Untitled"]);
    expect(closedWindow()).toBe(false);
    expect(host.querySelector(".ProseMirror")).not.toBeNull();
  });

  it("keeps a tab whose text the file never got until the writer saves or drops it", async () => {
    disk.set(`${LIB}/Welcome.md`, { text: "Welcome\n", mtime: 1 });
    disk.set(`${LIB}/Page.md`, { text: "Page\n", mtime: 1 });
    await openWindow([doc(`${LIB}/Welcome.md`), doc(`${LIB}/Page.md`)]);
    await act(async () => emit("menu-action", "next-tab"));
    const editor = host.querySelectorAll<HTMLElement>(".ProseMirror")[1];
    await act(async () => {
      editor.querySelector("p")!.append(" more");
    });
    await settle();
    await trash(`${LIB}/Page.md`);
    expect(tabTitles()).toEqual(["Welcome", "Page"]);
    expect(deletedBar()).toBe(true);

    // Closing the tab keeps refusing until the writer saves the text again or drops it.
    await closeTab("Page");
    expect(tabTitles()).toEqual(["Welcome", "Page"]);
    const discard = [...host.querySelectorAll("button")].find((b) => b.textContent === "Close without saving")!;
    await act(async () => discard.click());
    await settle();
    expect(tabTitles()).toEqual(["Welcome"]);
    expect(disk.has(`${LIB}/Page.md`)).toBe(false);
  });
});

describe("a folder renamed in the sidebar", () => {
  it("moves tabs and new documents inside it, and leaves a folder with a similar name alone", async () => {
    disk.set(`${LIB}/Notes/Deep/Page.md`, { text: "Page\n", mtime: 1 });
    disk.set(`${LIB}/Notes 2/Other.md`, { text: "Other\n", mtime: 1 });
    const { DocumentWindow } = await import("./Window");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host, { onUncaughtError: (e) => errors.push(e), onCaughtError: (e) => errors.push(e) });
    const tabs = [doc(`${LIB}/Notes/Deep/Page.md`), doc(`${LIB}/Notes 2/Other.md`)];
    await act(async () => {
      root!.render(<DocumentWindow init={{ kind: "document", tabs, active: 0, folder: `${LIB}/Notes/Deep` }} initialSettings={SETTINGS} />);
    });
    await settle();

    await act(async () => emit("document-moved", { from: `${LIB}/Notes`, to: `${LIB}/Drafts` }));
    await settle();
    expect(reported?.tabs.map((t) => t.path)).toEqual([`${LIB}/Drafts/Deep/Page.md`, `${LIB}/Notes 2/Other.md`]);
    expect(reported?.folder).toBe(`${LIB}/Drafts/Deep`);

    // Trashing the folder new documents go to sends them to the library's top level.
    await act(async () => emit("document-moved", { from: `${LIB}/Drafts`, to: null }));
    await settle();
    expect(reported?.folder).toBe(LIB);
    expect(tabTitles()).toEqual(["Other"]);
    expect(errors).toEqual([]);
  });
});

describe("closing a tab whose file is gone", () => {
  it("leaves an untitled tab instead of closing the window", async () => {
    disk.set(`${LIB}/Page.md`, { text: "Page\n", mtime: 1 });
    await openWindow([doc(`${LIB}/Page.md`)]);
    await goneOutside(`${LIB}/Page.md`);
    expect(deletedBar()).toBe(true);
    await closeTab("Page");
    expect(tabTitles()).toEqual(["Untitled"]);
    expect(closedWindow()).toBe(false);
    expect(errors).toEqual([]);
  });

  it("keeps the window working when two closes overlap", async () => {
    disk.set(`${LIB}/Welcome.md`, { text: "Welcome\n", mtime: 1 });
    disk.set(`${LIB}/Page.md`, { text: "Page\n", mtime: 1 });
    await openWindow([doc(`${LIB}/Welcome.md`), doc(`${LIB}/Page.md`)]);
    await goneOutside(`${LIB}/Page.md`);
    const close = (title: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="Close ${title}"]`)!;
    const [page, welcome] = [close("Page"), close("Welcome")];
    await act(async () => {
      page.click();
      welcome.click();
    });
    await settle();
    expect(errors).toEqual([]);
    expect(tabTitles()).toEqual(["Untitled"]);
  });

  it("closes the window when the only tab is empty and untitled", async () => {
    await openWindow([]);
    await closeTab("Untitled");
    expect(closedWindow()).toBe(true);
  });
});

describe("closing tabs with AI on", () => {
  it("keeps the window working, down to the last tab", async () => {
    disk.set(`${LIB}/Welcome.md`, { text: "Welcome\n", mtime: 1 });
    disk.set(`${LIB}/Page.md`, { text: "Page\n", mtime: 1 });
    // The review layer loads as its own chunk; load it first so a slow
    // machine doesn't outlast the wait below, then wait until both tabs have it.
    await import("../review");
    await openWindow([doc(`${LIB}/Welcome.md`), doc(`${LIB}/Page.md`)], { ...SETTINGS, ai: { enabled: true } } as Settings);
    const reviews = () => calls.filter((c) => c === "ai_feedback").length;
    for (let i = 0; i < 100 && reviews() < 2; i++) await settle();
    expect(reviews()).toBe(2);

    await closeTab("Page");
    expect(errors).toEqual([]);
    expect(tabTitles()).toEqual(["Welcome"]);
    await closeTab("Welcome");
    expect(errors).toEqual([]);
    expect(tabTitles()).toEqual(["Untitled"]);
    expect(host.querySelector(".ProseMirror")).not.toBeNull();
  });
});

describe("focus and typewriter mode", () => {
  it("follow the saved settings, and the View menu turns each off and on for every tab", async () => {
    disk.set(`${LIB}/A.md`, { text: "One. Two.\n", mtime: 1 });
    disk.set(`${LIB}/B.md`, { text: "Three.\n", mtime: 1 });
    stored = { ...SETTINGS, writing: { ...SETTINGS.writing, focus: true, typewriter: true } };
    await openWindow([doc(`${LIB}/A.md`), doc(`${LIB}/B.md`)], stored);
    const editors = () => [...host.querySelectorAll<HTMLElement>(".ProseMirror")];
    const on = (attr: string) => editors().map((e) => e.hasAttribute(attr));
    expect(on("data-focus")).toEqual([true, true]);
    expect(on("data-typewriter")).toEqual([true, true]);

    await act(async () => emit("menu-action", "typewriter-mode"));
    await settle();
    expect(stored.writing).toMatchObject({ focus: true, typewriter: false });
    expect(on("data-typewriter")).toEqual([false, false]);
    expect(on("data-focus")).toEqual([true, true]);

    await act(async () => emit("menu-action", "focus-mode"));
    await settle();
    await act(async () => emit("menu-action", "typewriter-mode"));
    await settle();
    expect(stored.writing).toMatchObject({ focus: false, typewriter: true });
    expect(on("data-focus")).toEqual([false, false]);
    expect(on("data-typewriter")).toEqual([true, true]);
  });
});

describe("a Practice session", () => {
  const exercise = "Two people meet at a crossing. Write until one of them acts.";
  const draft = `${LIB}/Practice/T/01 The toll.md`;
  const plan = { title: "T", sessions: [{ title: "The toll", exercise, reflection: "Which line?" }] };
  const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent!.startsWith(text));
  const card = () => host.querySelector('[aria-label="Practice exercise"]');
  const panel = () => host.querySelector('aside[aria-label="Practice"]');
  const type = async (editor: HTMLElement, text: string) => {
    await act(async () => {
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: text[0], bubbles: true }));
      editor.querySelector("p")!.append(text);
    });
    await settle();
  };

  it("keeps the exercise above the draft while the writer types, out of the file, until they hide it", async () => {
    practice = { plan, current: 1, drafts: {}, completed: [] };
    disk.set(`${LIB}/Welcome.md`, { text: "Welcome\n", mtime: 1 });
    await openWindow([doc(`${LIB}/Welcome.md`)]);
    // Nothing of Practice loads until the writer opens it from the library.
    expect(calls).not.toContain("practice_get");
    await act(async () => button("Practice")!.click());
    for (let i = 0; i < 20 && !button("Start"); i++) await settle();
    await act(async () => button("Start")!.click());
    await settle();

    expect(tabTitles()).toEqual(["Welcome", "01 The toll"]);
    expect(card()?.textContent).toContain(exercise);
    expect(panel()).toBeNull();

    await type(host.querySelectorAll<HTMLElement>(".ProseMirror")[1], "The ferryman waited.");
    expect(card()?.textContent).toContain(exercise);
    await act(async () => emit("menu-action", "save"));
    await settle();
    expect(disk.get(draft)?.text).toBe("The ferryman waited.\n");

    // Hide folds it into one line that brings it back or opens Practice.
    await act(async () => button("Hide")!.click());
    expect(card()?.textContent).not.toContain(exercise);
    await act(async () => button("Show exercise")!.click());
    expect(card()?.textContent).toContain(exercise);
    await act(async () => button("Practice…")!.click());
    for (let i = 0; i < 20 && !panel(); i++) await settle();
    expect(panel()).not.toBeNull();
    expect(errors).toEqual([]);
  });

  it("shows the exercise on a draft opened from the library, folded once the session is complete", async () => {
    practice = { plan, current: 1, drafts: { 1: draft }, completed: [] };
    disk.set(draft, { text: "The ferryman waited.\n", mtime: 1 });
    await openWindow([doc(draft)]);
    for (let i = 0; i < 20 && !card(); i++) await settle();
    expect(card()?.textContent).toContain(exercise);

    await act(async () => emit("practice-changed", { ...(practice as object), completed: [1] }));
    await settle();
    expect(card()?.textContent).not.toContain(exercise);
    expect(button("Show exercise")).toBeDefined();
    expect(errors).toEqual([]);
  });

  it("shows what to look for and a takeaway pinned in an earlier session before the writer begins", async () => {
    const second = `${LIB}/Practice/T/02 The other bank.md`;
    const sessions = [
      { title: "The toll", exercise, reflection: "Which line?" },
      { title: "The other bank", exercise: "Retell it.", focus: "Point of view.", reflection: "What could she see?", revisit: 1 },
    ];
    practice = { plan: { title: "T", sessions }, current: 2, drafts: { 1: draft, 2: second }, completed: [1], pinned: { session: 1, text: "Show where the ink lands" } };
    disk.set(second, { text: "She waited.\n", mtime: 1 });
    await openWindow([doc(second)]);
    for (let i = 0; i < 20 && !card(); i++) await settle();
    const text = card()?.textContent ?? "";
    expect(text).toContain("FocusPoint of view.");
    expect(text).toContain("QuestionWhat could she see?");
    expect(text).toContain("PinnedShow where the ink lands");
    // The pin shows beside later sessions only, not the one it came from.
    await act(async () => emit("practice-changed", { ...(practice as object), pinned: { session: 2, text: "Later" } }));
    await settle();
    expect(card()?.textContent).not.toContain("Pinned");
    expect(disk.get(second)?.text).toBe("She waited.\n");
    expect(errors).toEqual([]);
  });
});

describe("the right-hand panels", () => {
  it("shows Practice or the research panel, never both", async () => {
    disk.set(`${LIB}/Welcome.md`, { text: "Welcome\n", mtime: 1 });
    await import("../review");
    await openWindow([doc(`${LIB}/Welcome.md`)], { ...SETTINGS, ai: { enabled: true, research: { enabled: true } } } as Settings);
    for (let i = 0; i < 100 && !calls.includes("ai_feedback"); i++) await settle();
    const research = () => document.querySelector('aside[aria-label="Research"]');
    const practicePanel = () => host.querySelector('aside[aria-label="Practice"]');
    const openResearch = async () => {
      await act(async () => emit("menu-action", "ai-research"));
      await settle();
    };

    await openResearch();
    expect(research()).not.toBeNull();
    // Opening Practice closes the research panel.
    const practiceRow = [...host.querySelectorAll("button")].find((b) => b.textContent!.startsWith("Practice"))!;
    await act(async () => practiceRow.click());
    for (let i = 0; i < 20 && !practicePanel(); i++) await settle();
    expect(practicePanel()).not.toBeNull();
    expect(research()).toBeNull();
    // Opening research closes Practice.
    await openResearch();
    expect(research()).not.toBeNull();
    expect(practicePanel()).toBeNull();
    // View › Practice opens it again and closes research; a second press closes it.
    await act(async () => emit("menu-action", "toggle-practice"));
    for (let i = 0; i < 20 && !practicePanel(); i++) await settle();
    expect(practicePanel()).not.toBeNull();
    expect(research()).toBeNull();
    await act(async () => emit("menu-action", "toggle-practice"));
    await settle();
    expect(practicePanel()).toBeNull();
    expect(errors).toEqual([]);
  });
});
