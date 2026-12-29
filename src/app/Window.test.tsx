// @vitest-environment happy-dom
// The document window with Rust faked: closing tabs, and documents that are
// deleted or renamed while a tab shows them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import * as editorModule from "../editor/editor-handle";
import { current, readWorkspaces, STILL, type Workspaces } from "../workspace/model";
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
let imported: string | null;
let exported: string | null;
let suggested: string | Promise<string>;
let suggestionArgs: unknown;
let root: Root | null;
let host: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  disk = new Map();
  calls = [];
  reported = null;
  errors = [];
  openQueue = [];
  practice = null;
  stored = SETTINGS;
  imported = exported = null;
  suggested = "[]";
  suggestionArgs = undefined;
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
        case "get_settings":
          return stored;
        case "import_workspace":
          return imported;
        case "export_workspace":
          exported = a.text;
          return true;
        case "workspace_suggest":
          suggestionArgs = args;
          return suggested;
        case "save_workspaces": {
          const { expectedRevision, active, items } = args as unknown as Workspaces & { expectedRevision: number };
          if (readWorkspaces(stored.workspaces).revision !== expectedRevision) throw { kind: "Conflict", message: "Stale workspace" };
          stored = { ...stored, workspaces: { revision: expectedRevision + 1, active, items } };
          setTimeout(() => void emit("settings-changed", stored), 0);
          return stored;
        }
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
  vi.unstubAllGlobals();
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

describe("workspace previews in a real document window", () => {
  const menu = async (action: string) => {
    await act(async () => emit("menu-action", action));
    await settle();
  };
  const panel = () => host.querySelector<HTMLElement>("aside[data-customize]");
  const open = async () => {
    await menu("customize-still");
    for (let i = 0; i < 30 && !panel(); i++) await settle();
    expect(panel()).not.toBeNull();
  };
  const active = () => host.querySelector<HTMLElement>('[role="tabpanel"][aria-hidden="false"]')!;
  const outline = () => active().querySelector<HTMLElement>('[data-workspace-panel="outline"]');
  const stats = () => active().querySelector('[aria-label="Document statistics"]');
  const click = async (label: string) => {
    const button = [...panel()!.querySelectorAll("button")].find((b) => !b.closest("[hidden]") && (b.textContent === label || b.getAttribute("aria-label") === label));
    expect(button, label).toBeDefined();
    await act(async () => button!.click());
    await settle();
  };
  const action = async (label: string) => {
    await click("Workspace actions");
    await click(label);
  };
  const chat = () => panel()!.querySelector<HTMLTextAreaElement>('[aria-label="Describe a change"]')!;
  const selected = () => panel()!.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
  const log = () => panel()!.querySelector('[role="log"]')?.textContent;
  const key = async (el: HTMLElement, key: string, options: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
    await act(async () => { el.dispatchEvent(e); });
    await settle();
    return e.defaultPrevented;
  };
  const set = async (el: HTMLSelectElement | HTMLTextAreaElement | HTMLInputElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
      el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    });
  };
  const select = (label: string, value: string) => set(panel()!.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!, value);
  const openTwo = async (ai = false, workspaces?: Workspaces) => {
    const files = ["First", "Second"].map((n) => `${LIB}/${n}.md`);
    files.forEach((path, i) => disk.set(path, { text: `# Private ${i + 1}\n\nSecret paragraph ${i + 1}.\n`, mtime: 1 }));
    if (ai) await import("../review");
    stored = { ...SETTINGS, workspaces, ai: { enabled: ai, research: { enabled: ai } } } as Settings;
    await openWindow(files.map(doc), stored);
    if (ai) for (let i = 0; i < 100 && calls.filter((c) => c === "ai_feedback").length < 2; i++) await settle();
  };

  it("opens Chat first with editable starters and retains drafts through tab switches and full preview", async () => {
    await openTwo(true);
    await open();
    const tabs = [...panel()!.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs.map((el) => el.textContent)).toEqual(["Chat", "Layout", "Style", "Bars", "Widgets"]);
    expect(selected()).toBe("Chat");
    expect(document.activeElement).toBe(chat());
    expect(panel()!.querySelector('[aria-label="Library side"]')).toBeNull();
    expect(panel()!.textContent).not.toContain("Duplicate");
    expect(panel()!.querySelector('footer [role="status"]')?.textContent).toBe("All edits can be reversed");
    await click("Move the outline to the right");
    expect(chat().value).toBe("Move the outline to the right");
    expect(calls).not.toContain("workspace_suggest");
    await set(chat(), "Make the outline wider too");
    await key(tabs[0], "ArrowRight");
    expect(selected()).toBe("Layout");
    expect(document.activeElement).toBe(tabs[1]);
    expect(panel()!.querySelector('[aria-label="Describe a change"]')).toBeNull();
    await key(tabs[1], "End");
    expect(selected()).toBe("Widgets");
    await key(tabs[4], "ArrowRight");
    expect(selected()).toBe("Chat");
    await click("Preview");
    await act(async () => host.querySelector<HTMLButtonElement>("button[data-customize]")!.click());
    expect(chat().value).toBe("Make the outline wider too");
    await click("Bars");
    await click("Cancel");
    await open();
    expect(selected()).toBe("Chat");
    expect(chat().value).toBe("");
    expect(errors).toEqual([]);
  });

  it("sends on Enter, not during composition or a new line, and uses the latest preview without sending history", async () => {
    await openTwo(true);
    await open();
    await set(chat(), "Move my outline right");
    expect(await key(chat(), "Enter", { shiftKey: true })).toBe(false);
    expect(await key(chat(), "Enter", { isComposing: true })).toBe(false);
    expect(calls).not.toContain("workspace_suggest");
    suggested = '[{"op":"move","component":"outline","to":"right"}]';
    expect(await key(chat(), "Enter")).toBe(true);
    expect(outline()?.dataset.side).toBe("right");
    expect(log()).toContain("Move my outline right");
    expect(log()).toContain("Placed the outline on the right.");
    expect(panel()!.querySelector('footer [role="status"]')?.textContent).toBe("All edits can be reversed");
    expect(chat().value).toBe("");
    await click("Style");
    await click("Cream");
    await click("Chat");
    await set(chat(), "Give me a goal too");
    suggested = '[{"op":"goal","target":500}]';
    await click("Send");
    expect(suggestionArgs).toMatchObject({ request: "Give me a goal too", layout: {
      appearance: { paper: "#f5f0e6" }, panels: { outline: { side: "right" } },
    } });
    expect(JSON.stringify(suggestionArgs)).not.toContain("Move my outline right");
    expect(log()).toContain("Move my outline right");
    expect(log()).toContain("Give me a goal too");
    expect(log()).toContain("500");
    expect(log()).not.toContain('"op"');
    await click("Save & apply");
    expect(JSON.stringify(stored.workspaces)).not.toContain("Give me a goal too");
    await open();
    expect(log()).toBe("");
    expect(errors).toEqual([]);
  });

  it("supports drafting and external previews with AI off, without making a model request", async () => {
    await openTwo();
    await open();
    expect(selected()).toBe("Chat");
    await set(chat(), "Set a target of 200 words");
    expect(await key(chat(), "Enter")).toBe(false);
    await click("Set up AI…");
    expect(calls).toContain("open_settings");
    await click("Use an external assistant");
    const instructions = panel()!.querySelector<HTMLTextAreaElement>('[aria-label="Workspace instructions and layout"]')!.value;
    expect(instructions).toContain("Set a target of 200 words");
    expect(instructions).not.toContain("Secret paragraph");
    await set(panel()!.querySelector<HTMLTextAreaElement>('[aria-label="Workspace operations"]')!, '[{"op":"goal","target":200}]');
    await click("Preview changes");
    expect(log()).toContain("Set a target of 200 words");
    expect(stats()?.querySelector("progress")?.max).toBe(200);
    await click("Undo");
    expect(stats()?.querySelector("progress")).toBeNull();
    expect(calls).not.toContain("workspace_suggest");
    expect(errors).toEqual([]);
  });

  it("keeps both editor instances, text, caret and ProseMirror undo while previewing, saving, switching tabs and resetting", async () => {
    const track = vi.spyOn(editorModule, "createEditor");
    try {
      await openTwo();
      expect(track).toHaveBeenCalledTimes(2);
      const editor = track.mock.results[0].value as editorModule.Editor;
      const original = editor.markdown();
      await act(async () => editor.view.dispatch(editor.view.state.tr.insertText("Unfinished. ", 1)));
      const position = editor.caret();
      const edited = editor.markdown();
      expect(edited).not.toBe(original);
      await open();
      expect(outline()).toBeNull();
      await click("Layout");
      await select("Outline", "pinned");
      await select("Outline side", "right");
      expect(outline()?.style.order).toBe("1");
      await click("Undo");
      expect(outline()?.style.order).toBe("-1");
      await click("Redo");
      expect(outline()?.style.order).toBe("1");
      await click("Bars");
      const character = [...panel()!.querySelectorAll("label")].find((l) => l.textContent === "Characters");
      await act(async () => character!.querySelector("input")!.click());
      expect(stats()?.textContent).not.toContain("characters");
      await click("Style");
      await click("Cream");
      expect(host.querySelector<HTMLElement>(".still-shell")?.style.getPropertyValue("--color-paper")).toBe("#f5f0e6");
      await click("Widgets");
      await click("Add Sections widget");
      await action("Rename");
      await set(panel()!.querySelector<HTMLInputElement>('[aria-label="Workspace name"]')!, "Novel");
      await click("Rename");
      await menu("next-tab");
      expect(active().textContent).toContain("Private 2");
      await menu("previous-tab");
      expect(calls).not.toContain("save_workspaces");
      await click("Save & apply");
      expect(panel()).toBeNull();
      expect(stored.workspaces).toMatchObject({ revision: 1, active: "Novel" });
      expect(active().querySelector('[aria-label="Widgets"]')?.textContent).toContain("Sections");
      expect(outline()?.dataset.side).toBe("right");
      await menu("reset-workspace");
      expect(stored.workspaces).toMatchObject({ revision: 2, active: null, items: [{ name: "Novel" }] });
      expect(outline()).toBeNull();
      expect(stats()?.textContent).toContain("characters");
      expect(track).toHaveBeenCalledTimes(2);
      expect(editor.caret()).toBe(position);
      expect(editor.markdown()).toBe(edited);
      await act(async () => { expect(editor.undo()).toBe(true); });
      expect(editor.markdown()).toBe(original);
      expect(errors).toEqual([]);
    } finally {
      track.mockRestore();
    }
  });

  it("previews an example at full width, resets, and switches to another without AI", async () => {
    await openTwo();
    await open();
    await click("Novel Writing");
    expect(outline()?.dataset.side).toBe("right");
    expect(stats()?.querySelector("progress")?.max).toBe(1000);
    await click("Preview");
    expect(panel()!.hidden).toBe(true);
    await act(async () => host.querySelector<HTMLButtonElement>("button[data-customize]")!.click());
    expect(panel()!.hidden).toBe(false);
    await click("Reset layout");
    expect(outline()).toBeNull();
    await click("Undo");
    await select("Workspace", "");
    await click("Editing");
    await select("Workspace", "Novel Writing");
    await click("Save & apply");
    const saved = readWorkspaces(stored.workspaces);
    expect(saved.items.map((item) => item.name)).toEqual(["Novel Writing", "Editing"]);
    expect(saved.active).toBe("Novel Writing");
    expect(calls).not.toContain("workspace_suggest");
    expect(errors).toEqual([]);
  });

  it("shows one Research at a time, with distinct drafts and layout changes that never restart a review", async () => {
    await openTwo(true);
    const panels = () => document.querySelectorAll('[data-workspace-panel="research"]');
    const draft = () => panels()[0].querySelector("textarea")!;
    await menu("ai-research");
    expect(panels()).toHaveLength(1);
    const initial = panels()[0];
    await set(draft(), "Question A");
    await menu("next-tab");
    expect(panels()).toHaveLength(0);
    expect(initial.isConnected).toBe(false);
    await menu("ai-research");
    expect(panels()).toHaveLength(1);
    expect(draft().value).toBe("");
    await set(draft(), "Question B");
    await open();
    await click("Layout");
    await select("Research side", "left");
    await select("Research", "overlay");
    expect(active().dataset.researchSide).toBe("left");
    expect(active().dataset.research).toBe("overlay");
    await menu("previous-tab");
    expect(panels()).toHaveLength(1);
    expect(draft().value).toBe("Question A");
    await click("Cancel");
    await menu("next-tab");
    expect(active().dataset.researchSide).toBe("right");
    expect(draft().value).toBe("Question B");
    expect(calls.filter((c) => c === "ai_feedback")).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  it("lets a folded outline open beside docked Research, then unfolds it without replacing the page", async () => {
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(840);
    try {
      const w = { ...STILL, name: "Draft", panels: { ...STILL.panels, outline: { ...STILL.panels.outline, mode: "pinned" as const } } };
      await openTwo(true, { revision: 3, active: w.name, items: [w] });
      const page = active().querySelector(".writer-editor");
      await menu("ai-research");
      expect(active().dataset.research).toBe("dock");
      const toggle = [...active().querySelectorAll("button")].find((button) => button.textContent === "Outline")!;
      expect(outline()).toBeNull();
      await act(async () => toggle.click());
      expect(outline()?.dataset.dock).toBe("false");
      width.mockReturnValue(1300);
      await act(async () => { window.dispatchEvent(new Event("resize")); });
      expect(outline()?.dataset.dock).toBe("true");
      expect(active().querySelector(".writer-editor")).toBe(page);
      expect(errors).toEqual([]);
    } finally {
      width.mockRestore();
    }
  });

  it("sends only the selected profile and catalog to AI, previews validated edits, and discards without writing", async () => {
    await openTwo(true, { revision: 4, active: null, items: [{ ...STILL, name: "Other workspace" }] });
    await open();
    const field = chat();
    await set(field, "Fewer numbers, show a goal.");
    suggested = '[{"op":"hide","component":"characters"},{"op":"goal","target":700}]';
    await click("Send");
    expect(suggestionArgs).toEqual({ layout: STILL, catalog: expect.stringContaining("word-goal"), request: "Fewer numbers, show a goal." });
    expect(JSON.stringify(suggestionArgs)).not.toMatch(/Secret paragraph|Private 1|Other workspace|First\.md/);
    expect(stats()?.textContent).not.toContain("characters");
    expect(stats()?.textContent).toContain("700 words");
    expect(chat().value).toBe("");
    await set(chat(), "Hide the words and change the accent.");
    suggested = '[{"op":"hide","component":"words"},{"op":"setToken","key":"accent","value":"url(secret)"}]';
    await click("Send");
    expect(panel()!.querySelector('[role="alert"]')).not.toBeNull();
    expect(chat().value).toBe("Hide the words and change the accent.");
    expect(log()).not.toContain("Hide the words");
    expect(stats()?.textContent).toMatch(/^\d+ words/);
    await click("Undo");
    expect(stats()?.textContent).toContain("characters");
    await click("Redo");
    await click("Cancel");
    expect(stats()?.textContent).toContain("characters");
    expect(calls).not.toContain("save_workspaces");
    expect(errors).toEqual([]);
  });

  it("lets a writer ignore a pending suggestion, edit the draft and send again without a late reply replacing it", async () => {
    await openTwo(true);
    await open();
    let resolve!: (result: string) => void;
    suggested = new Promise<string>((done) => { resolve = done; });
    await set(chat(), "Hide the status line");
    await click("Send");
    expect(log()).toContain("Hide the status line");
    await click("Ignore reply");
    expect(chat().value).toBe("Hide the status line");
    await set(chat(), "Add a goal instead");
    suggested = '[{"op":"goal","target":800}]';
    await click("Send");
    await act(async () => resolve('[{"op":"hide","component":"status"}]'));
    expect(stats()?.querySelector("progress")?.max).toBe(800);
    expect(log()).toContain("Set the goal to 800 words.");
    expect(log()).not.toContain("Hide the status line");
    expect(errors).toEqual([]);
  });

  it("ignores delayed responses after cancellation, even after opening a new preview", async () => {
    await openTwo(true);
    await open();
    let resolve!: (result: string) => void;
    suggested = new Promise<string>((done) => { resolve = done; });
    await set(chat(), "Hide the status line");
    await click("Send");
    expect(calls).toContain("workspace_suggest");
    await click("Cancel");
    await open();
    await act(async () => resolve('[{"op":"hide","component":"status"}]'));
    expect(stats()).not.toBeNull();
    expect(errors).toEqual([]);
  });

  it("imports as a copy, exports exactly one profile and does not persist untrusted or canceled changes", async () => {
    const shared = { ...STILL, name: "Writer" };
    await openTwo(false, { revision: 3, active: "Writer", items: [shared] });
    await open();
    expect(panel()!.querySelector('[aria-label="Send"]')).toBeNull();
    imported = JSON.stringify({ ...shared, html: "<script>never()</script>" });
    await action("Import…");
    expect(panel()!.querySelector('[role="alert"]')?.textContent).toContain("Unknown");
    imported = JSON.stringify(shared);
    await action("Import…");
    await action("Export…");
    expect(JSON.parse(exported!)).toEqual({ ...shared, name: "Writer 2" });
    await select("Workspace", "Writer");
    await action("Delete");
    await click("Undo");
    await click("Cancel");
    expect(stored.workspaces).toEqual({ revision: 3, active: "Writer", items: [shared] });
    expect(calls).not.toContain("save_workspaces");
    expect(errors).toEqual([]);
  });

  it("preserves a stale preview for export, never clobbers a newer workspace, and ignores out-of-order broadcasts", async () => {
    await openTwo();
    await open();
    await click("Layout");
    await select("Outline", "pinned");
    const remote = { ...STILL, name: "Remote", status: { ...STILL.status, items: [] } };
    stored = { ...SETTINGS, workspaces: { revision: 8, active: remote.name, items: [remote] } };
    await act(async () => emit("settings-changed", stored));
    expect(panel()!.querySelector('[role="alert"]')?.textContent).toContain("another window");
    expect(outline()).not.toBeNull();
    await click("Save & apply");
    expect(calls).not.toContain("save_workspaces");
    await action("Export…");
    expect(JSON.parse(exported!).panels.outline.mode).toBe("pinned");
    await click("Cancel");
    await act(async () => emit("settings-changed", { ...SETTINGS, writing: { ...SETTINGS.writing, size: 20 } }));
    expect(outline()).toBeNull();
    expect(stats()).toBeNull();
    expect(active().querySelector<HTMLElement>(".writer-editor")?.parentElement?.style.fontSize).toBe("20px");
    expect(errors).toEqual([]);
  });

  it("refreshes missed broadcasts on a native conflict, keeping edits until cancel", async () => {
    await openTwo();
    await open();
    await click("Layout");
    await select("Outline", "pinned");
    stored = { ...SETTINGS, workspaces: { revision: 5, active: null, items: [] } };
    await click("Save & apply");
    expect(panel()!.querySelector('[role="alert"]')?.textContent).toContain("another window");
    expect(outline()).not.toBeNull();
    await click("Cancel");
    await open();
    await click("Layout");
    await select("Outline", "fade");
    await click("Save & apply");
    expect(current(readWorkspaces(stored.workspaces)).panels.outline.mode).toBe("fade");
    expect(errors).toEqual([]);
  });
});
