import { describe, expect, it } from "vitest";
import { tabLayout, windowLayout, workspaceStyle } from "./layout";
import { current, EMPTY, MAX_BYTES, PANELS, readWorkspaces, replaceCurrent, STILL, validateWorkspace, type Workspace } from "./model";
import { applyOperations, CATALOG, parseJSON } from "./operations";
import { WIDGET_TEMPLATES } from "./widgets";

const novel: Workspace = { ...STILL, name: "Novel", widgets: WIDGET_TEMPLATES };
const book = { revision: 1, active: novel.name, items: [novel] };
const apply = (...changes: unknown[]) => applyOperations(STILL, JSON.stringify(changes));

describe("portable workspaces", () => {
  it("round trips through JSON, copies nested data and defaults to Still on upgrade", () => {
    expect(current(readWorkspaces(undefined))).toBe(STILL);
    const copy = current(readWorkspaces(JSON.parse(JSON.stringify(book))));
    expect(copy).toEqual(novel);
    copy.panels.library.side = "right";
    copy.widgets[0].blocks.pop();
    expect(novel.panels.library.side).toBe("left");
    expect(novel.widgets[0].blocks).toHaveLength(3);
    expect(validateWorkspace(STILL)).toEqual(STILL);
  });

  it("never edits the default or replaces an existing profile on import", () => {
    const first = replaceCurrent(EMPTY, STILL);
    expect(first.active).toBe("My workspace");
    const second = replaceCurrent(first, { ...novel, name: "MY WORKSPACE" }, true);
    expect(second.active).toBe("MY WORKSPACE 2");
    expect(second.items[0]).toEqual(first.items[0]);
    const renamed = replaceCurrent(second, novel);
    expect(renamed.items.map((w) => w.name)).toEqual(["My workspace", "Novel"]);
    expect(() => replaceCurrent(renamed, STILL)).toThrow(/already in use/);
    expect(() => replaceCurrent(renamed, first.items[0])).toThrow(/already in use/);
    expect(first.items).toHaveLength(1);
    expect(EMPTY.items).toHaveLength(0);
  });

  it("rejects unknown versions, extra fields and inherited fields at each level", () => {
    for (const invalid of [null, [], "", { ...novel, version: 2 }, { ...novel, script: "..." }, Object.create(novel),
      { ...novel, toolbar: { ...novel.toolbar, items: ["link", "link"] } },
      { ...novel, status: { ...novel.status, items: ["constructor"] } },
      { ...novel, panels: { ...novel.panels, research: { ...novel.panels.research, src: "..." } } },
      { ...novel, panels: { ...novel.panels, outline: { ...novel.panels.outline, width: Infinity } } },
      { ...novel, appearance: { ...novel.appearance, font: "url(https://example.com)" } },
      { ...novel, appearance: { ...novel.appearance, paper: "#fffafa", ink: "#ffffff" } },
      JSON.parse(JSON.stringify(novel).replace('"version":', '"__proto__":{},"version":')),
    ]) expect(() => validateWorkspace(invalid)).toThrow();
  });

  it("limits the whole workspace, including UTF-8 widget text", () => {
    const block = { kind: "text", text: "昔".repeat(500) };
    const widgets = Array(5).fill({ title: "Notes", blocks: Array(12).fill(block) });
    expect(() => validateWorkspace({ ...novel, widgets })).toThrow(/64 KB/);
    expect(() => parseJSON(" ".repeat(MAX_BYTES) + "[]")).toThrow(/64 KB/);
  });

  it("checks all collection invariants before it can be saved", () => {
    for (const name of ["", " Still", "sTiLl", "Draft ", "a\tb", "a".repeat(49)]) {
      expect(() => readWorkspaces({ ...book, active: name, items: [{ ...novel, name }] })).toThrow();
    }
    const full = { ...EMPTY, items: Array.from({ length: 32 }, (_, i) => ({ ...novel, name: `Layout ${i}` })) };
    expect(readWorkspaces(full).items).toHaveLength(32);
    expect(() => replaceCurrent(full, novel, true)).toThrow(/32/);
    expect(() => readWorkspaces({ ...book, active: "novel" })).toThrow();
    expect(() => readWorkspaces({ ...book, revision: -1 })).toThrow();
    expect(() => readWorkspaces({ ...book, items: [novel, { ...novel, name: "NOVEL" }] })).toThrow();
  });
});

describe("model and external assistant operations", () => {
  it("renders a cream-paper writing workspace from the example, in one change", () => {
    const w = apply(
      { op: "move", component: "outline", to: "right" },
      { op: "resize", component: "outline", width: 216 },
      { op: "hide", component: "characters" },
      { op: "hide", component: "minutes" },
      { op: "goal", target: 1000 },
      { op: "setToken", key: "paper", value: "#F5F0E6" },
      { op: "setToken", key: "font", value: "serif" },
      { op: "mode", component: "practice", mode: "dock" },
      { op: "items", component: "toolbar", items: ["italic", "bold"] },
      { op: "show", component: "quote" },
      { op: "widgets", items: WIDGET_TEMPLATES },
    );
    expect(w.panels.outline).toEqual({ mode: "pinned", side: "right", width: 216 });
    expect(w.panels.practice.mode).toBe("dock");
    expect(w.status.items).toEqual(["words", "readability", "word-goal"]);
    expect(w.toolbar.items).toEqual(["italic", "bold", "quote"]);
    expect(w.widgets).toEqual(WIDGET_TEMPLATES);
    expect(workspaceStyle(w)).toMatchObject({ "--color-paper": "#F5F0E6", "--color-ink": "#000000" });
    expect(STILL.appearance.paper).toBeNull();
    expect(STILL.status.items).toContain("characters");
    expect(CATALOG).toContain("sections");
    for (const key of Object.keys(PANELS)) expect(CATALOG).toContain(`${key}:`);
  });

  it("allows a single fenced JSON array, not prose or an unbounded list", () => {
    expect(applyOperations(novel, '```json\n[{"op":"hide","component":"toolbar"}]\n```').toolbar.mode).toBe("hidden");
    for (const text of ["[]", "not JSON", "Here you go! []", "{}", "[null]", JSON.stringify(Array(41).fill({ op: "show", component: "words" }))])
      expect(() => applyOperations(novel, text)).toThrow();
  });

  it("rejects a whole operation sequence without partially mutating the preview", () => {
    const before = JSON.stringify(novel);
    const hide = { op: "hide", component: "words" };
    for (const bad of [
      { op: "mode", component: "research", mode: "pinned" }, { op: "show", component: "__proto__" },
      { op: "setToken", key: "paper", value: "url(http://example.com)" }, { op: "setToken", key: "fontSize", value: 256 },
      { op: "move", component: "constructor", to: "left" }, { op: "setToken", key: "__proto__", value: {} },
      { op: "resize", component: "practice", width: -1 }, { op: "items", component: "toolbar", items: ["save_document"] },
      { op: "widgets", items: [{ title: "Hi", blocks: [{ kind: "text", text: "Hi", onClick: "invoke" }] }] },
      { op: "invoke", command: "set_settings" }, { op: "goal", target: "1000" }, { ...hide, path: "writing.focus" },
    ]) {
      expect(() => applyOperations(novel, JSON.stringify([hide, bad]))).toThrow();
      expect(JSON.stringify(novel)).toBe(before);
    }
  });
});

describe("responsive panel geometry", () => {
  it("keeps 360px for the page, folding rails and overlaying tools as space runs out", () => {
    const w = { ...novel, panels: { ...novel.panels, practice: { ...novel.panels.practice, mode: "dock" as const } } };
    expect(windowLayout(w, 1500, true, true, true, 352)).toMatchObject({ dockLibrary: true, dockPractice: true, page: 544 });
    expect(windowLayout(w, 800, true, true, true, 352)).toMatchObject({ dockLibrary: false, dockPractice: false, page: 452 });
    expect(windowLayout(w, 420, true, true, true, 352)).toMatchObject({ inset: 0, page: 420 });
    expect(tabLayout(w, 1300, true, true)).toMatchObject({ researchDocked: true, foldedOutline: false, foldedWidgets: false });
    expect(tabLayout(w, 960, true, true)).toMatchObject({ researchDocked: true, foldedOutline: true, foldedWidgets: true });
    expect(tabLayout(w, 400, true, true)).toMatchObject({ researchDocked: false, foldedOutline: true, foldedWidgets: true });
  });
});
